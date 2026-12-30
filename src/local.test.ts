// The local node's four actions, on temporary home directories, checked against the Python
// script the remote nodes run: the two must read and write the same files the same way.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'

// orca/testing types `test` without its context; node's own passes one, which carries `skip`.
const test = plainTest as unknown as (name: string, fn: (t: TestContext) => unknown) => Promise<void>
import { assert, test as plainTest } from 'orca/testing'
import { localApply, localListBackups, localRestore, localShow, localVerify, runLocal } from './local.ts'
import { buildSource, parseOutput, type Payload, type RawShow } from './remote.ts'

const TEMPLATE = {
  env: {
    ANTHROPIC_BASE_URL: 'https://new.example.com/api',
    ANTHROPIC_API_KEY: 'sk-new-key-0123456789abcdefghij',
    ANTHROPIC_MODEL: 'mm',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 1
  },
  model: 'new',
  effortLevel: 'high',
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] }
}

async function freshHome(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'claude-switch-'))
}

async function seed(root: string, settings: unknown, claudeJson: unknown): Promise<void> {
  await mkdir(path.join(root, '.claude'), { recursive: true })
  await writeFile(path.join(root, '.claude', 'settings.json'), JSON.stringify(settings, null, 2) + '\n', 'utf8')
  await writeFile(path.join(root, '.claude.json'), JSON.stringify(claudeJson, null, 2) + '\n', 'utf8')
}

