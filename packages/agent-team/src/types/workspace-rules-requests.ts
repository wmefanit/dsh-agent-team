/** Remote contracts for the Human seat's own view and edit of one Workspace's `rules.md`. */
import type { WorkspaceId } from "@deepseek-ai/dsh-workspace"

/** Which Workspace's rules the Human seat reads. */
export interface AgentTeamWorkspaceRulesRequest {
  readonly workspaceId: WorkspaceId
}

/** One Workspace's rules as stored: the whole text, its size against the budget, and a digest of the bytes that were read. */
export interface AgentTeamWorkspaceRulesResult {
  readonly text: string
  readonly byteSize: number
  readonly maxBytes: number
  readonly exists: boolean
  readonly digest: string
}

/**
 * Human intent to replace one Workspace's rules text. `expectedDigest` is the
 * digest the read returned, so a file that changed in between is refused
 * instead of overwritten with a stale draft.
 */
export interface AgentTeamWorkspaceRulesUpdateRequest {
  readonly workspaceId: WorkspaceId
  readonly text: string
  readonly expectedDigest?: string | undefined
}
