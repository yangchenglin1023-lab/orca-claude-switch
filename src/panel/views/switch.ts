// 切换: pick a template, tick the nodes, confirm with a preview of what changes, and watch it run.
import { html, patch, patchKey, reconcile, type Raw } from '../dom.ts'
import {
  activeProfiles,
  allNodes,
  dateTime,
  historyLine,
  hostOf,
  ITEM_TEXT,
  jobProgress,
  nodeTemplate,
  profileModel,
  shelvedProfiles,
  shorten,
  slotsLine,
  statusKind,
  statusLine,
  templateSlots,
  templateSummary,
  usageCount
} from '../format.ts'
import { icon, type IconName } from '../icons.ts'
import { PROTECTED_TOP_LEVEL_KEYS, type JobItem, type ProfileView } from '../../model.ts'
import type { State, Store } from '../store.ts'
import { badge, dot, empty, ref, toggle } from './parts.ts'

function templateCard(profile: ProfileView, S: State): Raw {
  const count = usageCount(S.statuses, profile.name)
  return html`
    <span class="radio"></span>
    <span class="tpl-main">
      <span class="tpl-name"><span>${profile.name}</span>${profile.hasSecret ? '' : badge('未填密钥', 'warning')}</span>
      <span class="tpl-sub">${templateSummary(profile)}</span>
    </span>
    ${count > 0 ? html`<span class="tpl-count">${count} 台</span>` : ''}
  `
}

/** Everything the card's line leaves out, for the tooltip. */
function templateTitle(profile: ProfileView): string {
  const slots = slotsLine(templateSlots(profile))
  const model = profileModel(profile)
  return [
    templateSummary(profile),
    ...(slots ? [slots] : []),
    ...(model && model !== templateSlots(profile).opus ? [`模型（未选档位时用）${model}`] : []),
    profile.credentialKey === 'ANTHROPIC_API_KEY' ? 'API Key' : 'Auth Token'
  ].join(' · ')
}

/**
 * One switch of the switch tab. A switch explains itself only while it is away from its default,
 * so the list of defaults stays short; the tooltip always says what both positions do.
 */
function optionRow(args: { on: boolean; act: string; label: string; defaultOn?: boolean; title: string; onHint: string; offHint: string }): Raw {
  const { on, act, label, defaultOn = false, title, onHint, offHint } = args
  const hint = on === defaultOn ? '' : on ? onHint : offHint
  return html`<div class="option ${hint ? '' : 'is-bare'}">
    ${toggle(on, act, label)}
    <div class="option-text" title="${title}">
      <div class="option-title">${label}</div>
      ${hint ? html`<div class="option-hint">${hint}</div>` : ''}
    </div>
  </div>`
}

/**
 * What the already-open chats need to know once a switch is over: they keep the model name they
 * started with, and only a reload puts them on the account's.
 */
