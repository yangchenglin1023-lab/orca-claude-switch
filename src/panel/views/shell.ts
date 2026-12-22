// What stays around every tab: the header and tabs, the notices (the last outcome, and servers
// Orca has projects on that are not nodes yet), the toasts and the modals.
import { html, patch, patchKey, raw, reconcile, text, type Markup } from '../dom.ts'
import { allNodes, candidateLine, jobProgress, timeAgo, type Tone } from '../format.ts'
import { icon } from '../icons.ts'
import { TABS, type State, type Store } from '../store.ts'
import type { NodePreview } from '../../preview.ts'
import { badge, empty, ref, skeletonRows } from './parts.ts'

const TONE_ICON = { neutral: 'info', accent: 'info', success: 'check', warning: 'alert', danger: 'alert' } as const

/** A reading younger than this is "just now". */
const FRESH_MS = 90_000

/**
 * How old the shown readings are. A switch re-reads only the nodes it switched, so the oldest
 * reading dates the list and the newer ones are named.
 */
function freshness(S: State): string {
  const count = allNodes(S.view).length
  const nodes = `${count} 台节点`
  if (S.refreshing) return `${nodes} · 正在检测…`
  const times = Object.values(S.statuses).map((status) => status.checkedAt)
  if (times.length === 0) return `${nodes} · 尚未检测`
  const now = Date.now()
  const oldest = Math.min(...times)
  const fresh = times.filter((at) => now - at < FRESH_MS).length
  const base = now - oldest < FRESH_MS ? '刚刚检测' : `上次检测 ${timeAgo(oldest)}`
  return fresh > 0 && fresh < times.length ? `${nodes} · ${base}，其中 ${fresh} 台刚刚复核` : `${nodes} · ${base}`
}

function brand(S: State): Markup {
  const sub = S.error ? '无法连接插件' : !S.view ? '正在加载…' : freshness(S)
  return html`
    <div class="brand-mark">${icon('zap')}</div>
    <div class="brand-text">
      <div class="brand-title">Claude 配置切换</div>
      <div class="brand-sub">${sub}</div>
    </div>
    <button type="button" class="icon-btn" data-act="refresh" title="刷新全部节点" aria-label="刷新全部节点">
      ${icon('refresh', S.refreshing ? 'is-spinning' : '')}
    </button>
  `
}

function tabBar(S: State): Markup {
  const running = jobProgress(S.job).running
  return html`${TABS.map((tab) => {
    const active = S.tab === tab.id
    const dot = tab.id === 'nodes' && S.candidates.length > 0
    const busy = tab.id === 'switch' && running
    return html`<button
      type="button"
      role="tab"
      class="tab ${active ? 'is-active' : ''} ${busy ? 'is-busy' : ''}"
      aria-selected="${active}"
      data-act="tab"
      data-tab="${tab.id}"
    >
      ${tab.label}${dot ? raw('<span class="tab-dot"></span>') : ''}${busy ? icon('loader') : ''}
    </button>`
  })}`
}

function banner(S: State): Markup {
  if (!S.banner) return ''
  return html`<div class="banner is-${S.banner.tone}" role="status">
    ${icon(TONE_ICON[S.banner.tone])}
    <div class="banner-body">
      <div class="banner-title">${S.banner.title}</div>
      <div class="banner-text">${S.banner.text}</div>
    </div>
    <button type="button" class="icon-btn" data-act="dismiss-banner" aria-label="关闭提示">${icon('x')}</button>
  </div>`
}

function candidates(S: State): Markup {
  if (S.candidates.length === 0) return ''
  return html`<div class="candidates">
    <div class="candidates-head">${icon('sparkles')} 发现 ${S.candidates.length} 台新服务器</div>
    <div class="candidates-sub">Orca 里这些服务器上有项目，但还不是节点。确认后才会添加。</div>
    ${S.candidates.map(
      (candidate) => html`<div class="candidate">
        <div class="candidate-main">
          <div class="candidate-name">
            ${candidate.name} ${candidate.connected ? badge('Orca 已连接', 'success') : ''}
            ${candidate.known ? '' : badge('不在 SSH 配置里', 'warning')}
          </div>
          <div class="candidate-projects" title="${candidateLine(candidate)}">${candidateLine(candidate)}</div>
        </div>
        <button type="button" class="btn is-sm is-primary" data-act="add-candidate" data-id="${candidate.hostId}">
          ${candidate.known ? '添加' : '填写地址'}
        </button>
        <button type="button" class="btn is-sm is-subtle" data-act="dismiss-candidate" data-id="${candidate.hostId}">忽略</button>
      </div>`
    )}
  </div>`
}

