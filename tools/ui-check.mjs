// Drives the panel in headless Edge against the preview server (tools/preview.mjs): clicks
// through every tab, checks what the page then shows, and saves a screenshot of each step to
// .orca/shots/ui-*.png. Development only.
//
//   node tools/ui-check.mjs
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startPreview } from './preview.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const shots = path.join(root, '.orca', 'shots')
const WIDTH = Number(process.env.WIDTH ?? 460)
const HEIGHT = Number(process.env.HEIGHT ?? 980)
const PORT = 9300 + Math.floor(Math.random() * 500)

const browsers = [
  process.env.BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome'
].filter(Boolean)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function launch() {
  const profile = await mkdtemp(path.join(tmpdir(), 'claude-switch-ui-'))
  let lastError = 'no browser found'
  for (const file of browsers) {
    let child
    try {
      child = spawn(
        file,
        [
          '--headless=new',
          `--remote-debugging-port=${PORT}`,
          `--user-data-dir=${profile}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-gpu',
          '--hide-scrollbars',
          `--window-size=${WIDTH},${HEIGHT}`,
          'about:blank'
        ],
        { stdio: 'ignore', windowsHide: true }
      )
    } catch (error) {
      lastError = String(error)
      continue
    }
    for (let i = 0; i < 60; i += 1) {
      await sleep(250)
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
        const page = list.find((target) => target.type === 'page')
        if (page) return { child, profile, wsUrl: page.webSocketDebuggerUrl }
      } catch {
        // Not listening yet.
      }
      if (child.exitCode !== null) break
    }
    child.kill()
    lastError = `${file} did not start`
  }
  throw new Error(lastError)
}

const failures = []
const check = (ok, what) => {
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) failures.push(what)
}

await mkdir(shots, { recursive: true })
const preview = await startPreview({ port: 0 })
const browser = await launch()
const ws = new WebSocket(browser.wsUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = () => reject(new Error('cannot reach the browser'))
})

let nextId = 0
const pending = new Map()
const problems = []
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id) {
    pending.get(message.id)?.(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Runtime.exceptionThrown') {
    problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
  } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    problems.push(message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '))
  } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    problems.push(`${message.params.entry.text} ${message.params.entry.url ?? ''}`)
  }
}
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })

const js = async (expression) => {
  const answer = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text)
  return answer.result.value
}
// Rows that are leaving stay in the page for a moment; count once they are gone.
const count = async (selector) => {
  for (let i = 0; i < 12 && (await js(`document.querySelectorAll('.is-leaving').length`)) > 0; i += 1) await sleep(60)
  return js(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
}
const exists = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`)
const click = async (selector) => {
  const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true })()`)
  if (!ok) throw new Error(`nothing to click: ${selector}`)
  await sleep(120)
}
const clickText = async (selector, text) => {
  const ok = await js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.textContent.trim().includes(${JSON.stringify(text)})); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true })()`)
  if (!ok) throw new Error(`nothing to click: ${selector} with "${text}"`)
  await sleep(120)
}
const type = async (selector, value) => {
  const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  if (!ok) throw new Error(`nothing to type in: ${selector}`)
  await sleep(80)
}
/** A key pressed with nothing focused: the page itself receives it. */
const press = async (key) => {
  await js(`(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); return true })()`)
  await sleep(160)
}
const waitFor = async (expression, what, timeout = 15_000) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await js(expression)) return true
    await sleep(100)
  }
  check(false, `timed out waiting for ${what}`)
  return false
}
const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  const file = path.join(shots, `ui-${name}.png`)
  await writeFile(file, Buffer.from(data, 'base64'))
  console.log(`  · ${path.relative(root, file)}`)
}

