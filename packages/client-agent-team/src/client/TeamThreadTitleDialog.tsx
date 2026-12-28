import { useState, type FormEvent } from 'react'
import type { AgentTeamRenameThreadResult, AgentTeamTaskRef, AgentTeamThreadRef } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps } from './slots.ts'
import { TeamEditorDialog } from './TeamEditorDialog.tsx'
import { mintRequestId } from './requests.ts'
import createCss from './create.module.css'

/** Mirrors the Host's title cap so the form refuses an overlong title before the write. */
export const THREAD_TITLE_MAX_LENGTH = 200

export interface ThreadTitleTarget {
  readonly workspaceId: WorkspaceId
  readonly threadRef?: AgentTeamThreadRef | undefined
  readonly taskRef?: AgentTeamTaskRef | undefined
  /** The title the dialog opens with; the Host still decides whether the actor may change it. */
  readonly title: string
}

export interface ThreadTitleRenameState {
  readonly target: ThreadTitleTarget | undefined
  readonly pending: boolean
  readonly error: string | undefined
  readonly open: (target: ThreadTitleTarget) => void
  readonly close: () => void
  readonly save: (title: string) => Promise<void>
}

/** One shared rename flow for the Thread faces: no optimistic title, only the Host's committed answer refreshes it. */
export function useThreadTitleRename(
  renameThread: TeamConversationProps['renameThread'],
  onRenamed?: () => void | Promise<void>,
): ThreadTitleRenameState {
  const [target, setTarget] = useState<ThreadTitleTarget>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()

  const open = (next: ThreadTitleTarget): void => {
    setError(undefined)
    setTarget(next)
  }
  const close = (): void => {
    if (pending) return
    setError(undefined)
    setTarget(undefined)
  }
  const save = async (title: string): Promise<void> => {
    if (target === undefined || pending) return
    setPending(true)
    setError(undefined)
    try {
      const result = await renameThread({
        requestId: mintRequestId(),
        workspaceId: target.workspaceId,
        ...(target.threadRef === undefined ? {} : { threadRef: target.threadRef }),
        ...(target.taskRef === undefined ? {} : { taskRef: target.taskRef }),
        title,
      })
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setTarget(undefined)
      try {
        await onRenamed?.()
      } catch {
        // The rename itself committed; a later list refresh failure belongs to that list, not this form.
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
    }
  }
  return { target, pending, error, open, close, save }
}

/** Title editor for one Thread; empty and overlong input stays in the form with a visible explanation. */
export function TeamThreadTitleDialog({ target, pending, error, onClose, onSave, t }: {
  readonly target: ThreadTitleTarget
  readonly pending: boolean
  readonly error: string | undefined
  readonly onClose: () => void
  readonly onSave: (title: string) => void
  readonly t: TeamConversationProps['t']
}) {
  const [value, setValue] = useState(target.title)
  const [localError, setLocalError] = useState<string>()
  const trimmed = value.trim()
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (pending) return
    if (trimmed.length === 0) {
      setLocalError(t('threadTitleEmpty'))
      return
    }
    if (trimmed.length > THREAD_TITLE_MAX_LENGTH) {
      setLocalError(t('threadTitleTooLong', { max: THREAD_TITLE_MAX_LENGTH }))
      return
    }
    setLocalError(undefined)
    onSave(trimmed)
  }
  return <TeamEditorDialog
    open
    onClose={() => { if (!pending) onClose() }}
    title={t('editThreadTitle')}
    subject={target.title}
    busy={pending}
    error={localError ?? error}
    t={t}
    submit={<Button type="submit" form="team-thread-title-form" variant="primary" disabled={pending}>{pending ? t('editSaving') : t('editSave')}</Button>}
  >
    <form id="team-thread-title-form" className={createCss.form} onSubmit={submit}>
      <label className={createCss.field}>
        <span>{t('threadTitleLabel')}</span>
        <Input
          className={createCss.input!}
          value={value}
          disabled={pending}
          placeholder={t('threadTitlePlaceholder')}
          data-modal-autofocus
          onChange={event => {
            setValue(event.target.value)
            if (localError !== undefined) setLocalError(undefined)
          }}
        />
      </label>
      <p className={trimmed.length > THREAD_TITLE_MAX_LENGTH ? createCss.error : createCss.notice} aria-live="polite">
        {t('threadTitleCount', { count: trimmed.length, max: THREAD_TITLE_MAX_LENGTH })}
      </p>
    </form>
  </TeamEditorDialog>
}
