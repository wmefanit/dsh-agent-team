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
    'If team_message is an on-demand capability, use capability action "describe" for its schema or action "call" with name "team_message" and the reply/post arguments in args.',
    '回完即算交差；这条提醒只发一次。',
    '</system-reminder>',
  ].join('\n')
}

const READ_ONLY_TOOLS = new Set(['team_inbox', 'team_view', 'team_thread'])
const REMINDER_CAPABILITIES = new Set([...READ_ONLY_TOOLS, 'team_task', 'team_message'])

/** Enforce the reminder turn's single purpose: reply to the owed source, nothing else. */
export function missingReportToolDenial(
  obligations: readonly MissingReportObligation[],
  toolName: string,
  args: unknown,
): string | undefined {
  if (READ_ONLY_TOOLS.has(toolName)) return undefined
  const record = typeof args === 'object' && args !== null ? args as Record<string, unknown> : {}
  if (toolName === 'capability') {
    const denial = 'Missing-report reminder turn: capability may only describe allowed Team tools or call them to read/reply to the original source.'
    if (record.action === 'describe') {
      const selected = record.names ?? record.name
      const names = Array.isArray(selected) ? selected : [selected]
      return names.length > 0 && names.every(name => typeof name === 'string' && REMINDER_CAPABILITIES.has(name))
        ? undefined : denial
    }
    if (record.action !== 'call') return denial
    // Match the proxy's calls-first dispatch. Validate the entire batch before
    // execution so a permitted reply cannot smuggle a second, unrelated write.
    const calls = Array.isArray(record.calls) ? record.calls : [{ name: record.name, args: record.args }]
    if (calls.length === 0) return denial
    for (const call of calls) {
      if (typeof call !== 'object' || call === null) return denial
      const target = call as Record<string, unknown>
      if (typeof target.name !== 'string' || !REMINDER_CAPABILITIES.has(target.name)) return denial
      const innerDenial = missingReportToolDenial(obligations, target.name, target.args)
      if (innerDenial !== undefined) return innerDenial
    }
    return undefined
  }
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
