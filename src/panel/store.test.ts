// The panel's state and actions, against a stand-in for the worker.
import { assert, test } from 'orca/testing'
import type { OrcaFrameApi } from 'orca/frame'
import type { Candidate } from '../candidates.ts'
import type { Job, NodeStatus, StateView } from '../model.ts'
import { createStore } from './store.ts'

const NODE = { name: 'build-box', host: '10.0.0.18', user: 'dev', port: 22, identityFile: '~/.ssh/k', remoteHome: '' }
const KIMI = {
  name: 'kimi',
  credentialKey: 'ANTHROPIC_API_KEY' as const,
  settings: { env: { ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding/', ANTHROPIC_API_KEY: '{{SECRET}}' }, model: 'k' },
  hasSecret: true
}
const GLM = { ...KIMI, name: 'glm', credentialKey: 'ANTHROPIC_AUTH_TOKEN' as const }

const VIEW: StateView = {
  nodes: [NODE],
  profiles: [KIMI, GLM],
  options: { preserveRemote: true, concurrency: 8, timeoutSeconds: 60 },
  secretsProtection: 'os-keyring',
  capabilities: { ssh: true, orcaCli: true }
}

const status = (name: string, over: Partial<NodeStatus> = {}): NodeStatus => ({ name, ok: true, checkedAt: 1, exists: true, model: 'k', ...over })

const CANDIDATE: Candidate = {
  hostId: 'runtime:env-1',
  host: '10.0.0.9',
  name: '10.0.0.9',
  connected: true,
  known: true,
  projects: [{ name: 'proj', path: '/work' }]
}

const JOB = (finished: boolean): Job => ({
  id: 'job-1',
  profile: 'kimi',
  preserveRemote: true,
  startedAt: 1,
  ...(finished ? { finishedAt: 2 } : {}),
  cancelled: false,
  items: [{ name: 'build-box', state: finished ? 'done' : 'running' }]
})

function harness(over: Record<string, (input: unknown) => unknown> = {}) {
  const calls: { name: string; input: unknown }[] = []
  const listeners = new Map<string, ((payload: unknown) => void)[]>()
  const answers: Record<string, (input: unknown) => unknown> = {
    'cs.state': () => VIEW,
    'cs.job.get': () => ({ job: null }),
    'cs.status.refresh': (input) => ({
      statuses: ((input as { names?: string[] } | undefined)?.names ?? ['本机', 'build-box']).map((name) => status(name))
    }),
    'cs.candidates': () => ({ candidates: [CANDIDATE], scannedAt: 1 }),
    'cs.history': () => ({ entries: [] }),
    'cs.job.cancel': () => ({ ok: true }),
    ...over
  }
  const orca = {
    plugin: {
      request: async (name: string, input?: unknown) => {
        calls.push({ name, input })
        const answer = answers[name]
        if (!answer) throw Object.assign(new Error(`no answer for ${name}`), { code: 'unknown_method' })
        return answer(input)
      },
      on: (event: string, listener: (payload: unknown) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener])
        return { dispose() {} }
      }
    },
    files: { saveAs: async () => ({ status: 'cancelled' }) }
  } as unknown as OrcaFrameApi
  const store = createStore(orca, () => {})
  const emit = (event: string, payload: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(payload)
  }
  const of = (name: string): unknown[] => calls.filter((call) => call.name === name).map((call) => call.input)
  return { store, calls, emit, of }
}

test('opening the panel loads the state, the nodes, the candidates and the record', async () => {
  const h = harness()
  await h.store.init()
  const { S } = h.store
  assert.equal(S.ready, true)
  assert.equal(S.view, VIEW)
  assert.deepEqual(Object.keys(S.statuses).sort(), ['build-box', '本机'])
  assert.deepEqual(S.candidates, [CANDIDATE])
  assert.equal(S.refreshing, false)
  assert.equal(S.error, null)
  h.store.dispose()
})

test('a node status and a candidate list arrive on their own', async () => {
  const h = harness()
  await h.store.init()
  h.emit('cs.status.updated', { status: status('build-box', { ok: false, error: '连接被拒绝' }) })
  assert.equal(h.store.S.statuses['build-box']!.ok, false)
  h.emit('cs.candidates.changed', { candidates: [] })
  assert.deepEqual(h.store.S.candidates, [])
  h.store.dispose()
})

