// The checks the standalone app makes, and the redaction the panel and worker rely on.
import { assert, test } from 'orca/testing'
import {
  effectiveModel,
  isPlainObject,
  matchProfile,
  redactSettings,
  sshNameProblem,
  validateNode,
  validateProfile,
  SECRET_PLACEHOLDER,
  type Node,
  type Profile
} from './model.ts'
import { sanitizeConfig } from './store.ts'
import { credentialDigest } from './jobs.ts'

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

test('a host or user that ssh would read as an option, or as two arguments, is refused', () => {
  assert.throws(() => validateNode(node({ host: '-oProxyCommand=calc' }), []), /主机无效.*- 开头/)
  assert.throws(() => validateNode(node({ host: 'a b' }), []), /主机无效.*空格/)
  assert.throws(() => validateNode(node({ host: 'a\nb' }), []), /主机无效.*控制字符/)
  assert.throws(() => validateNode(node({ host: 'a@b' }), []), /主机无效.*@/)
  assert.throws(() => validateNode(node({ user: '-o' }), []), /用户无效.*- 开头/)
  assert.throws(() => validateNode(node({ user: 'a b' }), []), /用户无效.*空格/)
  assert.throws(() => validateNode(node({ user: 'a@b' }), []), /用户无效.*@/)
  // An empty user is fine: the SSH config decides.
  validateNode(node({ user: '' }), [])
  assert.equal(sshNameProblem('10.0.0.1'), null)
  assert.equal(sshNameProblem('id_ed25519-user.name'), null)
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

test('the model in effect is the one env names, before the model key', () => {
  assert.equal(effectiveModel({ ANTHROPIC_MODEL: 'MiniMax-M4[1m]' }, 'haiku'), 'MiniMax-M4[1m]')
  assert.equal(effectiveModel({}, 'haiku'), 'haiku')
  assert.equal(effectiveModel(undefined, 'opus'), 'opus')
  // A value that is not text is not a model name.
  assert.equal(effectiveModel({ ANTHROPIC_MODEL: 1 }, 'opus'), 'opus')
  assert.equal(effectiveModel(null, 'opus'), 'opus')
  assert.equal(effectiveModel({}, undefined), '')
  // So a template and a node that both name the model in env are the same model.
  const byEnv = { m: profile({ settings: { env: { ANTHROPIC_BASE_URL: 'https://api.example.com', ANTHROPIC_MODEL: 'x' }, model: 'haiku' } }) }
  assert.deepEqual(matchProfile({ baseUrl: 'https://api.example.com', model: 'x' }, byEnv), { name: 'm', sameModel: true })
})

test('with the keys known, the key on the node picks between templates that look alike', () => {
  const glm = profile({
    credentialKey: 'ANTHROPIC_AUTH_TOKEN',
    settings: { env: { ANTHROPIC_BASE_URL: 'https://g', ANTHROPIC_AUTH_TOKEN: SECRET_PLACEHOLDER }, model: 'opus' }
  })
  const profiles = { glm, 'glm-half': glm, kimi: profile() }
  const keyHashes = { glm: credentialDigest('tok-full'), 'glm-half': credentialDigest(' tok-half '), kimi: credentialDigest('k') }
  // The digest ignores the spaces around a key, as the switch does when it sends it.
  assert.equal(credentialDigest('tok-half'), keyHashes['glm-half'])
  assert.equal(credentialDigest('   '), '')

  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'opus', credentialHash: keyHashes['glm-half'] }, profiles, keyHashes), {
    name: 'glm-half',
    sameModel: true,
    sameKey: true
  })
  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'sonnet', credentialHash: keyHashes.glm }, profiles, keyHashes), {
    name: 'glm',
    sameModel: false,
    sameKey: true
  })
  // Another key at the same provider: the first of them, and the difference is said.
  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'opus', credentialHash: 'other' }, profiles, keyHashes), {
    name: 'glm',
    sameModel: true,
    sameKey: false
  })
  // Nothing to compare the key with: only the provider and the model are looked at.
  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'opus' }, profiles, keyHashes), { name: 'glm', sameModel: true })
  assert.deepEqual(matchProfile({ baseUrl: 'https://g', model: 'opus', credentialHash: 'x' }, profiles, {}), {
    name: 'glm',
    sameModel: true
  })
  assert.equal(matchProfile({ baseUrl: 'https://g', model: 'opus', credentialHash: 'x' }, { kimi: profile() }, keyHashes), null)
})

test('sanitizeConfig keeps what is usable and names what it drops', () => {
  const { config, problems } = sanitizeConfig({
    nodes: [
      { name: 'ok', host: 'h', port: '22', user: ' u ' },
      { name: '本机', host: 'h' },
      { name: 'ok', host: 'h' },
      { name: 'bad port', host: 'h', port: 99999 },
      { name: 'bad host', host: '-oProxyCommand=calc' },
      'nope'
    ],
    profiles: {
      good: { credentialKey: 'ANTHROPIC_AUTH_TOKEN', settings: { env: {} } },
      badKey: { credentialKey: 'X', settings: { env: {} } },
      noEnv: { credentialKey: 'ANTHROPIC_API_KEY', settings: {} },
      shelved: { credentialKey: 'ANTHROPIC_API_KEY', settings: { env: {} }, shelved: true },
      notQuite: { credentialKey: 'ANTHROPIC_API_KEY', settings: { env: {} }, shelved: 'yes' }
    },
    options: { preserveRemote: false, concurrency: 99, timeoutSeconds: 'x' }
  })
  assert.deepEqual(config.nodes, [{ name: 'ok', host: 'h', user: 'u', port: 22, identityFile: '', remoteHome: '' }])
  assert.deepEqual(Object.keys(config.profiles), ['good', 'shelved', 'notQuite'])
  // A template in the holding shelf stays there; only the word `true` shelves one.
  assert.deepEqual(config.profiles.shelved, { credentialKey: 'ANTHROPIC_API_KEY', settings: { env: {} }, shelved: true })
  assert.deepEqual(config.profiles.notQuite, { credentialKey: 'ANTHROPIC_API_KEY', settings: { env: {} } })
  assert.deepEqual(config.options, { preserveRemote: false, concurrency: 16, timeoutSeconds: 60 })
  assert.equal(problems.length, 7)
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
