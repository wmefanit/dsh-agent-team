import { describe, expect, it, vi } from 'vitest'
import { DelegatedStaffingController, type SettingsDescribeLike } from '../src/client/delegated-staffing.ts'

function makeSettings(overrides?: Partial<SettingsDescribeLike>): SettingsDescribeLike {
  return {
    describe: vi.fn(async () => ({
      ok: true as const,
      value: {
        writable: true,
        namespaces: [
          {
            ns: 'agent-team',
            revision: 3,
            value: {
              defaultHireModel: 'my/pi_7',
              delegatedStaffing: [
                { memberId: 'member:lead', workspaceIds: ['ws-1'], actions: ['create_member', 'join_workspace'] },
              ],
            },
          },
        ],
      },
    })),
    mutate: vi.fn(async () => ({
      ok: true as const,
      value: {
        ns: 'agent-team',
        revision: 4,
        value: {},
      },
    })),
    ...overrides,
  } as SettingsDescribeLike
}

async function flush() {
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('DelegatedStaffingController', () => {
  it('loads RemoteResult namespace settings and saves updated grants', async () => {
    const settings = makeSettings()
    const controller = new DelegatedStaffingController({ namespace: 'agent-team', settings })
    controller.load()
    await flush()

    const loaded = controller.getSnapshot()
    expect(loaded.status).toBe('ready')
    expect(loaded.writable).toBe(true)
    expect(loaded.revision).toBe(3)
    expect(loaded.defaultHireModel).toBe('my/pi_7')
    expect(loaded.rows).toHaveLength(1)
    expect(loaded.rows[0]?.memberId).toBe('member:lead')

    controller.setDefaultHireModel('my/pi_8')
    controller.toggleAction(loaded.rows[0]!.id, 'set_project_owner')
    expect(controller.getSnapshot().dirty).toBe(true)
    expect(controller.getSnapshot().invalid).toBeUndefined()

    await controller.save()
    expect(settings.mutate).toHaveBeenCalledTimes(1)
    expect(settings.mutate).toHaveBeenCalledWith(
      'agent-team',
      [
        { op: 'set', path: ['defaultHireModel'], value: 'my/pi_8' },
        {
          op: 'set',
          path: ['delegatedStaffing'],
          value: [{ memberId: 'member:lead', workspaceIds: ['ws-1'], actions: ['create_member', 'join_workspace', 'set_project_owner'] }],
        },
      ],
      3,
    )
    const after = controller.getSnapshot()
    expect(after.revision).toBe(4)
    expect(after.dirty).toBe(false)
    expect(after.saveNotice).toEqual({ kind: 'saved' })
  })

  it('rejects malformed default hire model without calling mutate', async () => {
    const settings = makeSettings()
    const controller = new DelegatedStaffingController({ namespace: 'agent-team', settings })
    controller.load()
    await flush()

    controller.setDefaultHireModel('invalid-model')
    await controller.save()
    expect(settings.mutate).not.toHaveBeenCalled()
    expect(controller.getSnapshot().invalid).toContain('provider/model')
  })

  it('surfaces RemoteResult error from describe and mutate cleanly', async () => {
    const settings = makeSettings({
      describe: vi.fn(async () => ({ ok: false as const, error: { code: 'settings/failed', message: 'read denied' } })),
    } as unknown as Partial<SettingsDescribeLike>)
    const controller = new DelegatedStaffingController({ namespace: 'agent-team', settings })
    controller.load()
    await flush()
    expect(controller.getSnapshot().status).toBe('error')
    expect(controller.getSnapshot().error).toBe('read denied')

    const writeSettings = makeSettings({
      mutate: vi.fn(async () => ({ ok: false as const, error: { code: 'settings/conflict', message: 'stale revision' } })),
    } as unknown as Partial<SettingsDescribeLike>)
    const writer = new DelegatedStaffingController({ namespace: 'agent-team', settings: writeSettings })
    writer.load()
    await flush()
    writer.setDefaultHireModel('my/pi_9')
    await writer.save()
    expect(writer.getSnapshot().saving).toBe(false)
    expect(writer.getSnapshot().dirty).toBe(true)
    expect(writer.getSnapshot().saveNotice).toEqual({ kind: 'error', message: 'stale revision' })
  })

  it('discards unsaved row edits back to committed state', async () => {
    const settings = makeSettings()
    const controller = new DelegatedStaffingController({ namespace: 'agent-team', settings })
    controller.load()
    await flush()
    controller.addRow()
    controller.setDefaultHireModel('openai/gpt-5')
    expect(controller.getSnapshot().rows).toHaveLength(2)
    expect(controller.getSnapshot().dirty).toBe(true)
    controller.discard()
    expect(controller.getSnapshot().rows).toHaveLength(1)
    expect(controller.getSnapshot().defaultHireModel).toBe('my/pi_7')
    expect(controller.getSnapshot().dirty).toBe(false)
  })

  it('saveDefaultHireModel mutates only defaultHireModel', async () => {
    const settings = makeSettings()
    const controller = new DelegatedStaffingController({ namespace: 'agent-team', settings })
    controller.load()
    await flush()
    controller.setDefaultHireModel('my/pi_8')
    await controller.saveDefaultHireModel()
    expect(settings.mutate).toHaveBeenCalledWith(
      'agent-team',
      [{ op: 'set', path: ['defaultHireModel'], value: 'my/pi_8' }],
      3,
    )
    expect(controller.getSnapshot().committedDefaultHireModel).toBe('my/pi_8')
    expect(controller.getSnapshot().dirty).toBe(false)
  })

  it('saveMemberWorkspaceActions updates and revokes only target member/workspace', async () => {
    const settings = makeSettings({
      describe: vi.fn(async () => ({
        ok: true as const,
        value: {
          writable: true,
          namespaces: [{
            ns: 'agent-team',
            revision: 7,
            value: {
              defaultHireModel: 'my/pi_7',
              delegatedStaffing: [
                { memberId: 'member:lead', workspaceIds: ['ws-1', 'ws-2'], actions: ['create_member'] },
                { memberId: 'member:other', workspaceIds: ['ws-1'], actions: ['join_workspace'] },
              ],
            },
          }],
        },
      })),
    } as unknown as Partial<SettingsDescribeLike>)
    const controller = new DelegatedStaffingController({ namespace: 'agent-team', settings })
    controller.load()
    await flush()

    // Add a new permission to member:lead in ws-1 — member:other stays intact.
    const grantRes = await controller.saveMemberWorkspaceActions('member:lead', 'ws-1', ['create_member', 'set_project_owner'])
    expect(grantRes).toEqual({ ok: true })
    expect(settings.mutate).toHaveBeenLastCalledWith(
      'agent-team',
      [{
        op: 'set',
        path: ['delegatedStaffing'],
        value: [
          { memberId: 'member:lead', workspaceIds: ['ws-2'], actions: ['create_member'] },
          { memberId: 'member:other', workspaceIds: ['ws-1'], actions: ['join_workspace'] },
          { memberId: 'member:lead', workspaceIds: ['ws-1'], actions: ['create_member', 'set_project_owner'] },
        ],
      }],
      7,
    )

    // Revoke member:lead in ws-1 — ws-2 and member:other stay intact.
    const revokeRes = await controller.saveMemberWorkspaceActions('member:lead', 'ws-1', [])
    expect(revokeRes).toEqual({ ok: true })
    expect(settings.mutate).toHaveBeenLastCalledWith(
      'agent-team',
      [{
        op: 'set',
        path: ['delegatedStaffing'],
        value: [
          { memberId: 'member:lead', workspaceIds: ['ws-2'], actions: ['create_member'] },
          { memberId: 'member:other', workspaceIds: ['ws-1'], actions: ['join_workspace'] },
        ],
      }],
      4,
    )
  })

  it('saveMemberWorkspaceActions rejects writes when session is read-only', async () => {
    const settings = makeSettings({
      describe: vi.fn(async () => ({
        ok: true as const,
        value: { writable: false, namespaces: [{ ns: 'agent-team', revision: 1, value: { defaultHireModel: 'my/pi_7', delegatedStaffing: [] } }] },
      })),
    } as unknown as Partial<SettingsDescribeLike>)
    const controller = new DelegatedStaffingController({ namespace: 'agent-team', settings })
    controller.load()
    await flush()
    const res = await controller.saveMemberWorkspaceActions('member:other', 'ws-1', ['create_member'])
    expect(res.ok).toBe(false)
    expect(settings.mutate).not.toHaveBeenCalled()
  })
})
