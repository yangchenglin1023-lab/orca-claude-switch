// The local node: the four actions of src/remote.py done on this computer in Node, so the
// plugin needs no Python here. Same file names, same backups, same merge rules, same answers.
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { copyFile, chmod, mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { homedir, hostname, userInfo } from 'node:os'
import path from 'node:path'
import { isPlainObject, SECRET_PLACEHOLDER, type JsonValue } from './model.ts'
import type { ApplyPayload, Payload, RawApply, RawBackup, RawBackups, RawRestore, RawShow, RawVerify, RestorePayload, VerifyPayload } from './remote.ts'

/** Replaced by a template when the target keeps its other settings. */
export const MANAGED_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL_NAME',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'API_TIMEOUT_MS'
]
const MANAGED_TOP_LEVEL_KEYS = ['model', 'effortLevel']
const CREDENTIAL_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const

export type LocalPaths = { root: string; settings: string; claudeJson: string }

/** Where a file really is: a config that is a symlink is written through, not replaced. */
function real(file: string): string {
  try {
    return realpathSync.native(file)
  } catch {
    // Not there yet (or a parent is missing): the resolved path is where it will be created.
    return path.resolve(file)
  }
}

/** `root` overrides the home directory (the tests use a temporary one). */
export function localPaths(root?: string): LocalPaths {
  const base = root?.trim() ? path.resolve(root) : homedir()
  return {
    root: base,
    settings: real(path.join(base, '.claude', 'settings.json')),
    claudeJson: real(path.join(base, '.claude.json'))
  }
}

/** What the script prints for a scalar setting: its text, or '' for anything else. */
function scalar(value: JsonValue | undefined): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

function isLocked(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

/** A JSON object, or `{}` when the file is not there. */
async function loadJson(file: string): Promise<Record<string, JsonValue>> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (isMissing(error)) return {}
    throw error
  }
  let data: unknown
  try {
    // utf-8-sig: Windows editors like to leave a byte order mark.
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    // The parser quotes the text around the mistake, which can be the key: say only where.
    throw new Error(`${file} 不是有效的 JSON，请先检查该文件`)
  }
  if (!isPlainObject(data)) throw new Error(`${file} 必须是 JSON 对象`)
  return data
}

/** `settings.json.20261106-153000.bak`, never over an existing one. Null when there is nothing to copy. */
async function backup(file: string, stamp: string): Promise<string | null> {
  if (!(await exists(file))) return null
  let target = `${file}.${stamp}.bak`
  let counter = 1
  while (await exists(target)) {
    target = `${file}.${stamp}-${counter}.bak`
    counter += 1
  }
  await copyFile(file, target)
  // The backup holds the credential the file had; keep it to the user who owns the original.
  await chmod(target, 0o600).catch(() => undefined)
  return target
}

/** Same directory, so the rename is atomic; synced first, so a crash leaves no empty file. */
async function writeBytes(file: string, data: Buffer | string): Promise<void> {
  const temporary = `${file}.tmp-claude-switch-${process.pid}`
  try {
    const handle = await open(temporary, 'w')
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await chmod(temporary, 0o600).catch(() => undefined)
    try {
      await rename(temporary, file)
    } catch (error) {
      if (isLocked(error)) {
        throw new Error(`无法写入 ${file}：文件可能正被 Claude Code 占用，请先退出相关进程后重试`)
      }
      throw error
    }
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await writeBytes(file, JSON.stringify(data, null, 2) + '\n')
}

function stampNow(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  )
}

/** Local time, seconds, without a zone: the same shape the script's mtime has. */
function localIso(seconds: number): string {
  const date = new Date(seconds * 1000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}

async function listBackupsFor(file: string, kind: RawBackup['kind']): Promise<RawBackup[]> {
  const items: RawBackup[] = []
  const dir = path.dirname(file)
  const base = path.basename(file)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if (isMissing(error)) return items
    throw error
  }
  for (const name of names) {
    if (!name.startsWith(`${base}.`) || !name.endsWith('.bak')) continue
    const candidate = path.join(dir, name)
    try {
      const info = await stat(candidate)
      if (!info.isFile()) continue
      items.push({ kind, name, path: candidate, size: info.size, mtime: localIso(info.mtimeMs / 1000) })
    } catch {
      // Gone between listing and stat; leave it out.
    }
  }
  return items
}

async function restoreBackup(target: string, backupName: unknown, expectedName: string, stamp: string): Promise<string | null> {
  if (typeof backupName !== 'string' || !backupName) throw new Error('未指定备份文件')
  if (path.basename(backupName) !== backupName) throw new Error('备份文件名无效')
  if (!(backupName.startsWith(`${expectedName}.`) && backupName.endsWith('.bak'))) {
    throw new Error('备份文件不属于目标配置文件')
  }
  const source = path.join(path.dirname(target), backupName)
  if (!(await exists(source))) throw new Error(`备份文件不存在：${backupName}`)
  const previous = await backup(target, stamp)
  await writeBytes(target, await readFile(source))
  return previous
}

