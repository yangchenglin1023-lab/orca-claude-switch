// The panel's entry: builds the shell, puts the open tab's view in it, and turns clicks, typing
// and submits into store actions. Everything it draws is in views/; everything it does is in
// store.ts.
import { forget, html, patch, patchKey, type Markup } from './dom.ts'
import { allNodes, type Filter } from './format.ts'
import { icon } from './icons.ts'
import { createStore, TABS, type Store, type Tab } from './store.ts'
import { mountBackups } from './views/backups.ts'
import { mountNodes } from './views/nodes.ts'
import { mountOverview } from './views/overview.ts'
import { empty, skeletonRows } from './views/parts.ts'
import { mountSettings } from './views/settings.ts'
import { mountShell } from './views/shell.ts'
import { mountSwitch } from './views/switch.ts'
import { backfillFields, copyModelToOpus, jsonHint, mountTemplates, slotHint, syncJson } from './views/templates.ts'

const VIEWS: Record<Tab, (root: HTMLElement, store: Store) => () => void> = {
  overview: mountOverview,
  switch: mountSwitch,
  nodes: mountNodes,
  templates: mountTemplates,
  backups: mountBackups,
  settings: mountSettings
}

const root = document.getElementById('root')
if (!root) throw new Error('missing #root')

let frame = 0
const store = createStore(window.orca, () => {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    render()
  })
})
const shell = mountShell(root, store)

let currentTab: Tab | null = null
let viewEl: HTMLElement | null = null
let updateView: (() => void) | null = null

function dropView(): void {
  viewEl = null
  updateView = null
  currentTab = null
}

function render(): void {
  shell.update()
  const { S } = store
  if (S.error && !S.view) {
    dropView()
    patchKey(
      shell.content,
      `error:${S.error}`,
      empty('alert', '插件没有响应', S.error, html`<button type="button" class="btn is-sm" data-act="retry">${icon('refresh')} 重试</button>`)
    )
    return
  }
  if (!S.view) {
    dropView()
    patchKey(shell.content, 'loading', skeletonRows(5))
    return
  }
  if (currentTab !== S.tab || !viewEl) {
    viewEl = document.createElement('section')
    viewEl.className = 'view is-entering'
    // A tab to the right enters from the right; the first view rises from below.
    const order = TABS.map((tab) => tab.id)
    const dir = currentTab === null ? 0 : Math.sign(order.indexOf(S.tab) - order.indexOf(currentTab))
    viewEl.style.setProperty('--dir', String(dir))
    shell.content.replaceChildren(viewEl)
    forget(shell.content)
    updateView = VIEWS[S.tab](viewEl, store)
    currentTab = S.tab
    shell.content.scrollTop = 0
  }
  updateView?.()
}

// ---- what a click does ------------------------------------------------------------------------

