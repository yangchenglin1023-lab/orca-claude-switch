// What the plugin runs on a node, and what it answers. `src/remote.py` is the standalone app's
// script, byte for byte: it is piped to `python3 -` over SSH (and was run in-process for the
// local node there). src/local.ts does the same four actions on this computer, in Node.
import { readFileSync } from 'node:fs'
import type { JsonValue } from './model.ts'

export type ShowPayload = { action: 'show'; root?: string }
export type ListBackupsPayload = { action: 'list_backups'; root?: string }
export type RestorePayload = {
  action: 'restore'
  root?: string
  settings_backup?: string
  claude_json_backup?: string
}
export type ApplyPayload = {
  action: 'apply'
  root?: string
  settings: Record<string, JsonValue>
  preserve_remote: boolean
  /** Top-level sections of the template to leave out: the node keeps its own. */
  skip_top_level?: string[]
  /**
   * Also write .claude.json: mark onboarding done and approve the API key, so Claude Code
   * does not ask. Only when the person asked for it; left out, .claude.json is not touched.
   */
  approve_claude_json?: boolean
}
/** One minimal request to the provider, to see whether the key and the model are accepted. */
export type VerifyPayload = {
  action: 'verify'
  base_url: string
  credential_key: string
  credential: string
  model: string
}
export type RawVerify = { ok: boolean; status: number; detail: string }
export type Payload = ShowPayload | ListBackupsPayload | RestorePayload | ApplyPayload | VerifyPayload

/** The `show` answer, in the script's own field names; no credential is ever in it. */
export type RawShow = {
  exists: boolean
  path: string
  hostname: string
  user: string
  base_url: string
  model: string
  credential: string
  credential_type: string
  /** SHA-256 of the credential, as the script computes it; empty when there is none. */
  credential_hash: string
  context: string
  effort_level: string
  /** What the names Opus, Sonnet and Haiku resolve to on the node; '' when a name is not set. */
  opus_model?: string
  sonnet_model?: string
  haiku_model?: string
  hooks_present: boolean
  env_keys: string[]
  onboarding: boolean
  api_key_approved: boolean
  api_key_rejected: boolean
  settings: Record<string, JsonValue>
  claude_json_size: number
}

export type RawBackup = { kind: 'settings' | 'claude_json'; name: string; path: string; size: number; mtime: string }
export type RawBackups = { backups: RawBackup[]; settings_path: string; claude_json_path: string }
export type RawRestore = { restored: string[]; previous_backups: string[]; path: string; base_url: string; model: string }
export type RawApply = {
  path: string
  base_url: string
  model: string
  settings_backup: string | null
  claude_json_backup: string | null
}

export const RESULT_PREFIX = 'CLAUDE_SWITCH_RESULT='
const PAYLOAD_LINE = 'data = json.load(sys.stdin)'

let script: string | null = null

/** The Python source of src/remote.py, read once. */
export function remoteScript(): string {
  if (script === null) {
    try {
      script = readFileSync(new URL('./remote.py', import.meta.url), 'utf8')
    } catch (error) {
      throw new Error(`无法读取随插件附带的 remote.py：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!script.includes(PAYLOAD_LINE)) throw new Error('remote.py 与插件版本不匹配（缺少读取参数的语句）')
  }
  return script
}

/**
 * The source piped to the node's python: the script with the payload embedded as base64.
 * Python reads a program from stdin until end of file, so the payload cannot follow it there;
 * and the credential must never reach a command line, where `ps` would show it.
 */
export function buildSource(payload: Payload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
  return `import base64\n${remoteScript().replace(PAYLOAD_LINE, `data = json.loads(base64.b64decode('${encoded}').decode('utf-8'))`)}`
}

/**
 * Takes the payload out of text a node sent back. The payload travels as one long base64
 * literal in the script, and a Python traceback that quotes that line would otherwise put the
 * API key into an error message, the panel and the logs.
 */
export function redactPayload(text: string): string {
  return text.replace(/[A-Za-z0-9+/]{64,}={0,2}/g, '<已隐藏>')
}

/** The script's answer from a finished run. Throws Error with what the node said when it failed. */
export function parseOutput(stdout: string, stderr: string, code: number | null, label: string): unknown {
  if (code !== 0) {
    let detail = redactPayload((stderr || stdout).trim())
    if (detail.length > 3000) detail = detail.slice(-3000)
    throw new Error(`${label}失败（退出码 ${code}）：\n${detail || '未返回详细错误'}`)
  }
  const lines = stdout.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!
    if (line.startsWith(RESULT_PREFIX)) return JSON.parse(line.slice(RESULT_PREFIX.length))
  }
  const detail = redactPayload((stderr || stdout).trim().slice(-1000))
  throw new Error(
    '没有返回有效结果；请确认目标已安装 python3，且登录后可直接执行命令。' + (detail ? `\n输出：${detail}` : '')
  )
}

/** True when the node answered that it has no `python3`, so `python` is worth a try. */
export function isPythonMissing(code: number | null, stderr: string): boolean {
  return code === 127 || /python3: (command )?not found/i.test(stderr) || /No such file or directory.*python3/i.test(stderr)
}
