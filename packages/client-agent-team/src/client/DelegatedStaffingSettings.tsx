import { useEffect, useId, useState } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import { DELEGATED_STAFFING_ACTIONS, type DelegatedStaffingAction } from '@contexera/dsh-agent-team/delegated-staffing'
import { useDelegatedStaffing, type DelegatedStaffingFace } from './delegated-staffing.ts'
import type { TeamSettingsProps } from './TeamSettingsSection.tsx'
import { SettingsGroup } from './SettingsGroup.tsx'
import createCss from './create.module.css'
import css from './team-settings.module.css'

const ACTION_LABELS: Readonly<Record<DelegatedStaffingAction, string>> = {
  create_member: '招新人 (create_member)',
  join_workspace: '拉人进工作区 (join_workspace)',
  set_project_owner: '设/改项目负责人 (set_project_owner)',
}

/** Team-level setting: keeps only the default hire model. Per-Agent grants live in the Agent editor. */
export function DelegatedStaffingSettings(props: { t: TeamSettingsProps['t']; face: DelegatedStaffingFace }) {
  const { t, face } = props
  const state = useDelegatedStaffing(face)
  useEffect(() => { face.load() }, [face])

  const modelDirty = state.defaultHireModel.trim() !== state.committedDefaultHireModel
  const summary = state.status === 'ready'
    ? `默认 ${state.committedDefaultHireModel}`
    : state.status === 'loading' ? '加载中…' : t('settingsUnavailable')
  const statusText = state.saving ? t('saving')
    : state.invalid ? '填写有误'
      : modelDirty ? t('settingsUnsaved')
        : state.saveNotice?.kind === 'saved' ? '已保存'
          : state.saveNotice?.kind === 'error' ? t('settingsSaveFailed') : undefined

  return <SettingsGroup data-delegated-staffing title="招人默认模型" summary={summary} status={statusText}>
    <p className={css.groupIntro}>新建员工时默认使用的模型。要给某个员工授权或撤销招人/拉人/设负责人权限，请打开该员工的「编辑 Agent」面板设置。</p>

    {state.status === 'error' && <div className={css.noticeBlock} role="alert">
      <p className={css.notice}>{state.error ?? ''}</p>
      <div className={css.stateAction}><Button variant="outline" onClick={face.load}>{t('retry')}</Button></div>
    </div>}

    <div className={css.fieldStack}>
      <div className={css.field}>
        <label className={css.fieldLabel} htmlFor="plugin-config-default-hire-model">默认模型</label>
        <Input
          id="plugin-config-default-hire-model"
          value={state.defaultHireModel}
          placeholder="my/pi_7"
          disabled={!state.writable || state.saving}
          onChange={(e) => { face.setDefaultHireModel(e.target.value) }}
        />
        <p className={css.fieldHint}>格式为 provider/model；对话里临时指定模型只影响当次招人，不会修改这里。</p>
      </div>

      {state.invalid && <p className={css.notice} role="alert">{state.invalid}</p>}
      {state.saveNotice?.kind === 'error' && <p className={css.notice} role="alert">{state.saveNotice.message ?? t('settingsSaveFailed')}</p>}
      {state.saveNotice?.kind === 'saved' && <p className={css.noticeSaved} role="status">已保存。</p>}

      <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
        <Button disabled={!state.writable || state.saving || !modelDirty || Boolean(state.invalid)} onClick={() => { void face.saveDefaultHireModel() }}>保存</Button>
        {modelDirty && <Button variant="outline" disabled={state.saving} onClick={face.discard}>放弃修改</Button>}
      </div>
    </div>
  </SettingsGroup>
}

/** Per-Agent delegated staffing permissions inside the Agent editor dialog. Automatically binds to memberId + workspaceId. */
export function MemberDelegatedStaffingSection({ memberId, handle, workspaceId, face, disabled }: {
  readonly memberId: string
  readonly handle: string
  readonly workspaceId: string
  readonly face: DelegatedStaffingFace
  readonly disabled: boolean
}) {
  const headingId = useId()
  const state = useDelegatedStaffing(face)
  useEffect(() => {
    if (state.status === 'idle') face.load()
  }, [face, state.status])

  const committedActions = face.actionsForMemberWorkspace(memberId, workspaceId)
  const committedKey = [...committedActions].sort().join(',')
  const [draft, setDraft] = useState<DelegatedStaffingAction[]>([...committedActions])
  const [outcome, setOutcome] = useState<{ text: string; failure: boolean }>()
  const [savingLocal, setSavingLocal] = useState(false)

  useEffect(() => {
    setDraft([...committedActions])
  }, [memberId, workspaceId, committedKey])

  useEffect(() => {
    setOutcome(undefined)
  }, [memberId, workspaceId])

  const draftKey = [...draft].sort().join(',')
  const dirty = draftKey !== committedKey
  const busy = disabled || savingLocal || state.saving || !state.writable || state.status !== 'ready'
  const displayHandle = handle.replace(/^@/, '')

  const toggle = (action: DelegatedStaffingAction): void => {
    setOutcome(undefined)
    setDraft(current => current.includes(action) ? current.filter(a => a !== action) : [...current, action])
  }

  const save = async (): Promise<void> => {
    if (busy || !dirty) return
    setSavingLocal(true)
    setOutcome(undefined)
    try {
      const result = await face.saveMemberWorkspaceActions(memberId, workspaceId, draft)
      if (result.ok) {
        setOutcome({ text: draft.length === 0 ? '已撤销当前工作区的委派招人权限' : '权限已保存并即时生效', failure: false })
      } else {
        setOutcome({ text: result.error ?? '保存失败', failure: true })
      }
    } finally {
      setSavingLocal(false)
    }
  }

  return (
    <div className={createCss.section} role="group" aria-labelledby={headingId} data-member-delegated-staffing>
      <div className={createCss.recycleRow}>
        <div className={createCss.recycleInfo}>
          <h3 className={createCss.groupHeading} id={headingId}>委派招人权限</h3>
          <p className={createCss.notice}>
            仅作用于 @{displayHandle} 在当前工作区（{workspaceId}）的受限权限；被授权员工无法自授权限、无法修改他人权限或删人。
          </p>
        </div>
      </div>
      {state.status === 'loading' && <p className={createCss.notice}>正在读取权限配置…</p>}
      {state.status === 'error' && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <p className={createCss.error} role="alert">{state.error ?? '读取失败'}</p>
          <Button size="sm" variant="outline" onClick={face.load}>重试</Button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 6 }}>
            {DELEGATED_STAFFING_ACTIONS.map(action => (
              <label key={action} className={css.toolChoice}>
                <input
                  type="checkbox"
                  checked={draft.includes(action)}
                  disabled={busy}
                  onChange={() => { toggle(action) }}
                />
                <code className={css.toolName}>{ACTION_LABELS[action]}</code>
              </label>
            ))}
          </div>
          {!state.writable && <p className={createCss.notice}>当前会话为只读，无法修改员工权限。</p>}
          {outcome !== undefined && (
            <p className={outcome.failure ? createCss.error : createCss.notice} role={outcome.failure ? 'alert' : 'status'}>
              {outcome.text}
            </p>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <Button size="sm" variant="primary" disabled={busy || !dirty} onClick={() => { void save() }}>
              {savingLocal ? '保存中…' : '保存权限'}
            </Button>
            {dirty && (
              <Button size="sm" variant="outline" disabled={savingLocal} onClick={() => { setDraft([...committedActions]); setOutcome(undefined) }}>
                放弃修改
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
