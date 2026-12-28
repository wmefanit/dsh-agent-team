import { useEffect, useState, type CSSProperties } from 'react'
import { Button, IconQuestionOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamMemberId,
  AgentTeamProject,
  AgentTeamProjectOwnerRequest,
  AgentTeamProjectOwnerResult,
  AgentTeamProjectOwnerUpdateRequest,
} from '@contexera/dsh-agent-team/types'
import type { TeamSidebarProps } from './slots.ts'
import { TeamMemberRow } from './TeamMemberRow.tsx'
import { TeamMarkdownEditor } from './TeamMarkdownEditor.tsx'
import { HUMAN_MEMBER_ID } from './message-mentions.ts'
import { identityInitial, memberHue } from './team-formatters.ts'
import { useAvatarImage } from './avatar-image.ts'
import { mintRequestId } from './requests.ts'
import { useHumanIdentity } from './human-identity.ts'
import createCss from './create.module.css'
import rowCss from './member-row.module.css'
import sidebarCss from './sidebar.module.css'

type OwnerWrite = (request: AgentTeamProjectOwnerRequest) => Promise<RemoteResult<AgentTeamProjectOwnerResult>>
type OwnerUpdate = (request: AgentTeamProjectOwnerUpdateRequest) => Promise<RemoteResult<AgentTeamProjectOwnerResult>>

/**
 * Owners and responsibilities in two panes: the left pane adds or removes an
 * owner (the Human is fixed and has no controls), the right pane edits the
 * selected owner's responsibility in the shared Markdown editor and saves it on
 * its own. A narrow dialog stacks the panes into one column; the list still
 * selects, and the editor follows below.
 */
