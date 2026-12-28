// What the panel says about nodes, jobs and time.
import { assert, test } from 'orca/testing'
import type { Job, Node, NodeStatus } from '../model.ts'
import type { HistoryEntry } from '../protocol.ts'
import {
  allNodes,
  bucketOf,
  bytes,
  candidateLine,
  errorLine,
  historyLine,
  jobProgress,
  nodeTarget,
  shorten,
  slices,
  statusKind,
  statusLine,
  templateLine,
  timeAgo,
  usageCount,
  visibleNodes
} from './format.ts'

const node = (over: Partial<Node> = {}): Node => ({ name: 'a', host: '10.0.0.1', user: '', port: 0, identityFile: '', remoteHome: '', ...over })

const status = (over: Partial<NodeStatus> = {}): NodeStatus => ({ name: 'a', ok: true, checkedAt: 1_000, exists: true, ...over })

test('the local node comes first and says what it is', () => {
  const nodes = allNodes({ nodes: [node(), node({ name: 'b' })] })
  assert.deepEqual(nodes.map((item) => item.name), ['本机', 'a', 'b'])
  assert.equal(nodeTarget(nodes[0]!), '本机 Windows 用户')
  assert.equal(nodeTarget(node({ user: 'ai', port: 2222, identityFile: '~/.ssh/k' })), 'ai@10.0.0.1:2222 · ~/.ssh/k')
  assert.equal(nodeTarget(node()), '10.0.0.1 · 沿用 SSH 配置')
  assert.deepEqual(allNodes(null).map((item) => item.name), ['本机'])
})

test('a node is normal, missing, failed or not read yet', () => {
  assert.equal(statusKind(status()), 'ok')
  assert.equal(statusKind(status({ exists: false })), 'missing')
  assert.equal(statusKind(status({ ok: false, error: 'x' })), 'bad')
  assert.equal(statusKind(undefined), 'unknown')
  assert.equal(statusKind(undefined, true), 'checking')
  assert.equal(statusLine(status({ model: 'opus', baseUrl: 'https://open.bigmodel.cn/api/anthropic' })), 'opus · open.bigmodel.cn')
  // A failure that announces itself on one line and gives the reason on the next shows the reason.
  assert.equal(statusLine(status({ ok: false, error: 'SSH 执行失败（退出码 255）：\nPermission denied' })), 'Permission denied')
  assert.equal(errorLine('连接超时'), '连接超时')
  assert.equal(errorLine('  \n 第一行 \n第二行'), '第一行')
  assert.equal(statusLine(status({ exists: false })), '还没有 settings.json')
  assert.equal(statusLine(undefined, true), '正在读取…')
})

test('a node on a template says so, and says when only the provider is the same', () => {
  assert.deepEqual(templateLine(status({ matchedProfile: 'kimi', matchedModel: true })), { text: 'kimi', tone: 'success', exact: true })
  assert.deepEqual(templateLine(status({ matchedProfile: 'glm', matchedModel: false })), {
    text: 'glm（模型不同）',
    tone: 'accent',
    exact: false
  })
  assert.deepEqual(templateLine(status({ matchedProfile: null })), { text: '自定义配置', tone: 'neutral', exact: false })
  // Same provider and model as the template, but another key: said on the badge.
  assert.deepEqual(templateLine(status({ matchedProfile: 'glm', matchedModel: true, matchedKey: false })), {
    text: 'glm（密钥不同）',
    tone: 'accent',
    exact: false
  })
  assert.deepEqual(templateLine(status({ matchedProfile: 'glm-half', matchedModel: true, matchedKey: true })), {
    text: 'glm-half',
    tone: 'success',
    exact: true
  })
  assert.equal(templateLine(status({ exists: false })), null)
  assert.equal(templateLine(undefined), null)
})

test('a search and a filter leave the nodes that match', () => {
  const nodes = [node({ name: 'erp', host: '10.0.0.35' }), node({ name: 'gpu', host: '10.0.0.53' }), node({ name: 'build', host: '10.0.0.18' })]
  const statuses = {
    erp: status({ name: 'erp', model: 'haiku', baseUrl: 'https://api.minimax.cn/anthropic', matchedProfile: 'minimax-scale' }),
    gpu: status({ name: 'gpu', ok: false, error: '超时' }),
    build: status({ name: 'build', exists: false })
  }
  assert.deepEqual(visibleNodes(nodes, statuses, 'all', '', false).map((item) => item.name), ['erp', 'gpu', 'build'])
  assert.deepEqual(visibleNodes(nodes, statuses, 'bad', '', false).map((item) => item.name), ['gpu'])
  assert.deepEqual(visibleNodes(nodes, statuses, 'missing', '', false).map((item) => item.name), ['build'])
  assert.deepEqual(visibleNodes(nodes, statuses, 'ok', '', false).map((item) => item.name), ['erp'])
  assert.deepEqual(visibleNodes(nodes, statuses, 'all', 'MINIMAX', false).map((item) => item.name), ['erp'])
  assert.deepEqual(visibleNodes(nodes, statuses, 'all', '10.0.0.53', false).map((item) => item.name), ['gpu'])
  assert.deepEqual(visibleNodes(nodes, statuses, 'all', 'nothing', false), [])
  // A bucket leaves the nodes that are on it.
  assert.deepEqual(visibleNodes(nodes, statuses, 'tpl:minimax-scale', '', false).map((item) => item.name), ['erp'])
  assert.deepEqual(visibleNodes(nodes, statuses, 'custom', '', false).map((item) => item.name), [])
})

