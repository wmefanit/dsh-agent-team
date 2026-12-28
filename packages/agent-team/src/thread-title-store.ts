/**
 * Display titles for Threads, kept outside the append-only Team ledger. A
 * rename is presentation metadata, never a collaboration fact: it does not
 * rewrite the anchor Message, move a Task, or change `rulesVersion`. Removing
 * these rows only restores the default title derived from the anchor Message.
 * @module @contexera/dsh-agent-team/thread-title-store
 */

import { z } from 'zod'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { AgentTeamThreadRef } from './types/entities.ts'

/** Longest accepted display title, counted in UTF-16 code units (the same unit the Client input caps). */
export const THREAD_TITLE_MAX_LENGTH = 200

/** One durable Thread display title, versioned globally so every successful rename advances the change cursor. */
export interface AgentTeamThreadTitleRecord {
  readonly threadRef: AgentTeamThreadRef
  readonly title: string
  readonly revision: number
  readonly updatedAt: string
}

const threadRefSchema = z.string().regex(/^thread:[^:]+$/).transform(value => value as AgentTeamThreadRef)

const threadTitleRecordSchema = z.object({
  threadRef: threadRefSchema,
  title: z.string().min(1).max(THREAD_TITLE_MAX_LENGTH),
  revision: z.number().int().positive(),
  updatedAt: z.string().datetime(),
}).strict().transform((value): AgentTeamThreadTitleRecord => Object.freeze({
  threadRef: value.threadRef,
  title: value.title,
  revision: value.revision,
  updatedAt: value.updatedAt,
}))

/** Thread titles live in their own disposable storage domain, never in the `agent_team` operation table. */
export const threadTitleDomainSpec = defineDomain({
  name: 'agent_team_thread_titles',
  version: 1,
  tables: {
    titles: domainTable<AgentTeamThreadRef, AgentTeamThreadTitleRecord>(threadTitleRecordSchema),
  },
})

/** Trim and validate one requested title; the Host owns this rule so every caller passes the same gate. */
export function normalizeThreadTitle(value: string): string {
  const title = value.trim()
  if (title.length === 0) throw new Error('Thread title cannot be empty')
  if (title.length > THREAD_TITLE_MAX_LENGTH) throw new Error(`Thread title must be at most ${THREAD_TITLE_MAX_LENGTH} characters`)
  return title
}

/** Typed view of the title table; kept thin so the Host owns lifecycle and change emission. */
export class ThreadTitleStore {
  constructor(
    private readonly table: KvTable<AgentTeamThreadRef, AgentTeamThreadTitleRecord>,
  ) {}

  entries(): IterableIterator<[AgentTeamThreadRef, AgentTeamThreadTitleRecord]> {
    return this.table.entries()
  }

  get(threadRef: AgentTeamThreadRef): AgentTeamThreadTitleRecord | undefined {
    return this.table.get(threadRef)
  }

  async put(record: AgentTeamThreadTitleRecord): Promise<void> {
    await this.table.put(record.threadRef, record)
  }
}
