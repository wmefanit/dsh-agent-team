import { useState } from 'react'
import type { AgentTeamFollower, AgentTeamFollowerReason, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps } from './slots.ts'
import { HUMAN_MEMBER_ID } from './message-mentions.ts'
import css from './follower.module.css'

interface TeamFollowerControlProps {
  /** The Host's current follower ids, in projection order. */
  readonly followers: readonly AgentTeamMemberId[]
  /** Why each follower is on the list; absent only from an older Host answer. */
  readonly details?: readonly AgentTeamFollower[] | undefined
  readonly humanMemberId?: AgentTeamMemberId | undefined
  readonly memberName: (memberId: AgentTeamMemberId) => string
  /** Ends one follower's Attention; the caller re-reads the Host before painting the result. */
  readonly onRemove: (memberId: AgentTeamMemberId) => Promise<void>
  readonly t: TeamConversationProps['t']
}

function reasonLabel(reason: AgentTeamFollowerReason, t: TeamConversationProps['t']): string {
  switch (reason) {
    case 'project-owner': return t('followerReasonProjectOwner')
    case 'claim': return t('followerReasonClaim')
    default: return t('followerReasonSelf')
  }
}

/**
 * The Human's view of who currently follows a Thread or a Project's Main stream.
 * The count and list are derived from the Host's projection, never from an
 * optimistic click, so a refused removal leaves the same list on screen.
 */
export function TeamFollowerControl({ followers, details, humanMemberId, memberName, onRemove, t }: TeamFollowerControlProps) {
  const [open, setOpen] = useState(false)
  const [pendingId, setPendingId] = useState<AgentTeamMemberId>()
  const [error, setError] = useState<string>()
  const reasons = new Map((details ?? []).map(entry => [entry.memberId, entry.reason]))
  const humanId = humanMemberId ?? HUMAN_MEMBER_ID
  const rows = followers.map(memberId => ({
    memberId,
    reason: reasons.get(memberId) ?? (memberId === humanId ? 'project-owner' : 'self'),
  }))

  const remove = async (memberId: AgentTeamMemberId): Promise<void> => {
    if (pendingId !== undefined) return
    setPendingId(memberId)
    setError(undefined)
    try {
      await onRemove(memberId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPendingId(undefined)
    }
  }

  return <div className={css.control}>
    <Button size="sm" variant="outline" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(current => !current) }}>
      {t('followersCount', { count: rows.length })}
    </Button>
    {open && <div className={css.popover} role="dialog" aria-label={t('followersLabel')}>
      {rows.length === 0
        ? <p className={css.empty}>{t('followersEmpty')}</p>
        : <ul className={css.list}>
          {rows.map(row => <li key={row.memberId} className={css.row} data-team-follower={row.memberId}>
            <span className={css.name}>{memberName(row.memberId)}</span>
            <span className={css.reason}>{reasonLabel(row.reason, t)}</span>
            {row.memberId !== humanId && <Button size="sm" variant="outline" disabled={pendingId !== undefined}
              onClick={() => { void remove(row.memberId) }}>
              {pendingId === row.memberId ? t('followerRemoving') : t('removeFollower')}
            </Button>}
          </li>)}
        </ul>}
      {error !== undefined && <p className={css.error} role="alert">{error}</p>}
    </div>}
  </div>
}
