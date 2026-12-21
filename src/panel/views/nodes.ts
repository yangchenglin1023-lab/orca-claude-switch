// 节点: the servers the plugin switches. Add one by hand, or several from the SSH config or
// from the hosts Orca already knows.
import { html, patch, patchKey, reconcile, text, type Markup } from '../dom.ts'
import { allNodes, isLocal, nodeTarget, statusKind, statusLine } from '../format.ts'
import { icon } from '../icons.ts'
import type { Node } from '../../model.ts'
import type { Store } from '../store.ts'
import { dot, ref } from './parts.ts'

function nodeForm(node: Node, original: string, hint: string | null): Markup {
  return html`<form class="card form" data-form="node">
    <div>
      <div class="card-title">${original ? `编辑 ${original}` : '新增节点'}</div>
      <div class="card-desc">主机可以是 ~/.ssh/config 里的别名、域名或 IP；用户、端口、私钥留空就沿用 SSH 配置。</div>
    </div>
    ${hint ? html`<div class="form-hint">${icon('info')}<span>${hint}</span></div>` : ''}
    <div class="field">
      <label>名称</label>
      <input name="name" value="${node.name}" placeholder="例如 build-box" autocomplete="off" />
    </div>
    <div class="field">
      <label>主机</label>
      <input name="host" value="${node.host}" placeholder="SSH 别名 / IP，例如 10.0.0.18" autocomplete="off" />
    </div>
    <div class="form-grid">
      <div class="field">
        <label>用户（可留空）</label>
        <input name="user" value="${node.user}" placeholder="沿用 SSH 配置" autocomplete="off" />
      </div>
      <div class="field">
        <label>端口</label>
        <input name="port" inputmode="numeric" value="${node.port || ''}" placeholder="0 = 沿用" autocomplete="off" />
      </div>
    </div>
    <div class="field">
      <label>私钥（可留空）</label>
      <input name="identityFile" value="${node.identityFile}" placeholder="例如 ~/.ssh/id_ed25519" autocomplete="off" />
    </div>
    <div class="field">
      <label>远端用户目录（可留空）</label>
      <input name="remoteHome" value="${node.remoteHome}" placeholder="留空 = 登录用户的 home" autocomplete="off" />
    </div>
    <div data-ref="node-error"></div>
    <div class="form-actions">
      <button type="submit" class="btn is-primary" data-submit="test">保存并测试</button>
      <button type="submit" class="btn is-ghost" data-submit="save">保存</button>
      <span class="spacer"></span>
      ${original
        ? html`<button type="button" class="btn is-subtle" data-act="ask-delete-node" data-name="${original}">${icon('trash')} 删除</button>`
        : ''}
      <button type="button" class="btn is-subtle" data-act="close-node-form">取消</button>
    </div>
  </form>`
}

function picker(S: Store['S']): Markup {
  const pickerState = S.picker
  if (!pickerState) return ''
  const title = pickerState.source === 'ssh' ? '从 ~/.ssh/config 添加' : '从 Orca 的 SSH 主机添加'
  return html`<div class="card">
    <div class="card-title">${title}</div>
    <div class="card-desc">节点名同时作为 ssh 的主机参数：用户、端口和私钥沿用 SSH 配置。</div>
    ${pickerState.loading ? '<div class="skeleton" style="height:64px"></div>' : ''}
    ${pickerState.error ? html`<div class="form-error">${pickerState.error}</div>` : ''}
    ${pickerState.items.length === 0 && !pickerState.loading && !pickerState.error ? '<div class="field-hint">没有可添加的主机。</div>' : ''}
    <div class="list">
      ${pickerState.items.map(
        (item) => html`<button
          type="button"
          class="pick ${pickerState.picked.includes(item.name) ? 'is-checked' : ''}"
          role="checkbox"
          aria-checked="${pickerState.picked.includes(item.name)}"
          data-act="toggle-picked"
          data-name="${item.name}"
        >
          <span class="check">${icon('check')}</span>
          <span class="tpl-main">
            <span class="tpl-name"><span>${item.name}</span></span>
            <span class="tpl-sub">${item.note}</span>
          </span>
        </button>`
      )}
    </div>
    <div class="form-actions" style="margin-top:10px">
      <button type="button" class="btn is-primary is-sm" data-act="add-picked" ${pickerState.picked.length === 0 ? 'disabled' : ''}>
        添加所选（${pickerState.picked.length}）
      </button>
      <button type="button" class="btn is-subtle is-sm" data-act="close-picker">取消</button>
    </div>
  </div>`
}

