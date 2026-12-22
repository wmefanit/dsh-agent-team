export type AttachmentViewerKind = 'image' | 'text' | 'pdf' | 'audio' | 'video' | 'binary'

const TEXT_MEDIA_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/javascript',
  'application/ecmascript',
  'application/typescript',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/sql',
  'application/csv',
  'application/x-sh',
  'application/x-ndjson',
  'image/svg+xml',
])

const TEXT_EXTENSIONS = new Set([
  'md', 'markdown', 'mdx', 'txt', 'log', 'csv', 'tsv',
  'json', 'jsonl', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env',
  'xml', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'svg',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts',
  'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'lua', 'r',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'sql', 'diff', 'patch', 'proto', 'graphql', 'gql', 'makefile', 'dockerfile', 'gitignore',
])

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdx'])

function fileExtension(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf(String.fromCharCode(92))) + 1).toLowerCase()
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return base
  return base.slice(dot + 1)
}

/** Classify an attachment by media type and filename extension for right-panel preview. */
export function classifyAttachmentPreview(attachment: { readonly name: string; readonly mediaType: string }): AttachmentViewerKind {
  const mediaType = attachment.mediaType.trim().toLowerCase().split(';')[0]?.trim() ?? ''
  const ext = fileExtension(attachment.name)
  if (mediaType === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (mediaType.startsWith('image/') && mediaType !== 'image/svg+xml') return 'image'
  if (mediaType.startsWith('audio/')) return 'audio'
  if (mediaType.startsWith('video/')) return 'video'
  if (mediaType.startsWith('text/') || TEXT_MEDIA_TYPES.has(mediaType) || TEXT_EXTENSIONS.has(ext)) return 'text'
  return 'binary'
}

/** Return whether an attachment should offer a Markdown rendered/raw preview toggle. */
export function isMarkdownAttachment(attachment: { readonly name: string; readonly mediaType: string }): boolean {
  const mediaType = attachment.mediaType.trim().toLowerCase().split(';')[0]?.trim() ?? ''
  if (mediaType === 'text/markdown' || mediaType === 'text/x-markdown') return true
  return MARKDOWN_EXTENSIONS.has(fileExtension(attachment.name))
}

/** Decode a base64 payload into raw bytes. */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** Decode raw bytes as UTF-8 text without throwing on invalid sequences. */
export function decodeUtf8Text(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

/** Save raw bytes via a temporary Blob download link (used only as an explicit fallback action). */
export function triggerBrowserDownload(bytes: Uint8Array, name: string, mediaType: string): void {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy], { type: mediaType || 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name || 'attachment'
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
}
