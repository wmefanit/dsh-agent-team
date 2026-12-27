import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { TEAM_MISSING_REPORT_NOTICE_SUMMARY } from '../src/missing-report-nudge.ts'
import { GatedAdapter, realHarness, requestId, ScriptedAdapter, textResponse, toolCallResponse, waitFor } from './helpers/member-harness.ts'

function hasMissingReportNotice(agent: { session: { deriveMessages: () => readonly { source: unknown; content: unknown }[] } }): boolean {
  return agent.session.deriveMessages().some(message => (message.source as { summary?: string }).summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY)
}

function isMissingReportNotice(message: { source: unknown }): boolean {
  return (message.source as { summary?: string }).summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY
}

/** Flip the Host row's missing-report switch and deliver the volatile update a settings write emits. */
function setMissingReportSwitch(ctx: Context, enabled: boolean): void {
  const config = ctx.agentTeam.config as unknown as { missingReportNudge: { get(): { enabled: boolean } } }
  config.missingReportNudge = { get: () => ({ enabled }) }
  ctx.emit('loader/volatile-update', [])
}

describe('minimal missing-report reminder', () => {
  it('reminds a directly mentioned Member once after the turn ends without a reply, and restricts that reminder turn', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'builder', description: 'Checks releases', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    adapter.enqueue(textResponse('Finished without replying.'))
    const started = await ctx.agentTeam.startThread({ requestId: requestId('thread'), workspaceId, projectRef,
      kind: 'discussion', body: '@builder please check the release' })
    if (started.kind !== 'committed') throw new Error('setup thread failed')
    const threadRef = started.thread.threadRef
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await agent.whenIdle()

    // The reminder is queued as standard notice context without waking the idle driver.
    expect(adapter.requests).toHaveLength(1)
    expect(agent.inbox.nextStep.some(message => (message.source as { summary?: string }).summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY)).toBe(true)
    expect(hasMissingReportNotice(agent)).toBe(false)

    // The next wake consumes it; that reminder turn may only reply to the source.
    adapter.enqueue(toolCallResponse('wrong-post', 'team_message', {
      action: 'post', projectRef: 'project:00000000-0000-0000-0000-000000000000', body: 'wrong target',
    }))
    adapter.enqueue(textResponse('Reminder seen.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'next wake' }], source: { kind: 'user' } }))
    await waitFor(() => adapter.requests.length >= 3 ? true : undefined)
    await agent.whenIdle()
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('<system-reminder>')
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain(threadRef)
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('team_message action')
    expect(hasMissingReportNotice(agent)).toBe(true)
    const toolTexts = agent.session.deriveMessages().flatMap(message => message.role === 'tool'
      ? message.content.flatMap(part => part.type === 'text' ? [part.text] : []) : [])
    expect(toolTexts.join('\n')).toContain('Missing-report reminder turn')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(adapter.requests).toHaveLength(3)
    expect(agent.inbox.nextStep.some(message => (message.source as { summary?: string }).summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY)).toBe(false)
  }, 20_000)

  it('does not remind when the Member replies in the source after being mentioned', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'replier', description: 'Answers mentions', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    adapter.enqueue(toolCallResponse('main-reply', 'team_message', {
      action: 'post', workspaceId, projectRef, body: 'Done, checked the release.',
    }))
    adapter.enqueue(textResponse('Done.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('mention'), workspaceId, projectRef, body: '@replier please check' })
    await waitFor(() => adapter.requests.length >= 2 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(adapter.requests).toHaveLength(2)
    expect(hasMissingReportNotice(agent)).toBe(false)
  }, 20_000)

  it('does not remind after an ordinary non-direct message', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'follower', description: 'Follows the Main stream', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('follow'), workspaceId, projectRef, action: 'follow' })
    adapter.enqueue(textResponse('Noted.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('ordinary'), workspaceId, projectRef, body: 'Ordinary status update' })
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(adapter.requests).toHaveLength(1)
    expect(hasMissingReportNotice(agent)).toBe(false)
  }, 20_000)

  it('does not remind after the turn ended with an error', async () => {
    const adapter = new ScriptedAdapter()
    adapter.failWith = new Error('model unavailable')
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'broken', description: 'Fails its turn', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    await ctx.agentTeam.postMainMessage({ requestId: requestId('mention'), workspaceId, projectRef, body: '@broken please check' })
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(agent.inbox.nextStep.some(message => (message.source as { summary?: string }).summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY)).toBe(false)
  }, 20_000)

  it('does not remind after the turn was aborted by the operator', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'stopped', description: 'Stopped mid-turn', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    await ctx.agentTeam.postMainMessage({ requestId: requestId('mention'), workspaceId, projectRef, body: '@stopped please check' })
    await adapter.started.promise
    agent.cancel({ kind: 'user' })
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(adapter.requests).toHaveLength(1)
    expect(agent.inbox.nextStep.some(message => (message.source as { summary?: string }).summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY)).toBe(false)
  }, 20_000)

  it('does not remind when the master switch is off', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter, 'jsonl', undefined, false, undefined, 'memory', { missingReportNudge: { enabled: false } })
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'muted', description: 'Switch is off', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    adapter.enqueue(textResponse('Finished without replying.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('mention'), workspaceId, projectRef, body: '@muted please check' })
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(agent.inbox.nextStep.some(message => (message.source as { summary?: string }).summary === TEAM_MISSING_REPORT_NOTICE_SUMMARY)).toBe(false)
  }, 20_000)
  it('never nudges an errored mention after a later clean turn', async () => {
    const adapter = new ScriptedAdapter()
    adapter.failWith = new Error('model unavailable')
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'flaky', description: 'Fails then recovers', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    const failed = await ctx.agentTeam.startThread({ requestId: requestId('thread'), workspaceId, projectRef,
      kind: 'discussion', body: '@flaky please check the release' })
    if (failed.kind !== 'committed') throw new Error('setup thread failed')
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(agent.inbox.nextStep.some(isMissingReportNotice)).toBe(false)

    // The later clean turn must not revive the errored mention; only its own direct mention is owed.
    adapter.failWith = undefined
    adapter.enqueue(textResponse('Finished without replying.'))
    const second = await ctx.agentTeam.startThread({ requestId: requestId('thread-2'), workspaceId, projectRef,
      kind: 'discussion', body: '@flaky please check again' })
    if (second.kind !== 'committed') throw new Error('setup second thread failed')
    await waitFor(() => adapter.requests.length >= 2 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    const notice = agent.inbox.nextStep.find(isMissingReportNotice)
    expect(notice).toBeDefined()
    expect(JSON.stringify(notice)).toContain(second.thread.threadRef)
    expect(JSON.stringify(notice)).not.toContain(failed.thread.threadRef)
  }, 20_000)

  it('switch off clears a queued reminder and does not backfill mentions made while off', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: 'Check release' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'muted', description: 'Switch flips mid-flight', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    adapter.enqueue(textResponse('Finished without replying.'))
    const first = await ctx.agentTeam.startThread({ requestId: requestId('thread'), workspaceId, projectRef,
      kind: 'discussion', body: '@muted please check the release' })
    if (first.kind !== 'committed') throw new Error('setup thread failed')
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(agent.inbox.nextStep.some(isMissingReportNotice)).toBe(true)

    // Turning the switch off drops the queued reminder before any wake can carry it.
    setMissingReportSwitch(ctx, false)
    expect(agent.inbox.nextStep.some(isMissingReportNotice)).toBe(false)

    adapter.enqueue(textResponse('Still off.'))
    const second = await ctx.agentTeam.startThread({ requestId: requestId('thread-2'), workspaceId, projectRef,
      kind: 'discussion', body: '@muted mention while off' })
    if (second.kind !== 'committed') throw new Error('setup second thread failed')
    await waitFor(() => adapter.requests.length >= 2 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(JSON.stringify(adapter.requests[1]?.messages)).not.toContain(TEAM_MISSING_REPORT_NOTICE_SUMMARY)
    expect(agent.inbox.nextStep.some(isMissingReportNotice)).toBe(false)

    // Switching back on only covers new direct mentions, not the ones seen while off.
    setMissingReportSwitch(ctx, true)
    adapter.enqueue(textResponse('Finished without replying again.'))
    const third = await ctx.agentTeam.startThread({ requestId: requestId('thread-3'), workspaceId, projectRef,
      kind: 'discussion', body: '@muted after switch on' })
    if (third.kind !== 'committed') throw new Error('setup third thread failed')
    await waitFor(() => adapter.requests.length >= 3 ? true : undefined)
    await agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    const notice = agent.inbox.nextStep.find(isMissingReportNotice)
    expect(notice).toBeDefined()
    expect(JSON.stringify(notice)).toContain(third.thread.threadRef)
    expect(JSON.stringify(notice)).not.toContain(first.thread.threadRef)
    expect(JSON.stringify(notice)).not.toContain(second.thread.threadRef)
  }, 20_000)

})
