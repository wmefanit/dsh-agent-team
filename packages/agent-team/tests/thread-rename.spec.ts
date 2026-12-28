import { describe, expect, it } from 'vitest'
// Host boots replay the ledger over a throwaway tree; keep the integration
// budget in mind when adding cases here.
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AGENT_TEAM_RULES_VERSION, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamMainTimelineEntry, AgentTeamThreadRef } from '../src/types.ts'
import { changeBaseline, nextChange } from './helpers/change-stream.ts'
import { alpha, harness, ledgerAtBoot, requestId, withTask } from './helpers/host-harness.ts'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { EmptyAdapter, realHarness } from './helpers/member-harness.ts'

const threadCardOf = (entries: readonly AgentTeamMainTimelineEntry[], threadRef: AgentTeamThreadRef) =>
  entries.find((entry): entry is Extract<AgentTeamMainTimelineEntry, { kind: 'thread-card' }> =>
    entry.kind === 'thread-card' && entry.card.threadRef === threadRef)

async function createProject(ctx: Context, name: string) {
  const result = await ctx.agentTeam.createProject({ requestId: requestId(`project-${name}`), workspaceId: alpha,
    name, description: `${name} work` })
  return result.project
}

async function startTask(ctx: Context, workspaceId: typeof alpha, projectRef: string, body: string, accountable?: string) {
  const result = await ctx.agentTeam.startThread({ kind: 'task', requestId: requestId(`start-${body}`), workspaceId,
    projectRef: projectRef as never, body, ...(accountable === undefined ? {} : { accountable: accountable as never }) })
  if (result.kind !== 'committed' || result.task === undefined) throw new Error(`expected committed Task, received ${result.kind}`)
  return withTask(result)
}

async function startDiscussion(ctx: Context, workspaceId: typeof alpha, projectRef: string, body: string) {
  const result = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId(`start-${body}`), workspaceId,
    projectRef: projectRef as never, body })
  if (result.kind !== 'committed') throw new Error(`expected committed discussion, received ${result.kind}`)
  return result
}

async function staysPendingAcrossMacrotask(promise: Promise<unknown>, ms = 15): Promise<boolean> {
  let settled = false
  void promise.then(() => { settled = true }, () => { settled = true })
  await new Promise(resolve => setTimeout(resolve, ms))
  return !settled
}

