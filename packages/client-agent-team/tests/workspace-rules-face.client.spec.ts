// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createWorkspaceRulesFace } from '../src/client/workspace-rules.ts'

describe('Workspace rules face', () => {
  it('keeps the snapshot stable until the Workspace projection changes', () => {
    let snapshot = {
      items: [{ workspaceId: 'w1' as WorkspaceId, title: 'one', path: '/one' }],
    }
    let notify: (() => void) | undefined
    const subscribe = vi.fn((listener: () => void) => {
      notify = listener
      return () => {}
    })
    const load = vi.fn(async () => ({ ok: true as const, value: { text: '', byteSize: 0, maxBytes: 8192, exists: false, digest: 'd' } }))
    const save = vi.fn(async () => ({ ok: true as const, value: { text: '', byteSize: 0, maxBytes: 8192, exists: false, digest: 'd' } }))
    const face = createWorkspaceRulesFace({ getSnapshot: () => snapshot, subscribe }, { load, save })

    // useSyncExternalStore compares snapshots by identity: a fresh mapped array
    // on every read would make the settings section re-render forever.
    const first = face.getWorkspaces()
    expect(face.getWorkspaces()).toBe(first)
    expect(first.map(item => item.title)).toEqual(['one'])

    snapshot = {
      items: [...snapshot.items, { workspaceId: 'w2' as WorkspaceId, title: 'two', path: '/two' }],
    }
    const next = face.getWorkspaces()
    expect(next).not.toBe(first)
    expect(next.map(item => item.title)).toEqual(['one', 'two'])
    expect(face.getWorkspaces()).toBe(next)

    const unsubscribe = face.subscribeWorkspaces(() => {})
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(notify).toBeTypeOf('function')
    unsubscribe()
  })
})
