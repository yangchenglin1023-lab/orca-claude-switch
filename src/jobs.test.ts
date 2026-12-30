// Switch jobs and status reads, over a stand-in for the nodes.
import { createHash } from 'node:crypto'
import { assert, test } from 'orca/testing'
import { createJobs, buildApplyPayload, allNodes, credentialDigest } from './jobs.ts'
import { localNode, type Config, type Job, type Node, type NodeStatus } from './model.ts'
import type { Payload, RawApply, RawShow } from './remote.ts'

const config = (over: Partial<Config> = {}): Config => ({
  version: 1,
  nodes: [
    { name: 'a', host: 'a', user: '', port: 0, identityFile: '', remoteHome: '' },
    { name: 'b', host: 'b', user: '', port: 0, identityFile: '', remoteHome: '/home/b' },
    { name: 'c', host: 'c', user: '', port: 0, identityFile: '', remoteHome: '' }
  ],
  profiles: {
    kimi: {
      credentialKey: 'ANTHROPIC_API_KEY',
      settings: { env: { ANTHROPIC_BASE_URL: 'https://k', ANTHROPIC_API_KEY: '{{SECRET}}' }, model: 'k' }
    },
    glm: {
      credentialKey: 'ANTHROPIC_AUTH_TOKEN',
      settings: { env: { ANTHROPIC_BASE_URL: 'https://g', ANTHROPIC_AUTH_TOKEN: '{{SECRET}}' }, model: 'opus' }
    }
  },
  options: { preserveRemote: true, concurrency: 2, timeoutSeconds: 30 },
  ...over
})

const RAW_APPLY: RawApply = {
  path: '/home/u/.claude/settings.json',
  base_url: 'https://k',
  model: 'k',
  settings_backup: '/home/u/.claude/settings.json.20260101-000000.bak',
  claude_json_backup: null
}

const RAW_SHOW: RawShow = {
  exists: true,
  path: '/home/u/.claude/settings.json',
  hostname: 'h',
  user: 'u',
  base_url: 'https://g/',
  model: 'opus',
  credential: 'Auth Token（已隐藏）',
  credential_type: 'ANTHROPIC_AUTH_TOKEN',
  credential_hash: '',
  context: '',
  effort_level: '',
  hooks_present: false,
  env_keys: ['ANTHROPIC_BASE_URL'],
  onboarding: true,
  api_key_approved: false,
  api_key_rejected: false,
  settings: {},
  claude_json_size: 10
}

type Call = { node: string; payload: Payload; signal?: AbortSignal }

