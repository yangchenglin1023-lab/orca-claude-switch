// The panel's state and everything it asks the worker to do. No DOM here: the views draw from
// `S`, and call these actions. An action never throws into an event handler; it reports what
// happened in `S.banner` or as a toast.
import type { OrcaFrameApi } from 'orca/frame'
import '../protocol.ts'
import type { Candidate } from '../candidates.ts'
import type { BackupsView, ImportResult, Job, Node, NodeStatus, Options, Profile, StateView } from '../model.ts'
import type { HistoryEntry, LegacyPreview } from '../protocol.ts'
import type { NodePreview } from '../preview.ts'
import { activeProfiles, allNodes, jobProgress, type Filter, type Tone } from './format.ts'

export type Tab = 'overview' | 'switch' | 'nodes' | 'templates' | 'backups' | 'settings'
export const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: '总览' },
  { id: 'switch', label: '切换' },
  { id: 'nodes', label: '节点' },
  { id: 'templates', label: '模板' },
  { id: 'backups', label: '备份' },
  { id: 'settings', label: '设置' }
]

export type Banner = { tone: Tone; title: string; text: string }
/** A question the panel asks before it does something it cannot undo. */
export type Modal = { title: string; text: string; confirmLabel: string; danger: boolean; run: () => void }
export type Toast = { id: number; tone: Tone; text: string }
/** `original` names the node being edited ('' for a new one); `name` is what a new node starts with. */
export type NodeForm = { original: string; name: string; epoch: number; error: string | null; busy: boolean; hint: string | null }
export type TplForm = { original: string; epoch: number; error: string | null; busy: boolean; json: string }
export type Picker = { source: 'ssh' | 'orca'; items: { name: string; note: string }[]; picked: string[]; error: string | null; loading: boolean }
/** The nodes a quick switch was opened for: a whole group (drawn under its header), or one node (drawn in its row). */
export type Quick = { names: string[]; group: boolean; epoch: number }
/** How a finished job ended, in words: shown in the dock and at the top of the job card. */
export type Outcome = { jobId: string; tone: Tone; title: string; text: string }

export type State = {
  ready: boolean
  /** Set when the worker cannot be reached at all; the panel shows it instead of the tabs. */
  error: string | null
  view: StateView | null
  statuses: Record<string, NodeStatus>
  /** A read of the nodes is in flight. */
  refreshing: boolean
  /** Something else is in flight (listing backups, checking the standalone app). */
  working: boolean
  lastRefresh: number | null
  candidates: Candidate[]
  job: Job | null
  history: HistoryEntry[]
  banner: Banner | null
  toasts: Toast[]
  tab: Tab
  /** How the last finished job ended; cleared when the next one starts. */
  outcome: Outcome | null
  /** The job whose dock has been closed; the dock of any other job shows. */
  dockDismissed: string | null
  /** The keyboard shortcut card is open. */
  help: boolean
  /** The list of newly found servers is expanded. */
  candidatesOpen: boolean
  /** Nodes read again after a switch or a restore, by the time they were read: they glow for a moment. */
  fresh: Record<string, number>
  // overview
  expanded: string | null
  filter: Filter
  query: string
  /** The template chooser of a quick switch, and the nodes it would switch. */
  quick: Quick | null
  // switch
  profile: string
  selected: string[]
  preserve: boolean | null
  /** Also write the template's hooks, statusLine and modelSettings over the nodes'. */
  applyProtected: boolean
  /** Ask each node's provider, after the switch, whether the key and the model are accepted. */
  verify: boolean
  /**
   * Also write each node's .claude.json: approve the key and mark onboarding done. Off unless
   * asked for: Claude Code keeps its own consent prompt for a new key.
   */
  approveKey: boolean
  confirm: boolean
  /** The open confirmation came from a quick switch: cancelling it leaves nothing ticked. */
  confirmQuick: boolean
  preview: NodePreview[] | null
  previewing: boolean
  // nodes
  nodeForm: NodeForm | null
  picker: Picker | null
  // templates
  tplForm: TplForm | null
  tplImport: boolean
  /** The holding shelf on the templates tab is expanded. */
  shelfOpen: boolean
  // backups
  backupsNode: string
  backups: BackupsView | null
  backupPicked: string
  modal: Modal | null
  // settings
  legacy: LegacyPreview | null
  withSecrets: boolean
  importing: boolean
}

const TAB_KEY = 'claude-switch.tab'

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function savedFlag(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(`claude-switch.${key}`)
    return value === null ? fallback : value === 'true'
  } catch {
    return fallback
  }
}

function savedTab(): Tab {
  try {
    const value = localStorage.getItem(TAB_KEY)
    return TABS.some((tab) => tab.id === value) ? (value as Tab) : 'overview'
  } catch {
    return 'overview'
  }
}

