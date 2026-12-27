import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLedger, AGENT_TEAM_HUMAN_MEMBER_ID, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamMemberActor, AgentTeamRequestId } from '../src/types.ts'
import { addLedgerMember, alpha, committed, harness, ledgerAtBoot, makeOwner, requestId, withTask } from './helpers/host-harness.ts'
import { openTestTable } from './helpers/ledger-harness.ts'

describe('follower visibility and Human cancellation', () => {
  it('lists follower reasons and lets the Human cancel another Member without losing @ delivery', async () => {
    const test = await harness()
    const project = await test.ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = ledgerAtBoot(test)
    const { member, actor } = await addLedgerMember(ledger, project.project.projectRef)
    const started = withTask(committed((await ledger.startThread({ requestId: requestId('start'), workspaceId: alpha,
      projectRef: project.project.projectRef, kind: 'task', body: 'Task', actor: agentTeamHumanActor() })).value))

    const follow = await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    expect(follow.committed).toBe(true)
    expect(ledger.threadObservations(agentTeamHumanActor(), { workspaceId: alpha, taskRef: started.task.taskRef })).toMatchObject({
      followers: [AGENT_TEAM_HUMAN_MEMBER_ID, member.memberId],
      followerDetails: [
        { memberId: AGENT_TEAM_HUMAN_MEMBER_ID, reason: 'project-owner' },
        { memberId: member.memberId, reason: 'self' },
      ],
    })

    const first = committed((await ledger.reply({ requestId: requestId('first'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'ordinary update', baseRevision: started.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(ledger.inbox(actor, { workspaceId: alpha }).items.some(item => item.thread.threadRef === started.thread.threadRef)).toBe(true)

    const cancel = await ledger.changeAttention({ requestId: requestId('cancel'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow', targetMemberId: member.memberId, actor: agentTeamHumanActor() })
    expect(cancel.committed).toBe(true)
    const afterCancel = {
      followers: [AGENT_TEAM_HUMAN_MEMBER_ID],
      followerDetails: [{ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, reason: 'project-owner' }],
    }
    expect(ledger.threadObservations(agentTeamHumanActor(), { workspaceId: alpha, taskRef: started.task.taskRef })).toMatchObject(afterCancel)
    // A fresh ledger over the same records keeps the cancellation, so a page refresh cannot bring the follower back.
    expect(ledgerAtBoot(test).threadObservations(agentTeamHumanActor(), { workspaceId: alpha, taskRef: started.task.taskRef })).toMatchObject(afterCancel)

    const second = committed((await ledger.reply({ requestId: requestId('second'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'after cancel', baseRevision: first.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(ledger.inbox(actor, { workspaceId: alpha }).items.some(item => item.thread.threadRef === started.thread.threadRef)).toBe(false)

    await ledger.reply({ requestId: requestId('mention'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: `@${member.handle} please check`, baseRevision: second.thread.revision, actor: agentTeamHumanActor() })
    const mentioned = ledger.inbox(actor, { workspaceId: alpha }).items.find(item => item.thread.threadRef === started.thread.threadRef)
    expect(mentioned).toMatchObject({ directCount: 1 })
  })

  it('reports project-owner and claim reasons and allows cancel while the target holds an active Claim', async () => {
    const test = await harness()
    const project = await test.ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = ledgerAtBoot(test)
    const { member, actor } = await addLedgerMember(ledger, project.project.projectRef)
    await makeOwner(ledger, project.project.projectRef, member.memberId)
    const started = withTask(committed((await ledger.startThread({ requestId: requestId('start'), workspaceId: alpha,
      projectRef: project.project.projectRef, kind: 'task', body: 'Task', actor: agentTeamHumanActor() })).value))
    await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    expect(ledger.threadObservations(agentTeamHumanActor(), { workspaceId: alpha, taskRef: started.task.taskRef }).followerDetails)
      .toContainEqual({ memberId: member.memberId, reason: 'project-owner' })
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'work', baseRevision: started.thread.revision, actor })).value)
    expect(claimed.thread.revision).toBeGreaterThan(started.thread.revision)
    expect(ledger.threadObservations(agentTeamHumanActor(), { workspaceId: alpha, taskRef: started.task.taskRef }).followerDetails)
      .toContainEqual({ memberId: member.memberId, reason: 'claim' })

    const cancel = await ledger.changeAttention({ requestId: requestId('cancel'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow', targetMemberId: member.memberId, actor: agentTeamHumanActor() })
    expect(cancel.committed).toBe(true)
    expect(ledger.threadObservations(agentTeamHumanActor(), { workspaceId: alpha, taskRef: started.task.taskRef }).followers)
      .not.toContain(member.memberId)
  })

  it('shows Main stream followers to the Human only and cancels one Member there', async () => {
    const test = await harness()
    const project = await test.ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = ledgerAtBoot(test)
    const { member, actor } = await addLedgerMember(ledger, project.project.projectRef)
    await makeOwner(ledger, project.project.projectRef, member.memberId)
    const projectRef = project.project.projectRef

    const humanView = ledger.view({ workspaceId: alpha, projectRef })
    expect(humanView.mainFollowers).toEqual([
      { memberId: AGENT_TEAM_HUMAN_MEMBER_ID, reason: 'project-owner' },
      { memberId: member.memberId, reason: 'project-owner' },
    ])
    expect(ledger.view({ workspaceId: alpha, projectRef }, member.memberId).mainFollowers).toBeUndefined()

    const cancel = await ledger.changeAttention({ requestId: requestId('cancel-main'), workspaceId: alpha, projectRef,
      action: 'unfollow', targetMemberId: member.memberId, actor: agentTeamHumanActor() })
    expect(cancel.committed).toBe(true)
    expect(ledger.view({ workspaceId: alpha, projectRef }).mainFollowers).toEqual([
      { memberId: AGENT_TEAM_HUMAN_MEMBER_ID, reason: 'project-owner' },
    ])
    void actor
  })

  it('refuses Member target changes, Human follow impersonation, unknown targets, and colliding replays', async () => {
    const test = await harness()
    const project = await test.ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = ledgerAtBoot(test)
    const first = await addLedgerMember(ledger, project.project.projectRef)
    const second = await addLedgerMember(ledger, project.project.projectRef)
    const started = withTask(committed((await ledger.startThread({ requestId: requestId('start'), workspaceId: alpha,
      projectRef: project.project.projectRef, kind: 'task', body: 'Task', actor: agentTeamHumanActor() })).value))
    await ledger.changeAttention({ requestId: requestId('follow-first'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor: first.actor })
    await ledger.changeAttention({ requestId: requestId('follow-second'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor: second.actor })

    await expect(ledger.changeAttention({ requestId: requestId('member-target'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow', targetMemberId: second.member.memberId, actor: first.actor }))
      .rejects.toThrow(/Only the Human may change another Member's Attention/)
    await expect(ledger.changeAttention({ requestId: requestId('human-follow-other'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'follow', targetMemberId: first.member.memberId, actor: agentTeamHumanActor() }))
      .rejects.toThrow(/may only unfollow another Member's Attention/)
    await expect(ledger.changeAttention({ requestId: requestId('unknown-target'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow', targetMemberId: 'member:missing' as never, actor: agentTeamHumanActor() }))
      .rejects.toThrow(/unknown Member/)

    const cancel = { requestId: requestId('cancel-second'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow' as const, targetMemberId: second.member.memberId, actor: agentTeamHumanActor() }
    expect((await ledger.changeAttention(cancel)).committed).toBe(true)
    const replay = await ledger.changeAttention(cancel)
    expect(replay.committed).toBe(false)
    expect(replay.value.thread.threadRef).toBe(started.thread.threadRef)
    await expect(ledger.changeAttention({ ...cancel, targetMemberId: first.member.memberId })).rejects.toThrow()
  })

  it('makes an older build refuse a ledger that adopted rules version 11', async () => {
    const { table } = await openTestTable()
    const ledger = new AgentTeamLedger(table)
    await ledger.initialize()
    expect(() => new AgentTeamLedger(table, { rulesVersion: 10 }))
      .toThrow(/adopted rules version 11, but this build implements up to 10; open it with a newer release/)
  })

  it('refuses target cancellation on a ledger that only adopted rules version 10', async () => {
    const { table } = await openTestTable()
    const human = agentTeamHumanActor()
    const alphaId = WorkspaceId('workspace:alpha')
    const ledger = new AgentTeamLedger(table, { rulesVersion: 10 })
    await ledger.initialize()
    const projectRef = (await ledger.createProject({ requestId: requestId('p10'), actor: human, workspaceId: alphaId, name: 'alpha', description: '' })).value.project.projectRef
    const memberId = 'member:alice' as never
    const member: AgentTeamAgentMember = { memberId, sessionId: SessionId('session:alice'), workspaceId: alphaId, handle: 'alice', description: '',
      presetId: 'team-member', model: { provider: 'mock', model: 'mock' }, privateMemoryPath: '/tmp/alice', state: 'enabled' }
    await ledger.addMember({ requestId: requestId('add'), actor: human, member, handle: member.handle, description: '', presetId: 'team-member',
      workspaceId: alphaId, projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const actor = { kind: 'member' as const, memberId, handle: 'alice' } as AgentTeamMemberActor
    const started = withTask(committed((await ledger.startThread({ requestId: requestId('start10'), workspaceId: alphaId,
      projectRef, kind: 'task', body: 'Task', actor: human })).value))
    await ledger.changeAttention({ requestId: requestId('follow10'), workspaceId: alphaId, taskRef: started.task.taskRef, action: 'follow', actor })
    await expect(ledger.changeAttention({ requestId: requestId('cancel10'), workspaceId: alphaId, taskRef: started.task.taskRef,
      action: 'unfollow', targetMemberId: memberId, actor: human }))
      .rejects.toThrow(/Changing another Member's Attention needs rules version 11/)
  })
})