test('a finished job is explained, and the nodes it switched are read again', async () => {
  const h = harness({ 'cs.history': () => ({ entries: [{ id: 'job-1', profile: 'kimi', startedAt: 1, finishedAt: 2, cancelled: false, items: [{ name: 'build-box', state: 'done' }] }] }) })
  await h.store.init()
  const before = h.of('cs.status.refresh').length
  h.emit('cs.job.updated', { job: JOB(false) })
  assert.equal(h.store.S.job?.finishedAt, undefined)
  h.emit('cs.job.updated', { job: JOB(true) })
  assert.equal(h.store.S.outcome?.tone, 'success')
  assert.equal(h.store.S.outcome?.jobId, 'job-1')
  assert.match(h.store.S.outcome?.title ?? '', /已切换到 kimi/)
  // Once, not on every later post of the same job.
  h.emit('cs.job.updated', { job: JOB(true) })
  assert.equal(h.of('cs.status.refresh').length, before + 1)
  assert.deepEqual(h.of('cs.status.refresh').at(-1), { names: ['build-box'] })
  assert.equal(h.store.S.history.length, 1)
  h.store.dispose()
})

test('a failed job is reported as a warning, not as success', async () => {
  const h = harness()
  await h.store.init()
  const failed: Job = { ...JOB(true), items: [{ name: 'build-box', state: 'failed', error: '连接被拒绝' }] }
  h.emit('cs.job.updated', { job: failed })
  assert.equal(h.store.S.outcome?.tone, 'warning')
  assert.match(h.store.S.outcome?.title ?? '', /0\/1 台成功/)
  h.store.dispose()
})

test('a switch is previewed, started and can be cancelled', async () => {
  const h = harness({
    'cs.switch.preview': () => ({ items: [{ name: 'build-box', ok: true, rows: [], removed: [], added: [], overwrite: false }] }),
    'cs.switch.start': () => ({ job: JOB(false) })
  })
  await h.store.init()
  h.store.setProfile('glm')
  h.store.toggleNode('build-box', true)
  h.store.toggleNode('本机', true)
  h.store.toggleNode('本机', false)
  await h.store.openConfirm()
  assert.deepEqual(h.of('cs.switch.preview'), [{ names: ['build-box'], profile: 'glm', preserveRemote: true, applyProtected: false, approveKey: false }])
  assert.equal(h.store.S.confirm, true)
  assert.equal(h.store.S.preview?.length, 1)
  await h.store.startSwitch()
  assert.deepEqual(h.of('cs.switch.start'), [
    { names: ['build-box'], profile: 'glm', preserveRemote: true, applyProtected: false, verify: false, approveKey: false }
  ])
  assert.equal(h.store.S.confirm, false)
  assert.equal(h.store.S.job?.id, 'job-1')
  // The job took the selection: the next switch starts from a clean list.
  assert.deepEqual(h.store.S.selected, [])
  await h.store.cancelJob()
  assert.deepEqual(h.of('cs.job.cancel'), [{ jobId: 'job-1' }])

  // The three extra choices go with the next switch.
  h.store.toggleNode('build-box', true)
  h.store.setApplyProtected(true)
  h.store.setVerify(true)
  h.store.setApproveKey(true)
  await h.store.openConfirm()
  assert.deepEqual(h.of('cs.switch.preview').at(-1), {
    names: ['build-box'],
    profile: 'glm',
    preserveRemote: true,
    applyProtected: true,
    approveKey: true
  })
  await h.store.startSwitch()
  assert.deepEqual(h.of('cs.switch.start').at(-1), {
    names: ['build-box'],
    profile: 'glm',
    preserveRemote: true,
    applyProtected: true,
    verify: true,
    approveKey: true
  })
  h.store.dispose()
})