function harness(over: { config?: Config; secrets?: Record<string, string>; run?: (call: Call) => Promise<unknown> } = {}) {
  const calls: Call[] = []
  const posts: Job[] = []
  let active = 0
  let peak = 0
  const jobs = createJobs({
    run: async (node: Node, payload: Payload, options: { signal?: AbortSignal }) => {
      const call = { node: node.name, payload, signal: options.signal }
      calls.push(call)
      active += 1
      peak = Math.max(peak, active)
      try {
        return await (over.run ? over.run(call) : Promise.resolve(payload.action === 'show' ? RAW_SHOW : RAW_APPLY))
      } finally {
        active -= 1
      }
    },
    loadConfig: async () => over.config ?? config(),
    secret: async (name) => (over.secrets ? (over.secrets[name] ?? '') : 'sk-key'),
    keyHashes: async () => {
      const hashes: Record<string, string> = {}
      for (const name of Object.keys((over.config ?? config()).profiles)) {
        hashes[name] = credentialDigest(over.secrets ? (over.secrets[name] ?? '') : 'sk-key')
      }
      return hashes
    },
    post: (job) => posts.push(job),
    now: () => 1_000,
    newId: () => `job-${posts.length}`
  })
  return { jobs, calls, posts, peak: () => peak }
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${what}`)
}

const finished = (job: Job | null): boolean => job !== null && job.finishedAt !== undefined

test('the payload carries the key in the template and the node home as root', () => {
  const { profiles } = config()
  const payload = buildApplyPayload('kimi', profiles.kimi!, ' sk-key ', config().nodes[1]!, false)
  assert.deepEqual(payload, {
    action: 'apply',
    root: '/home/b',
    settings: { env: { ANTHROPIC_BASE_URL: 'https://k', ANTHROPIC_API_KEY: 'sk-key' }, model: 'k' },
    preserve_remote: false,
    skip_top_level: [],
    // .claude.json is not touched unless the switch was asked to approve the key.
    approve_claude_json: false
  })
  // The sections a node keeps unless asked otherwise.
  const withHooks = buildApplyPayload('kimi', profiles.kimi!, 'sk-key', config().nodes[1]!, true, ['hooks', 'statusLine'])
  assert.deepEqual(withHooks.skip_top_level, ['hooks', 'statusLine'])
  assert.equal(withHooks.approve_claude_json, false)
  // The stored template is not changed by building a payload.
  assert.equal((profiles.kimi!.settings.env as Record<string, string>).ANTHROPIC_API_KEY, '{{SECRET}}')
  assert.throws(() => buildApplyPayload('kimi', profiles.kimi!, ' ', config().nodes[0]!, true), /尚未填写/)
  assert.throws(
    () => buildApplyPayload('x', { credentialKey: 'ANTHROPIC_API_KEY', settings: { env: {} } }, 'k', config().nodes[0]!, true),
    /Base URL/
  )
})

test('.claude.json is written only when the switch was asked to approve the key', async () => {
  const h = harness()
  const plain = await h.jobs.start(['a'], 'kimi')
  await waitFor(() => finished(h.jobs.get(plain.id)), 'the plain job to finish')
  assert.equal((h.calls[0]!.payload as { approve_claude_json: boolean }).approve_claude_json, false)

  const approving = await h.jobs.start(['b'], 'kimi', true, { approveKey: true })
  await waitFor(() => finished(h.jobs.get(approving.id)), 'the approving job to finish')
  assert.equal((h.calls.at(-1)!.payload as { approve_claude_json: boolean }).approve_claude_json, true)
})

test('the local node comes first and is not part of the config', () => {
  assert.deepEqual(allNodes(config()).map((node) => node.name), ['本机', 'a', 'b', 'c'])
  assert.equal(localNode().name, '本机')
})

test('a switch runs every chosen node, at most `concurrency` at a time', async () => {
  const h = harness()
  const job = await h.jobs.start(['c', 'a', '本机', 'a'], 'kimi')
  assert.deepEqual(job.items.map((item) => item.name), ['c', 'a', '本机'])
  assert.equal(job.profile, 'kimi')
  assert.equal(job.preserveRemote, true)
  await waitFor(() => finished(h.jobs.get(job.id)), 'the job to finish')
  const done = h.jobs.get(job.id)!
  assert.deepEqual(done.items.map((item) => item.state), ['done', 'done', 'done'])
  assert.deepEqual(done.items[1]!.result, {
    path: RAW_APPLY.path,
    base_url: RAW_APPLY.base_url,
    model: RAW_APPLY.model,
    settings_backup: RAW_APPLY.settings_backup,
    claude_json_backup: null
  })
  assert.deepEqual(h.calls.map((call) => call.node).sort(), ['a', 'c', '本机'])
  // By default a switch leaves each node's own hooks, status line and model settings alone.
  assert.deepEqual((h.calls[0]!.payload as { skip_top_level: string[] }).skip_top_level, ['hooks', 'statusLine', 'modelSettings'])
  assert.equal(h.peak() <= 2, true)
  // A node without a remote home sends an empty root: the login user's home directory.
  assert.deepEqual(h.calls.map((call) => (call.payload as { root?: string }).root).sort(), ['', '', ''])
  // The first post is the job as it starts, the last one the finished job.
  assert.equal(h.posts[0]!.items.every((item) => item.state === 'pending'), true)
  assert.equal(h.posts.at(-1)!.finishedAt, 1_000)
  // The job returned by start is a copy: the running one moves on without touching it.
  assert.equal(job.finishedAt, undefined)
})

test('a switch fails before it starts when the template, its key or a node is missing', async () => {
  const h = harness({ secrets: {} })
  await assert.rejects(() => h.jobs.start(['a'], 'kimi'), /尚未填写/)
  await assert.rejects(() => h.jobs.start(['a'], 'nope'), /没有这个模板/)
  await assert.rejects(() => h.jobs.start(['zzz'], 'kimi'), /没有这个节点/)
  await assert.rejects(() => h.jobs.start([], 'kimi'), /至少选择一个节点/)
  assert.deepEqual(h.calls, [])
  assert.equal(h.jobs.get(), null)
})

test('a template in the holding shelf cannot be switched to', async () => {
  const base = config()
  const h = harness({ config: config({ profiles: { ...base.profiles, old: { ...base.profiles.kimi!, shelved: true } } }) })
  await assert.rejects(() => h.jobs.start(['a'], 'old'), /暂存夹/)
  assert.deepEqual(h.calls, [])
})

test('a node that fails is reported, and the others still switch', async () => {
  const h = harness({
    run: async (call) => {
      if (call.node === 'b') throw new Error('连接被拒绝')
      return RAW_APPLY
    }
  })
  const job = await h.jobs.start(['a', 'b', 'c'], 'glm', false)
  await waitFor(() => finished(h.jobs.get(job.id)), 'the job to finish')
  const done = h.jobs.get(job.id)!
  assert.deepEqual(done.items.map((item) => item.state), ['done', 'failed', 'done'])
  assert.equal(done.items[1]!.error, '连接被拒绝')
  assert.equal(done.items[0]!.result?.base_url, 'https://k')
  assert.equal(done.preserveRemote, false)
  assert.equal((h.calls[0]!.payload as { preserve_remote: boolean }).preserve_remote, false)
  // A full overwrite writes everything, so nothing is held back.
  assert.deepEqual((h.calls[0]!.payload as { skip_top_level: string[] }).skip_top_level, [])
})

test('a cancelled switch stops what is running and skips what is not', async () => {
  let release: (() => void) | undefined
  const h = harness({
    config: config({ options: { preserveRemote: true, concurrency: 1, timeoutSeconds: 30 } }),
    run: async (call) => {
      if (call.node === 'a') {
        await new Promise<void>((resolve) => {
          release = resolve
        })
        if (call.signal?.aborted) throw new Error('任务已取消')
      }
      return RAW_APPLY
    }
  })
  const job = await h.jobs.start(['a', 'b', 'c'], 'kimi')
  await waitFor(() => h.calls.length === 1, 'the first node to start')
  assert.equal(h.jobs.cancel(job.id), true)
  assert.equal(h.jobs.cancel(job.id), true)
  release?.()
  await waitFor(() => finished(h.jobs.get(job.id)), 'the job to finish')
  const done = h.jobs.get(job.id)!
  assert.equal(done.cancelled, true)
  assert.deepEqual(done.items.map((item) => item.state), ['cancelled', 'cancelled', 'cancelled'])
  assert.deepEqual(h.calls.map((call) => call.node), ['a'])
  // A finished job cannot be cancelled again.
  assert.equal(h.jobs.cancel(job.id), false)
  assert.equal(h.jobs.cancel('nope'), false)
})

test('the template\'s hooks and status line are written only when asked for', async () => {
  const h = harness({ config: config({ profiles: { kimi: { ...config().profiles.kimi!, settings: { ...config().profiles.kimi!.settings, hooks: { Stop: [] }, statusLine: { type: 'command', command: 'x' } } } } }) })
  const kept = await h.jobs.start(['a'], 'kimi')
  await waitFor(() => finished(h.jobs.get(kept.id)), 'the first job to finish')
  assert.deepEqual((h.calls[0]!.payload as { skip_top_level: string[] }).skip_top_level, ['hooks', 'statusLine', 'modelSettings'])

  const applied = await h.jobs.start(['b'], 'kimi', true, { applyProtected: true })
  await waitFor(() => finished(h.jobs.get(applied.id)), 'the second job to finish')
  assert.deepEqual((h.calls.at(-1)!.payload as { skip_top_level: string[] }).skip_top_level, [])
  assert.equal((h.calls.at(-1)!.payload as unknown as { settings: { hooks: unknown } }).settings.hooks !== undefined, true)
})

test('a switch can ask the provider whether the key and the model are accepted', async () => {
  const h = harness({
    run: async (call) => {
      if (call.payload.action === 'verify') {
        return call.node === 'b' ? { ok: false, status: 401, detail: 'invalid api key' } : { ok: true, status: 200, detail: '' }
      }
      return RAW_APPLY
    }
  })
  const job = await h.jobs.start(['a', 'b', 'c'], 'kimi', true, { verify: true })
  await waitFor(() => finished(h.jobs.get(job.id)), 'the job to finish')
  const done = h.jobs.get(job.id)!
  // A failed check does not fail the switch: all three are written.
  assert.deepEqual(done.items.map((item) => item.state), ['done', 'done', 'done'])
  assert.deepEqual(done.items.map((item) => item.verify?.ok), [true, false, true])
  assert.equal(done.items[1]!.verify?.detail, 'invalid api key')
  const checks = h.calls.filter((call) => call.payload.action === 'verify')
  assert.deepEqual(checks.map((call) => call.node), ['a', 'b', 'c'])
  assert.deepEqual(checks[0]!.payload, { action: 'verify', base_url: 'https://k', credential_key: 'ANTHROPIC_API_KEY', credential: 'sk-key', model: 'k' })

  // Without the option nothing is asked.
  const plain = await h.jobs.start(['a'], 'kimi')
  await waitFor(() => finished(h.jobs.get(plain.id)), 'the plain job to finish')
  assert.equal(h.jobs.get(plain.id)!.items[0]!.verify, undefined)
  assert.equal(h.calls.filter((call) => call.payload.action === 'verify').length, 3)
})

test('a check that cannot be made is reported, not thrown', async () => {
  const h = harness({
    run: async (call) => {
      if (call.payload.action === 'verify') throw new Error('连接超时')
      return RAW_APPLY
    }
  })
  const job = await h.jobs.start(['a'], 'kimi', true, { verify: true })
  await waitFor(() => finished(h.jobs.get(job.id)), 'the job to finish')
  assert.equal(h.jobs.get(job.id)!.items[0]!.state, 'done')
  assert.deepEqual(h.jobs.get(job.id)!.items[0]!.verify, { ok: false, detail: '连接超时' })
})

test('a node is switched by one job at a time', async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const h = harness({ run: () => gate.then(() => RAW_APPLY) })
  const first = await h.jobs.start(['a', '本机'], 'kimi')
  await assert.rejects(() => h.jobs.start(['b', 'a'], 'kimi'), /节点 a 正在切换中/)
  await assert.rejects(() => h.jobs.start(['本机'], 'kimi'), /节点 本机 正在切换中/)
  release?.()
  await waitFor(() => finished(h.jobs.get(first.id)), 'the first job to finish')
  // Once it is over the node is free again.
  const second = await h.jobs.start(['a'], 'kimi')
  await waitFor(() => finished(h.jobs.get(second.id)), 'the second job to finish')
  assert.deepEqual(h.jobs.get(second.id)!.items.map((item) => item.state), ['done'])
})

test('refresh reads every node, names the profile it matches, and keeps failures', async () => {
  const h = harness({
    run: async (call) => {
      if (call.node === 'c') throw new Error('超时')
      return { ...RAW_SHOW, base_url: call.node === 'a' ? 'https://k' : 'https://g', model: call.node === 'a' ? 'k' : 'opus' }
    }
  })
  const statuses: NodeStatus[] = await h.jobs.refresh()
  assert.deepEqual(statuses.map((status) => status.name), ['本机', 'a', 'b', 'c'])
  assert.deepEqual(statuses.map((status) => status.ok), [true, true, true, false])
  assert.deepEqual(statuses.map((status) => status.matchedProfile), ['glm', 'kimi', 'glm', undefined])
  assert.deepEqual(statuses.map((status) => status.matchedModel), [true, true, true, undefined])
  assert.equal(statuses[0]!.credential, 'Auth Token（已隐藏）')
  assert.equal(statuses[3]!.error, '超时')
  assert.equal(h.calls[2]!.payload.action, 'show')
  assert.equal((h.calls[2]!.payload as { root?: string }).root, '/home/b')

  const one = await h.jobs.refresh(['本机'])
  assert.deepEqual(one.map((status) => status.name), ['本机'])
  await assert.rejects(() => h.jobs.refresh(['zzz']), /没有这个节点/)

  // A node says what the names Opus, Sonnet and Haiku resolve to; an older answer without them
  // leaves the key out altogether (a key whose value is undefined is not JSON).
  assert.equal('slots' in statuses[0]!, false)
  const named = harness({ run: async () => ({ ...RAW_SHOW, opus_model: 'glm-5.4[1m]', sonnet_model: '', haiku_model: 'glm-5.3-flash[1m]' }) })
  const [slotted] = await named.jobs.refresh(['a'])
  assert.deepEqual(slotted!.slots, { opus: 'glm-5.4[1m]', sonnet: '', haiku: 'glm-5.3-flash[1m]' })
  assert.ok(!JSON.stringify(slotted).includes('credential_hash'))
})

test('templates that differ only by their key are told apart by the key on the node', async () => {
  const glm = {
    credentialKey: 'ANTHROPIC_AUTH_TOKEN' as const,
    settings: { env: { ANTHROPIC_BASE_URL: 'https://g', ANTHROPIC_AUTH_TOKEN: '{{SECRET}}' }, model: 'opus' }
  }
  const profiles = { glm, 'glm-half': glm }
  const secrets = { glm: 'tok-full', 'glm-half': 'tok-half' }
  const onNode = (hash: string) => harness({ config: config({ profiles }), secrets, run: async () => ({ ...RAW_SHOW, credential_hash: hash }) })

  // The node holds the second template's key: that is the one it is on, not the first look-alike.
  const half = (await onNode(createHash('sha256').update('tok-half').digest('hex')).jobs.refresh(['a']))[0]!
  assert.equal(half.matchedProfile, 'glm-half')
  assert.equal(half.matchedModel, true)
  assert.equal(half.matchedKey, true)
  // The digest stays in the worker; the panel only learns that the key is the same.
  assert.equal('credential_hash' in half, false)
  assert.ok(!JSON.stringify(half).includes(createHash('sha256').update('tok-half').digest('hex')))

  // A key that belongs to neither: named as the provider's template, with the difference said.
  const other = (await onNode(createHash('sha256').update('tok-someone-else').digest('hex')).jobs.refresh(['a']))[0]!
  assert.equal(other.matchedProfile, 'glm')
  assert.equal(other.matchedModel, true)
  assert.equal(other.matchedKey, false)

  // Without a key on the node, or without the templates' keys, nothing can be said about it.
  const bare = (await onNode('').jobs.refresh(['a']))[0]!
  assert.equal(bare.matchedProfile, 'glm')
  assert.equal(bare.matchedKey, undefined)
})

test('stop() ends a running job', async () => {
  const h = harness({
    run: async (call) => {
      await new Promise<void>((resolve) => {
        call.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      throw new Error('任务已取消')
    }
  })
  const job = await h.jobs.start(['a'], 'kimi')
  await waitFor(() => h.calls.length === 1, 'the node to start')
  h.jobs.stop()
  await waitFor(() => finished(h.jobs.get(job.id)), 'the job to end')
  assert.deepEqual(h.jobs.get(job.id)!.items.map((item) => item.state), ['cancelled'])
})
