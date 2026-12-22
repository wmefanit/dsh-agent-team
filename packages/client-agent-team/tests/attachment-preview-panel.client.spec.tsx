// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bytesToBase64 } from '../src/client/attachment-preview.ts'
import { base64ToBytes, classifyAttachmentPreview, decodeUtf8Text, isMarkdownAttachment } from '../src/client/attachment-viewer.ts'
import { TeamAttachmentPreviewProvider } from '../src/client/TeamAttachmentPreviewPanel.tsx'
import { TeamMessage } from '../src/client/TeamMessage.tsx'
import { zh } from '../src/client/locales.ts'
import type { AgentTeamAttachmentId, AgentTeamMemberId, AgentTeamMessageAttachment } from '@contexera/dsh-agent-team/types'

function t(key: string, params?: Record<string, string | number>): string {
  const template = (zh as Record<string, string>)[key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''))
}

function makeAttachment(id: string, name: string, mediaType: string, byteSize = 128): AgentTeamMessageAttachment {
  return {
    attachmentId: id as AgentTeamAttachmentId,
    name,
    mediaType,
    byteSize,
  }
}

function encodeUtf8Base64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text))
}

afterEach(() => {
  cleanup()
})

describe('attachment-viewer helpers', () => {
  it('classifies attachment kinds by mediaType and extension', () => {
    expect(classifyAttachmentPreview({ name: 'notes.md', mediaType: 'application/octet-stream' })).toBe('text')
    expect(classifyAttachmentPreview({ name: 'data.json', mediaType: 'application/json' })).toBe('text')
    expect(classifyAttachmentPreview({ name: 'page.html', mediaType: 'text/html' })).toBe('text')
    expect(classifyAttachmentPreview({ name: 'report.pdf', mediaType: 'application/pdf' })).toBe('pdf')
    expect(classifyAttachmentPreview({ name: 'clip.mp3', mediaType: 'audio/mpeg' })).toBe('audio')
    expect(classifyAttachmentPreview({ name: 'demo.mp4', mediaType: 'video/mp4' })).toBe('video')
    expect(classifyAttachmentPreview({ name: 'pic.png', mediaType: 'image/png' })).toBe('image')
    expect(classifyAttachmentPreview({ name: 'icon.svg', mediaType: 'image/svg+xml' })).toBe('text')
    expect(classifyAttachmentPreview({ name: 'archive.zip', mediaType: 'application/zip' })).toBe('binary')
  })

  it('detects markdown attachments', () => {
    expect(isMarkdownAttachment({ name: 'README.md', mediaType: 'application/octet-stream' })).toBe(true)
    expect(isMarkdownAttachment({ name: 'doc', mediaType: 'text/markdown' })).toBe(true)
    expect(isMarkdownAttachment({ name: 'plain.txt', mediaType: 'text/plain' })).toBe(false)
  })

  it('round-trips UTF-8 text through base64', () => {
    const sample = '你好，世界！' + String.fromCharCode(10) + 'line 2'
    expect(decodeUtf8Text(base64ToBytes(encodeUtf8Base64(sample)))).toBe(sample)
  })
})

describe('TeamAttachmentPreviewProvider right-panel integration', () => {
  it('opens markdown attachments in the right panel without calling host openAttachment', async () => {
    const md = makeAttachment('11111111-1111-1111-1111-111111111111', 'notes.md', 'text/markdown')
    const getAttachment = vi.fn(async () => ({
      ok: true as const,
      value: { name: md.name, mediaType: md.mediaType, byteSize: md.byteSize, bytesBase64: encodeUtf8Base64('# 标题' + String.fromCharCode(10, 10) + '正文内容') },
    }))
    const openAttachment = vi.fn(async () => ({ ok: true as const, value: { opened: true } }))

    render(
      <TeamAttachmentPreviewProvider getAttachment={getAttachment} openAttachment={openAttachment} t={t}>
        <TeamMessage
          senderName="Alice"
          memberId={'member:1' as AgentTeamMemberId}
          human={false}
          body="看下这个附件"
          attachments={[md]}
          loadAttachment={getAttachment}
          openAttachment={openAttachment}
          t={t}
        />
      </TeamAttachmentPreviewProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: '打开 notes.md' }))
    const panel = await screen.findByLabelText('预览 notes.md')
    expect(panel.getAttribute('data-team-attachment-preview')).toBe('')
    await waitFor(() => expect(panel.textContent).toContain('正文内容'))
    expect(getAttachment).toHaveBeenCalledWith({ attachmentId: md.attachmentId })
    expect(openAttachment).not.toHaveBeenCalled()

    // Toggle to raw mode
    fireEvent.click(screen.getByRole('button', { name: '原文' }))
    await waitFor(() => expect(panel.textContent).toContain('# 标题'))

    // Close panel
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByLabelText('预览 notes.md')).toBeNull()
  })

  it('renders HTML attachments as escaped code instead of executable DOM', async () => {
    const html = makeAttachment('22222222-2222-2222-2222-222222222222', 'test.html', 'text/html')
    const payload = '<script>window.__xss=true</script><div>raw html</div>'
    const getAttachment = vi.fn(async () => ({
      ok: true as const,
      value: { name: html.name, mediaType: html.mediaType, byteSize: html.byteSize, bytesBase64: encodeUtf8Base64(payload) },
    }))

    render(
      <TeamAttachmentPreviewProvider getAttachment={getAttachment} t={t}>
        <TeamMessage
          senderName="Bob"
          memberId={'member:2' as AgentTeamMemberId}
          human={false}
          body="html 附件"
          attachments={[html]}
          loadAttachment={getAttachment}
          t={t}
        />
      </TeamAttachmentPreviewProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: '打开 test.html' }))
    const panel = await screen.findByLabelText('预览 test.html')
    await waitFor(() => expect(panel.querySelector('pre code')?.textContent).toBe(payload))
    expect(panel.querySelector('script')).toBeNull()
  })

  it('renders binary fallback card with save and host-open actions', async () => {
    const zip = makeAttachment('33333333-3333-3333-3333-333333333333', 'bundle.zip', 'application/zip', 4096)
    const getAttachment = vi.fn(async () => ({
      ok: true as const,
      value: { name: zip.name, mediaType: zip.mediaType, byteSize: zip.byteSize, bytesBase64: encodeUtf8Base64('PK') },
    }))
    const openAttachment = vi.fn(async () => ({ ok: true as const, value: { opened: true } }))

    render(
      <TeamAttachmentPreviewProvider getAttachment={getAttachment} openAttachment={openAttachment} t={t}>
        <TeamMessage
          senderName="Carol"
          memberId={'member:3' as AgentTeamMemberId}
          human={false}
          body="zip 附件"
          attachments={[zip]}
          loadAttachment={getAttachment}
          openAttachment={openAttachment}
          t={t}
        />
      </TeamAttachmentPreviewProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: '打开 bundle.zip' }))
    const panel = await screen.findByLabelText('预览 bundle.zip')
    await waitFor(() => expect(panel.textContent).toContain('暂不支持在右侧栏直接预览此文件类型'))
    expect(panel.textContent).toContain('保存到本地')
    expect(panel.textContent).toContain('在服务器打开')
    expect(openAttachment).not.toHaveBeenCalled()
  })
})
