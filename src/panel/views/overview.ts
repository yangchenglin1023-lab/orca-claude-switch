// 总览: what every node runs now. A row opens to show the whole config and what can be done with it.
import { html, patch, reconcile, text, type Markup, type Raw } from '../dom.ts'
import { allNodes, statusKind, statusLine, templateLine, timeAgo, visibleNodes, type StatusKind } from '../format.ts'
import { icon } from '../icons.ts'
import type { Node, NodeStatus } from '../../model.ts'
import type { State, Store } from '../store.ts'
import { badge, dot, empty, kv, ref, type KvRow } from './parts.ts'

function tile(id: State['filter'], label: string, value: number, tone: string, on: boolean): Markup {
  return html`<button type="button" class="tile ${tone} ${on ? 'is-on' : ''}" data-act="filter" data-filter="${id}">
    <span class="tile-value">${value}</span>
    <span class="tile-label">${label}</span>
  </button>`
}

function detail(node: Node, status: NodeStatus | undefined): Raw {
  const actions = html`<div class="row-actions">
    <button type="button" class="btn is-sm is-primary" data-act="go-switch" data-name="${node.name}">${icon('zap')} 切换</button>
    <button type="button" class="btn is-sm is-ghost" data-act="go-backups" data-name="${node.name}">${icon('database')} 备份</button>
    <button type="button" class="btn is-sm is-ghost" data-act="test-node" data-name="${node.name}">${icon('refresh')} 重新检测</button>
  </div>`
  if (!status) return html`<div class="node-sub">尚未检测这台节点。</div>${actions}`
  if (!status.ok) return html`<div class="error-box">${status.error ?? '读取失败'}</div>${actions}`
  const rows: KvRow[] = [
    { label: '状态', value: status.exists ? '正常' : '还没有 settings.json', tone: status.exists ? ('ok' as const) : ('warn' as const) },
    { label: '主机', value: `${status.hostname ?? ''}${status.user ? `（${status.user}）` : ''}` },
    { label: 'Base URL', value: status.baseUrl || '—', code: true },
    { label: '模型', value: status.model || '—' },
    { label: '凭据', value: status.credential ?? '—', tone: status.credentialType ? ('ok' as const) : ('warn' as const) }
  ]
  if (status.credentialType === 'ANTHROPIC_API_KEY') {
    rows.push({
      label: '密钥批准',
      value: status.apiKeyApproved ? '已批准' : status.apiKeyRejected ? '已拒绝' : '未批准',
      tone: status.apiKeyApproved ? ('ok' as const) : status.apiKeyRejected ? ('bad' as const) : ('warn' as const)
    })
  }
  if (status.context) rows.push({ label: '上下文', value: status.context })
  if (status.effortLevel) rows.push({ label: 'Effort', value: status.effortLevel })
  rows.push({ label: 'Hooks', value: status.hooksPresent ? '有' : '无' })
  rows.push({ label: 'Onboarding', value: status.onboarding ? '已完成' : '未完成', tone: status.onboarding ? ('ok' as const) : ('warn' as const) })
  if (status.claudeJsonSize !== undefined) rows.push({ label: '.claude.json', value: `${status.claudeJsonSize} 字节` })
  if (status.envKeys && status.envKeys.length > 0) {
    rows.push({
      label: 'env 变量',
      value: '',
      html: html`<span class="env-chips">${status.envKeys.map((key) => html`<code>${key}</code>`)}</span>`
    })
  }
  if (status.path) rows.push({ label: '路径', value: status.path, code: true })
  if (status.durationMs !== undefined) rows.push({ label: '耗时', value: `${status.durationMs} 毫秒` })
  return html`${kv(rows)}${actions}`
}

function row(node: Node, S: State, kind: StatusKind): Raw {
  const status = S.statuses[node.name]
  const template = templateLine(status)
  return html`
    <button type="button" class="node-head" data-act="expand" data-name="${node.name}">
      ${dot(kind)}
      <span class="node-main">
        <span class="node-name"><span>${node.name}</span>${template ? badge(template.text, template.tone) : ''}</span>
        <span class="node-sub">${statusLine(status, S.refreshing)}</span>
      </span>
      <span class="node-meta">${status ? timeAgo(status.checkedAt) : ''}</span>
      <span class="chev">${icon('down')}</span>
    </button>
    <div class="node-body">
      <div class="node-body-inner"><div class="node-detail">${detail(node, status)}</div></div>
    </div>
  `
}

export function mountOverview(root: HTMLElement, store: Store): () => void {
  root.innerHTML = text(html`
    <div class="tiles" data-ref="tiles"></div>
    <div class="toolbar">
      <div class="search">
        ${icon('search')}
        <input type="search" data-input="query" placeholder="搜索节点、模型或模板" aria-label="搜索节点" />
      </div>
    </div>
    <div class="node-list" data-ref="list"></div>
    <div data-ref="empty"></div>`)
  const tiles = ref(root, 'tiles')
  const list = ref(root, 'list')
  const emptyEl = ref(root, 'empty')

  return () => {
    const { S } = store
    const nodes = allNodes(S.view)
    const kinds = new Map(nodes.map((node) => [node.name, statusKind(S.statuses[node.name], S.refreshing)]))
    const count = (kind: StatusKind): number => [...kinds.values()].filter((value) => value === kind).length
    patch(
      tiles,
      html`${tile('all', '全部', nodes.length, '', S.filter === 'all')}${tile('ok', '正常', count('ok'), 'is-ok', S.filter === 'ok')}${tile(
        'bad',
        '失败',
        count('bad'),
        'is-bad',
        S.filter === 'bad'
      )}${tile('missing', '无配置', count('missing'), 'is-missing', S.filter === 'missing')}`
    )
    const visible = visibleNodes(nodes, S.statuses, S.filter, S.query, S.refreshing)
    reconcile(
      list,
      visible,
      (node) => node.name,
      (node) => row(node, S, kinds.get(node.name) ?? 'unknown'),
      (node) => `node-row is-${kinds.get(node.name)} ${S.expanded === node.name ? 'is-expanded' : ''}`,
      (node) => ({ 'aria-expanded': String(S.expanded === node.name) })
    )
    patch(
      emptyEl,
      visible.length > 0
        ? ''
        : nodes.length <= 1 && S.filter === 'all' && !S.query
          ? empty(
              'server',
              '还没有远程节点',
              '到“节点”页添加服务器，或到“设置”页从 ClaudeRemoteSwitch 导入现有配置。',
              html`<button type="button" class="btn is-sm is-primary" data-act="go-nodes">${icon('plus')} 添加节点</button>`
            )
          : empty('search', '没有匹配的节点', '换个关键词，或点“全部”取消筛选。')
    )
  }
}