test('every node is in one slice: the templates in their order, the problems first', () => {
  const nodes = [node({ name: '本机' }), node({ name: 'erp' }), node({ name: 'gpu' }), node({ name: 'build' }), node({ name: 'fresh' })]
  const profiles = [
    { name: 'kimi', credentialKey: 'ANTHROPIC_API_KEY' as const, settings: { env: { ANTHROPIC_BASE_URL: 'https://api.kimi.com' }, model: 'k' }, hasSecret: true },
    { name: 'glm', credentialKey: 'ANTHROPIC_AUTH_TOKEN' as const, settings: { env: { ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn' }, model: 'opus' }, hasSecret: true }
  ]
  const statuses = {
    本机: status({ name: '本机', matchedProfile: 'glm' }),
    erp: status({ name: 'erp', matchedProfile: 'kimi' }),
    gpu: status({ name: 'gpu', ok: false, error: '超时' }),
    build: status({ name: 'build', exists: false })
  }
  assert.equal(bucketOf(statuses['本机']), 'tpl:glm')
  assert.equal(bucketOf(statuses['gpu']), 'bad')
  assert.equal(bucketOf(statuses['build']), 'missing')
  assert.equal(bucketOf(status({ matchedProfile: null })), 'custom')
  assert.equal(bucketOf(undefined), 'unknown')

  const all = slices(nodes, profiles, statuses)
  assert.deepEqual(
    all.map((slice) => [slice.key, slice.names]),
    [
      ['bad', ['gpu']],
      ['missing', ['build']],
      ['tpl:kimi', ['erp']],
      ['tpl:glm', ['本机']],
      ['custom', []],
      ['unknown', ['fresh']]
    ]
  )
  // A template's colour follows its place in the list, not how many nodes are on it.
  assert.deepEqual(all.filter((slice) => slice.kind === 'template').map((slice) => slice.slot), [0, 1])
  assert.equal(all.find((slice) => slice.key === 'tpl:glm')?.sub, 'opus · open.bigmodel.cn')
  assert.equal(
    all.reduce((sum, slice) => sum + slice.names.length, 0),
    nodes.length
  )
})

test('a job counts what it has done', () => {
  const job: Job = {
    id: 'j',
    profile: 'kimi',
    preserveRemote: true,
    startedAt: 1,
    cancelled: false,
    items: [
      { name: 'a', state: 'done' },
      { name: 'b', state: 'failed', error: 'x' },
      { name: 'c', state: 'running' },
      { name: 'd', state: 'pending' }
    ]
  }
  assert.deepEqual(jobProgress(job), { total: 4, ended: 2, ok: 1, failed: 1, cancelled: 0, percent: 50, running: true })
  assert.deepEqual(jobProgress(null), { total: 0, ended: 0, ok: 0, failed: 0, cancelled: 0, percent: 0, running: false })
})

test('the record of a switch reads as a sentence', () => {
  const entry = (states: HistoryEntry['items'][number]['state'][], cancelled = false): HistoryEntry => ({
    id: 'j',
    profile: 'kimi',
    startedAt: 1,
    finishedAt: 2,
    cancelled,
    items: states.map((state, index) => ({ name: String(index), state }))
  })
  assert.equal(historyLine(entry(['done', 'done'])), '2 台全部成功')
  assert.equal(historyLine(entry(['done', 'failed'])), '1/2 台成功，1 台失败')
  assert.equal(historyLine(entry(['done', 'cancelled'], true)), '已取消 · 1/2 台成功')
})

test('small things are shortened and counted', () => {
  assert.equal(shorten('  a\n b  '), 'a b')
  assert.equal(shorten('abcdef', 3), 'abc…')
  assert.equal(bytes(512), '512 B')
  assert.equal(bytes(2048), '2.0 KB')
  assert.equal(bytes(3 * 1024 * 1024), '3.0 MB')
  assert.equal(timeAgo(1_000, 1_000), '刚刚')
  assert.equal(timeAgo(1_000, 1_000 + 5 * 60_000), '5 分钟前')
  assert.equal(timeAgo(1_000, 1_000 + 3 * 3_600_000), '3 小时前')
  assert.equal(timeAgo(1_000, 1_000 + 2 * 86_400_000), '2 天前')
  assert.equal(usageCount({ a: status({ name: 'a', matchedProfile: 'kimi' }), b: status({ name: 'b', matchedProfile: 'kimi' }), c: status({ name: 'c' }) }, 'kimi'), 2)
  assert.equal(
    candidateLine({ hostId: 'h', host: 'h', name: 'h', connected: true, known: true, projects: [{ name: 'p1', path: '/a' }, { name: 'p2', path: '/b' }] }),
    '2 个项目：p1、p2'
  )
})
