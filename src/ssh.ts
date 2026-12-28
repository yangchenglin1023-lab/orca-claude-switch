// Reaching a remote node: the Windows OpenSSH client (or the system's ssh), with the same
// options the standalone app uses, running src/remote.py through `python3 -` on the node.
import { spawn, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { sshNameProblem, type Node } from './model.ts'
import { buildSource, isPythonMissing, parseOutput, type Payload } from './remote.ts'

export type RunOptions = { timeoutMs: number; signal?: AbortSignal }

export type SshDeps = {
  spawn?: typeof spawn
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: () => string
  now?: () => number
  /** Overrides the lookup of the ssh executable (the tests pass one). */
  sshPath?: () => string | null
}

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** The ssh executable: the one Windows ships with, else the first on PATH. Null when there is none. */
export function resolveSsh(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string | null {
  const win = platform === 'win32'
  const names = win ? ['ssh.exe'] : ['ssh']
  const candidates: string[] = []
  if (win) {
    const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
    candidates.push(path.win32.join(root, 'System32', 'OpenSSH', 'ssh.exe'))
  }
  const delimiter = win ? ';' : ':'
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue
    for (const name of names) candidates.push(path.join(dir, name))
  }
  return candidates.find(isFile) ?? null
}

/** `~/.ssh/id_rsa` and `%USERPROFILE%\...` as the user typed them, to a path. */
export function expandHome(file: string, home: string): string {
  const text = file.trim()
  if (text === '~') return home
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(home, text.slice(2))
  if (text.startsWith('%USERPROFILE%') || text.startsWith('%userprofile%')) {
    return path.join(home, text.slice('%USERPROFILE%'.length).replace(/^[\\/]/, ''))
  }
  return text
}

/** `user@host`, or just `host` so the SSH config decides the user. */
export function sshTarget(node: Node): string {
  const host = node.host.trim()
  const user = node.user.trim()
  return user ? `${user}@${host}` : host
}

/**
 * The ssh arguments for a node. Port 0 and an empty user or key are left to ~/.ssh/config;
 * an empty key also lets the agent answer. `python` is the interpreter run on the node.
 */
export function sshArgs(node: Node, python: string, home: string): string[] {
  const host = node.host.trim()
  if (!host) throw new Error('服务器主机不能为空')
  // Checked here as well as when the node is saved: a node stored by an older version, or
  // one that came from a file, must not reach ssh with something that reads as an option.
  for (const [label, value] of [['主机', host], ['用户', node.user.trim()]] as const) {
    const problem = value ? sshNameProblem(value) : null
    if (problem) throw new Error(`SSH ${label}无效：${problem}`)
  }
  const port = Number(node.port) || 0
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('SSH 端口必须在 0～65535 之间（0 表示使用 SSH 配置）')
  }
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2'
  ]
  if (port) args.push('-p', String(port))
  const identity = node.identityFile.trim()
  if (identity) {
    const file = expandHome(identity, home)
    if (!isFile(file)) throw new Error(`SSH 私钥不存在：${file}`)
    args.push('-i', file, '-o', 'IdentitiesOnly=yes')
  }
  // `--` ends the options: what follows is the target and the command, whatever they look like.
  args.push('--', sshTarget(node), `${python} -`)
  return args
}