const ACTS: Record<string, (el: HTMLElement, event: Event) => void> = {
  tab: (el) => store.setTab(el.dataset.tab as Tab),
  refresh: () => void store.refresh(),
  retry: () => void store.init(),
  'dismiss-banner': () => store.dismissBanner(),
  backdrop: (el, event) => {
    // Only a click on the dimmed area itself closes; a click inside the dialog does not.
    if (event.target !== el) return
    if (store.S.modal) store.closeModal()
    else store.closeConfirm()
  },
  'close-modal': () => store.closeModal(),
  'confirm-modal': () => store.confirmModal(),

  // overview
  filter: (el) => store.setFilter(el.dataset.filter as Filter),
  expand: (el) => store.toggleExpanded(el.dataset.name ?? ''),
  'go-switch': (el) => store.goTo('switch', el.dataset.name),
  'go-backups': (el) => store.goTo('backups', el.dataset.name),
  'go-nodes': () => store.goTo('nodes'),
  'go-templates': () => store.goTo('templates'),
  'test-node': (el) => void store.testNode(el.dataset.name ?? ''),
  'quick-open': (el) => {
    try {
      store.openQuick(JSON.parse(el.dataset.names ?? '[]') as string[], el.dataset.group === '1')
    } catch {
      // A row without a readable list of nodes has nothing to switch.
    }
  },
  'quick-pick': (el) => void store.quickSwitch(el.dataset.name ?? ''),
  'quick-close': () => store.closeQuick(),
  'switch-rest': (el) => store.switchRest(el.dataset.name ?? ''),

  // around the views
  'toggle-help': () => store.toggleHelp(),
  'toggle-candidates': () => store.toggleCandidates(),
  'dismiss-dock': () => store.dismissDock(),
  'dock-go': () => store.setTab('switch'),

  // switch
  'set-profile': (el) => store.setProfile(el.dataset.name ?? ''),
  'toggle-node': (el) => store.toggleNode(el.dataset.name ?? '', el.getAttribute('aria-checked') !== 'true'),
  'select-all': () => store.select(allNodes(store.S.view).map((node) => node.name)),
  'select-none': () => store.select([]),
  'select-others': () => {
    const chosen = store.chosenProfile()
    store.select(allNodes(store.S.view).filter((node) => store.S.statuses[node.name]?.matchedProfile !== chosen).map((node) => node.name))
  },
  'select-on': () => {
    const chosen = store.chosenProfile()
    store.select(allNodes(store.S.view).filter((node) => store.S.statuses[node.name]?.matchedProfile === chosen).map((node) => node.name))
  },
  'toggle-preserve': () => store.setPreserve(!(store.S.preserve ?? store.S.view?.options.preserveRemote ?? true)),
  'toggle-apply-protected': () => store.setApplyProtected(!store.S.applyProtected),
  'toggle-verify': () => store.setVerify(!store.S.verify),
  'toggle-approve-key': () => store.setApproveKey(!store.S.approveKey),
  'open-confirm': () => void store.openConfirm(),
  'close-confirm': () => store.closeConfirm(),
  'start-switch': () => void store.startSwitch(),
  'cancel-job': () => void store.cancelJob(),
  'clear-history': () => store.clearHistory(),

  // candidates
  'add-candidate': (el) => void store.addCandidate(el.dataset.id ?? ''),
  'dismiss-candidate': (el) => void store.dismissCandidate(el.dataset.id ?? ''),

  // nodes
  'new-node': () => store.openNodeForm(null),
  'edit-node': (el) => {
    const node = allNodes(store.S.view).find((item) => item.name === el.dataset.name)
    if (node) store.openNodeForm(node)
  },
  'close-node-form': () => store.closeNodeForm(),
  'ask-delete-node': (el) => store.deleteNode(el.dataset.name ?? ''),
  'open-picker': (el) => void store.openPicker(el.dataset.source === 'orca' ? 'orca' : 'ssh'),
  'toggle-picked': (el) => store.togglePicked(el.dataset.name ?? '', !store.S.picker?.picked.includes(el.dataset.name ?? '')),
  'add-picked': () => void store.addPicked(),
  'close-picker': () => store.closePicker(),

  // templates
  'new-template': () => store.openTemplate(null),
  'edit-template': (el) => store.openTemplate(el.dataset.name ?? null),
  'close-template': () => store.closeTemplate(),
  'toggle-import': () => store.toggleTemplateImport(),
  'export-template': (el) => {
    const form = el.closest('form')
    if (form) void store.exportTemplate(form)
  },
  'ask-delete-template': (el) => store.deleteTemplate(el.dataset.name ?? ''),
  'shelve-template': (el) => void store.shelveTemplate(el.dataset.name ?? '', true),
  'unshelve-template': (el) => void store.shelveTemplate(el.dataset.name ?? '', false),
  'toggle-shelf': () => store.toggleShelf(),
  'toggle-secret': (el) => {
    const input = el.closest('.input-row')?.querySelector('input')
    if (input) input.type = input.type === 'password' ? 'text' : 'password'
  },
  'slot-from-model': (el) => {
    const form = el.closest('form')
    if (!form) return
    copyModelToOpus(form)
    const editor = form.elements.namedItem('json') as HTMLTextAreaElement | null
    if (!editor) return
    store.setTemplateJson(editor.value)
    hint(form, jsonHint(editor.value))
    slotNote(form, slotHint(editor.value))
  },

  // backups
  'load-backups': () => void store.loadBackups(),
  'pick-backup': (el) => store.pickBackup(el.dataset.key ?? ''),
  'restore-backup': () => store.restoreBackup(),

  // settings
  'toggle-option-preserve': () => void store.setOptions({ preserveRemote: !store.S.view?.options.preserveRemote }),
  'check-legacy': () => void store.checkLegacy(),
  'toggle-with-secrets': () => store.setWithSecrets(!store.S.withSecrets),
  'import-legacy': () => void store.importLegacy()
}

