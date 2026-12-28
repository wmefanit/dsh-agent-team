import { describe, expect, it, onTestFinished } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { realHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

const MOCK_MODEL = { provider: 'mock', model: 'mock' } as const

/** The live manager Agent for one Host. */
async function openManager(ctx: Context): Promise<Agent> {
  const opened = await ctx.agentTeam.openManagerSession({})
  if (opened.status !== 'ready') throw new Error(`expected a ready manager Session, received '${opened.status}'`)
  const agent = ctx.agents.get(opened.sessionId)
  if (agent === undefined) throw new Error('expected the manager Agent to be registered')
  return agent
}

/** The one catalog the manager's writes are validated against. */
function provideModelCatalog(ctx: Context): void {
  ctx.provide('modelController', {
    catalog: async () => ({
      default: { provider: 'mock', model: 'mock' },
      routableProviders: ['mock'],
      groups: [{ id: 'mock', name: 'Mock', models: [{ id: 'mock', name: 'Mock', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } }] }],
      failures: [],
    }),
  })
}

/** Replace the Host's delegated staffing grants for one test, the way the settings panel does at runtime. */
function setGrants(ctx: Context, grants: readonly { memberId: AgentTeamMemberId; workspaceIds: readonly string[]; actions: readonly string[] }[]): void {
  const config = ctx.agentTeam.config as unknown as { delegatedStaffing?: { get(): unknown } }
  config.delegatedStaffing = { get: () => grants }
}

