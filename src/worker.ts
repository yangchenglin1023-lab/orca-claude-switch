// The plugin's own worker. Orca starts it on the first panel request or command and keeps it
// while the plugin is enabled (it has a status bar item), so a switch can keep running in the
// background. Everything that touches a node, the config or the keys happens here, never in
// the panel. Save restarts it: state lives in Orca's storage and secrets, not in memory.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol.ts'
import type { CandidatesView, HistoryEntry, LegacyPreview, SshCandidates } from './protocol.ts'
import { candidateNode, resolveCandidates, type Candidate } from './candidates.ts'
import {
  createCliRunner,
  decryptLegacySecrets,
  fileExists,
  findPluginKey,
  hasOrcaCli,
  legacyDir,
  parseEnvironmentList,
  parseHostList,
  parseLegacyConfig,
  parseOrcaHosts,
  parseProjectSetups,
  parseSshConfig,
  parseSshConfigHosts,
  readTextIfPresent,
  type CliRunner,
  type EnvironmentFact,
  type HostFact
} from './import.ts'
import { createJobs, allNodes, credentialDigest, pickNodes } from './jobs.ts'
import {
  isCredentialKey,
  isPlainObject,
  PROTECTED_TOP_LEVEL_KEYS,
  redactSettings,
  SECRET_PLACEHOLDER,
  validateNode,
  validateProfile,
  type Config,
  type CredentialKey,
  type ImportResult,
  type Job,
  type JsonValue,
  type Node,
  type Profile,
  type StateView
} from './model.ts'
import { buildPreview, failedPreview } from './preview.ts'
import type { Payload, RawBackups, RawRestore, RawShow } from './remote.ts'
import { createSshRunner, resolveSsh } from './ssh.ts'
import { createStore, sanitizeConfig, type Store } from './store.ts'
import { createRunNode, pool, type RunNode } from './targets.ts'

const STATUS_ID = 'claude-switch'
const IDLE_TEXT = '模型配置切换'
const HISTORY_KEY = 'history'
const HISTORY_LIMIT = 20
const DISMISSED_KEY = 'candidates.dismissed'
/** How long Orca's host and environment lists are reused before they are asked for again. */
const HOST_FACTS_TTL_MS = 120_000
/** How often every paired server is asked for its projects, to notice new ones. */
const CANDIDATES_POLL_MS = 120_000
/** How long a scan is reused before a panel request scans again. */
const SCAN_TTL_MS = 15_000

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export type WorkerDeps = {
  store: Store
  /** Runs a payload on a node; `stop()` ends whatever is still running. */
  run: RunNode & { stop: () => void }
  cli: CliRunner
  home: () => string
  legacyDir: () => string
  sshConfig: () => string
  decryptSecrets: (file: string) => Promise<Record<string, string>>
  sshAvailable: () => boolean
  orcaCliAvailable: () => boolean
  manifestId: () => string
  now?: () => number
  newId?: () => string
}

