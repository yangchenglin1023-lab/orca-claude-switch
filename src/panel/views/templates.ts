// 模板: the settings.json templates and their API keys.
import { html, patch, patchKey, reconcile, text, type Markup } from '../dom.ts'
import { allNodes, hostOf, profileModel, usageCount } from '../format.ts'
import { icon } from '../icons.ts'
import type { ProfileView } from '../../model.ts'
import type { Store } from '../store.ts'
import { badge, ref } from './parts.ts'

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
  if (field === 'credentialKey') {
    for (const key of CREDENTIAL_KEYS) delete env[key]
    env[value] = '{{SECRET}}'
  }
  settings.env = env
  editor.value = JSON.stringify(settings, null, 2)
  return ''
}

function templateRow(profile: ProfileView, store: Store): Markup {
  const { S } = store
  const env = (profile.settings.env ?? {}) as Record<string, unknown>
  const baseUrl = typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL : ''
  const count = usageCount(S.statuses, profile.name)
  return html`
    <span class="item-icon">${icon('layers')}</span>
    <span class="item-main">
      <span class="item-title">
        <span>${profile.name}</span>
        ${profile.hasSecret ? badge('已填密钥', 'success') : badge('未填密钥', 'warning')}
      </span>
      <span class="item-sub">
        ${hostOf(baseUrl) || '未设置 Base URL'} · ${profileModel(profile) || '未指定模型'} ·
        ${profile.credentialKey === 'ANTHROPIC_API_KEY' ? 'API Key' : 'Auth Token'}
      </span>
    </span>
    <span class="tpl-count">${count > 0 ? `${count} 台在用` : ''}</span>
  `
}

function editor(store: Store): Markup {
  const { S } = store
  const form = S.tplForm
  if (!form) return ''
  const profile = S.view?.profiles.find((item) => item.name === form.original)
  const env = (profile?.settings.env ?? {}) as Record<string, unknown>
  const baseUrl = typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL : ''
  const credentialKey = profile?.credentialKey ?? 'ANTHROPIC_API_KEY'
  const original = form.original
  return html`<form class="card form" data-form="template">
    <div>
      <div class="card-title">${original ? `编辑 ${original}` : '新建模板'}</div>
      <div class="card-desc">常用字段会同步到下方的 JSON。密钥只存进插件的加密密钥库，JSON 里显示为 {{SECRET}}。</div>
    </div>
    <div class="field">
      <label>模板名称</label>
      <input name="name" value="${original}" placeholder="例如 kimi" autocomplete="off" />
    </div>
    <div class="field">
      <label>Base URL</label>
      <input name="baseUrl" data-sync="baseUrl" value="${baseUrl}" placeholder="https://api.example.com/anthropic" autocomplete="off" />
    </div>
    <div class="field">
      <label>模型</label>
      <input name="model" data-sync="model" value="${profile ? profileModel(profile) : ''}" placeholder="例如 opus" autocomplete="off" />
    </div>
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
    <div data-ref="import"></div>
    <div data-ref="editor"></div>`)
  const list = ref(root, 'list')
  const importEl = ref(root, 'import')
  const editorEl = ref(root, 'editor')

  return () => {
    const { S } = store
    reconcile(
      list,
      S.view?.profiles ?? [],
      (profile) => profile.name,
      (profile) => templateRow(profile, store),
      (profile) => `tpl-row ${S.tplForm?.original === profile.name ? 'is-current' : ''}`,
      (profile) => ({ role: 'button', tabindex: '0', 'data-act': 'edit-template', 'data-name': profile.name, 'aria-label': `编辑 ${profile.name}` })
    )
    patchKey(importEl, S.tplImport ? `import:${(S.view?.nodes ?? []).length}` : '', S.tplImport ? importCard(store) : '')

    const form = S.tplForm
    if (!form) {
      patchKey(editorEl, '', '')
      return
    }
    patchKey(editorEl, `tpl:${form.original}:${form.epoch}`, editor(store))
    patch(ref(editorEl, 'tpl-error'), form.error ? html`<div class="form-error">${form.error}</div>` : '')
    for (const button of Array.from(editorEl.querySelectorAll<HTMLButtonElement>('button[type="submit"]'))) button.disabled = form.busy
  }
}
