// The worker's handlers, on a stand-in host, with stand-ins for the nodes, the Orca CLI and
// the files the standalone app left behind.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { emptyConfig, SECRET_PLACEHOLDER, type Config, type Job, type Node } from './model.ts'
import type { Payload, RawApply, RawBackups, RawRestore, RawShow } from './remote.ts'
import type { Store } from './store.ts'
import { createActivate, deactivate, type WorkerDeps } from './worker.ts'

const RAW_SHOW: RawShow = {
  exists: true,
  path: '/home/u/.claude/settings.json',
  hostname: 'h',
  user: 'u',
  base_url: 'https://k',
  model: 'k',
  credential: 'API Key（已隐藏）',
  credential_type: 'ANTHROPIC_API_KEY',
  credential_hash: '',
  context: '',
  effort_level: '',
  hooks_present: false,
  env_keys: [],
  onboarding: true,
  api_key_approved: true,
  api_key_rejected: false,
  settings: { env: { ANTHROPIC_BASE_URL: 'https://k', ANTHROPIC_API_KEY: SECRET_PLACEHOLDER }, model: 'k' },
  claude_json_size: 10
}
const RAW_BACKUPS: RawBackups = {
  backups: [{ kind: 'settings', name: 'settings.json.20260101-000000.bak', path: '/p/settings.json.20260101-000000.bak', size: 12, mtime: '2026-01-01T00:00:00' }],
  settings_path: '/p/settings.json',
  claude_json_path: '/p/.claude.json'
}
const RAW_RESTORE: RawRestore = { restored: ['settings.json'], previous_backups: ['/p/settings.json.20260102-000000.bak'], path: '/p/settings.json', base_url: 'https://old', model: 'old' }
const RAW_APPLY: RawApply = { path: '/p/settings.json', base_url: 'https://k', model: 'k', settings_backup: '/p/settings.json.20260101-000000.bak', claude_json_backup: null }

const NODE: Node = { name: 'a', host: '10.0.0.1', user: '', port: 0, identityFile: '', remoteHome: '' }
const PROFILE = { credentialKey: 'ANTHROPIC_API_KEY' as const, settings: { env: { ANTHROPIC_BASE_URL: 'https://k', ANTHROPIC_API_KEY: SECRET_PLACEHOLDER }, model: 'k' } }

const HOSTS = JSON.stringify({
  ok: true,
  result: {
    hosts: [
      { kind: 'local', id: 'local', name: 'this machine' },
      { kind: 'ssh', id: 'ssh-1', name: 'alias-box', connected: true },
      { kind: 'ssh', id: 'ssh-2', name: '10.0.0.9' },
      { kind: 'ssh', id: 'ssh-3', name: 'new-box' },
      { kind: 'environment', id: 'env-1', name: 'paired' }
    ]
  }
})
const ENVIRONMENTS = JSON.stringify({
  ok: true,
  result: { environments: [{ id: 'env-1', name: 'paired', runtimeId: 'rt-1', orcadDeployment: { sshTargetId: 'ssh-2' } }] }
})
const PROJECTS = {
  projects: [
    { id: 'p1', name: 'proj-a', kind: 'git', hostId: 'ssh:ssh-1', path: '/work/a' },
    { id: 'p2', name: 'proj-b', kind: 'folder', hostId: 'runtime:rt-1', path: '/work/b' },
    { id: 'p3', name: 'proj-c', kind: 'git', hostId: 'ssh:ssh-1', path: '/work/c' },
    { id: 'p4', name: 'local', kind: 'git', hostId: 'local', path: 'C:/x' }
  ],
  truncated: false
}

function memoryStore(): Store & { peek: () => { config: Config; secrets: Record<string, string> } } {
  let config: Config = emptyConfig()
  const secrets: Record<string, string> = {}
  return {
    load: async () => structuredClone(config),
    save: async (next) => {
      config = structuredClone(next)
    },
    secret: async (profile) => secrets[profile] ?? '',
    setSecret: async (profile, value) => {
      secrets[profile] = value
    },
    deleteSecret: async (profile) => {
      delete secrets[profile]
    },
    protection: async () => 'os-keyring',
    peek: () => ({ config, secrets: { ...secrets } })
  }
}

