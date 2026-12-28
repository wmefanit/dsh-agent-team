import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamEphemeralMemberScope } from '../src/ephemeral-member-store.ts'
import type {
  AgentTeamAgentMember,
  AgentTeamMemberActor,
  AgentTeamMemberId,
} from '../src/types.ts'
import { alpha, committed, requestId } from './helpers/host-harness.ts'
import { openTestLedger } from './helpers/ledger-harness.ts'

const human = agentTeamHumanActor()

async function setup() {
  const scopes = new Map<AgentTeamMemberId, AgentTeamEphemeralMemberScope>()
  const test = await openTestLedger({
    initialize: true,
    ledgerOptions: { ephemeralMemberOf: memberId => scopes.get(memberId) },
  })
  const { ledger } = test
  const project = (await ledger.createProject({
    requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work', actor: human,
  })).value.project
  const addMember = async (handle: string): Promise<{ readonly member: AgentTeamAgentMember; readonly actor: AgentTeamMemberActor }> => {
    const memberId = `member:${handle}` as AgentTeamMemberId
    const member: AgentTeamAgentMember = {
      memberId,
      sessionId: SessionId(`session:${memberId}`),
      workspaceId: alpha,
      handle,
      description: `${handle} description`,
      presetId: 'team-member',
      model: { provider: 'mock', model: 'mock' },
      privateMemoryPath: `/tmp/${memberId}`,
      state: 'enabled',
    }
    await ledger.addMember({
      requestId: requestId(`add-${handle}`), actor: human, workspaceId: alpha,
      member, handle, description: member.description, presetId: member.presetId,
      projectRefs: [], model: { provider: 'mock', model: 'mock' },
    })
    return { member, actor: { kind: 'member', memberId: member.memberId, handle: member.handle } }
  }
  const startThread = async (id: string, body: string) => committed((await ledger.startThread({
    requestId: requestId(id), workspaceId: alpha, projectRef: project.projectRef, kind: 'task', body, actor: human,
  })).value)
  const threadA = await startThread('start-a', 'Thread A')
  const threadB = await startThread('start-b', 'Thread B')
  const ephemeral = await addMember('审查员-临时#1')
  const ordinary = await addMember('builder')
  const scope: AgentTeamEphemeralMemberScope = {
    memberId: ephemeral.member.memberId,
    workspaceId: alpha,
    threadRef: threadA.thread.threadRef,
    projectRef: project.projectRef,
    templateId: 'reviewer',
    baseHandle: '审查员',
    createdAt: '2026-10-20T10:00:00.000Z',
    lastActiveAt: '2026-10-20T10:00:00.000Z',
  }
  scopes.set(ephemeral.member.memberId, scope)
  return { ...test, ledger, project, threadA, threadB, ephemeral, ordinary, scopes, scope }
}

