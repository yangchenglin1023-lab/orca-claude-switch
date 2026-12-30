// The panel <-> worker contract, declared once: src/panel/* and src/worker.ts all read it.
// Every name starts with `cs.` (Claude Switch).
import type { Candidate } from './candidates.ts'
import type { BackupsView, ImportResult, Job, JobItemState, Node, NodeStatus, Options, OrcaHost, Profile, StateView } from './model.ts'
import type { NodePreview } from './preview.ts'

export type LegacyPreview = {
  path: string
  found: boolean
  nodes: string[]
  profiles: { name: string; baseUrl: string; model: string; hasSecret: boolean }[]
  /** Whether the standalone app's key store file is there. The preview only looks at its name. */
  keyStore: boolean
}

export type SshCandidates = { path: string; aliases: string[]; error?: string }

/** Servers Orca has projects on that are not nodes yet. */
export type CandidatesView = { candidates: Candidate[]; scannedAt: number | null; error?: string }

/** One finished switch, as kept for the record. */
export type HistoryEntry = {
  id: string
  profile: string
  startedAt: number
  finishedAt: number
  cancelled: boolean
  items: { name: string; state: JobItemState; error?: string }[]
}

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Everything the panel draws from: nodes, profiles (without their keys), options. */
    'cs.state': { output: StateView }
    /** Replaces the options; a field left out keeps its value. */
    'cs.options.set': { input: Partial<Options>; output: StateView }

    /** Adds or replaces a node; `originalName` names the one being edited. */
    'cs.node.save': { input: { node: Node; originalName?: string }; output: StateView }
    'cs.node.delete': { input: { name: string }; output: StateView }
    /** Adds several nodes at once (from the SSH config or Orca's host list). */
    'cs.node.addMany': { input: { nodes: Node[] }; output: ImportResult }
    /** Reads one node's current config; changes nothing on it. */
    'cs.node.test': { input: { name: string }; output: NodeStatus }
    /** Reads every node, or the named ones, in parallel. */
    'cs.status.refresh': { input: { names?: string[] } | undefined; output: { statuses: NodeStatus[] } }

    /** Starts switching the named nodes to a profile; answers at once with the job. */
    'cs.switch.start': {
      input: { names: string[]; profile: string; preserveRemote?: boolean; applyProtected?: boolean; verify?: boolean; approveKey?: boolean }
      output: { job: Job }
    }
    'cs.job.get': { input: { jobId?: string } | undefined; output: { job: Job | null } }
    'cs.job.cancel': { input: { jobId: string }; output: { ok: boolean } }
    /** What switching the named nodes to a profile would change on each; reads only. */
    'cs.switch.preview': {
      input: { names: string[]; profile: string; preserveRemote?: boolean; applyProtected?: boolean; approveKey?: boolean }
      output: { items: NodePreview[] }
    }
    /** The finished switches this plugin remembers, newest first. */
    'cs.history': { output: { entries: HistoryEntry[] } }
    'cs.history.clear': { output: { entries: HistoryEntry[] } }

    /** Servers with projects in Orca that are not nodes yet; scanned now. */
    'cs.candidates': { output: CandidatesView }
    /** Turns one candidate into a node. */
    'cs.candidates.add': { input: { hostId: string }; output: { state: StateView; candidates: Candidate[] } }
    /** Never offers a host again. */
    'cs.candidates.dismiss': { input: { hostId: string }; output: CandidatesView }

    /** Saves a profile; `secret` empty or absent keeps the stored key. */
    'cs.profile.save': {
      input: { name: string; originalName?: string; profile: Profile; secret?: string }
      output: StateView
    }
    'cs.profile.delete': { input: { name: string }; output: StateView }
    /**
     * Puts a template in the holding shelf, or takes it back out. Nothing else changes: the
     * template and its key stay, and nodes already on it are still recognised.
     */
    'cs.profile.shelve': { input: { name: string; shelved: boolean }; output: StateView }
    /**
     * Saves a node's current settings.json as a new profile, without its key. Its hooks,
     * statusLine and modelSettings come along only when `includeProtected` says so.
     */
    'cs.profile.fromNode': { input: { node: string; name: string; includeProtected?: boolean }; output: StateView }

    'cs.backups.list': { input: { name: string }; output: BackupsView }
    'cs.backups.restore': {
      input: { name: string; settingsBackup?: string; claudeJsonBackup?: string }
      output: { restored: string[]; previousBackups: string[]; status: NodeStatus }
    }

    /** What the standalone ClaudeRemoteSwitch app has, before importing any of it. */
    'cs.import.legacy.preview': { output: LegacyPreview }
    /** Copies the standalone app's nodes, profiles and (optionally) its API keys. */
    'cs.import.legacy': { input: { withSecrets: boolean }; output: ImportResult }
    /** The host aliases in ~/.ssh/config. */
    'cs.import.sshConfig': { output: SshCandidates }
    /** The SSH targets Orca itself knows. */
    'cs.orcaHosts': { output: { hosts: OrcaHost[]; error?: string } }
  }
  interface PluginPanelEvents {
    /** A switch job moved on; sent at most a few times a second, and once at the end. */
    'cs.job.updated': { job: Job }
    /** Nodes, profiles or options changed; the panel asks for the state again. */
    'cs.state.changed': { reason: string }
    /** One node's config was read; sent as each one answers. */
    'cs.status.updated': { status: NodeStatus }
    /** The servers offered as candidates changed (a project was added in Orca, a node was added). */
    'cs.candidates.changed': { candidates: Candidate[] }
  }
}
