import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, IconCloseOutlineRegular, MarkdownText, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentTeamMessageAttachment } from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import { formatByteSize } from './attachment-preview.ts'
import { base64ToBytes, classifyAttachmentPreview, decodeUtf8Text, isMarkdownAttachment, triggerBrowserDownload } from './attachment-viewer.ts'
import { copyText } from './clipboard.ts'
import { readPanelWidthPreference, resolvePanelWidth } from './panel-width.ts'
import { TeamPanelHandle } from './TeamPanelHandle.tsx'
import projectCss from './project.module.css'
import previewCss from './attachment-preview.module.css'

export interface AttachmentPreviewContextValue {
  readonly activeAttachment: AgentTeamMessageAttachment | undefined
  readonly openPreview: (attachment: AgentTeamMessageAttachment) => void
  readonly closePreview: () => void
  readonly saveAttachment: (attachment: AgentTeamMessageAttachment) => Promise<void>
}

const AttachmentPreviewContext = createContext<AttachmentPreviewContextValue | undefined>(undefined)

export function useAttachmentPreview(): AttachmentPreviewContextValue | undefined {
  return useContext(AttachmentPreviewContext)
}

type LoadedState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly name: string; readonly mediaType: string; readonly byteSize: number; readonly bytes: Uint8Array }

export function TeamAttachmentPreviewProvider({
  getAttachment,
  openAttachment,
  t,
  children,
}: {
  readonly getAttachment: TeamConversationProps['getAttachment']
  readonly openAttachment?: TeamConversationProps['openAttachment']
  readonly t: TeamConversationProps['t']
  readonly children: ReactNode
}) {
  const [activeAttachment, setActiveAttachment] = useState<AgentTeamMessageAttachment>()
  const [surface, setSurface] = useState<HTMLElement | null>(null)
  const openPreview = useCallback((attachment: AgentTeamMessageAttachment): void => {
    setActiveAttachment(attachment)
  }, [])
  const closePreview = useCallback((): void => {
    setActiveAttachment(undefined)
  }, [])
  const saveAttachment = useCallback(async (attachment: AgentTeamMessageAttachment): Promise<void> => {
    const result = await getAttachment({ attachmentId: attachment.attachmentId })
    if (!result.ok) return
    const bytes = base64ToBytes(result.value.bytesBase64)
    triggerBrowserDownload(bytes, result.value.name, result.value.mediaType)
  }, [getAttachment])
  useEffect(() => {
    if (surface === null) return
    const seat = () => {
      if (surface.offsetWidth === 0) return
      const width = resolvePanelWidth(surface.offsetWidth, readPanelWidthPreference())
      surface.style.setProperty('--team-panel-width', `${width}px`)
    }
    seat()
    const observer = new ResizeObserver(seat)
    observer.observe(surface)
    return () => { observer.disconnect() }
  }, [surface, activeAttachment])
  const value = useMemo<AttachmentPreviewContextValue>(() => ({
    activeAttachment,
    openPreview,
    closePreview,
    saveAttachment,
  }), [activeAttachment, openPreview, closePreview, saveAttachment])
  return <AttachmentPreviewContext.Provider value={value}>
    <div ref={setSurface} className={previewCss.shell} data-team-preview-shell="">
      <div className={previewCss.stage} data-preview-panel={activeAttachment === undefined ? 'closed' : 'open'}>
        {children}
      </div>
      {activeAttachment !== undefined && <TeamAttachmentPreviewPanel
        key={activeAttachment.attachmentId}
        surface={surface}
        attachment={activeAttachment}
        getAttachment={getAttachment}
        {...(openAttachment === undefined ? {} : { openAttachment })}
        onClose={closePreview}
        t={t}
      />}
    </div>
  </AttachmentPreviewContext.Provider>
}

