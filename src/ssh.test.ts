// The SSH transport, with a stand-in for the ssh process: what is run, what is sent on stdin,
// and what comes back as an answer or an error.
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { assert, test } from 'orca/testing'
import type { Node } from './model.ts'
import { RESULT_PREFIX } from './remote.ts'
import { createSshRunner, expandHome, resolveSsh, sshArgs, sshTarget } from './ssh.ts'

const HOME = path.join('C:', 'Users', 'tester')

const node = (over: Partial<Node> = {}): Node => ({
  name: 'n',
  host: '10.0.0.1',
  user: '',
  port: 0,
  identityFile: '',
  remoteHome: '',
  ...over
})

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  pid = 4242
  signals: string[] = []
  input = ''

  constructor() {
    super()
    this.stdin.on('data', (chunk: Buffer) => {
      this.input += chunk.toString('utf8')
    })
  }

  kill(signal?: string): boolean {
    this.signals.push(signal ?? 'SIGTERM')
    return true
  }
}

type Call = { file: string; args: string[]; options: Record<string, unknown>; child: FakeChild }

function harness(): { calls: Call[]; spawn: (file: string, args: readonly string[], options: unknown) => ChildProcess } {
  const calls: Call[] = []
  const spawn = (file: string, args: readonly string[], options: unknown): ChildProcess => {
    const child = new FakeChild()
    calls.push({ file, args: [...args], options: (options ?? {}) as Record<string, unknown>, child })
    return child as unknown as ChildProcess
  }
  return { calls, spawn }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

async function respond(child: FakeChild, stdout: string, code: number, stderr = ''): Promise<void> {
  child.stdout.write(stdout)
  child.stderr.write(stderr)
  await tick()
  child.emit('close', code)
}

const answer = (value: unknown): string => `${RESULT_PREFIX}${JSON.stringify(value)}\n`

function runner(over: Parameters<typeof createSshRunner>[0] = {}): ReturnType<typeof createSshRunner> {
  return createSshRunner({
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    home: () => HOME,
    sshPath: () => '/usr/bin/ssh',
    ...over
  })
}

test('ssh arguments leave the port, the user and the key to the SSH config when unset', () => {
  assert.deepEqual(sshArgs(node(), 'python3', HOME), [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    '--',
    '10.0.0.1',
    'python3 -'
  ])
})

test('ssh arguments carry the port, the user and the key when they are set', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-switch-key-'))
  try {
    const key = path.join(dir, 'id_test')
    await writeFile(key, 'PRIVATE', 'utf8')
    const args = sshArgs(node({ host: 'alias', user: 'ai', port: 2222, identityFile: key }), 'python', HOME)
    assert.deepEqual(args.slice(-9), ['-p', '2222', '-i', key, '-o', 'IdentitiesOnly=yes', '--', 'ai@alias', 'python -'])
    assert.equal(sshTarget(node({ user: ' ai ' })), 'ai@10.0.0.1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ssh arguments refuse an empty host, a bad port and a key that is not there', () => {
  assert.throws(() => sshArgs(node({ host: ' ' }), 'python3', HOME), /主机不能为空/)
  assert.throws(() => sshArgs(node({ port: 70000 }), 'python3', HOME), /端口/)
  assert.throws(() => sshArgs(node({ identityFile: path.join(HOME, 'nope') }), 'python3', HOME), /私钥不存在/)
})

test('a host or user that ssh could read as an option, or as two arguments, never reaches it', () => {
  // Even a node stored by an older version is checked here, not only when it is saved.
  for (const host of ['-oProxyCommand=calc', 'host with space', 'host\nname', 'user@host', 'ho　st']) {
    assert.throws(() => sshArgs(node({ host }), 'python3', HOME), /SSH 主机无效/)
  }
  for (const user of ['-o', 'a b', 'a\tb', 'a\u0000b', 'a@b']) {
    assert.throws(() => sshArgs(node({ user }), 'python3', HOME), /SSH 用户无效/)
  }
  // The option terminator comes before the target, whatever the target looks like.
  assert.deepEqual(sshArgs(node({ host: '10.0.0.1', user: 'ai' }), 'python3', HOME).slice(-3), ['--', 'ai@10.0.0.1', 'python3 -'])
})

test('a home-relative key path is expanded', () => {
  assert.equal(expandHome('~/.ssh/id', HOME), path.join(HOME, '.ssh', 'id'))
  assert.equal(expandHome('~\\.ssh\\id', HOME), path.join(HOME, '.ssh', 'id'))
  assert.equal(expandHome('%USERPROFILE%\\.ssh\\id', HOME), path.join(HOME, '.ssh', 'id'))
  assert.equal(expandHome('/abs/key', HOME), '/abs/key')
})

test('resolveSsh finds an executable on PATH, or nothing', () => {
  // A directory that is not on PATH holds no ssh; the function must not invent one.
  const none = resolveSsh('linux', { PATH: '/nonexistent' })
  assert.ok(none === null || none.startsWith('/'))
  const found = resolveSsh(process.platform, process.env)
  assert.ok(found === null || /ssh(\.exe)?$/.test(found))
})

test('a payload travels on stdin, with its key only as base64', async () => {
  const { calls, spawn } = harness()
  const ssh = runner({ spawn: spawn as never })
  const pending = ssh.run(
    node(),
    {
      action: 'apply',
      root: '',
      settings: { env: { ANTHROPIC_BASE_URL: 'https://x', ANTHROPIC_API_KEY: 'sk-top-secret-value' } },
      preserve_remote: true
    },
    { timeoutMs: 5000 }
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.file, '/usr/bin/ssh')
  assert.equal(calls[0]!.args.at(-1), 'python3 -')
  assert.deepEqual(calls[0]!.options.stdio, ['pipe', 'pipe', 'pipe'])
  assert.equal(calls[0]!.options.shell, false)
  assert.equal(calls[0]!.options.windowsHide, true)
  await tick()
  const sent = calls[0]!.child.input
  assert.ok(sent.startsWith('import base64\nimport copy\n'))
  assert.ok(!sent.includes('sk-top-secret-value'))
  const embedded = /b64decode\('([A-Za-z0-9+/=]+)'\)/.exec(sent)
  assert.ok(embedded, 'the payload is embedded as base64')
  const decoded = JSON.parse(Buffer.from(embedded[1]!, 'base64').toString('utf8')) as { settings: { env: Record<string, string> } }
  assert.equal(decoded.settings.env.ANTHROPIC_API_KEY, 'sk-top-secret-value')
  await respond(calls[0]!.child, `noise\n${answer({ path: '/home/u/.claude/settings.json', model: 'm' })}`, 0)
  assert.deepEqual(await pending, { path: '/home/u/.claude/settings.json', model: 'm' })
})

test('a node without python3 is tried again with python', async () => {
  const { calls, spawn } = harness()
  const ssh = runner({ spawn: spawn as never })
  const pending = ssh.run(node(), { action: 'show' }, { timeoutMs: 5000 })
  await respond(calls[0]!.child, '', 127, 'bash: python3: command not found\n')
  await tick()
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.args.at(-1), 'python -')
  await respond(calls[1]!.child, answer({ exists: true }), 0)
  assert.deepEqual(await pending, { exists: true })
})

test('a failure says what the node said, without the payload', async () => {
  const { calls, spawn } = harness()
  const ssh = runner({ spawn: spawn as never })
  const pending = ssh.run(node(), { action: 'show' }, { timeoutMs: 5000 })
  const blob = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0NTY3ODkwYWJjZGVmZ2hpamtsbW5vcA=='
  await respond(calls[0]!.child, '', 1, `Traceback (most recent call last):\n  data = json.loads(base64.b64decode('${blob}'))\nValueError: bad\n`)
  await assert.rejects(() => pending, (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    assert.match(message, /SSH 执行失败（退出码 1）/)
    assert.match(message, /ValueError: bad/)
    assert.ok(!message.includes(blob))
    assert.match(message, /<已隐藏>/)
    return true
  })
})

test('a node that says nothing useful is reported as such', async () => {
  const { calls, spawn } = harness()
  const ssh = runner({ spawn: spawn as never })
  const pending = ssh.run(node(), { action: 'show' }, { timeoutMs: 5000 })
  await respond(calls[0]!.child, 'hello\n', 0)
  await assert.rejects(() => pending, /没有返回有效结果/)
})

test('a run that takes too long is killed and reported', async () => {
  const { calls, spawn } = harness()
  const ssh = runner({ spawn: spawn as never })
  const pending = ssh.run(node(), { action: 'show' }, { timeoutMs: 20 })
  await assert.rejects(() => pending, /超过 0 秒，已取消/)
  assert.deepEqual(calls[0]!.child.signals, ['SIGKILL'])
})

test('an aborted run is cancelled, and stop() ends what is still running', async () => {
  const { calls, spawn } = harness()
  const ssh = runner({ spawn: spawn as never })
  const controller = new AbortController()
  const pending = ssh.run(node(), { action: 'show' }, { timeoutMs: 5000, signal: controller.signal })
  controller.abort()
  await assert.rejects(() => pending, /任务已取消/)
  assert.deepEqual(calls[0]!.child.signals, ['SIGKILL'])

  const second = ssh.run(node(), { action: 'show' }, { timeoutMs: 5000 })
  await tick()
  ssh.stop()
  await assert.rejects(() => second, /任务已取消/)

  const cancelled = ssh.run(node(), { action: 'show' }, { timeoutMs: 5000, signal: AbortSignal.abort() })
  await assert.rejects(() => cancelled, /任务已取消/)
})

test('without ssh the run says so instead of hanging', async () => {
  const { spawn } = harness()
  const ssh = runner({ spawn: spawn as never, sshPath: () => null })
  await assert.rejects(() => ssh.run(node(), { action: 'show' }, { timeoutMs: 5000 }), /未找到 ssh/)
})

test('the child gets a home directory even when the worker has none', async () => {
  const { calls, spawn } = harness()
  const ssh = runner({ spawn: spawn as never, env: { PATH: '/usr/bin' }, platform: 'win32' })
  const pending = ssh.run(node(), { action: 'show' }, { timeoutMs: 5000 })
  const env = calls[0]!.options.env as Record<string, string>
  assert.equal(env.HOME, HOME)
  assert.equal(env.USERPROFILE, HOME)
  assert.equal(env.SystemRoot, 'C:\\Windows')
  await respond(calls[0]!.child, answer({ exists: false }), 0)
  assert.deepEqual(await pending, { exists: false })
})