describe('ephemeral Member ledger scope', () => {
  it('keeps reads, writes, Inbox, Task board and mention delivery inside the dispatched Thread', async () => {
    const { ledger, project, threadA, threadB, ephemeral, ordinary } = await setup()
    const threadRefA = threadA.thread.threadRef
    const threadRefB = threadB.thread.threadRef

    // The scope view and read answer only the dispatched Thread.
    const view = ledger.view({ workspaceId: alpha, includeCatalog: true }, ephemeral.member.memberId)
    expect(view.threads.map(thread => thread.threadRef)).toContain(threadRefA)
    expect(view.threads.map(thread => thread.threadRef)).not.toContain(threadRefB)
    expect(view.items.every(item => item.message.threadRef === threadRefA)).toBe(true)
    expect(ledger.view({ workspaceId: alpha, threadRef: threadRefA }, ephemeral.member.memberId).threads.map(thread => thread.threadRef))
      .toEqual([threadRefA])
    expect(() => ledger.view({ workspaceId: alpha, threadRef: threadRefB }, ephemeral.member.memberId))
      .toThrow(/scoped to Thread/)

    const readA = await ledger.readThread({ requestId: requestId('read-a'), workspaceId: alpha, threadRef: threadRefA, actor: ephemeral.actor })
    expect(readA.value.thread.threadRef).toBe(threadRefA)
    await expect(ledger.readThread({ requestId: requestId('read-b'), workspaceId: alpha, threadRef: threadRefB, actor: ephemeral.actor }))
      .rejects.toThrow(/scoped to Thread/)

    // Writes commit inside the Thread and are refused everywhere else.
    const replyA = committed((await ledger.reply({
      requestId: requestId('reply-a'), workspaceId: alpha, threadRef: threadRefA, baseRevision: threadA.thread.revision,
      body: 'reviewing', actor: ephemeral.actor,
    })).value)
    expect(replyA.message.threadRef).toBe(threadRefA)
    await expect(ledger.reply({
      requestId: requestId('reply-b'), workspaceId: alpha, threadRef: threadRefB, baseRevision: threadB.thread.revision,
      body: 'out of scope', actor: ephemeral.actor,
    })).rejects.toThrow(/scoped to Thread/)

    // A mention reaches the ephemeral only from its own Thread.
    await ledger.readThread({ requestId: requestId('human-read-a'), workspaceId: alpha, threadRef: threadRefA, actor: human })
    const mentionA = committed((await ledger.reply({
      requestId: requestId('mention-a'), workspaceId: alpha, threadRef: threadRefA, baseRevision: replyA.thread.revision,
      body: `@${ephemeral.member.handle} please check`, actor: human,
    })).value)
    expect(mentionA.directMarkers.map(marker => marker.memberId)).toContain(ephemeral.member.memberId)
    const mentionB = committed((await ledger.reply({
      requestId: requestId('mention-b'), workspaceId: alpha, threadRef: threadRefB, baseRevision: threadB.thread.revision,
      body: `@${ephemeral.member.handle} please check`, actor: human,
    })).value)
    expect(mentionB.directMarkers.map(marker => marker.memberId)).not.toContain(ephemeral.member.memberId)

    // Inbox and Task board stay scoped to the same Thread.
    const inbox = ledger.inbox(ephemeral.actor, { workspaceId: alpha })
    expect(inbox.items.map(item => item.thread.threadRef)).toEqual([threadRefA])
    const board = ledger.taskBoard(ephemeral.actor, { workspaceId: alpha })
    expect(board.open.map(item => item.threadRef)).toEqual([threadRefA])
    expect(board.open).toHaveLength(1)

    // Project-level candidate lists never offer the ephemeral Member.
    const projectView = ledger.view({ workspaceId: alpha, projectRef: project.projectRef })
    expect(projectView.members.map(member => member.memberId)).toContain(ordinary.member.memberId)
    expect(projectView.members.map(member => member.memberId)).not.toContain(ephemeral.member.memberId)
    const directoryView = ledger.view({ workspaceId: alpha, includeWorkspaceDirectory: true }, ordinary.member.memberId)
    expect(directoryView.directory?.memberIds).not.toContain(ephemeral.member.memberId)
  })

  it('refuses Project-wide surfaces and Task accountability for an ephemeral Member', async () => {
    const { ledger, project, threadA, ephemeral, ordinary } = await setup()
    const threadRefA = threadA.thread.threadRef

    await expect(ledger.postMainMessage({
      requestId: requestId('main-post'), workspaceId: alpha, projectRef: project.projectRef, body: 'hello', actor: ephemeral.actor,
    })).rejects.toThrow(/only works inside its own Thread/)
    await expect(ledger.readMainStream({
      requestId: requestId('main-read'), workspaceId: alpha, projectRef: project.projectRef, actor: ephemeral.actor,
    })).rejects.toThrow(/only works inside its own Thread/)
    expect(() => ledger.mainStreamHistory(ephemeral.actor, { workspaceId: alpha, projectRef: project.projectRef }))
      .toThrow(/only works inside its own Thread/)
    await expect(ledger.startThread({
      requestId: requestId('start-by-eph'), workspaceId: alpha, projectRef: project.projectRef, kind: 'discussion', body: 'new thread', actor: ephemeral.actor,
    })).rejects.toThrow(/only works inside its own Thread/)
    await expect(ledger.sendDm({
      requestId: requestId('dm-from-eph'), workspaceId: alpha, recipientMemberId: ordinary.member.memberId, body: 'hi', actor: ephemeral.actor,
    })).rejects.toThrow(/only works inside its own Thread/)
    await expect(ledger.sendDm({
      requestId: requestId('dm-to-eph'), workspaceId: alpha, recipientMemberId: ephemeral.member.memberId, body: 'hi', actor: ordinary.actor,
    })).rejects.toThrow(/cannot receive DMs/)
    await expect(ledger.startThread({
      requestId: requestId('task-accountable-eph'), workspaceId: alpha, projectRef: project.projectRef, kind: 'task',
      body: 'task for eph', accountable: ephemeral.member.memberId, actor: human,
    })).rejects.toThrow(/cannot be accountable/)
    await expect(ledger.addProjectOwner({
      requestId: requestId('owner-eph'), workspaceId: alpha, projectRef: project.projectRef, memberId: ephemeral.member.memberId, actor: human,
    })).rejects.toThrow(/cannot own a Project/)

    // A Main stream mention is not a candidate either; @all is plain text in current rules.
    const posted = committed((await ledger.postMainMessage({
      requestId: requestId('main-human'), workspaceId: alpha, projectRef: project.projectRef,
      body: `@${ephemeral.member.handle} @all`, actor: human,
    })).value)
    expect(posted.markers.map(marker => marker.memberId)).not.toContain(ephemeral.member.memberId)
    expect(threadRefA).toBe(threadA.thread.threadRef)
  })

  it('drops archived ephemerals from mention candidates and resolves dispatch Threads', async () => {
    const { ledger, project, threadA, threadB, ephemeral, scopes, scope } = await setup()
    const threadRefA = threadA.thread.threadRef
    const threadRefB = threadB.thread.threadRef

    expect(ledger.resolveEphemeralDispatchThread(alpha, threadRefA)).toEqual({ threadRef: threadRefA, projectRef: project.projectRef })
    expect(() => ledger.resolveEphemeralDispatchThread(alpha, 'thread:missing' as never)).toThrow()

    await ledger.archiveMember({ requestId: requestId('archive-eph'), memberId: ephemeral.member.memberId, actor: human })
    scopes.set(ephemeral.member.memberId, { ...scope, archivedAt: '2026-10-20T11:00:00.000Z' })

    const reply = committed((await ledger.reply({
      requestId: requestId('mention-archived'), workspaceId: alpha, threadRef: threadRefA, baseRevision: threadA.thread.revision,
      body: `@${ephemeral.member.handle} still there?`, actor: human,
    })).value)
    expect(reply.directMarkers.map(marker => marker.memberId)).not.toContain(ephemeral.member.memberId)
    expect(threadRefB).not.toBe(threadRefA)
  })
})
