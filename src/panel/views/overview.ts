// 总览: what every node runs now. The distribution says how the nodes split between templates;
// under it they are grouped by what they are on, and a group or a single node can be switched
// from here, straight to the preview, without going through the switch tab.
import { html, patch, reconcile, text, type Markup, type Raw } from '../dom.ts'
import { allNodes, nodeTemplate, slices, statusKind, statusLine, timeAgo, visibleNodes, type Filter, type Slice, type StatusKind } from '../format.ts'
import { icon } from '../icons.ts'
import type { Node, NodeStatus } from '../../model.ts'
import type { State, Store } from '../store.ts'
import { badge, dot, empty, kv, quickChooser, ref, sameNames, seriesInk, seriesVar, swatch, tweenNumber, type KvRow } from './parts.ts'

const TILES: { id: 'all' | StatusKind; label: string; tone: string }[] = [
  { id: 'all', label: '全部', tone: '' },
  { id: 'ok', label: '正常', tone: 'is-ok' },
  { id: 'bad', label: '失败', tone: 'is-bad' },
  { id: 'missing', label: '无配置', tone: 'is-missing' }
]

/** A group that cannot be switched as a whole: its nodes cannot be read. */
const NO_SWITCH: Slice['kind'][] = ['bad', 'unknown']

function detail(store: Store, node: Node, status: NodeStatus | undefined): Raw {
  const { S } = store
  if (S.quick && !S.quick.group && S.quick.names.length === 1 && S.quick.names[0] === node.name) return quickChooser(store, [node.name])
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
    // Orca starts a chat with one of these names, so after a switch the same chat runs whatever
    // the name points to now; Claude Code's "Default (recommended)" is the Opus one.
    ...(status.slots
      ? ([
          { label: 'Opus 档', value: status.slots.opus || '—', tone: status.slots.opus ? ('ok' as const) : ('warn' as const), code: true },
          { label: 'Sonnet 档', value: status.slots.sonnet || '—', code: true },
          { label: 'Haiku 档', value: status.slots.haiku || '—', code: true }
        ] satisfies KvRow[])
      : []),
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
  const slots = status.slots
  return html`${kv(rows)}${slots ? html`<div class="node-note">${slotsNote(slots)}</div>` : ''}${actions}`
}

/** What the three names mean for someone who switches accounts and then reloads a chat. */
function slotsNote(slots: NonNullable<NodeStatus['slots']>): Markup {
  if (!slots.opus) {
    return '没有设置 Opus 档：Claude Code 的“默认（推荐）”会落到它内置的模型上，第三方账号用不了。到“模板”页给这个账号补上 Opus 档。'
  }
  return html`Orca 的对话页按档位名启动，选择器里标“默认”的是 <b>Opus 档</b>。切换账号后重载对话，同一个档位就指向新账号的模型。`
}

function row(store: Store, node: Node, kind: StatusKind): Raw {
  const { S } = store
  const status = S.statuses[node.name]
  // The group says which template the node is on; the badge only says when that is not the
  // whole story (another model, another key, a template in the holding shelf).
  const template = nodeTemplate(status, S.view)
  const names = JSON.stringify([node.name])
  return html`
    <div class="node-head" data-act="expand" data-name="${node.name}">
      ${dot(kind)}
      <span class="node-main">
        <span class="node-name"><span>${node.name}</span>${template && !template.exact ? badge(template.text, template.tone) : ''}</span>
        <span class="node-sub">${statusLine(status, S.refreshing)}</span>
      </span>
      <span class="node-meta">${status ? timeAgo(status.checkedAt) : ''}</span>
      ${kind === 'ok' || kind === 'missing'
        ? html`<button type="button" class="icon-btn quick-btn" data-act="quick-open" data-names="${names}" title="切换 ${node.name}" aria-label="切换 ${node.name}">
            ${icon('zap')}
          </button>`
        : ''}
      <span class="chev">${icon('down')}</span>
    </div>
    <div class="node-body">
      <div class="node-body-inner"><div class="node-detail">${detail(store, node, status)}</div></div>
    </div>
  `
}