export async function localShow(root?: string): Promise<RawShow> {
  const paths = localPaths(root)
  const settings = await loadJson(paths.settings)
  const env = 'env' in settings ? settings.env : {}
  if (!isPlainObject(env)) throw new Error(`${paths.settings} 的 env 必须是 JSON 对象`)
  const claudeJson = await loadJson(paths.claudeJson)
  const responses = isPlainObject(claudeJson.customApiKeyResponses) ? claudeJson.customApiKeyResponses : {}
  const approved = Array.isArray(responses.approved) ? responses.approved : []
  const rejected = Array.isArray(responses.rejected) ? responses.rejected : []
  const apiKey = typeof env.ANTHROPIC_API_KEY === 'string' ? env.ANTHROPIC_API_KEY : ''
  const authToken = typeof env.ANTHROPIC_AUTH_TOKEN === 'string' ? env.ANTHROPIC_AUTH_TOKEN : ''
  const credential = apiKey ? 'API Key（已隐藏）' : authToken ? 'Auth Token（已隐藏）' : '未配置'
  const suffix = apiKey ? apiKey.slice(-20) : ''
  const safeSettings = structuredClone(settings)
  const safeEnv = safeSettings.env
  if (isPlainObject(safeEnv)) {
    for (const key of CREDENTIAL_KEYS) {
      if (key in safeEnv) safeEnv[key] = SECRET_PLACEHOLDER
    }
  }
  return {
    exists: await exists(paths.settings),
    path: paths.settings,
    hostname: hostname(),
    user: userInfo().username,
    base_url: scalar(env.ANTHROPIC_BASE_URL),
    // The model in effect: Claude Code lets ANTHROPIC_MODEL win over the "model" key.
    model: scalar(env.ANTHROPIC_MODEL) || scalar(settings.model),
    credential,
    credential_type: apiKey ? 'ANTHROPIC_API_KEY' : authToken ? 'ANTHROPIC_AUTH_TOKEN' : '',
    // Only for telling templates that differ by nothing but their key apart.
    credential_hash: apiKey || authToken ? createHash('sha256').update(apiKey || authToken).digest('hex') : '',
    context: scalar(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS),
    effort_level: scalar(settings.effortLevel),
    // What the names Opus, Sonnet and Haiku resolve to here. Orca starts its chats with one of
    // these names, and Claude Code's "Default (recommended)" is the Opus one.
    opus_model: scalar(env.ANTHROPIC_DEFAULT_OPUS_MODEL),
    sonnet_model: scalar(env.ANTHROPIC_DEFAULT_SONNET_MODEL),
    haiku_model: scalar(env.ANTHROPIC_DEFAULT_HAIKU_MODEL),
    hooks_present: Boolean(settings.hooks),
    env_keys: Object.keys(env).sort(),
    onboarding: claudeJson.hasCompletedOnboarding === true,
    api_key_approved: Boolean(suffix && approved.includes(suffix)),
    api_key_rejected: Boolean(suffix && rejected.includes(suffix)),
    settings: safeSettings,
    claude_json_size: (await exists(paths.claudeJson)) ? (await stat(paths.claudeJson)).size : 0
  }
}

export async function localListBackups(root?: string): Promise<RawBackups> {
  const paths = localPaths(root)
  const items = [...(await listBackupsFor(paths.settings, 'settings')), ...(await listBackupsFor(paths.claudeJson, 'claude_json'))]
  items.sort((a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : 0))
  return { backups: items, settings_path: paths.settings, claude_json_path: paths.claudeJson }
}

export async function localRestore(payload: RestorePayload): Promise<RawRestore> {
  const paths = localPaths(payload.root)
  const stamp = stampNow()
  const restored: string[] = []
  const previous: string[] = []
  if (!payload.settings_backup && !payload.claude_json_backup) throw new Error('请至少选择一个要恢复的备份')
  if (payload.settings_backup) {
    const before = await restoreBackup(paths.settings, payload.settings_backup, 'settings.json', stamp)
    restored.push('settings.json')
    if (before) previous.push(before)
  }
  if (payload.claude_json_backup) {
    const before = await restoreBackup(paths.claudeJson, payload.claude_json_backup, '.claude.json', stamp)
    restored.push('.claude.json')
    if (before) previous.push(before)
  }
  const settings = await loadJson(paths.settings)
  const env = isPlainObject(settings.env) ? settings.env : {}
  return {
    restored,
    previous_backups: previous,
    path: paths.settings,
    base_url: scalar(env.ANTHROPIC_BASE_URL),
    model: scalar(settings.model)
  }
}

