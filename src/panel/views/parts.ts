// Pieces the views share.
import { html, type Raw } from '../dom.ts'
import {
  activeProfiles,
  chatDefault,
  shelvedProfiles,
  slotsLine,
  templateSlots,
  templateSummary,
  type Slice,
  type StatusKind,
  type Tone
} from '../format.ts'
import { icon, type IconName } from '../icons.ts'
import type { Store } from '../store.ts'

export function ref(root: Element, name: string): HTMLElement {
  const el = root.querySelector(`[data-ref="${name}"]`)
  if (!el) throw new Error(`missing [data-ref="${name}"]`)
  return el as HTMLElement
}

export function dot(kind: StatusKind): Raw {
  return html`<span class="dot is-${kind}"></span>`
}

export function badge(text: string, tone: Tone = 'neutral'): Raw {
  return html`<span class="badge is-${tone}">${text}</span>`
}

export function empty(name: IconName, title: string, text = '', actions: Raw | '' = ''): Raw {
  return html`<div class="empty">
    ${icon(name)}
    <div class="empty-title">${title}</div>
    ${text ? html`<div class="empty-text">${text}</div>` : ''}
    ${actions}
  </div>`
}

export function skeletonRows(count: number): string {
  return `<div class="skeleton-rows">${'<div class="skeleton"></div>'.repeat(count)}</div>`
}

export type KvRow = { label: string; value: string; tone?: 'ok' | 'warn' | 'bad'; code?: boolean; html?: Raw }

export function kv(rows: readonly KvRow[]): Raw {
  return html`<dl class="kv">
    ${rows.map(
      (row) => html`<dt>${row.label}</dt>
        <dd class="${row.tone ? `is-${row.tone}` : ''} ${row.code ? 'is-code' : ''}">${row.html ?? row.value}</dd>`
    )}
  </dl>`
}

/** A switch drawn as a button; `checked` is what the person sees. */
export function toggle(checked: boolean, act: string, label: string): Raw {
  return html`<button type="button" class="switch" role="switch" aria-checked="${checked}" aria-label="${label}" data-act="${act}"></button>`
}

// ---- the distribution's colours -----------------------------------------------------------------

/**
 * The CSS colour of a slice. A template's colour follows its place in the template list, so the
 * same template is the same colour everywhere; the states that are not templates use the
 * reserved status colour or a grey.
 */
export function seriesVar(slice: Slice): string {
  if (slice.kind === 'template' && slice.slot >= 0) return `var(--series-${slice.slot + 1})`
  if (slice.kind === 'bad') return 'var(--status-critical)'
  if (slice.kind === 'missing') return 'var(--series-missing)'
  if (slice.kind === 'unknown') return 'var(--series-unknown)'
  return 'var(--series-other)'
}

export function swatch(slice: Slice): Raw {
  return html`<span class="swatch" style="--seg:${seriesVar(slice)}"></span>`
}

/** The ink for a figure printed on a part of the bar: white, except on the fills that are too light for it. */
export function seriesInk(slice: Slice): string {
  if (slice.kind === 'bad') return '#ffffff'
  if (slice.kind !== 'template' || slice.slot < 0) return 'var(--fg)'
  return slice.slot === 3 ? 'var(--series-4-ink)' : '#ffffff'
}

// ---- quick switch ------------------------------------------------------------------------------

export function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().every((name, index) => name === [...b].sort()[index])
}

/**
 * The template chooser of a quick switch: one button per template, straight to the preview of
 * what switching these nodes to it would change. A template all the nodes are already on, or
 * one without a key, cannot be picked.
 */
export function quickChooser(store: Store, names: readonly string[]): Raw {
  const { S } = store
  // Only templates in use are offered; a shelved one is brought back on the templates tab.
  const profiles = activeProfiles(S.view)
  const onTemplate = (name: string): number => names.filter((node) => S.statuses[node]?.matchedProfile === name).length
  return html`<div class="quick">
    <div class="quick-head">
      <span class="quick-title">${icon('zap')} 把 ${names.length === 1 ? names[0] : `${names.length} 台节点`} 切换到</span>
      <button type="button" class="btn is-sm is-subtle" data-act="quick-close">取消</button>
    </div>
    ${profiles.length === 0
      ? html`<div class="field-hint">
          ${S.view && shelvedProfiles(S.view).length > 0 ? '模板都在暂存夹里：先到“模板”页恢复使用。' : '还没有模板：先到“模板”页创建一个。'}
        </div>`
      : ''}
    <div class="quick-list">
      ${profiles.map((profile) => {
        const on = onTemplate(profile.name)
        const all = on === names.length
        // A template with no Opus name gives these chats no model Orca could fall back to.
        const noDefault = !chatDefault(profile)
        return html`<button
          type="button"
          class="quick-item"
          data-act="quick-pick"
          data-name="${profile.name}"
          title="${templateSummary(profile)}${noDefault ? '' : ` · ${slotsLine(templateSlots(profile))}`}"
          ${all || !profile.hasSecret ? 'disabled' : ''}
        >
          <span class="quick-main">
            <span class="quick-name">${profile.name}${profile.hasSecret ? '' : badge('未填密钥', 'warning')}</span>
            <span class="quick-sub">${templateSummary(profile)}</span>
          </span>
          <span class="quick-tag">${all ? '已全部在此' : on > 0 ? `${on} 台已在此` : ''}</span>
        </button>`
      })}
    </div>
  </div>`
}

// ---- numbers that count ------------------------------------------------------------------------

const tweens = new WeakMap<Element, number>()

/** Counts a figure to its new value; the first one counts up from zero. */
export function tweenNumber(el: HTMLElement, to: number, ms = 460): void {
  const from = Number(el.dataset.value ?? 0)
  el.dataset.value = String(to)
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  if (from === to || reduced) {
    el.textContent = String(to)
    return
  }
  const token = (tweens.get(el) ?? 0) + 1
  tweens.set(el, token)
  const started = performance.now()
  const step = (now: number): void => {
    if (tweens.get(el) !== token) return
    const t = Math.min(1, (now - started) / ms)
    el.textContent = String(Math.round(from + (to - from) * (1 - (1 - t) ** 3)))
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}