export function TeamProjectOwners({ project, members, ownerIds, responsibilities, addProjectOwner, removeProjectOwner, updateProjectOwner, humanIdentity, onCommitted, t }: {
  readonly project: AgentTeamProject
  readonly members: readonly AgentTeamClientMemberStatus[]
  readonly ownerIds: ReadonlySet<AgentTeamMemberId>
  /** What each Agent owner answers for; a missing entry is unspecified, which is a fact about the grant and not a fault. */
  readonly responsibilities: ReadonlyMap<AgentTeamMemberId, string>
  readonly addProjectOwner: OwnerWrite
  readonly removeProjectOwner: OwnerWrite
  readonly updateProjectOwner: OwnerUpdate
  readonly humanIdentity: TeamSidebarProps['humanIdentity']
  readonly onCommitted: () => Promise<void> | void
  readonly t: TeamSidebarProps['t']
}) {
  const identity = useHumanIdentity(humanIdentity)
  const humanName = identity.name ?? t('human')
  const humanImage = useAvatarImage(identity.avatarUrl)
  const [pending, setPending] = useState<AgentTeamMemberId>()
  const [error, setError] = useState<string>()
  // Which owner the right pane edits; undefined means none is selected yet.
  const [selected, setSelected] = useState<AgentTeamMemberId>()
  const [draft, setDraft] = useState('')
  const [outcome, setOutcome] = useState<{ text: string; failure: boolean }>()
  const owners = members.filter(status => ownerIds.has(status.member.memberId))
  const eligible = members.filter(status => !ownerIds.has(status.member.memberId)
    && (status.member.state === 'enabled' || status.member.state === 'suspended')
    && status.workspaceIds.includes(project.workspaceId))
  const ownerIdsKey = owners.map(status => status.member.memberId).join(',')
  const selectedOwner = owners.find(status => status.member.memberId === selected)
  const selectedId = selectedOwner?.member.memberId
  const storedResponsibility = selectedId === undefined ? undefined : responsibilities.get(selectedId) ?? ''
  // A removed owner (or the first load) leaves the pane pointing at nothing or
  // the next owner; the draft always starts from the stored text, never a guess.
  useEffect(() => {
    if (selectedId !== undefined) return
    setSelected(owners[0]?.member.memberId)
  }, [ownerIdsKey, selectedId])
  useEffect(() => {
    setDraft(storedResponsibility ?? '')
  }, [selectedId, storedResponsibility])
  // A different seat starts with no message; a refresh of the same seat keeps
  // the save confirmation that the write just produced.
  useEffect(() => {
    setOutcome(undefined)
    setError(undefined)
  }, [selectedId])

  const write = async (write: OwnerWrite, status: AgentTeamClientMemberStatus): Promise<boolean> => {
    if (pending !== undefined) return false
    setPending(status.member.memberId)
    setError(undefined)
    try {
      const result = await write({
        requestId: mintRequestId(),
        workspaceId: project.workspaceId,
        projectRef: project.projectRef,
        memberId: status.member.memberId,
      })
      if (!result.ok) {
        setError(result.error.message)
        return false
      }
      await onCommitted()
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return false
    } finally {
      setPending(undefined)
    }
  }
  const saveResponsibility = async (): Promise<void> => {
    if (selectedOwner === undefined || pending !== undefined || storedResponsibility === undefined || draft === storedResponsibility) return
    setPending(selectedOwner.member.memberId)
    setError(undefined)
    setOutcome(undefined)
    try {
      const result = await updateProjectOwner({
        requestId: mintRequestId(),
        workspaceId: project.workspaceId,
        projectRef: project.projectRef,
        memberId: selectedOwner.member.memberId,
        responsibility: draft,
      })
      if (result.ok) {
        setOutcome({ text: t('ownerResponsibilitySaved'), failure: false })
        await onCommitted()
      } else setError(result.error.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(undefined)
    }
  }
  const action = (kind: 'Add' | 'Remove', status: AgentTeamClientMemberStatus) => {
    const handle = status.member.handle.replace(/^@/, '')
    return {
      label: pending === status.member.memberId ? t('projectOwnerPending') : t(`projectOwner${kind}`),
      ariaLabel: t(`projectOwner${kind}Label`, { handle }),
      disabled: pending !== undefined,
      onSelect: () => { void write(kind === 'Add' ? addProjectOwner : removeProjectOwner, status) },
    }
  }
  const dirty = selectedOwner !== undefined && storedResponsibility !== undefined && draft !== storedResponsibility
  const handle = selectedOwner?.member.handle.replace(/^@/, '')

  return (
    <div className={createCss.section} role="group" aria-label={t('projectOwners')} data-team-project-owners>
      <div className={createCss.sectionLabel}>
        <h3 className={createCss.groupHeading}>{t('projectOwners')}</h3>
        <Tooltip label={t('projectOwnerHelp')} side="right" delayMs={200} portal maxWidth={280}>
          <button type="button" className={createCss.sectionHint} aria-label={t('projectOwnerHelpLabel')}>
            <IconQuestionOutlineRegular size={12} />
          </button>
        </Tooltip>
      </div>
      <div className={createCss.ownerLayout} aria-label={t('ownerLayoutLabel')} role="group">
        <div className={createCss.ownerListPane}>
          <div className={createCss.roster}>
            <div className={rowCss.row} data-team-project-owner-human>
              {/* Same seat as the Agent rows' avatar, so the fixed Human row lines up with them. */}
              <span className={sidebarCss.agentAvatar} style={{ '--team-avatar-hue': memberHue(HUMAN_MEMBER_ID), overflow: 'hidden' } as CSSProperties} aria-hidden="true">
                {humanImage.image.kind === 'image'
                  ? <img src={humanImage.image.src} alt="" width={34} height={34} onError={humanImage.failed} />
                  : identityInitial(humanName)}
              </span>
              <span className={rowCss.copy}>
                <strong>{humanName}</strong>
                <small>{t('projectOwnerHumanHint')}</small>
              </span>
            </div>
            {owners.map(status => {
              const memberId = status.member.memberId
              const responsibility = responsibilities.get(memberId)
              const ownerHandle = status.member.handle.replace(/^@/, '')
              const isSelected = selectedId === memberId
              return (
                <div key={memberId} className={createCss.ownerListItem} data-team-project-owner={memberId} data-selected={isSelected ? 'true' : undefined}>
                  <TeamMemberRow status={status} t={t} action={action('Remove', status)} />
                  <p className={`${createCss.ownerText}${responsibility === undefined ? ` ${createCss.ownerTextUnspecified}` : ''}`}
                    data-team-project-owner-responsibility={memberId}>
                    {responsibility ?? t('projectOwnerResponsibilityUnspecified')}
                  </p>
                  <Button type="button" size="sm" variant={isSelected ? 'primary' : 'outline'} disabled={pending !== undefined}
                    aria-pressed={isSelected} aria-label={t('projectOwnerResponsibilityEditLabel', { handle: ownerHandle })}
                    onClick={() => { setSelected(memberId) }}>{t('projectOwnerResponsibilityEdit')}</Button>
                </div>
              )
            })}
          </div>
          {eligible.length === 0
            ? <p className={createCss.state}>{t('projectOwnersNoneEligible')}</p>
            : <>
              <h3 className={createCss.groupHeading}>{t('projectOwnersAddable')}</h3>
              <div className={createCss.roster}>
                {eligible.map(status => <TeamMemberRow key={status.member.memberId} status={status} t={t} action={action('Add', status)} />)}
              </div>
            </>}
        </div>
        <div className={createCss.ownerEditorPane} data-team-project-owner-pane={selectedId}>
          {selectedOwner === undefined || handle === undefined
            ? <p className={createCss.state}>{t('ownerNoSelection')}</p>
            : <>
              <TeamMarkdownEditor
                id={`owner-responsibility-${selectedOwner.member.memberId}`}
                label={t('projectOwnerResponsibilityLabel', { handle })}
                value={draft}
                onChange={value => { setDraft(value); setOutcome(undefined); setError(undefined) }}
                disabled={pending !== undefined}
                rows={12}
                placeholder={t('projectOwnerResponsibilityPlaceholder')}
                t={t}
              />
              <div className={createCss.responsibilityActions}>
                <Button type="button" size="sm" variant="outline" disabled={pending !== undefined || !dirty}
                  onClick={() => { setDraft(storedResponsibility ?? ''); setOutcome(undefined) }}>{t('projectOwnerResponsibilityCancel')}</Button>
                <Button type="button" size="sm" variant="primary" disabled={pending !== undefined || !dirty}
                  onClick={() => { void saveResponsibility() }}>{t('projectOwnerResponsibilitySave')}</Button>
              </div>
              {outcome !== undefined && <p className={outcome.failure ? createCss.error : createCss.notice} role={outcome.failure ? 'alert' : 'status'}>{outcome.text}</p>}
            </>}
        </div>
      </div>
      {error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
    </div>
  )
}
