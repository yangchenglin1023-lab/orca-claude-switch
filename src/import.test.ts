// Reading what the standalone app, the SSH config and the Orca CLI have to offer.
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'

// orca/testing types `test` without its context; node's own passes one, which carries `skip`.
const test = plainTest as unknown as (name: string, fn: (t: TestContext) => unknown) => Promise<void>
import { assert, test as plainTest } from 'orca/testing'
import {
  decryptLegacySecrets,
  dpapiScript,
  findPluginKey,
  legacyDir,
  orcaCliCandidates,
  parseLegacyConfig,
  parseOrcaHosts,
  parseSshConfig,
  readTextIfPresent
} from './import.ts'

const LEGACY = JSON.stringify({
  version: 3,
  servers: [
    { name: 'build-box', host: '10.0.0.18', user: 'dev', port: 22, identity_file: '~/.ssh/id_ed25519', remote_home: '' },
    { name: '本机', host: 'localhost', kind: 'local' },
    { name: 'broken' },
    'nope'
  ],
  profiles: {
    kimi: {
      credential_key: 'ANTHROPIC_API_KEY',
      settings: { env: { ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding/', ANTHROPIC_API_KEY: '{{SECRET}}' }, model: 'k' }
    },
    glm: { credential_key: 'ANTHROPIC_AUTH_TOKEN', settings: { env: { ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic' } } },
    bad: { credential_key: 'TOKEN', settings: { env: {} } },
    noEnv: { credential_key: 'ANTHROPIC_API_KEY', settings: {} }
  },
  options: { preserve_remote: true }
})

test('the standalone app config becomes nodes and profiles', () => {
  const { nodes, profiles, problems } = parseLegacyConfig('﻿' + LEGACY)
  assert.deepEqual(nodes, [
    { name: 'build-box', host: '10.0.0.18', user: 'dev', port: 22, identityFile: '~/.ssh/id_ed25519', remoteHome: '' }
  ])
  assert.deepEqual(Object.keys(profiles), ['kimi', 'glm'])
  assert.equal(profiles.kimi!.credentialKey, 'ANTHROPIC_API_KEY')
  assert.equal(profiles.glm!.credentialKey, 'ANTHROPIC_AUTH_TOKEN')
  assert.equal(problems.length, 4)
  assert.throws(() => parseLegacyConfig('{ nope'), /无法读取配置/)
  assert.throws(() => parseLegacyConfig('[]'), /不是 JSON 对象/)
})

test('the standalone app folder is under APPDATA, or the profile when the worker has none', () => {
  assert.equal(legacyDir({ APPDATA: 'D:\\Data' }, 'C:\\Users\\me', 'win32'), path.join('D:\\Data', 'ClaudeRemoteSwitch'))
  assert.equal(legacyDir({}, 'C:\\Users\\me', 'win32'), path.join('C:\\Users\\me', 'AppData', 'Roaming', 'ClaudeRemoteSwitch'))
  assert.equal(legacyDir({}, '/home/me', 'linux'), path.join('/home/me', '.config', 'ClaudeRemoteSwitch'))
})

test('the SSH config yields its plain host aliases, once each, in order', () => {
  const aliases = parseSshConfig(
    [
      '# a comment',
      'Host 10.0.0.18',
      '  HostName 10.0.0.18',
      '  User dev',
      '',
      'Host alias-box 10.0.0.41',
      '  IdentityFile ~/.ssh/id_ed25519',
      'Host *.internal !secret-1',
      'Host=edge-box',
      '  Port 2222',
      'Match host bastion',
      'Host bastion',
      '  User jump',
      'Host alias-box'
    ].join('\r\n')
  )
  assert.deepEqual(aliases, ['10.0.0.18', 'alias-box', '10.0.0.41', 'edge-box', 'bastion'])
})

test('Orca host list and plugin list are read from the CLI JSON', () => {
  const hosts = parseOrcaHosts(
    JSON.stringify({
      ok: true,
      result: {
        hosts: [
          { kind: 'local', name: 'this machine', id: 'local' },
          { kind: 'ssh', name: 'alias-box', id: 'ssh-1', connected: true },
          { kind: 'ssh', name: '10.0.0.2', id: 'ssh-2', connected: false },
          { kind: 'environment', name: 'paired', id: 'env-1' },
          { kind: 'other', name: 'x' },
          { name: '' }
        ]
      }
    })
  )
  assert.deepEqual(hosts, [
    { name: 'this machine', kind: 'local', connected: false },
    { name: 'alias-box', kind: 'ssh', connected: true },
    { name: '10.0.0.2', kind: 'ssh', connected: false },
    { name: 'this machine', kind: 'local', connected: false }
  ].slice(0, 3))
  assert.throws(() => parseOrcaHosts('not json'), /不是预期的 JSON/)
  assert.throws(() => parseOrcaHosts('{"ok":true}'), /不是预期的 JSON/)

  const list = JSON.stringify({
    ok: true,
    result: {
      plugins: [
        { pluginKey: 'stablyai.orca-midnight-theme' },
        { pluginKey: 'local.claude-switch', isDev: true },
        { pluginKey: 'someone.else' }
      ]
    }
  })
  assert.equal(findPluginKey(list, 'claude-switch'), 'local.claude-switch')
  assert.equal(findPluginKey(list, 'missing'), null)
  assert.equal(findPluginKey('nope', 'claude-switch'), null)
})

test('the Orca CLI is looked for beside the app first, then on PATH', () => {
  const candidates = orcaCliCandidates('win32', { PATH: 'C:\\Windows;C:\\tools', SystemRoot: 'C:\\Windows' }, 'C:\\App\\resources', 'C:\\App\\Orca.exe')
  assert.equal(candidates[0], path.win32.join('C:\\App\\resources', 'bin', 'orca.exe'))
  // The launcher beside the executable is the same file, so it is listed once.
  assert.deepEqual(candidates.slice(1), [path.win32.join('C:\\Windows', 'orca.exe'), path.win32.join('C:\\tools', 'orca.exe')])
  assert.equal(candidates.filter((candidate) => candidate.includes('resources')).length, 1)
  assert.deepEqual(orcaCliCandidates('linux', { PATH: '/usr/bin:/opt/orca' })[0], '/usr/bin/orca-ide')
})

test('the key store script quotes the path it is given', () => {
  const script = dpapiScript("C:\\Users\\o'brien\\secrets.dpapi")
  assert.ok(script.includes("LiteralPath 'C:\\Users\\o''brien\\secrets.dpapi'"))
  assert.ok(script.includes('ProtectedData]::Unprotect'))
  assert.ok(!script.includes(']::Protect('))
})

test('a missing file reads as null, not as an error', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-switch-import-'))
  try {
    assert.equal(await readTextIfPresent(path.join(dir, 'nope.json')), null)
    await writeFile(path.join(dir, 'there.json'), 'x', 'utf8')
    assert.equal(await readTextIfPresent(path.join(dir, 'there.json')), 'x')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the standalone key store is decrypted with DPAPI, for this user only', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('DPAPI is Windows only')
    return
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'claude-switch-dpapi-'))
  try {
    const file = path.join(dir, 'secrets.dpapi')
    const protect = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.Security',
      "$plain = [Text.Encoding]::UTF8.GetBytes('{\"kimi\":\"sk-one\",\"glm\":\"tok-two\"}')",
      '$blob = [System.Security.Cryptography.ProtectedData]::Protect($plain, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
      "'{\"version\":1,\"data\":\"' + [Convert]::ToBase64String($blob) + '\"}'"
    ].join('\n')
    const made = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(protect, 'utf16le').toString('base64')], {
      encoding: 'utf8',
      timeout: 30_000
    })
    if (made.status !== 0) {
      t.skip(`no PowerShell to prepare the fixture (${made.stderr?.trim().slice(-200) ?? made.status})`)
      return
    }
    await writeFile(file, made.stdout.trim(), 'utf8')
    assert.deepEqual(await decryptLegacySecrets(file), { kimi: 'sk-one', glm: 'tok-two' })
    // Nothing to decrypt is not a failure: the app may have no key store yet.
    assert.deepEqual(await decryptLegacySecrets(path.join(dir, 'absent.dpapi')), {})
    // A file that is not a DPAPI blob is reported, not guessed at.
    await writeFile(file, '{"version":1,"data":"bm90LWRwYXBp"}', 'utf8')
    await assert.rejects(() => decryptLegacySecrets(file), /无法解密本机密钥库/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
