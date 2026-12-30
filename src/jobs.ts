// The work that touches nodes: reading their current config, and switching them to a profile.
// A switch is a job that keeps running in the worker while the panel follows its progress.
import { createHash, randomBytes } from 'node:crypto'
import {
  effectiveModel,
  localNode,
  PROTECTED_TOP_LEVEL_KEYS,
  validateProfile,
  type Config,
  type Job,
  type JsonValue,
  type Node,
  type NodeStatus,
  type Profile
} from './model.ts'
import type { ApplyPayload, RawApply, RawShow, RawVerify, VerifyPayload } from './remote.ts'
import { errorStatus, pool, toStatus, type RunNode } from './targets.ts'

export type JobsDeps = {
  run: RunNode
  loadConfig: () => Promise<Config>
  secret: (profile: string) => Promise<string>
  /** The digest of each profile's key, to tell templates that differ only by their key apart. */
  keyHashes?: () => Promise<Record<string, string>>
  /** Sends the job to every open panel. */
  post: (job: Job) => void
  /** Called as each node's status is read, so a panel can show them as they arrive. */
  onStatus?: (status: NodeStatus) => void
  now?: () => number
  newId?: () => string
}

/** The local node first, then the configured ones: the order the panel lists them in. */
export function allNodes(config: Config): Node[] {
  return [localNode(), ...config.nodes]
}

/** What a switch does beyond writing the template. */
export type SwitchOptions = {
  /** Also write the template's hooks, statusLine and modelSettings over the node's. */
  applyProtected?: boolean
  /** Ask each node's provider, after the switch, whether the key and the model are accepted. */
  verify?: boolean
  /**
   * Also write each node's .claude.json: mark onboarding done and approve the API key, so
   * Claude Code does not ask. Off unless asked for: by default Claude Code keeps its own
   * consent prompt for a new key.
   */
  approveKey?: boolean
}

const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '')

/** The payload that switches one node: the template with its key filled in. */
export function buildApplyPayload(
  profileName: string,
  profile: Profile,
  secret: string,
  node: Node,
  preserveRemote: boolean,
  skipTopLevel: readonly string[] = [],
  approveKey = false
): ApplyPayload {
  validateProfile(profileName, profile)
  if (!secret.trim()) throw new Error(`模板 ${profileName} 尚未填写 API Key/Token`)
  const settings = structuredClone(profile.settings)
  const env = settings.env as Record<string, JsonValue>
  env[profile.credentialKey] = secret.trim()
  return {
    action: 'apply',
    root: node.remoteHome.trim(),
    settings,
    preserve_remote: preserveRemote,
    skip_top_level: [...skipTopLevel],
    approve_claude_json: approveKey
  }
}

/** The payload that asks the provider whether the template's key and model are accepted. */
export function buildVerifyPayload(profile: Profile, secret: string): VerifyPayload {
  const env = profile.settings.env as Record<string, JsonValue>
  return {
    action: 'verify',
    base_url: text(env.ANTHROPIC_BASE_URL),
    credential_key: profile.credentialKey,
    credential: secret.trim(),
    model: effectiveModel(env, profile.settings.model)
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The digest of a profile's key, as a node reports the digest of the key it uses. */
export function credentialDigest(secret: string): string {
  const value = secret.trim()
  return value ? createHash('sha256').update(value).digest('hex') : ''
}

/** The named nodes (the local one included), once each, in the order given; none is an error. */
export function pickNodes(config: Config, names: readonly string[]): Node[] {
  const nodes = allNodes(config)
  const chosen: Node[] = []
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) continue
    seen.add(name)
    const node = nodes.find((candidate) => candidate.name === name)
    if (!node) throw new Error(`没有这个节点：${name}`)
    chosen.push(node)
  }
  if (chosen.length === 0) throw new Error('请至少选择一个节点')
  return chosen
}

