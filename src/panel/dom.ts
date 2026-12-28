// Small DOM helpers for the panel: escaped HTML, patching a section only when it changed, and
// keeping list rows (so they can animate) instead of redrawing them.

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** Text as HTML: every character that could start a tag or an attribute is escaped. */
export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]!)
}

/** A fragment that is already HTML. */
export type Raw = { readonly __raw: string }
export const raw = (html: string): Raw => ({ __raw: html })

function part(value: unknown): string {
  if (value === null || value === undefined) return ''
  // A boolean in an attribute (aria-checked, aria-selected) is the word, not nothing.
  if (typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(part).join('')
  if (typeof value === 'object' && '__raw' in (value as Raw)) return (value as Raw).__raw
  return esc(value)
}

/** A template literal whose values are escaped, unless they are `raw(...)`, `html\`…\`` or arrays of either. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0] ?? ''
  for (let i = 0; i < values.length; i += 1) out += part(values[i]) + (strings[i + 1] ?? '')
  return raw(out)
}

/** What a view returns: plain HTML text, or a fragment `html` built. */
export type Markup = string | Raw
export const text = (value: Markup): string => (typeof value === 'string' ? value : value.__raw)

const rendered = new WeakMap<Element, string>()

/** Replaces a section's content only when its HTML is not what is already there. */
export function patch(el: Element, next: Markup): void {
  const markup = text(next)
  if (rendered.get(el) === markup) return
  rendered.set(el, markup)
  el.innerHTML = markup
}

/** Replaces a section's content only when `key` is not what it was rendered for. */
export function patchKey(el: Element, key: string, next: Markup): void {
  if (rendered.get(el) === key) return
  rendered.set(el, key)
  el.innerHTML = text(next)
}

/** Marks a section as not rendered, so the next patch draws it again. */
export function forget(el: Element): void {
  rendered.delete(el)
}

/**
 * Brings a list of rows up to date without redrawing the rows that stay: a row is created when
 * its key is new, its content is replaced when it changed, and its classes are toggled in place
 * (so a highlight or an expanded row animates). Rows that are gone leave with a short animation.
 */
export function reconcile<T>(
  parent: Element,
  items: readonly T[],
  key: (item: T, index: number) => string,
  renderItem: (item: T, index: number) => Markup,
  classFor?: (item: T, index: number) => string,
  attrFor?: (item: T, index: number) => Record<string, string>,
  /** Inline style for the row itself (a width, a colour); it replaces the previous one. */
  styleFor?: (item: T, index: number) => string
): void {
  const existing = new Map<string, HTMLElement>()
  for (const child of Array.from(parent.children) as HTMLElement[]) {
    if (child.dataset.key) existing.set(child.dataset.key, child)
  }
  let cursor: ChildNode | null = parent.firstChild
  items.forEach((item, index) => {
    const id = key(item, index)
    const next = text(renderItem(item, index))
    let row = existing.get(id)
    if (row) {
      existing.delete(id)
      if (rendered.get(row) !== next) {
        rendered.set(row, next)
        row.innerHTML = next
      }
    } else {
      row = document.createElement('div')
      row.className = 'row'
      row.dataset.key = id
      row.innerHTML = next
      rendered.set(row, next)
      row.classList.add('is-entering')
    }
    const style = `--i:${Math.min(index, 12)};${styleFor?.(item, index) ?? ''}`
    if (row.dataset.style !== style) {
      row.dataset.style = style
      row.setAttribute('style', style)
    }
    const classes = classFor?.(item, index) ?? ''
    if (row.dataset.cls !== classes) {
      row.dataset.cls = classes
      for (const name of Array.from(row.classList)) {
        if (name.startsWith('is-') && name !== 'is-entering') row.classList.remove(name)
      }
      for (const name of classes.split(' ').filter(Boolean)) row.classList.add(name)
    }
    const attrs = attrFor?.(item, index)
    if (attrs) {
      for (const name of Array.from(row.attributes)) {
        if (name.name.startsWith('aria-')) row.removeAttribute(name.name)
      }
      for (const [name, value] of Object.entries(attrs)) row.setAttribute(name, value)
    }
    if (row === cursor) {
      cursor = cursor.nextSibling
    } else {
      parent.insertBefore(row, cursor)
    }
  })
  for (const row of existing.values()) {
    row.classList.add('is-leaving')
    setTimeout(() => row.remove(), 220)
  }
}

/** The value of a form control by name, as typed. */
export function field(form: HTMLFormElement, name: string): string {
  const data = new FormData(form)
  const value = data.get(name)
  return typeof value === 'string' ? value : ''
}

export function checked(form: HTMLFormElement, name: string): boolean {
  return new FormData(form).get(name) !== null
}
