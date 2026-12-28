import type { AgentTeamInboxActor, AgentTeamMainThreadCard, AgentTeamMemberId, AgentTeamThreadRef } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, IconEditOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps } from './slots.ts'
import type { TeamAvatarHuman } from './TeamAvatarStack.tsx'
import { TeamCountBadge } from './TeamCountBadge.tsx'
import { formatAbsoluteTime, formatInboxTime } from './team-time.ts'
import { plainGist } from './text-gist.ts'
import { TeamThreadTitleDialog, useThreadTitleRename } from './TeamThreadTitleDialog.tsx'
import css from './discussions.module.css'
import conversationCss from './conversation.module.css'

export interface TeamDiscussionsTabProps {
  readonly workspaceId: WorkspaceId
  readonly renameThread: TeamConversationProps['renameThread']
  readonly onRenamed?: () => void | Promise<void>
  /** Taskless Thread cards from the Main stream projection, newest activity first. */
  readonly discussions: readonly AgentTeamMainThreadCard[] | undefined
  readonly loading: boolean
  readonly error: string | undefined
  readonly onRetry: () => void
  readonly unreadByThread: ReadonlyMap<AgentTeamThreadRef, number>
  readonly human: TeamAvatarHuman | undefined
  readonly humanMemberId: AgentTeamMemberId | undefined
  readonly memberOf: (memberId: AgentTeamMemberId) => { readonly handle: string } | undefined
  readonly onOpen: (threadRef: AgentTeamThreadRef) => void
  readonly panelId: string
  readonly labelledBy: string
  readonly t: TeamConversationProps['t']
}

function actorName(actor: AgentTeamInboxActor, human: TeamAvatarHuman | undefined, humanMemberId: AgentTeamMemberId | undefined,
  memberOf: TeamDiscussionsTabProps['memberOf'], unknown: string): string {
  if (human !== undefined && actor.memberId === humanMemberId) return human.name
  const handle = memberOf(actor.memberId)?.handle
  if (handle !== undefined) return `@${handle}`
  if (actor.name === '') return unknown
  return actor.name.startsWith('@') ? actor.name : `@${actor.name}`
}

function DiscussionRow({ card, unread, human, humanMemberId, memberOf, t, onOpen, onEdit }: {
  readonly card: AgentTeamMainThreadCard
  readonly unread: number
  readonly human: TeamAvatarHuman | undefined
  readonly humanMemberId: AgentTeamMemberId | undefined
  readonly memberOf: TeamDiscussionsTabProps['memberOf']
  readonly t: TeamConversationProps['t']
  readonly onOpen: () => void
  readonly onEdit: () => void
}) {
  const title = plainGist(card.anchor.preview)
  const initiator = card.participants.find(actor => actor.memberId === card.anchor.sender)
    ?? { memberId: card.anchor.sender, name: '' }
  const initiatorText = t('discussionInitiator', { name: actorName(initiator, human, humanMemberId, memberOf, t('memberUnknown')) })
  const participantsText = t('cardParticipants', { count: card.participants.length })
  const repliesText = t('cardReplies', { count: card.replyCount })
  const label = [
    t('openDiscussionCard', { title }),
    initiatorText,
    participantsText,
    repliesText,
    unread > 0 ? t('cardUnread') : undefined,
  ].filter((part): part is string => part !== undefined).join(' · ')
  return <div className={css.rowWrap}>
    <button
      type="button"
      className={css.row}
      data-team-discussion-ref={card.threadRef}
      aria-label={label}
      onClick={onOpen}
    >
      <span className={css.rowHead}>
        <span className={css.title} title={title}>{title}</span>
        <TeamCountBadge count={unread} />
      </span>
      <span className={css.meta}>
        <span>{initiatorText}</span>
        <span>{participantsText}</span>
        <span>{repliesText}</span>
        <time dateTime={card.newestOccurredAt} title={formatAbsoluteTime(card.newestOccurredAt)}>{formatInboxTime(card.newestOccurredAt, t)}</time>
      </span>
    </button>
    <Button
      size="sm"
      variant="outline"
      className={css.rowEdit}
      icon={<IconEditOutlineRegular size={14} />}
      aria-haspopup="dialog"
      aria-label={t('editThreadTitleFor', { title })}
      onClick={onEdit}
    />
  </div>
}

/** The Project's taskless Threads: the same card the Main stream draws, listed apart from Tasks by latest activity. */
export function TeamDiscussionsTab({ workspaceId, renameThread, onRenamed, discussions, loading, error, onRetry, unreadByThread, human, humanMemberId, memberOf, onOpen, panelId, labelledBy, t }: TeamDiscussionsTabProps) {
  const titleRename = useThreadTitleRename(renameThread, onRenamed)
  return <section id={panelId} role="tabpanel" aria-labelledby={labelledBy} className={css.panel} data-team-discussions>
    <div className={css.column}>
      {loading && <div className={conversationCss.emptySurface}>
        <p className={conversationCss.loadingState}><span className={conversationCss.loadingMark} aria-hidden="true" />{t('discussionsLoading')}</p>
      </div>}
      {!loading && error !== undefined && <div className={conversationCss.errorState} role="alert">
        <span>{t('discussionsFailed', { message: error })}</span>
        <Button size="sm" variant="outline" onClick={onRetry}>{t('retry')}</Button>
      </div>}
      {!loading && error === undefined && discussions !== undefined && discussions.length === 0 && <div className={conversationCss.emptySurface}>
        <div className={conversationCss.emptyState}>
          <strong>{t('discussionsEmpty')}</strong>
          <span>{t('discussionsEmptyHint')}</span>
        </div>
      </div>}
      {!loading && error === undefined && (discussions ?? []).map(card => <DiscussionRow
        key={card.threadRef}
        card={card}
        unread={unreadByThread.get(card.threadRef) ?? 0}
        human={human}
        humanMemberId={humanMemberId}
        memberOf={memberOf}
        t={t}
        onOpen={() => { onOpen(card.threadRef) }}
        onEdit={() => { titleRename.open({ workspaceId, threadRef: card.threadRef, title: plainGist(card.anchor.preview) }) }}
      />)}
    </div>
    {titleRename.target !== undefined && <TeamThreadTitleDialog
      target={titleRename.target}
      pending={titleRename.pending}
      error={titleRename.error}
      onClose={titleRename.close}
      onSave={title => { void titleRename.save(title) }}
      t={t}
    />}
  </section>
}