function TeamAttachmentPreviewPanel({
  surface,
  attachment,
  getAttachment,
  openAttachment,
  onClose,
  t,
}: {
  readonly surface: HTMLElement | null
  readonly attachment: AgentTeamMessageAttachment
  readonly getAttachment: TeamConversationProps['getAttachment']
  readonly openAttachment?: TeamConversationProps['openAttachment']
  readonly onClose: () => void
  readonly t: TeamConversationProps['t']
}) {
  const [loaded, setLoaded] = useState<LoadedState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [markdownMode, setMarkdownMode] = useState<'rendered' | 'raw'>('rendered')
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [hostOpenStatus, setHostOpenStatus] = useState<string>()
  useEffect(() => {
    let mounted = true
    setLoaded({ kind: 'loading' })
    setHostOpenStatus(undefined)
    void getAttachment({ attachmentId: attachment.attachmentId }).then(result => {
      if (!mounted) return
      if (!result.ok) {
        setLoaded({ kind: result.error.code === 'team/attachment-not-found' ? 'missing' : 'failed' })
        return
      }
      const bytes = base64ToBytes(result.value.bytesBase64)
      setLoaded({
        kind: 'ready',
        name: result.value.name,
        mediaType: result.value.mediaType,
        byteSize: result.value.byteSize,
        bytes,
      })
    }).catch(() => {
      if (mounted) setLoaded({ kind: 'failed' })
    })
    return () => { mounted = false }
  }, [attachment.attachmentId, getAttachment, attempt])
  const viewerKind = useMemo(
    () => classifyAttachmentPreview(loaded.kind === 'ready' ? loaded : attachment),
    [attachment, loaded],
  )
  const isMarkdown = useMemo(
    () => isMarkdownAttachment(loaded.kind === 'ready' ? loaded : attachment),
    [attachment, loaded],
  )
  const textContent = useMemo(
    () => loaded.kind === 'ready' && viewerKind === 'text' ? decodeUtf8Text(loaded.bytes) : undefined,
    [loaded, viewerKind],
  )
  const [blobUrl, setBlobUrl] = useState<string>()
  useEffect(() => {
    if (loaded.kind !== 'ready' || (viewerKind !== 'pdf' && viewerKind !== 'audio' && viewerKind !== 'video' && viewerKind !== 'image')) {
      setBlobUrl(undefined)
      return
    }
    const copy = new Uint8Array(loaded.bytes.byteLength)
    copy.set(loaded.bytes)
    const url = URL.createObjectURL(new Blob([copy], { type: loaded.mediaType || 'application/octet-stream' }))
    setBlobUrl(url)
    return () => { URL.revokeObjectURL(url) }
  }, [loaded, viewerKind])
  useEffect(() => {
    if (copyState === 'idle') return
    const timer = setTimeout(() => { setCopyState('idle') }, 1200)
    return () => { clearTimeout(timer) }
  }, [copyState])
  const handleCopy = useCallback((): void => {
    if (textContent === undefined) return
    void copyText(textContent).then(ok => { setCopyState(ok ? 'copied' : 'failed') })
  }, [textContent])
  const handleSave = useCallback((): void => {
    if (loaded.kind !== 'ready') return
    triggerBrowserDownload(loaded.bytes, loaded.name, loaded.mediaType)
  }, [loaded])
  const handleOpenOnHost = useCallback(async (): Promise<void> => {
    if (openAttachment === undefined) return
    setHostOpenStatus(t('openingFile', { name: attachment.name }))
    try {
      const result = await openAttachment({ attachmentId: attachment.attachmentId, action: 'open' })
      if (!result.ok) setHostOpenStatus(t('openFileFailed', { name: attachment.name }))
      else if (!result.value.opened) setHostOpenStatus(t('openFileUnavailable', { name: attachment.name }))
      else setHostOpenStatus(undefined)
    } catch {
      setHostOpenStatus(t('openFileFailed', { name: attachment.name }))
    }
  }, [attachment.attachmentId, attachment.name, openAttachment, t])
  const displayName = loaded.kind === 'ready' ? loaded.name : attachment.name
  const displaySize = formatByteSize(loaded.kind === 'ready' ? loaded.byteSize : attachment.byteSize)
  const displayType = loaded.kind === 'ready' ? loaded.mediaType : attachment.mediaType
  return <aside
    className={`${projectCss.panel} ${previewCss.panel}`}
    aria-label={t('attachmentPreviewLabel', { name: displayName })}
    data-team-attachment-preview=""
  >
    <TeamPanelHandle surface={surface} label={t('resizePanel')} />
    <header className={projectCss.panelHead}>
      <h2 className={projectCss.panelTitle} title={displayName}>{displayName}</h2>
      <span className={previewCss.headMeta}>{displaySize}</span>
      <Tooltip content={t('close')}>
        <Button size="icon" variant="ghost" aria-label={t('close')} onClick={onClose}>
          <IconCloseOutlineRegular />
        </Button>
      </Tooltip>
    </header>
    {loaded.kind === 'ready' && <div className={previewCss.toolbar}>
      <div className={previewCss.toolbarGroup}>
        {viewerKind === 'text' && isMarkdown && <>
          <button type="button" className={previewCss.modeButton} aria-pressed={markdownMode === 'rendered'} onClick={() => { setMarkdownMode('rendered') }}>
            {t('previewModeRendered')}
          </button>
          <button type="button" className={previewCss.modeButton} aria-pressed={markdownMode === 'raw'} onClick={() => { setMarkdownMode('raw') }}>
            {t('previewModeRaw')}
          </button>
        </>}
        {viewerKind !== 'text' && <span className={previewCss.headMeta}>{displayType}</span>}
      </div>
      <div className={previewCss.toolbarGroup}>
        {textContent !== undefined && <Button size="sm" variant="ghost" onClick={handleCopy}>
          {copyState === 'copied' ? t('copiedMessage') : copyState === 'failed' ? t('copyMessageFailed') : t('previewCopyContent')}
        </Button>}
        <Button size="sm" variant="outline" onClick={handleSave}>{t('saveFileLocally')}</Button>
        {openAttachment !== undefined && <Button size="sm" variant="ghost" onClick={() => { void handleOpenOnHost() }}>{t('openFileOnHost')}</Button>}
      </div>
    </div>}
    {hostOpenStatus !== undefined && <div className={previewCss.toolbar} role="status"><span className={previewCss.headMeta}>{hostOpenStatus}</span></div>}
    <div className={loaded.kind === 'ready' && viewerKind === 'pdf' ? previewCss.bodyFrame : previewCss.body}>
      {loaded.kind === 'loading' && <p className={previewCss.state}>{t('previewLoading')}</p>}
      {loaded.kind === 'missing' && <p className={previewCss.state} role="alert">{t('attachmentExpired')}</p>}
      {loaded.kind === 'failed' && <div className={previewCss.state} role="alert">
        <span>{t('previewFailed', { name: displayName })}</span>
        <Button size="sm" variant="outline" onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</Button>
      </div>}
      {loaded.kind === 'ready' && viewerKind === 'text' && textContent !== undefined && (
        isMarkdown && markdownMode === 'rendered'
          ? <div className={previewCss.markdown}><MarkdownText text={textContent} /></div>
          : <pre className={previewCss.code}><code>{textContent}</code></pre>
      )}
      {loaded.kind === 'ready' && viewerKind === 'pdf' && blobUrl !== undefined && (
        <iframe className={previewCss.pdfFrame} src={blobUrl} title={displayName} />
      )}
      {loaded.kind === 'ready' && viewerKind === 'audio' && blobUrl !== undefined && (
        <div className={previewCss.mediaBox}><audio className={previewCss.audio} controls src={blobUrl} /></div>
      )}
      {loaded.kind === 'ready' && viewerKind === 'video' && blobUrl !== undefined && (
        <div className={previewCss.mediaBox}><video className={previewCss.video} controls src={blobUrl} /></div>
      )}
      {loaded.kind === 'ready' && viewerKind === 'image' && blobUrl !== undefined && (
        <div className={previewCss.mediaBox}><img className={previewCss.video} src={blobUrl} alt={displayName} /></div>
      )}
      {loaded.kind === 'ready' && viewerKind === 'binary' && (
        <div className={previewCss.metaCard}>
          <div className={previewCss.metaTitle}>{displayName}</div>
          <div className={previewCss.metaLine}>{displaySize} · {displayType}</div>
          <div className={previewCss.metaLine}>{t('previewUnsupported')}</div>
          <div className={previewCss.actions}>
            <Button size="sm" variant="outline" onClick={handleSave}>{t('saveFileLocally')}</Button>
            {openAttachment !== undefined && <Button size="sm" variant="ghost" onClick={() => { void handleOpenOnHost() }}>{t('openFileOnHost')}</Button>}
          </div>
        </div>
      )}
    </div>
  </aside>
}
