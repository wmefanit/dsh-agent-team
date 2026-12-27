import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { isAgentTeamSource } from './context-source.ts'
import type { AgentTeamProjectRef, AgentTeamThreadRef } from './types.ts'

/** Host-row default for the missing-report reminder master switch. */
export interface MissingReportNudgeConfig {
  readonly enabled: boolean
}

export const DEFAULT_MISSING_REPORT_NUDGE: MissingReportNudgeConfig = Object.freeze({ enabled: true })

/** Summary of the one-shot notice that asks a Member to report back in the source place. */
export const TEAM_MISSING_REPORT_NOTICE_SUMMARY = 'Missing report: reply in the original thread.'

export type MissingReportScope =
  | { readonly kind: 'thread'; readonly threadRef: AgentTeamThreadRef }
  | { readonly kind: 'main'; readonly projectRef: AgentTeamProjectRef }

export interface MissingReportObligation {
  readonly workspaceId: WorkspaceId
  readonly scope: MissingReportScope
  readonly sourceSequence: number
  nudged: boolean
}

export function isMissingReportNotice(message: UserMessage): boolean {
  const source = message.source
  return isAgentTeamSource(source) && source.form === 'notice' && source.summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY
}

/** The model-facing reminder, bounded to the source facts and the one allowed next action. */
export function missingReportReminderText(obligations: readonly MissingReportObligation[]): string {
  const targets = obligations.map(obligation => obligation.scope.kind === 'thread'
    ? `- thread ${obligation.scope.threadRef} (workspace ${obligation.workspaceId}): use team_message action "reply" with this threadRef`
    : `- project ${obligation.scope.projectRef} Main stream (workspace ${obligation.workspaceId}): use team_message action "post" with this projectRef`)
  return [
    '<system-reminder>',
    '你被直接点名或派活后，这一轮结束了但还没有在原帖回结果。请现在只回复原帖，不要做其他事。',
    ...targets,
    '回完即算交差；这条提醒只发一次。',
    '</system-reminder>',
  ].join('\n')
}

const READ_ONLY_TOOLS = new Set(['team_inbox', 'team_view', 'team_thread'])

/** Enforce the reminder turn's single purpose: reply to the owed source, nothing else. */
export function missingReportToolDenial(
  obligations: readonly MissingReportObligation[],
  toolName: string,
  args: unknown,
): string | undefined {
  if (READ_ONLY_TOOLS.has(toolName)) return undefined
  const record = typeof args === 'object' && args !== null ? args as Record<string, unknown> : {}
  if (toolName === 'team_task') {
    const action = typeof record.action === 'string' ? record.action : ''
    return action === 'board' || action === 'list' ? undefined : 'Missing-report reminder turn: only a reply to the original source is allowed.'
  }
  if (toolName === 'team_message') {
    const action = typeof record.action === 'string' ? record.action : ''
    const workspace = typeof record.workspace === 'string' ? record.workspace : undefined
    if (action === 'reply' && typeof record.threadRef === 'string') {
      if (obligations.some(obligation => obligation.scope.kind === 'thread'
        && obligation.scope.threadRef === record.threadRef
        && (workspace === undefined || workspace === obligation.workspaceId))) return undefined
    }
    if (action === 'post' && typeof record.projectRef === 'string') {
      if (obligations.some(obligation => obligation.scope.kind === 'main'
        && obligation.scope.projectRef === record.projectRef
        && (workspace === undefined || workspace === obligation.workspaceId))) return undefined
    }
    return 'Missing-report reminder turn: team_message may only reply/post to the original source.'
  }
  return `Missing-report reminder turn: tool "${toolName}" is disabled; reply to the original source with team_message.`
}
