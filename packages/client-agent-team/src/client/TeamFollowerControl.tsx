import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentTeamFollower, AgentTeamFollowerReason, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { Button, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives'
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

/** Gap between the trigger and the popover, and the least distance a popover keeps from the viewport edge. */
const POPOVER_GAP = 6
const VIEWPORT_INSET = 8

interface PopoverPosition {
  readonly left: number
  readonly top: number
}

/**
 * Seat the popover inside the viewport: prefer the trigger's left edge, slide left when that
 * would cross the right edge, then clamp so neither side leaves a narrow screen; below the
 * trigger unless only the space above it fits.
 */
export function placePopover(anchor: HTMLElement, panel: HTMLElement): PopoverPosition {
  const rect = anchor.getBoundingClientRect()
  const width = panel.offsetWidth
  const height = panel.offsetHeight
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight
  let left = rect.left
  if (left + width > viewportWidth - VIEWPORT_INSET) left = rect.right - width
  left = Math.max(VIEWPORT_INSET, Math.min(left, viewportWidth - VIEWPORT_INSET - width))
  let top = rect.bottom + POPOVER_GAP
  if (top + height > viewportHeight - VIEWPORT_INSET && rect.top - POPOVER_GAP - height >= VIEWPORT_INSET) {
    top = rect.top - POPOVER_GAP - height
  }
  top = Math.max(VIEWPORT_INSET, Math.min(top, viewportHeight - VIEWPORT_INSET - height))
  return { left, top }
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
  const [position, setPosition] = useState<PopoverPosition>()
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const reasons = new Map((details ?? []).map(entry => [entry.memberId, entry.reason]))
  const humanId = humanMemberId ?? HUMAN_MEMBER_ID
  const rows = followers.map(memberId => ({
    memberId,
    reason: reasons.get(memberId) ?? (memberId === humanId ? 'project-owner' : 'self'),
  }))

  useDismissOnOutsidePointer(rootRef, open, setOpen, panelRef)

  const reposition = useCallback((): void => {
    const anchor = rootRef.current
    const panel = panelRef.current
    if (anchor === null || panel === null) return
    const next = placePopover(anchor, panel)
    setPosition(current => current !== undefined && current.left === next.left && current.top === next.top ? current : next)
  }, [])

  // Measure after the panel mounts and again whenever its content, the viewport or a scroll ancestor moves it.
  useLayoutEffect(() => {
    if (!open) {
      setPosition(undefined)
      return
    }
    reposition()
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [open, reposition, rows.length, error])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open])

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

  return <div ref={rootRef} className={css.control}>
    <Button size="sm" variant="outline" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(current => !current) }}>
      {t('followersCount', { count: rows.length })}
    </Button>
    {open && createPortal(<div ref={panelRef} className={css.popover} role="dialog" aria-label={t('followersLabel')}
      style={position === undefined ? { visibility: 'hidden' } : { left: position.left, top: position.top }}>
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
    </div>, document.body)}
  </div>
}