/** What a group is made of. It never changes while the group exists, so its rows are kept. */
function groupShell(slice: Slice): Raw {
  return html`
    <header class="group-head">
      ${swatch(slice)}
      <span class="group-main">
        <span class="group-name"><span>${slice.label}</span>${slice.shelved ? badge('已暂存', 'warning') : ''}</span>
        <span class="group-sub" title="${slice.shelved ? '这个模板在暂存夹里，这些节点还在用它' : ''}">${slice.shelved ? '在暂存夹里，这些节点还在用它 · ' : ''}${slice.sub}</span>
      </span>
      <span class="group-count" data-ref="count"></span>
      ${NO_SWITCH.includes(slice.kind)
        ? ''
        : html`<button type="button" class="btn is-sm is-ghost" data-act="quick-open" data-group="1">${icon('zap')} 切换</button>`}
    </header>
    <div class="fold" data-ref="fold"><div class="fold-inner" data-ref="quick"></div></div>
    <div class="group-rows" data-ref="rows"></div>
  `
}

function segment(slice: Slice, total: number): Raw {
  const share = total > 0 ? Math.round((slice.names.length / total) * 100) : 0
  const tip = `${slice.label}${slice.shelved ? '（已暂存）' : ''} · ${slice.names.length} 台 · ${share}%`
  return html`<button
    type="button"
    class="seg-btn"
    data-act="filter"
    data-filter="${slice.key}"
    data-tip="${tip}"
    aria-label="${tip}"
  >
    <span class="seg-label">${slice.names.length}</span>
  </button>`
}

/** What a legend chip is made of; the chip itself is the row `reconcile` keeps. */
function legendChip(slice: Slice): Raw {
  return html`${swatch(slice)}<span class="legend-name">${slice.label}</span>${slice.shelved ? html`<span class="legend-flag" title="在暂存夹里：不再参与切换，这些节点还在用它">暂存</span>` : ''}<span class="legend-count">${slice.names.length}</span>`
}