function reloadHint(profile: ProfileView | undefined): Raw {
  const slots = profile ? slotsLine(templateSlots(profile)) : ''
  return html`<div class="job-hint">
    已打开的对话还记着旧账号的模型名，下一条消息可能报“模型不可用”；重载 Orca 窗口或重开对话后才会换过来。${slots ? `重载后：${slots}。` : ''}
  </div>`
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

function jobCard(): Raw {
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
    <div class="section" style="--i:0">
      <h2 class="section-title">1 · 选择模板</h2>
      <div class="tpl-grid" data-ref="profiles"></div>
    </div>
    <div class="section" style="--i:1">
      <div class="section-head">
        <h2 class="section-title">2 · 选择节点</h2>
        <div class="row-gap" data-ref="chips"></div>
      </div>
      <div class="pick-list" data-ref="nodes"></div>
    </div>
    <div class="section" style="--i:2" data-ref="options"></div>
    <div class="section" style="--i:3" data-ref="job"></div>
    <div class="section" style="--i:4" data-ref="history"></div>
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

  // How many columns the templates sit in: two by default; four of them two by two rather than
  // three and an orphan; three or four across only when the panel is wide enough for a line.
  const placeGrid = (): void => {
    const count = profiles.querySelectorAll('.tpl-card').length
    const width = profiles.clientWidth
    const cols = count <= 1 || width < 360 ? 1 : count === 2 || count === 4 || width < 560 ? 2 : count <= 6 ? 3 : 4
    if (profiles.dataset.cols === String(cols)) return
    profiles.dataset.cols = String(cols)
    profiles.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(placeGrid).observe(profiles)

  return () => {
    const { S } = store
    const view = S.view
    // A template in the holding shelf is not offered here; the templates tab brings it back.
    const list = activeProfiles(view)
    const chosen = store.chosenProfile()
    const nodes = allNodes(view)
    const selected = S.selected.filter((name) => nodes.some((node) => node.name === name))
    const progress = jobProgress(S.job)
    const running = progress.running
    const target = list.find((profile) => profile.name === chosen)

    const shelved = view ? shelvedProfiles(view).length : 0
    patch(
      profiles,
      list.length > 0
        ? ''
        : shelved > 0
          ? empty(
              'archive',
              '模板都在暂存夹里',
              '要用的模板恢复使用后，才会出现在这里。',
              html`<button type="button" class="btn is-sm is-primary" data-act="go-templates">${icon('archive')} 去模板页</button>`
            )
          : empty(
              'layers',
              '还没有配置模板',
              '先创建一个模板（Base URL、模型和 API Key），再回来切换。',
              html`<button type="button" class="btn is-sm is-primary" data-act="go-templates">${icon('plus')} 创建模板</button>`
            )
    )
    // How many cards there are decides how many columns read best (four sit two by two).
    if (profiles.dataset.n !== String(list.length)) profiles.dataset.n = String(list.length)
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
        'data-name': profile.name,
        title: templateTitle(profile)
      })
    )
    placeGrid()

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
        const template = nodeTemplate(status, view)
        const already = status?.ok && status.matchedProfile === chosen && template?.exact === true
        return html`
          <span class="check">${icon('check')}</span>
          ${dot(statusKind(status, S.refreshing))}
          <span class="tpl-main">
            <span class="tpl-name"><span>${node.name}</span>${template ? badge(template.text, template.tone) : ''}</span>
            <span class="tpl-sub">${statusLine(status, S.refreshing)}</span>
          </span>
          ${already ? html`<span class="pick-tag">已在此</span>` : ''}
        `
      },
      (node) => `pick ${selected.includes(node.name) ? 'is-checked' : ''} ${S.fresh[node.name] ? 'is-fresh' : ''}`,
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
      html`<h2 class="section-title">3 · 选项</h2>
        <div class="options">
          ${optionRow({
            on: preserve,
            act: 'toggle-preserve',
            label: '保留节点上的其他设置',
            defaultOn: true,
            title: '开：只换模型、Base URL 和凭据，其余设置保留。关：用模板完整覆盖 settings.json。',
            onHint: '',
            offHint: '用模板完整覆盖 settings.json。'
          })}
          ${preserve && protectedKeys.length > 0
            ? optionRow({
                on: S.applyProtected,
                act: 'toggle-apply-protected',
                label: `同时应用模板里的 ${protectedKeys.join('、')}`,
                title: '默认不应用：节点保留自己的 hooks、状态栏和模型设置。开了，模板里的这些设置会整块覆盖节点上的。',
                onHint: '模板里的这些设置会整块覆盖节点上的。',
                offHint: ''
              })
            : ''}
          ${optionRow({
            on: S.verify,
            act: 'toggle-verify',
            label: '切换后验证配置可用',
            title: '每台切换成功后向供应商发一次最小请求，确认密钥和模型可用（消耗极少的额度）。默认关。',
            onHint: '向供应商发一次最小请求，确认密钥和模型可用。',
            offHint: ''
          })}
          ${optionRow({
            on: S.approveKey,
            act: 'toggle-approve-key',
            label: '在 .claude.json 里批准新密钥、跳过引导',
            title: '默认关：.claude.json 不动，Claude Code 第一次用新密钥时自己询问。开了，切换会改写 .claude.json，Claude Code 不再询问。',
            onHint: '切换会改写 .claude.json：Claude Code 不再询问新密钥。',
            offHint: ''
          })}
        </div>`
    )

    // The job card is drawn once per job, so its progress bar and item states animate.
    const job = S.job
    if (!job) {
      patchKey(jobEl, '', '')
    } else {
      patchKey(jobEl, job.id, jobCard())
      if (job.id !== shownJob) {
        // A job just started (here or in another panel): bring its progress into view.
        shownJob = job.id
        requestAnimationFrame(() => jobEl.scrollIntoView({ behavior: 'smooth', block: 'start' }))
      }
      const unverified = job.items.filter((item) => item.verify && !item.verify.ok).length
      const outcome = S.outcome?.jobId === job.id ? S.outcome : null
      jobEl.className = `job ${running ? 'is-running' : outcome?.tone === 'success' ? 'is-done' : 'is-failed'}`
      patch(
        ref(jobEl, 'job-head'),
        html`${icon(running ? 'loader' : outcome?.tone === 'success' ? 'check' : 'alert', running ? 'is-spinning' : '')}
          <span class="job-title">${running ? `正在切换到 ${job.profile}` : (outcome?.title ?? `已切换到 ${job.profile}`)}</span>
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
        (item) => `job-item is-${item.state} ${item.verify && !item.verify.ok ? 'is-unverified' : ''}`
      )
      patch(
        ref(jobEl, 'job-foot'),
        running
          ? html`<button type="button" class="btn is-sm is-ghost" data-act="cancel-job">${icon('stop')} 取消切换</button>`
          : html`${outcome ? html`<div class="job-hint ${outcome.tone === 'success' ? '' : 'is-warn'}">${outcome.text}</div>` : ''}
              ${unverified > 0 ? html`<div class="job-hint is-warn">${unverified} 台未通过验证：文件已写入，但供应商没有接受密钥或模型。</div>` : ''}
              ${reloadHint(list.find((profile) => profile.name === job.profile))}`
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

    // While a job runs the bar is its progress and its cancel button; otherwise the action.
    const blocked = !target || !target.hasSecret
    bar.classList.toggle('is-running', running)
    if (running && job) {
      patchKey(
        bar,
        `running:${job.id}`,
        html`<div class="bar-progress"><div class="bar-fill" data-ref="bar-fill"></div></div>
          <div class="bar-row">
            <span class="bar-status">${icon('loader', 'is-spinning')}<span>正在切换到 ${job.profile}</span><span class="bar-count" data-ref="bar-count"></span></span>
            <button type="button" class="btn is-sm is-ghost" data-act="cancel-job">${icon('stop')} 取消</button>
          </div>`
      )
      ref(bar, 'bar-fill').style.width = `${progress.percent}%`
      ref(bar, 'bar-count').textContent = `${progress.ended}/${progress.total}`
    } else {
      patchKey(
        bar,
        `idle:${chosen}:${selected.length}:${blocked}`,
        html`<button
          type="button"
          class="btn is-primary is-block"
          data-act="open-confirm"
          ${selected.length === 0 || !chosen || blocked ? 'disabled' : ''}
        >
          ${icon('zap')}
          ${!chosen ? '先创建一个模板' : blocked ? `${chosen} 还没有填写 API Key` : `切换到 ${chosen} · ${selected.length} 台`}
        </button>`
      )
    }
  }
}
