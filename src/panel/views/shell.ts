// What stays around every tab: the header and tabs, the notices (the last error, the servers
// Orca has projects on that are not nodes yet, the keyboard shortcuts), the job dock, the
// toasts and the modals.
import { html, patch, patchKey, raw, reconcile, text, type Markup } from '../dom.ts'
import { allNodes, candidateLine, jobProgress, timeAgo, type Tone } from '../format.ts'
import { icon } from '../icons.ts'
import { TABS, type State, type Store } from '../store.ts'
import type { NodePreview } from '../../preview.ts'
import { badge, empty, ref, skeletonRows } from './parts.ts'

const TONE_ICON = { neutral: 'info', accent: 'info', success: 'check', warning: 'alert', danger: 'alert' } as const

const SHORTCUTS: [string[], string][] = [
  [['1', '6'], '切换页签（总览、切换、节点、模板、备份、设置）'],
  [['/'], '搜索节点'],
  [['R'], '刷新全部节点'],
  [['?'], '打开或关闭这份说明'],
  [['Esc'], '关闭弹窗、选择器或表单'],
  [['Ctrl', 'Enter'], '提交正在填写的表单']
]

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
      <div class="brand-title">模型配置切换<span class="brand-tag">非官方</span></div>
      <div class="brand-sub">${sub}</div>
    </div>
    <button type="button" class="icon-btn" data-act="toggle-help" title="键盘快捷键" aria-label="键盘快捷键" aria-expanded="${S.help}">
      ${icon('info')}
    </button>
    <button type="button" class="icon-btn" data-act="refresh" title="刷新全部节点（R）" aria-label="刷新全部节点">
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
      title="${tab.label}（${TABS.indexOf(tab) + 1}）"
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
    <button type="button" class="candidates-head" data-act="toggle-candidates" aria-expanded="${S.candidatesOpen}">
      ${icon('sparkles')}
      <span class="candidates-title">发现 ${S.candidates.length} 台新服务器</span>
      <span class="candidates-sub">Orca 里有项目，还不是节点</span>
      <span class="chev">${icon('down')}</span>
    </button>
    <div class="fold ${S.candidatesOpen ? 'is-open' : ''}" data-ref="cand-fold">
      <div class="fold-inner">
        <div class="candidates-body">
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
        </div>
      </div>
    </div>
  </div>`
}

function help(S: State): Markup {
  if (!S.help) return ''
  return html`<div class="card help">
    <div class="help-head">
      <span class="card-title">键盘快捷键</span>
      <button type="button" class="icon-btn" data-act="toggle-help" aria-label="关闭说明">${icon('x')}</button>
    </div>
    <dl class="keys">
      ${SHORTCUTS.map(
        ([keys, what]) => html`<dt>${keys.map((key) => html`<kbd>${key}</kbd>`)}</dt>
          <dd>${what}</dd>`
      )}
    </dl>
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
    ${item.claudeJson === 'approve'
      ? html`<div class="diff-more"><span><b>.claude.json</b>：标记已完成引导，并把密钥末 20 位加入已批准列表（Claude Code 不再询问）。</span></div>`
      : html`<div class="diff-more"><span><b>.claude.json</b> 不修改：Claude Code 第一次使用新密钥时按自己的流程询问。</span></div>`}
  </div>`
}

function switchModal(S: State, profile: string): Markup {
  const preserve = S.preserve ?? S.view?.options.preserveRemote ?? true
  const count = S.selected.length
  const items = S.preview ?? []
  const changing = items.filter((item) => item.ok && item.rows.some((row) => row.changed)).length
  const unreadable = items.filter((item) => !item.ok).length
  const summary = S.previewing
    ? ''
    : html`<div class="modal-summary">
        ${changing > 0 ? html`<span class="badge is-accent">${changing} 台会变化</span>` : ''}
        ${changing < items.length - unreadable ? html`<span class="badge">${items.length - unreadable - changing} 台无变化</span>` : ''}
        ${unreadable > 0 ? html`<span class="badge is-danger">${unreadable} 台读取失败</span>` : ''}
      </div>`
  return html`<div class="modal-backdrop" data-act="backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="确认切换">
      <div class="modal-head">${icon('zap')} 确认切换 ${count} 台到 ${profile}？</div>
      <div class="modal-body">
        <div class="modal-text">
          每台会先自动备份要改写的文件，可随时回滚。${preserve ? '只替换模型、Base URL、凭据等受管字段，其余设置保留。' : '用模板完整覆盖 settings.json。'}
        </div>
        <div class="modal-text modal-note">
          Orca 的对话页是按档位名启动的：用 Opus / Sonnet 的对话，重载后自动换成新账号的模型；之前手动选过具体模型名的对话会提示“模型不可用”，在它的模型选择里改选 Opus 或 Sonnet，以后切换账号就不用再选。
        </div>
        ${summary}
        ${S.previewing ? skeletonRows(Math.min(count, 4)) : items.map(diffCard)}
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