test('a quick switch goes straight to the preview of the nodes it was opened for', async () => {
  const h = harness({
    'cs.switch.preview': () => ({ items: [{ name: 'build-box', ok: true, rows: [], removed: [], added: [], overwrite: false }] })
  })
  await h.store.init()
  h.store.openQuick(['build-box'])
  assert.deepEqual(h.store.S.quick?.names, ['build-box'])
  assert.equal(h.store.S.quick?.group, false)
  // One node: its row opens to show the chooser, and closing the row closes the chooser.
  assert.equal(h.store.S.expanded, 'build-box')
  h.store.toggleExpanded('build-box')
  assert.equal(h.store.S.quick === null, true)
  h.store.openQuick(['build-box', '本机'], true)
  assert.equal(h.store.S.quick?.group, true)
  assert.equal(h.store.S.expanded, null)

  h.store.openQuick(['build-box'])
  await h.store.quickSwitch('glm')
  assert.equal(h.store.S.quick, null)
  assert.equal(h.store.S.profile, 'glm')
  assert.deepEqual(h.store.S.selected, ['build-box'])
  assert.equal(h.store.S.confirm, true)
  assert.deepEqual(h.of('cs.switch.preview').at(-1), {
    names: ['build-box'],
    profile: 'glm',
    preserveRemote: true,
    applyProtected: false,
    approveKey: false
  })
  // A quick switch that is not confirmed leaves nothing ticked.
  h.store.closeConfirm()
  assert.equal(h.store.S.confirm, false)
  assert.deepEqual(h.store.S.selected, [])

  // "The rest": every node that is not on the template yet, ticked on the switch tab.
  h.store.switchRest('kimi')
  assert.equal(h.store.S.tab, 'switch')
  assert.equal(h.store.S.profile, 'kimi')
  assert.deepEqual(h.store.S.selected, ['本机', 'build-box'])
  h.store.dispose()
})

test('a switch that was written but did not pass the check is a warning, not a success', async () => {
  const h = harness()
  await h.store.init()
  const job: Job = { ...JOB(true), items: [{ name: 'build-box', state: 'done', verify: { ok: false, status: 401, detail: 'invalid api key' } }] }
  h.emit('cs.job.updated', { job })
  assert.equal(h.store.S.outcome?.tone, 'warning')
  assert.match(h.store.S.outcome?.title ?? '', /1 台未通过验证/)
  const fine: Job = { ...JOB(true), items: [{ name: 'build-box', state: 'done', verify: { ok: true, status: 200 } }] }
  h.emit('cs.job.updated', { job: { ...fine, id: 'job-2' } })
  assert.equal(h.store.S.outcome?.tone, 'success')
  h.store.dispose()
})

test('the profile falls back to the first one, and a cancelled preview sends nothing', async () => {
  const h = harness()
  await h.store.init()
  assert.equal(h.store.chosenProfile(), 'kimi')
  h.store.setProfile('gone')
  assert.equal(h.store.chosenProfile(), 'kimi')
  h.store.setProfile('glm')
  assert.equal(h.store.chosenProfile(), 'glm')
  // Nothing ticked: no preview, and no switch.
  await h.store.openConfirm()
  await h.store.startSwitch()
  assert.deepEqual(h.of('cs.switch.preview'), [])
  assert.deepEqual(h.of('cs.switch.start'), [])
  h.store.dispose()
})

test('a confirmed candidate becomes a node, and the list loses it', async () => {
  const added = { ...VIEW, nodes: [...VIEW.nodes, { name: '10.0.0.9', host: '10.0.0.9', user: '', port: 0, identityFile: '', remoteHome: '' }] }
  const h = harness({ 'cs.candidates.add': () => ({ state: added, candidates: [] }) })
  await h.store.init()
  await h.store.addCandidate('runtime:env-1')
  assert.deepEqual(h.of('cs.candidates.add'), [{ hostId: 'runtime:env-1' }])
  assert.deepEqual(h.store.S.view?.nodes.at(-1)?.name, '10.0.0.9')
  assert.deepEqual(h.store.S.candidates, [])
  // The new node is read straight away.
  assert.deepEqual(h.of('cs.status.refresh').at(-1), { names: ['10.0.0.9'] })
  h.store.dispose()
})

test('a server that is not in the SSH config asks for its address instead of becoming a node', async () => {
  const h = harness({ 'cs.candidates.add': () => { throw new Error('should not be called') } })
  await h.store.init()
  h.emit('cs.candidates.changed', { candidates: [{ ...CANDIDATE, host: 'attendance', name: 'attendance', known: false }] })
  await h.store.addCandidate('runtime:env-1')
  assert.deepEqual(h.of('cs.candidates.add'), [])
  assert.equal(h.store.S.tab, 'nodes')
  assert.equal(h.store.S.nodeForm?.original, '')
  assert.match(h.store.S.nodeForm?.hint ?? '', /不在 ~\/\.ssh\/config 里/)
  // Nothing was created, so the server is still offered.
  assert.equal(h.store.S.candidates.length, 1)
  assert.equal(h.store.S.candidates[0]!.known, false)
  h.store.dispose()
})

