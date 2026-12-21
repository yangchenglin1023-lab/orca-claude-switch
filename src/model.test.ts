// The checks the standalone app makes, and the redaction the panel and worker rely on.
import { assert, test } from 'orca/testing'
import {
  isPlainObject,
  matchProfile,
  redactSettings,
  validateNode,
  validateProfile,
  SECRET_PLACEHOLDER,
  type Node,
  type Profile
} from './model.ts'
import { sanitizeConfig } from './store.ts'

const node = (over: Partial<Node> = {}): Node => ({
  name: 'a',
  host: '10.0.0.1',
  user: '',
  port: 0,
  identityFile: '',
  remoteHome: '',
  ...over
})

const profile = (over: Partial<Profile> = {}): Profile => ({
  credentialKey: 'ANTHROPIC_API_KEY',
  settings: { env: { ANTHROPIC_BASE_URL: 'https://api.example.com', ANTHROPIC_API_KEY: SECRET_PLACEHOLDER }, model: 'm' },
  ...over
})

test('a node needs a name and a host, and cannot reuse a name or the local one', () => {
  assert.throws(() => validateNode(node({ name: '' }), []), /名称和主机/)
  assert.throws(() => validateNode(node({ host: '' }), []), /名称和主机/)
  assert.throws(() => validateNode(node({ name: '本机' }), []), /内置节点/)
  assert.throws(() => validateNode(node(), [node()]), /重复/)
  assert.throws(() => validateNode(node({ port: 70000 }), []), /端口/)
  validateNode(node({ port: 22, user: 'ai', identityFile: '~/.ssh/k', remoteHome: '/home/ai' }), [node({ name: 'b' })])
})

test('a profile needs a http(s) base URL, an env object and a known credential field', () => {
  validateProfile('p', profile())
  assert.throws(() => validateProfile('', profile()), /名称不能为空/)
  assert.throws(
    () => validateProfile('p', profile({ settings: { env: { ANTHROPIC_BASE_URL: 'ftp://x' } } })),
    /Base URL/
  )
  assert.throws(() => validateProfile('p', profile({ settings: { env: {} } })), /Base URL/)
  assert.throws(() => validateProfile('p', profile({ settings: { model: 'm' } } as unknown as Profile)), /env/)
  assert.throws(
    () => validateProfile('p', { credentialKey: 'TOKEN', settings: profile().settings } as unknown as Profile),
    /密钥类型/
  )
})

test('redactSettings takes the key out and leaves the placeholder in its field', () => {
  const { settings, secret } = redactSettings(
    {
      env: { ANTHROPIC_BASE_URL: 'https://x', ANTHROPIC_API_KEY: 'sk-secret', ANTHROPIC_AUTH_TOKEN: 'tok', OTHER: '1' },
      model: 'm'
    },
    'ANTHROPIC_API_KEY'
  )
  assert.equal(secret, 'sk-secret')
  // Both credential fields lose their value, as the standalone app's import does; the chosen
  // one is then the placeholder.
  assert.deepEqual(settings, {
    env: { ANTHROPIC_BASE_URL: 'https://x', OTHER: '1', ANTHROPIC_API_KEY: SECRET_PLACEHOLDER },
    model: 'm'
  })
  const token = redactSettings({ env: { ANTHROPIC_AUTH_TOKEN: 'tok' } }, 'ANTHROPIC_AUTH_TOKEN')
  assert.equal(token.secret, 'tok')
  assert.deepEqual(token.settings.env, { ANTHROPIC_AUTH_TOKEN: SECRET_PLACEHOLDER })
})

test('matchProfile finds the profile with the same Base URL, and says whether the model is the same too', () => {
  const profiles = {
    kimi: profile(),
    glm: profile({ settings: { env: { ANTHROPIC_BASE_URL: 'https://g/' }, model: 'opus' } }),
    half: profile({ settings: { env: { ANTHROPIC_BASE_URL: 'https://g' }, model: 'glm-5.3[1m]' } })
  }
  assert.deepEqual(matchProfile({ baseUrl: 'https://api.example.com/', model: 'm' }, profiles), { name: 'kimi', sameModel: true })
  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'opus' }, profiles), { name: 'glm', sameModel: true })
  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'glm-5.3[1m]' }, profiles), { name: 'half', sameModel: true })
  // Same provider, another model: the first profile with that Base URL, flagged.
  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'sonnet' }, profiles), { name: 'glm', sameModel: false })
  assert.equal(matchProfile({ baseUrl: 'https://other', model: 'm' }, profiles), null)
  assert.equal(matchProfile({ baseUrl: '', model: '' }, profiles), null)
})

test('sanitizeConfig keeps what is usable and names what it drops', () => {
  const { config, problems } = sanitizeConfig({
    nodes: [
      { name: 'ok', host: 'h', port: '22', user: ' u ' },
      { name: '本机', host: 'h' },
      { name: 'ok', host: 'h' },
      { name: 'bad port', host: 'h', port: 99999 },
      'nope'
    ],
    profiles: {
      good: { credentialKey: 'ANTHROPIC_AUTH_TOKEN', settings: { env: {} } },
      badKey: { credentialKey: 'X', settings: { env: {} } },
      noEnv: { credentialKey: 'ANTHROPIC_API_KEY', settings: {} }
    },
    options: { preserveRemote: false, concurrency: 99, timeoutSeconds: 'x' }
  })
  assert.deepEqual(config.nodes, [{ name: 'ok', host: 'h', user: 'u', port: 22, identityFile: '', remoteHome: '' }])
  assert.deepEqual(Object.keys(config.profiles), ['good'])
  assert.deepEqual(config.options, { preserveRemote: false, concurrency: 16, timeoutSeconds: 60 })
  assert.equal(problems.length, 6)
})

test('sanitizeConfig starts from the defaults for anything that is not a config', () => {
  assert.deepEqual(sanitizeConfig(null).config, {
    version: 1,
    nodes: [],
    profiles: {},
    options: { preserveRemote: true, concurrency: 8, timeoutSeconds: 60 }
  })
  assert.deepEqual(sanitizeConfig('x').problems, ['配置不是 JSON 对象，已重置'])
  assert.ok(isPlainObject({}) && !isPlainObject([]) && !isPlainObject(null))
})