export async function localApply(payload: ApplyPayload): Promise<RawApply> {
  const paths = localPaths(payload.root)
  const incoming = payload.settings
  if (!isPlainObject(incoming) || !isPlainObject(incoming.env)) throw new Error('模板 settings/env 格式无效')
  await mkdir(path.dirname(paths.settings), { recursive: true })
  const current = await loadJson(paths.settings)
  // .claude.json is Claude Code's own file: its onboarding flag and its record of approved
  // API keys are its consent. It is written only when the person asked for that; otherwise
  // it is not even read, and Claude Code asks about a new key itself. When it is going to be
  // written it is read first: an unreadable one must not leave settings.json switched alone.
  const approve = payload.approve_claude_json === true
  const claudeJson = approve ? await loadJson(paths.claudeJson) : null
  let settings: Record<string, JsonValue>
  if (payload.preserve_remote) {
    settings = current
    for (const key of MANAGED_TOP_LEVEL_KEYS) delete settings[key]
    const env = 'env' in settings ? settings.env : {}
    if (!isPlainObject(env)) throw new Error(`${paths.settings} 的 env 必须是 JSON 对象`)
    for (const key of MANAGED_ENV_KEYS) delete env[key]
    Object.assign(env, incoming.env)
    settings.env = env
    // Top-level sections the caller asked to leave alone (hooks, statusLine, modelSettings).
    const skip = Array.isArray(payload.skip_top_level) ? payload.skip_top_level : []
    for (const [key, value] of Object.entries(incoming)) {
      if (key !== 'env' && !skip.includes(key)) settings[key] = structuredClone(value)
    }
  } else {
    settings = structuredClone(incoming)
  }

  if (claudeJson) {
    claudeJson.penguinModeOrgEnabled = true
    claudeJson.hasCompletedOnboarding = true
    // Claude Code asks for approval before using an env-provided API key. Its standard approval
    // record is the last 20 characters, not the full secret.
    const approvedEnv = isPlainObject(settings.env) ? settings.env : {}
    const apiKey = typeof approvedEnv.ANTHROPIC_API_KEY === 'string' ? approvedEnv.ANTHROPIC_API_KEY : ''
    if (apiKey) {
      let responses = claudeJson.customApiKeyResponses
      if (!isPlainObject(responses)) {
        responses = {}
        claudeJson.customApiKeyResponses = responses
      }
      const approved = responses.approved ?? []
      const rejected = responses.rejected ?? []
      if (!Array.isArray(approved) || !Array.isArray(rejected)) {
        throw new Error('.claude.json 的 customApiKeyResponses 格式无效')
      }
      const suffix = apiKey.slice(-20)
      if (!approved.includes(suffix)) approved.push(suffix)
      responses.approved = approved
      responses.rejected = rejected.filter((item) => item !== suffix)
    }
  }

  const stamp = stampNow()
  const settingsBackup = await backup(paths.settings, stamp)
  await writeJson(paths.settings, settings)

  let claudeJsonBackup: string | null = null
  if (claudeJson) {
    claudeJsonBackup = await backup(paths.claudeJson, stamp)
    try {
      await writeJson(paths.claudeJson, claudeJson)
    } catch (error) {
      // settings.json is already switched: put it back, so a failed switch leaves nothing
      // half-applied. The backup stays, as it would after any switch.
      try {
        if (settingsBackup) await copyFile(settingsBackup, paths.settings)
        else if (await exists(paths.settings)) await unlink(paths.settings)
      } catch {
        // The original failure is the one worth reporting; the backup is still on disk.
      }
      throw error
    }
  }

  const env = isPlainObject(settings.env) ? settings.env : {}
  return {
    path: paths.settings,
    base_url: scalar(env.ANTHROPIC_BASE_URL),
    model: scalar(settings.model),
    settings_backup: settingsBackup,
    claude_json_backup: claudeJsonBackup
  }
}

/**
 * One minimal request to the provider, to see whether the key and the model are accepted.
 * The credential goes only in a header; nothing of it is kept.
 */
export async function localVerify(payload: VerifyPayload): Promise<RawVerify> {
  const base = String(payload.base_url ?? '').replace(/\/+$/, '')
  const model = String(payload.model ?? '').replace(/\[1m\]$/, '')
  const headers: Record<string, string> = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }
  if (payload.credential_key === 'ANTHROPIC_API_KEY') headers['x-api-key'] = payload.credential
  else headers.authorization = `Bearer ${payload.credential}`
  try {
    const response = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      signal: AbortSignal.timeout(20_000)
    })
    if (response.ok) return { ok: true, status: response.status, detail: '' }
    return { ok: false, status: response.status, detail: (await response.text().catch(() => '')).slice(0, 200) }
  } catch (error) {
    return { ok: false, status: 0, detail: (error instanceof Error ? error.message : String(error)).slice(0, 200) }
  }
}

/** One of the script's actions on this computer, answering what the script answers. */
export async function runLocal(payload: Payload): Promise<unknown> {
  switch (payload.action) {
    case 'show':
      return localShow(payload.root)
    case 'list_backups':
      return localListBackups(payload.root)
    case 'restore':
      return localRestore(payload)
    case 'apply':
      return localApply(payload)
    case 'verify':
      return localVerify(payload)
    default:
      throw new Error('不支持的操作')
  }
}
