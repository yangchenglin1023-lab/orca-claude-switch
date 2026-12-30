// 模板: the settings.json templates and their API keys.
import { html, patch, patchKey, reconcile, text, type Markup } from '../dom.ts'
import {
  activeProfiles,
  allNodes,
  baseUrlOf,
  profileModel,
  shelvedProfiles,
  SLOT_KEYS,
  templateSlots,
  templateSummary,
  usageCount,
  type SlotName
} from '../format.ts'
import { icon } from '../icons.ts'
import { isPlainObject, type ProfileView } from '../../model.ts'
import type { Store } from '../store.ts'
import { badge, empty, ref } from './parts.ts'

const CREDENTIAL_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']

/** What to say under the JSON editor about the text in it. */
export function jsonHint(text: string): Markup {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    // The parser quotes the text around the mistake, which can be a pasted key: drop the quote.
    const message = (error instanceof Error ? error.message : String(error)).replace(/"[^"]*"/g, '"…"')
    return html`<span class="field-error">${message}</span>`
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return html`<span class="field-error">settings 必须是 JSON 对象</span>`
  }
  const env = (value as { env?: unknown }).env
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    return html`<span class="field-error">settings.env 必须是 JSON 对象</span>`
  }
  const fields = env as Record<string, unknown>
  const real = CREDENTIAL_KEYS.filter((key) => typeof fields[key] === 'string' && fields[key] !== '' && fields[key] !== '{{SECRET}}')
  if (real.length > 1) {
    return html`<span class="field-error">填了两种凭据：保存时只保留“密钥类型”所选的那一个，另一个字段的值不会保存。</span>`
  }
  return ''
}

/** Writes a common field's value into the JSON editor, when the JSON can be read. */
export function syncJson(form: HTMLFormElement, field: string, value: string): Markup {
  const editor = form.elements.namedItem('json') as HTMLTextAreaElement | null
  if (!editor) return ''
  let settings: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(editor.value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return jsonHint(editor.value)
    settings = parsed as Record<string, unknown>
  } catch {
    return jsonHint(editor.value)
  }
  const env = { ...((settings.env ?? {}) as Record<string, unknown>) }
  if (field === 'baseUrl') env.ANTHROPIC_BASE_URL = value
  if (field === 'model') {
    if (value) settings.model = value
    else delete settings.model
  }
  if (isSlotName(field)) {
    // A name left empty is taken out, so the account does not keep pointing it somewhere.
    if (value.trim()) env[SLOT_KEYS[field]] = value.trim()
    else delete env[SLOT_KEYS[field]]
  }
  if (field === 'credentialKey') {
    for (const key of CREDENTIAL_KEYS) delete env[key]
    env[value] = '{{SECRET}}'
  }
  settings.env = env
  editor.value = JSON.stringify(settings, null, 2)
  return ''
}

function isSlotName(field: string): field is SlotName {
  return field === 'opus' || field === 'sonnet' || field === 'haiku'
}

