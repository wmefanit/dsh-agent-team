/**
 * The settings page's Workspace rules face: the Workspace list the picker
 * offers plus the two Human-only Remotes that read and replace one Workspace's
 * `rules.md`. The Host decides everything else — the file path, the 8 KiB
 * budget, and the digest a write names so a stale draft cannot overwrite a
 * concurrent edit.
 */
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentTeamWorkspaceRulesResult, AgentTeamWorkspaceRulesUpdateRequest } from '@contexera/dsh-agent-team/types'

/** The subset of one Workspace row the rules picker shows. */
export interface TeamWorkspaceRulesWorkspace {
  readonly workspaceId: WorkspaceId
  readonly title: string
  readonly path: string
}

export interface TeamWorkspaceRulesFace {
  getWorkspaces(): readonly TeamWorkspaceRulesWorkspace[]
  subscribeWorkspaces(listener: () => void): () => void
  load(workspaceId: WorkspaceId): Promise<RemoteResult<AgentTeamWorkspaceRulesResult>>
  save(request: AgentTeamWorkspaceRulesUpdateRequest): Promise<RemoteResult<AgentTeamWorkspaceRulesResult>>
}

/**
 * Build the face over the Client Workspace projection and the generated Team
 * Remote. Kept here rather than in `index.ts` so the settings section and its
 * tests share one shape.
 */
export function createWorkspaceRulesFace(
  workspaces: {
    getSnapshot(): { readonly items: readonly { readonly workspaceId: WorkspaceId; readonly title: string; readonly path: string }[] }
    subscribe(listener: () => void): () => void
  },
  remote: {
    load: (workspaceId: WorkspaceId) => Promise<RemoteResult<AgentTeamWorkspaceRulesResult>>
    save: (request: AgentTeamWorkspaceRulesUpdateRequest) => Promise<RemoteResult<AgentTeamWorkspaceRulesResult>>
  },
): TeamWorkspaceRulesFace {
  type Snapshot = ReturnType<typeof workspaces.getSnapshot>
  let source: Snapshot | undefined
  let mapped: readonly TeamWorkspaceRulesWorkspace[] | undefined
  // `useSyncExternalStore` compares snapshots by identity, so the mapped list
  // is cached until the Workspace projection itself changes; a fresh array on
  // every read would make React re-render forever.
  const getWorkspaces = (): readonly TeamWorkspaceRulesWorkspace[] => {
    const snapshot = workspaces.getSnapshot()
    if (snapshot === source && mapped !== undefined) return mapped
    source = snapshot
    mapped = snapshot.items.map(item => ({
      workspaceId: item.workspaceId,
      title: item.title,
      path: item.path,
    }))
    return mapped
  }
  return {
    getWorkspaces,
    subscribeWorkspaces: listener => workspaces.subscribe(listener),
    load: workspaceId => remote.load(workspaceId),
    save: request => remote.save(request),
  }
}