export function mountOverview(root: HTMLElement, store: Store): () => void {
  root.innerHTML = text(html`
    <div class="card dist" style="--i:0">
      <div class="dist-head">
        <span class="dist-title">模型分布</span>
        <span class="dist-total" data-ref="dist-total"></span>
      </div>
      <div class="segbar" data-ref="segbar" role="group" aria-label="各模板的节点数"></div>
      <div class="legend" data-ref="legend"></div>
    </div>
    <div class="tiles" style="--i:1">
      ${TILES.map(
        (tile) => html`<button type="button" class="tile ${tile.tone}" data-act="filter" data-filter="${tile.id}" data-ref="tile-${tile.id}">
          <span class="tile-value" data-ref="tile-value-${tile.id}">0</span>
          <span class="tile-label"><span class="tile-dot"></span>${tile.label}</span>
        </button>`
      )}
    </div>
    <div class="toolbar" style="--i:2">
      <div class="search">
        ${icon('search')}
        <input type="search" data-input="query" placeholder="搜索节点、模型或模板" aria-label="搜索节点" />
      </div>
    </div>
    <div class="groups" style="--i:3" data-ref="groups"></div>
    <div data-ref="empty"></div>`)
  const segbar = ref(root, 'segbar')
  const legend = ref(root, 'legend')
  const groupsEl = ref(root, 'groups')
  const emptyEl = ref(root, 'empty')

  return () => {
    const { S } = store
    const nodes = allNodes(S.view)
    const kinds = new Map(nodes.map((node) => [node.name, statusKind(S.statuses[node.name], S.refreshing)]))
    const count = (kind: StatusKind): number => [...kinds.values()].filter((value) => value === kind).length
    const all = slices(nodes, S.view?.profiles ?? [], S.statuses)

    for (const tile of TILES) {
      const el = ref(root, `tile-${tile.id}`)
      const on = S.filter === tile.id
      el.classList.toggle('is-on', on)
      el.setAttribute('aria-pressed', String(on))
      tweenNumber(ref(root, `tile-value-${tile.id}`), tile.id === 'all' ? nodes.length : count(tile.id))
    }

    // The bar is one whole split into parts; a part at zero draws nothing.
    patch(ref(root, 'dist-total'), nodes.length > 0 ? `${nodes.length} 台节点` : '')
    const inBar = all.filter((slice) => slice.names.length > 0)
    segbar.classList.toggle('is-empty', inBar.length === 0)
    reconcile(
      segbar,
      inBar,
      (slice) => slice.key,
      (slice) => segment(slice, nodes.length),
      (slice, index) =>
        `seg is-${slice.kind} ${S.filter === slice.key ? 'is-on' : ''} ${S.filter !== 'all' && S.filter !== slice.key ? 'is-dim' : ''} ${
          index === 0 ? 'is-first' : ''
        } ${index === inBar.length - 1 ? 'is-last' : ''} ${slice.shelved ? 'is-shelved' : ''}`,
      (slice) => ({ 'aria-pressed': String(S.filter === slice.key) }),
      (slice) => `--seg:${seriesVar(slice)};--seg-ink:${seriesInk(slice)};flex-grow:${slice.names.length}`
    )
    reconcile(
      legend,
      all.filter((slice) => slice.kind === 'template' || slice.names.length > 0),
      (slice) => slice.key,
      legendChip,
      (slice) => `legend-chip ${S.filter === slice.key ? 'is-on' : ''} ${slice.shelved ? 'is-shelved' : ''}`,
      (slice) => ({
        role: 'button',
        tabindex: '0',
        'aria-pressed': String(S.filter === slice.key),
        'data-act': 'filter',
        'data-filter': slice.key
      })
    )

    const visible = visibleNodes(nodes, S.statuses, S.filter, S.query, S.refreshing)
    const groups = all
      .map((slice) => ({ slice, nodes: visible.filter((node) => slice.names.includes(node.name)) }))
      .filter((group) => group.nodes.length > 0)
    reconcile(
      groupsEl,
      groups,
      (group) => group.slice.key,
      (group) => groupShell(group.slice),
      (group) => `group is-${group.slice.kind}`,
      undefined,
      (group) => `--seg:${seriesVar(group.slice)}`
    )
    for (const el of Array.from(groupsEl.children) as HTMLElement[]) {
      const group = groups.find((item) => item.slice.key === el.dataset.key)
      if (!group) continue
      const names = group.nodes.map((node) => node.name)
      patch(ref(el, 'count'), `${names.length} 台`)
      const open = S.quick !== null && S.quick.group && sameNames(S.quick.names, names)
      patch(ref(el, 'quick'), open ? quickChooser(store, names) : '')
      ref(el, 'fold').classList.toggle('is-open', open)
      const button = el.querySelector<HTMLElement>('[data-act="quick-open"]')
      if (button) button.dataset.names = JSON.stringify(names)
      reconcile(
        ref(el, 'rows'),
        group.nodes,
        (node) => node.name,
        (node) => row(store, node, kinds.get(node.name) ?? 'unknown'),
        (node) =>
          `node-row is-${kinds.get(node.name) ?? 'unknown'} ${S.expanded === node.name ? 'is-expanded' : ''} ${S.fresh[node.name] ? 'is-fresh' : ''}`,
        (node) => ({
          role: 'button',
          tabindex: '0',
          'aria-expanded': String(S.expanded === node.name),
          'data-act': 'expand',
          'data-name': node.name
        })
      )
    }

    const template = S.filter.startsWith('tpl:') && S.filter !== 'tpl:other' ? S.filter.slice(4) : ''
    const rest = template ? nodes.filter((node) => S.statuses[node.name]?.matchedProfile !== template).length : 0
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
          : template && rest > 0
            ? empty(
                'layers',
                `没有节点在 ${template} 上`,
                '可以把它余下的节点切过去：先看预览，再确认。',
                html`<button type="button" class="btn is-sm is-primary" data-act="switch-rest" data-name="${template}">
                  ${icon('zap')} 把其余 ${rest} 台切到 ${template}
                </button>`
              )
            : empty('search', '没有匹配的节点', '换个关键词，或点“全部”取消筛选。')
    )
  }
}
