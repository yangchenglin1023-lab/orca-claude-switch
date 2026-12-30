// The plugin's own data, kept by Orca: the config in the plugin's storage (`storage:own`) and
// the API keys in its encrypted secrets (`secrets:own`). Nothing here is written to disk by
// the plugin itself.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  DEFAULT_OPTIONS,
  emptyConfig,
  isCredentialKey,
  isPlainObject,
  LOCAL_NODE_NAME,
  validateNode,
  validateProfile,
  type Config,
  type CredentialKey,
  type JsonValue,
  type Node,
  type Profile
} from './model.ts'

const CONFIG_KEY = 'config'
/** The secrets key a profile's API key is stored under. */
export const secretKey = (profile: string): string => `profile:${profile}`

export type Store = {
  load: () => Promise<Config>
  save: (config: Config) => Promise<void>
  secret: (profile: string) => Promise<string>
  setSecret: (profile: string, value: string) => Promise<void>
  deleteSecret: (profile: string) => Promise<void>
  protection: () => Promise<'os-keyring' | 'unavailable' | 'unknown'>
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * What a stored value must look like to be used. Entries that do not are left out and named
 * in `problems`, so one bad node never costs the person the rest of their config.
 */
export function sanitizeConfig(raw: unknown): { config: Config; problems: string[] } {
  const problems: string[] = []
  const config = emptyConfig()
  if (!isPlainObject(raw)) {
    if (raw !== null && raw !== undefined) problems.push('配置不是 JSON 对象，已重置')
    return { config, problems }
  }

  if (Array.isArray(raw.nodes)) {
    const names = new Set<string>([LOCAL_NODE_NAME])
    for (const item of raw.nodes) {
      if (!isPlainObject(item)) {
        problems.push('忽略了一条不是对象的节点记录')
        continue
      }
      const node: Node = {
        name: str(item.name),
        host: str(item.host),
        user: str(item.user),
        port: typeof item.port === 'number' ? item.port : Number(item.port) || 0,
        identityFile: str(item.identityFile),
        remoteHome: str(item.remoteHome)
      }
      if (names.has(node.name)) {
        problems.push(`忽略了一条无效的节点记录：${node.name}（名称重复）`)
        continue
      }
      // The same checks a node must pass when it is saved: what does not would reach ssh as
      // an option or as the wrong target.
      try {
        validateNode(node, [])
      } catch {
        problems.push(`忽略了一条无效的节点记录${node.name ? `：${node.name}` : ''}`)
        continue
      }
      names.add(node.name)
      config.nodes.push(node)
    }
  }

  if (isPlainObject(raw.profiles)) {
    for (const [name, item] of Object.entries(raw.profiles)) {
      if (!str(name) || !isPlainObject(item) || !isCredentialKey(item.credentialKey)) {
        problems.push(`忽略了一条无效的模板记录：${name}`)
        continue
      }
      if (!isPlainObject(item.settings) || !isPlainObject(item.settings.env)) {
        problems.push(`忽略了一条 settings/env 不完整的模板：${name}`)
        continue
      }
      config.profiles[name] = {
        credentialKey: item.credentialKey as CredentialKey,
        settings: item.settings,
        // Only the word `true` shelves a template; anything else is read as "not shelved".
        ...(item.shelved === true ? { shelved: true as const } : {})
      }
    }
  }

  const options = isPlainObject(raw.options) ? raw.options : {}
  const clamp = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, Math.round(n)))
  }
  config.options = {
    preserveRemote: typeof options.preserveRemote === 'boolean' ? options.preserveRemote : DEFAULT_OPTIONS.preserveRemote,
    concurrency: clamp(options.concurrency, DEFAULT_OPTIONS.concurrency, 1, 16),
    timeoutSeconds: clamp(options.timeoutSeconds, DEFAULT_OPTIONS.timeoutSeconds, 10, 600)
  }
  return { config, problems }
}

/** Throws Error with the first problem the standalone app would report. */
export function validateConfig(config: Config): void {
  for (const node of config.nodes) {
    validateNode(node, config.nodes.filter((other) => other !== node))
  }
  for (const [name, profile] of Object.entries(config.profiles)) validateProfile(name, profile)
}

export function createStore(orca: OrcaWorkerApi): Store {
  return {
    load: async () => {
      const raw = (await orca.storage.get(CONFIG_KEY)) as JsonValue | null
      const { config, problems } = sanitizeConfig(raw)
      for (const problem of problems) orca.log(`config: ${problem}`)
      return config
    },
    save: async (config) => {
      validateConfig(config)
      await orca.storage.set(CONFIG_KEY, config as unknown as JsonValue)
    },
    secret: async (profile) => (await orca.secrets.get(secretKey(profile))) ?? '',
    setSecret: (profile, value) => orca.secrets.set(secretKey(profile), value),
    deleteSecret: (profile) => orca.secrets.delete(secretKey(profile)),
    protection: async () => {
      if (!orca.host.has('secrets.protection')) return 'unknown'
      try {
        return (await orca.host.call('secrets.protection', undefined)).status
      } catch {
        return 'unknown'
      }
    }
  }
}