const readJson = async (file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>

const OWN_SECTIONS = {
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node-hook' }] }] },
  statusLine: { type: 'command', command: 'node-status' }
}

const OLD = {
  settings: {
    env: { ANTHROPIC_BASE_URL: 'https://old', ANTHROPIC_AUTH_TOKEN: 'old-token', MY_VAR: 'keep' },
    model: 'old',
    statusLine: { type: 'command', command: 'x' }
  },
  claudeJson: {
    projects: { '/work': { history: [1, 2] } },
    customApiKeyResponses: { approved: ['old-token'], rejected: ['0123456789abcdefghij', 'other'] }
  }
}

test('show reports a config without ever returning the key', async () => {
  const root = await freshHome()
  try {
    const empty = await localShow(root)
    assert.equal(empty.exists, false)
    assert.equal(empty.credential, '未配置')
    assert.equal(empty.base_url, '')
    assert.equal(empty.credential_hash, '')

    await seed(root, { env: { ANTHROPIC_BASE_URL: 'https://x', ANTHROPIC_API_KEY: 'sk-very-secret-value-1234' }, model: 'm' }, {})
    const shown = await localShow(root)
    assert.equal(shown.credential, 'API Key（已隐藏）')
    assert.equal(shown.credential_type, 'ANTHROPIC_API_KEY')
    assert.equal(shown.base_url, 'https://x')
    assert.equal(shown.model, 'm')
    assert.deepEqual((shown.settings.env as Record<string, string>).ANTHROPIC_API_KEY, '{{SECRET}}')
    assert.ok(!JSON.stringify(shown).includes('sk-very-secret-value-1234'))
    assert.equal(shown.api_key_approved, false)
    // A digest of the key, so templates that differ only by their key can be told apart.
    assert.equal(shown.credential_hash, createHash('sha256').update('sk-very-secret-value-1234').digest('hex'))

    // Claude Code lets ANTHROPIC_MODEL win over the "model" key: that is the model reported.
    await seed(root, { env: { ANTHROPIC_BASE_URL: 'https://x', ANTHROPIC_AUTH_TOKEN: 'tok', ANTHROPIC_MODEL: 'MiniMax-M4[1m]' }, model: 'haiku' }, {})
    assert.equal((await localShow(root)).model, 'MiniMax-M4[1m]')
    // What the names Opus, Sonnet and Haiku resolve to, printed as text whatever they were.
    await seed(
      root,
      {
        env: {
          ANTHROPIC_BASE_URL: 'https://x',
          ANTHROPIC_AUTH_TOKEN: 'tok',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'MiniMax-M3.1-Flash[1m]',
          ANTHROPIC_DEFAULT_SONNET_MODEL: 7,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: false
        },
        model: 'haiku'
      },
      {}
    )
    const slotted = await localShow(root)
    assert.deepEqual([slotted.opus_model, slotted.sonnet_model, slotted.haiku_model], ['MiniMax-M3.1-Flash[1m]', '7', 'false'])
    assert.equal(empty.opus_model, '')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('apply keeps unrelated settings, replaces the managed ones, and leaves .claude.json alone', async () => {
  const root = await freshHome()
  try {
    await seed(root, OLD.settings, OLD.claudeJson)
    const result = await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true })
    assert.equal(result.base_url, 'https://new.example.com/api')
    assert.equal(result.model, 'new')
    assert.ok(result.settings_backup?.endsWith('.bak'))
    // .claude.json is not written, so it has no backup.
    assert.equal(result.claude_json_backup, null)

    const settings = await readJson(path.join(root, '.claude', 'settings.json'))
    assert.deepEqual(settings, {
      env: {
        MY_VAR: 'keep',
        ANTHROPIC_BASE_URL: 'https://new.example.com/api',
        ANTHROPIC_API_KEY: 'sk-new-key-0123456789abcdefghij',
        ANTHROPIC_MODEL: 'mm',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 1
      },
      statusLine: { type: 'command', command: 'x' },
      model: 'new',
      effortLevel: 'high',
      hooks: TEMPLATE.hooks
    })
    // Claude Code's own file is untouched: its onboarding flag and its record of approved
    // keys are its consent, and it asks about the new key itself.
    assert.deepEqual(await readJson(path.join(root, '.claude.json')), OLD.claudeJson)
    assert.deepEqual((await readdir(root)).filter((name) => name.endsWith('.bak')), [])
    const shown = await localShow(root)
    assert.equal(shown.api_key_approved, false)
    assert.equal(shown.api_key_rejected, true)
    assert.equal(shown.onboarding, false)
    assert.equal(shown.effort_level, 'high')
    assert.equal(shown.hooks_present, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('apply approves the key and marks onboarding done only when asked', async () => {
  const root = await freshHome()
  try {
    await seed(root, OLD.settings, OLD.claudeJson)
    const result = await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, approve_claude_json: true })
    assert.ok(result.claude_json_backup?.endsWith('.bak'))
    const claudeJson = await readJson(path.join(root, '.claude.json'))
    assert.deepEqual(claudeJson, {
      projects: { '/work': { history: [1, 2] } },
      // The approval record is the last 20 characters of the key; the same suffix leaves `rejected`.
      customApiKeyResponses: { approved: ['old-token', '0123456789abcdefghij'], rejected: ['other'] },
      penguinModeOrgEnabled: true,
      hasCompletedOnboarding: true
    })
    const shown = await localShow(root)
    assert.equal(shown.api_key_approved, true)
    assert.equal(shown.api_key_rejected, false)
    assert.equal(shown.onboarding, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('apply without preserve replaces the whole file', async () => {
  const root = await freshHome()
  try {
    await seed(root, OLD.settings, OLD.claudeJson)
    await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: false })
    const settings = await readJson(path.join(root, '.claude', 'settings.json'))
    assert.deepEqual(settings, TEMPLATE)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a switch leaves the sections it is told to leave alone', async () => {
  const root = await freshHome()
  try {
    const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'node-hook' }] }] }
    const statusLine = { type: 'command', command: 'node-status' }
    await seed(root, { ...OLD.settings, hooks, statusLine }, OLD.claudeJson)
    await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, skip_top_level: ['hooks', 'statusLine'] })
    let settings = await readJson(path.join(root, '.claude', 'settings.json'))
    assert.deepEqual(settings.hooks, hooks)
    assert.deepEqual(settings.statusLine, statusLine)
    assert.equal(settings.model, 'new')

    // Asked for: the template's own replace the node's.
    await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, skip_top_level: ['statusLine'] })
    settings = await readJson(path.join(root, '.claude', 'settings.json'))
    assert.deepEqual(settings.hooks, TEMPLATE.hooks)
    assert.deepEqual(settings.statusLine, statusLine)

    // Without the list, the template's hooks are written; a status line it does not have stays.
    await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true })
    settings = await readJson(path.join(root, '.claude', 'settings.json'))
    assert.deepEqual(settings.hooks, TEMPLATE.hooks)
    assert.deepEqual(settings.statusLine, statusLine)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a failed switch leaves nothing half-applied', async () => {
  const root = await freshHome()
  try {
    // When .claude.json is going to be written, an unreadable one is found before settings.json is.
    await seed(root, OLD.settings, OLD.claudeJson)
    await writeFile(path.join(root, '.claude.json'), '{ not json', 'utf8')
    await assert.rejects(
      () => localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, approve_claude_json: true }),
      /不是有效的 JSON/
    )
    assert.deepEqual(await readJson(path.join(root, '.claude', 'settings.json')), OLD.settings)
    assert.deepEqual((await readdir(path.join(root, '.claude'))).filter((name) => name.endsWith('.bak')), [])

    // A .claude.json whose key-approval record is the wrong shape is refused the same way.
    await writeFile(path.join(root, '.claude.json'), JSON.stringify({ customApiKeyResponses: { approved: 'no' } }), 'utf8')
    await assert.rejects(
      () => localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, approve_claude_json: true }),
      /customApiKeyResponses/
    )
    assert.deepEqual(await readJson(path.join(root, '.claude', 'settings.json')), OLD.settings)

    // Without the approval the file is not read at all: a broken one does not block a switch.
    await writeFile(path.join(root, '.claude.json'), '{ not json', 'utf8')
    const plain = await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true })
    assert.equal(plain.claude_json_backup, null)
    assert.equal((await readJson(path.join(root, '.claude', 'settings.json'))).model, 'new')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('every write is backed up first, and restore rolls it back', async () => {
  const root = await freshHome()
  try {
    await seed(root, OLD.settings, OLD.claudeJson)
    const first = await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, approve_claude_json: true })
    const second = await localApply({ action: 'apply', root, settings: { ...TEMPLATE, model: 'newer' }, preserve_remote: true, approve_claude_json: true })

    const listed = await localListBackups(root)
    assert.equal(listed.backups.length, 4)
    assert.deepEqual(listed.backups.map((item) => item.kind).sort(), ['claude_json', 'claude_json', 'settings', 'settings'])
    assert.ok(listed.backups.every((item) => item.size > 0 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(item.mtime)))

    // The second switch's backups are the state the first one left: 'new', not the original.
    const restored = await localRestore({
      action: 'restore',
      root,
      settings_backup: path.basename(second.settings_backup!),
      claude_json_backup: path.basename(second.claude_json_backup!)
    })
    assert.deepEqual(restored.restored, ['settings.json', '.claude.json'])
    assert.equal(restored.previous_backups.length, 2)
    assert.equal(restored.model, 'new')
    assert.deepEqual((await readJson(path.join(root, '.claude', 'settings.json'))).model, 'new')
    assert.deepEqual((await readJson(path.join(root, '.claude.json'))).projects, OLD.claudeJson.projects)
    // The first switch's backups (the original config) are still there to go back to.
    assert.ok((await readdir(path.join(root, '.claude'))).includes(path.basename(first.settings_backup!)))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('restore takes only backups of the file it is asked to restore', async () => {
  const root = await freshHome()
  try {
    await seed(root, OLD.settings, OLD.claudeJson)
    const applied = await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, approve_claude_json: true })
    const settingsBackup = path.basename(applied.settings_backup!)
    const attempt = (settingsBackup?: string, claudeJsonBackup?: string): Promise<unknown> =>
      localRestore({ action: 'restore', root, settings_backup: settingsBackup, claude_json_backup: claudeJsonBackup })
    await assert.rejects(() => attempt(), /至少选择一个/)
    await assert.rejects(() => attempt('../settings.json'), /文件名无效/)
    await assert.rejects(() => attempt('.claude.json.20260101-000000.bak'), /不属于目标配置文件/)
    await assert.rejects(() => attempt('settings.json.20260101-000000.bak'), /不存在/)
    // A .claude.json backup cannot be restored as settings.json, and the other way round.
    await assert.rejects(() => attempt(path.basename(applied.claude_json_backup!)), /不属于/)
    await assert.rejects(() => attempt(undefined, settingsBackup), /不属于/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('apply writes through a linked config folder', async (t) => {
  const root = await freshHome()
  try {
    await mkdir(path.join(root, 'real-claude'), { recursive: true })
    await writeFile(path.join(root, 'real-claude', 'settings.json'), JSON.stringify(OLD.settings), 'utf8')
    try {
      // A junction needs no special rights on Windows; elsewhere a directory symlink does the same.
      await symlink(path.join(root, 'real-claude'), path.join(root, '.claude'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      t.skip('this machine cannot link directories')
      return
    }
    await localApply({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true })
    const through = await readJson(path.join(root, 'real-claude', 'settings.json'))
    assert.equal(through.model, 'new')
    const shown = await localShow(root)
    assert.ok(shown.path.endsWith(path.join('real-claude', 'settings.json')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the provider check sends one minimal request, and reads the answer', async () => {
  const seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
  let status = 200
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      seen.push({ url: request.url ?? '', headers: request.headers as Record<string, string>, body: JSON.parse(body) as Record<string, unknown> })
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(status === 200 ? '{"id":"msg"}' : '{"error":{"message":"invalid api key"}}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}`
  try {
    const token = await localVerify({ action: 'verify', base_url: `${base}/`, credential_key: 'ANTHROPIC_AUTH_TOKEN', credential: 'tok', model: 'MiniMax-M4[1m]' })
    assert.deepEqual(token, { ok: true, status: 200, detail: '' })
    assert.equal(seen[0]!.url, '/v1/messages')
    assert.equal(seen[0]!.headers.authorization, 'Bearer tok')
    assert.equal(seen[0]!.headers['anthropic-version'], '2023-06-01')
    // The [1m] suffix is Claude Code's own convention: the provider is asked for the plain name.
    assert.deepEqual(seen[0]!.body, { model: 'MiniMax-M4', max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] })

    status = 401
    const refused = await localVerify({ action: 'verify', base_url: base, credential_key: 'ANTHROPIC_API_KEY', credential: 'sk-x', model: 'k' })
    assert.equal(refused.ok, false)
    assert.equal(refused.status, 401)
    assert.match(refused.detail, /invalid api key/)
    assert.equal(seen[1]!.headers['x-api-key'], 'sk-x')

    // A provider that cannot be reached is an answer too, not a crash.
    const unreachable = await localVerify({ action: 'verify', base_url: 'http://127.0.0.1:1', credential_key: 'ANTHROPIC_API_KEY', credential: 'sk-x', model: 'k' })
    assert.equal(unreachable.ok, false)
    assert.equal(unreachable.status, 0)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

// ---- the same script the remote nodes run ------------------------------------------------------

function pythonCommand(): string[] | null {
  for (const candidate of [['python3'], ['python'], ['py', '-3']]) {
    const probe = spawnSync(candidate[0]!, [...candidate.slice(1), '-c', 'pass'], { stdio: 'ignore' })
    if (probe.status === 0) return candidate
  }
  return null
}

function runPython(command: string[], payload: Payload): unknown {
  const result = spawnSync(command[0]!, [...command.slice(1), '-'], {
    input: buildSource(payload),
    encoding: 'utf8',
    timeout: 30_000
  })
  return parseOutput(result.stdout ?? '', result.stderr ?? '', result.status, 'python')
}

/** Paths as they are on this machine, with a backup's timestamp taken out. */
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = key === 'mtime' ? '<time>' : normalize(item)
    return out
  }
  if (typeof value === 'string') {
    return value
      .replace(/\.\d{8}-\d{6}(-\d+)?\.bak/g, '.<stamp>.bak')
      .replace(/^[A-Za-z]:[\\/]/, (drive) => drive.toLowerCase())
  }
  return value
}

async function snapshot(root: string): Promise<[string, string][]> {
  const entries: [string, string][] = []
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${item.name}` : item.name
      if (item.isDirectory()) await walk(path.join(dir, item.name), rel)
      else entries.push([rel, (await readFile(path.join(dir, item.name), 'utf8')).replace(/\r\n/g, '\n')])
    }
  }
  await walk(root, '')
  // Two backups of one file in the same second collapse to one name, so the content orders them
  // too: the order the directory happens to list them in must not decide the comparison.
  return entries
    .map(([name, content]) => [normalize(name) as string, content] as [string, string])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
}

/** One run through every action, on a home directory prepared by the caller. */
async function scenario(run: (payload: Payload) => Promise<unknown>, root: string): Promise<{ results: unknown[]; files: [string, string][] }> {
  const results: unknown[] = []
  const step = async (payload: Payload): Promise<Record<string, unknown>> => {
    // Kept as it is: the next steps use the real backup names.
    const result = (await run(payload)) as Record<string, unknown>
    results.push(result)
    return result
  }
  await step({ action: 'show', root })
  await seed(root, OLD.settings, OLD.claudeJson)
  await step({ action: 'show', root })
  // The default switch writes settings.json only; .claude.json is left as it was.
  await step({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true })
  await step({ action: 'show', root })
  await step({ action: 'list_backups', root })
  // Asked for: .claude.json is written too, so both files have a backup to restore.
  const overwritten = await step({
    action: 'apply',
    root,
    settings: { env: { ANTHROPIC_BASE_URL: 'https://other' }, model: 'o' },
    preserve_remote: false,
    approve_claude_json: true
  })
  await step({ action: 'show', root })
  await step({
    action: 'restore',
    root,
    settings_backup: path.basename(String(overwritten.settings_backup)),
    claude_json_backup: path.basename(String(overwritten.claude_json_backup))
  })
  await step({ action: 'show', root })
  // The node gets hooks and a status line of its own; the next switch is told to leave them.
  const file = path.join(root, '.claude', 'settings.json')
  const current = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  await writeFile(file, JSON.stringify({ ...current, ...OWN_SECTIONS }, null, 2) + '\n', 'utf8')
  await step({ action: 'apply', root, settings: TEMPLATE, preserve_remote: true, skip_top_level: ['hooks', 'statusLine'] })
  await step({ action: 'show', root })
  return { results, files: await snapshot(root) }
}

test('the Node and Python implementations agree on every action', async (t) => {
  const command = pythonCommand()
  if (!command) {
    t.skip('no python on this machine to run src/remote.py')
    return
  }
  // What each name resolves to, with values that are not all strings.
  const namedRoot = await freshHome()
  try {
    await seed(
      namedRoot,
      {
        env: {
          ANTHROPIC_BASE_URL: 'https://x',
          ANTHROPIC_AUTH_TOKEN: 'tok',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'MiniMax-M3.1-Flash[1m]',
          ANTHROPIC_DEFAULT_SONNET_MODEL: 7,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: false,
          ANTHROPIC_DEFAULT_FABLE_MODEL: 1.5
        },
        model: 'haiku'
      },
      {}
    )
    const viaNode = await runLocal({ action: 'show', root: namedRoot })
    const viaPython = runPython(command, { action: 'show', root: namedRoot }) as Record<string, unknown>
    assert.equal(viaPython.opus_model, (viaNode as Record<string, unknown>).opus_model)
    assert.equal(viaPython.sonnet_model, '7')
    assert.equal(viaPython.haiku_model, 'false')
  } finally {
    await rm(namedRoot, { recursive: true, force: true })
  }
  // The provider check, against a stand-in provider: it accepts the first two requests (one
  // from each implementation) and refuses the next two.
  const server = createServer((_request, response) => {
    const accepted = seenPython < 2
    response.writeHead(accepted ? 200 : 403, { 'content-type': 'application/json' })
    response.end(accepted ? '{"id":"msg"}' : '{"error":"forbidden"}')
    seenPython += 1
  })
  let seenPython = 0
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const check = { action: 'verify' as const, base_url: base, credential_key: 'ANTHROPIC_AUTH_TOKEN', credential: 'tok', model: 'glm-5.3[1m]' }
  // The server runs in this process, so the script has to run beside it, not block it.
  const runPythonAsync = (payload: Payload): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const child = spawn(command[0]!, [...command.slice(1), '-'], { stdio: ['pipe', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')))
      child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')))
      child.on('error', reject)
      child.on('close', (code) => {
        try {
          resolve(parseOutput(out, err, code, 'python'))
        } catch (error) {
          reject(error)
        }
      })
      child.stdin.end(buildSource(payload))
    })
  assert.deepEqual(await localVerify(check), await runPythonAsync(check))
  assert.deepEqual(await localVerify(check), await runPythonAsync(check))
  await new Promise<void>((resolve) => server.close(() => resolve()))
  assert.equal(seenPython, 4)
  const nodeRoot = await freshHome()
  const pythonRoot = await freshHome()
  try {
    const viaNode = await scenario((payload) => runLocal(payload), nodeRoot)
    const viaPython = await scenario(async (payload) => runPython(command, payload), pythonRoot)
    const strip = (results: unknown[]): unknown[] =>
      results.map((result) => {
        const copy = { ...(normalize(result) as Record<string, unknown>) }
        // hostname and user are whoever runs the test; the paths differ by the temporary root.
        delete copy.hostname
        delete copy.user
        for (const key of ['path', 'settings_path', 'claude_json_path']) {
          if (typeof copy[key] === 'string') copy[key] = path.basename(copy[key] as string)
        }
        for (const key of ['settings_backup', 'claude_json_backup']) {
          if (typeof copy[key] === 'string') copy[key] = path.basename(copy[key] as string)
        }
        if (Array.isArray(copy.previous_backups)) copy.previous_backups = (copy.previous_backups as string[]).map((p) => path.basename(p))
        if (Array.isArray(copy.backups)) {
          copy.backups = (copy.backups as Record<string, string>[]).map((item) => ({ ...item, path: path.basename(item.path!) }))
        }
        return copy
      })
    assert.deepEqual(strip(viaPython.results), strip(viaNode.results))
    assert.deepEqual(viaPython.files, viaNode.files)
    // And the last action's show really was the restored one, in both.
    const last = viaNode.results[viaNode.results.length - 1] as RawShow
    // The template sets ANTHROPIC_MODEL as well as the model key: env is the one in effect.
    assert.equal(last.model, 'mm')
    assert.equal(last.base_url, 'https://new.example.com/api')
    // The last switch was told to leave these alone: the node kept its own, not the template's.
    assert.equal(last.hooks_present, true)
    const final = JSON.parse(viaNode.files.find(([name]) => name === '.claude/settings.json')![1]) as Record<string, unknown>
    assert.deepEqual(final.hooks, OWN_SECTIONS.hooks)
    assert.deepEqual(final.statusLine, OWN_SECTIONS.statusLine)
  } finally {
    await rm(nodeRoot, { recursive: true, force: true })
    await rm(pythonRoot, { recursive: true, force: true })
  }
})
