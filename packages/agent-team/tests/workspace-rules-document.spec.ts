/**
 * The Human's edit surface reads and writes one Workspace's `rules.md` through
 * these two helpers: the read names the bytes it saw, and the write refuses a
 * stale digest or an oversized text instead of silently replacing the file.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readWorkspaceRulesDocument,
  WORKSPACE_RULES_MAX_BYTES,
  workspaceRulesFile,
  writeWorkspaceRulesDocument,
} from '../src/workspace-rules-context.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function tempRulesFile(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workspace-rules-doc-'))
  roots.push(root)
  return workspaceRulesFile(root, 'workspace:rules')
}

describe('Workspace rules document store', () => {
  it('reports an absent file as an empty document and does not create it', async () => {
    const file = await tempRulesFile()
    const document = await readWorkspaceRulesDocument(file)
    expect(document).toEqual({ text: '', byteSize: 0, maxBytes: WORKSPACE_RULES_MAX_BYTES, exists: false, digest: 'absent' })
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('creates the directory, writes without a staged leftover, and answers with the bytes now stored', async () => {
    const file = await tempRulesFile()
    const text = '# 规则\n- 只改必要的文件。\n'
    const outcome = await writeWorkspaceRulesDocument(file, text, undefined)
    expect(outcome.kind).toBe('written')
    if (outcome.kind !== 'written') return
    expect(outcome.document).toMatchObject({ text, byteSize: Buffer.byteLength(text, 'utf8'), maxBytes: WORKSPACE_RULES_MAX_BYTES, exists: true })
    expect(outcome.document.digest).not.toBe('absent')
    expect(await readFile(file, 'utf8')).toBe(text)
    expect((await readdir(dirname(file))).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect((await readWorkspaceRulesDocument(file)).digest).toBe(outcome.document.digest)
  })

  it('refuses text over the 8 KiB budget, measures UTF-8 bytes, and accepts the exact limit', async () => {
    const file = await tempRulesFile()
    await writeWorkspaceRulesDocument(file, 'keep me', undefined)
    const tooLarge = 'a'.repeat(WORKSPACE_RULES_MAX_BYTES + 1)
    expect(await writeWorkspaceRulesDocument(file, tooLarge, undefined)).toEqual({
      kind: 'too-large', byteSize: WORKSPACE_RULES_MAX_BYTES + 1, maxBytes: WORKSPACE_RULES_MAX_BYTES,
    })
    // Three-byte characters count by their UTF-8 size, not their character count.
    expect(await writeWorkspaceRulesDocument(file, '规'.repeat(3000), undefined)).toEqual({
      kind: 'too-large', byteSize: 9000, maxBytes: WORKSPACE_RULES_MAX_BYTES,
    })
    expect(await readFile(file, 'utf8')).toBe('keep me')
    expect((await writeWorkspaceRulesDocument(file, 'a'.repeat(WORKSPACE_RULES_MAX_BYTES), undefined)).kind).toBe('written')
  })

  it('refuses a stale digest with the stored document and keeps the newer text', async () => {
    const file = await tempRulesFile()
    const absent = await readWorkspaceRulesDocument(file)
    await writeWorkspaceRulesDocument(file, 'first', absent.digest)
    const first = await readWorkspaceRulesDocument(file)
    const concurrent = await writeWorkspaceRulesDocument(file, 'second', first.digest)
    expect(concurrent.kind).toBe('written')
    if (concurrent.kind !== 'written') return
    const stale = await writeWorkspaceRulesDocument(file, 'third', first.digest)
    expect(stale).toEqual({ kind: 'conflict', document: concurrent.document })
    expect(await readFile(file, 'utf8')).toBe('second')
    // Another writer outside these helpers is detected the same way.
    await writeFile(file, 'edited elsewhere')
    const external = await writeWorkspaceRulesDocument(file, 'fourth', concurrent.document.digest)
    expect(external.kind).toBe('conflict')
    if (external.kind !== 'conflict') return
    expect(external.document.text).toBe('edited elsewhere')
    expect(await readFile(file, 'utf8')).toBe('edited elsewhere')
  })

  it('treats an unreadable path as a failure rather than an empty document', async () => {
    const file = await tempRulesFile()
    await mkdir(file, { recursive: true })
    await expect(readWorkspaceRulesDocument(file)).rejects.toThrow('cannot be read')
    await expect(writeWorkspaceRulesDocument(file, 'x', 'absent')).rejects.toThrow('cannot be read')
  })
})
