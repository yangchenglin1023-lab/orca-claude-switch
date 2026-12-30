// What the panel says about nodes, jobs and time. Pure functions: no DOM, no Orca.
import type { Candidate } from '../candidates.ts'
import { effectiveModel } from '../model.ts'
import { LOCAL_NODE_NAME, type Job, type JobItem, type Node, type NodeStatus, type ProfileView } from '../model.ts'
import type { HistoryEntry } from '../protocol.ts'

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
export type StatusKind = 'unknown' | 'checking' | 'ok' | 'missing' | 'bad'

/** The local node first, then the configured ones: the order every list uses. */
export function allNodes(view: { nodes: Node[] } | null): Node[] {
  const local: Node = { name: LOCAL_NODE_NAME, host: 'localhost', user: '', port: 0, identityFile: '', remoteHome: '' }
  return view ? [local, ...view.nodes] : [local]
}

export function isLocal(node: Node): boolean {
  return node.name === LOCAL_NODE_NAME
}

/** `user@host:port`, without the parts the SSH config decides. */
export function nodeTarget(node: Node): string {
  if (isLocal(node)) return '本机 Windows 用户'
  const user = node.user ? `${node.user}@` : ''
  const port = node.port ? `:${node.port}` : ''
  const key = node.identityFile ? ` · ${node.identityFile}` : ' · 沿用 SSH 配置'
  return `${user}${node.host}${port}${key}`
}

export function statusKind(status: NodeStatus | undefined, refreshing = false): StatusKind {
  if (!status) return refreshing ? 'checking' : 'unknown'
  if (!status.ok) return 'bad'
  if (!status.exists) return 'missing'
  return 'ok'
}

export const STATUS_TEXT: Record<StatusKind, string> = {
  unknown: '未检测',
  checking: '检测中',
  ok: '正常',
  missing: '无配置',
  bad: '失败'
}

/** The template a node is on, and whether its model is the template's too. */
export function templateLine(status: NodeStatus | undefined): { text: string; tone: Tone; exact: boolean } | null {
  if (!status || !status.ok || !status.exists) return null
  if (!status.matchedProfile) return { text: '自定义配置', tone: 'neutral', exact: false }
  if (status.matchedModel === false) return { text: `${status.matchedProfile}（模型不同）`, tone: 'accent', exact: false }
  // Same provider and model, but not the key this template holds (another account, say).
  if (status.matchedKey === false) return { text: `${status.matchedProfile}（密钥不同）`, tone: 'accent', exact: false }
  return { text: status.matchedProfile, tone: 'success', exact: true }
}

/**
 * The reason on its own. An SSH failure starts with a line that only announces itself
 * ("SSH 执行失败（退出码 255）：") and puts the reason on the next line; showing the first line
 * alone says that something failed without saying what.
 */
export function errorLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length > 1 && /[：:]\s*$/.test(lines[0]!)) return lines[1]!
  return lines[0] ?? ''
}

/** One line under a node's name. */
export function statusLine(status: NodeStatus | undefined, refreshing = false): string {
  if (!status) return refreshing ? '正在读取…' : '尚未检测'
  if (!status.ok) return errorLine(status.error ?? '读取失败')
  if (!status.exists) return '还没有 settings.json'
  return `${status.model || '未指定模型'} · ${hostOf(status.baseUrl) || '未设置 Base URL'}`
}

