import { useId, useState } from 'react'
import type { AgentTeamClientMemberStatus, AgentTeamModelSelection } from '@contexera/dsh-agent-team/types'
import { Button, SegmentedTabs, Switch, type SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import { ModelPickerField, sameModel } from './MemberModelPicker.tsx'
import { TeamMemberAvatar } from './TeamMemberAvatar.tsx'
import { MemberRemindersSection } from './MemberRemindersSection.tsx'
import { MemberWorkerRunsSection } from './MemberWorkerRunsSection.tsx'
import { MemberDelegatedStaffingSection } from './DelegatedStaffingSettings.tsx'
import { mintRequestId } from './requests.ts'
import { useEditDialogSave } from './team-dialog-save.ts'
import { TeamEditorDialog, TeamEditorFields } from './TeamEditorDialog.tsx'
import createCss from './create.module.css'

/**
 * The manual generation swap: an operator intervention, not a profile fact, so
 * it lives outside the edit form like the reminders and the Worker runs. One
 * click arms it — the notice names what the swap costs before it is spent — and
 * the second click spends it; the Host's answer is the only confirmation, with
 * a guard's keep reason rendered verbatim rather than softened.
 */
export function MemberRecycleSection({ status, recycleMember, disabled, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly recycleMember: TeamSidebarProps['recycleMember']
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const headingId = useId()
  const [armed, setArmed] = useState(false)
  const [pending, setPending] = useState(false)
  const [outcome, setOutcome] = useState<{ text: string; failure: boolean }>()
  const name = status.member.handle.replace(/^@/, '')
  const busy = disabled || pending
  const recycle = async (): Promise<void> => {
    if (pending) return
    setPending(true)
    try {
      const result = await recycleMember({
        requestId: mintRequestId(),
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
      })
      setArmed(false)
      if (!result.ok) {
        setOutcome({ text: result.error.message, failure: true })
      } else if (result.value.outcome === 'recycled') {
        setOutcome({ text: t('recycleAgentDone', { name }), failure: false })
      } else {
        setOutcome({ text: t('recycleAgentKept', { reason: result.value.reason ?? '' }), failure: true })
      }
    } catch (cause) {
      setArmed(false)
      setOutcome({ text: cause instanceof Error ? cause.message : String(cause), failure: true })
    } finally {
      setPending(false)
    }
  }
  return (
    <div className={createCss.section} role="group" aria-labelledby={headingId} data-team-member-recycle>
      <div className={createCss.recycleRow}>
        <div className={createCss.recycleInfo}>
          <h3 className={createCss.groupHeading} id={headingId}>{t('recycleSectionTitle')}</h3>
          <p className={createCss.notice}>{armed ? t('recycleAgentNotice', { name }) : t('recycleIntro')}</p>
        </div>
        <div className={createCss.recycleActions}>
          <Button size="sm" variant="outline" disabled={busy} aria-expanded={armed}
            onClick={() => { setOutcome(undefined); setArmed(!armed) }}>
            {armed ? t('recycleAgentDismiss') : t('recycleAgent')}
          </Button>
          {armed && <Button size="sm" variant="primary" disabled={busy} onClick={() => { void recycle() }}>
            {t('recycleAgentConfirm')}
          </Button>}
        </div>
      </div>
      {outcome !== undefined && outcome.failure && <p className={createCss.error} role="alert">{outcome.text}</p>}
      {outcome !== undefined && !outcome.failure && <p className={createCss.notice} role="status">{outcome.text}</p>}
    </div>
  )
}


/**
 * The Human's switch between an ordinary Member and a Member-wide temporary.
 * Turning it on spends one generation swap, so the Member starts from a clean
 * context; the Host refuses the switch while the Member is busy and the reason
 * is shown as it arrived. A Thread temporary keeps its dispatch record and
 * offers no switch.
 */
export function MemberEphemeralSection({ status, setMemberEphemeral, onCommitted, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly setMemberEphemeral: TeamSidebarProps['setMemberEphemeral']
  readonly onCommitted: () => Promise<void> | void
  readonly t: TeamSidebarProps['t']
}) {
  const [pending, setPending] = useState(false)
  const [outcome, setOutcome] = useState<{ text: string; failure: boolean }>()
  const scope = status.ephemeral
  if (scope?.threadRef !== undefined) {
    return <p className={createCss.notice} data-team-member-ephemeral="thread">{t('ephemeralSwitchThreadOnly', { thread: scope.threadRef })}</p>
  }
  const on = scope !== undefined
  const toggle = async (next: boolean): Promise<void> => {
    if (pending) return
    setPending(true)
    setOutcome(undefined)
    try {
      const result = await setMemberEphemeral({
        requestId: mintRequestId(),
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
        ephemeral: next,
      })
      if (!result.ok) {
        setOutcome({ text: result.error.message, failure: true })
        return
      }
      await onCommitted()
      setOutcome({ text: next ? t('ephemeralSwitchOn') : t('ephemeralSwitchOff'), failure: false })
    } catch (cause) {
      setOutcome({ text: cause instanceof Error ? cause.message : String(cause), failure: true })
    } finally {
      setPending(false)
    }
  }
  return (
    <div className={createCss.section} role="group" aria-label={t('ephemeralSwitchTitle')} data-team-member-ephemeral>
      <Switch checked={on} label={t('ephemeralSwitchTitle')} disabled={pending} onChange={next => { void toggle(next) }} />
      <p className={createCss.notice}>{t('ephemeralSwitchHint')}</p>
      {outcome !== undefined && <p className={outcome.failure ? createCss.error : createCss.notice} role={outcome.failure ? 'alert' : 'status'}>{outcome.text}</p>}
    </div>
  )
}

type AgentEditorTab = 'profile' | 'access' | 'status'

/**
 * The edit-Agent dialog: three tabs, each owning its own write.
 * - Profile & description: the form saved by the footer's "Save profile".
 * - Access & maintenance: switches that take effect on click (temporary worker,
 *   delegated staffing, generation swap), never part of the profile save.
 * - Runtime: the Member's reminders and Worker runs, with a count badge.
 * Later 1.0 sections append a tab here and a matching panel below; nothing
 * outside this list needs to change.
 */
export function AgentEditorDialog({ status, workspaceId, delegatedStaffing, updateMember, recycleMember, setMemberEphemeral, loadModels, loadMemberReminders, cancelMemberReminder, loadWorkerRuns, stopWorker, inspectWorker, onCommitted, onClose, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly workspaceId?: string
  readonly delegatedStaffing?: TeamSidebarProps['delegatedStaffing']
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly recycleMember: TeamSidebarProps['recycleMember']
  readonly setMemberEphemeral: TeamSidebarProps['setMemberEphemeral']
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly loadMemberReminders: TeamSidebarProps['loadMemberReminders']
  readonly cancelMemberReminder: TeamSidebarProps['cancelMemberReminder']
  readonly loadWorkerRuns: TeamSidebarProps['loadWorkerRuns']
  readonly stopWorker: TeamSidebarProps['stopWorker']
  readonly inspectWorker: TeamSidebarProps['inspectWorker']
  readonly onCommitted: () => Promise<void> | void
  readonly onClose: () => void
  readonly t: TeamSidebarProps['t']
}) {
  const memberId = status.member.memberId
  const [tab, setTab] = useState<AgentEditorTab>('profile')
  const [handle, setHandle] = useState(status.member.handle)
  const [description, setDescription] = useState(status.member.description)
  const [model, setModel] = useState<AgentTeamModelSelection | undefined>(status.member.model)
  const [reminderCount, setReminderCount] = useState(0)
  const [workerRunCount, setWorkerRunCount] = useState(0)
  const { saving, error, save, invalidate } = useEditDialogSave({
    save: updateMember,
    onCommitted,
    onClose,
  })
  const dirty = handle.trim() !== status.member.handle || description.trim() !== status.member.description
    || !sameModel(model, status.member.model)
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const normalizedHandle = handle.trim()
    const normalizedDescription = description.trim()
    if (saving || !dirty || normalizedHandle.length === 0) return
    const payload = {
      memberId,
      handle: normalizedHandle,
      description: normalizedDescription,
      // A profile-only edit must still work if the stored model is no longer listed.
      ...(model === undefined || sameModel(model, status.member.model) ? {} : { model }),
    }
    await save(previous => previous !== undefined && previous.memberId === payload.memberId
      && previous.handle === payload.handle && previous.description === payload.description
      && sameModel(previous.model, payload.model) ? previous : {
      requestId: mintRequestId(),
      ...payload,
    })
  }
  const statusCount = reminderCount + workerRunCount
  const tabs: readonly [SegmentedTab<AgentEditorTab>, ...SegmentedTab<AgentEditorTab>[]] = [
    { value: 'profile', label: t('agentTabProfile'), id: 'team-agent-tab-profile', panelId: 'team-agent-tab-profile-panel' },
    { value: 'access', label: t('agentTabAccess'), id: 'team-agent-tab-access', panelId: 'team-agent-tab-access-panel' },
    { value: 'status', label: statusCount > 0 ? `${t('agentTabStatus')} (${statusCount})` : t('agentTabStatus'), id: 'team-agent-tab-status', panelId: 'team-agent-tab-status-panel' },
  ]

  return (
    <TeamEditorDialog
      open
      wide
      onClose={onClose}
      title={t('editAgent')}
      avatar={<TeamMemberAvatar status={status} t={t} />}
      subject={`@${status.member.handle.replace(/^@/, '')}`}
      busy={saving}
      error={error}
      t={t}
      tabs={<SegmentedTabs items={tabs} value={tab} onChange={setTab} label={t('agentTabsLabel')} />}
      submit={tab === 'profile'
        ? <Button type="submit" form="team-agent-edit-form" variant="primary" disabled={saving || !dirty || handle.trim().length === 0}>{saving ? t('editSaving') : t('saveProfile')}</Button>
        : undefined}
    >
      <div role="tabpanel" id="team-agent-tab-profile-panel" aria-labelledby="team-agent-tab-profile" hidden={tab !== 'profile'}>
        <form id="team-agent-edit-form" className={createCss.form} onSubmit={event => { void submit(event) }}>
          <TeamEditorFields kind="agent" name={handle} description={description} disabled={saving} t={t}
            onNameChange={value => { setHandle(value); invalidate() }}
            onDescriptionChange={value => { setDescription(value); invalidate() }}
            aside={<ModelPickerField model={model} onModelChange={choice => { invalidate(); setModel(choice) }} loadModels={loadModels} disabled={saving} t={t} />} />
          <p className={createCss.notice} data-team-agent-profile-hint>{t('agentProfileSaveHint')}</p>
        </form>
      </div>
      <div role="tabpanel" id="team-agent-tab-access-panel" aria-labelledby="team-agent-tab-access" hidden={tab !== 'access'}>
        <div className={createCss.tabIntro}>
          <span className={createCss.instantBadge}>{t('instantEffect')}</span>
          <p className={createCss.notice}>{t('agentMaintenanceHint')}</p>
        </div>
        <MemberEphemeralSection status={status} setMemberEphemeral={setMemberEphemeral} onCommitted={onCommitted} t={t} />
        {delegatedStaffing !== undefined && (
          <MemberDelegatedStaffingSection
            memberId={memberId}
            handle={status.member.handle}
            workspaceId={workspaceId ?? status.member.workspaceId}
            face={delegatedStaffing}
            disabled={saving}
          />
        )}
        <MemberRecycleSection status={status} recycleMember={recycleMember} disabled={saving} t={t} />
      </div>
      <div role="tabpanel" id="team-agent-tab-status-panel" aria-labelledby="team-agent-tab-status" hidden={tab !== 'status'}>
        <MemberRemindersSection
          workspaceId={status.member.workspaceId}
          memberId={memberId}
          loadMemberReminders={loadMemberReminders}
          cancelMemberReminder={cancelMemberReminder}
          onCount={setReminderCount}
          disabled={saving}
          t={t}
        />
        <MemberWorkerRunsSection
          workspaceId={status.member.workspaceId}
          memberId={memberId}
          loadWorkerRuns={loadWorkerRuns}
          stopWorker={stopWorker}
          inspectWorker={inspectWorker}
          onCount={setWorkerRunCount}
          disabled={saving}
          t={t}
        />
      </div>
    </TeamEditorDialog>
  )
}
