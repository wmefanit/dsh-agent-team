import { useEffect, useId, useMemo, useState } from 'react'
import type { AgentTeamClientMemberStatus, AgentTeamEphemeralDispatchSpec, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps } from './slots.ts'
import { TeamEditorDialog } from './TeamEditorDialog.tsx'
import css from './ephemeral.module.css'

const TEMPLATES = [
  { id: 'reviewer', label: 'ephemeralTemplateReviewer', hint: 'ephemeralTemplateReviewerHint' },
  { id: 'blind-reviewer', label: 'ephemeralTemplateBlindReviewer', hint: 'ephemeralTemplateBlindReviewerHint' },
  { id: 'tester', label: 'ephemeralTemplateTester', hint: 'ephemeralTemplateTesterHint' },
] as const

const DEFAULT_TEMPLATE_ID = 'reviewer'

/** Shared one-click dispatch dialog: picks a role template or derives from an existing Member. */
export function EphemeralDispatchDialog({ open, onClose, members, onSubmit, t }: {
  readonly open: boolean
  readonly onClose: () => void
  readonly members: readonly AgentTeamClientMemberStatus[]
  readonly onSubmit: (spec: AgentTeamEphemeralDispatchSpec) => Promise<void>
  readonly t: TeamConversationProps['t']
}) {
  const formId = useId()
  const [templateId, setTemplateId] = useState<string>(DEFAULT_TEMPLATE_ID)
  const [sourceMemberId, setSourceMemberId] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (open) setError(undefined)
  }, [open])

  const sources = useMemo(() => members
    .filter(status => status.ephemeral === undefined
      && status.member.state === 'enabled'
      && status.availability !== 'inactive'
      && status.availability !== 'archived')
    .sort((left, right) => left.member.handle.localeCompare(right.member.handle)), [members])
  const selectedSource = sources.find(status => status.member.memberId === sourceMemberId)
  const modelText = selectedSource?.member.model === undefined
    ? t('ephemeralModelDefault')
    : t('ephemeralModelSource', { name: `@${selectedSource.member.handle.replace(/^@/, '')}`, model: `${selectedSource.member.model.provider}/${selectedSource.member.model.model}` })

  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const spec: AgentTeamEphemeralDispatchSpec = sourceMemberId === ''
        ? { templateId }
        : { sourceMemberId: sourceMemberId as AgentTeamMemberId }
      await onSubmit(spec)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return <TeamEditorDialog
    open={open}
    onClose={() => { if (!busy) onClose() }}
    title={t('ephemeralDialogTitle')}
    busy={busy}
    error={error}
    t={t}
    submit={<Button type="submit" form={formId} variant="primary" disabled={busy}>{busy ? t('ephemeralCreating') : t('ephemeralCreate')}</Button>}
  >
    <form id={formId} className={css.form} onSubmit={event => { event.preventDefault(); void submit() }}>
      <div className={css.field}>
        <span>{t('ephemeralTemplateLabel')}</span>
        <div className={css.templates} role="radiogroup" aria-label={t('ephemeralTemplateLabel')}>
          {TEMPLATES.map(template => {
            const selected = templateId === template.id
            const disabled = busy || sourceMemberId !== ''
            return <label key={template.id} className={css.template} data-selected={selected || undefined} data-disabled={disabled || undefined}>
              <input type="radio" name="ephemeral-template" value={template.id} checked={selected} disabled={disabled}
                onChange={() => { setTemplateId(template.id) }} />
              <span className={css.templateCopy}>
                <span className={css.templateLabel}>{t(template.label)}</span>
                <span className={css.templateHint}>{t(template.hint)}</span>
              </span>
            </label>
          })}
        </div>
      </div>
      <label className={css.field}>
        <span>{t('ephemeralSourceLabel')}</span>
        <select className={css.select} value={sourceMemberId} disabled={busy} onChange={event => { setSourceMemberId(event.currentTarget.value) }}>
          <option value="">{t('ephemeralSourceNone')}</option>
          {sources.map(status => <option key={status.member.memberId} value={status.member.memberId}>@{status.member.handle.replace(/^@/, '')}</option>)}
        </select>
        <p className={css.hint}>{t('ephemeralSourceHint')}</p>
      </label>
      <div className={css.field}>
        <span>{t('ephemeralModelLabel')}</span>
        <span className={css.modelValue}>{modelText}</span>
      </div>
    </form>
  </TeamEditorDialog>
}