try {
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false })
  await send('Page.navigate', { url: preview.url })

  // ---- overview ---------------------------------------------------------------------------
  await waitFor(`document.querySelectorAll('.node-row .dot.is-ok, .node-row .dot.is-missing').length === 6`, 'every node to be read')
  check((await count('.node-row')) === 6, 'overview lists the six nodes')
  check((await count('.candidates .candidate')) === 2, 'two servers with projects are offered as candidates')
  check((await count('.tab')) === 6, 'six tabs')
  check((await count('.seg')) === 3, 'the distribution bar has a part for each template in use, and one for the node without a config')
  check((await count('.legend-chip')) === 5, 'the legend names the four templates and the node without a config')
  check((await count('.group')) === 3, 'the nodes are grouped by what they are on')
  await sleep(600)
  await shot('01-overview')

  await clickText('.tile', '无配置')
  check((await count('.node-row')) === 1, 'the "无配置" tile filters to the one node without a config')
  await clickText('.tile', '无配置')
  check((await count('.node-row')) === 6, 'the tile again shows everything')

  await clickText('.legend-chip', 'glm')
  check((await count('.node-row')) === 2, 'a legend chip leaves the nodes on that template')
  check(await exists('.legend-chip.is-on'), 'the chip that filters is marked')
  await clickText('.legend-chip', 'glm')
  check((await count('.node-row')) === 6, 'the chip again shows everything')

  await clickText('.legend-chip', 'kimi')
  check(await exists('[data-act="switch-rest"]'), 'a template nobody is on offers to switch the rest to it')
  await click('[data-act="switch-rest"]')
  check((await js(`document.querySelector('.tab.is-active').textContent.trim()`)) === '切换', '"the rest" opens the switch tab')
  check((await count('.pick.is-checked')) === 6, 'every node that is not on it is ticked')
  await clickText('.tab', '总览')
  await clickText('.legend-chip', 'kimi')
  check((await count('.node-row')) === 6, 'the chip shows every node again')
  await sleep(300)

  // A group, and a single node, can be switched straight from the overview.
  await click('.group-head [data-act="quick-open"]')
  check((await count('.quick-item')) === 4, 'a group opens the template chooser')
  await clickText('.quick-item', 'kimi')
  await waitFor(`document.querySelectorAll('.modal .diff').length === 1`, 'the preview of the node without a config')
  check((await count('.pick.is-checked')) === 0, 'a chooser that was cancelled ticks nothing')
  await click('[data-act="close-confirm"]')
  await click('.node-row .quick-btn')
  check(await exists('.node-row.is-expanded .node-detail .quick'), 'a node opens the chooser in its row')
  await sleep(400)
  await shot('02c-quick')
  await click('.node-row.is-expanded [data-act="quick-close"]')
  check(await exists('.node-row.is-expanded .kv'), 'closing the chooser shows the node again')

  // The list of found servers folds away, and unfolds again.
  await click('.candidates-head')
  check(!(await exists('.candidates .fold.is-open')), 'the found servers can be folded away')
  await sleep(300)
  check((await js(`Math.round(document.querySelector('.candidates .fold').getBoundingClientRect().height)`)) === 0, 'and are out of sight when folded')
  await click('.candidates-head')
  check(await exists('.candidates .fold.is-open'), 'and unfolded again')

  await type('[data-input="query"]', 'glm')
  check((await count('.node-row')) === 2, 'searching "glm" leaves the two nodes on GLM')
  await type('[data-input="query"]', '')
  check((await count('.node-row')) === 6, 'clearing the search shows every node')

  await clickText('.node-row .node-head', 'erp-box')
  check(await exists('.node-row.is-expanded .kv'), 'a node opens to show its whole config')
  check(
    await js(
      `(() => { const kv = document.querySelector('.node-row.is-expanded .kv'); const row = (label) => { const dt = [...kv.querySelectorAll('dt')].find((el) => el.textContent === label); return dt ? dt.nextElementSibling.textContent : '' }; return row('Opus 档') === '—' && row('Sonnet 档') === '—' && row('Haiku 档') === 'DeepSeek-Flash[1m]' })()`
    ),
    'the node says what the names Opus, Sonnet and Haiku resolve to'
  )
  check(await js(`document.querySelector('.node-row.is-expanded .node-note').textContent.includes('没有设置 Opus 档')`), 'a node with no Opus name says so')
  await sleep(400)
  await shot('02-detail')

  await click('.candidate [data-act="add-candidate"]')
  await waitFor(`document.querySelectorAll('.node-row').length === 7`, 'the confirmed server to become a node')
  check((await count('.candidates .candidate')) === 1, 'a confirmed candidate leaves the list; the other stays')

  // The other server is not in ~/.ssh/config: it asks for an address instead of becoming a node.
  check(await js(`document.querySelector('.candidate [data-act="add-candidate"]').textContent.trim() === '填写地址'`), 'a server outside the SSH config is offered "填写地址"')
  await click('.candidate [data-act="add-candidate"]')
  await waitFor(`!!document.querySelector('form[data-form="node"]')`, 'the node form to open')
  check((await js(`document.querySelector('.tab.is-active').textContent.trim()`)) === '节点', 'the form opens on the nodes tab')
  check((await js(`document.querySelector('form[data-form="node"] [name="name"]').value`)) === 'attendance', 'the name is filled in')
  check((await js(`document.querySelector('form[data-form="node"] [name="host"]').value`)) === '', 'the host is left empty')
  check(await js(`document.activeElement === document.querySelector('form[data-form="node"] [name="host"]')`), 'the cursor is in the host field')
  check(await exists('.form-hint'), 'the form says why it is needed')
  check((await count('.node-item')) === 7, 'nothing was added yet')
  await shot('02b-address')
  await type('form[data-form="node"] [name="host"]', '10.2.2.2')
  await type('form[data-form="node"] [name="user"]', 'dev')
  await click('form[data-form="node"] [data-submit="test"]')
  await waitFor(`document.querySelectorAll('.node-item').length === 8`, 'the node to be saved')
  check((await count('.candidates .candidate')) === 0, 'once it is a node, the server is no longer offered')

  // ---- switch -----------------------------------------------------------------------------
  await clickText('.tab', '切换')
  await waitFor(`document.querySelectorAll('.tpl-card').length === 4`, 'the templates')
  await clickText('.tpl-card', 'glm')
  check(await exists('.tpl-card.is-selected'), 'the clicked template is the chosen one')
  await clickText('.pick', 'erp-box')
  await clickText('.pick', 'asset-box')
  check((await count('.pick.is-checked')) === 2, 'two nodes are ticked')
  check((await js(`getComputedStyle(document.querySelector('.tpl-grid')).gridTemplateColumns.split(' ').length`)) === 2, 'four templates sit two by two, with no card left alone')
  check(await js(`[...document.querySelectorAll('.tpl-card .tpl-sub')].some((el) => el.textContent.includes('默认 glm-5.4[1m]'))`), 'a template card says which model its chats run by default')
  // The template carries hooks and a status line; they are not applied unless asked for.
  check(await exists('[data-act="toggle-apply-protected"]'), 'a template with hooks offers the choice to apply them')
  await click('[data-act="toggle-verify"]')
  check((await js(`document.querySelector('[data-act="toggle-verify"]').getAttribute('aria-checked')`)) === 'true', 'the check after switching can be turned on')
  check((await js(`document.querySelector('[data-act="toggle-approve-key"]').getAttribute('aria-checked')`)) === 'false', 'approving the key in .claude.json is off by default')
  await sleep(300)
  await shot('03-switch')

  await click('[data-act="open-confirm"]')
  await waitFor(`document.querySelectorAll('.modal .diff').length === 2`, 'the preview of both nodes')
  check((await count('.diff-row.is-changed')) > 0, 'the preview marks what changes')
  check(
    await js(
      `[...document.querySelectorAll('.diff-row')].some((el) => el.querySelector('.diff-label').textContent === 'Opus 档' && el.classList.contains('is-changed') && el.querySelector('.diff-to').textContent === 'glm-5.4[1m]')`
    ),
    'the preview says what the Opus name will point to, since Orca starts chats with that name'
  )
  check(await js(`[...document.querySelectorAll('.diff-more')].some((el) => el.textContent.includes('hooks') && el.textContent.includes('不应用'))`), 'the preview says the template\'s hooks are not applied')
  check(await js(`[...document.querySelectorAll('.diff-more')].some((el) => el.textContent.includes('.claude.json 不修改'))`), 'the preview says .claude.json is left alone')
  await sleep(300)
  await shot('04-confirm')
  await click('[data-act="start-switch"]')
  check((await count('.pick.is-checked')) === 0, 'the job takes the selection with it')
  // One node fails the provider check, so the job ends as a warning rather than a clean success.
  await waitFor(`!!document.querySelector('.job:not(.is-running)')`, 'the switch to finish')
  check((await count('.job-item.is-done')) === 2, 'both nodes report success')
  check(await js(`[...document.querySelectorAll('.job-item')].some((el) => el.textContent.includes('已验证可用'))`), 'a node that passed the check says so')
  check(await js(`[...document.querySelectorAll('.job-item')].some((el) => el.textContent.includes('未通过验证'))`), 'a node that failed the check says so')
  check(await exists('.job.is-failed'), 'the outcome is explained, with the failed check')
  check(!(await exists('.dock.is-shown')), 'the switch tab shows the job itself, not the dock')
  // On another tab the dock says how it ended, and the nodes it read again glow.
  await clickText('.tab', '总览')
  await waitFor(`document.querySelectorAll('.node-row.is-fresh').length === 2`, 'the two switched nodes to glow')
  check(await exists('.dock.is-shown.is-failed'), 'the dock says how the job ended')
  check(await js(`document.querySelector('.dock-text b').textContent.includes('glm')`), 'the dock names the template')
  await sleep(500)
  await shot('05a-dock')
  await click('[data-act="dismiss-dock"]')
  check(!(await exists('.dock.is-shown')), 'the dock can be closed')
  await clickText('.tab', '切换')
  await click('[data-act="toggle-verify"]')
  // The switched nodes are read again before the header dates them.
  await waitFor(`document.querySelector('.brand-sub')?.textContent.includes('刚刚')`, 'the header to say the readings are fresh after the switch')

  // Two templates that differ only by their key: the node is shown on the one it was switched to.
  await clickText('.tpl-card', 'glm-spare')
  await clickText('.chip', '清空')
  await clickText('.pick', 'after-sales-box')
  await click('[data-act="toggle-approve-key"]')
  await click('[data-act="open-confirm"]')
  await waitFor(`!!document.querySelector('.modal [data-act="start-switch"]:not([disabled])')`, 'the preview of the node')
  check(await js(`[...document.querySelectorAll('.diff-more')].some((el) => el.textContent.includes('标记已完成引导'))`), 'asked for, the preview says .claude.json will be written')
  await click('[data-act="start-switch"]')
  await waitFor(`document.querySelector('.job-title')?.textContent.includes('glm-spare')`, 'the switch to the look-alike template to finish')
  await click('[data-act="toggle-approve-key"]')
  check((await js(`document.querySelector('[data-act="toggle-approve-key"]').getAttribute('aria-checked')`)) === 'false', 'and the choice can be turned off again')
  await waitFor(
    `[...document.querySelectorAll('.pick')].find((el) => el.textContent.includes('after-sales-box'))?.textContent.includes('glm-spare')`,
    'the node to be shown on the template it was switched to'
  )
  check(
    await js(`[...document.querySelectorAll('.chip')].some((el) => el.textContent.replaceAll(' ', '') === '在glm-spare上（1）')`),
    '"在 glm-spare 上" counts the node that was just switched to it'
  )
  await shot('05b-look-alike')
  await clickText('.tpl-card', 'glm')
  await sleep(500)
  await shot('05-switched')

  // ---- nodes ------------------------------------------------------------------------------
  await clickText('.tab', '节点')
  await waitFor(`document.querySelectorAll('.node-item').length === 8`, 'the node list')
  await click('[data-act="new-node"]')
  await type('form[data-form="node"] [name="name"]', 'new-box')
  await type('form[data-form="node"] [name="host"]', '10.0.0.9')
  await type('form[data-form="node"] [name="port"]', '2222')
  await click('form[data-form="node"] [data-submit="test"]')
  await waitFor(`document.querySelectorAll('.node-item').length === 9`, 'the new node to be saved')
  check(await js(`[...document.querySelectorAll('.node-item')].some((el) => el.textContent.includes('new-box') && el.textContent.includes('10.0.0.9:2222'))`), 'the new node is listed with its address and port')
  await sleep(400)
  await shot('06-nodes')

  // ---- nodes: edit, bulk add, delete -------------------------------------------------------
  await clickText('.node-item', 'new-box')
  await type('form[data-form="node"] [name="port"]', '2200')
  await click('form[data-form="node"] [data-submit="save"]')
  await waitFor(`[...document.querySelectorAll('.node-item')].some((el) => el.textContent.includes('10.0.0.9:2200'))`, 'the edited port to be saved')
  check(!(await exists('form[data-form="node"]')), 'saving closes the form')

  await click('[data-act="open-picker"][data-source="ssh"]')
  await waitFor(`document.querySelectorAll('.pick[role="checkbox"]').length >= 2`, 'the SSH config hosts to be offered')
  const offered = await count('.pick[role="checkbox"]')
  await click('.pick[role="checkbox"]')
  check((await count('.pick.is-checked')) === offered - 1, 'one host is unticked in the picker')
  await click('[data-act="add-picked"]')
  await waitFor(`document.querySelectorAll('.node-item').length === ${9 + offered - 1}`, 'the ticked hosts to become nodes')
  check(!(await exists('[data-act="add-picked"]')), 'the picker closes after adding')

  await clickText('.node-item', 'new-box')
  await click('[data-act="ask-delete-node"]')
  check(await exists('.modal [data-act="confirm-modal"]'), 'deleting a node asks first')
  await click('[data-act="confirm-modal"]')
  await waitFor(`![...document.querySelectorAll('.node-item')].some((el) => el.textContent.includes('new-box'))`, 'the node to be deleted')

  // ---- switch: the chips pick nodes --------------------------------------------------------
  await clickText('.tab', '切换')
  await clickText('.chip', '不在')
  check((await count('.pick.is-checked')) > 0, '"不在 … 上" ticks the nodes that are not on the chosen template')
  await clickText('.chip', '清空')
  check((await count('.pick.is-checked')) === 0, '"清空" unticks everything')

  // ---- templates --------------------------------------------------------------------------
  await clickText('.tab', '模板')
  await waitFor(`document.querySelectorAll('[data-ref="list"] > .tpl-row').length === 4`, 'the templates in use')
  await click('[data-act="new-template"]')
  await type('form[data-form="template"] [name="name"]', 'fresh')
  await type('form[data-form="template"] [name="baseUrl"]', 'https://fresh.example.com/v1')
  await type('form[data-form="template"] [name="model"]', 'fresh-model')
  await type('form[data-form="template"] [name="secret"]', 'sk-fresh')
  await click('form[data-form="template"] [data-submit="save"]')
  await waitFor(`[...document.querySelectorAll('.tpl-row')].some((el) => el.textContent.includes('fresh'))`, 'the new template to be listed')
  check(await js(`[...document.querySelectorAll('.tpl-row')].find((el) => el.textContent.includes('fresh')).textContent.includes('已填密钥')`), 'the new template has its key')

  await click('[data-act="toggle-import"]')
  await type('form[data-form="import-template"] [name="name"]', 'from-node')
  check(!(await exists('form[data-form="import-template"] [name="includeProtected"]') && await js(`document.querySelector('form[data-form="import-template"] [name="includeProtected"]').checked`)), 'importing leaves the machine\'s hooks and status line out by default')
  await click('form[data-form="import-template"] button[type="submit"]')
  await waitFor(`[...document.querySelectorAll('.tpl-row')].some((el) => el.textContent.includes('from-node'))`, 'the imported template to be listed')
  check(await js(`[...document.querySelectorAll('.tpl-row')].find((el) => el.textContent.includes('from-node')).textContent.includes('未填密钥')`), 'an imported template has no key yet')
  check(await js(`!JSON.stringify([...document.querySelectorAll('form[data-form="template"] textarea')].map((el) => el.value)).includes('hooks')`), 'the imported template carries no hooks')

  await clickText('.tpl-row', 'fresh')
  await click('[data-act="ask-delete-template"]')
  await click('[data-act="confirm-modal"]')
  await waitFor(`![...document.querySelectorAll('.tpl-row')].some((el) => el.textContent.includes('fresh'))`, 'the template to be deleted')

  await clickText('.tpl-row', 'minimax-scale')
  check(await js(`[...document.querySelectorAll('[data-ref="tpl-slots-hint"] .form-hint')].some((el) => el.textContent.includes('没有 Opus 档'))`), 'a template with no Opus name is warned about')

  await clickText('.tpl-row', 'kimi')
  check((await js(`document.querySelector('form[data-form="template"] [name="opus"]').value`)) === 'k3.1-pro[1m]', 'the editor shows what the Opus name runs')
  await type('form[data-form="template"] [name="sonnet"]', 'k3-alt[1m]')
  check(
    (await js(`JSON.parse(document.querySelector('form[data-form="template"] [name="json"]').value).env.ANTHROPIC_DEFAULT_SONNET_MODEL`)) === 'k3-alt[1m]',
    'typing a name writes it into the JSON'
  )
  await type('form[data-form="template"] [name="baseUrl"]', 'https://new.example.com/api')
  check(await js(`document.querySelector('form[data-form="template"] [name="json"]').value.includes('https://new.example.com/api')`), 'typing the Base URL writes it into the JSON')
  await type('form[data-form="template"] [name="json"]', '{ not json')
  check(await exists('.field-error'), 'broken JSON is reported')
  await type('form[data-form="template"] [name="json"]', '{"env":{"ANTHROPIC_BASE_URL":"https://new.example.com/api","ANTHROPIC_API_KEY":"{{SECRET}}"},"model":"k2"}')
  check((await js(`document.querySelector('form[data-form="template"] [name="opus"]').value`)) === '', 'a name removed in the JSON leaves the field above it')
  check((await js(`document.querySelector('form[data-form="template"] [name="model"]').value`)) === 'k2', 'the model typed in the JSON fills the field above it')
  check(await js(`[...document.querySelectorAll('[data-ref="tpl-slots-hint"] .form-hint')].some((el) => el.textContent.includes('没有 Opus 档'))`), 'and the editor says the Opus name is missing')
  await click('form[data-form="template"] [data-act="slot-from-model"]')
  check((await js(`document.querySelector('form[data-form="template"] [name="opus"]').value`)) === 'k2', 'one click makes the default model the same as the model')
  await type('form[data-form="template"] [name="secret"]', 'sk-typed-in-the-form')
  await sleep(200)
  await shot('07-template')
  await click('form[data-form="template"] [data-submit="save"]')
  await waitFor(`[...document.querySelectorAll('.tpl-row')].some((el) => el.textContent.includes('k2'))`, 'the saved template to show its new model')

  // ---- templates: the holding shelf -------------------------------------------------------------------------
  // One template is shelved from the start. The shelf is folded, so it takes no room.
  check((await js(`document.querySelector('.shelf-head').getAttribute('aria-expanded')`)) === 'false', 'the holding shelf starts folded')
  check((await js(`Math.round(document.querySelector('.shelf .fold').getBoundingClientRect().height)`)) === 0, 'and takes no room')
  check(await js(`![...document.querySelectorAll('[data-ref="list"] > .tpl-row')].some((el) => el.textContent.includes('retired'))`), 'a shelved template is not among those in use')
  check((await js(`document.querySelector('.shelf-count').textContent`)) === '1', 'the shelf counts it')
  await js(`document.querySelector('.shelf').scrollIntoView({ block: 'center' })`)
  await sleep(300)
  await shot('07b-shelf')
  await click('.shelf-head')
  await sleep(400)
  check(
    await js(`[...document.querySelectorAll('[data-ref="shelf-list"] .tpl-row')].some((el) => el.textContent.includes('retired') && el.textContent.includes('已暂存'))`),
    'opening the shelf shows it, marked as shelved'
  )
  await shot('07c-shelf-open')

  // Its editor says it is shelved, and takes it back into use from there.
  await clickText('[data-ref="shelf-list"] .tpl-row', 'retired')
  check(await exists('.shelf-note'), 'the editor of a shelved template says so')
  await click('.shelf-note [data-act="unshelve-template"]')
  await waitFor(`[...document.querySelectorAll('[data-ref="list"] > .tpl-row')].some((el) => el.textContent.includes('retired'))`, 'the template to come back into use')
  check(!(await exists('.shelf-note')), 'and the note goes once it is back in use')
  check(!(await exists('.shelf-head')), 'with nothing shelved the shelf is not shown')

  // Back to the shelf from its row; then a template that nodes are on.
  await click('[data-act="shelve-template"][data-name="retired"]')
  await waitFor(`!!document.querySelector('[data-act="unshelve-template"][data-name="retired"]')`, 'the template to go back to the shelf')
  await click('[data-act="shelve-template"][data-name="minimax-scale"]')
  await waitFor(`!!document.querySelector('[data-act="unshelve-template"][data-name="minimax-scale"]')`, 'a template that nodes are on to be shelved')
  check((await js(`document.querySelector('.shelf-count').textContent`)) === '2', 'the shelf counts both')
  check(
    await js(`[...document.querySelectorAll('[data-ref="shelf-list"] .tpl-row')].find((el) => el.textContent.includes('minimax-scale')).textContent.includes('台还在用')`),
    'and says how many nodes still run a shelved one'
  )

  // The overview keeps a shelved template on its chart while nodes are on it; one nobody runs is left off.
  await clickText('.tab', '总览')
  await waitFor(`document.querySelectorAll('.node-row').length >= 6`, 'the overview')
  check(
    await js(`[...document.querySelectorAll('.legend-chip.is-shelved')].some((el) => el.textContent.includes('minimax-scale') && el.textContent.includes('暂存'))`),
    'the overview keeps a shelved template on the chart while nodes are on it, and marks it'
  )
  check(await js(`[...document.querySelectorAll('.group')].some((el) => el.querySelector('.group-name .badge')?.textContent === '已暂存')`), 'its group says so too')
  check(await js(`[...document.querySelectorAll('.legend-chip')].every((el) => !el.textContent.includes('retired'))`), 'a shelved template nobody runs is left off the chart')
  await sleep(500)
  await shot('01b-shelved')

  // The switch tab offers only templates in use.
  await clickText('.tab', '切换')
  check(await js(`[...document.querySelectorAll('.tpl-card')].every((el) => !el.textContent.includes('minimax-scale'))`), 'the switch tab no longer offers it')
  check((await count('.tpl-card')) === 4, 'and lists the four still in use')

  await clickText('.tab', '模板')
  await click('[data-act="unshelve-template"][data-name="minimax-scale"]')
  await waitFor(`[...document.querySelectorAll('[data-ref="list"] > .tpl-row')].some((el) => el.textContent.includes('minimax-scale'))`, 'the template to come back into use')
  check((await js(`document.querySelector('.shelf-count').textContent`)) === '1', 'only the first one is left in the shelf')
  await click('.shelf-head')
  await sleep(350)
  check((await js(`document.querySelector('.shelf-head').getAttribute('aria-expanded')`)) === 'false', 'the shelf folds again')

  // ---- backups ----------------------------------------------------------------------------
  await clickText('.tab', '备份')
  await type('[data-change="backups-node"]', 'erp-box')
  await click('[data-act="load-backups"]')
  await waitFor(`document.querySelectorAll('.bak-row').length >= 1`, 'the backups of the switched node')
  await click('.bak-row')
  check(await exists('.bak-row.is-selected'), 'a backup can be selected')
  await click('[data-act="restore-backup"]')
  check(await exists('.modal [data-act="confirm-modal"]'), 'restoring asks first')
  await sleep(300)
  await shot('08-backups')
  await click('[data-act="confirm-modal"]')
  await waitFor(`!!document.querySelector('.toast')`, 'the restore to be confirmed')

  // ---- settings ---------------------------------------------------------------------------
  await clickText('.tab', '设置')
  // The restore's own reload of the backup list may still be in flight.
  await waitFor(`!document.querySelector('[data-act="check-legacy"]').disabled`, 'the settings tab to be idle')
  await click('[data-act="check-legacy"]')
  await waitFor(`!!document.querySelector('[data-act="import-legacy"]')`, 'the standalone app to be found')
  check(!(await exists('[data-act="toggle-with-secrets"]')), 'without a key store file there is nothing to migrate keys from')
  const keep = await js(`document.querySelector('[data-act="toggle-option-preserve"]').getAttribute('aria-checked')`)
  await click('[data-act="toggle-option-preserve"]')
  await sleep(600)
  const flipped = await js(`document.querySelector('[data-act="toggle-option-preserve"]').getAttribute('aria-checked')`)
  check(flipped !== keep, `the default "keep other settings" option toggles (${keep} -> ${flipped}; banner: ${JSON.stringify(await js(`document.querySelector('.banner')?.innerText ?? ''`))})`)
  await click('[data-act="toggle-option-preserve"]')
  await type('[data-range="concurrency"]', '4')
  check((await js(`document.querySelector('[data-range="concurrency"]').parentElement.querySelector('output').textContent`)) === '4', 'a slider shows the value it is given')
  await click('[data-act="import-legacy"]')
  await waitFor(`!document.querySelector('[data-act="import-legacy"]')`, 'the import to finish')
  await sleep(300)
  await shot('09-settings')

  // ---- light, and a narrow sidebar --------------------------------------------------------
  await js(`document.documentElement.classList.add('light')`)
  await clickText('.tab', '总览')
  await sleep(500)
  await shot('10-light')
  await js(`document.documentElement.classList.remove('light')`)
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 760, deviceScaleFactor: 2, mobile: false })
  await sleep(400)
  await shot('11-narrow')
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false })

  // ---- keys, with nothing focused ----------------------------------------------------------
  await press('2')
  check((await js(`document.querySelector('.tab.is-active').textContent.trim()`)) === '切换', 'a digit opens the tab it stands for')
  await press('1')
  check((await js(`document.querySelector('.tab.is-active').textContent.trim()`)) === '总览', 'and another digit goes back')
  await press('?')
  check(await exists('.help'), '? opens the list of shortcuts')
  await press('?')
  check(!(await exists('.help')), 'and closes it')
  await press('/')
  check(await js(`document.activeElement === document.querySelector('[data-input="query"]')`), '/ puts the cursor in the search box')
  await press('1')
  check((await js(`document.querySelector('.tab.is-active').textContent.trim()`)) === '总览', 'a digit typed in a field switches nothing')

  // A toast sits under a modal, never over its buttons.
  await clickText('.tab', '切换')
  await clickText('.chip', '全选')
  await click('[data-act="open-confirm"]')
  await waitFor(`!!document.querySelector('.modal .diff')`, 'the preview of every node')
  check(
    await js(`Number(getComputedStyle(document.querySelector('.toasts')).zIndex) < Number(getComputedStyle(document.querySelector('.modal-backdrop')).zIndex)`),
    'toasts are layered under a modal'
  )
  await press('Escape')
  check(!(await exists('.modal')), 'Escape closes the modal')

  // The open tab is remembered when the panel is opened again.
  await clickText('.tab', '节点')
  await send('Page.reload')
  await waitFor(`document.querySelector('.tab.is-active')?.textContent.trim() === '节点'`, 'the tab to be remembered after a reload')

  check(problems.length === 0, `no errors in the page${problems.length ? `: ${problems.slice(0, 3).join(' | ')}` : ''}`)
} catch (error) {
  check(false, `the run stopped: ${error instanceof Error ? error.message : String(error)}`)
  for (const problem of problems.slice(0, 5)) console.log(`  page error: ${problem}`)
  try {
    await shot('99-failure')
  } catch {
    // The browser may be gone.
  }
} finally {
  ws.close()
  browser.child.kill()
  await preview.close()
  await sleep(300)
  await rm(browser.profile, { recursive: true, force: true }).catch(() => {})
}

console.log(failures.length === 0 ? '\nall checks passed' : `\n${failures.length} check(s) failed`)
process.exit(failures.length === 0 ? 0 : 1)
