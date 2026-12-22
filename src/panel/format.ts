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

/** One line under a node's name. */
export function statusLine(status: NodeStatus | undefined, refreshing = false): string {
  if (!status) return refreshing ? '正在读取…' : '尚未检测'
  if (!status.ok) return firstLine(status.error ?? '读取失败')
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

export function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim())?.trim() ?? ''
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

/** The nodes a filter and a search string leave in, in list order. */
export function visibleNodes(
  nodes: readonly Node[],
  statuses: Record<string, NodeStatus>,
  filter: 'all' | 'ok' | 'bad' | 'missing',
  query: string,
  refreshing: boolean
): Node[] {
  const needle = query.trim().toLowerCase()
  return nodes.filter((node) => {
    const kind = statusKind(statuses[node.name], refreshing)
    if (filter === 'ok' && kind !== 'ok') return false
    if (filter === 'bad' && kind !== 'bad') return false
    if (filter === 'missing' && kind !== 'missing') return false
    if (!needle) return true
    const status = statuses[node.name]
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
