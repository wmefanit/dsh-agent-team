import { useMemo, useState } from 'react'
import { MarkdownText, SegmentedControl, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import css from './create.module.css'

/**
 * The shared long-text editor: the same control edits a Member description, a
 * Project description, an owner's responsibility and a Workspace's `rules.md`.
 * Editing is a plain textarea with a comfortable default height; Preview
 * renders the stored Markdown through the same renderer Team messages use.
 * Character and byte counts sit under the field, and a caller that owns a byte
 * budget passes `maxBytes` so the over-limit state is visible before saving.
 */

export type TeamMarkdownEditorMode = 'edit' | 'preview'

/** UTF-8 size of one text, the unit the Workspace rules budget is stated in. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** A byte count the way the rules budget reads: exact bytes below 1 KiB, one decimal above. */
export function formatRuleBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kib = bytes / 1024
  return `${Number.isInteger(kib) ? kib : kib.toFixed(1)} KiB`
}

export function TeamMarkdownEditor({ id, label, value, onChange, disabled = false, rows = 12, placeholder, maxBytes, hint, autoFocus = false, t }: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly disabled?: boolean
  readonly rows?: number
  readonly placeholder?: string
  readonly maxBytes?: number
  /** A short line under the editor, e.g. what the save button covers. */
  readonly hint?: string
  readonly autoFocus?: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const [mode, setMode] = useState<TeamMarkdownEditorMode>('edit')
  const modeId = `${id}-mode`
  const bytes = utf8ByteLength(value)
  const over = maxBytes !== undefined && bytes > maxBytes
  // Stable per locale revision: a fresh object per render rebuilds the Markdown component table.
  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('copyCode'), copiedLabel: t('copiedCode') },
    footnotes: t('markdownFootnotes'),
  }), [t])
  return <div className={css.markdownEditor} data-team-markdown-editor data-over-limit={over ? 'true' : undefined}>
    <div className={css.markdownHead}>
      <label className={css.markdownLabel} htmlFor={id}>{label}</label>
      <SegmentedControl
        id={modeId}
        className={css.markdownMode}
        label={t('markdownModeLabel')}
        value={mode}
        disabled={disabled}
        options={[
          { value: 'edit', label: t('markdownEdit') },
          { value: 'preview', label: t('markdownPreview') },
        ]}
        onChange={setMode}
      />
    </div>
    {mode === 'edit'
      ? <div id={`${modeId}-edit-panel`} role="tabpanel" aria-labelledby={`${modeId}-edit`}>
          <textarea
            id={id}
            className={css.markdownInput}
            rows={rows}
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            autoFocus={autoFocus}
            aria-invalid={over || undefined}
            onChange={event => { onChange(event.target.value) }}
          />
        </div>
      : <div id={`${modeId}-preview-panel`} role="tabpanel" aria-labelledby={`${modeId}-preview`}>
          <div id={id} className={css.markdownPreview} aria-label={label}>
            {value.trim() === ''
              ? <p className={css.markdownEmpty}>{placeholder ?? t('markdownEmptyPreview')}</p>
              : <MarkdownText text={value} labels={markdownLabels} variant="compact" />}
          </div>
        </div>}
    <div className={css.markdownMeta}>
      <span data-team-markdown-count>{t('markdownCount', { chars: value.length, bytes })}</span>
      {maxBytes !== undefined && <span className={over ? css.markdownOver : undefined} data-team-rules-size>
        {t('rulesSize', { size: formatRuleBytes(bytes), max: formatRuleBytes(maxBytes) })}
      </span>}
      {over && <span className={css.markdownOver} role="alert">{t('rulesTooLarge')}</span>}
    </div>
    {hint !== undefined && <p className={css.markdownHint}>{hint}</p>}
  </div>
}
