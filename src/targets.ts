// One way to run a payload on any node: in Node on this computer for the built-in local node,
// over SSH for the others. And the shape the panel reads a node's current config in.
import { runLocal } from './local.ts'
import { isLocalNode, matchProfile, type Node, type NodeStatus, type Profile } from './model.ts'
import type { Payload, RawShow } from './remote.ts'

export type RunOptions = { timeoutMs: number; signal?: AbortSignal }
export type RunNode = (node: Node, payload: Payload, options: RunOptions) => Promise<unknown>

type SshRunner = { run: RunNode; stop: () => void }

/**
 * The local node always edits this user's own home directory, as the standalone app does:
 * a node's `remoteHome` only means something over SSH.
 */
export function createRunNode(ssh: SshRunner): RunNode & { stop: () => void } {
  const run: RunNode = (node, payload, options) => {
    if (!isLocalNode(node)) return ssh.run(node, payload, options)
    const rest = { ...payload } as Payload & { root?: string }
    delete rest.root
    return runLocal(rest)
  }
  return Object.assign(run, { stop: () => ssh.stop() })
}

export function toStatus(
  name: string,
  raw: RawShow,
  profiles: Record<string, Profile>,
  keyHashes: Readonly<Record<string, string>>,
  checkedAt: number,
  durationMs: number
): NodeStatus {
  return {
    name,
    ok: true,
    checkedAt,
    durationMs,
    exists: raw.exists,
    path: raw.path,
    hostname: raw.hostname,
    user: raw.user,
    baseUrl: raw.base_url,
    model: raw.model,
    credential: raw.credential,
    credentialType: raw.credential_type,
    context: raw.context,
    effortLevel: raw.effort_level,
    hooksPresent: raw.hooks_present,
    envKeys: raw.env_keys,
    onboarding: raw.onboarding,
    apiKeyApproved: raw.api_key_approved,
    apiKeyRejected: raw.api_key_rejected,
    claudeJsonSize: raw.claude_json_size,
    ...(raw.opus_model === undefined
      ? {}
      : { slots: { opus: raw.opus_model, sonnet: raw.sonnet_model ?? '', haiku: raw.haiku_model ?? '' } }),
    ...(() => {
      const match = matchProfile({ baseUrl: raw.base_url, model: raw.model, credentialHash: raw.credential_hash }, profiles, keyHashes)
      return {
        matchedProfile: match?.name ?? null,
        matchedModel: match?.sameModel ?? false,
        // The digest itself stays here: the panel only learns whether the key is the same.
        ...(match?.sameKey === undefined ? {} : { matchedKey: match.sameKey })
      }
    })()
  }
}

export function errorStatus(name: string, error: unknown, checkedAt: number, durationMs: number): NodeStatus {
  return {
    name,
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    checkedAt,
    durationMs
  }
}

/** Runs `task` over `items`, at most `limit` at a time, answering in the order given. */
export async function pool<T, R>(items: readonly T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await task(items[index]!, index)
    }
  }
  const size = Math.max(1, Math.min(limit, items.length))
  await Promise.all(Array.from({ length: size }, worker))
  return results
}