/** The job as a small bar at the foot of the other tabs: its progress, then how it ended. */
function dockRunning(S: State): Markup {
  const job = S.job!
  return html`<div class="dock-progress"><div class="dock-fill" data-ref="dock-fill"></div></div>
    <div class="dock-row">
      <span class="dock-icon">${icon('loader', 'is-spinning')}</span>
      <span class="dock-text"><b>正在切换到 ${job.profile}</b><span data-ref="dock-count"></span></span>
      <button type="button" class="btn is-sm is-ghost" data-act="cancel-job">取消</button>
    </div>`
}

function dockFinished(S: State): Markup {
  const job = S.job!
  const outcome = S.outcome?.jobId === job.id ? S.outcome : null
  return html`<div class="dock-row">
    <span class="dock-icon">${icon(outcome?.tone === 'success' ? 'check' : 'alert')}</span>
    <span class="dock-text">
      <b>${outcome?.title ?? `已切换到 ${job.profile}`}</b>
      <span>${outcome?.text ?? ''}</span>
    </span>
    <button type="button" class="btn is-sm is-ghost" data-act="dock-go">查看</button>
    <button type="button" class="icon-btn" data-act="dismiss-dock" aria-label="关闭">${icon('x')}</button>
  </div>`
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
    <div class="notices">
      <div data-ref="banner"></div>
      <div data-ref="candidates"></div>
      <div data-ref="help"></div>
    </div>
    <main class="content" data-ref="content"></main>
    <div class="dock" data-ref="dock" role="status" aria-live="polite"></div>
    <div class="toasts" data-ref="toasts" aria-live="polite"></div>
    <div class="modal-root" data-ref="modal"></div>`

  const brandEl = ref(root, 'brand')
  const tabsEl = ref(root, 'tabs')
  const indicator = ref(root, 'indicator')
  const bannerEl = ref(root, 'banner')
  const candidatesEl = ref(root, 'candidates')
  const helpEl = ref(root, 'help')
  const content = ref(root, 'content')
  const dock = ref(root, 'dock')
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
    const job = S.job
    const progress = jobProgress(job)
    // The switch tab shows the job in its own page and action bar; the dock is for the others.
    const dockShown = job !== null && S.tab !== 'switch' && S.dockDismissed !== job.id
    const outcome = S.outcome
    const tone = progress.running ? 'is-running' : outcome && outcome.jobId === job?.id && outcome.tone === 'success' ? 'is-done' : 'is-failed'
    root.classList.toggle('has-bar', S.tab === 'switch')
    root.classList.toggle('has-dock', dockShown)
    root.classList.toggle('is-loading', S.refreshing)
    patch(brandEl, brand(S))
    patch(tabsEl, tabBar(S))
    requestAnimationFrame(placeIndicator)
    patch(bannerEl, banner(S))
    patch(candidatesEl, candidates(S))
    patch(helpEl, help(S))

    dock.className = `dock ${dockShown ? 'is-shown' : ''} ${job ? tone : ''}`
    if (!job || !dockShown) {
      patchKey(dock, '', '')
    } else if (progress.running) {
      patchKey(dock, `running:${job.id}`, dockRunning(S))
      ref(dock, 'dock-fill').style.width = `${progress.percent}%`
      ref(dock, 'dock-count').textContent = `${progress.ended}/${progress.total} 台已完成`
    } else {
      patchKey(dock, `finished:${job.id}`, dockFinished(S))
    }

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
