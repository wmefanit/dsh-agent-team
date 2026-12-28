import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { Button, IconCloseOutlineRegular, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import { TeamMarkdownEditor } from './TeamMarkdownEditor.tsx'
import css from './create.module.css'

/** The sidebar owns the draft even though Modal renders into a document portal. */
export const SidebarEditorContext = createContext<(() => () => void) | undefined>(undefined)

/**
 * The one dialog frame every Team editor shares: a fixed header, an optional
 * fixed tab strip, a scrolling body, and a fixed footer. `wide` opens the
 * 840px frame the long-form editors need; small confirmations keep the narrow
 * one. The footer carries the current tab's own save action, so a tab without
 * a form (maintenance, runtime) simply omits `submit`.
 */
export function TeamEditorDialog({ open, onClose, title, avatar, subject, busy, error, submit, wide = false, tabs, children, t }: {
  open: boolean
  onClose: () => void
  title: string
  avatar?: ReactNode
  subject?: string
  busy: boolean
  error: string | undefined
  submit: ReactNode
  /** The 840px frame for editors with long text; the default frame stays for confirmations. */
  wide?: boolean
  /** A fixed tab strip between the header and the scrolling body. */
  tabs?: ReactNode
  children: ReactNode
  t: TeamSidebarProps['t']
}) {
  const onOpen = useContext(SidebarEditorContext)
  useEffect(() => {
    if (open) return onOpen?.()
  }, [open, onOpen])
  return <Modal open={open} headless title={title} onClose={onClose} className={`${css.editor!}${wide ? ` ${css.editorWide!}` : ''}`}>
    <header className={css.editorHeader}>
      {avatar}
      <h2 className={css.editorTitle}>{title}</h2>
      {subject && <span className={css.editorSubject} title={subject}>{subject}</span>}
      <Button className={css.close} aria-label={t('close')} onClick={onClose}>
        <IconCloseOutlineRegular size={14} />
      </Button>
    </header>
    {tabs !== undefined && <div className={css.editorTabs}>{tabs}</div>}
    <div className={css.editorBody}>{children}</div>
    <footer className={css.editorFooter}>
      {error !== undefined && <p className={css.error} role="alert">{error}</p>}
      <div className={css.editorActions}>
        <Button variant="outline" disabled={busy} onClick={onClose}>{submit === undefined || submit === null || submit === false ? t('close') : t('cancel')}</Button>
        {submit}
      </div>
    </footer>
  </Modal>
}

/**
 * Name and long description as one block: the name input sits beside an
 * optional `aside` (the Agent model picker) in one compact row, and the
 * description takes the full width below as the shared Markdown editor.
 */
export function TeamEditorFields({ kind, name, description, disabled, onNameChange, onDescriptionChange, aside, t }: {
  kind: 'agent' | 'project'
  name: string
  description: string
  disabled: boolean
  onNameChange: (value: string) => void
  onDescriptionChange: (value: string) => void
  /** The Agent model picker, laid beside the name on a wide frame and stacked on a narrow one. */
  aside?: ReactNode
  t: TeamSidebarProps['t']
}) {
  return <>
    <div className={css.profileRow}>
      <label className={css.field}>
        <span>{t(kind === 'agent' ? 'agentName' : 'projectName')}</span>
        <Input className={css.input!} value={name} onChange={event => { onNameChange(event.target.value) }}
          disabled={disabled} data-modal-autofocus />
      </label>
      {aside}
    </div>
    <TeamMarkdownEditor
      id={`team-${kind}-description`}
      label={t(kind === 'agent' ? 'agentDescription' : 'projectDescription')}
      value={description}
      onChange={onDescriptionChange}
      disabled={disabled}
      rows={12}
      placeholder={t(kind === 'agent' ? 'agentDescriptionPlaceholder' : 'projectDescriptionPlaceholder')}
      t={t}
    />
  </>
}