export function createStore(orca: OrcaFrameApi, notify: () => void) {
  const S: State = {
    ready: false,
    error: null,
    view: null,
    statuses: {},
    refreshing: false,
    working: false,
    lastRefresh: null,
    candidates: [],
    job: null,
    history: [],
    banner: null,
    toasts: [],
    outcome: null,
    dockDismissed: null,
    help: false,
    candidatesOpen: savedFlag('candidatesOpen', true),
    fresh: {},
    tab: savedTab(),
    expanded: null,
    filter: 'all',
    query: '',
    quick: null,
    profile: '',
    selected: [],
    preserve: null,
    applyProtected: savedFlag('applyProtected', false),
    verify: savedFlag('verify', false),
    approveKey: savedFlag('approveKey', false),
    confirm: false,
    confirmQuick: false,
    preview: null,
    previewing: false,
    nodeForm: null,
    picker: null,
    tplForm: null,
    tplImport: false,
    shelfOpen: savedFlag('shelfOpen', false),
    backupsNode: '本机',
    backups: null,
    backupPicked: '',
    modal: null,
    legacy: null,
    withSecrets: true,
    importing: false
  }
  let epoch = 0
  let nextToast = 0
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let finishedJob: string | null = null
  // Nodes whose next reading should glow: those a finished job or a restore touched.
  const freshNames = new Set<string>()
  let freshUntil = 0
  let freshTimer: ReturnType<typeof setTimeout> | undefined

  const render = (): void => notify()

  /** The next reading of these nodes (within a minute) makes their rows glow. */
  const markFresh = (names: readonly string[]): void => {
    for (const name of names) freshNames.add(name)
    freshUntil = Date.now() + 60_000
  }

  const toast = (text: string, tone: Tone = 'success'): void => {
    const id = ++nextToast
    // A burst of toasts (several things finish at once) would cover the panel: keep the last three.
    S.toasts = [...S.toasts.slice(-2), { id, tone, text }]
    render()
    setTimeout(() => {
      S.toasts = S.toasts.filter((item) => item.id !== id)
      render()
    }, 3_600)
  }

  const fail = (error: unknown, title = '操作失败'): void => {
    S.banner = { tone: 'danger', title, text: message(error) }
    render()
  }

  const mergeStatuses = (list: readonly NodeStatus[]): void => {
    const next = { ...S.statuses }
    const now = Date.now()
    let glowing = false
    for (const status of list) {
      next[status.name] = status
      if (freshNames.has(status.name) && now < freshUntil) glowing = true
    }
    S.statuses = next
    if (!glowing) return
    const fresh = { ...S.fresh }
    for (const status of list) if (freshNames.has(status.name) && now < freshUntil) fresh[status.name] = now
    S.fresh = fresh
    if (freshTimer) clearTimeout(freshTimer)
    freshTimer = setTimeout(() => {
      S.fresh = {}
      freshNames.clear()
      render()
    }, 4_500)
  }

  /** Drops what is known about nodes that no longer exist. */
  const prune = (): void => {
    const names = new Set(['本机', ...(S.view?.nodes ?? []).map((node) => node.name)])
    S.statuses = Object.fromEntries(Object.entries(S.statuses).filter(([name]) => names.has(name)))
    S.selected = S.selected.filter((name) => names.has(name))
    if (S.expanded && !names.has(S.expanded)) S.expanded = null
  }

  const applyView = (view: StateView): void => {
    S.view = view
    S.error = null
    S.ready = true
    prune()
  }

  const loadState = async (): Promise<void> => {
    try {
      applyView(await orca.plugin.request('cs.state'))
    } catch (error) {
      if (!S.view) S.error = message(error)
      else fail(error, '无法刷新数据')
    }
    render()
  }

  const refresh = async (names?: readonly string[]): Promise<void> => {
    S.refreshing = true
    render()
    try {
      const answer = await orca.plugin.request(
        'cs.status.refresh',
        names && names.length > 0 ? { names: [...names] } : undefined,
        { timeoutMs: 120_000 }
      )
      mergeStatuses(answer.statuses)
      if (!names || names.length === 0) S.lastRefresh = Date.now()
    } catch (error) {
      // A read that outlasts the request still streams its answers; only say so when none came.
      if ((error as { code?: string } | null)?.code === 'timeout') {
        S.banner = { tone: 'warning', title: '部分节点读取超时', text: '已显示在超时前读到结果的节点；可稍后重试。' }
      } else {
        fail(error, '读取节点失败')
      }
    } finally {
      S.refreshing = false
      render()
    }
  }

  const loadCandidates = async (): Promise<void> => {
    try {
      const answer = await orca.plugin.request('cs.candidates', undefined, { timeoutMs: 120_000 })
      S.candidates = answer.candidates
    } catch {
      // The linkage is a convenience; the rest of the panel works without it.
    }
    render()
  }

  const loadHistory = async (): Promise<void> => {
    try {
      S.history = (await orca.plugin.request('cs.history')).entries
    } catch {
      // Nothing to show yet.
    }
    render()
  }

  // ---- jobs ------------------------------------------------------------------------------------

  const stopPolling = (): void => {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = undefined
  }

  /** The first time a job is seen finished: say how it ended, and read the nodes it switched again. */
  const jobFinished = (job: Job): void => {
    if (finishedJob === job.id) return
    finishedJob = job.id
    stopPolling()
    const progress = jobProgress(job)
    const unverified = job.items.filter((item) => item.verify && !item.verify.ok).length
    const outcome = (tone: Tone, title: string, text: string): void => {
      S.outcome = { jobId: job.id, tone, title, text }
    }
    if (progress.cancelled > 0) {
      outcome('warning', `已取消切换到 ${job.profile}`, `${progress.ok}/${progress.total} 台在取消前已切换。`)
    } else if (progress.failed > 0) {
      outcome('warning', `切换到 ${job.profile}：${progress.ok}/${progress.total} 台成功`, '失败的节点见切换页的列表；其余节点已切换。')
    } else if (unverified > 0) {
      outcome('warning', `已切换到 ${job.profile}，但 ${unverified} 台未通过验证`, '文件都已写入。请检查密钥、模型名或供应商的返回信息。')
    } else {
      outcome('success', `已切换到 ${job.profile}`, `${progress.total} 台全部成功。`)
    }
    S.dockDismissed = null
    markFresh(job.items.map((item) => item.name))
    void refresh(job.items.map((item) => item.name))
    void loadHistory()
  }

  /** Keeps asking the worker while a job runs, so the panel follows it even if a post is missed. */
  const pollJob = (id: string): void => {
    if (pollTimer) return
    pollTimer = setInterval(() => {
      void (async () => {
        try {
          const answer = await orca.plugin.request('cs.job.get', { jobId: id }, { timeoutMs: 10_000 })
          if (!answer.job) {
            stopPolling()
            return
          }
          S.job = answer.job
          if (answer.job.finishedAt !== undefined) jobFinished(answer.job)
          render()
        } catch {
          // The worker is busy or restarting; the next tick, or a post, will catch up.
        }
      })()
    }, 2_000)
  }

  const init = async (): Promise<void> => {
    orca.plugin.on('cs.job.updated', ({ job }) => {
      S.job = job
      if (job.finishedAt !== undefined) jobFinished(job)
      else pollJob(job.id)
      render()
    })
    orca.plugin.on('cs.status.updated', ({ status }) => {
      mergeStatuses([status])
      render()
    })
    orca.plugin.on('cs.state.changed', () => {
      void loadState()
    })
    orca.plugin.on('cs.candidates.changed', ({ candidates }) => {
      S.candidates = candidates
      render()
    })
    await loadState()
    try {
      const answer = await orca.plugin.request('cs.job.get', undefined)
      if (answer.job) {
        S.job = answer.job
        if (answer.job.finishedAt === undefined) pollJob(answer.job.id)
      }
    } catch {
      // No worker yet, or it is restarting; the next request brings what is missing.
    }
    render()
    void refresh()
    void loadCandidates()
    void loadHistory()
  }

  // ---- navigation and notices ------------------------------------------------------------------

  const setTab = (tab: Tab): void => {
    S.tab = tab
    S.quick = null
    try {
      localStorage.setItem(TAB_KEY, tab)
    } catch {
      // Private mode or a cleared partition: the tab just is not remembered.
    }
    render()
  }

  /** Opens another tab, optionally with a node in mind: ticked for a switch, or shown for backups. */
  const goTo = (tab: Tab, node?: string): void => {
    if (node && tab === 'switch' && !S.selected.includes(node)) S.selected = [...S.selected, node]
    if (node && tab === 'backups') {
      S.backupsNode = node
      S.backups = null
      S.backupPicked = ''
      void loadBackups()
    }
    setTab(tab)
  }

  /** Opens the switch tab with a template chosen and nodes ticked, ready to preview. */
  const switchTo = (profile: string, names: readonly string[]): void => {
    S.profile = profile
    S.selected = [...names]
    S.confirm = false
    setTab('switch')
  }

  const dismissBanner = (): void => {
    S.banner = null
    render()
  }

  const dismissDock = (): void => {
    S.dockDismissed = S.job?.id ?? null
    render()
  }

  const toggleHelp = (): void => {
    S.help = !S.help
    render()
  }

  const toggleCandidates = (): void => {
    S.candidatesOpen = !S.candidatesOpen
    try {
      localStorage.setItem('claude-switch.candidatesOpen', String(S.candidatesOpen))
    } catch {
      // Not remembered; the list simply starts open next time.
    }
    render()
  }
  const toggleShelf = (): void => {
    S.shelfOpen = !S.shelfOpen
    try {
      localStorage.setItem('claude-switch.shelfOpen', String(S.shelfOpen))
    } catch {
      // Not remembered; the shelf simply starts folded next time.
    }
    render()
  }

  /** Asks before something that cannot be undone; `run` happens on confirmation. */
  const ask = (title: string, text: string, confirmLabel: string, run: () => void, danger = true): void => {
    S.modal = { title, text, confirmLabel, danger, run }
    render()
  }
  const closeModal = (): void => {
    S.modal = null
    render()
  }
  const confirmModal = (): void => {
    const modal = S.modal
    S.modal = null
    render()
    modal?.run()
  }

  // ---- overview --------------------------------------------------------------------------------

  const toggleExpanded = (name: string): void => {
    S.expanded = S.expanded === name ? null : name
    if (S.expanded === null && S.quick?.names.length === 1 && S.quick.names[0] === name) S.quick = null
    render()
  }
  const setFilter = (filter: Filter): void => {
    S.filter = S.filter === filter ? 'all' : filter
    S.quick = null
    render()
  }
  const setQuery = (query: string): void => {
    S.query = query
    render()
  }

  /** Opens the template chooser for a group of nodes (one node, or every node of a group). */
  const openQuick = (names: readonly string[], group = false): void => {
    if (names.length === 0) return
    S.quick = { names: [...names], group, epoch: ++epoch }
    S.expanded = !group && names.length === 1 ? names[0]! : null
    render()
  }
  const closeQuick = (): void => {
    S.quick = null
    render()
  }
  /** The chooser's answer: go straight to the preview of what this switch would change. */
  const quickSwitch = async (profile: string): Promise<void> => {
    const names = S.quick?.names ?? []
    if (names.length === 0) return
    S.quick = null
    S.profile = profile
    S.selected = [...names]
    S.confirm = false
    S.confirmQuick = true
    await openConfirm()
  }
  /** Every node that is not on this template yet, ticked for a switch to it. */
  const switchRest = (profile: string): void => {
    const names = allNodes(S.view)
      .filter((node) => S.statuses[node.name]?.matchedProfile !== profile)
      .map((node) => node.name)
    switchTo(profile, names)
  }

  // ---- switching -------------------------------------------------------------------------------

  const setProfile = (profile: string): void => {
    S.profile = profile
    S.confirm = false
    render()
  }
  const toggleNode = (name: string, on: boolean): void => {
    S.selected = on ? [...S.selected.filter((other) => other !== name), name] : S.selected.filter((other) => other !== name)
    S.confirm = false
    render()
  }
  const select = (names: string[]): void => {
    S.selected = names
    S.confirm = false
    render()
  }
  const setPreserve = (preserve: boolean): void => {
    S.preserve = preserve
    S.confirm = false
    render()
  }
  /** The three choices are remembered, so a later switch does what the last one did. */
  const remember = (key: 'applyProtected' | 'verify' | 'approveKey', value: boolean): void => {
    S[key] = value
    S.confirm = false
    try {
      localStorage.setItem(`claude-switch.${key}`, String(value))
    } catch {
      // Not remembered; it still applies to this switch.
    }
    render()
  }
  const setApplyProtected = (value: boolean): void => remember('applyProtected', value)
  const setVerify = (value: boolean): void => remember('verify', value)
  const setApproveKey = (value: boolean): void => remember('approveKey', value)

  /** The chosen profile, or the first one in use while none is chosen, the chosen one is gone, or it was shelved. */
  const chosenProfile = (): string => {
    const profiles = activeProfiles(S.view)
    return profiles.some((profile) => profile.name === S.profile) ? S.profile : (profiles[0]?.name ?? '')
  }

  const openConfirm = async (): Promise<void> => {
    if (S.selected.length === 0 || !chosenProfile()) return
    S.confirm = true
    S.preview = null
    S.previewing = true
    render()
    try {
      const answer = await orca.plugin.request(
        'cs.switch.preview',
        {
          names: S.selected,
          profile: chosenProfile(),
          preserveRemote: S.preserve ?? S.view?.options.preserveRemote ?? true,
          applyProtected: S.applyProtected,
          approveKey: S.approveKey
        },
        { timeoutMs: 120_000 }
      )
      S.preview = answer.items
    } catch (error) {
      S.confirm = false
      if (S.confirmQuick) S.selected = []
      S.confirmQuick = false
      fail(error, '无法预览变更')
    } finally {
      S.previewing = false
      render()
    }
  }

  const closeConfirm = (): void => {
    S.confirm = false
    S.preview = null
    // A quick switch that was not confirmed leaves no trace on the switch tab.
    if (S.confirmQuick) S.selected = []
    S.confirmQuick = false
    render()
  }

  const startSwitch = async (): Promise<void> => {
    const profile = chosenProfile()
    if (S.selected.length === 0 || !profile) return
    const names = S.selected
    S.confirm = false
    S.confirmQuick = false
    S.preview = null
    // The job takes the selection: a later switch starts from a clean list.
    S.selected = []
    try {
      const answer = await orca.plugin.request('cs.switch.start', {
        names,
        profile,
        preserveRemote: S.preserve ?? S.view?.options.preserveRemote ?? true,
        applyProtected: S.applyProtected,
        verify: S.verify,
        approveKey: S.approveKey
      })
      S.job = answer.job
      S.outcome = null
      S.dockDismissed = null
      S.banner = null
      pollJob(answer.job.id)
    } catch (error) {
      S.selected = names
      fail(error, '无法开始切换')
    }
    render()
  }

  const cancelJob = async (): Promise<void> => {
    if (!S.job) return
    try {
      await orca.plugin.request('cs.job.cancel', { jobId: S.job.id })
    } catch (error) {
      fail(error, '取消失败')
    }
  }

  // ---- candidates ------------------------------------------------------------------------------

  const addCandidate = async (hostId: string): Promise<void> => {
    const candidate = S.candidates.find((item) => item.hostId === hostId)
    if (candidate && !candidate.known) {
      // Its name in Orca is a label, not an address ssh can resolve. A node with that host
      // could only fail, so the address is asked for first and the node is created on save.
      S.nodeForm = {
        original: '',
        name: candidate.name,
        epoch: ++epoch,
        error: null,
        busy: false,
        hint: '这台服务器不在 ~/.ssh/config 里，请填写实际地址（IP 或域名），并按 Orca 里的设置填写用户、端口和私钥。'
      }
      setTab('nodes')
      return
    }
    try {
      const answer = await orca.plugin.request('cs.candidates.add', { hostId }, { timeoutMs: 60_000 })
      applyView(answer.state)
      S.candidates = answer.candidates
      const added = S.view?.nodes.at(-1)
      toast(`已添加节点 ${added?.name ?? ''}`)
      if (added) void refresh([added.name])
    } catch (error) {
      fail(error, '添加失败')
    }
    render()
  }

  const dismissCandidate = async (hostId: string): Promise<void> => {
    try {
      S.candidates = (await orca.plugin.request('cs.candidates.dismiss', { hostId })).candidates
      toast('已忽略这台服务器', 'neutral')
    } catch (error) {
      fail(error, '忽略失败')
    }
    render()
  }

  // ---- nodes -----------------------------------------------------------------------------------

  const openNodeForm = (node: Node | null): void => {
    S.nodeForm = { original: node?.name ?? '', name: node?.name ?? '', epoch: ++epoch, error: null, busy: false, hint: null }
    render()
  }
  const closeNodeForm = (): void => {
    S.nodeForm = null
    render()
  }

  const nodeFromForm = (form: HTMLFormElement): Node => {
    const data = new FormData(form)
    const value = (name: string): string => String(data.get(name) ?? '').trim()
    return {
      name: value('name'),
      host: value('host'),
      user: value('user'),
      port: Math.max(0, Math.round(Number(value('port').replace(/\D/g, '')) || 0)),
      identityFile: value('identityFile'),
      remoteHome: value('remoteHome')
    }
  }

  const submitNode = async (form: HTMLFormElement, andTest: boolean): Promise<void> => {
    const opened = S.nodeForm
    if (!opened) return
    const node = nodeFromForm(form)
    if (!node.name || !node.host) {
      S.nodeForm = { ...opened, error: '名称和主机都要填写' }
      render()
      return
    }
    S.nodeForm = { ...opened, busy: true, error: null }
    render()
    try {
      applyView(await orca.plugin.request('cs.node.save', opened.original ? { node, originalName: opened.original } : { node }))
      if (andTest) {
        const status = await orca.plugin.request('cs.node.test', { name: node.name }, { timeoutMs: 120_000 })
        mergeStatuses([status])
        toast(status.ok ? `${node.name} 连接正常` : `${node.name} 连接失败`, status.ok ? 'success' : 'danger')
        S.nodeForm = { original: node.name, name: node.name, epoch: ++epoch, error: status.ok ? null : (status.error ?? '连接失败'), busy: false, hint: null }
      } else {
        S.nodeForm = null
        toast(opened.original ? `已保存 ${node.name}` : `已添加 ${node.name}`)
      }
      void loadCandidates()
    } catch (error) {
      S.nodeForm = { ...opened, busy: false, error: message(error) }
    }
    render()
  }

  const removeNode = async (name: string): Promise<void> => {
    try {
      applyView(await orca.plugin.request('cs.node.delete', { name }))
      S.nodeForm = null
      toast(`已删除 ${name}`, 'neutral')
      void loadCandidates()
    } catch (error) {
      fail(error, '删除失败')
    }
    render()
  }
  const deleteNode = (name: string): void => {
    ask('删除节点？', `“${name}”会从本插件移除；服务器上的文件不受影响。`, '删除', () => void removeNode(name))
  }

  const testNode = async (name: string): Promise<void> => {
    S.refreshing = true
    render()
    try {
      const status = await orca.plugin.request('cs.node.test', { name }, { timeoutMs: 120_000 })
      mergeStatuses([status])
      toast(status.ok ? `${name} 连接正常` : `${name} 连接失败`, status.ok ? 'success' : 'danger')
    } catch (error) {
      fail(error, `检测 ${name} 失败`)
    } finally {
      S.refreshing = false
      render()
    }
  }

  const openPicker = async (source: 'ssh' | 'orca'): Promise<void> => {
    S.picker = { source, items: [], picked: [], error: null, loading: true }
    render()
    try {
      const existing = new Set(['本机', ...(S.view?.nodes ?? []).map((node) => node.name)])
      if (source === 'ssh') {
        const answer = await orca.plugin.request('cs.import.sshConfig')
        const items = answer.aliases.filter((alias) => !existing.has(alias)).map((name) => ({ name, note: '~/.ssh/config 中的主机别名' }))
        S.picker = { source, items, picked: items.map((item) => item.name), error: answer.error ?? null, loading: false }
      } else {
        const answer = await orca.plugin.request('cs.orcaHosts')
        const items = answer.hosts
          .filter((host) => host.kind === 'ssh' && !existing.has(host.name))
          .map((host) => ({ name: host.name, note: host.connected ? 'Orca 已连接' : 'Orca 当前未连接' }))
        S.picker = { source, items, picked: items.map((item) => item.name), error: answer.error ?? null, loading: false }
      }
    } catch (error) {
      S.picker = { source, items: [], picked: [], error: message(error), loading: false }
    }
    render()
  }

  const togglePicked = (name: string, on: boolean): void => {
    if (!S.picker) return
    S.picker = {
      ...S.picker,
      picked: on ? [...S.picker.picked, name] : S.picker.picked.filter((other) => other !== name)
    }
    render()
  }

  const addPicked = async (): Promise<void> => {
    if (!S.picker || S.picker.picked.length === 0) return
    const nodes: Node[] = S.picker.picked.map((name) => ({ name, host: name, user: '', port: 0, identityFile: '', remoteHome: '' }))
    try {
      const result: ImportResult = await orca.plugin.request('cs.node.addMany', { nodes })
      applyView(result.state)
      S.picker = null
      toast(result.addedNodes.length > 0 ? `已添加 ${result.addedNodes.length} 个节点` : '没有新的节点', result.addedNodes.length > 0 ? 'success' : 'neutral')
      void loadCandidates()
    } catch (error) {
      fail(error, '添加失败')
    }
    render()
  }

  const closePicker = (): void => {
    S.picker = null
    render()
  }

  // ---- templates -------------------------------------------------------------------------------

  const openTemplate = (name: string | null): void => {
    const profile = S.view?.profiles.find((item) => item.name === name)
    S.tplForm = {
      original: profile?.name ?? '',
      epoch: ++epoch,
      error: null,
      busy: false,
      json: JSON.stringify(profile?.settings ?? { env: { ANTHROPIC_BASE_URL: '', ANTHROPIC_API_KEY: '{{SECRET}}' }, model: '' }, null, 2)
    }
    render()
  }
  const closeTemplate = (): void => {
    S.tplForm = null
    render()
  }
  const setTemplateJson = (json: string): void => {
    if (S.tplForm) S.tplForm = { ...S.tplForm, json }
  }
  const toggleTemplateImport = (): void => {
    S.tplImport = !S.tplImport
    render()
  }

  const submitTemplate = async (form: HTMLFormElement, asNew: boolean): Promise<void> => {
    const opened = S.tplForm
    if (!opened) return
    const data = new FormData(form)
    const value = (name: string): string => String(data.get(name) ?? '')
    const name = value('name').trim()
    const json = value('json')
    const original = opened.original
    if (!name) {
      S.tplForm = { ...opened, error: '模板名称不能为空' }
      render()
      return
    }
    if (asNew && name === original) {
      S.tplForm = { ...opened, error: '另存为新模板时，请先换一个名称' }
      render()
      return
    }
    let settings: Record<string, unknown>
    try {
      settings = JSON.parse(json) as Record<string, unknown>
    } catch (error) {
      // The parser quotes the text around the mistake, which can be a pasted key: drop the quote.
      S.tplForm = { ...opened, error: message(error).replace(/"[^"]*"/g, '"…"') }
      render()
      return
    }
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
      S.tplForm = { ...opened, error: 'settings 必须是 JSON 对象' }
      render()
      return
    }
    const profile: Profile = {
      credentialKey: value('credentialKey') === 'ANTHROPIC_AUTH_TOKEN' ? 'ANTHROPIC_AUTH_TOKEN' : 'ANTHROPIC_API_KEY',
      settings: settings as Profile['settings']
    }
    S.tplForm = { ...opened, busy: true, error: null, json }
    render()
    try {
      const input = { name, profile, secret: value('secret').trim() }
      applyView(await orca.plugin.request('cs.profile.save', asNew || !original ? input : { ...input, originalName: original }))
      toast(asNew || !original ? `已创建模板 ${name}` : `已保存模板 ${name}`)
      const saved = S.view?.profiles.find((item) => item.name === name)
      S.tplForm = { original: name, epoch: ++epoch, error: null, busy: false, json: JSON.stringify(saved?.settings ?? settings, null, 2) }
    } catch (error) {
      S.tplForm = { ...opened, busy: false, error: message(error) }
    }
    render()
  }

  const removeTemplate = async (name: string): Promise<void> => {
    try {
      applyView(await orca.plugin.request('cs.profile.delete', { name }))
      S.tplForm = null
      toast(`已删除模板 ${name}`, 'neutral')
    } catch (error) {
      fail(error, '删除失败')
    }
    render()
  }
  const deleteTemplate = (name: string): void => {
    ask('删除模板？', `模板“${name}”和它保存的密钥都会删除；已经切换过的节点不受影响。`, '删除', () => void removeTemplate(name))
  }

  /** Puts a template in the holding shelf, or takes it back out. Nothing is deleted either way. */
  const shelveTemplate = async (name: string, shelved: boolean): Promise<void> => {
    try {
      applyView(await orca.plugin.request('cs.profile.shelve', { name, shelved }))
      // A shelved template cannot be the one the switch tab has chosen.
      if (shelved && S.profile === name) S.profile = ''
      toast(shelved ? `已把 ${name} 放进暂存夹` : `${name} 已恢复使用`, shelved ? 'neutral' : 'success')
    } catch (error) {
      fail(error, shelved ? '暂存失败' : '恢复失败')
    }
    render()
  }

  /** Saves the template as a file, with no key in it. */
  const exportTemplate = async (form: HTMLFormElement): Promise<void> => {
    const name = String(new FormData(form).get('name') ?? '').trim() || 'template'
    let settings: Record<string, unknown>
    try {
      settings = JSON.parse(String(new FormData(form).get('json') ?? '')) as Record<string, unknown>
    } catch (error) {
      if (S.tplForm) S.tplForm = { ...S.tplForm, error: message(error).replace(/"[^"]*"/g, '"…"') }
      render()
      return
    }
    const env = { ...((settings.env ?? {}) as Record<string, unknown>) }
    for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
      if (typeof env[key] === 'string' && env[key] !== '') env[key] = '{{SECRET}}'
    }
    try {
      const result = await orca.files?.saveAs({
        suggestedName: `${name}.settings.json`,
        mimeType: 'application/json',
        data: `${JSON.stringify({ ...settings, env }, null, 2)}\n`
      })
      if (result?.status === 'saved') toast('已导出（不含密钥）')
    } catch (error) {
      fail(error, '导出失败')
    }
  }

  const importFromNode = async (form: HTMLFormElement): Promise<void> => {
    const data = new FormData(form)
    const node = String(data.get('node') ?? '')
    const name = String(data.get('name') ?? '').trim()
    const includeProtected = data.get('includeProtected') !== null
    if (!node || !name) {
      S.banner = { tone: 'warning', title: '还差一点', text: '请选择节点并填写新模板的名称。' }
      render()
      return
    }
    try {
      applyView(await orca.plugin.request('cs.profile.fromNode', { node, name, includeProtected }, { timeoutMs: 120_000 }))
      S.tplImport = false
      toast(`已从 ${node} 导入模板 ${name}`)
      openTemplate(name)
    } catch (error) {
      fail(error, '导入失败')
    }
    render()
  }

  // ---- backups ---------------------------------------------------------------------------------

  const setBackupsNode = (name: string): void => {
    S.backupsNode = name
    S.backups = null
    S.backupPicked = ''
    render()
  }

  const loadBackups = async (): Promise<void> => {
    S.working = true
    render()
    try {
      S.backups = await orca.plugin.request('cs.backups.list', { name: S.backupsNode }, { timeoutMs: 120_000 })
      S.backupPicked = ''
    } catch (error) {
      fail(error, '读取备份失败')
    } finally {
      S.working = false
      render()
    }
  }

  const pickBackup = (key: string): void => {
    S.backupPicked = S.backupPicked === key ? '' : key
    render()
  }

  const runRestore = async (): Promise<void> => {
    const separator = S.backupPicked.indexOf(':')
    if (!S.backups || separator < 0) return
    const kind = S.backupPicked.slice(0, separator)
    const file = S.backupPicked.slice(separator + 1)
    S.working = true
    render()
    try {
      const answer = await orca.plugin.request(
        'cs.backups.restore',
        { name: S.backups.name, ...(kind === 'settings' ? { settingsBackup: file } : { claudeJsonBackup: file }) },
        { timeoutMs: 120_000 }
      )
      markFresh([answer.status.name])
      mergeStatuses([answer.status])
      toast(`已恢复 ${answer.restored.join('、')}`)
      await loadBackups()
    } catch (error) {
      fail(error, '恢复失败')
    } finally {
      S.working = false
      render()
    }
  }

  const restoreBackup = (): void => {
    const separator = S.backupPicked.indexOf(':')
    if (!S.backups || separator < 0) return
    const file = S.backupPicked.slice(separator + 1)
    ask(
      '恢复这份备份？',
      `${S.backups.name} 的 ${file} 会覆盖当前文件。恢复前会先把当前文件另存为一份备份，所以这一步也可以撤销。`,
      '恢复',
      () => void runRestore(),
      false
    )
  }

  // ---- settings --------------------------------------------------------------------------------

  const setOptions = async (options: Partial<Options>): Promise<void> => {
    try {
      applyView(await orca.plugin.request('cs.options.set', options))
    } catch (error) {
      fail(error, '保存设置失败')
    }
    render()
  }

  const checkLegacy = async (): Promise<void> => {
    S.working = true
    render()
    try {
      S.legacy = await orca.plugin.request('cs.import.legacy.preview')
    } catch (error) {
      fail(error, '检查失败')
    } finally {
      S.working = false
      render()
    }
  }

  const importLegacy = async (): Promise<void> => {
    S.importing = true
    render()
    try {
      const result = await orca.plugin.request('cs.import.legacy', { withSecrets: S.withSecrets }, { timeoutMs: 120_000 })
      applyView(result.state)
      S.legacy = null
      const parts = [`节点 ${result.addedNodes.length} 个`, `模板 ${result.addedProfiles.length} 个`]
      if (S.withSecrets) parts.push(`密钥 ${result.secrets} 个`)
      toast(`导入完成：${parts.join('，')}`)
      void loadCandidates()
      void refresh()
    } catch (error) {
      fail(error, '导入失败')
    } finally {
      S.importing = false
      render()
    }
  }

  const setWithSecrets = (value: boolean): void => {
    S.withSecrets = value
    render()
  }

  const runClearHistory = async (): Promise<void> => {
    try {
      S.history = (await orca.plugin.request('cs.history.clear')).entries
      toast('已清空切换记录', 'neutral')
    } catch (error) {
      fail(error, '清空失败')
    }
    render()
  }
  const clearHistory = (): void => {
    ask('清空切换记录？', '这只清空本插件里的记录，不会改动任何节点。', '清空', () => void runClearHistory())
  }

  const dispose = (): void => {
    stopPolling()
    if (freshTimer) clearTimeout(freshTimer)
  }

  return {
    S,
    init,
    dispose,
    chosenProfile,
    toast,
    fail,
    setTab,
    goTo,
    switchTo,
    switchRest,
    dismissBanner,
    dismissDock,
    toggleHelp,
    toggleCandidates,
    toggleShelf,
    ask,
    closeModal,
    confirmModal,
    refresh,
    loadCandidates,
    loadHistory,
    toggleExpanded,
    setFilter,
    setQuery,
    openQuick,
    closeQuick,
    quickSwitch,
    setProfile,
    toggleNode,
    select,
    setPreserve,
    setApplyProtected,
    setVerify,
    setApproveKey,
    openConfirm,
    closeConfirm,
    startSwitch,
    cancelJob,
    addCandidate,
    dismissCandidate,
    openNodeForm,
    closeNodeForm,
    submitNode,
    deleteNode,
    testNode,
    openPicker,
    togglePicked,
    addPicked,
    closePicker,
    openTemplate,
    closeTemplate,
    setTemplateJson,
    toggleTemplateImport,
    submitTemplate,
    deleteTemplate,
    shelveTemplate,
    exportTemplate,
    importFromNode,
    setBackupsNode,
    loadBackups,
    pickBackup,
    restoreBackup,
    setOptions,
    checkLegacy,
    importLegacy,
    setWithSecrets,
    clearHistory
  }
}

export type Store = ReturnType<typeof createStore>
