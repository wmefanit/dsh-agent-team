import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamWorkspaceRulesResult } from '@contexera/dsh-agent-team/types'
import { TeamMarkdownEditor, utf8ByteLength } from './TeamMarkdownEditor.tsx'
import type { TeamWorkspaceRulesFace } from './workspace-rules.ts'
import type { TeamSettingsProps } from './TeamSettingsSection.tsx'
import css from './team-settings.module.css'

/** Mirrors `WORKSPACE_RULES_MAX_BYTES` in `workspace-rules-context.ts`; the Host's answer is authoritative once loaded. */
const RULES_MAX_BYTES = 8 * 1024

/**
 * The Workspace `rules.md` editor: pick a Workspace, edit or preview its rules
 * in the shared Markdown editor, and save through the Human-only Remote. The
 * size line updates as the draft grows and an over-budget draft is refused
 * before any write leaves the page.
 */
export function WorkspaceRulesSettings({ face, t }: { face: TeamWorkspaceRulesFace; t: TeamSettingsProps['t'] }) {
  const headingId = useId()
  const workspaces = useSyncExternalStore(face.subscribeWorkspaces, face.getWorkspaces, face.getWorkspaces)
  const [selectedId, setSelectedId] = useState<WorkspaceId>()
  const activeId = workspaces.find(workspace => workspace.workspaceId === selectedId)?.workspaceId ?? workspaces[0]?.workspaceId
  const [document, setDocument] = useState<AgentTeamWorkspaceRulesResult>()
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<{ text: string; failure: boolean }>()
  const [reloadToken, setReloadToken] = useState(0)
  const generation = useRef(0)

  useEffect(() => {
    if (activeId === undefined) return
    const current = ++generation.current
    setLoading(true)
    setError(undefined)
    setOutcome(undefined)
    setDocument(undefined)
    let pending: Promise<Awaited<ReturnType<TeamWorkspaceRulesFace['load']>>>
    try {
      pending = face.load(activeId)
    } catch (cause) {
      setLoading(false)
      setError(cause instanceof Error ? cause.message : String(cause))
      return
    }
    void pending.then(
      (result) => {
        if (current !== generation.current) return
        setLoading(false)
        if (result.ok) {
          setDocument(result.value)
          setDraft(result.value.text)
          setError(undefined)
        } else setError(result.error.message)
      },
      (cause: unknown) => {
        if (current !== generation.current) return
        setLoading(false)
        setError(cause instanceof Error ? cause.message : String(cause))
      },
    )
  }, [face, activeId, reloadToken])

  const maxBytes = document?.maxBytes ?? RULES_MAX_BYTES
  const over = utf8ByteLength(draft) > maxBytes
  const dirty = document !== undefined && draft !== document.text
  const save = async (): Promise<void> => {
    if (activeId === undefined || document === undefined || saving || over || !dirty) return
    setSaving(true)
    setError(undefined)
    setOutcome(undefined)
    try {
      const result = await face.save({ workspaceId: activeId, text: draft, expectedDigest: document.digest })
      if (result.ok) {
        setDocument(result.value)
        setDraft(result.value.text)
        setOutcome({ text: t('rulesSaved'), failure: false })
        return
      }
      if (result.error.code === 'team/workspace-rules-conflict') {
        // Another writer got there first: load what is stored now and keep the
        // Human's draft out of the file until they confirm against the new text.
        const latest = await face.load(activeId)
        if (latest.ok) {
          setDocument(latest.value)
          setDraft(latest.value.text)
          setOutcome({ text: t('rulesConflict'), failure: true })
        } else setOutcome({ text: t('rulesLoadFailed', { message: latest.error.message }), failure: true })
        return
      }
      if (result.error.code === 'team/workspace-rules-too-large') {
        setOutcome({ text: t('rulesTooLarge'), failure: true })
        return
      }
      setOutcome({ text: t('rulesSaveFailed', { message: result.error.message }), failure: true })
    } catch (cause) {
      setOutcome({ text: t('rulesSaveFailed', { message: cause instanceof Error ? cause.message : String(cause) }), failure: true })
    } finally {
      setSaving(false)
    }
  }

  return <section className={css.rulesBlock} aria-labelledby={headingId} data-team-workspace-rules>
    <div className={css.rulesHead}>
      <h4 className={css.rulesTitle} id={headingId}>{t('rulesTitle')}</h4>
      {workspaces.length > 0 && <label className={css.rulesWorkspaceField}>
        <span>{t('rulesWorkspaceLabel')}</span>
        <select className={`${css.control!} ${css.select!}`} value={activeId ?? ''} disabled={saving}
          onChange={event => { setSelectedId(event.currentTarget.value as WorkspaceId) }}>
          {workspaces.map(workspace => <option key={workspace.workspaceId} value={workspace.workspaceId}>{workspace.title}</option>)}
        </select>
      </label>}
    </div>
    <p className={css.groupIntro}>{t('rulesIntro')}</p>
    {workspaces.length === 0
      ? <p className={css.state}>{t('rulesNoWorkspace')}</p>
      : loading
        ? <p className={css.state} role="status">{t('rulesLoading')}</p>
        : error !== undefined
          ? <p className={css.notice} role="alert">
              <span>{t('rulesLoadFailed', { message: error })}</span>
              <Button size="sm" variant="outline" onClick={() => { setReloadToken(token => token + 1) }}>{t('rulesReload')}</Button>
            </p>
          : <>
              <TeamMarkdownEditor
                id="team-workspace-rules-text"
                label={t('rulesTextLabel')}
                value={draft}
                onChange={value => { setDraft(value); setOutcome(undefined) }}
                disabled={saving}
                rows={12}
                maxBytes={maxBytes}
                t={t}
              />
              <div className={css.rulesActions}>
                <Button size="sm" variant="outline" disabled={saving} onClick={() => { setReloadToken(token => token + 1) }}>{t('rulesReload')}</Button>
                <Button size="sm" variant="primary" disabled={saving || over || !dirty} onClick={() => { void save() }}>
                  {saving ? t('saving') : t('rulesSave')}
                </Button>
              </div>
              {outcome !== undefined && <p className={outcome.failure ? css.notice : `${css.notice!} ${css.noticeSaved!}`} role={outcome.failure ? 'alert' : 'status'}>{outcome.text}</p>}
            </>}
  </section>
}
