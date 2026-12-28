import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGENT_TEAM_RULES_VERSION } from '../src/ledger.ts'
import { GatedAdapter, realHarness, requestId, ScriptedAdapter, textResponse, waitFor } from './helpers/member-harness.ts'

const MOCK_MODEL = { provider: 'mock', model: 'mock' } as const

describe('ephemeral Member Host lifecycle', () => {
  it('derives from a source Member, isolates private memory, reuses Thread context, and replays idempotently', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    const projectRef = project.projectRef
    const source = await human.addMember('builder', { projectRefs: [projectRef], model: MOCK_MODEL })
    const sentinel = 'SOURCE_ONLY_MEMORY_SENTINEL'
    await writeFile(join(source.raw.privateMemoryPath, 'memory.md'), `# Member memory\n${sentinel}\n`)

    const started = await human.startDiscussion(project, 'Thread seed: review the release checklist.')
    const threadRef = started.threadRef
    const other = await human.startDiscussion(project, 'Another Thread')
    const rulesBefore = ctx.agentTeam.status().rulesVersion
    expect(rulesBefore).toBe(AGENT_TEAM_RULES_VERSION)

    const request = {
      requestId: requestId('ephemeral'),
      workspaceId,
      threadRef,
      sourceMemberId: source.memberId,
    }
    const created = await ctx.agentTeam.createEphemeralMember(request)
    expect(created.status.member.handle).toBe('builder-临时#1')
    expect(created.status.member.privateMemoryPath).not.toBe(source.raw.privateMemoryPath)
    expect(created.status.ephemeral).toMatchObject({
      threadRef,
      projectRef,
      sourceMemberId: source.memberId,
      baseHandle: 'builder',
    })
    expect(created.status.ephemeral?.archivedAt).toBeUndefined()
    expect(created.workspaceIds).toEqual([workspaceId])

    const ephemeralMemory = await readFile(join(created.status.member.privateMemoryPath, 'memory.md'), 'utf8')
    expect(ephemeralMemory).not.toContain(sentinel)
    expect(await readFile(join(source.raw.privateMemoryPath, 'memory.md'), 'utf8')).toContain(sentinel)

    const scoped = ctx.agentTeam.membersForClient({ workspaceId, threadRef })
    expect(scoped.some(status => status.member.memberId === created.status.member.memberId)).toBe(true)
    expect(ctx.agentTeam.membersForClient({ workspaceId, threadRef: other.threadRef })
      .some(status => status.member.memberId === created.status.member.memberId)).toBe(false)
    expect(ctx.agentTeam.membersForClient({ workspaceId })
      .some(status => status.member.memberId === created.status.member.memberId)).toBe(true)

    const replay = await ctx.agentTeam.createEphemeralMember(request)
    expect(replay.status.member.memberId).toBe(created.status.member.memberId)
    expect(replay.status.member.handle).toBe('builder-临时#1')

    adapter.enqueue(textResponse('Reviewed the checklist.'))
    const replied = await ctx.agentTeam.reply({
      requestId: requestId('mention-ephemeral'),
      workspaceId,
      threadRef,
      baseRevision: started.raw.revision,
      body: `@${created.status.member.handle} 请审查这段`,
    })
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    const agent = ctx.agents.get(created.status.member.sessionId)
    expect(agent).toBeDefined()
    await agent!.whenIdle()
    const req0 = adapter.requests[0] as unknown as Record<string, unknown>
    const requestText = JSON.stringify(adapter.requests[0]?.messages)
    expect(requestText).toContain('Direct Team mention')
    expect(requestText).toContain(`@${created.status.member.handle} 请审查这段`)
    expect(requestText).not.toContain(sentinel)
    expect(ctx.agentTeam.status().rulesVersion).toBe(rulesBefore)

    const read = await ctx.agentTeam.readThread({ requestId: requestId('read'), workspaceId, threadRef })
    expect(read.anchor.body).toBe('Thread seed: review the release checklist.')
    const history = ctx.agentTeam.threadHistory({ workspaceId, threadRef })
    expect(history.facts.some(fact => fact.kind === 'message' && fact.message.body.includes(`@${created.status.member.handle}`))).toBe(true)
  }, 20_000)

  it('dispatches an ephemeral template from startThread with a generated mention and unique handles', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    adapter.enqueue(textResponse('Verified.'))
    const started = await ctx.agentTeam.startThread({
      requestId: requestId('thread-ephemeral'),
      workspaceId,
      projectRef: project.projectRef,
      kind: 'discussion',
      body: 'Verify the release.',
      ephemeral: { templateId: 'tester', model: MOCK_MODEL },
    })
    if (started.kind !== 'committed') throw new Error('startThread was not committed')
    const threadRef = started.thread.threadRef
    const members = ctx.agentTeam.membersForClient({ workspaceId, threadRef })
    const ephemeral = members.find(status => status.member.handle === '测试员-临时#1')
    expect(ephemeral?.ephemeral).toMatchObject({ threadRef, projectRef: project.projectRef, templateId: 'tester', baseHandle: '测试员' })
    const read = await ctx.agentTeam.readThread({ requestId: requestId('read-thread'), workspaceId, threadRef })
    expect(read.anchor.body).toBe('Verify the release.')
    const history = ctx.agentTeam.threadHistory({ workspaceId, threadRef })
    expect(history.facts.some(fact => fact.kind === 'message' && fact.message.body.includes('@测试员-临时#1 请参与本帖'))).toBe(true)

    adapter.enqueue(textResponse('Verified another.'))
    const second = await ctx.agentTeam.startThread({
      requestId: requestId('thread-ephemeral-2'),
      workspaceId,
      projectRef: project.projectRef,
      kind: 'discussion',
      body: 'Verify another release.',
      ephemeral: { templateId: 'tester', model: MOCK_MODEL },
    })
    if (second.kind !== 'committed') throw new Error('second startThread was not committed')
    expect(ctx.agentTeam.membersForClient({ workspaceId, threadRef: second.thread.threadRef })
      .some(status => status.member.handle === '测试员-临时#2')).toBe(true)
  }, 20_000)

  it('auto-archives idle ephemerals, keeps running ones alive, and preserves Thread facts', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId, human } = await realHarness(adapter, 'jsonl', undefined, false, undefined, 'memory', { ephemeralMember: { idleMs: 80 } })
    const project = await human.createProject('Release')
    const rulesBefore = ctx.agentTeam.status().rulesVersion
    const started = await ctx.agentTeam.startThread({
      requestId: requestId('idle-thread'),
      workspaceId,
      projectRef: project.projectRef,
      kind: 'discussion',
      body: 'Keep this thread fact after archival.',
      ephemeral: { templateId: 'reviewer', model: MOCK_MODEL },
    })
    if (started.kind !== 'committed') throw new Error('startThread was not committed')
    const threadRef = started.thread.threadRef
    await adapter.started.promise
    const created = ctx.agentTeam.membersForClient({ workspaceId, threadRef })
      .find(status => status.member.handle === '审查员-临时#1')
    expect(created).toBeDefined()
    const memberId = created!.member.memberId

    // The running Member must survive several idle sweeps.
    await new Promise(resolve => setTimeout(resolve, 700))
    expect(ctx.agentTeam.membersForClient({ workspaceId, threadRef })
      .some(status => status.member.memberId === memberId)).toBe(true)

    adapter.release.resolve()
    const agent = ctx.agents.get(created!.member.sessionId)
    expect(agent).toBeDefined()
    await agent!.whenIdle()
    await waitFor(() => ctx.agentTeam.membersForClient({ workspaceId, threadRef, includeArchivedEphemeral: true })
      .find(status => status.member.memberId === memberId && status.member.state === 'archived' && status.ephemeral?.archivedAt !== undefined), 5_000)

    expect(ctx.agentTeam.membersForClient({ workspaceId, threadRef })
      .some(status => status.member.memberId === memberId)).toBe(false)
    const archived = ctx.agentTeam.membersForClient({ workspaceId, includeArchivedEphemeral: true })
      .find(status => status.member.memberId === memberId)
    expect(archived?.member.state).toBe('archived')
    expect(archived?.ephemeral?.archivedAt).toBeDefined()
    expect(ctx.agentTeam.status().rulesVersion).toBe(rulesBefore)

    const history = ctx.agentTeam.threadHistory({ workspaceId, threadRef })
    expect(history.anchor.body).toBe('Keep this thread fact after archival.')
    expect(history.facts.some(fact => fact.kind === 'message' && fact.message.body.includes('@审查员-临时#1 请参与本帖'))).toBe(true)
  }, 20_000)
})
