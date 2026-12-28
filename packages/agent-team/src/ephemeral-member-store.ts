/**
 * Sidecar store for one-shot ephemeral Members. The ledger keeps every durable
 * Team fact; this store only records which Thread a temporary Member belongs
 * to and when it last finished work, so the Host can archive idle ephemerals
 * without touching the 0.2 ledger schema or rules version.
 * @module @contexera/dsh-agent-team/ephemeral-member-store
 */

import { z } from 'zod'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId, AgentTeamProjectRef, AgentTeamThreadRef } from './types.ts'

/** Default idle window before an ephemeral Member archives itself: 24 hours. */
export const DEFAULT_EPHEMERAL_IDLE_MS = 24 * 60 * 60 * 1000

/** Built-in one-shot roles a Human can dispatch without first naming an existing Member. */
export interface EphemeralMemberTemplate {
  readonly id: string
  readonly label: string
  readonly description: string
}

export const EPHEMERAL_MEMBER_TEMPLATES: readonly EphemeralMemberTemplate[] = Object.freeze([
  Object.freeze({ id: 'reviewer', label: '审查员', description: '对指定内容做一次独立审查，给出问题与建议。' }),
  Object.freeze({ id: 'blind-reviewer', label: '盲审员', description: '在不知道作者身份的前提下独立评审，只依据给定材料下结论。' }),
  Object.freeze({ id: 'tester', label: '测试员', description: '按给定范围验证行为并回报结果。' }),
])

export const DEFAULT_EPHEMERAL_TEMPLATE_ID = 'reviewer'

/** Host-row settings for ephemeral Members. `idleMs` is the quiet window before auto-archival. */
export interface EphemeralMemberConfig {
  readonly idleMs: number
}

export const DEFAULT_EPHEMERAL_MEMBER: EphemeralMemberConfig = Object.freeze({ idleMs: DEFAULT_EPHEMERAL_IDLE_MS })

/**
 * The durable scope of one ephemeral Member: it works only inside `threadRef`
 * of `projectRef`, and `lastActiveAt` is the completion time of its latest
 * response. `archivedAt` mirrors the ledger archive state so the Client can
 * hide archived ephemerals without inspecting lifecycle rows.
 */
export interface AgentTeamEphemeralMemberScope {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  /** Absent for a Member-wide temporary (the Human's switch): it works in every Thread it takes part in. */
  readonly threadRef?: AgentTeamThreadRef
  readonly projectRef?: AgentTeamProjectRef
  readonly sourceMemberId?: AgentTeamMemberId
  readonly templateId?: string
  readonly baseHandle: string
  readonly createdAt: string
  readonly lastActiveAt: string
  /** Member-wide temporary only: the Thread it last took work in. A wake for another Thread resets its context first. */
  readonly lastThreadRef?: AgentTeamThreadRef
  readonly archivedAt?: string
}

const scopeSchema = z.object({
  memberId: z.string().min(1).transform(value => value as AgentTeamMemberId),
  workspaceId: z.string().min(1).transform(value => value as WorkspaceId),
  threadRef: z.string().regex(/^thread:[^:]+$/).transform(value => value as AgentTeamThreadRef).optional(),
  projectRef: z.string().regex(/^project:[^:]+$/).transform(value => value as AgentTeamProjectRef).optional(),
  sourceMemberId: z.string().min(1).transform(value => value as AgentTeamMemberId).optional(),
  templateId: z.string().min(1).optional(),
  baseHandle: z.string().min(1),
  createdAt: z.string().datetime(),
  lastActiveAt: z.string().datetime(),
  lastThreadRef: z.string().regex(/^thread:[^:]+$/).transform(value => value as AgentTeamThreadRef).optional(),
  archivedAt: z.string().datetime().optional(),
}).strict().transform((value): AgentTeamEphemeralMemberScope => Object.freeze({
  memberId: value.memberId,
  workspaceId: value.workspaceId,
  ...(value.threadRef === undefined ? {} : { threadRef: value.threadRef }),
  ...(value.projectRef === undefined ? {} : { projectRef: value.projectRef }),
  ...(value.sourceMemberId === undefined ? {} : { sourceMemberId: value.sourceMemberId }),
  ...(value.templateId === undefined ? {} : { templateId: value.templateId }),
  baseHandle: value.baseHandle,
  createdAt: value.createdAt,
  lastActiveAt: value.lastActiveAt,
  ...(value.lastThreadRef === undefined ? {} : { lastThreadRef: value.lastThreadRef }),
  ...(value.archivedAt === undefined ? {} : { archivedAt: value.archivedAt }),
}))

export const ephemeralMemberDomainSpec = defineDomain({
  name: 'agent_team_ephemeral_members',
  version: 1,
  tables: {
    members: domainTable<AgentTeamMemberId, AgentTeamEphemeralMemberScope>(scopeSchema),
  },
})

/** The sidecar table wrapper: pure scope lookups and last-activity bookkeeping. */
export class EphemeralMemberStore {
  constructor(private readonly table: KvTable<AgentTeamMemberId, AgentTeamEphemeralMemberScope>) {}

  get(memberId: AgentTeamMemberId): AgentTeamEphemeralMemberScope | undefined {
    return this.table.get(memberId)
  }

  list(): readonly AgentTeamEphemeralMemberScope[] {
    return Object.freeze([...this.table.entries()].map(([, scope]) => scope))
  }

  async put(scope: AgentTeamEphemeralMemberScope): Promise<void> {
    await this.table.put(scope.memberId, Object.freeze({ ...scope }))
  }

  /** Record a completed response; an archived ephemeral stays archived. */
  async touch(memberId: AgentTeamMemberId, at: string): Promise<void> {
    const current = this.get(memberId)
    if (current === undefined || current.archivedAt !== undefined) return
    await this.put({ ...current, lastActiveAt: at })
  }

  /** Forget one record: the Member is an ordinary Member again. */
  async remove(memberId: AgentTeamMemberId): Promise<boolean> {
    return this.table.delete(memberId)
  }

  /** Mirror the ledger archive state into the sidecar once. */
  async markArchived(memberId: AgentTeamMemberId, at: string): Promise<void> {
    const current = this.get(memberId)
    if (current === undefined || current.archivedAt !== undefined) return
    await this.put({ ...current, archivedAt: at })
  }
}
