// What a switch would change on one node, worked out from what the node has now and the template.
// Shown before the person confirms; nothing here touches the node.
import { MANAGED_ENV_KEYS } from './local.ts'
import { CREDENTIAL_KEYS, effectiveModel, isPlainObject, type Profile } from './model.ts'
import type { RawShow } from './remote.ts'

export type PreviewRow = { label: string; from: string; to: string; changed: boolean }

export type NodePreview = {
  name: string
  /** False when the node could not be read; then there is nothing to compare. */
  ok: boolean
  error?: string
  rows: PreviewRow[]
  /** env keys the node has now that the switch takes away. */
  removed: string[]
  /** env keys the template brings that the node does not have. */
  added: string[]
  /** True when the switch replaces the whole settings.json: `removed` then lists everything it drops. */
  overwrite: boolean
  /** Top-level sections of the template that will replace the node's (hooks, statusLine, …). */
  overwritten: string[]
  /** Sections the template has that are left out, the node keeping its own. */
  kept: string[]
  /** What the switch does to .claude.json: nothing, or approve the key and mark onboarding done. */
  claudeJson: 'untouched' | 'approve'
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''

const row = (label: string, from: string, to: string): PreviewRow => ({
  label,
  from: from || '—',
  to: to || '—',
  changed: from !== to
})

export function failedPreview(name: string, error: string): NodePreview {
  return { name, ok: false, error, rows: [], removed: [], added: [], overwrite: false, overwritten: [], kept: [], claudeJson: 'untouched' }
}

/**
 * `approve` says whether the switch will also write .claude.json (approve the key, mark
 * onboarding done). It is off unless the person asks for it, and the preview says which.
 */
export function buildPreview(name: string, raw: RawShow, profile: Profile, preserve: boolean, skip: readonly string[] = [], approve = false): NodePreview {
  const current = raw.settings
  const currentEnv = isPlainObject(current.env) ? current.env : {}
  const nextEnv = isPlainObject(profile.settings.env) ? profile.settings.env : {}
  const rows = [
    row('Base URL', text(currentEnv.ANTHROPIC_BASE_URL), text(nextEnv.ANTHROPIC_BASE_URL)),
    row(
      '模型',
      effectiveModel(currentEnv, current.model),
      effectiveModel(nextEnv, profile.settings.model)
    ),
    // Orca starts its chats with the name Opus or Sonnet, never a model, so these two say what
    // an already-open chat will run after the switch; "模型" is what a chat with no choice runs.
    row('Opus 档', text(currentEnv.ANTHROPIC_DEFAULT_OPUS_MODEL), text(nextEnv.ANTHROPIC_DEFAULT_OPUS_MODEL)),
    row('Sonnet 档', text(currentEnv.ANTHROPIC_DEFAULT_SONNET_MODEL), text(nextEnv.ANTHROPIC_DEFAULT_SONNET_MODEL)),
    row('凭据', text(raw.credential_type) || '未配置', profile.credentialKey),
    row(
      'Effort',
      text(current.effortLevel) || text(currentEnv.CLAUDE_CODE_EFFORT_LEVEL),
      text(profile.settings.effortLevel) || text(nextEnv.CLAUDE_CODE_EFFORT_LEVEL)
    ),
    row('上下文', text(currentEnv.CLAUDE_CODE_MAX_CONTEXT_TOKENS), text(nextEnv.CLAUDE_CODE_MAX_CONTEXT_TOKENS))
  ]
  const isCredential = (key: string): boolean => (CREDENTIAL_KEYS as readonly string[]).includes(key)
  const gone = (key: string): boolean => key in currentEnv && !(key in nextEnv) && !isCredential(key)
  const removed = (preserve ? MANAGED_ENV_KEYS : Object.keys(currentEnv)).filter(gone)
  const added = Object.keys(nextEnv).filter((key) => !(key in currentEnv) && !isCredential(key))
  // Beyond env, model and effortLevel a template can carry whole sections; a switch either
  // writes them over the node's or leaves them out.
  const extras = Object.keys(profile.settings).filter((key) => key !== 'env' && key !== 'model' && key !== 'effortLevel')
  const overwritten = preserve ? extras.filter((key) => !skip.includes(key)) : extras
  const kept = preserve ? extras.filter((key) => skip.includes(key)) : []
  return { name, ok: true, rows, removed, added, overwrite: !preserve, overwritten, kept, claudeJson: approve ? 'approve' : 'untouched' }
}
