// The plugin's data model, shared by the panel (src/panel.tsx, src/panel/*) and the worker
// (src/worker.ts). Plain JSON only: everything here travels through plugin.request.
// No import at all here: the worker may import `orca` only as a type, and the panel loads this
// file in a frame that has no Node, so it keeps its own types and stays free of builtins.
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export const LOCAL_NODE_NAME = '本机'
export const SECRET_PLACEHOLDER = '{{SECRET}}'
export const CREDENTIAL_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const
export type CredentialKey = (typeof CREDENTIAL_KEYS)[number]

/** A machine the plugin can read and write Claude Code's config on. */
export type Node = {
  name: string
  /** An SSH alias from ~/.ssh/config, a host name or an IP address. */
  host: string
  /** Empty: take the user from the SSH config. */
  user: string
  /** 0: take the port from the SSH config. */
  port: number
  /** Empty: take the key from the SSH config or the agent. */
  identityFile: string
  /** Empty: the login user's home directory. */
  remoteHome: string
}

/** A settings.json template; its credential sits in the plugin's secrets under the profile name. */
export type Profile = {
  credentialKey: CredentialKey
  settings: Record<string, JsonValue>
  /**
   * In the holding shelf: an account not paid for this month, say. The template and its key are
   * kept, nodes already on it are still recognised, but it is offered nowhere a switch starts.
   */
  shelved?: true
}

export type Options = {
  /** Keep the target's unrelated settings and only replace the managed ones. */
  preserveRemote: boolean
  /** How many nodes one switch or refresh works on at the same time. */
  concurrency: number
  /** How long one node may take before it is cancelled. */
  timeoutSeconds: number
}

export type Config = {
  version: 1
  nodes: Node[]
  profiles: Record<string, Profile>
  options: Options
}

export type ProfileView = Profile & { name: string; hasSecret: boolean }

export type StateView = {
  nodes: Node[]
  profiles: ProfileView[]
  options: Options
  /** Whether API keys can be stored on this machine (`secrets.set` fails on `unavailable`). */
  secretsProtection: 'os-keyring' | 'unavailable' | 'unknown'
  /** What the worker can do on this machine, so the panel can say what is missing. */
  capabilities: { ssh: boolean; orcaCli: boolean }
}

/** What a node's current ~/.claude/settings.json says; never carries a credential. */
export type NodeStatus = {
  name: string
  ok: boolean
  error?: string
  checkedAt: number
  durationMs?: number
  exists?: boolean
  path?: string
  hostname?: string
  user?: string
  baseUrl?: string
  model?: string
  credential?: string
  credentialType?: string
  context?: string
  effortLevel?: string
  hooksPresent?: boolean
  envKeys?: string[]
  onboarding?: boolean
  apiKeyApproved?: boolean
  apiKeyRejected?: boolean
  claudeJsonSize?: number
  /**
   * What the names Opus, Sonnet and Haiku resolve to on the node ('' when a name is not set).
   * Orca starts its chats with one of these names rather than a model, so after a switch the
   * same chat runs the model the name points to now.
   */
  slots?: { opus: string; sonnet: string; haiku: string }
  /** The profile whose Base URL the node already uses, when one does. */
  matchedProfile?: string | null
  /** Whether that profile's model is also the one the node runs; false when only the provider is the same. */
  matchedModel?: boolean
  /**
   * Whether that profile's key is the one the node uses. Two templates can differ by nothing
   * but their key (two accounts at one provider); left out when it cannot be told.
   */
  matchedKey?: boolean
}

export type BackupItem = {
  kind: 'settings' | 'claude_json'
  name: string
  path: string
  size: number
  mtime: string
}

export type BackupsView = {
  name: string
  items: BackupItem[]
  settingsPath: string
  claudeJsonPath: string
}

export type RestoreResult = {
  restored: string[]
  previousBackups: string[]
  status: NodeStatus
}