test('a template in the holding shelf is never the chosen one, and goes to the shelf and back', async () => {
  const profiles: StateView['profiles'] = [
    { ...KIMI, name: 'old', shelved: true },
    { ...KIMI },
    { ...GLM }
  ]
  const h = harness({
    'cs.state': () => ({ ...VIEW, profiles: structuredClone(profiles) }),
    'cs.profile.shelve': (input) => {
      const { name, shelved } = input as { name: string; shelved: boolean }
      const profile = profiles.find((item) => item.name === name)!
      if (shelved) profile.shelved = true
      else delete profile.shelved
      return { ...VIEW, profiles: structuredClone(profiles) }
    }
  })
  await h.store.init()
  // The first template in use is the stand-in, not the shelved one that comes before it.
  assert.equal(h.store.chosenProfile(), 'kimi')
  h.store.setProfile('old')
  assert.equal(h.store.chosenProfile(), 'kimi')

  await h.store.shelveTemplate('kimi', true)
  assert.deepEqual(h.of('cs.profile.shelve'), [{ name: 'kimi', shelved: true }])
  assert.equal(h.store.S.view?.profiles[1]!.shelved, true)
  assert.equal(h.store.S.toasts.at(-1)?.text, '已把 kimi 放进暂存夹')
  assert.equal(h.store.S.toasts.at(-1)?.tone, 'neutral')
  // A template that was chosen and is then shelved is no longer the chosen one.
  h.store.setProfile('glm')
  await h.store.shelveTemplate('glm', true)
  assert.equal(h.store.S.profile, '')
  assert.deepEqual(h.store.chosenProfile(), '')

  await h.store.shelveTemplate('glm', false)
  assert.deepEqual(h.of('cs.profile.shelve').at(-1), { name: 'glm', shelved: false })
  assert.equal('shelved' in h.store.S.view!.profiles[2]!, false)
  assert.equal(h.store.S.toasts.at(-1)?.text, 'glm 已恢复使用')
  assert.equal(h.store.chosenProfile(), 'glm')

  // The shelf on the templates tab folds and unfolds.
  assert.equal(h.store.S.shelfOpen, false)
  h.store.toggleShelf()
  assert.equal(h.store.S.shelfOpen, true)
  h.store.toggleShelf()
  assert.equal(h.store.S.shelfOpen, false)

  // A refusal is said, not thrown.
  const failing = harness({
    'cs.profile.shelve': () => {
      throw new Error('没有这个模板：nope')
    }
  })
  await failing.store.init()
  await failing.store.shelveTemplate('nope', true)
  assert.equal(failing.store.S.banner?.title, '暂存失败')
  assert.match(failing.store.S.banner?.text ?? '', /没有这个模板/)
  h.store.dispose()
  failing.store.dispose()
})

test('going to another tab carries the node along', async () => {
  const h = harness({ 'cs.backups.list': () => ({ name: 'build-box', items: [], settingsPath: '/p', claudeJsonPath: '/c' }) })
  await h.store.init()
  h.store.goTo('switch', 'build-box')
  assert.equal(h.store.S.tab, 'switch')
  assert.deepEqual(h.store.S.selected, ['build-box'])
  h.store.goTo('backups', '本机')
  assert.equal(h.store.S.tab, 'backups')
  assert.equal(h.store.S.backupsNode, '本机')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(h.of('cs.backups.list'), [{ name: '本机' }])
  h.store.dispose()
})

test('deleting a node asks first, and a refused request is shown', async () => {
  let deleted = false
  const h = harness({
    'cs.node.delete': () => {
      deleted = true
      return { ...VIEW, nodes: [] }
    },
    'cs.candidates.dismiss': () => {
      throw new Error('忽略失败：没有这个服务器')
    }
  })
  await h.store.init()
  h.store.deleteNode('build-box')
  assert.equal(deleted, false)
  assert.equal(h.store.S.modal?.title, '删除节点？')
  h.store.confirmModal()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(deleted, true)
  assert.deepEqual(h.store.S.view?.nodes, [])

  await h.store.dismissCandidate('nope')
  assert.equal(h.store.S.banner?.tone, 'danger')
  assert.match(h.store.S.banner?.text ?? '', /没有这个服务器/)
  h.store.dispose()
})

test('a worker that cannot be reached leaves an error, not a blank panel', async () => {
  const h = harness({ 'cs.state': () => { throw new Error('worker unavailable') } })
  await h.store.init()
  assert.equal(h.store.S.error, 'worker unavailable')
  assert.equal(h.store.S.view, null)
  h.store.dispose()
})
