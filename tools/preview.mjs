// A stand-in Orca for looking at the panel without Orca: it serves src/panel in a browser and
// runs the real worker (src/worker.ts) on fixture data behind it. Development only; nothing here
// is loaded by the plugin itself.
//
//   node tools/preview.mjs            # then open the printed URL
//   node tools/ui-check.mjs           # drives it in headless Edge and saves screenshots
//
// The page talks to the worker through a small shim that speaks the same shape as window.orca:
// plugin.request goes to POST /__request, and what the worker posts goes out on /__events.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import { emptyConfig } from '../src/model.ts'
import { createActivate } from '../src/worker.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = path.resolve(here, '..', 'src')

const NODES = [
  { name: 'erp-box', host: '10.0.0.35', user: 'erp', port: 22, identityFile: '~/.ssh/id_ed25519', remoteHome: '' },
  { name: 'build-box', host: '10.0.0.18', user: 'dev', port: 22, identityFile: '~/.ssh/id_ed25519', remoteHome: '' },
  { name: 'asset-box', host: '10.0.0.47', user: 'asset', port: 22, identityFile: '', remoteHome: '' },
  { name: 'after-sales-box', host: '10.0.0.41', user: 'gpu', port: 22, identityFile: '', remoteHome: '' },
  { name: 'gpu-box', host: '10.0.0.53', user: 'gpu', port: 22, identityFile: '', remoteHome: '' }
]

const PROFILES = {
  kimi: {
    credentialKey: 'ANTHROPIC_API_KEY',
    settings: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding/',
        ANTHROPIC_API_KEY: '{{SECRET}}',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'k3.1-pro-highspeed',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'k3.1-pro[1m]',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'k3[1m]',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'kimi-for-coding',
        CLAUDE_CODE_SUBAGENT_MODEL: 'k3.1-pro[1m]',
        CLAUDE_CODE_EFFORT_LEVEL: 'high',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1048576',
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1048576'
      },
      model: 'k3.1-pro[1m]'
    }
  },
  glm: {
    credentialKey: 'ANTHROPIC_AUTH_TOKEN',
    settings: {
      env: {
        ANTHROPIC_AUTH_TOKEN: '{{SECRET}}',
        ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4[1m]',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash[1m]',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3[1m]',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 1,
        API_TIMEOUT_MS: '3000000'
      },
      model: 'opus',
      effortLevel: 'xhigh',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo stopped' }] }] },
      statusLine: { type: 'command', command: 'echo status' }
    }
  },
  'minimax-scale': {
    credentialKey: 'ANTHROPIC_AUTH_TOKEN',
    settings: {
      env: { ANTHROPIC_AUTH_TOKEN: '{{SECRET}}', ANTHROPIC_BASE_URL: 'https://api.minimax.cn/anthropic' },
      model: 'MiniMax-M4[1m]'
    }
  }
}

// A second account at the same provider: the same settings as glm, another key. Nodes report
// a digest of their key, which is the only way to tell the two apart.
PROFILES['glm-spare'] = { ...PROFILES.glm, settings: structuredClone(PROFILES.glm.settings) }

// An account not paid for this month: kept in the holding shelf, so it is offered nowhere a
// switch starts until it is taken back out on the templates tab.
PROFILES.retired = {
  credentialKey: 'ANTHROPIC_AUTH_TOKEN',
  settings: {
    env: {
      ANTHROPIC_AUTH_TOKEN: '{{SECRET}}',
      ANTHROPIC_BASE_URL: 'https://retired.example.com/anthropic',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'old-pro[1m]',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'old[1m]'
    },
    model: 'old[1m]'
  },
  shelved: true
}

const digest = (value) => createHash('sha256').update(String(value)).digest('hex')