function harness(over: Partial<WorkerDeps> = {}) {
  const store = memoryStore()
  const calls: { node: string; payload: Payload }[] = []
  const cliCalls: string[][] = []
  const decrypted: string[] = []
  let stopped = false
  const run = async (node: Node, payload: Payload): Promise<unknown> => {
    calls.push({ node: node.name, payload })
    if (payload.action === 'show') return RAW_SHOW
    if (payload.action === 'list_backups') return RAW_BACKUPS
    if (payload.action === 'restore') return RAW_RESTORE
    return RAW_APPLY
  }
  const deps: WorkerDeps = {
    store,
    run: Object.assign(run, {
      stop: () => {
        stopped = true
      }
    }),
    cli: async (args) => {
      cliCalls.push([...args])
      if (args[0] === 'host') return { ok: true, stdout: HOSTS }
      if (args[0] === 'plugin' && args[1] === 'list') {
        return { ok: true, stdout: JSON.stringify({ ok: true, result: { plugins: [{ pluginKey: 'local.claude-switch' }] } }) }
      }
      if (args[0] === 'environment') return { ok: true, stdout: ENVIRONMENTS }
      return { ok: true, stdout: '' }
    },
    home: () => 'C:\\Users\\me',
    legacyDir: () => 'C:\\legacy',
    sshConfig: () => 'C:\\Users\\me\\.ssh\\config',
    decryptSecrets: async (file) => {
      decrypted.push(file)
      return { kimi: 'sk-legacy-key' }
    },
    sshAvailable: () => true,
    orcaCliAvailable: () => true,
    manifestId: () => 'claude-switch',
    now: () => 1_000,
    newId: () => 'job-1',
    ...over
  }
  return { deps, store, calls, cliCalls, decrypted, stopped: () => stopped }
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function mount(deps: WorkerDeps, host = mockHost()) {
  return mountWorker({ default: createActivate(deps), deactivate }, { host })
}

test('state lists nodes, profiles without their keys, and what the machine can do', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.profile.save', { name: 'kimi', profile: PROFILE, secret: 'sk-1' })
  const state = await worker.request('cs.state')
  assert.deepEqual(state.nodes, [])
  assert.deepEqual(state.profiles, [{ name: 'kimi', ...PROFILE, hasSecret: true }])
  assert.deepEqual(state.options, { preserveRemote: true, concurrency: 8, timeoutSeconds: 60 })
  assert.equal(state.secretsProtection, 'os-keyring')
  assert.deepEqual(state.capabilities, { ssh: true, orcaCli: true })
  assert.ok(!JSON.stringify(state).includes('sk-1'))
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('nodes are added, renamed and deleted, and validated', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  const saved = await worker.request('cs.node.save', { node: { ...NODE, name: ' a ', host: ' 10.0.0.1 ', port: '22' as unknown as number } })
  assert.deepEqual(saved.nodes, [{ ...NODE, port: 22 }])
  await assert.rejects(() => worker.request('cs.node.save', { node: NODE }), /重复/)
  await assert.rejects(() => worker.request('cs.node.save', { node: { ...NODE, name: '本机' } }), /内置节点/)
  await assert.rejects(() => worker.request('cs.node.save', { node: { ...NODE, name: 'b', host: '' } }), /名称和主机/)
  // Nothing that ssh would read as an option, or as two arguments, is accepted.
  await assert.rejects(() => worker.request('cs.node.save', { node: { ...NODE, name: 'b', host: '-oProxyCommand=calc' } }), /主机无效/)
  await assert.rejects(() => worker.request('cs.node.save', { node: { ...NODE, name: 'b', user: 'a b' } }), /用户无效/)
  const bulk = await worker.request('cs.node.addMany', { nodes: [{ ...NODE, name: 'evil', host: '-oProxyCommand=calc' }] })
  assert.deepEqual(bulk.addedNodes, [])
  assert.equal(bulk.skipped.length, 1)
  await assert.rejects(() => worker.request('cs.node.save', { node: { ...NODE, name: 'b' }, originalName: 'zzz' }), /没有这个节点/)

  const renamed = await worker.request('cs.node.save', { node: { ...NODE, name: 'b' }, originalName: 'a' })
  assert.deepEqual(renamed.nodes.map((node) => node.name), ['b'])
  // 'b' is taken; 'c' is new; the nameless one is refused.
  const added = await worker.request('cs.node.addMany', { nodes: [{ ...NODE, name: 'b' }, { ...NODE, name: 'c', host: 'c' }, { ...NODE, name: '' }] })
  assert.deepEqual(added.addedNodes, ['c'])
  assert.equal(added.skipped.length, 2)
  assert.deepEqual(added.state.nodes.map((node) => node.name), ['b', 'c'])

  const removed = await worker.request('cs.node.delete', { name: 'b' })
  assert.deepEqual(removed.nodes.map((node) => node.name), ['c'])
  await assert.rejects(() => worker.request('cs.node.delete', { name: 'b' }), /没有这个节点/)
  assert.ok(worker.posts.some((post) => post.event === 'cs.state.changed'))
  await worker.deactivate()
})

test('options are merged and kept within bounds', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  const state = await worker.request('cs.options.set', { concurrency: 99, preserveRemote: false })
  assert.deepEqual(state.options, { preserveRemote: false, concurrency: 16, timeoutSeconds: 60 })
  const next = await worker.request('cs.options.set', { timeoutSeconds: 5 })
  assert.deepEqual(next.options, { preserveRemote: false, concurrency: 16, timeoutSeconds: 10 })
  await worker.deactivate()
})