root.addEventListener('click', (event) => {
  const el = (event.target as Element).closest<HTMLElement>('[data-act]')
  if (!el || !root.contains(el) || (el as HTMLButtonElement).disabled) return
  const act = el.dataset.act
  if (act) ACTS[act]?.(el, event)
})

// ---- what typing does -------------------------------------------------------------------------

function hint(form: HTMLFormElement | null, html: Markup): void {
  const el = form?.querySelector('[data-ref="tpl-hint"]')
  if (el) patch(el, html)
}

function slotNote(form: HTMLFormElement | null, markup: Markup): void {
  const el = form?.querySelector('[data-ref="tpl-slots-hint"]')
  if (el) patch(el, markup)
}

root.addEventListener('input', (event) => {
  const el = event.target as HTMLInputElement | HTMLTextAreaElement
  if (el.dataset.input === 'query') {
    store.setQuery(el.value)
  } else if (el.dataset.input === 'json') {
    const form = el.closest('form')
    store.setTemplateJson(el.value)
    hint(form, jsonHint(el.value))
    slotNote(form, slotHint(el.value))
    if (form) backfillFields(form)
  } else if (el.dataset.sync) {
    const form = el.closest('form')
    if (form) {
      hint(form, syncJson(form, el.dataset.sync, el.value))
      const editor = form.elements.namedItem('json') as HTMLTextAreaElement | null
      if (editor) {
        store.setTemplateJson(editor.value)
        slotNote(form, slotHint(editor.value))
      }
    }
  } else if (el.dataset.range) {
    const output = el.parentElement?.querySelector('output')
    if (output) output.textContent = el.value
  }
})

root.addEventListener('change', (event) => {
  const el = event.target as HTMLInputElement | HTMLSelectElement
  if (el.dataset.change === 'backups-node') {
    store.setBackupsNode(el.value)
  } else if (el.dataset.range) {
    // A slider commits when it is let go, not on every step.
    void store.setOptions({ [el.dataset.range]: Number(el.value) })
  }
})

root.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement
  event.preventDefault()
  const mode = (event as SubmitEvent).submitter?.getAttribute('data-submit') ?? ''
  if (form.dataset.form === 'node') void store.submitNode(form, mode !== 'save')
  else if (form.dataset.form === 'template') void store.submitTemplate(form, mode === 'save-as')
  else if (form.dataset.form === 'import-template') void store.importFromNode(form)
})

/** Whether a key press belongs to a field the person is typing in. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable
}

// On the window, not on the panel: with nothing focused the key presses arrive at the page itself.
window.addEventListener('keydown', (event) => {
  const { S } = store
  if (event.key === 'Escape') {
    if (S.modal) store.closeModal()
    else if (S.confirm) store.closeConfirm()
    else if (S.picker) store.closePicker()
    else if (S.quick) store.closeQuick()
    else if (S.nodeForm) store.closeNodeForm()
    else if (S.tplForm) store.closeTemplate()
    else if (S.help) store.toggleHelp()
    return
  }
  const el = event.target as HTMLElement
  // Rows that behave as buttons answer to Enter and Space.
  if ((event.key === 'Enter' || event.key === ' ') && el.getAttribute('role') === 'button' && el.dataset.act) {
    event.preventDefault()
    el.click()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    const form = el.closest('form')
    if (form) {
      event.preventDefault()
      form.requestSubmit()
    }
    return
  }
  if (typing(event.target) || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key >= '1' && event.key <= String(TABS.length)) {
    store.setTab(TABS[Number(event.key) - 1]!.id)
  } else if (event.key === '/') {
    event.preventDefault()
    if (S.tab !== 'overview') store.setTab('overview')
    // The view is put in on the next frame; the field is there by the frame after.
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-input="query"]')?.focus()))
  } else if (event.key === 'r' || event.key === 'R') {
    void store.refresh()
  } else if (event.key === '?') {
    store.toggleHelp()
  }
})

render()
void store.init()

// "刚刚" becomes "5 分钟前" on its own, without waiting for something else to change.
setInterval(() => {
  if (!document.hidden) render()
}, 30_000)
