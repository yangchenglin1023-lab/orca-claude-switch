// Bringing nodes and templates in from elsewhere: the standalone ClaudeRemoteSwitch app
// (its config.json, and its DPAPI key store when asked), ~/.ssh/config, and Orca's own host list.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { isCredentialKey, isPlainObject, LOCAL_NODE_NAME, type CredentialKey, type Node, type OrcaHost, type Profile } from './model.ts'

export const LEGACY_APP = 'ClaudeRemoteSwitch'

/** Whether `file` is a file; false when it is missing or cannot be read. Looks, does not open. */
export function fileExists(file: string): Promise<boolean> {
  return stat(file).then((info) => info.isFile(), () => false)
}

/** Where the standalone app keeps its files. */
export function legacyDir(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform = process.platform): string {
  const base =
    env.APPDATA ??
    env.AppData ??
    (platform === 'win32' ? path.join(home, 'AppData', 'Roaming') : path.join(home, '.config'))
  return path.join(base, LEGACY_APP)
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** The standalone app's config.json, in this plugin's shapes. */
export function parseLegacyConfig(text: string): { nodes: Node[]; profiles: Record<string, Profile>; problems: string[] } {
  const problems: string[] = []
  const nodes: Node[] = []
  const profiles: Record<string, Profile> = {}
  let raw: unknown
  try {
    raw = JSON.parse(stripBom(text))
  } catch (error) {
    throw new Error(`无法读取配置：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isPlainObject(raw)) throw new Error('配置不是 JSON 对象')
  if (Array.isArray(raw.servers)) {
    for (const item of raw.servers) {
      if (!isPlainObject(item)) continue
      const name = str(item.name)
      const host = str(item.host)
      if (!name || !host || name === LOCAL_NODE_NAME) {
        problems.push(`忽略了一条无效的服务器记录${name ? `：${name}` : ''}`)
        continue
      }
      nodes.push({
        name,
        host,
        user: str(item.user),
        port: Number(item.port) || 0,
        identityFile: str(item.identity_file),
        remoteHome: str(item.remote_home)
      })
    }
  }
  if (isPlainObject(raw.profiles)) {
    for (const [name, item] of Object.entries(raw.profiles)) {
      if (!str(name) || !isPlainObject(item) || !isCredentialKey(item.credential_key)) {
        problems.push(`忽略了一条无效的模板记录：${name}`)
        continue
      }
      if (!isPlainObject(item.settings) || !isPlainObject(item.settings.env)) {
        problems.push(`忽略了一条 settings/env 不完整的模板：${name}`)
        continue
      }
      profiles[name] = { credentialKey: item.credential_key as CredentialKey, settings: item.settings }
    }
  }
  return { nodes, profiles, problems }
}

/**
 * The PowerShell that unprotects the standalone app's key store. The bytes are DPAPI-protected
 * for the current Windows user, so this runs as that user and prints the plaintext as base64;
 * nothing is written anywhere.
 */
export function dpapiScript(file: string): string {
  const literal = file.replace(/'/g, "''")
  return [
    '$ErrorActionPreference = \'Stop\'',
    'Add-Type -AssemblyName System.Security',
    `$json = Get-Content -Raw -LiteralPath '${literal}' | ConvertFrom-Json`,
    '$blob = [Convert]::FromBase64String($json.data)',
    '$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($plain))'
  ].join('\n')
}

export type SpawnLike = (file: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => ChildProcess

function runProcess(
  file: string,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv; timeoutMs: number; spawn?: SpawnLike }
): Promise<{ code: number | null; stdout: string; stderr: string; spawnError: string | null }> {
  return new Promise((resolve) => {
    let settled = false
    let child: ChildProcess
    const finish = (result: { code: number | null; stdout: string; stderr: string; spawnError: string | null }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Already gone.
      }
      finish({ code: null, stdout: '', stderr: '', spawnError: '执行超时' })
    }, options.timeoutMs)
    try {
      child = (options.spawn ?? (spawn as SpawnLike))(file, args, {
        env: options.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      })
    } catch (error) {
      finish({ code: null, stdout: '', stderr: '', spawnError: error instanceof Error ? error.message : String(error) })
      return
    }
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => err.push(chunk))
    child.stdout?.on('error', () => {})
    child.stderr?.on('error', () => {})
    child.on('error', (error) => finish({ code: null, stdout: '', stderr: '', spawnError: error.message }))
    child.on('close', (code) =>
      finish({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), spawnError: null })
    )
  })
}

/** The standalone app's API keys, by profile name. Windows only; throws when it cannot. */
export async function decryptLegacySecrets(
  file: string,
  deps: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; spawn?: SpawnLike } = {}
): Promise<Record<string, string>> {
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32') throw new Error('导入密钥目前仅支持 Windows')
  if (!(await fileExists(file))) return {}
  const env = deps.env ?? process.env
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
  const candidates = [
    path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell.exe'
  ]
  const encoded = Buffer.from(dpapiScript(file), 'utf16le').toString('base64')
  let lastError = '未找到 PowerShell'
  for (const shell of candidates) {
    const result = await runProcess(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      env,
      timeoutMs: 30_000,
      spawn: deps.spawn
    })
    if (result.spawnError) {
      lastError = result.spawnError
      continue
    }
    if (result.code !== 0) {
      throw new Error(`无法解密本机密钥库：${(result.stderr || result.stdout).trim().slice(-500) || `退出码 ${result.code}`}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(Buffer.from(result.stdout.trim(), 'base64').toString('utf8'))
    } catch {
      throw new Error('无法解密本机密钥库：返回的内容不是预期的 JSON')
    }
    if (!isPlainObject(parsed)) throw new Error('无法解密本机密钥库：返回的内容不是预期的 JSON')
    const secrets: Record<string, string> = {}
    for (const [name, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value) secrets[name] = value
    }
    return secrets
  }
  throw new Error(`无法解密本机密钥库：${lastError}`)
}

/** One `Host` block of an ssh_config: its alias and the settings that block gives it. */
export type SshHost = { alias: string; hostName?: string; user?: string; port?: number; identityFile?: string }

/**
 * The `Host` blocks of an ssh_config, in order, one entry per plain alias. Patterns (`*`, `?`,
 * `!…`) are left out, and so is everything after a `Match` until the next `Host`, since a match
 * block's settings are conditional. Within a block the first value of a keyword wins, as ssh
 * does. A setting the block does not give is left out: ssh still reads the real file itself.
 */
export function parseSshConfigHosts(text: string): SshHost[] {
  const hosts: SshHost[] = []
  const byAlias = new Map<string, SshHost>()
  let block: SshHost[] = []
  let inMatch = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    // `Key=Value` and `Key Value` are both valid.
    const tokens = line.replace(/^([A-Za-z][A-Za-z0-9]*)(\s*=\s*|\s+)/, '$1 ').split(/\s+/)
    const keyword = tokens[0]!.toLowerCase()
    const value = tokens[1]
    if (keyword === 'host') {
      inMatch = false
      block = []
      for (const pattern of tokens.slice(1)) {
        if (/[*?!\[\]]/.test(pattern)) continue
        let host = byAlias.get(pattern)
        if (!host) {
          host = { alias: pattern }
          byAlias.set(pattern, host)
          hosts.push(host)
        }
        block.push(host)
      }
    } else if (keyword === 'match') {
      inMatch = true
      block = []
    } else if (!inMatch && value !== undefined) {
      for (const host of block) {
        if (keyword === 'hostname') host.hostName ??= value
        else if (keyword === 'user') host.user ??= value
        else if (keyword === 'port') {
          const port = Number(value)
          if (Number.isInteger(port) && port > 0) host.port ??= port
        } else if (keyword === 'identityfile') host.identityFile ??= value
      }
    }
  }
  return hosts
}