test('a profile keeps its key out of the config, and a key typed into the JSON is taken as the key', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.profile.save', { name: 'kimi', profile: PROFILE, secret: 'sk-typed' })
  let { config, secrets } = h.store.peek()
  assert.equal((config.profiles.kimi!.settings.env as Record<string, string>).ANTHROPIC_API_KEY, SECRET_PLACEHOLDER)
  assert.deepEqual(secrets, { kimi: 'sk-typed' })

  // Editing without a key keeps the stored one.
  await worker.request('cs.profile.save', { name: 'kimi', originalName: 'kimi', profile: { ...PROFILE, settings: { ...PROFILE.settings, model: 'k2' } } })
  ;({ config, secrets } = h.store.peek())
  assert.equal(config.profiles.kimi!.settings.model, 'k2')
  assert.deepEqual(secrets, { kimi: 'sk-typed' })

  // A key pasted into the JSON editor becomes the key; it is not stored in the config.
  await worker.request('cs.profile.save', {
    name: 'kimi',
    originalName: 'kimi',
    profile: {
      credentialKey: 'ANTHROPIC_API_KEY',
      settings: { env: { ANTHROPIC_BASE_URL: 'https://k', ANTHROPIC_API_KEY: 'sk-pasted', ANTHROPIC_AUTH_TOKEN: 'tok' } }
    }
  })
  ;({ config, secrets } = h.store.peek())
  assert.deepEqual(config.profiles.kimi!.settings.env, { ANTHROPIC_BASE_URL: 'https://k', ANTHROPIC_API_KEY: SECRET_PLACEHOLDER })
  assert.deepEqual(secrets, { kimi: 'sk-pasted' })

  // Renaming carries the key over.
  const renamed = await worker.request('cs.profile.save', { name: 'kimi-2', originalName: 'kimi', profile: PROFILE })
  assert.deepEqual(renamed.profiles.map((profile) => profile.name), ['kimi-2'])
  ;({ config, secrets } = h.store.peek())
  assert.deepEqual(Object.keys(config.profiles), ['kimi-2'])
  assert.deepEqual(secrets, { 'kimi-2': 'sk-pasted' })

  await assert.rejects(() => worker.request('cs.profile.save', { name: 'kimi-2', profile: PROFILE }), /重复/)
  await assert.rejects(
    () => worker.request('cs.profile.save', { name: 'x', profile: { credentialKey: 'ANTHROPIC_API_KEY', settings: { env: {} } } }),
    /Base URL/
  )
  const deleted = await worker.request('cs.profile.delete', { name: 'kimi-2' })
  assert.deepEqual(deleted.profiles, [])
  assert.deepEqual(h.store.peek().secrets, {})
  await assert.rejects(() => worker.request('cs.profile.delete', { name: 'kimi-2' }), /没有这个模板/)
  await worker.deactivate()
})