export function mountNodes(root: HTMLElement, store: Store): () => void {
  root.innerHTML = text(html`
    <div class="section-head">
      <h2 class="section-title">节点</h2>
      <button type="button" class="btn is-sm is-primary" data-act="new-node">${icon('plus')} 新增节点</button>
    </div>
    <div class="list" data-ref="list"></div>
    <div data-ref="form"></div>
    <div data-ref="picker"></div>
    <div class="card" data-ref="bulk"></div>`)
  const list = ref(root, 'list')
  const form = ref(root, 'form')
  const pickerEl = ref(root, 'picker')
  const bulk = ref(root, 'bulk')
  // The form that has had its host field focused, so a later redraw does not steal the cursor.
  let focused = 0

  return () => {
    const { S } = store
    const nodes = allNodes(S.view)
    reconcile(
      list,
      nodes,
      (node) => node.name,
      (node) => {
        const status = S.statuses[node.name]
        return html`
          <span class="item-icon">${icon(isLocal(node) ? 'monitor' : 'server')}</span>
          <span class="item-main">
            <span class="item-title"><span>${node.name}</span></span>
            <span class="item-sub">${nodeTarget(node)}</span>
            <span class="item-sub">${statusLine(status, S.refreshing)}</span>
          </span>
          ${dot(statusKind(status, S.refreshing))}
        `
      },
      (node) => `node-item ${S.nodeForm?.original === node.name ? 'is-current' : ''}`,
      (node): Record<string, string> => (isLocal(node) ? {} : { role: 'button', tabindex: '0', 'data-act': 'edit-node', 'data-name': node.name, title: `编辑 ${node.name}` })
    )

    const formState = S.nodeForm
    if (!formState) {
      patchKey(form, '', '')
    } else {
      const node = nodes.find((item) => item.name === formState.original) ?? {
        name: formState.name,
        host: '',
        user: '',
        port: 0,
        identityFile: '',
        remoteHome: ''
      }
      patchKey(form, `node:${formState.original}:${formState.epoch}`, nodeForm(node, formState.original, formState.hint))
      if (formState.hint && focused !== formState.epoch) {
        // Asked for an address: put the cursor where it is needed and bring the form into view.
        focused = formState.epoch
        requestAnimationFrame(() => {
          form.querySelector<HTMLInputElement>('[name="host"]')?.focus()
          form.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        })
      }
      patch(ref(form, 'node-error'), formState.error ? html`<div class="form-error">${formState.error}</div>` : '')
      for (const button of Array.from(form.querySelectorAll<HTMLButtonElement>('button[type="submit"]'))) button.disabled = formState.busy
    }

    patchKey(pickerEl, S.picker ? `picker:${S.picker.source}:${S.picker.loading}:${S.picker.error ?? ''}:${S.picker.items.length}` : '', picker(S))
    if (S.picker) {
      // The picker is drawn once; ticking a host changes it in place, so nothing closes or jumps.
      for (const row of Array.from(pickerEl.querySelectorAll<HTMLElement>('.pick'))) {
        const on = S.picker.picked.includes(row.dataset.name ?? '')
        row.classList.toggle('is-checked', on)
        row.setAttribute('aria-checked', String(on))
      }
      const add = pickerEl.querySelector<HTMLButtonElement>('[data-act="add-picked"]')
      if (add) {
        add.textContent = `添加所选（${S.picker.picked.length}）`
        add.disabled = S.picker.picked.length === 0
      }
    }

    patch(
      bulk,
      html`<div class="card-title">批量添加</div>
        <div class="card-desc">节点来自哪里，就用哪里的 SSH 配置。添加后用“保存并测试”确认能连通；远端要能直接执行 python3（或 python）。</div>
        <div class="row-gap">
          <button type="button" class="btn is-sm is-ghost" data-act="open-picker" data-source="ssh">${icon('folder')} 从 SSH 配置选择</button>
          <button type="button" class="btn is-sm is-ghost" data-act="open-picker" data-source="orca" ${S.view?.capabilities.orcaCli === false ? 'disabled' : ''}>
            ${icon('cloud')} 从 Orca 主机选择
          </button>
        </div>
        ${S.view?.capabilities.orcaCli === false ? '<div class="field-hint" style="margin-top:8px">没有找到 Orca 命令行，这一项不可用。</div>' : ''}`
    )
  }
}