export type ApplyResult = {
  path: string
  base_url: string
  model: string
  settings_backup: string | null
  claude_json_backup: string | null
}

export type JobItemState = 'pending' | 'running' | 'done' | 'failed' | 'cancelled'

export type JobItem = {
  name: string
  state: JobItemState
  error?: string
  result?: ApplyResult
  /** What the provider answered when the switch was asked to verify. */
  verify?: { ok: boolean; status?: number; detail?: string }
  startedAt?: number
  finishedAt?: number
}

export type Job = {
  id: string
  profile: string
  preserveRemote: boolean
  startedAt: number
  finishedAt?: number
  cancelled: boolean
  items: JobItem[]
}

export type OrcaHost = { name: string; kind: 'local' | 'ssh' | 'server'; connected: boolean }

export type ImportResult = {
  state: StateView
  addedNodes: string[]
  addedProfiles: string[]
  skipped: string[]
  /** How many API keys were carried over; their values are never returned. */
  secrets: number
  error?: string
}

/**
 * Top-level sections that belong to the machine rather than to the template: hooks Orca or a
 * dotfile manager installed, a status line, per-model settings. A switch leaves the node's own
 * in place unless the person asks for the template's.
 */
export const PROTECTED_TOP_LEVEL_KEYS = ['hooks', 'statusLine', 'modelSettings'] as const

export const DEFAULT_OPTIONS: Options = { preserveRemote: true, concurrency: 8, timeoutSeconds: 60 }

export function emptyConfig(): Config {
  return { version: 1, nodes: [], profiles: {}, options: { ...DEFAULT_OPTIONS } }
}

/** The built-in node that edits this computer's own Claude Code config. */
export function localNode(): Node {
  return { name: LOCAL_NODE_NAME, host: 'localhost', user: '', port: 0, identityFile: '', remoteHome: '' }
}

export function isLocalNode(node: Node): boolean {
  return node.name === LOCAL_NODE_NAME
}

export function isCredentialKey(value: unknown): value is CredentialKey {
  return typeof value === 'string' && (CREDENTIAL_KEYS as readonly string[]).includes(value)
}

export function isPlainObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * What is wrong with a host or a user that would go on the ssh command line, or null when it is
 * fine. OpenSSH reads an argument that starts with `-` as an option (`-oProxyCommand=…` runs a
 * command on this machine), a space would make one target into two arguments, a control
 * character has no place in a name, and `@` would make ssh read another user or host than the
 * one typed.
 */
export function sshNameProblem(value: string): string | null {
  if (value.startsWith('-')) return '不能以 - 开头'
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return '不能包含空格或控制字符'
  if (value.includes('@')) return '不能包含 @'
  return null
}

/** The same checks the standalone app makes, with its messages. Throws Error. */
export function validateNode(node: Node, others: readonly Node[]): void {
  const name = text(node.name)
  const host = text(node.host)
  if (!name || !host) throw new Error('每台服务器都必须填写名称和主机')
  if (name === LOCAL_NODE_NAME) throw new Error(`“${LOCAL_NODE_NAME}”是内置节点名称，请换一个名称`)
  if (others.some((other) => other.name === name)) throw new Error(`服务器名称重复：${name}`)
  const port = Number(node.port)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`服务器 ${name} 的端口无效`)
  const hostProblem = sshNameProblem(host)
  if (hostProblem) throw new Error(`服务器 ${name} 的主机无效：${hostProblem}`)
  const user = text(node.user)
  const userProblem = user ? sshNameProblem(user) : null
  if (userProblem) throw new Error(`服务器 ${name} 的用户无效：${userProblem}`)
}

