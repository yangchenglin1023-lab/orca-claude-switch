// 切换: pick a template, tick the nodes, confirm with a preview of what changes, and watch it run.
import { html, patch, patchKey, reconcile, type Raw } from '../dom.ts'
import {
  allNodes,
  dateTime,
  historyLine,
  hostOf,
  ITEM_TEXT,
  jobProgress,
  profileModel,
  shorten,
  statusKind,
  statusLine,
  templateLine,
  usageCount
} from '../format.ts'
import { icon, type IconName } from '../icons.ts'
import { PROTECTED_TOP_LEVEL_KEYS, type JobItem, type ProfileView } from '../../model.ts'
import type { State, Store } from '../store.ts'
import { badge, dot, empty, ref, toggle } from './parts.ts'

function templateCard(profile: ProfileView, S: State): Raw {
  const env = (profile.settings.env ?? {}) as Record<string, unknown>
  const baseUrl = typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL : ''
  const count = usageCount(S.statuses, profile.name)
  return html`
    <span class="radio"></span>
    <span class="tpl-main">
      <span class="tpl-name">${profile.name} ${profile.hasSecret ? '' : badge('未填密钥', 'warning')}</span>
      <span class="tpl-sub">
        ${hostOf(baseUrl) || '未设置 Base URL'} · ${profileModel(profile) || '未指定模型'} ·
        ${profile.credentialKey === 'ANTHROPIC_API_KEY' ? 'API Key' : 'Auth Token'}
      </span>
    </span>
    <span class="tpl-count">${count > 0 ? `${count} 台在用` : ''}</span>
  `
}

function itemIcon(state: JobItem['state']): IconName {
  switch (state) {
    case 'done':
      return 'check'
    case 'failed':
      return 'x'
    case 'cancelled':
      return 'x'
    case 'running':
      return 'loader'
    default:
      return 'more'
  }
}

function itemText(item: JobItem): string {
  const base =
    item.state === 'done'
      ? `${item.result?.model || '已写入'} · ${hostOf(item.result?.base_url)}`
      : item.state === 'failed'
        ? shorten(item.error ?? '失败', 220)
        : ITEM_TEXT[item.state]
  if (!item.verify) return base
  return item.verify.ok ? `${base} · 已验证可用` : `${base} · 未通过验证：${shorten(item.verify.detail ?? '供应商没有接受这次请求', 160)}`
}

function jobCard(S: State): Raw {
  return html`
    <div class="job-head" data-ref="job-head"></div>
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" data-ref="job-progress">
      <div class="progress-bar" data-ref="job-bar"></div>
    </div>
    <div class="job-items" data-ref="job-items"></div>
    <div data-ref="job-foot"></div>
  `
}