test('a template can be put in the holding shelf and taken back out, and keeps its key', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.profile.save', { name: 'kimi', profile: PROFILE, secret: 'sk-1' })
  await worker.request('cs.node.save', { node: NODE })

  // Nothing switches to a shelved template, and nothing on a node is touched.
  const shelved = await worker.request('cs.profile.shelve', { name: 'kimi', shelved: true })
  assert.deepEqual(shelved.profiles, [{ name: 'kimi', ...PROFILE, hasSecret: true, shelved: true }])
  assert.deepEqual(h.store.peek().secrets, { kimi: 'sk-1' })
  await assert.rejects(() => worker.request('cs.switch.preview', { names: ['a'], profile: 'kimi' }), /暂存夹/)
  await assert.rejects(() => worker.request('cs.switch.start', { names: ['a'], profile: 'kimi' }), /暂存夹/)
  assert.equal(h.calls.length, 0)

  // An edit and a rename leave it in the shelf; a copy saved under a new name starts in use.
  const edited = await worker.request('cs.profile.save', {
    name: 'kimi',
    originalName: 'kimi',
    profile: { ...PROFILE, settings: { ...PROFILE.settings, model: 'k2' } }
  })
  assert.equal(edited.profiles[0]!.shelved, true)
  assert.equal(edited.profiles[0]!.settings.model, 'k2')
  const renamed = await worker.request('cs.profile.save', { name: 'kimi-2', originalName: 'kimi', profile: PROFILE })
  assert.equal(renamed.profiles[0]!.name, 'kimi-2')
  assert.equal(renamed.profiles[0]!.shelved, true)
  assert.deepEqual(h.store.peek().secrets, { 'kimi-2': 'sk-1' })
  const copied = await worker.request('cs.profile.save', { name: 'kimi-3', profile: PROFILE })
  assert.equal('shelved' in copied.profiles.find((profile) => profile.name === 'kimi-3')!, false)

  // Taken out: the flag is gone altogether (a key whose value is undefined is not JSON), and a switch works again.
  const back = await worker.request('cs.profile.shelve', { name: 'kimi-2', shelved: false })
  assert.equal('shelved' in back.profiles.find((profile) => profile.name === 'kimi-2')!, false)
  assert.ok(!JSON.stringify(back).includes('undefined'))
  const { job } = await worker.request('cs.switch.start', { names: ['a'], profile: 'kimi-2' })
  for (let i = 0; i < 200 && (await worker.request('cs.job.get', { jobId: job.id })).job?.finishedAt === undefined; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.deepEqual(h.calls.map((call) => call.payload.action), ['apply'])

  // Toggling again is harmless, and a name that is not there is refused.
  const again = await worker.request('cs.profile.shelve', { name: 'kimi-3', shelved: false })
  assert.equal('shelved' in again.profiles.find((profile) => profile.name === 'kimi-3')!, false)
  await assert.rejects(() => worker.request('cs.profile.shelve', { name: 'nope', shelved: true }), /没有这个模板/)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('a node config can be saved as a profile, without its key', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.node.save', { node: NODE })
  const state = await worker.request('cs.profile.fromNode', { node: 'a', name: 'from-a' })
  // The node's hooks, status line and model settings belong to that machine: left out.
  assert.deepEqual(state.profiles, [
    { name: 'from-a', credentialKey: 'ANTHROPIC_API_KEY', settings: { env: RAW_SHOW.settings.env, model: 'k' }, hasSecret: false }
  ])
  const whole = await worker.request('cs.profile.fromNode', { node: 'a', name: 'from-a-whole', includeProtected: true })
  assert.deepEqual(whole.profiles[1]!.settings, RAW_SHOW.settings)
  assert.deepEqual(h.calls.map((call) => call.payload.action), ['show', 'show'])
  await assert.rejects(() => worker.request('cs.profile.fromNode', { node: 'a', name: 'from-a' }), /重复/)
  await assert.rejects(() => worker.request('cs.profile.fromNode', { node: 'zzz', name: 'x' }), /没有这个节点/)
  await worker.deactivate()
})

test('a switch runs as a job the panel can follow, cancel and read back', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.node.save', { node: NODE })
  await worker.request('cs.profile.save', { name: 'kimi', profile: PROFILE, secret: 'sk-1' })
  const { job } = await worker.request('cs.switch.start', { names: ['a', '本机'], profile: 'kimi', preserveRemote: false })
  assert.equal(job.id, 'job-1')
  await waitFor(() => (worker.posts.at(-1)?.payload as { job: Job }).job.finishedAt !== undefined, 'the job to finish')
  const done = (await worker.request('cs.job.get', {})).job!
  assert.deepEqual(done.items.map((item) => item.state), ['done', 'done'])
  assert.equal(done.preserveRemote, false)
  assert.deepEqual(h.calls.map((call) => call.node), ['a', '本机'])
  const applied = h.calls[0]!.payload as unknown as { settings: { env: Record<string, string> }; preserve_remote: boolean; approve_claude_json: boolean }
  assert.equal(applied.settings.env.ANTHROPIC_API_KEY, 'sk-1')
  assert.equal(applied.preserve_remote, false)
  assert.equal(applied.approve_claude_json, false)
  assert.equal(worker.host.callsOf('notifications.show').length, 1)
  assert.ok(worker.posts.filter((post) => post.event === 'cs.job.updated').length >= 2)
  assert.equal((await worker.request('cs.job.get', { jobId: 'nope' })).job, null)
  assert.equal((await worker.request('cs.job.cancel', { jobId: 'job-1' })).ok, false)

  const statuses = await worker.request('cs.status.refresh', { names: ['a'] })
  assert.deepEqual(statuses.statuses.map((status) => [status.name, status.ok, status.matchedProfile]), [['a', true, 'kimi']])
  assert.equal((await worker.request('cs.node.test', { name: '本机' })).name, '本机')
  await assert.rejects(() => worker.request('cs.switch.start', { names: ['a'], profile: 'nope' }), /没有这个模板/)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  assert.equal(h.stopped(), true)
})