export function validateProfile(name: string, profile: Profile): void {
  if (!text(name)) throw new Error('模板名称不能为空')
  if (!isPlainObject(profile.settings)) throw new Error(`模板 ${name} 的 settings 必须是 JSON 对象`)
  if (!isCredentialKey(profile.credentialKey)) throw new Error(`模板 ${name} 的密钥类型无效`)
  const env = profile.settings.env
  if (!isPlainObject(env)) throw new Error(`模板 ${name} 的 settings.env 必须是 JSON 对象`)
  const baseUrl = text(env.ANTHROPIC_BASE_URL)
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new Error(`模板 ${name} 必须填写完整有效的 http(s) Base URL`)
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.host) {
    throw new Error(`模板 ${name} 必须填写完整有效的 http(s) Base URL`)
  }
}

/**
 * A copy of `settings` with both credential fields taken out, the chosen one left as the
 * placeholder, and the credential found in the chosen field (empty when there is none).
 */
export function redactSettings(
  settings: Record<string, JsonValue>,
  credentialKey: CredentialKey
): { settings: Record<string, JsonValue>; secret: string } {
  if (!isPlainObject(settings)) throw new Error('settings.json 必须是 JSON 对象')
  const result = structuredClone(settings) as Record<string, JsonValue>
  const env = isPlainObject(result.env) ? { ...result.env } : {}
  result.env = env
  let secret = ''
  for (const key of CREDENTIAL_KEYS) {
    const value = env[key]
    // An empty or placeholder value is left as it is, exactly as the standalone app does.
    if (value && value !== SECRET_PLACEHOLDER) {
      if (key === credentialKey && typeof value === 'string') secret = value
      delete env[key]
    }
  }
  env[credentialKey] = SECRET_PLACEHOLDER
  return { settings: result, secret }
}

export type ProfileMatch = { name: string; sameModel: boolean; sameKey?: boolean }

/**
 * The model a configuration puts in effect. Claude Code lets `ANTHROPIC_MODEL` in env win over
 * the `model` key, so a node with `"model": "haiku"` and `ANTHROPIC_MODEL` set runs the latter;
 * showing the `model` key there would name a model that is not in use.
 */
export function effectiveModel(env: unknown, model: unknown): string {
  return (isPlainObject(env) ? text(env.ANTHROPIC_MODEL) : '') || text(model)
}

/**
 * The profile a node already uses: the one with the same Base URL (a trailing slash does not
 * matter). When several share it, the ones whose key is also the node's come first (two
 * templates can differ by nothing but their key), then the one whose model is also the node's;
 * otherwise the first, with `sameModel: false` to say that only the provider is the same.
 *
 * `keyHashes` maps a profile name to the digest of its key, as the node reports its own.
 */
export function matchProfile(
  status: Pick<NodeStatus, 'baseUrl' | 'model'> & { credentialHash?: string },
  profiles: Record<string, Profile>,
  keyHashes: Readonly<Record<string, string>> = {}
): ProfileMatch | null {
  const baseUrl = text(status.baseUrl).replace(/\/+$/, '')
  const model = text(status.model)
  if (!baseUrl) return null
  const sameUrl = Object.entries(profiles).filter(([, profile]) => {
    const env = isPlainObject(profile.settings.env) ? profile.settings.env : {}
    return text(env.ANTHROPIC_BASE_URL).replace(/\/+$/, '') === baseUrl
  })
  if (sameUrl.length === 0) return null
  // Known keys make the choice exact; without them only the provider and the model can be compared.
  const hash = text(status.credentialHash)
  const comparable = hash !== '' && sameUrl.some(([name]) => keyHashes[name] !== undefined)
  const sameKey = comparable ? sameUrl.filter(([name]) => keyHashes[name] === hash) : []
  const candidates = sameKey.length > 0 ? sameKey : sameUrl
  const flag = comparable ? { sameKey: sameKey.length > 0 } : {}
  for (const [name, profile] of candidates) {
    const env = isPlainObject(profile.settings.env) ? profile.settings.env : {}
    const profileModel = effectiveModel(env, profile.settings.model)
    if (profileModel === model) return { name, sameModel: true, ...flag }
  }
  return { name: candidates[0]![0], sameModel: false, ...flag }
}