export function mountSwitch(root: HTMLElement, store: Store): () => void {
  root.innerHTML = `
    <div class="section">
      <h2 class="section-title">1 · 选择模板</h2>
      <div class="tpl-grid" data-ref="profiles"></div>
    </div>
    <div class="section">
      <div class="section-head">
        <h2 class="section-title">2 · 选择节点</h2>
        <div class="row-gap" data-ref="chips"></div>
      </div>
      <div class="pick-list" data-ref="nodes"></div>
    </div>
    <div class="section" data-ref="options"></div>
    <div class="section" data-ref="job"></div>
    <div class="section" data-ref="history"></div>
    <div class="sticky-bar" data-ref="bar"></div>`
  const profiles = ref(root, 'profiles')
  const chips = ref(root, 'chips')
  const nodesEl = ref(root, 'nodes')
  const options = ref(root, 'options')
  const jobEl = ref(root, 'job')
  const history = ref(root, 'history')
  const bar = ref(root, 'bar')
  // The job this view has already brought into sight.
  let shownJob: string | null = null

  return () => {
    const { S } = store
    const view = S.view
    const list = view?.profiles ?? []
    const chosen = store.chosenProfile()
    const nodes = allNodes(view)
    const selected = S.selected.filter((name) => nodes.some((node) => node.name === name))
    const running = jobProgress(S.job).running
    const target = list.find((profile) => profile.name === chosen)

    patch(
      profiles,
      list.length > 0
        ? ''
        : empty(
            'layers',
            '还没有配置模板',
            '先创建一个模板（Base URL、模型和 API Key），再回来切换。',
            html`<button type="button" class="btn is-sm is-primary" data-act="go-templates">${icon('plus')} 创建模板</button>`
          )
    )
    reconcile(
      profiles,
      list,
      (profile) => profile.name,
      (profile) => templateCard(profile, S),
      (profile) => `tpl-card ${profile.name === chosen ? 'is-selected' : ''}`,
      (profile) => ({
        role: 'radio',
        tabindex: '0',
        'aria-checked': String(profile.name === chosen),
        'data-act': 'set-profile',
        'data-name': profile.name
      })
    )

    const onTemplate = nodes.filter((node) => S.statuses[node.name]?.matchedProfile === chosen).map((node) => node.name)
    const others = nodes.filter((node) => S.statuses[node.name]?.matchedProfile !== chosen).map((node) => node.name)
    patch(
      chips,
      html`
        <button type="button" class="chip" data-act="select-all">全选</button>
        <button type="button" class="chip" data-act="select-none">清空</button>
        ${chosen
          ? html`<button type="button" class="chip" data-act="select-others" title="不在 ${chosen} 上的节点">不在 ${chosen} 上（${others.length}）</button>
              <button type="button" class="chip" data-act="select-on" title="正在 ${chosen} 上的节点">在 ${chosen} 上（${onTemplate.length}）</button>`
          : ''}
      `
    )

    reconcile(
      nodesEl,
      nodes,
      (node) => node.name,
      (node) => {
        const status = S.statuses[node.name]
        const template = templateLine(status)
        return html`
          <span class="check">${icon('check')}</span>
          ${dot(statusKind(status, S.refreshing))}
          <span class="tpl-main">
            <span class="tpl-name"><span>${node.name}</span>${template ? badge(template.text, template.tone) : ''}</span>
            <span class="tpl-sub">${statusLine(status, S.refreshing)}</span>
          </span>
        `
      },
      (node) => `pick ${selected.includes(node.name) ? 'is-checked' : ''}`,
      (node) => ({
        role: 'checkbox',
        tabindex: '0',
        'aria-checked': String(selected.includes(node.name)),
        'data-act': 'toggle-node',
        'data-name': node.name
      })
    )

    const preserve = S.preserve ?? view?.options.preserveRemote ?? true
    // Sections the template carries that would replace the nodes' own.
    const protectedKeys = target ? PROTECTED_TOP_LEVEL_KEYS.filter((key) => key in target.settings) : []
    patch(
      options,
      html`<div class="option">
          ${toggle(preserve, 'toggle-preserve', '保留节点上的其他设置')}
          <div class="option-text">
            <div class="option-title">保留节点上的其他设置</div>
            <div class="option-hint">
              ${preserve ? '只替换模型、Base URL、凭据等受管字段，保留 statusLine、自定义 env 等其余配置。' : '用模板完整覆盖节点的 settings.json。'}
            </div>
          </div>
        </div>
        ${preserve && protectedKeys.length > 0
          ? html`<div class="option">
              ${toggle(S.applyProtected, 'toggle-apply-protected', '同时应用模板里的 hooks、statusLine、modelSettings')}
              <div class="option-text">
                <div class="option-title">同时应用模板里的 ${protectedKeys.join('、')}</div>
                <div class="option-hint">
                  ${S.applyProtected ? '模板里的这些设置会整块覆盖节点上的同名设置。' : '默认不应用：节点保留自己的 hooks、状态栏和模型设置。'}
                </div>
              </div>
            </div>`
          : ''}
        <div class="option">
          ${toggle(S.verify, 'toggle-verify', '切换后验证配置可用')}
          <div class="option-text">
            <div class="option-title">切换后验证配置可用</div>
            <div class="option-hint">每台切换成功后，向供应商发一次最小请求，确认密钥和模型可用（消耗极少的额度）。</div>
          </div>
        </div>`
    )

    // The job card is drawn once per job, so its progress bar and item states animate.
    const job = S.job
    if (!job) {
      patchKey(jobEl, '', '')
    } else {
      patchKey(jobEl, job.id, jobCard(S))
      if (job.id !== shownJob) {
        // A job just started (here or in another panel): bring its progress into view.
        shownJob = job.id
        requestAnimationFrame(() => jobEl.scrollIntoView({ behavior: 'smooth', block: 'start' }))
      }
      const progress = jobProgress(job)
      const unverified = job.items.filter((item) => item.verify && !item.verify.ok).length
      jobEl.className = `job ${progress.running ? 'is-running' : progress.failed > 0 || unverified > 0 ? 'is-failed' : 'is-done'}`
      patch(
        ref(jobEl, 'job-head'),
        html`${icon(progress.running ? 'loader' : progress.failed > 0 ? 'alert' : 'check', progress.running ? 'is-spinning' : '')}
          <span class="job-title">
            ${progress.running
              ? `正在切换到 ${job.profile}`
              : progress.failed > 0
                ? `切换到 ${job.profile}：${progress.ok}/${progress.total} 台成功`
                : `已切换到 ${job.profile}`}
          </span>
          <span class="job-count">${progress.ended}/${progress.total}</span>`
      )
      ref(jobEl, 'job-progress').setAttribute('aria-valuenow', String(progress.percent))
      ref(jobEl, 'job-bar').style.width = `${progress.percent}%`
      reconcile(
        ref(jobEl, 'job-items'),
        job.items,
        (item) => item.name,
        (item) => html`<span class="state">${icon(itemIcon(item.state))}</span>
          <span class="job-item-name">${item.name}</span>
          <span class="job-item-text">${itemText(item)}</span>`,
        (item) => `job-item is-${item.state}`
      )
      patch(
        ref(jobEl, 'job-foot'),
        progress.running
          ? html`<button type="button" class="btn is-sm is-ghost" data-act="cancel-job">${icon('stop')} 取消切换</button>`
          : html`${unverified > 0 ? html`<div class="job-hint is-warn">${unverified} 台未通过验证：文件已写入，但供应商没有接受密钥或模型。</div>` : ''}
              <div class="job-hint">Claude Code 通常会自行重新读取配置；若仍在用旧配置，请重载窗口或重启 Claude Code。</div>`
      )
    }

    patch(
      history,
      S.history.length === 0
        ? ''
        : html`<div class="section-head">
              <h2 class="section-title">最近切换</h2>
              <button type="button" class="btn is-sm is-subtle" data-act="clear-history">清空</button>
            </div>
            <div class="card history">
              ${S.history.slice(0, 6).map(
                (entry) => html`<div class="history-item">
                  ${icon('history')}
                  <span><b>${entry.profile}</b> · ${historyLine(entry)}</span>
                  <span class="history-when">${dateTime(entry.finishedAt)}</span>
                </div>`
              )}
            </div>`
    )

    const blocked = !target || !target.hasSecret
    patch(
      bar,
      html`<button
        type="button"
        class="btn is-primary is-block"
        data-act="open-confirm"
        ${selected.length === 0 || !chosen || running || blocked ? 'disabled' : ''}
      >
        ${icon('zap')}
        ${!chosen ? '先创建一个模板' : blocked ? `${chosen} 还没有填写 API Key` : running ? '正在切换…' : `切换到 ${chosen} · ${selected.length} 台`}
      </button>`
    )
  }
}