/** The plain host aliases in an ssh_config, once each, in order. */
export function parseSshConfig(text: string): string[] {
  return parseSshConfigHosts(text).map((host) => host.alias)
}

/** Where Orca's own CLI may be, best first: the launcher beside the running app, then PATH. */
export function orcaCliCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  resourcesPath?: string | null,
  execPath?: string | null
): string[] {
  const p = platform === 'win32' ? path.win32 : path.posix
  const names = platform === 'win32' ? ['orca.exe'] : platform === 'linux' ? ['orca-ide', 'orca'] : ['orca']
  const candidates: string[] = []
  const add = (file: string): void => {
    if (!candidates.includes(file)) candidates.push(file)
  }
  if (resourcesPath) for (const name of names) add(p.join(resourcesPath, 'bin', name))
  if (execPath) for (const name of names) add(p.join(p.dirname(execPath), 'resources', 'bin', name))
  const delimiter = platform === 'win32' ? ';' : ':'
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir || !p.isAbsolute(dir)) continue
    for (const name of names) add(p.join(dir, name))
  }
  return candidates
}

export type CliRunner = (args: readonly string[]) => Promise<{ ok: boolean; stdout: string; error?: string }>

/** Whether this machine has the Orca CLI the worker can run. */
export function hasOrcaCli(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  return orcaCliCandidates(platform, env, (process as { resourcesPath?: string }).resourcesPath, process.execPath).some((candidate) =>
    existsSync(candidate)
  )
}