describe('管理者与委派招临时工（Host）', () => {
  it('管理者 member_create 招 Member-wide 临时工：保留 handle、记录无 threadRef', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    provideModelCatalog(ctx)
    const manager = await openManager(ctx)

    const created = await ctx.agentTeam.managerCreateMemberForAgent(manager, {
      requestId: requestId('manager-ephemeral'), workspaceId, handle: 'temp-helper', description: '一次性核对', model: MOCK_MODEL, ephemeral: true,
    })
    expect(created.outcome).toBe('committed')
    expect(created.status.member.handle).toBe('temp-helper')
    const status = ctx.agentTeam.membersForClient({ workspaceId }).find(entry => entry.member.memberId === created.memberRef)
    expect(status?.ephemeral).toMatchObject({ baseHandle: 'temp-helper' })
    expect(status?.ephemeral?.threadRef).toBeUndefined()
    expect(status?.ephemeral?.archivedAt).toBeUndefined()
  }, 30_000)

  it('管理者 member_create 带 threadRef 派入 Thread：handle 变 角色-临时#N', async () => {
    const adapter = new ScriptedAdapter()
    for (const marker of ['SPARE_1', 'SPARE_2']) adapter.enqueue(textResponse(marker))
    const { ctx, workspaceId, human } = await realHarness(adapter)
    provideModelCatalog(ctx)
    const manager = await openManager(ctx)
    const project = await human.createProject('Release')
    const thread = await human.startDiscussion(project, 'Thread seed')

    const created = await ctx.agentTeam.managerCreateMemberForAgent(manager, {
      requestId: requestId('manager-ephemeral-thread'), workspaceId, handle: 'reviewer', description: '一次性审查',
      model: MOCK_MODEL, ephemeral: true, threadRef: thread.threadRef,
    })
    expect(created.status.member.handle).toMatch(/^reviewer-临时#\d+$/)
    const status = ctx.agentTeam.membersForClient({ workspaceId }).find(entry => entry.member.memberId === created.memberRef)
    expect(status?.ephemeral).toMatchObject({ threadRef: thread.threadRef, projectRef: project.projectRef, baseHandle: 'reviewer' })
  }, 30_000)

  it('非管理者会话招临时工被拒，且不写账本不留成员', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, checkout } = await realHarness(adapter)
    await openManager(ctx)
    const ordinary = await ctx.agents.create({
      sessionId: SessionId('session-non-manager'), meta: { cwd: checkout, agentPreset: 'standard' }, agentOptions: MOCK_MODEL,
    })
    onTestFinished(async () => { await ordinary.dispose() })
    const before = ctx.agentTeam.status().sequence

    await expect(ctx.agentTeam.managerCreateMemberForAgent(ordinary.agent, {
      requestId: requestId('non-manager-ephemeral'), workspaceId, handle: 'temp-helper', description: '一次性核对', ephemeral: true,
    })).rejects.toThrow()
    expect(ctx.agentTeam.status().sequence).toBe(before)
    expect(ctx.agentTeam.membersForClient({ workspaceId }).some(entry => entry.member.handle === 'temp-helper')).toBe(false)
  }, 30_000)

  it('委派招人 create_member 招临时工：授权成员成功，未授权成员与撤销后都被拒且不留孤儿', async () => {
    const adapter = new ScriptedAdapter()
    for (const marker of ['SPARE_1', 'SPARE_2']) adapter.enqueue(textResponse(marker))
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    const lead = await human.addMember('lead', { projectRefs: [project.projectRef], model: MOCK_MODEL })
    const other = await human.addMember('other', { projectRefs: [project.projectRef], model: MOCK_MODEL })
    setGrants(ctx, [{ memberId: lead.memberId, workspaceIds: [workspaceId], actions: ['create_member'] }])

    const hired = await ctx.agentTeam.staffingCreateMemberForAgent(lead.agent, {
      requestId: requestId('staffing-ephemeral'), workspaceId, handle: 'temp-hire', description: '一次性核对', model: 'mock/mock', ephemeral: true,
    })
    expect(hired).toMatchObject({ outcome: 'committed', handle: 'temp-hire', ephemeral: true })
    const status = ctx.agentTeam.membersForClient({ workspaceId }).find(entry => entry.member.memberId === hired.memberRef)
    expect(status?.ephemeral).toMatchObject({ baseHandle: 'temp-hire' })
    expect(status?.ephemeral?.threadRef).toBeUndefined()

    await expect(ctx.agentTeam.staffingCreateMemberForAgent(other.agent, {
      requestId: requestId('staffing-forbidden'), workspaceId, handle: 'temp-hire-2', description: '一次性核对', model: 'mock/mock', ephemeral: true,
    })).rejects.toThrow(/not authorized/)
    expect(ctx.agentTeam.membersForClient({ workspaceId }).some(entry => entry.member.handle === 'temp-hire-2')).toBe(false)

    setGrants(ctx, [])
    await expect(ctx.agentTeam.staffingCreateMemberForAgent(lead.agent, {
      requestId: requestId('staffing-revoked'), workspaceId, handle: 'temp-hire-3', description: '一次性核对', model: 'mock/mock', ephemeral: true,
    })).rejects.toThrow(/not authorized/)
    expect(ctx.agentTeam.membersForClient({ workspaceId }).some(entry => entry.member.handle === 'temp-hire-3')).toBe(false)
  }, 30_000)

  it('委派招人 create_member 带 threadRef 派入 Thread：handle 变 角色-临时#N', async () => {
    const adapter = new ScriptedAdapter()
    for (const marker of ['SPARE_1', 'SPARE_2']) adapter.enqueue(textResponse(marker))
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    const thread = await human.startDiscussion(project, 'Thread seed')
    const lead = await human.addMember('lead', { projectRefs: [project.projectRef], model: MOCK_MODEL })
    setGrants(ctx, [{ memberId: lead.memberId, workspaceIds: [workspaceId], actions: ['create_member'] }])

    const hired = await ctx.agentTeam.staffingCreateMemberForAgent(lead.agent, {
      requestId: requestId('staffing-ephemeral-thread'), workspaceId, handle: 'reviewer', description: '一次性审查',
      model: 'mock/mock', ephemeral: true, threadRef: thread.threadRef,
    })
    expect(hired.handle).toMatch(/^reviewer-临时#\d+$/)
    expect(hired.ephemeral).toBe(true)
    const status = ctx.agentTeam.membersForClient({ workspaceId }).find(entry => entry.member.memberId === hired.memberRef)
    expect(status?.ephemeral).toMatchObject({ threadRef: thread.threadRef, projectRef: project.projectRef, baseHandle: 'reviewer' })
  }, 30_000)
})