export function createJobs(deps: JobsDeps): {
  start: (names: string[], profile: string, preserveRemote?: boolean, options?: SwitchOptions) => Promise<Job>
  cancel: (jobId: string) => boolean
  get: (jobId?: string) => Job | null
  refresh: (names?: string[]) => Promise<NodeStatus[]>
  stop: () => void
} {
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? (() => randomBytes(4).toString('hex'))
  const POST_INTERVAL_MS = 250
  /** A provider check is one small request; it gets its own, shorter limit. */
  const VERIFY_TIMEOUT_MS = 30_000
  const KEEP_JOBS = 5

  type Entry = {
    job: Job
    controller: AbortController
    timer?: ReturnType<typeof setTimeout>
    lastPost: number
  }
  const jobs = new Map<string, Entry>()
  // The nodes an unfinished job is working on: two jobs writing one node would race.
  const busy = new Set<string>()
  let latestId: string | null = null

  const post = (entry: Entry): void => {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = undefined
    entry.lastPost = now()
    deps.post(structuredClone(entry.job))
  }
  /** Tells the panels, at most every 250 ms; `final` goes out at once. */
  const emit = (entry: Entry, final = false): void => {
    if (final || now() - entry.lastPost >= POST_INTERVAL_MS) {
      post(entry)
      return
    }
    if (!entry.timer) {
      entry.timer = setTimeout(() => post(entry), POST_INTERVAL_MS - (now() - entry.lastPost))
    }
  }

  const execute = async (
    entry: Entry,
    nodes: Node[],
    profileName: string,
    profile: Profile,
    secret: string,
    timeoutSeconds: number,
    concurrency: number,
    skip: readonly string[],
    verify: boolean,
    approve: boolean
  ): Promise<void> => {
    const { job, controller } = entry
    const queue = nodes.map((node, index) => ({ node, item: job.items[index]! }))
    const work = async (): Promise<void> => {
      while (queue.length > 0) {
        const { node, item } = queue.shift()!
        if (job.cancelled) {
          item.state = 'cancelled'
          item.finishedAt = now()
          continue
        }
        item.state = 'running'
        item.startedAt = now()
        emit(entry)
        try {
          const payload = buildApplyPayload(profileName, profile, secret, node, job.preserveRemote, skip, approve)
          const raw = (await deps.run(node, payload, { timeoutMs: timeoutSeconds * 1000, signal: controller.signal })) as RawApply
          item.result = {
            path: raw.path,
            base_url: raw.base_url,
            model: raw.model,
            settings_backup: raw.settings_backup,
            claude_json_backup: raw.claude_json_backup
          }
          item.state = 'done'
          if (verify) {
            // A failed check does not undo a switch that was written; it is reported.
            try {
              const answer = (await deps.run(node, buildVerifyPayload(profile, secret), {
                timeoutMs: VERIFY_TIMEOUT_MS,
                signal: controller.signal
              })) as RawVerify
              item.verify = { ok: answer.ok, ...(answer.status ? { status: answer.status } : {}), ...(answer.detail ? { detail: answer.detail } : {}) }
            } catch (error) {
              item.verify = { ok: false, detail: message(error) }
            }
          }
        } catch (error) {
          item.state = job.cancelled ? 'cancelled' : 'failed'
          item.error = message(error)
        }
        item.finishedAt = now()
        emit(entry)
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, work))
    for (const node of nodes) busy.delete(node.name)
    job.finishedAt = now()
    emit(entry, true)
    // Old jobs are of no use once their panels have gone; keep the newest few for `get`.
    const finished = [...jobs.values()].filter((other) => other.job.finishedAt !== undefined)
    for (const old of finished.slice(0, Math.max(0, finished.length - KEEP_JOBS))) jobs.delete(old.job.id)
  }

  const start = async (names: string[], profileName: string, preserveRemote?: boolean, options: SwitchOptions = {}): Promise<Job> => {
    const config = await deps.loadConfig()
    const profile = config.profiles[profileName]
    if (!profile) throw new Error(`没有这个模板：${profileName}`)
    if (profile.shelved === true) throw new Error(`模板 ${profileName} 在暂存夹里：先到“模板”页恢复使用`)
    const nodes = pickNodes(config, names)
    const secret = await deps.secret(profileName)
    const preserve = preserveRemote ?? config.options.preserveRemote
    const skip = preserve && options.applyProtected !== true ? [...PROTECTED_TOP_LEVEL_KEYS] : []
    const verify = options.verify === true
    const approve = options.approveKey === true
    // Fail before anything starts when the template or its key is not usable.
    buildApplyPayload(profileName, profile, secret, nodes[0]!, preserve, skip, approve)
    // Nothing awaits between this check and the booking, so two starts cannot both pass it.
    const clash = nodes.find((node) => busy.has(node.name))
    if (clash) throw new Error(`节点 ${clash.name} 正在切换中，请等它结束`)
    for (const node of nodes) busy.add(node.name)
    const job: Job = {
      id: newId(),
      profile: profileName,
      preserveRemote: preserve,
      startedAt: now(),
      cancelled: false,
      items: nodes.map((node) => ({ name: node.name, state: 'pending' }))
    }
    const entry: Entry = { job, controller: new AbortController(), lastPost: 0 }
    jobs.set(job.id, entry)
    latestId = job.id
    post(entry)
    void execute(entry, nodes, profileName, profile, secret, config.options.timeoutSeconds, config.options.concurrency, skip, verify, approve).catch(
      (error) => {
        // Nothing in `execute` is expected to throw; if it does, the job must still end.
        for (const node of nodes) busy.delete(node.name)
        for (const item of job.items) {
          if (item.state === 'pending' || item.state === 'running') {
            item.state = 'failed'
            item.error = message(error)
            item.finishedAt = now()
          }
        }
        job.finishedAt = now()
        emit(entry, true)
      }
    )
    return structuredClone(job)
  }

  const cancel = (jobId: string): boolean => {
    const entry = jobs.get(jobId)
    if (!entry || entry.job.finishedAt !== undefined) return false
    entry.job.cancelled = true
    entry.controller.abort()
    for (const item of entry.job.items) {
      if (item.state === 'pending') {
        item.state = 'cancelled'
        item.finishedAt = now()
      }
    }
    emit(entry)
    return true
  }

  const get = (jobId?: string): Job | null => {
    const entry = jobId ? jobs.get(jobId) : latestId ? jobs.get(latestId) : undefined
    return entry ? structuredClone(entry.job) : null
  }

  const refresh = async (names?: string[]): Promise<NodeStatus[]> => {
    const config = await deps.loadConfig()
    const nodes = names && names.length > 0 ? pickNodes(config, names) : allNodes(config)
    const timeoutMs = config.options.timeoutSeconds * 1000
    const keyHashes = (await deps.keyHashes?.().catch(() => ({}))) ?? {}
    return pool(nodes, config.options.concurrency, async (node) => {
      const started = now()
      let status: NodeStatus
      try {
        const raw = (await deps.run(node, { action: 'show', root: node.remoteHome.trim() }, { timeoutMs })) as RawShow
        status = toStatus(node.name, raw, config.profiles, keyHashes, started, now() - started)
      } catch (error) {
        status = errorStatus(node.name, error, started, now() - started)
      }
      deps.onStatus?.(status)
      return status
    })
  }

  const stop = (): void => {
    busy.clear()
    for (const entry of jobs.values()) {
      entry.job.cancelled = true
      entry.controller.abort()
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = undefined
    }
  }

  return { start, cancel, get, refresh, stop }
}