/** Runs Orca's CLI from the worker, the way the bundled plugins do. */
export function createCliRunner(deps: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; spawn?: SpawnLike } = {}): CliRunner {
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  return async (args) => {
    const candidates = orcaCliCandidates(platform, env, (process as { resourcesPath?: string }).resourcesPath, process.execPath)
    let file: string | null = null
    for (const candidate of candidates) {
      if (await fileExists(candidate)) {
        file = candidate
        break
      }
    }
    if (!file) return { ok: false, stdout: '', error: '未找到 Orca 命令行（orca）' }
    const childEnv = { ...env }
    if (platform === 'win32' && !Object.keys(childEnv).some((key) => key.toUpperCase() === 'APPDATA')) {
      // The CLI needs it to find the running app; a worker does not always get it.
      childEnv.APPDATA = path.win32.join(env.USERPROFILE ?? env.HomePath ?? '', 'AppData', 'Roaming')
    }
    const result = await runProcess(file, args, { env: childEnv, timeoutMs: 20_000, spawn: deps.spawn })
    if (result.spawnError) return { ok: false, stdout: '', error: result.spawnError }
    if (result.code !== 0) return { ok: false, stdout: result.stdout, error: (result.stderr || result.stdout).trim().slice(-500) || `退出码 ${result.code}` }
    return { ok: true, stdout: result.stdout }
  }
}

/** One row of `orca host list --json`, with Orca's own kind. */
export type HostFact = { kind: 'local' | 'ssh' | 'environment'; id: string; name: string; connected: boolean }
/** One row of `orca environment list --json`: a paired Orca server. */
export type EnvironmentFact = { id: string; name: string; runtimeId?: string; sshTargetId?: string }

function listOf(stdout: string, key: string, what: string): unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new Error(`${what}不是预期的 JSON`)
  }
  const items = isPlainObject(parsed) && isPlainObject(parsed.result) ? parsed.result[key] : undefined
  if (!Array.isArray(items)) throw new Error(`${what}不是预期的 JSON`)
  return items
}

export function parseHostList(stdout: string): HostFact[] {
  const out: HostFact[] = []
  for (const item of listOf(stdout, 'hosts', 'Orca 主机列表')) {
    if (!isPlainObject(item)) continue
    const name = str(item.name)
    const id = str(item.id)
    const kind = item.kind === 'ssh' || item.kind === 'environment' || item.kind === 'local' ? item.kind : null
    if (!name || !id || !kind) continue
    out.push({ kind, id, name, connected: item.connected === true })
  }
  return out
}

export function parseEnvironmentList(stdout: string): EnvironmentFact[] {
  const out: EnvironmentFact[] = []
  for (const item of listOf(stdout, 'environments', 'Orca 环境列表')) {
    if (!isPlainObject(item)) continue
    const id = str(item.id)
    const name = str(item.name)
    if (!id || !name) continue
    const deployment = isPlainObject(item.orcadDeployment) ? item.orcadDeployment : {}
    const runtimeId = str(item.runtimeId)
    const sshTargetId = str(deployment.sshTargetId)
    out.push({ id, name, ...(runtimeId ? { runtimeId } : {}), ...(sshTargetId ? { sshTargetId } : {}) })
  }
  return out
}

/** The projects set up on one Orca host, from `orca project setups --json`. */
export function parseProjectSetups(stdout: string): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = []
  for (const item of listOf(stdout, 'setups', 'Orca 项目列表')) {
    if (!isPlainObject(item)) continue
    const name = str(item.displayName)
    if (name) out.push({ name, path: str(item.path) })
  }
  return out
}

/** The SSH targets from `orca host list --json`, for the panel. */
export function parseOrcaHosts(stdout: string): OrcaHost[] {
  return parseHostList(stdout)
    .filter((host) => host.kind !== 'environment')
    .map((host) => ({ name: host.name, kind: host.kind === 'ssh' ? ('ssh' as const) : ('local' as const), connected: host.connected }))
}

/** This plugin's own key (`<publisher>.<id>`), from `orca plugin list --json`. */
export function findPluginKey(stdout: string, id: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return null
  }
  const plugins = isPlainObject(parsed) && isPlainObject(parsed.result) ? parsed.result.plugins : undefined
  if (!Array.isArray(plugins)) return null
  const suffix = `.${id}`
  const matches = plugins
    .filter((item): item is { pluginKey: string; isDev?: boolean } => isPlainObject(item) && typeof item.pluginKey === 'string')
    .filter((item) => item.pluginKey.endsWith(suffix))
  // A development folder stands in for an installed copy with the same key, so there is one.
  return matches.length === 1 ? matches[0]!.pluginKey : null
}

/** Reads a text file, or null when it is not there. */
export async function readTextIfPresent(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null
    throw error
  }
}