/** What each node has now; a switch rewrites it, so the next read shows the result. */
function initialNodes() {
  const minimax = (hostname, user) => ({
    exists: true,
    hostname,
    user,
    base_url: 'https://api.minimax.cn/anthropic',
    // As a real node reports it: ANTHROPIC_MODEL wins over the "model": "haiku" these were given.
    model: 'MiniMax-M4[1m]',
    credential: 'Auth Token（已隐藏）',
    credential_type: 'ANTHROPIC_AUTH_TOKEN',
    credential_hash: digest('tok-fixture-minimax'),
    effort_level: '',
    opus_model: '',
    sonnet_model: '',
    haiku_model: 'DeepSeek-Flash[1m]',
    context: '',
    hooks_present: true,
    env_keys: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_MODEL'],
    onboarding: true,
    api_key_approved: false,
    api_key_rejected: false,
    claude_json_size: 8929,
    settings: {
      env: {
        ANTHROPIC_AUTH_TOKEN: '{{SECRET}}',
        ANTHROPIC_BASE_URL: 'https://api.minimax.cn/anthropic',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'DeepSeek-Flash[1m]',
        ANTHROPIC_MODEL: 'MiniMax-M4[1m]',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000'
      },
      model: 'haiku',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] },
      statusLine: { type: 'command', command: 'echo status' }
    }
  })
  const glm = (hostname, user, model) => ({
    exists: true,
    hostname,
    user,
    base_url: 'https://open.bigmodel.cn/api/anthropic',
    model,
    credential: 'Auth Token（已隐藏）',
    credential_type: 'ANTHROPIC_AUTH_TOKEN',
    credential_hash: digest('tok-fixture-glm'),
    effort_level: 'xhigh',
    opus_model: 'glm-5.4[1m]',
    sonnet_model: 'glm-5.3[1m]',
    haiku_model: 'glm-5.3-flash[1m]',
    context: '',
    hooks_present: true,
    env_keys: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL'],
    onboarding: true,
    api_key_approved: false,
    api_key_rejected: false,
    claude_json_size: 3201,
    settings: {
      env: {
        ANTHROPIC_AUTH_TOKEN: '{{SECRET}}',
        ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash[1m]',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4[1m]',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3[1m]',
        API_TIMEOUT_MS: '3000000'
      },
      model,
      effortLevel: 'xhigh'
    }
  })
  return {
    本机: minimax('this-pc', 'me'),
    'erp-box': minimax('erp-VMware', 'erp'),
    'asset-box': minimax('asset-host', 'asset'),
    'after-sales-box': glm('alias-host', 'gpu', 'opus'),
    'gpu-box': glm('gpu-stack', 'gpu', 'sonnet'),
    'build-box': {
      exists: false,
      hostname: 'build-box',
      user: 'dev',
      base_url: '',
      model: '',
      credential: '未配置',
      credential_hash: '',
      credential_type: '',
      effort_level: '',
      opus_model: '',
      sonnet_model: '',
      haiku_model: '',
      context: '',
      hooks_present: false,
      env_keys: [],
      onboarding: false,
      api_key_approved: false,
      api_key_rejected: false,
      claude_json_size: 0,
      settings: {}
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function startPreview({ port = 0 } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-switch-preview-'))
  await writeFile(
    path.join(dir, 'config'),
    'Host alias-box\n  HostName 10.0.0.41\n  User gpu\nHost 10.0.0.237\n  HostName 10.0.0.237\n  User dev\nHost ci-box\n  HostName 10.1.1.1\n  User dev\n',
    'utf8'
  )
  const legacy = path.join(dir, 'legacy')
  await mkdir(legacy, { recursive: true })
  await writeFile(
    path.join(legacy, 'config.json'),
    JSON.stringify({
      version: 3,
      servers: [{ name: 'build-box', host: '10.0.0.18', user: 'dev', port: 22, identity_file: '~/.ssh/k', remote_home: '' }],
      profiles: { kimi: { credential_key: 'ANTHROPIC_API_KEY', settings: PROFILES.kimi.settings } }
    }),
    'utf8'
  )

  let config = { ...emptyConfig(), nodes: structuredClone(NODES), profiles: structuredClone(PROFILES) }
  const secrets = {
    kimi: 'sk-fixture-kimi',
    glm: 'tok-fixture-glm',
    'glm-spare': 'tok-fixture-glm-spare',
    'minimax-scale': 'tok-fixture-minimax',
    retired: 'tok-fixture-retired'
  }
  let nodes = initialNodes()
  const backups = new Map()
  let backupCounter = 0

  const store = {
    load: async () => structuredClone(config),
    save: async (next) => {
      config = structuredClone(next)
    },
    secret: async (name) => secrets[name] ?? '',
    setSecret: async (name, value) => {
      secrets[name] = value
    },
    deleteSecret: async (name) => {
      delete secrets[name]
    },
    protection: async () => 'os-keyring'
  }

  /** Stands in for a node: reads and writes the fixture, with a little delay. */
  const run = async (node, payload) => {
    await sleep(node.name === 'after-sales-box' ? 900 : 250 + Math.random() * 500)
    const state = nodes[node.name]
    if (!state) throw new Error('SSH 执行失败（退出码 255）：\nPermission denied (publickey).')
    const show = () => ({ ...structuredClone(state), path: `/home/${state.user}/.claude/settings.json` })
    if (payload.action === 'show') return show()
    if (payload.action === 'list_backups') {
      return {
        backups: backups.get(node.name) ?? [],
        settings_path: `/home/${state.user}/.claude/settings.json`,
        claude_json_path: `/home/${state.user}/.claude.json`
      }
    }
    if (payload.action === 'restore') {
      const list = backups.get(node.name) ?? []
      const name = payload.settings_backup ?? payload.claude_json_backup
      const item = list.find((entry) => entry.name === name)
      if (!item) throw new Error(`备份文件不存在：${name}`)
      nodes[node.name] = structuredClone(item.snapshot)
      const stamp = `20261221-${String(150000 + backupCounter++).slice(0, 6)}`
      list.push({ kind: item.kind, name: `${item.kind === 'settings' ? 'settings.json' : '.claude.json'}.${stamp}.bak`, path: '', size: item.size, mtime: `2026-12-21T${stamp.slice(7, 9)}:${stamp.slice(9, 11)}:${stamp.slice(11)}`, snapshot: structuredClone(nodes[node.name]) })
      return { restored: [item.kind === 'settings' ? 'settings.json' : '.claude.json'], previous_backups: [''], path: '', base_url: nodes[node.name].base_url, model: nodes[node.name].model }
    }
    if (payload.action === 'apply') {
      if (node.name === 'alias-box') throw new Error('SSH 执行失败（退出码 255）：\nConnection timed out')
      const stamp = `20261221-${String(150000 + backupCounter++).slice(0, 6)}`
      const list = backups.get(node.name) ?? []
      list.push({
        kind: 'settings',
        name: `settings.json.${stamp}.bak`,
        path: '',
        size: 812 + list.length,
        mtime: `2026-12-21T${stamp.slice(7, 9)}:${stamp.slice(9, 11)}:${stamp.slice(11)}`,
        snapshot: structuredClone(state)
      })
      backups.set(node.name, list)
      const merged = { ...state.settings, ...structuredClone(payload.settings), env: { ...(state.settings.env ?? {}), ...structuredClone(payload.settings.env) } }
      for (const key of payload.skip_top_level ?? []) delete merged[key]
      const settings = payload.preserve_remote ? merged : structuredClone(payload.settings)
      const credential = payload.settings.env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN'
      nodes[node.name] = {
        ...state,
        exists: true,
        base_url: settings.env.ANTHROPIC_BASE_URL,
        model: settings.env?.ANTHROPIC_MODEL || settings.model || '',
        credential: credential === 'ANTHROPIC_API_KEY' ? 'API Key（已隐藏）' : 'Auth Token（已隐藏）',
        credential_type: credential,
        credential_hash: digest(payload.settings.env[credential]),
        effort_level: settings.effortLevel ?? '',
        opus_model: String(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL ?? ''),
        sonnet_model: String(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL ?? ''),
        haiku_model: String(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL ?? ''),
        hooks_present: Boolean(settings.hooks),
        env_keys: Object.keys(settings.env).sort(),
        api_key_approved: credential === 'ANTHROPIC_API_KEY',
        onboarding: true,
        settings: { ...settings, env: { ...settings.env, [credential]: '{{SECRET}}' } }
      }
      return { path: `/home/${state.user}/.claude/settings.json`, base_url: nodes[node.name].base_url, model: nodes[node.name].model, settings_backup: `settings.json.${stamp}.bak`, claude_json_backup: null }
    }
    if (payload.action === 'verify') {
      return node.name === 'asset-box' ? { ok: false, status: 401, detail: 'invalid api key' } : { ok: true, status: 200, detail: '' }
    }
    throw new Error('不支持的操作')
  }

  const HOSTS = JSON.stringify({
    ok: true,
    result: {
      hosts: [
        { kind: 'local', id: 'local', name: 'this machine' },
        { kind: 'ssh', id: 'ssh-1', name: 'alias-box', connected: true },
        { kind: 'ssh', id: 'ssh-2', name: '10.0.0.237', connected: true },
        { kind: 'ssh', id: 'ssh-3', name: 'attendance', connected: true }
      ]
    }
  })
  const ENVIRONMENTS = JSON.stringify({
    ok: true,
    result: {
      environments: [
        { id: 'env-1', name: '10.0.0.237', runtimeId: 'rt-1', orcadDeployment: { sshTargetId: 'ssh-2' } },
        { id: 'env-2', name: 'attendance', runtimeId: 'rt-2', orcadDeployment: { sshTargetId: 'ssh-3' } }
      ]
    }
  })
  const cli = async (args) => {
    if (args[0] === 'host') return { ok: true, stdout: HOSTS }
    if (args[0] === 'environment') return { ok: true, stdout: ENVIRONMENTS }
    if (args[0] === 'project') {
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          result: {
            setups: args.includes('env-1')
              ? [{ displayName: 'model-server', path: '/data2' }]
              : [{ displayName: 'attendance', path: '/srv/apps/attendance-system' }]
          }
        })
      }
    }
    return { ok: true, stdout: '{}' }
  }

  const handlers = new Map()
  const clients = new Set()
  const orca = {
    api: { major: 1, minor: 10 },
    commands: { register: () => ({ dispose() {} }) },
    events: { on: () => ({ dispose() {} }) },
    hooks: { on: () => ({ dispose() {} }) },
    host: {
      has: () => true,
      call: async (method) => {
        if (method === 'project.list') {
          return {
            projects: [
              { id: 'p1', name: 'after-sales', kind: 'git', hostId: 'ssh:ssh-1', path: '/srv/apps/after-sales-system' }
            ],
            truncated: false
          }
        }
        if (method === 'secrets.protection') return { status: 'os-keyring' }
        if (method === 'statusBar.update') return { ok: true }
        if (method === 'notifications.show') return { delivered: true }
        throw new Error(`preview host cannot answer ${method}`)
      }
    },
    panels: {
      handle: (name, handler) => handlers.set(name, handler),
      post: (event, payload) => {
        const data = `data: ${JSON.stringify({ event, payload })}\n\n`
        for (const client of clients) client.write(data)
      }
    },
    storage: {
      get: async (key) => storage.get(key) ?? null,
      set: async (key, value) => {
        storage.set(key, value)
      },
      delete: async (key) => {
        storage.delete(key)
      },
      keys: async () => [...storage.keys()]
    },
    settings: { get: async () => ({}) },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    grantedCapabilities: [],
    log: (message) => console.log(`[worker] ${message}`)
  }
  const storage = new Map()

  const deps = {
    store,
    run: Object.assign(run, { stop() {} }),
    cli,
    home: () => dir,
    legacyDir: () => legacy,
    sshConfig: () => path.join(dir, 'config'),
    decryptSecrets: async () => ({ kimi: 'sk-legacy' }),
    sshAvailable: () => true,
    orcaCliAvailable: () => true,
    manifestId: () => 'claude-switch'
  }
  createActivate(deps)(orca)

  const SHIM = `const listeners = new Map()
const request = async (name, input) => {
  const answer = await fetch('/__request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, input: input ?? null }) })
  const data = await answer.json()
  if (!data.ok) { const error = new Error(data.message); error.code = data.code; throw error }
  return data.result
}
const events = new EventSource('/__events')
events.onmessage = (event) => {
  const { event: name, payload } = JSON.parse(event.data)
  for (const listener of listeners.get(name) ?? []) listener(payload)
}
const theme = \`
  :root { --orca-background:#0b0b12; --orca-foreground:#e6e6ee; --orca-card:#12121a; --orca-card-foreground:#e6e6ee; --orca-popover:#17171f; --orca-muted:#1b1b24; --orca-muted-foreground:#8d8d9c; --orca-border:#24242f; --orca-input:#2a2a38; --orca-primary:#d6409f; --orca-primary-foreground:#fff; --orca-accent:#1f1f2b; --orca-accent-foreground:#e6e6ee; --orca-destructive:#e5484d; --orca-destructive-foreground:#fff; --orca-ring:#d6409f; --orca-radius:8px; --orca-font-sans:'Segoe UI','Microsoft YaHei UI',sans-serif; --orca-font-mono:Consolas,monospace; }
  html.light { --orca-background:#f6f6f9; --orca-foreground:#1c1c22; --orca-card:#ffffff; --orca-card-foreground:#1c1c22; --orca-popover:#ffffff; --orca-muted:#ececf2; --orca-muted-foreground:#6b6b7a; --orca-border:#e1e1ea; --orca-input:#d6d6e0; --orca-primary:#c2255c; --orca-accent:#f0f0f5; --orca-accent-foreground:#1c1c22; --orca-ring:#c2255c; }
\`
const style = document.createElement('style'); style.textContent = theme; document.head.append(style)
window.orca = {
  api: { major: 1, minor: 10 },
  locale: 'zh-CN',
  plugin: {
    request,
    on: (name, listener) => { const list = listeners.get(name) ?? []; list.push(listener); listeners.set(name, list); return { dispose() {} } }
  },
  on: (name, listener) => { const list = listeners.get(name) ?? []; list.push(listener); listeners.set(name, list); return { dispose() {} } },
  storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [] },
  settings: { get: async () => ({}) },
  secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
  host: { call: async () => ({}), has: () => false },
  files: { saveAs: async () => ({ status: 'cancelled' }) }
}`

  const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.ts': 'text/javascript; charset=utf-8' }

  /** A URL under the panel directory, or a shared module next to it in src. */
  const resolve = (urlPath) => {
    const clean = urlPath.split('?')[0]
    if (clean === '/' || clean === '/index.html') return path.join(src, 'panel', 'index.html')
    const relative = path.normalize(clean).replace(/^([/\\])+/, '')
    if (relative.startsWith('..')) return null
    return path.join(src, 'panel', relative)
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'POST' && url.pathname === '/__request') {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', async () => {
        try {
          const { name, input } = JSON.parse(body)
          const handler = handlers.get(name)
          if (!handler) throw Object.assign(new Error(`no handler ${name}`), { code: 'unknown_method' })
          const result = await handler(input ?? undefined, { panel: { id: 'preview', surface: 'panel', contributionId: 'preview' }, signal: new AbortController().signal })
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: result ?? null }))
        } catch (error) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, message: error.message, code: error.code ?? 'action_failed' }))
        }
      })
      return
    }
    if (url.pathname === '/__events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
      res.write(': connected\n\n')
      clients.add(res)
      req.on('close', () => clients.delete(res))
      return
    }
    if (url.pathname === '/__orca.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'] }).end(SHIM)
      return
    }
    const file = resolve(decodeURIComponent(url.pathname))
    if (!file) {
      res.writeHead(404).end('not found')
      return
    }
    readFile(file, 'utf8')
      .then((text) => {
        const extension = path.extname(file)
        if (extension === '.html') {
          // The shim must exist before the panel's own script runs.
          text = text.replace('<script type="module"', '<script type="module" src="/__orca.js"></script>\n    <script type="module"')
        }
        if (extension === '.ts') text = stripTypeScriptTypes(text)
        res.writeHead(200, { 'content-type': TYPES[extension] ?? 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(text)
      })
      .catch(async () => {
        // Not under the panel: a shared module in src (model, protocol, preview, candidates…).
        const shared = path.join(src, path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, ''))
        if (!shared.startsWith(src)) {
          res.writeHead(404).end('not found')
          return
        }
        try {
          const text = stripTypeScriptTypes(await readFile(shared, 'utf8'))
          res.writeHead(200, { 'content-type': TYPES['.ts'], 'cache-control': 'no-store' }).end(text)
        } catch {
          res.writeHead(404).end('not found')
        }
      })
  })

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise((resolve) => {
        for (const client of clients) client.end()
        server.close(() => {
          // The fixture files are worth nothing once the server is gone.
          rm(dir, { recursive: true, force: true }).catch(() => undefined).finally(resolve)
        })
      })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4173)
  const preview = await startPreview({ port })
  console.log(`preview: ${preview.url}`)
}