/** The template's settings as typed in the JSON editor, or null while they cannot be read. */
function typedSettings(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/**
 * Puts the JSON's values back into the common fields above it, so a change typed in the JSON
 * does not leave them saying something the JSON no longer does.
 */
export function backfillFields(form: HTMLFormElement): void {
  const settings = typedSettings((form.elements.namedItem('json') as HTMLTextAreaElement | null)?.value ?? '')
  if (!settings) return
  const env = isPlainObject(settings.env) ? settings.env : {}
  const values: Record<string, string> = {
    baseUrl: textOf(env.ANTHROPIC_BASE_URL),
    model: textOf(env.ANTHROPIC_MODEL) || textOf(settings.model),
    opus: textOf(env[SLOT_KEYS.opus]),
    sonnet: textOf(env[SLOT_KEYS.sonnet]),
    haiku: textOf(env[SLOT_KEYS.haiku])
  }
  for (const [name, value] of Object.entries(values)) {
    const input = form.elements.namedItem(name) as HTMLInputElement | null
    if (input && input.value !== value) input.value = value
  }
}

/**
 * What to say about the three names, from the JSON as typed. A missing Opus name is a problem:
 * Claude Code's "Default (recommended)" is that name, so without it an Orca chat on this account
 * asks for a model the account does not serve. A "模型" that differs from it is worth knowing.
 */
export function slotHint(text: string): Markup {
  const settings = typedSettings(text)
  if (!settings) return ''
  const env = isPlainObject(settings.env) ? settings.env : {}
  const opus = textOf(env[SLOT_KEYS.opus])
  const model = textOf(env.ANTHROPIC_MODEL) || textOf(settings.model)
  if (!opus) {
    return html`<div class="form-hint is-warning">${icon('alert')}<span>没有 Opus 档：Orca 对话页默认会用 Claude Code 内置的模型，这个账号用不了。填上“对话页默认模型”。</span></div>`
  }
  if (model && model !== opus) {
    return html`<div class="field-hint">
      对话页默认用 <b>Opus 档</b>（${opus}）；上面的“模型”（${model}）只在对话没有选过档位时才用。
      <button type="button" class="link-btn" data-act="slot-from-model">让默认模型 = ${model}</button>
    </div>`
  }
  return ''
}

/** Makes the Opus name the same as the "模型" field, so a chat on the default runs that model. */
export function copyModelToOpus(form: HTMLFormElement): void {
  const editor = form.elements.namedItem('json') as HTMLTextAreaElement | null
  const settings = editor ? typedSettings(editor.value) : null
  if (!editor || !settings) return
  const env = isPlainObject(settings.env) ? settings.env : {}
  const model = textOf(env.ANTHROPIC_MODEL) || textOf(settings.model)
  if (!model) return
  env[SLOT_KEYS.opus] = model
  settings.env = env
  editor.value = JSON.stringify(settings, null, 2)
  const input = form.elements.namedItem('opus') as HTMLInputElement | null
  if (input) input.value = model
}

function templateRow(profile: ProfileView, store: Store): Markup {
  const { S } = store
  const count = usageCount(S.statuses, profile.name)
  const shelved = profile.shelved === true
  return html`
    <span class="item-icon">${icon('layers')}</span>
    <span class="item-main">
      <span class="item-title">
        <span>${profile.name}</span>
        ${profile.hasSecret ? badge('已填密钥', 'success') : badge('未填密钥', 'warning')}
        ${shelved ? badge('已暂存', 'warning') : ''}
      </span>
      <span class="item-sub">
        ${templateSummary(profile)} ·
        ${profile.credentialKey === 'ANTHROPIC_API_KEY' ? 'API Key' : 'Auth Token'}
      </span>
    </span>
    ${shelved
      ? html`${count > 0 ? html`<span class="tpl-count">${count} 台还在用</span>` : ''}
          <button type="button" class="btn is-sm is-ghost" data-act="unshelve-template" data-name="${profile.name}">${icon('restore')} 恢复使用</button>`
      : html`<span class="tpl-count">${count > 0 ? `${count} 台在用` : ''}</span>
          <button type="button" class="icon-btn row-act" data-act="shelve-template" data-name="${profile.name}" title="放进暂存夹：不再参与切换，密钥保留" aria-label="把 ${profile.name} 放进暂存夹">
            ${icon('archive')}
          </button>`}
  `
}

/** Said at the top of the editor of a template that is in the holding shelf. */
function shelfNote(profile: ProfileView | undefined): Markup {
  if (profile?.shelved !== true) return ''
  return html`<div class="shelf-note">
    ${icon('archive')}
    <span>这个模板在暂存夹里：切换页和快捷切换不会列出它。节点上已有的配置不受影响。</span>
    <button type="button" class="btn is-sm is-primary" data-act="unshelve-template" data-name="${profile.name}">恢复使用</button>
  </div>`
}

function editor(store: Store): Markup {
  const { S } = store
  const form = S.tplForm
  if (!form) return ''
  const profile = S.view?.profiles.find((item) => item.name === form.original)
  const slots = profile ? templateSlots(profile) : { opus: '', sonnet: '', haiku: '' }
  const baseUrl = profile ? baseUrlOf(profile) : ''
  const credentialKey = profile?.credentialKey ?? 'ANTHROPIC_API_KEY'
  const original = form.original
  return html`<form class="card form" data-form="template">
    <div>
      <div class="card-title">${original ? `编辑 ${original}` : '新建模板'}</div>
      <div class="card-desc">常用字段会同步到下方的 JSON。密钥只存进插件的加密密钥库，JSON 里显示为 {{SECRET}}。</div>
    </div>
    <div data-ref="tpl-shelf-note"></div>
    <div class="field">
      <label>模板名称</label>
      <input name="name" value="${original}" placeholder="例如 kimi" autocomplete="off" />
    </div>
    <div class="field">
      <label>Base URL</label>
      <input name="baseUrl" data-sync="baseUrl" value="${baseUrl}" placeholder="https://api.example.com/anthropic" autocomplete="off" />
    </div>
    <div class="field">
      <label>模型<span class="label-note">对话没有选过档位时用它</span></label>
      <input name="model" data-sync="model" value="${profile ? profileModel(profile) : ''}" placeholder="例如 opus" autocomplete="off" />
    </div>
    <div class="field">
      <label>对话页默认模型<span class="label-note">Opus 档</span></label>
      <div class="input-row">
        <input name="opus" data-sync="opus" value="${slots.opus}" placeholder="例如 glm-5.4[1m]" autocomplete="off" />
        <button type="button" class="btn is-ghost is-sm" data-act="slot-from-model" title="把上面的“模型”填进这里">用「模型」</button>
      </div>
    </div>
    <div class="form-grid">
      <div class="field">
        <label>Sonnet 档</label>
        <input name="sonnet" data-sync="sonnet" value="${slots.sonnet}" placeholder="例如 glm-5.3[1m]" autocomplete="off" />
      </div>
      <div class="field">
        <label>Haiku 档</label>
        <input name="haiku" data-sync="haiku" value="${slots.haiku}" placeholder="例如 glm-5.3-flash[1m]" autocomplete="off" />
      </div>
    </div>
    <div data-ref="tpl-slots-hint"></div>
    <div class="field">
      <label>密钥类型</label>
      <select name="credentialKey" data-sync="credentialKey">
        <option value="ANTHROPIC_API_KEY" ${credentialKey === 'ANTHROPIC_API_KEY' ? 'selected' : ''}>ANTHROPIC_API_KEY</option>
        <option value="ANTHROPIC_AUTH_TOKEN" ${credentialKey === 'ANTHROPIC_AUTH_TOKEN' ? 'selected' : ''}>ANTHROPIC_AUTH_TOKEN</option>
      </select>
    </div>
    <div class="field">
      <label>API Key / Token</label>
      <div class="input-row">
        <input name="secret" type="password" autocomplete="off" placeholder="${original ? '留空则保持不变' : '填写密钥'}" />
        <button type="button" class="icon-btn" data-act="toggle-secret" aria-label="显示或隐藏密钥" title="显示或隐藏">${icon('eye')}</button>
      </div>
    </div>
    <div class="field">
      <label>settings.json（完整对象）</label>
      <textarea name="json" data-input="json" rows="12" spellcheck="false">${form.json}</textarea>
      <div class="field-hint" data-ref="tpl-hint"></div>
    </div>
    <div data-ref="tpl-error"></div>
    <div class="form-actions">
      <button type="submit" class="btn is-primary" data-submit="save">保存</button>
      ${original ? html`<button type="submit" class="btn is-ghost" data-submit="save-as">另存为新模板</button>` : ''}
      <button type="button" class="btn is-ghost" data-act="export-template">${icon('download')} 导出</button>
      <span class="spacer"></span>
      ${original ? html`<button type="button" class="btn is-subtle" data-act="ask-delete-template" data-name="${original}">${icon('trash')} 删除</button>` : ''}
      <button type="button" class="btn is-subtle" data-act="close-template">关闭</button>
    </div>
  </form>`
}

function importCard(store: Store): Markup {
  const nodes = allNodes(store.S.view)
  return html`<form class="card form" data-form="import-template">
    <div>
      <div class="card-title">从节点导入</div>
      <div class="card-desc">读取节点当前的 settings.json，另存为新模板。密钥不会离开节点：导入后需要再填写一次。</div>
    </div>
    <div class="field">
      <label>节点</label>
      <select name="node">
        ${nodes.map((node) => html`<option value="${node.name}">${node.name}</option>`)}
      </select>
    </div>
    <div class="field">
      <label>新模板名称</label>
      <input name="name" placeholder="例如 from-build" autocomplete="off" />
    </div>
    <label class="check-line">
      <input type="checkbox" name="includeProtected" />
      <span>带上这台机器的 hooks、statusLine、modelSettings（默认不带：它们只属于这台机器）</span>
    </label>
    <div class="form-actions">
      <button type="submit" class="btn is-primary is-sm">导入</button>
      <button type="button" class="btn is-subtle is-sm" data-act="toggle-import">收起</button>
    </div>
  </form>`
}

const SHELF_SUB = { open: '点一个模板可以编辑；“恢复使用”后它才回到切换页', shut: '不参与切换，密钥和配置都保留' } as const
const SHELF_TITLE = { open: '收起暂存夹', shut: '展开暂存夹' } as const

/**
 * The holding shelf: a folded list of the templates that are kept but no longer switched to.
 * Drawn once per set of templates; whether it is open is kept up to date in place, so that
 * folding and unfolding animate.
 */
function shelf(shelved: readonly ProfileView[]): Markup {
  if (shelved.length === 0) return ''
  return html`<button type="button" class="shelf-head" data-act="toggle-shelf" aria-expanded="false" title="${SHELF_TITLE.shut}">
      ${icon('archive')}
      <span class="shelf-title">暂存夹</span>
      <span class="shelf-count">${shelved.length}</span>
      <span class="shelf-sub">${SHELF_SUB.shut}</span>
      <span class="chev">${icon('down')}</span>
    </button>
    <div class="fold">
      <div class="fold-inner"><div class="list" data-ref="shelf-list"></div></div>
    </div>`
}

export function mountTemplates(root: HTMLElement, store: Store): () => void {
  root.innerHTML = text(html`
    <div class="section-head">
      <h2 class="section-title">模板</h2>
      <div class="row-gap">
        <button type="button" class="btn is-sm is-ghost" data-act="toggle-import">${icon('download')} 从节点导入</button>
        <button type="button" class="btn is-sm is-primary" data-act="new-template">${icon('plus')} 新建</button>
      </div>
    </div>
    <div class="list" data-ref="list"></div>
    <div data-ref="empty"></div>
    <div data-ref="import"></div>
    <div class="shelf" data-ref="shelf"></div>
    <div data-ref="editor"></div>`)
  const list = ref(root, 'list')
  const emptyEl = ref(root, 'empty')
  const importEl = ref(root, 'import')
  const shelfEl = ref(root, 'shelf')
  const editorEl = ref(root, 'editor')
  const rowAttrs = (profile: ProfileView): Record<string, string> => ({
    role: 'button',
    tabindex: '0',
    'data-act': 'edit-template',
    'data-name': profile.name,
    'aria-label': `编辑 ${profile.name}`
  })

  return () => {
    const { S } = store
    const inUse = activeProfiles(S.view)
    const shelved = shelvedProfiles(S.view)
    reconcile(
      list,
      inUse,
      (profile) => profile.name,
      (profile) => templateRow(profile, store),
      (profile) => `tpl-row ${S.tplForm?.original === profile.name ? 'is-current' : ''}`,
      rowAttrs
    )
    patch(
      emptyEl,
      inUse.length > 0 || S.view === null
        ? ''
        : empty('archive', '没有在用的模板', shelved.length > 0 ? '要用的模板都在暂存夹里：展开后点“恢复使用”。' : '新建一个，或从节点导入。')
    )
    patchKey(importEl, S.tplImport ? `import:${(S.view?.nodes ?? []).length}` : '', S.tplImport ? importCard(store) : '')

    const names = shelved.map((profile) => profile.name).join('|')
    patchKey(shelfEl, names, shelf(shelved))
    shelfEl.classList.toggle('is-open', S.shelfOpen)
    shelfEl.querySelector('.fold')?.classList.toggle('is-open', S.shelfOpen)
    const head = shelfEl.querySelector<HTMLElement>('.shelf-head')
    if (head) {
      head.setAttribute('aria-expanded', String(S.shelfOpen))
      head.title = S.shelfOpen ? SHELF_TITLE.open : SHELF_TITLE.shut
      const sub = head.querySelector<HTMLElement>('.shelf-sub')
      if (sub) sub.textContent = S.shelfOpen ? SHELF_SUB.open : SHELF_SUB.shut
    }
    if (shelved.length > 0) {
      reconcile(
        ref(shelfEl, 'shelf-list'),
        shelved,
        (profile) => profile.name,
        (profile) => templateRow(profile, store),
        (profile) => `tpl-row is-shelved ${S.tplForm?.original === profile.name ? 'is-current' : ''}`,
        rowAttrs
      )
    }

    const form = S.tplForm
    if (!form) {
      patchKey(editorEl, '', '')
      return
    }
    patchKey(editorEl, `tpl:${form.original}:${form.epoch}`, editor(store))
    patch(ref(editorEl, 'tpl-shelf-note'), shelfNote(S.view?.profiles.find((item) => item.name === form.original)))
    patch(ref(editorEl, 'tpl-slots-hint'), slotHint(form.json))
    patch(ref(editorEl, 'tpl-error'), form.error ? html`<div class="form-error">${form.error}</div>` : '')
    for (const button of Array.from(editorEl.querySelectorAll<HTMLButtonElement>('button[type="submit"]'))) button.disabled = form.busy
  }
}
