// Pieces the views share.
import { html, type Markup, type Raw } from '../dom.ts'
import type { StatusKind, Tone } from '../format.ts'
import { icon, type IconName } from '../icons.ts'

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