/** The real surroundings of a worker process. */
export function realDeps(): WorkerDeps {
  const home = homedir
  return {
    store: null as unknown as Store, // replaced in activate: it needs the orca object
    run: createRunNode(createSshRunner()),
    cli: createCliRunner(),
    home,
    legacyDir: () => legacyDir(process.env, home()),
    sshConfig: () => path.join(home(), '.ssh', 'config'),
    decryptSecrets: (file) => decryptLegacySecrets(file),
    sshAvailable: () => resolveSsh(process.platform, process.env) !== null,
    orcaCliAvailable: () => hasOrcaCli(process.platform, process.env),
    manifestId: () => {
      try {
        return String((JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')) as { id?: string }).id ?? '')
      } catch {
        return ''
      }
    }
  }
}

let cleanup: (() => void) | null = null

export function createActivate(deps: WorkerDeps): (orca: OrcaWorkerApi) => void {
  return function activate(orca: OrcaWorkerApi): void {
    const store = deps.store
    const now = deps.now ?? Date.now

    // One at a time: a read-modify-write of the config must not interleave with another.
    let queue: Promise<unknown> = Promise.resolve()
    const serial = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = queue.then(fn, fn)
      queue = next.catch(() => undefined)
      return next
    }

    let barTimer: ReturnType<typeof setTimeout> | undefined
    const setBar = (text: string, tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger', tooltip: string): void => {
      if (!orca.host.has('statusBar.update')) return
      void orca.host.call('statusBar.update', { id: STATUS_ID, text, tone, tooltip }).catch(() => undefined)
    }
    const idleBar = (): void => setBar(IDLE_TEXT, 'neutral', '非官方 · 模型配置切换：点击打开面板')

    const notify = (title: string, body: string): void => {
      if (!orca.host.has('notifications.show')) return
      void orca.host.call('notifications.show', { title, body }).catch(() => undefined)
    }

    const onJob = (job: Job): void => {
      orca.panels.post('cs.job.updated', { job })
      const total = job.items.length
      const failed = job.items.filter((item) => item.state === 'failed').length
      const ended = job.items.filter((item) => item.state !== 'pending' && item.state !== 'running').length
      if (barTimer) clearTimeout(barTimer)
      if (job.finishedAt === undefined) {
        setBar(`切换 ${ended}/${total}`, 'accent', `正在切换到 ${job.profile}`)
        return
      }
      const ok = total - failed
      if (failed > 0) {
        setBar(`切换 ✗ ${failed}/${total}`, 'danger', `${job.profile}：${ok} 台成功，${failed} 台失败`)
        notify('模型配置切换未全部成功', `${job.profile}：${ok} 台成功，${failed} 台失败`)
      } else {
        setBar(`切换 ✓ ${total}/${total}`, 'success', `已切换到 ${job.profile}`)
        notify('模型配置切换完成', `${total} 台已切换到 ${job.profile}；重载 Claude Code 后生效`)
      }
      orca.log(`job ${job.id}: ${job.profile} -> ${ok}/${total} ok, ${failed} failed`)
      void rememberJob(job).catch(() => undefined)
      // The bar goes back to idle after a while; the panel keeps showing the result.
      barTimer = setTimeout(idleBar, 30_000)
      barTimer.unref?.()
    }

    // ---- the record of past switches ----------------------------------------------------------
    const readHistory = async (): Promise<HistoryEntry[]> => {
      const raw = (await orca.storage.get(HISTORY_KEY)) as JsonValue | null
      return Array.isArray(raw) ? (raw as unknown as HistoryEntry[]) : []
    }
    const rememberJob = async (job: Job): Promise<void> => {
      if (job.finishedAt === undefined) return
      const entry: HistoryEntry = {
        id: job.id,
        profile: job.profile,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        cancelled: job.cancelled,
        items: job.items.map((item) => ({
          name: item.name,
          state: item.state,
          ...(item.error ? { error: item.error.slice(0, 300) } : {})
        }))
      }
      const entries = await readHistory()
      const next = [entry, ...entries.filter((other) => other.id !== entry.id)].slice(0, HISTORY_LIMIT)
      await orca.storage.set(HISTORY_KEY, next as unknown as JsonValue)
    }

    const jobs = createJobs({
      run: deps.run,
      loadConfig: () => store.load(),
      secret: (profile) => store.secret(profile),
      keyHashes: async () => {
        // Read once per refresh: a key changes only when its template is saved.
        const { profiles } = await store.load()
        const hashes: Record<string, string> = {}
        for (const name of Object.keys(profiles)) hashes[name] = credentialDigest(await store.secret(name))
        return hashes
      },
      post: onJob,
      onStatus: (status) => orca.panels.post('cs.status.updated', { status }),
      now: deps.now,
      newId: deps.newId
    })

    const view = async (config: Config): Promise<StateView> => ({
      nodes: config.nodes,
      profiles: await Promise.all(
        Object.entries(config.profiles).map(async ([name, profile]) => ({
          name,
          ...profile,
          hasSecret: Boolean(await store.secret(name))
        }))
      ),
      options: config.options,
      secretsProtection: await store.protection(),
      capabilities: { ssh: deps.sshAvailable(), orcaCli: deps.orcaCliAvailable() }
    })

    const changed = (reason: string): void => {
      orca.panels.post('cs.state.changed', { reason })
    }

    // ---- servers Orca has projects on that are not nodes yet ----------------------------------
    let hostFacts: { at: number; hosts: HostFact[]; environments: EnvironmentFact[] } | null = null
    let lastCandidates = ''
    let scanning: Promise<unknown> = Promise.resolve()

    const orcaFacts = async (): Promise<{ hosts: HostFact[]; environments: EnvironmentFact[] }> => {
      if (hostFacts && now() - hostFacts.at < HOST_FACTS_TTL_MS) return hostFacts
      const [hosts, environments] = await Promise.all([
        deps.cli(['host', 'list', '--json']),
        deps.cli(['environment', 'list', '--json'])
      ])
      const parse = <T>(result: { ok: boolean; stdout: string }, read: (stdout: string) => T[]): T[] => {
        try {
          return result.ok ? read(result.stdout) : []
        } catch {
          return []
        }
      }
      hostFacts = {
        at: now(),
        hosts: parse(hosts, parseHostList),
        environments: parse(environments, parseEnvironmentList)
      }
      return hostFacts
    }

    /** The projects on hosts this Orca lists itself; it does not list a paired server's. */
    const localProjects = async (): Promise<{ name: string; path: string; hostId: string | null }[]> => {
      if (!orca.host.has('project.list')) return []
      try {
        return (await orca.host.call('project.list', undefined)).projects
      } catch {
        return []
      }
    }

    /** The projects set up on one paired Orca server; none when it cannot be reached. */
    const projectsOn = async (environment: EnvironmentFact): Promise<{ name: string; path: string }[]> => {
      const result = await deps.cli(['project', 'setups', '--environment', environment.id, '--json'])
      if (!result.ok) return []
      try {
        return parseProjectSetups(result.stdout)
      } catch {
        return []
      }
    }

    let lastScan: { at: number; view: CandidatesView } | null = null
    const scanCandidates = async (force = false): Promise<CandidatesView> => {
      if (!force && lastScan && now() - lastScan.at < SCAN_TTL_MS) return lastScan.view
      const [config, facts, sshText, dismissed, local] = await Promise.all([
        store.load(),
        orcaFacts(),
        readTextIfPresent(deps.sshConfig()),
        orca.storage.get(DISMISSED_KEY),
        localProjects()
      ])
      const groups = new Map<string, { name: string; path: string }[]>()
      for (const project of local) {
        if (!project.hostId || project.hostId === 'local') continue
        const projects = groups.get(project.hostId) ?? []
        projects.push({ name: project.name, path: project.path })
        groups.set(project.hostId, projects)
      }
      // The sidebar's remote projects live on paired Orca servers: ask each one.
      const remote = await Promise.all(facts.environments.map(projectsOn))
      facts.environments.forEach((environment, index) => {
        if (remote[index]!.length > 0) groups.set(`runtime:${environment.id}`, remote[index]!)
      })
      const candidates = resolveCandidates({
        groups: [...groups].map(([hostId, projects]) => ({ hostId, projects })),
        hosts: facts.hosts,
        environments: facts.environments,
        nodes: config.nodes,
        sshHosts: sshText === null ? [] : parseSshConfigHosts(sshText),
        dismissed: Array.isArray(dismissed) ? (dismissed as string[]) : []
      })
      orca.log(`candidates: ${candidates.length} of ${groups.size} host(s) with projects`)
      lastScan = { at: now(), view: { candidates, scannedAt: now() } }
      return lastScan.view
    }

    /** Scans, and tells the panels when the list is not what it was. */
    const refreshCandidates = (force = false): Promise<CandidatesView> => {
      const run = scanning.then(
        () => scanCandidates(force),
        () => scanCandidates(force)
      )
      scanning = run.catch(() => undefined)
      return run.then((view) => {
        const signature = JSON.stringify(view.candidates)
        if (signature !== lastCandidates) {
          lastCandidates = signature
          orca.panels.post('cs.candidates.changed', { candidates: view.candidates })
        }
        return view
      })
    }

    /** The nodes changed: the servers offered as candidates change with them. */
    const nodesChanged = (reason: string): void => {
      changed(reason)
      // Not from the cache: the node that was just added or removed is what changed the list.
      void refreshCandidates(true).catch(() => undefined)
    }

    const findNode = (config: Config, name: string): Node => {
      const node = allNodes(config).find((candidate) => candidate.name === name)
      if (!node) throw new Error(`没有这个节点：${name}`)
      return node
    }

    const runOn = (node: Node, payload: Payload, config: Config): Promise<unknown> =>
      deps.run(node, payload, { timeoutMs: config.options.timeoutSeconds * 1000 })

    const normalizeNode = (node: Node): Node => ({
      name: String(node.name ?? '').trim(),
      host: String(node.host ?? '').trim(),
      user: String(node.user ?? '').trim(),
      port: Math.max(0, Math.round(Number(node.port) || 0)),
      identityFile: String(node.identityFile ?? '').trim(),
      remoteHome: String(node.remoteHome ?? '').trim()
    })

    const mergeNodes = (config: Config, incoming: readonly Node[]): { added: string[]; skipped: string[] } => {
      const added: string[] = []
      const skipped: string[] = []
      for (const raw of incoming) {
        const node = normalizeNode(raw)
        if (config.nodes.some((other) => other.name === node.name)) {
          skipped.push(`${node.name}（已存在）`)
          continue
        }
        try {
          validateNode(node, config.nodes)
        } catch (error) {
          skipped.push(`${node.name || '未命名'}（${error instanceof Error ? error.message : String(error)}）`)
          continue
        }
        config.nodes.push(node)
        added.push(node.name)
      }
      return { added, skipped }
    }

    // ---- state -------------------------------------------------------------------------------
    orca.panels.handle('cs.state', async () => view(await store.load()))

    orca.panels.handle('cs.options.set', async (input) =>
      serial(async () => {
        const config = await store.load()
        const { config: next } = sanitizeConfig({ ...config, options: { ...config.options, ...(isPlainObject(input) ? input : {}) } })
        config.options = next.options
        await store.save(config)
        changed('options')
        return view(config)
      })
    )

    // ---- nodes -------------------------------------------------------------------------------
    orca.panels.handle('cs.node.save', async ({ node, originalName }) =>
      serial(async () => {
        const config = await store.load()
        const next = normalizeNode(node)
        const index = originalName ? config.nodes.findIndex((other) => other.name === originalName) : -1
        if (originalName && index < 0) throw new Error(`没有这个节点：${originalName}`)
        const others = config.nodes.filter((_, i) => i !== index)
        validateNode(next, others)
        if (index >= 0) config.nodes[index] = next
        else config.nodes.push(next)
        await store.save(config)
        nodesChanged('node')
        return view(config)
      })
    )

    orca.panels.handle('cs.node.delete', async ({ name }) =>
      serial(async () => {
        const config = await store.load()
        const before = config.nodes.length
        config.nodes = config.nodes.filter((node) => node.name !== name)
        if (config.nodes.length === before) throw new Error(`没有这个节点：${name}`)
        await store.save(config)
        nodesChanged('node')
        return view(config)
      })
    )

    orca.panels.handle('cs.node.addMany', async ({ nodes }) =>
      serial(async () => {
        const config = await store.load()
        const { added, skipped } = mergeNodes(config, Array.isArray(nodes) ? nodes : [])
        if (added.length > 0) await store.save(config)
        nodesChanged('node')
        return { state: await view(config), addedNodes: added, addedProfiles: [], skipped, secrets: 0 } satisfies ImportResult
      })
    )

    orca.panels.handle('cs.node.test', async ({ name }) => {
      const statuses = await jobs.refresh([name])
      return statuses[0]!
    })

    orca.panels.handle('cs.status.refresh', async (input) => ({
      statuses: await jobs.refresh(input?.names)
    }))

    // ---- switching ---------------------------------------------------------------------------
    orca.panels.handle('cs.switch.start', async ({ names, profile, preserveRemote, applyProtected, verify, approveKey }) => ({
      job: await jobs.start(Array.isArray(names) ? names : [], profile, preserveRemote, { applyProtected, verify, approveKey })
    }))
    orca.panels.handle('cs.job.get', async (input) => ({ job: jobs.get(input?.jobId) }))
    orca.panels.handle('cs.job.cancel', async ({ jobId }) => ({ ok: jobs.cancel(jobId) }))

    orca.panels.handle('cs.switch.preview', async ({ names, profile: profileName, preserveRemote, applyProtected, approveKey }) => {
      const config = await store.load()
      const profile = config.profiles[profileName]
      if (!profile) throw new Error(`没有这个模板：${profileName}`)
      if (profile.shelved === true) throw new Error(`模板 ${profileName} 在暂存夹里：先到“模板”页恢复使用`)
      const nodes = pickNodes(config, Array.isArray(names) ? names : [])
      const preserve = preserveRemote ?? config.options.preserveRemote
      const skip = preserve && applyProtected !== true ? [...PROTECTED_TOP_LEVEL_KEYS] : []
      const items = await pool(nodes, config.options.concurrency, async (node) => {
        try {
          const raw = (await runOn(node, { action: 'show', root: node.remoteHome }, config)) as RawShow
          return buildPreview(node.name, raw, profile, preserve, skip, approveKey === true)
        } catch (error) {
          return failedPreview(node.name, message(error))
        }
      })
      return { items }
    })

    orca.panels.handle('cs.history', async () => ({ entries: await readHistory() }))
    orca.panels.handle('cs.history.clear', async () => {
      await orca.storage.set(HISTORY_KEY, [])
      return { entries: [] }
    })

    orca.panels.handle('cs.candidates', async () => refreshCandidates())

    orca.panels.handle('cs.candidates.add', async ({ hostId }) =>
      serial(async () => {
        const before = await scanCandidates(true)
        const candidate = before.candidates.find((item) => item.hostId === hostId)
        if (!candidate) throw new Error('这个服务器已经不在备选里了')
        if (!candidate.known) {
          throw new Error('这台服务器不在 ~/.ssh/config 里，请到“节点”页添加并填写实际地址')
        }
        const config = await store.load()
        const node = candidateNode(candidate)
        validateNode(node, config.nodes)
        config.nodes.push(node)
        await store.save(config)
        changed('node')
        const after = await refreshCandidates(true)
        return { state: await view(config), candidates: after.candidates }
      })
    )

    orca.panels.handle('cs.candidates.dismiss', async ({ hostId }) =>
      serial(async () => {
        const dismissed = (await orca.storage.get(DISMISSED_KEY)) as JsonValue | null
        const list = Array.isArray(dismissed) ? (dismissed as string[]) : []
        if (!list.includes(hostId)) await orca.storage.set(DISMISSED_KEY, [...list, hostId])
        return refreshCandidates(true)
      })
    )

    // ---- profiles ----------------------------------------------------------------------------
    orca.panels.handle('cs.profile.save', async ({ name, originalName, profile, secret }) =>
      serial(async () => {
        const config = await store.load()
        const finalName = String(name ?? '').trim()
        const previous = originalName ? originalName : null
        if (previous !== null && !config.profiles[previous]) throw new Error(`没有这个模板：${previous}`)
        if (finalName !== previous && config.profiles[finalName]) throw new Error(`模板名称重复：${finalName}`)
        if (!isPlainObject(profile) || !isCredentialKey(profile.credentialKey)) throw new Error(`模板 ${finalName} 的密钥类型无效`)
        // A key typed into the JSON editor is kept as the key, never stored in the config.
        const redacted = redactSettings(profile.settings, profile.credentialKey)
        const next: Profile = { credentialKey: profile.credentialKey as CredentialKey, settings: redacted.settings }
        // A template in the holding shelf stays there through an edit or a rename; only
        // `cs.profile.shelve` takes it out. A copy saved under a new name starts in use.
        if (previous !== null && config.profiles[previous].shelved === true) next.shelved = true
        validateProfile(finalName, next)
        let key = String(secret ?? '').trim() || redacted.secret.trim()
        if (previous !== null && previous !== finalName) {
          delete config.profiles[previous]
          if (!key) {
            const moved = await store.secret(previous)
            if (moved) key = moved
          }
          await store.deleteSecret(previous)
        }
        config.profiles[finalName] = next
        await store.save(config)
        if (key) await store.setSecret(finalName, key)
        changed('profile')
        return view(config)
      })
    )

    orca.panels.handle('cs.profile.delete', async ({ name }) =>
      serial(async () => {
        const config = await store.load()
        if (!config.profiles[name]) throw new Error(`没有这个模板：${name}`)
        delete config.profiles[name]
        await store.save(config)
        await store.deleteSecret(name)
        changed('profile')
        return view(config)
      })
    )

    orca.panels.handle('cs.profile.shelve', async ({ name, shelved }) =>
      serial(async () => {
        const config = await store.load()
        const profile = config.profiles[name]
        if (!profile) throw new Error(`没有这个模板：${name}`)
        // The key is left alone in both directions, so a template comes back ready to use.
        if (shelved === true) config.profiles[name] = { ...profile, shelved: true }
        else {
          const { shelved: _out, ...back } = profile
          config.profiles[name] = back
        }
        await store.save(config)
        changed('profile')
        return view(config)
      })
    )

    orca.panels.handle('cs.profile.fromNode', async ({ node: nodeName, name, includeProtected }) => {
      const config = await store.load()
      const finalName = String(name ?? '').trim()
      if (!finalName) throw new Error('模板名称不能为空')
      if (config.profiles[finalName]) throw new Error(`模板名称重复：${finalName}`)
      const node = findNode(config, nodeName)
      const raw = (await runOn(node, { action: 'show', root: node.remoteHome }, config)) as RawShow
      const env = isPlainObject(raw.settings.env) ? raw.settings.env : {}
      const credentialKey: CredentialKey =
        env.ANTHROPIC_AUTH_TOKEN === SECRET_PLACEHOLDER && env.ANTHROPIC_API_KEY !== SECRET_PLACEHOLDER
          ? 'ANTHROPIC_AUTH_TOKEN'
          : 'ANTHROPIC_API_KEY'
      const settings = redactSettings(raw.settings, credentialKey).settings
      if (includeProtected !== true) {
        // A template is meant for every node: hooks, a status line and per-model settings
        // belong to the machine they came from.
        for (const key of PROTECTED_TOP_LEVEL_KEYS) delete settings[key]
      }
      const profile: Profile = { credentialKey, settings }
      return serial(async () => {
        const latest = await store.load()
        if (latest.profiles[finalName]) throw new Error(`模板名称重复：${finalName}`)
        latest.profiles[finalName] = profile
        await store.save(latest)
        changed('profile')
        return view(latest)
      })
    })

    // ---- backups -----------------------------------------------------------------------------
    orca.panels.handle('cs.backups.list', async ({ name }) => {
      const config = await store.load()
      const node = findNode(config, name)
      const raw = (await runOn(node, { action: 'list_backups', root: node.remoteHome }, config)) as RawBackups
      return { name, items: raw.backups, settingsPath: raw.settings_path, claudeJsonPath: raw.claude_json_path }
    })

    orca.panels.handle('cs.backups.restore', async ({ name, settingsBackup, claudeJsonBackup }) => {
      const config = await store.load()
      const node = findNode(config, name)
      const raw = (await runOn(
        node,
        { action: 'restore', root: node.remoteHome, settings_backup: settingsBackup, claude_json_backup: claudeJsonBackup },
        config
      )) as RawRestore
      const statuses = await jobs.refresh([name])
      changed('restore')
      return { restored: raw.restored, previousBackups: raw.previous_backups, status: statuses[0]! }
    })

    // ---- importing ---------------------------------------------------------------------------
    const legacyPreview = async (): Promise<LegacyPreview> => {
      const dir = deps.legacyDir()
      const file = path.join(dir, 'config.json')
      const text = await readTextIfPresent(file)
      if (text === null) return { path: file, found: false, nodes: [], profiles: [], keyStore: false }
      const parsed = parseLegacyConfig(text)
      // The key store is another application's DPAPI-protected secrets. The preview only looks
      // at whether the file is there: it is decrypted by the import alone, and only when the
      // person ticks "同时迁移 API Key".
      const keyStore = await fileExists(path.join(dir, 'secrets.dpapi'))
      return {
        path: file,
        found: true,
        nodes: parsed.nodes.map((node) => node.name),
        profiles: await Promise.all(Object.entries(parsed.profiles).map(async ([name, profile]) => {
          const env = isPlainObject(profile.settings.env) ? profile.settings.env : {}
          return {
            name,
            baseUrl: typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL : '',
            model: typeof profile.settings.model === 'string' ? profile.settings.model : '',
            hasSecret: Boolean(await store.secret(name))
          }
        })),
        keyStore
      }
    }

    orca.panels.handle('cs.import.legacy.preview', legacyPreview)

    orca.panels.handle('cs.import.legacy', async ({ withSecrets }) =>
      serial(async () => {
        const dir = deps.legacyDir()
        const text = await readTextIfPresent(path.join(dir, 'config.json'))
        if (text === null) throw new Error(`没有找到 ${path.join(dir, 'config.json')}`)
        const parsed = parseLegacyConfig(text)
        const config = await store.load()
        const { added: addedNodes, skipped } = mergeNodes(config, parsed.nodes)
        const addedProfiles: string[] = []
        for (const [name, profile] of Object.entries(parsed.profiles)) {
          if (config.profiles[name]) {
            skipped.push(`模板 ${name}（已存在）`)
            continue
          }
          try {
            validateProfile(name, profile)
          } catch (error) {
            skipped.push(`模板 ${name}（${error instanceof Error ? error.message : String(error)}）`)
            continue
          }
          config.profiles[name] = profile
          addedProfiles.push(name)
        }
        if (addedNodes.length > 0 || addedProfiles.length > 0) await store.save(config)
        let secrets = 0
        if (withSecrets === true) {
          // The only place the standalone app's key store is decrypted: the person ticked the
          // box and pressed import.
          const keys = await deps.decryptSecrets(path.join(dir, 'secrets.dpapi'))
          for (const [name, value] of Object.entries(keys)) {
            if (!config.profiles[name]) continue
            await store.setSecret(name, value)
            secrets += 1
          }
        }
        nodesChanged('import')
        return { state: await view(config), addedNodes, addedProfiles, skipped, secrets } satisfies ImportResult
      })
    )

    orca.panels.handle('cs.import.sshConfig', async (): Promise<SshCandidates> => {
      const file = deps.sshConfig()
      const text = await readTextIfPresent(file)
      if (text === null) return { path: file, aliases: [], error: `没有找到 ${file}` }
      return { path: file, aliases: parseSshConfig(text) }
    })

    orca.panels.handle('cs.orcaHosts', async () => {
      const result = await deps.cli(['host', 'list', '--json'])
      if (!result.ok) return { hosts: [], error: result.error ?? '无法读取 Orca 主机列表' }
      try {
        return { hosts: parseOrcaHosts(result.stdout) }
      } catch (error) {
        return { hosts: [], error: error instanceof Error ? error.message : String(error) }
      }
    })

    // ---- commands ----------------------------------------------------------------------------
    const openPanel = async (): Promise<string> => {
      const id = deps.manifestId()
      const listed = await deps.cli(['plugin', 'list', '--json'])
      const key = (listed.ok && findPluginKey(listed.stdout, id)) || `local.${id}`
      const opened = await deps.cli(['plugin', 'open', key])
      return opened.ok ? '已在右侧边栏打开模型配置切换' : `无法打开面板：${opened.error ?? '未知错误'}`
    }

    orca.commands.register('claude-switch.show', openPanel)

    orca.commands.register('claude-switch.refresh', async () => {
      const statuses = await jobs.refresh()
      const failed = statuses.filter((status) => !status.ok).length
      return `${statuses.length} 台节点：${statuses.length - failed} 台正常，${failed} 台失败`
    })

    // A new workspace in Orca may sit on a server that is not a node yet; and Orca has no
    // "project added" event, so the projects are also looked at now and then.
    orca.events.on('workspace.created', () => {
      void refreshCandidates(true).catch(() => undefined)
    })
    const candidatesTimer = setInterval(() => {
      void refreshCandidates(true).catch(() => undefined)
    }, CANDIDATES_POLL_MS)
    candidatesTimer.unref?.()

    idleBar()
    cleanup = () => {
      if (barTimer) clearTimeout(barTimer)
      clearInterval(candidatesTimer)
      jobs.stop()
      deps.run.stop()
    }
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const deps = realDeps()
  deps.store = createStore(orca)
  createActivate(deps)(orca)
}

export function deactivate(): void {
  cleanup?.()
  cleanup = null
}
