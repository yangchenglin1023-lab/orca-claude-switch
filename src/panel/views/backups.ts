// 备份: the timestamped copies every write leaves next to the files it changed.
import { html, patch, patchKey, reconcile, text } from '../dom.ts'
import { allNodes, bytes } from '../format.ts'
import { icon } from '../icons.ts'
import type { Store } from '../store.ts'
import { empty, ref } from './parts.ts'

export function mountBackups(root: HTMLElement, store: Store): () => void {
  root.innerHTML = text(html`
    <div class="card">
      <div class="card-title">备份与恢复</div>
      <div class="card-desc">每次写入 settings.json 之前，以及打开“批准新密钥”选项、写入 .claude.json 之前，都会在同目录留一份带时间戳的备份。</div>
      <div class="field">
        <label>节点</label>
        <select data-change="backups-node" data-ref="select"></select>
      </div>
      <div class="form-actions" style="margin-top:10px">
        <button type="button" class="btn is-sm is-primary" data-act="load-backups">${icon('search')} 列出备份</button>
      </div>
    </div>
    <div data-ref="result"></div>`)
  const select = ref(root, 'select') as HTMLSelectElement
  const result = ref(root, 'result')

  return () => {
    const { S } = store
    const nodes = allNodes(S.view)
    // The list of nodes changes rarely; redrawing it while the menu is open would close the menu.
    patchKey(
      select,
      `nodes:${nodes.map((node) => node.name).join('|')}`,
      text(html`${nodes.map((node) => html`<option value="${node.name}">${node.name}</option>`)}`)
    )
    if (select.value !== S.backupsNode) select.value = S.backupsNode
    const load = root.querySelector<HTMLButtonElement>('[data-act="load-backups"]')
    if (load) load.disabled = S.working

    const backups = S.backups
    if (!backups) {
      patchKey(result, '', '')
      return
    }
    patchKey(
      result,
      `backups:${backups.name}:${backups.items.length}`,
      html`<div class="card">
        <div class="card-title">${backups.name} 的备份</div>
        <div class="card-desc">共 ${backups.items.length} 份。点一份选中，再点“恢复所选备份”。</div>
        <div class="list" data-ref="rows"></div>
        <div class="path-line" style="margin-top:10px">${backups.settingsPath}</div>
        <div class="form-actions" style="margin-top:10px">
          <button type="button" class="btn is-sm is-primary" data-act="restore-backup" ${S.backupPicked ? '' : 'disabled'}>
            ${icon('restore')} 恢复所选备份
          </button>
        </div>
      </div>`
    )
    reconcile(
      ref(result, 'rows'),
      backups.items,
      (item) => `${item.kind}:${item.name}`,
      (item) => html`
        <span class="item-icon">${icon(item.kind === 'settings' ? 'sliders' : 'database')}</span>
        <span class="item-main">
          <span class="item-title"><span>${item.kind === 'settings' ? 'settings.json' : '.claude.json'}</span></span>
          <span class="item-sub">${item.name}</span>
        </span>
        <span class="bak-time">${item.mtime.replace('T', ' ')}</span>
        <span class="bak-size">${bytes(item.size)}</span>
      `,
      (item) => `bak-row ${S.backupPicked === `${item.kind}:${item.name}` ? 'is-selected' : ''}`,
      (item) => ({
        role: 'button',
        tabindex: '0',
        'data-act': 'pick-backup',
        'data-key': `${item.kind}:${item.name}`,
        'aria-pressed': String(S.backupPicked === `${item.kind}:${item.name}`)
      })
    )
    const restore = result.querySelector<HTMLButtonElement>('[data-act="restore-backup"]')
    if (restore) restore.disabled = !S.backupPicked || S.working
    if (backups.items.length === 0) {
      patch(ref(result, 'rows'), empty('database', '这个节点还没有备份', '切换过一次之后，这里就会出现备份。'))
    }
  }
}