/** Ends a child and everything it started. */
function killTree(child: ChildProcess, platform: NodeJS.Platform, spawner: typeof spawn, env: NodeJS.ProcessEnv): void {
  if (platform === 'win32' && child.pid !== undefined) {
    const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
    try {
      const killer = spawner(path.win32.join(root, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        shell: false
      })
      killer.on('error', () => child.kill())
      return
    } catch {
      // Fall through to the plain kill.
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // Already gone.
  }
}

type Outcome = {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
  overflow: boolean
  /** The worker is stopping: the run was ended by `stop()`, not by anything the node did. */
  stopped: boolean
  spawnError: string | null
  durationMs: number
}

const emptyOutcome = (durationMs: number): Outcome => ({
  stdout: '',
  stderr: '',
  code: null,
  timedOut: false,
  overflow: false,
  stopped: false,
  spawnError: null,
  durationMs
})

/**
 * Runs payloads on remote nodes. One runner per worker: `stop()` ends every child it still has,
 * which the worker calls when Orca stops it.
 */
export function createSshRunner(deps: SshDeps = {}): {
  run: (node: Node, payload: Payload, options: RunOptions) => Promise<unknown>
  stop: () => void
} {
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  const home = deps.home ?? homedir
  const now = deps.now ?? Date.now
  const spawner = deps.spawn ?? spawn
  const running = new Map<ChildProcess, () => void>()

  const childEnv = (): NodeJS.ProcessEnv => {
    const out: NodeJS.ProcessEnv = { ...env }
    const has = (name: string): boolean =>
      Object.keys(out).some((key) => (platform === 'win32' ? key.toUpperCase() === name : key === name))
    const dir = home()
    // Orca starts a worker with a short list of variables; ssh needs the home directory to
    // find ~/.ssh/config and known_hosts.
    if (!has('HOME')) out.HOME = dir
    if (platform === 'win32') {
      if (!has('USERPROFILE')) out.USERPROFILE = dir
      if (!has('SYSTEMROOT')) out.SystemRoot = 'C:\\Windows'
    }
    return out
  }

  const once = (node: Node, payload: Payload, python: string, timeoutMs: number, signal: AbortSignal | undefined): Promise<Outcome> =>
    new Promise<Outcome>((resolve) => {
      const started = now()
      let child: ChildProcess | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      let settled = false

      const finish = (partial: Partial<Outcome>): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (child) running.delete(child)
        resolve({ ...emptyOutcome(now() - started), ...partial })
      }
      /** Ends the child now and settles at once: a grandchild may hold the pipes open long after. */
      const abandon = (partial: Partial<Outcome>): void => {
        if (settled) return
        if (child) {
          killTree(child, platform, spawner, env)
          child.stdout?.destroy()
          child.stderr?.destroy()
        }
        finish(partial)
      }
      const onAbort = (): void => abandon({})

      let file: string | null
      try {
        file = (deps.sshPath ?? (() => resolveSsh(platform, env)))()
        if (!file) throw new Error('未找到 ssh，请启用 Windows 的 OpenSSH 客户端')
        child = spawner(file, sshArgs(node, python, home()), {
          env: childEnv(),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell: false
        })
      } catch (error) {
        finish({ spawnError: error instanceof Error ? error.message : String(error) })
        return
      }
      const spawned = child
      running.set(spawned, () => abandon({ stopped: true }))
      if (signal?.aborted) {
        abandon({})
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const out: Buffer[] = []
      const err: Buffer[] = []
      let bytes = 0
      const collect = (sink: Buffer[]) => (chunk: Buffer) => {
        if (settled) return
        bytes += chunk.length
        if (bytes > MAX_OUTPUT_BYTES) {
          abandon({ overflow: true })
          return
        }
        sink.push(chunk)
      }
      spawned.stdout?.on('data', collect(out))
      spawned.stderr?.on('data', collect(err))
      spawned.stdout?.on('error', () => {})
      spawned.stderr?.on('error', () => {})
      // ssh may close the pipe before the script is written (a refused connection, say).
      spawned.stdin?.on('error', () => {})
      spawned.stdin?.end(buildSource(payload))
      timer = setTimeout(() => abandon({ timedOut: true }), timeoutMs)
      spawned.on('error', (error) => {
        // A process that never started does not emit 'close'.
        if (spawned.pid === undefined) finish({ spawnError: error.message })
      })
      spawned.on('close', (code) =>
        finish({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
      )
    })

  const check = (outcome: Outcome, timeoutMs: number, signal: AbortSignal | undefined): void => {
    if (signal?.aborted) throw new Error('任务已取消')
    if (outcome.timedOut) throw new Error(`连接或远端执行超过 ${Math.round(timeoutMs / 1000)} 秒，已取消`)
    if (outcome.overflow) throw new Error('节点返回的输出超过 8MB 上限，已取消')
    if (outcome.stopped) throw new Error('任务已取消')
    if (outcome.spawnError) throw new Error(outcome.spawnError)
  }

  const run = async (node: Node, payload: Payload, options: RunOptions): Promise<unknown> => {
    if (options.signal?.aborted) throw new Error('任务已取消')
    let outcome = await once(node, payload, 'python3', options.timeoutMs, options.signal)
    check(outcome, options.timeoutMs, options.signal)
    if (isPythonMissing(outcome.code, outcome.stderr)) {
      // Some distributions ship the interpreter as `python` only.
      outcome = await once(node, payload, 'python', options.timeoutMs, options.signal)
      check(outcome, options.timeoutMs, options.signal)
    }
    return parseOutput(outcome.stdout, outcome.stderr, outcome.code, 'SSH 执行')
  }

  return {
    run,
    stop: () => {
      for (const abandon of [...running.values()]) abandon()
      running.clear()
    }
  }
}