test('backups are listed and restored through the node', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.node.save', { node: NODE })
  const listed = await worker.request('cs.backups.list', { name: 'a' })
  assert.deepEqual(listed, { name: 'a', items: RAW_BACKUPS.backups, settingsPath: '/p/settings.json', claudeJsonPath: '/p/.claude.json' })
  const restored = await worker.request('cs.backups.restore', { name: 'a', settingsBackup: 'settings.json.20260101-000000.bak' })
  assert.deepEqual(restored.restored, ['settings.json'])
  assert.deepEqual(restored.previousBackups, RAW_RESTORE.previous_backups)
  assert.equal(restored.status.name, 'a')
  assert.deepEqual(h.calls.map((call) => call.payload.action), ['list_backups', 'restore', 'show'])
  await worker.deactivate()
})

test('the standalone app can be previewed without touching its key store, and imported with or without its keys', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-switch-legacy-'))
  try {
    await writeFile(
      path.join(dir, 'config.json'),
      JSON.stringify({
        version: 3,
        servers: [{ name: 'build-box', host: '10.0.0.18', user: 'dev', port: 22, identity_file: '~/.ssh/k', remote_home: '' }],
        profiles: { kimi: { credential_key: 'ANTHROPIC_API_KEY', settings: PROFILE.settings } }
      }),
      'utf8'
    )
    await writeFile(path.join(dir, 'secrets.dpapi'), JSON.stringify({ data: 'AAAA' }), 'utf8')
    const h = harness({ legacyDir: () => dir })
    const worker = await mount(h.deps)
    const preview = await worker.request('cs.import.legacy.preview')
    assert.equal(preview.found, true)
    assert.deepEqual(preview.nodes, ['build-box'])
    assert.deepEqual(preview.profiles, [{ name: 'kimi', baseUrl: 'https://k', model: 'k', hasSecret: false }])
    assert.equal(preview.keyStore, true)
    // The preview only looks at the file's name: the key store was not decrypted.
    assert.deepEqual(h.decrypted, [])

    const imported = await worker.request('cs.import.legacy', { withSecrets: false })
    assert.deepEqual(imported.addedNodes, ['build-box'])
    assert.deepEqual(imported.addedProfiles, ['kimi'])
    assert.equal(imported.secrets, 0)
    assert.deepEqual(h.decrypted, [])
    assert.deepEqual(imported.state.nodes[0], {
      name: 'build-box',
      host: '10.0.0.18',
      user: 'dev',
      port: 22,
      identityFile: '~/.ssh/k',
      remoteHome: ''
    })
    assert.equal(imported.state.profiles[0]!.hasSecret, false)

    // Importing again adds nothing and overwrites nothing. Only now, with the keys asked
    // for, is the key store decrypted.
    const again = await worker.request('cs.import.legacy', { withSecrets: true })
    assert.deepEqual(again.addedNodes, [])
    assert.deepEqual(again.addedProfiles, [])
    assert.equal(again.skipped.length, 2)
    assert.equal(again.secrets, 1)
    assert.equal(h.decrypted.length, 1)
    assert.deepEqual(h.store.peek().secrets, { kimi: 'sk-legacy-key' })

    const missing = harness({ legacyDir: () => path.join(dir, 'nowhere') })
    const other = await mount(missing.deps)
    const none = await other.request('cs.import.legacy.preview')
    assert.equal(none.found, false)
    assert.equal(none.keyStore, false)
    await assert.rejects(() => other.request('cs.import.legacy', { withSecrets: false }), /没有找到/)
    await other.deactivate()
    await worker.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the SSH config and Orca host list are offered as node candidates', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-switch-ssh-'))
  try {
    const file = path.join(dir, 'config')
    await writeFile(file, 'Host alias-box 10.0.0.9\n  User ai\nHost *\n', 'utf8')
    const h = harness({ sshConfig: () => file })
    const worker = await mount(h.deps)
    assert.deepEqual(await worker.request('cs.import.sshConfig'), { path: file, aliases: ['alias-box', '10.0.0.9'] })
    assert.deepEqual(await worker.request('cs.orcaHosts'), {
    hosts: [
      { name: 'this machine', kind: 'local', connected: false },
      { name: 'alias-box', kind: 'ssh', connected: true },
      { name: '10.0.0.9', kind: 'ssh', connected: false },
      { name: 'new-box', kind: 'ssh', connected: false }
    ]
  })
    assert.deepEqual(h.cliCalls, [['host', 'list', '--json']])

    const empty = harness({ sshConfig: () => path.join(dir, 'absent'), cli: async () => ({ ok: false, stdout: '', error: 'no cli' }) })
    const other = await mount(empty.deps)
    const absent = await other.request('cs.import.sshConfig')
    assert.deepEqual(absent.aliases, [])
    assert.match(absent.error ?? '', /没有找到/)
    assert.deepEqual(await other.request('cs.orcaHosts'), { hosts: [], error: 'no cli' })
    await other.deactivate()
    await worker.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the commands open the panel and refresh every node', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.node.save', { node: NODE })
  assert.equal(await worker.command('claude-switch.show'), '已在右侧边栏打开模型配置切换')
  assert.deepEqual(
    h.cliCalls.filter((args) => args[0] === 'plugin'),
    [
      ['plugin', 'list', '--json'],
      ['plugin', 'open', 'local.claude-switch']
    ]
  )
  assert.equal(await worker.command('claude-switch.refresh'), '2 台节点：2 台正常，0 台失败')
  await worker.deactivate()
})

