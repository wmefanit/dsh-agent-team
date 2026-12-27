import { describe, expect, it, vi } from 'vitest'
import { teamStaffing } from '../src/staffing-tool.ts'

function makeExec(host: Record<string, unknown>) {
  return {
    callId: 'call-1',
    agent: {
      id: 'agent:live-caller',
      ctx: { get: (key: string) => key === 'agentTeam' ? host : undefined },
    },
  } as never
}

describe('team_staffing tool negative & boundary contract', () => {
  it('rejects ownerMode=remove and unsupported actions at schema validation before calling Host', async () => {
    const host = {
      staffingCreateMemberForAgent: vi.fn(),
      staffingJoinWorkspaceForAgent: vi.fn(),
      staffingSetProjectOwnerForAgent: vi.fn(),
    }
    await expect(teamStaffing.execute({
      action: 'set_project_owner',
      workspaceId: 'workspace:alpha',
      projectRef: 'project:alpha',
      memberRef: 'member:other',
      ownerMode: 'remove' as never,
      responsibility: '',
    }, makeExec(host))).rejects.toThrow(/must be one of \["add","update"\]/)

    for (const action of ['edit_delegated_staffing', 'grant_permission', 'archive_member', 'delete_member', 'update_settings']) {
      await expect(teamStaffing.execute({
        action: action as never,
        workspaceId: 'workspace:alpha',
      }, makeExec(host))).rejects.toThrow(/must be one of/)
    }

    expect(host.staffingCreateMemberForAgent).not.toHaveBeenCalled()
    expect(host.staffingJoinWorkspaceForAgent).not.toHaveBeenCalled()
    expect(host.staffingSetProjectOwnerForAgent).not.toHaveBeenCalled()
  })

  it('passes exec.agent verbatim and strips spoofed identity/preset fields before calling Host', async () => {
    const host = {
      staffingCreateMemberForAgent: vi.fn(async () => ({
        requestId: 'staffing:agent:live-caller:call-1',
        outcome: 'committed',
        memberRef: 'member:new',
        handle: 'dev-a',
        workspaceId: 'workspace:alpha',
        model: 'my/pi_7',
      })),
    }
    const exec = makeExec(host)
    const res = await teamStaffing.execute({
      action: 'create_member',
      workspaceId: 'workspace:alpha',
      handle: 'dev-a',
      description: 'New dev',
      ...({ memberId: 'member:boss', callerMemberId: 'member:boss', presetId: 'team-manager' } as object),
    }, exec) as { outcome?: string }
    expect(res.outcome).toBe('committed')
    expect(host.staffingCreateMemberForAgent).toHaveBeenCalledTimes(1)
    const [passedAgent, passedReq] = host.staffingCreateMemberForAgent.mock.calls[0] as unknown as [unknown, Record<string, unknown>]
    expect(passedAgent).toBe((exec as { agent: unknown }).agent)
    expect(passedReq).not.toHaveProperty('memberId')
    expect(passedReq).not.toHaveProperty('callerMemberId')
    expect(passedReq).not.toHaveProperty('presetId')
  })

  it('requires an Agent session and non-empty workspaceId', async () => {
    await expect(teamStaffing.execute({
      action: 'create_member',
      workspaceId: 'workspace:alpha',
      handle: 'a',
      description: 'b',
    }, { callId: 'c1', agent: undefined } as never)).rejects.toThrow(/requires an Agent session/)
  })
})