function diffCard(item: NodePreview): Markup {
  if (!item.ok) {
    return html`<div class="diff">
      <div class="diff-head">${icon('server')} ${item.name} ${badge('读取失败', 'danger')}</div>
      <div class="diff-more">${item.error ?? '无法读取这台节点'}</div>
    </div>`
  }
  const changed = item.rows.filter((row) => row.changed).length
  return html`<div class="diff">
    <div class="diff-head">
      ${icon('server')} ${item.name} ${changed > 0 ? badge(`${changed} 项变化`, 'accent') : badge('无变化', 'neutral')}
    </div>
    ${item.rows.map(
      (row) => html`<div class="diff-row ${row.changed ? 'is-changed' : ''}">
        <span class="diff-label">${row.label}</span>
        <span class="diff-from">${row.from}</span>
        <span class="diff-arrow">→</span>
        <span class="diff-to">${row.to}</span>
      </div>`
    )}
    ${item.removed.length > 0 ? html`<div class="diff-more"><span>将移除：<b>${item.removed.join('、')}</b></span></div>` : ''}
    ${item.added.length > 0 ? html`<div class="diff-more"><span>将新增：<b>${item.added.join('、')}</b></span></div>` : ''}
    ${item.overwritten.length > 0 ? html`<div class="diff-more"><span>将覆盖节点上的：<b>${item.overwritten.join('、')}</b></span></div>` : ''}
    ${item.kept.length > 0 ? html`<div class="diff-more"><span>模板里的 <b>${item.kept.join('、')}</b> 不应用，节点保留自己的。</span></div>` : ''}
    ${item.overwrite ? html`<div class="diff-more"><span>完整覆盖：其余设置会被丢弃。</span></div>` : ''}
  </div>`
}

function switchModal(S: State, profile: string): Markup {
  const preserve = S.preserve ?? S.view?.options.preserveRemote ?? true
  const count = S.selected.length
  return html`<div class="modal-backdrop" data-act="backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="确认切换">
      <div class="modal-head">${icon('zap')} 确认切换 ${count} 台到 ${profile}？</div>
      <div class="modal-body">
        <div class="modal-text">
          每台会先自动备份 settings.json 和 .claude.json，可随时回滚。${preserve ? '只替换模型、Base URL、凭据等受管字段，其余设置保留。' : '用模板完整覆盖 settings.json。'}
        </div>
        ${S.previewing ? skeletonRows(Math.min(count, 4)) : (S.preview ?? []).map(diffCard)}
      </div>
      <div class="modal-foot">
        <button type="button" class="btn is-ghost" data-act="close-confirm">取消</button>
        <button type="button" class="btn is-primary" data-act="start-switch" ${S.previewing ? 'disabled' : ''}>
          ${icon('zap')} 确认切换
        </button>
      </div>
    </div>
  </div>`
}

function confirmModal(S: State): Markup {
  const modal = S.modal
  if (!modal) return ''
  return html`<div class="modal-backdrop" data-act="backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="${modal.title}">
      <div class="modal-head">${icon(modal.danger ? 'alert' : 'restore')} ${modal.title}</div>
      <div class="modal-body"><div class="modal-text">${modal.text}</div></div>
      <div class="modal-foot">
        <button type="button" class="btn is-ghost" data-act="close-modal">取消</button>
        <button type="button" class="btn ${modal.danger ? 'is-danger' : 'is-primary'}" data-act="confirm-modal">${modal.confirmLabel}</button>
      </div>
    </div>
  </div>`
}

function toastText(message: string, tone: Tone): Markup {
  return html`${icon(TONE_ICON[tone])}<span>${message}</span>`
}

export function mountShell(root: HTMLElement, store: Store) {
  root.innerHTML = `
    <header class="topbar">
      <div class="brand" data-ref="brand"></div>
      <nav class="tabs" role="tablist" aria-label="功能">
        <div class="tabs-row" data-ref="tabs" style="display:contents"></div>
        <span class="tab-indicator" data-ref="indicator"></span>
      </nav>
    </header>
    <div class="notices" data-ref="notices"></div>
    <main class="content" data-ref="content"></main>
    <div class="toasts" data-ref="toasts" aria-live="polite"></div>
    <div class="modal-root" data-ref="modal"></div>`

  const brandEl = ref(root, 'brand')
  const tabsEl = ref(root, 'tabs')
  const indicator = ref(root, 'indicator')
  const notices = ref(root, 'notices')
  const content = ref(root, 'content')
  const toasts = ref(root, 'toasts')
  const modal = ref(root, 'modal')

  // The underline follows the open tab; it is one element, so it slides instead of jumping.
  const placeIndicator = (): void => {
    const active = tabsEl.querySelector('.tab.is-active') as HTMLElement | null
    if (!active) return
    indicator.style.setProperty('--x', `${active.offsetLeft}px`)
    indicator.style.setProperty('--w', `${active.offsetWidth}px`)
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(placeIndicator).observe(tabsEl)

  const update = (): void => {
    const { S } = store
    root.classList.toggle('has-bar', S.tab === 'switch')
    patch(brandEl, brand(S))
    patch(tabsEl, tabBar(S))
    requestAnimationFrame(placeIndicator)
    patch(notices, text(banner(S)) + text(candidates(S)))

    reconcile(
      toasts,
      S.toasts,
      (item) => String(item.id),
      (item) => toastText(item.text, item.tone),
      (item) => `toast is-${item.tone}`
    )

    const profile = store.chosenProfile()
    const key = S.modal ? `ask:${S.modal.title}:${S.modal.text}` : S.confirm ? `switch:${profile}:${S.selected.join(',')}:${S.previewing}:${S.preview ? S.preview.length : -1}` : ''
    patchKey(modal, key, S.modal ? confirmModal(S) : S.confirm ? switchModal(S, profile) : '')
  }

  // The open tab's view is put in `content` by app.ts, which calls its own update after this one.
  return { update, content }
}