describe('AgentTeam Thread display title renames', () => {
  it('renames a Task Thread without touching the ledger and overlays every Host read surface', async () => {
    const test = await harness()
    const ctx = test.ctx
    const project = await createProject(ctx, 'engineering')
    const projectRef = project.projectRef
    const started = await startTask(ctx, alpha, projectRef, 'Original anchor body')
    const threadRef = started.thread.threadRef
    const taskRef = started.task.taskRef
    const ledger = ledgerAtBoot(test)
    const operations = test.facility.get('agent_team')!.table('operations')
    const operationsBefore = [...operations.entries()].length
    const sequenceBefore = ledger.projectionSequence()
    const rulesVersionBefore = ctx.agentTeam.view({ workspaceId: alpha }).rulesVersion
    const historyBefore = ctx.agentTeam.threadHistory({ workspaceId: alpha, taskRef })
    const boardBefore = ctx.agentTeam.taskBoard({ workspaceId: alpha }).open.find(item => item.task.taskRef === taskRef)!
    const mainBefore = ctx.agentTeam.mainStreamHistory({ workspaceId: alpha, projectRef })
    const cardBefore = threadCardOf(mainBefore.entries, threadRef)!
    expect(cardBefore).toBeDefined()

    const renamed = await ctx.agentTeam.renameThread({ requestId: requestId('rename-task'), workspaceId: alpha,
      taskRef, title: '  New display title  ' })
    expect(renamed).toMatchObject({ threadRef, title: 'New display title', revision: 1 })
    expect(renamed.updatedAt).toEqual(expect.any(String))

    // A rename is disposable presentation metadata, not a collaboration fact.
    expect([...operations.entries()]).toHaveLength(operationsBefore)
    expect(ledger.projectionSequence()).toBe(sequenceBefore)
    expect(ctx.agentTeam.view({ workspaceId: alpha }).rulesVersion).toBe(rulesVersionBefore)
    expect(rulesVersionBefore).toBe(AGENT_TEAM_RULES_VERSION)
    expect(() => ledger.validate()).not.toThrow()

    const history = ctx.agentTeam.threadHistory({ workspaceId: alpha, taskRef })
    expect(history.thread).toMatchObject({ threadRef, title: 'New display title', revision: historyBefore.thread.revision })
    expect(history.anchor.body).toBe('Original anchor body')
    expect(history.anchor.messageRef).toBe(historyBefore.anchor.messageRef)

    const read = await ctx.agentTeam.readThread({ requestId: requestId('read-task'), workspaceId: alpha, taskRef })
    expect(read.thread.title).toBe('New display title')
    expect(read.thread.revision).toBe(historyBefore.thread.revision)
    expect(read.anchor.body).toBe('Original anchor body')

    const view = ctx.agentTeam.view({ workspaceId: alpha, threadRef })
    expect(view.threads.find(thread => thread.threadRef === threadRef)?.title).toBe('New display title')
    for (const item of view.items.filter(entry => entry.thread.threadRef === threadRef)) {
      expect(item.thread.title).toBe('New display title')
    }

    expect(ctx.agentTeam.resolveThreadRefs({ workspaceId: alpha, threadRefs: [threadRef] }).resolved).toEqual([
      expect.objectContaining({ threadRef, title: 'New display title' }),
    ])

    const boardAfter = ctx.agentTeam.taskBoard({ workspaceId: alpha }).open.find(item => item.task.taskRef === taskRef)!
    expect(boardAfter.subject).toBe('New display title')
    expect(boardAfter.taskNumber).toBe(boardBefore.taskNumber)
    expect(boardAfter.task).toEqual(boardBefore.task)

    const mainAfter = ctx.agentTeam.mainStreamHistory({ workspaceId: alpha, projectRef })
    const cardAfter = threadCardOf(mainAfter.entries, threadRef)!
    expect(cardAfter.card.anchor.preview).toBe('New display title')
    expect(cardAfter.card.anchor.messageRef).toBe(cardBefore.card.anchor.messageRef)
    expect(cardAfter.card.task?.taskNumber).toBe(boardBefore.taskNumber)

    const readMain = await ctx.agentTeam.readMainStream({ requestId: requestId('read-main'), workspaceId: alpha, projectRef })
    expect(threadCardOf(readMain.entries, threadRef)?.card.anchor.preview).toBe('New display title')

    // The Human wrote the anchor, so the Thread sits in the recent tail before
    // anyone replies; the title and preview both show the new display title.
    const recent = ctx.agentTeam.inbox({ workspaceId: alpha }).recent.find(item => item.thread.threadRef === threadRef)
    expect(recent).toMatchObject({ thread: { threadRef, title: 'New display title' }, previewText: 'New display title' })
  })

  it('keeps a renamed Thread title across a Host restart and advances the title epoch from durable rows', async () => {
    const pool = new MemoryMediaPool()
    const first = await harness(pool)
    const project = await createProject(first.ctx, 'persisted')
    const discussion = await startDiscussion(first.ctx, alpha, project.projectRef, 'Persisted discussion')
    const threadRef = discussion.thread.threadRef
    const ledger = ledgerAtBoot(first)
    const operationsBefore = [...first.facility.get('agent_team')!.table('operations').entries()].length
    const renamed = await first.ctx.agentTeam.renameThread({ requestId: requestId('rename-persist'), workspaceId: alpha,
      threadRef, title: 'Persisted title' })
    expect(renamed.revision).toBe(1)
    expect([...first.facility.get('agent_team')!.table('operations').entries()]).toHaveLength(operationsBefore)
    await first.close()

    const second = await harness(pool)
    expect(second.ctx.agentTeam.threadHistory({ workspaceId: alpha, threadRef }).thread.title).toBe('Persisted title')
    expect(second.ctx.agentTeam.view({ workspaceId: alpha, threadRef }).threads.find(thread => thread.threadRef === threadRef)?.title)
      .toBe('Persisted title')
    expect(second.ctx.agentTeam.resolveThreadRefs({ workspaceId: alpha, threadRefs: [threadRef] }).resolved[0]?.title)
      .toBe('Persisted title')
    expect(second.ctx.agentTeam.inbox({ workspaceId: alpha }).recent.find(item => item.thread.threadRef === threadRef))
      .toMatchObject({ thread: { title: 'Persisted title' }, previewText: 'Persisted title' })
    expect([...second.facility.get('agent_team')!.table('operations').entries()]).toHaveLength(operationsBefore)

    const renamedAgain = await second.ctx.agentTeam.renameThread({ requestId: requestId('rename-persist-2'), workspaceId: alpha,
      threadRef, title: 'Second title' })
    expect(renamedAgain).toMatchObject({ threadRef, title: 'Second title', revision: 2 })
    expect(ledgerAtBoot(second).projectionSequence()).toBe(ledger.projectionSequence())
  })

  it('enforces rename authority, validation, archival, and same-title no-ops', async () => {
    const test = await harness()
    const ctx = test.ctx
    const project = await createProject(ctx, 'authority')
    const projectRef = project.projectRef
    const addMember = (handle: string) => ctx.agentTeam.addMember({ requestId: requestId(`authority-${handle}`), workspaceId: alpha,
      handle, description: 'Authority test member', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const ownerAdded = await addMember('owner')
    const accountableAdded = await addMember('accountable')
    const plainAdded = await addMember('plain')
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('authority-owner-grant'), workspaceId: alpha,
      projectRef, memberId: ownerAdded.status.member.memberId })
    const discussion = await startDiscussion(ctx, alpha, projectRef, 'Discussion body')
    const task = await startTask(ctx, alpha, projectRef, 'Task body', accountableAdded.status.member.memberId)
    const taskThreadRef = task.thread.threadRef
    const discussionThreadRef = discussion.thread.threadRef
    const ledger = ledgerAtBoot(test)
    const actorOf = (added: typeof ownerAdded) => ({ kind: 'member' as const, memberId: added.status.member.memberId, handle: added.status.member.handle })
    const owner = { actor: actorOf(ownerAdded) }
    const accountable = { actor: actorOf(accountableAdded) }
    const plain = { actor: actorOf(plainAdded) }

    expect(ledger.renameThreadContext(agentTeamHumanActor(), alpha, { threadRef: discussionThreadRef }).thread.threadRef)
      .toBe(discussionThreadRef)
    expect(ledger.renameThreadContext(owner.actor, alpha, { threadRef: discussionThreadRef }).thread.threadRef)
      .toBe(discussionThreadRef)
    expect(ledger.renameThreadContext(owner.actor, alpha, { taskRef: task.task.taskRef }).thread.threadRef)
      .toBe(taskThreadRef)
    expect(ledger.renameThreadContext(accountable.actor, alpha, { taskRef: task.task.taskRef }).thread.threadRef)
      .toBe(taskThreadRef)
    expect(() => ledger.renameThreadContext(plain.actor, alpha, { taskRef: task.task.taskRef })).toThrow(/thread_rename_forbidden/)
    expect(() => ledger.renameThreadContext(accountable.actor, alpha, { threadRef: discussionThreadRef })).toThrow(/thread_rename_forbidden/)
    expect(() => ledger.renameThreadContext(owner.actor, alpha, { threadRef: discussionThreadRef, taskRef: task.task.taskRef }))
      .toThrow(/does not belong/)

    const empty = await expect(ctx.agentTeam.renameThread({ requestId: requestId('rename-empty'), workspaceId: alpha,
      threadRef: taskThreadRef, title: '   ' })).rejects.toThrow(/cannot be empty/)
    expect(empty).toBeDefined()
    await expect(ctx.agentTeam.renameThread({ requestId: requestId('rename-long'), workspaceId: alpha,
      threadRef: taskThreadRef, title: 'x'.repeat(201) })).rejects.toThrow(/at most 200/)
    expect(ctx.agentTeam.threadHistory({ workspaceId: alpha, threadRef: taskThreadRef }).thread.title).toBeUndefined()

    const trimmed = await ctx.agentTeam.renameThread({ requestId: requestId('rename-trim'), workspaceId: alpha,
      threadRef: taskThreadRef, title: '  Trimmed title  ' })
    expect(trimmed.title).toBe('Trimmed title')
    const same = await ctx.agentTeam.renameThread({ requestId: requestId('rename-same'), workspaceId: alpha,
      threadRef: taskThreadRef, title: 'Trimmed title' })
    expect(same).toEqual(trimmed)

    await expect(ctx.agentTeam.renameThread({ requestId: requestId('rename-max'), workspaceId: alpha,
      threadRef: taskThreadRef, title: 'x'.repeat(200) })).resolves.toMatchObject({ title: 'x'.repeat(200) })

    await ctx.agentTeam.archiveProject({ requestId: requestId('archive-project'), workspaceId: alpha, projectRef })
    await expect(ctx.agentTeam.renameThread({ requestId: requestId('rename-archived'), workspaceId: alpha,
      threadRef: taskThreadRef, title: 'Archived title' })).rejects.toThrow(/archived and no longer accepts Team work/)
    expect(() => ledgerAtBoot(test).renameThreadContext(agentTeamHumanActor(), alpha, { threadRef: taskThreadRef }))
      .toThrow(/archived and no longer accepts Team work/)
  })

  it('broadcasts rename changes to workspace, project, thread and scope-less waiters, and stays quiet on a same-title no-op', async () => {
    const test = await harness()
    const ctx = test.ctx
    const project = await createProject(ctx, 'changes')
    const first = await startTask(ctx, alpha, project.projectRef, 'First task')
    const second = await startTask(ctx, alpha, project.projectRef, 'Second task')
    const baseline = await changeBaseline(ctx.agentTeam)
    const globalWaiter = nextChange(ctx.agentTeam)
    const workspaceWaiter = nextChange(ctx.agentTeam, { kind: 'workspace', workspaceId: alpha })
    const projectWaiter = nextChange(ctx.agentTeam, { kind: 'project', projectRef: project.projectRef })
    const threadWaiter = nextChange(ctx.agentTeam, { kind: 'thread', threadRef: first.thread.threadRef })
    const unrelatedController = new AbortController()
    const unrelatedWaiter = nextChange(ctx.agentTeam, { kind: 'thread', threadRef: second.thread.threadRef }, unrelatedController.signal)
    expect(await staysPendingAcrossMacrotask(unrelatedWaiter)).toBe(true)

    const renamed = await ctx.agentTeam.renameThread({ requestId: requestId('rename-change'), workspaceId: alpha,
      taskRef: first.task.taskRef, title: 'Changed title' })
    expect(renamed.revision).toBe(1)
    for (const waiter of [globalWaiter, workspaceWaiter, projectWaiter, threadWaiter]) {
      await expect(waiter).resolves.toMatchObject({ version: baseline.version + 1 })
    }
    expect(await staysPendingAcrossMacrotask(unrelatedWaiter)).toBe(true)
    unrelatedController.abort()
    await expect(unrelatedWaiter).rejects.toThrow(/aborted/)

    // A same-title request returns the stored row without advancing the cursor.
    const afterRename = await changeBaseline(ctx.agentTeam)
    expect(afterRename.version).toBe(baseline.version + 1)
    const quietController = new AbortController()
    const quietWaiter = nextChange(ctx.agentTeam, undefined, quietController.signal)
    const same = await ctx.agentTeam.renameThread({ requestId: requestId('rename-change-same'), workspaceId: alpha,
      taskRef: first.task.taskRef, title: 'Changed title' })
    expect(same).toEqual(renamed)
    expect(await staysPendingAcrossMacrotask(quietWaiter)).toBe(true)
    expect((await changeBaseline(ctx.agentTeam)).version).toBe(afterRename.version)
    quietController.abort()
    await expect(quietWaiter).rejects.toThrow(/aborted/)
  })

  it('lets an Agent Member rename as Project owner or Task accountable and refuses other Members', async () => {
    const test = await realHarness(new EmptyAdapter())
    const ctx = test.ctx
    const project = await ctx.agentTeam.createProject({ requestId: requestId('agent-rename-project'), workspaceId: test.workspaceId,
      name: 'agent-rename', description: 'Agent rename checks' })
    const projectRef = project.project.projectRef
    const addedOwner = await ctx.agentTeam.addMember({ requestId: requestId('agent-rename-owner'), workspaceId: test.workspaceId,
      handle: 'rename-owner', description: 'Owns the project', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const addedAccountable = await ctx.agentTeam.addMember({ requestId: requestId('agent-rename-accountable'), workspaceId: test.workspaceId,
      handle: 'rename-accountable', description: 'Owns the task', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    const addedPlain = await ctx.agentTeam.addMember({ requestId: requestId('agent-rename-plain'), workspaceId: test.workspaceId,
      handle: 'rename-plain', description: 'Ordinary member', presetId: 'team-member', projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('agent-rename-owner-grant'), workspaceId: test.workspaceId,
      projectRef, memberId: addedOwner.status.member.memberId })
    const ownerAgent = ctx.agents.get(addedOwner.status.member.sessionId)! as Agent
    const accountableAgent = ctx.agents.get(addedAccountable.status.member.sessionId)! as Agent
    const plainAgent = ctx.agents.get(addedPlain.status.member.sessionId)! as Agent
    const discussion = await startDiscussion(ctx, test.workspaceId, projectRef, 'Agent discussion')
    const task = await startTask(ctx, test.workspaceId, projectRef, 'Agent task', addedAccountable.status.member.memberId)

    const ownerRename = await ctx.agentTeam.renameThreadForAgent(ownerAgent, { requestId: requestId('agent-rename-owner-call'),
      workspaceId: test.workspaceId, threadRef: discussion.thread.threadRef, title: 'Owner title' })
    expect(ownerRename).toMatchObject({ threadRef: discussion.thread.threadRef, title: 'Owner title', revision: 1 })
    const accountableRename = await ctx.agentTeam.renameThreadForAgent(accountableAgent, { requestId: requestId('agent-rename-accountable-call'),
      workspaceId: test.workspaceId, taskRef: task.task.taskRef, title: 'Accountable title' })
    expect(accountableRename).toMatchObject({ threadRef: task.thread.threadRef, title: 'Accountable title', revision: 2 })
    await expect(ctx.agentTeam.renameThreadForAgent(plainAgent, { requestId: requestId('agent-rename-plain-call'),
      workspaceId: test.workspaceId, taskRef: task.task.taskRef, title: 'Plain title' })).rejects.toThrow(/thread_rename_forbidden/)
    await expect(ctx.agentTeam.renameThreadForAgent(accountableAgent, { requestId: requestId('agent-rename-accountable-discussion'),
      workspaceId: test.workspaceId, threadRef: discussion.thread.threadRef, title: 'Not allowed' })).rejects.toThrow(/thread_rename_forbidden/)

    // A Member reply makes the renamed Task Thread unread for the Human; the
    // Inbox item carries both the new title and the new preview.
    const reply = await ctx.agentTeam.replyForAgent(ownerAgent, { requestId: requestId('agent-rename-reply'), workspaceId: test.workspaceId,
      taskRef: task.task.taskRef, body: 'Owner update', baseRevision: task.thread.revision })
    expect(reply.kind).toBe('committed')
    const inboxItem = ctx.agentTeam.inbox({ workspaceId: test.workspaceId }).items.find(item => item.thread.threadRef === task.thread.threadRef)
    expect(inboxItem).toMatchObject({ thread: { title: 'Accountable title' }, previewText: 'Accountable title' })
    expect(ctx.agentTeam.threadHistory({ workspaceId: test.workspaceId, threadRef: task.thread.threadRef }).thread.title)
      .toBe('Accountable title')
    expect(ctx.agentTeam.resolveThreadRefs({ workspaceId: test.workspaceId, threadRefs: [task.thread.threadRef] }).resolved[0]?.title)
      .toBe('Accountable title')
  })
})