export function hostOf(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function profileModel(profile: ProfileView): string {
  return effectiveModel(profile.settings.env, profile.settings.model)
}

/** The setting behind each of the three names Orca starts its chats with. */
export const SLOT_KEYS = {
  opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL'
} as const
export type SlotName = keyof typeof SLOT_KEYS
export type Slots = Record<SlotName, string>

export const SLOT_LABEL: Record<SlotName, string> = { opus: 'Opus 档', sonnet: 'Sonnet 档', haiku: 'Haiku 档' }

/** What a template's Opus, Sonnet and Haiku names resolve to; '' for a name it does not set. */
export function templateSlots(profile: ProfileView): Slots {
  const env = (profile.settings.env ?? {}) as Record<string, unknown>
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  return {
    opus: text(env[SLOT_KEYS.opus]),
    sonnet: text(env[SLOT_KEYS.sonnet]),
    haiku: text(env[SLOT_KEYS.haiku])
  }
}

/**
 * The model an Orca chat lands on for this account when it runs the default: Claude Code's
 * "Default (recommended)" is the Opus name, and Orca marks that model as the default one.
 */
export function chatDefault(profile: ProfileView): string {
  return templateSlots(profile).opus || profileModel(profile)
}

export function baseUrlOf(profile: ProfileView): string {
  const env = (profile.settings.env ?? {}) as Record<string, unknown>
  return typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL : ''
}

/** "默认 glm-5.4[1m] · open.bigmodel.cn": what a template's chats run, and where it points. */
export function templateSummary(profile: ProfileView): string {
  return `默认 ${chatDefault(profile) || '未指定模型'} · ${hostOf(baseUrlOf(profile)) || '未设置 Base URL'}`
}

/** "Opus glm-5.4[1m] · Sonnet glm-5.3[1m] · Haiku glm-5.3-flash[1m]", the names a template leaves out skipped. */
export function slotsLine(slots: Partial<Slots>): string {
  const parts = (Object.keys(SLOT_KEYS) as SlotName[]).flatMap((name) => (slots[name] ? [`${SLOT_LABEL[name]} ${slots[name]}`] : []))
  return parts.join(' · ')
}

export function shorten(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** "刚刚", "3 分钟前", "2 小时前", then a date. */
export function timeAgo(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 45) return '刚刚'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days} 天前`
  return new Date(at).toLocaleDateString('zh-CN')
}

export function clock(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function dateTime(at: number): string {
  return new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export type JobProgress = { total: number; ended: number; ok: number; failed: number; cancelled: number; percent: number; running: boolean }

export function jobProgress(job: Job | null): JobProgress {
  if (!job) return { total: 0, ended: 0, ok: 0, failed: 0, cancelled: 0, percent: 0, running: false }
  const count = (state: JobItem['state']): number => job.items.filter((item) => item.state === state).length
  const ok = count('done')
  const failed = count('failed')
  const cancelled = count('cancelled')
  const total = job.items.length
  const ended = ok + failed + cancelled
  return { total, ended, ok, failed, cancelled, percent: total === 0 ? 0 : Math.round((ended / total) * 100), running: job.finishedAt === undefined }
}

export const ITEM_TEXT: Record<JobItem['state'], string> = {
  pending: '等待中',
  running: '正在切换',
  done: '成功',
  failed: '失败',
  cancelled: '已取消'
}

export function historyLine(entry: HistoryEntry): string {
  const ok = entry.items.filter((item) => item.state === 'done').length
  const failed = entry.items.filter((item) => item.state === 'failed').length
  const total = entry.items.length
  if (entry.cancelled) return `已取消 · ${ok}/${total} 台成功`
  return failed > 0 ? `${ok}/${total} 台成功，${failed} 台失败` : `${total} 台全部成功`
}

/** How many nodes are on each template right now. */
export function usageCount(statuses: Record<string, NodeStatus>, profile: string): number {
  return Object.values(statuses).filter((status) => status.ok && status.matchedProfile === profile).length
}

/** What a node belongs to: a template, or one of the states that is not a template. */
export type BucketKey = `tpl:${string}` | 'custom' | 'missing' | 'bad' | 'unknown'
/** A status filter (the tiles) or a bucket (a legend chip or a bar segment). */
export type Filter = 'all' | 'ok' | 'bad' | 'missing' | BucketKey

export function bucketOf(status: NodeStatus | undefined): BucketKey {
  if (!status) return 'unknown'
  if (!status.ok) return 'bad'
  if (!status.exists) return 'missing'
  return status.matchedProfile ? `tpl:${status.matchedProfile}` : 'custom'
}

export type SliceKind = 'template' | 'custom' | 'missing' | 'bad' | 'unknown'

/** One template (or one of the other states) and the nodes that are on it. */
export type Slice = {
  key: BucketKey
  kind: SliceKind
  label: string
  sub: string
  /** The template's place in the list (0-based): its colour follows it. -1 when it has none. */
  slot: number
  names: string[]
  /** A template in the holding shelf. It has a slice only while nodes are still on it. */
  shelved: boolean
}

/** How many templates get a colour of their own; the rest share one grey. */
export const SERIES_SLOTS = 8

const OTHER_SLICES: { key: BucketKey; kind: SliceKind; label: string; sub: string }[] = [
  { key: 'custom', kind: 'custom', label: '自定义配置', sub: '不在任何模板上' },
  { key: 'missing', kind: 'missing', label: '无配置', sub: '还没有 settings.json' },
  { key: 'bad', kind: 'bad', label: '读取失败', sub: '连不上，或无法读取' },
  { key: 'unknown', kind: 'unknown', label: '未检测', sub: '还没有读取' }
]

/**
 * Every node in exactly one slice: the templates in their list order (the order the switch tab
 * shows them in), then the states that are not templates. Problems come first in the list.
 */
export function slices(nodes: readonly Node[], profiles: readonly ProfileView[], statuses: Record<string, NodeStatus>): Slice[] {
  const byKey = new Map<BucketKey, string[]>()
  for (const node of nodes) {
    const key = bucketOf(statuses[node.name])
    const names = byKey.get(key)
    if (names) names.push(node.name)
    else byKey.set(key, [node.name])
  }
  const out: Slice[] = []
  const folded: Slice = { key: 'tpl:other', kind: 'template', label: '其他模板', sub: `${profiles.length - SERIES_SLOTS} 个模板`, slot: -1, names: [], shelved: false }
  profiles.forEach((profile, index) => {
    const key = `tpl:${profile.name}` as BucketKey
    const names = byKey.get(key) ?? []
    const shelved = profile.shelved === true
    if (index >= SERIES_SLOTS) {
      folded.names.push(...names)
      if (shelved) folded.shelved = true
      return
    }
    // A template in the holding shelf is not in use: it has no slice unless nodes are still on it.
    if (shelved && names.length === 0) return
    out.push({
      key,
      kind: 'template',
      label: profile.name,
      sub: `默认 ${chatDefault(profile) || '未指定模型'} · ${hostOf(baseUrlOf(profile)) || '未设置 Base URL'}`,
      slot: index,
      names,
      shelved
    })
  })
  if (profiles.length > SERIES_SLOTS) out.push(folded)
  const rest = OTHER_SLICES.map((item): Slice => ({ ...item, slot: -1, names: byKey.get(item.key) ?? [], shelved: false }))
  // What needs attention first: failures, then nodes that are merely empty, then nodes still on
  // a shelved template (the account is not paid for); then the templates in use, then the rest.
  const rank = (slice: Slice): number => {
    if (slice.kind === 'bad') return 0
    if (slice.kind === 'missing') return 1
    if (slice.shelved) return 2
    return 3
  }
  const ranked = [...out, ...rest].map((slice, order) => ({ slice, order }))
  ranked.sort((a, b) => rank(a.slice) - rank(b.slice) || a.order - b.order)
  return ranked.map((item) => item.slice)
}

/** The templates a switch may start from: those not in the holding shelf. */
export function activeProfiles(view: { profiles: ProfileView[] } | null | undefined): ProfileView[] {
  return (view?.profiles ?? []).filter((profile) => profile.shelved !== true)
}

/** The templates in the holding shelf, in their list order. */
export function shelvedProfiles(view: { profiles: ProfileView[] } | null | undefined): ProfileView[] {
  return (view?.profiles ?? []).filter((profile) => profile.shelved === true)
}

/**
 * The template a node is on, as `templateLine` names it. A template in the holding shelf is
 * said to be: its nodes still run it, but no switch may put more there.
 */
export function nodeTemplate(status: NodeStatus | undefined, view: { profiles: ProfileView[] } | null | undefined): ReturnType<typeof templateLine> {
  const line = templateLine(status)
  if (!line || !status?.matchedProfile) return line
  return view?.profiles.find((profile) => profile.name === status.matchedProfile)?.shelved === true
    ? { text: `${line.text}（已暂存）`, tone: 'warning', exact: line.exact }
    : line
}

/** The nodes a filter and a search string leave in, in list order. */
export function visibleNodes(
  nodes: readonly Node[],
  statuses: Record<string, NodeStatus>,
  filter: Filter,
  query: string,
  refreshing: boolean
): Node[] {
  const needle = query.trim().toLowerCase()
  return nodes.filter((node) => {
    const status = statuses[node.name]
    if (filter !== 'all') {
      if (filter === 'ok' || filter === 'bad' || filter === 'missing') {
        if (statusKind(status, refreshing) !== filter) return false
      } else if (bucketOf(status) !== filter) {
        return false
      }
    }
    if (!needle) return true
    const haystack = [node.name, node.host, node.user, status?.model, status?.baseUrl, status?.matchedProfile]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

export function candidateLine(candidate: Candidate): string {
  const names = candidate.projects.map((project) => project.name).join('、')
  return `${candidate.projects.length} 个项目：${names}`
}
