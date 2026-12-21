// Servers Orca has projects on that this plugin has no node for yet. Pure: it works on facts
// the worker gathers (Orca's projects and hosts, the SSH config, the plugin's nodes).
import type { EnvironmentFact, HostFact, SshHost } from './import.ts'
import type { Node } from './model.ts'

export type CandidateProject = { name: string; path: string }

/** A server with projects in Orca that could become a node. */
export type Candidate = {
  /** Orca's id for the host (`ssh:…` or `runtime:…`): what the plugin remembers when dismissed. */
  hostId: string
  /** What `ssh` is given: a ~/.ssh/config alias when there is one, else the host's name in Orca. */
  host: string
  /** The name a node would get: the host's name in Orca. */
  name: string
  connected: boolean
  /** False when neither the name nor its address is in ~/.ssh/config: ssh may need a user or a key. */
  known: boolean
  projects: CandidateProject[]
}

export type CandidateFacts = {
  /** `orca host list --json`. */
  hosts: HostFact[]
  /** `orca environment list --json`, for projects on a paired Orca server. */
  environments: EnvironmentFact[]
  /**
   * The projects on each Orca host, keyed by Orca's host id: `ssh:<target id>` for an SSH target,
   * `runtime:<environment id>` for a paired Orca server. The local host is not a candidate.
   */
  groups: { hostId: string; projects: CandidateProject[] }[]
  nodes: Node[]
  sshHosts: SshHost[]
  /** hostIds (or names) the person chose not to be offered. */
  dismissed: string[]
}

/** The address a target stands for: what its ssh_config block says, else the target itself. */
function addressOf(target: string, sshHosts: SshHost[]): string {
  const lower = target.toLowerCase()
  const host = sshHosts.find((candidate) => candidate.alias.toLowerCase() === lower)
  return (host?.hostName ?? target).toLowerCase()
}

/**
 * The hosts to offer, one per host that has projects, is not already a node and was not
 * dismissed. A host Orca reaches in a way this plugin cannot name over ssh is left out.
 */
export function resolveCandidates(facts: CandidateFacts): Candidate[] {
  const sshById = new Map(facts.hosts.filter((host) => host.kind === 'ssh').map((host) => [host.id, host]))
  const environmentById = new Map<string, CandidateFacts['environments'][number]>()
  for (const environment of facts.environments) {
    environmentById.set(environment.id, environment)
    if (environment.runtimeId) environmentById.set(environment.runtimeId, environment)
  }

  const candidates: Candidate[] = []
  for (const { hostId, projects } of facts.groups) {
    let name: string | undefined
    let connected = false
    const sshId = hostId.startsWith('ssh:') ? hostId.slice(4) : null
    const runtimeId = hostId.startsWith('runtime:') ? hostId.slice(8) : null
    const target = sshId ? sshById.get(sshId) : undefined
    if (target) {
      name = target.name
      connected = target.connected === true
    } else if (runtimeId) {
      // A paired Orca server: the SSH target its tunnel runs over, else the server's own name.
      const environment = environmentById.get(runtimeId)
      const via = environment?.sshTargetId ? sshById.get(environment.sshTargetId) : undefined
      name = via?.name ?? environment?.name
      connected = via?.connected === true
    }
    if (!name) continue

    const lower = name.toLowerCase()
    const alias = facts.sshHosts.find((host) => host.alias.toLowerCase() === lower)
    const byAddress = facts.sshHosts.find((host) => host.hostName?.toLowerCase() === lower)
    const host = alias?.alias ?? byAddress?.alias ?? name
    const covered = facts.nodes.some(
      (node) =>
        node.name === name ||
        node.name === host ||
        node.host.toLowerCase() === lower ||
        node.host.toLowerCase() === host.toLowerCase() ||
        addressOf(node.host, facts.sshHosts) === addressOf(host, facts.sshHosts)
    )
    if (covered) continue
    if (facts.dismissed.includes(hostId) || facts.dismissed.includes(name)) continue
    candidates.push({ hostId, host, name, connected, known: Boolean(alias || byAddress), projects })
  }
  return candidates.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}

/** The node a candidate becomes once the person confirms it. */
export function candidateNode(candidate: Candidate): Node {
  return { name: candidate.name, host: candidate.host, user: '', port: 0, identityFile: '', remoteHome: '' }
}