test('servers with projects in Orca are offered as candidates, and become nodes when confirmed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-switch-candidates-'))
  try {
    const file = path.join(dir, 'config')
    await writeFile(file, 'Host alias-box\n  HostName 10.0.0.41\n  User gpu\nHost 10.0.0.9\n  HostName 10.0.0.9\n  User ai\n', 'utf8')
    const h = harness({ sshConfig: () => file })
    // The projects Orca reports; a second server's project appears later, as if just created.
    let projects = PROJECTS.projects
    const worker = await mount(
      h.deps,
      mockHost({ results: { 'project.list': () => ({ projects, truncated: false }) } })
    )
    // This node reaches alias-box by its address, so alias-box is already covered.
    await worker.request('cs.node.save', { node: { ...NODE, name: 'after-sales-box', host: '10.0.0.41' } })

    const first = await worker.request('cs.candidates')
    assert.deepEqual(first.candidates, [
      {
        hostId: 'runtime:rt-1',
        host: '10.0.0.9',
        name: '10.0.0.9',
        connected: false,
        known: true,
        projects: [{ name: 'proj-b', path: '/work/b' }]
      }
    ])
    assert.equal(first.error, undefined)
    // The panel hears about the list as it changes.
    assert.deepEqual(worker.posts.filter((post) => post.event === 'cs.candidates.changed').at(-1)?.payload, { candidates: first.candidates })

    const added = await worker.request('cs.candidates.add', { hostId: 'runtime:rt-1' })
    assert.deepEqual(added.state.nodes.at(-1), { name: '10.0.0.9', host: '10.0.0.9', user: '', port: 0, identityFile: '', remoteHome: '' })
    assert.deepEqual(added.candidates, [])
    await assert.rejects(() => worker.request('cs.candidates.add', { hostId: 'runtime:rt-1' }), /已经不在备选里/)

    // A workspace created on a server that is not a node brings that server up as a candidate.
    projects = [...PROJECTS.projects, { id: 'p5', name: 'proj-new', kind: 'git', hostId: 'ssh:ssh-3', path: '/work/new' }]
    await worker.emit('workspace.created', { workspaceId: 'w1', kind: 'worktree', path: '/work/new', branch: 'main' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const again = await worker.request('cs.candidates')
    assert.deepEqual(again.candidates, [
      {
        hostId: 'ssh:ssh-3',
        host: 'new-box',
        name: 'new-box',
        connected: false,
        // Not in ~/.ssh/config: ssh may need a user or a key before it can reach it.
        known: false,
        projects: [{ name: 'proj-new', path: '/work/new' }]
      }
    ])
    // Not in ~/.ssh/config: its name is a label, so it cannot become a node as it is.
    await assert.rejects(() => worker.request('cs.candidates.add', { hostId: 'ssh:ssh-3' }), /不在 ~\/\.ssh\/config 里/)
    const dismissed = await worker.request('cs.candidates.dismiss', { hostId: 'ssh:ssh-3' })
    assert.deepEqual(dismissed.candidates, [])
    assert.deepEqual((await worker.request('cs.candidates')).candidates, [])
    await worker.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a switch can be previewed, and finished switches are kept as history', async () => {
  const h = harness()
  const worker = await mount(h.deps)
  await worker.request('cs.node.save', { node: NODE })
  await worker.request('cs.profile.save', { name: 'kimi', profile: PROFILE, secret: 'sk-1' })

  const preview = await worker.request('cs.switch.preview', { names: ['a', '本机'], profile: 'kimi' })
  assert.deepEqual(preview.items.map((item) => item.name), ['a', '本机'])
  assert.deepEqual(preview.items[0]!.rows, [
    { label: 'Base URL', from: 'https://k', to: 'https://k', changed: false },
    { label: '模型', from: 'k', to: 'k', changed: false },
    // Orca's chats are started with a name, so the preview says what each name will point to.
    { label: 'Opus 档', from: '—', to: '—', changed: false },
    { label: 'Sonnet 档', from: '—', to: '—', changed: false },
    { label: '凭据', from: 'ANTHROPIC_API_KEY', to: 'ANTHROPIC_API_KEY', changed: false },
    { label: 'Effort', from: '—', to: '—', changed: false },
    { label: '上下文', from: '—', to: '—', changed: false }
  ])
  assert.equal(preview.items[0]!.overwrite, false)
  // .claude.json is left alone unless the preview is asked about approving the key.
  assert.equal(preview.items[0]!.claudeJson, 'untouched')
  const approving = await worker.request('cs.switch.preview', { names: ['a'], profile: 'kimi', approveKey: true })
  assert.equal(approving.items[0]!.claudeJson, 'approve')
  // The template has nothing beyond env, model and effortLevel, so no section is at stake.
  assert.deepEqual(preview.items[0]!.overwritten, [])
  assert.deepEqual(preview.items[0]!.kept, [])
  // A preview only reads: no node is written.
  assert.deepEqual(h.calls.map((call) => call.payload.action), ['show', 'show', 'show'])
  await assert.rejects(() => worker.request('cs.switch.preview', { names: ['a'], profile: 'nope' }), /没有这个模板/)

  const overwrite = await worker.request('cs.switch.preview', { names: ['a'], profile: 'kimi', preserveRemote: false })
  assert.equal(overwrite.items[0]!.overwrite, true)

  // A template that says what the names Opus and Sonnet resolve to: the preview shows the change,
  // since an Orca chat is started with one of those names.
  await worker.request('cs.profile.save', {
    name: 'with-names',
    profile: {
      credentialKey: 'ANTHROPIC_AUTH_TOKEN',
      settings: {
        env: {
          ANTHROPIC_BASE_URL: 'https://k',
          ANTHROPIC_AUTH_TOKEN: SECRET_PLACEHOLDER,
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4[1m]',
          ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3[1m]'
        }
      }
    },
    secret: 'tok-2'
  })
  const named = await worker.request('cs.switch.preview', { names: ['a'], profile: 'with-names' })
  assert.deepEqual(
    named.items[0]!.rows.filter((row) => row.label.endsWith('档')),
    [
      { label: 'Opus 档', from: '—', to: 'glm-5.4[1m]', changed: true },
      { label: 'Sonnet 档', from: '—', to: 'glm-5.3[1m]', changed: true }
    ]
  )

  // A template with a hook and a status line: by default they are left out of the switch.
  await worker.request('cs.profile.save', {
    name: 'with-hooks',
    profile: { credentialKey: 'ANTHROPIC_API_KEY', settings: { ...PROFILE.settings, hooks: { Stop: [] }, statusLine: { type: 'command', command: 'x' } } },
    secret: 'sk-2'
  })
  const kept = await worker.request('cs.switch.preview', { names: ['a'], profile: 'with-hooks' })
  assert.deepEqual(kept.items[0]!.kept, ['hooks', 'statusLine'])
  assert.deepEqual(kept.items[0]!.overwritten, [])
  const forced = await worker.request('cs.switch.preview', { names: ['a'], profile: 'with-hooks', applyProtected: true })
  assert.deepEqual(forced.items[0]!.overwritten, ['hooks', 'statusLine'])
  assert.deepEqual(forced.items[0]!.kept, [])

  assert.deepEqual((await worker.request('cs.history')).entries, [])
  const { job } = await worker.request('cs.switch.start', { names: ['a'], profile: 'kimi' })
  for (let i = 0; i < 200 && (await worker.request('cs.job.get', { jobId: job.id })).job?.finishedAt === undefined; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const { entries } = await worker.request('cs.history')
  assert.equal(entries.length, 1)
  assert.equal(entries[0]!.profile, 'kimi')
  assert.deepEqual(entries[0]!.items, [{ name: 'a', state: 'done' }])
  assert.ok(!JSON.stringify(entries).includes('sk-1'))
  assert.deepEqual((await worker.request('cs.history.clear')).entries, [])
  assert.deepEqual((await worker.request('cs.history')).entries, [])
  await worker.deactivate()
})
