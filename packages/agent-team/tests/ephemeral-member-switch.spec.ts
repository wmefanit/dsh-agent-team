import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GatedAdapter, realHarness, requestId, ScriptedAdapter, textResponse, waitFor } from './helpers/member-harness.ts'

const MOCK_MODEL = { provider: 'mock', model: 'mock' } as const

function messagesOf(adapter: ScriptedAdapter, index: number): string {
  return JSON.stringify(adapter.requests[index]?.messages)
}

/** Let a queued notice start its turn, then wait for that turn to converge. */
async function settle(ctx: { agents: { get(id: never): { status: string; whenIdle(): Promise<void> } | undefined } }, sessionId: never): Promise<void> {
  await waitFor(() => ctx.agents.get(sessionId)?.status === 'idle' ? true : undefined)
  await new Promise(resolve => setTimeout(resolve, 150))
  await ctx.agents.get(sessionId)?.whenIdle()
}

describe('设为临时工开关（Host）', () => {
  it('开启即换代清空旧上下文且不读私有记忆，关闭转回常驻并恢复私有记忆', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    const member = await human.addMember('builder', { projectRefs: [project.projectRef], model: MOCK_MODEL })
    const sentinel = 'SOURCE_ONLY_MEMORY_SENTINEL'
    await writeFile(join(member.raw.privateMemoryPath, 'memory.md'), `# Member memory\n${sentinel}\n`)

    const thread = await human.startDiscussion(project, 'Thread A seed')
    adapter.enqueue(textResponse('OLD_ASSISTANT_ANSWER'))
    await human.reply(thread.threadRef, '@builder 第一轮')
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await ctx.agents.get(member.raw.sessionId)?.whenIdle()
    expect(messagesOf(adapter, 0)).toContain(sentinel)

    // 换代后的新代可能立刻被未读事实唤醒；每个可能回合都排一个应答。
    adapter.enqueue(textResponse('TRANSITION_ANSWER'))
    adapter.enqueue(textResponse('SECOND_ANSWER'))
    adapter.enqueue(textResponse('THIRD_ANSWER'))
    const on = await ctx.agentTeam.setMemberEphemeral({
      requestId: requestId('ephemeral-on'), workspaceId, memberId: member.memberId, ephemeral: true,
    })
    expect(on).toMatchObject({ memberId: member.memberId, ephemeral: true, recovered: false })
    const afterOn = ctx.agentTeam.membersForClient({ workspaceId }).find(status => status.member.memberId === member.memberId)
    expect(afterOn?.ephemeral).toBeDefined()
    expect(afterOn?.ephemeral?.threadRef).toBeUndefined()
    expect(afterOn?.member.sessionId).not.toBe(member.raw.sessionId)
    const freshSessionId = afterOn!.member.sessionId
    await settle(ctx as never, freshSessionId as never)

    const secondIndex = adapter.requests.length
    await human.reply(thread.threadRef, '@builder 第二轮')
    await waitFor(() => adapter.requests.length > secondIndex ? true : undefined)
    await ctx.agents.get(freshSessionId)?.whenIdle()
    const second = adapter.requests[secondIndex]!
    expect(second.sessionId).toBe(freshSessionId)
    const secondMessages = JSON.stringify(second.messages)
    expect(secondMessages).toContain('第二轮')
    expect(secondMessages).not.toContain('OLD_ASSISTANT_ANSWER')
    expect(secondMessages).not.toContain(sentinel)
    for (const request of adapter.requests.filter(entry => entry.sessionId === freshSessionId)) {
      expect(JSON.stringify(request.messages)).not.toContain(sentinel)
      expect(JSON.stringify(request.messages)).not.toContain('OLD_ASSISTANT_ANSWER')
    }

    const off = await ctx.agentTeam.setMemberEphemeral({
      requestId: requestId('ephemeral-off'), workspaceId, memberId: member.memberId, ephemeral: false,
    })
    expect(off).toMatchObject({ memberId: member.memberId, ephemeral: false })
    expect(ctx.agentTeam.membersForClient({ workspaceId }).find(status => status.member.memberId === member.memberId)?.ephemeral).toBeUndefined()
    await settle(ctx as never, freshSessionId as never)

    const thirdIndex = adapter.requests.length
    await human.reply(thread.threadRef, '@builder 第三轮')
    await waitFor(() => adapter.requests.length > thirdIndex ? true : undefined)
    await ctx.agents.get(freshSessionId)?.whenIdle()
    expect(JSON.stringify(adapter.requests[thirdIndex]!.messages)).toContain(sentinel)
  }, 30_000)

  it('运行中拒绝开启并回滚旁路记录', async () => {
    const adapter = new GatedAdapter(1)
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    const member = await human.addMember('builder', { projectRefs: [project.projectRef], model: MOCK_MODEL })
    const thread = await human.startDiscussion(project, 'Thread seed')
    await human.reply(thread.threadRef, '@builder 开始干活')
    await adapter.started.promise

    await expect(ctx.agentTeam.setMemberEphemeral({
      requestId: requestId('ephemeral-busy'), workspaceId, memberId: member.memberId, ephemeral: true,
    })).rejects.toThrow()
    expect(ctx.agentTeam.membersForClient({ workspaceId }).find(status => status.member.memberId === member.memberId)?.ephemeral).toBeUndefined()

    adapter.release.resolve()
    await ctx.agents.get(member.raw.sessionId)?.whenIdle()
  }, 30_000)

  it('派入 Thread 的临时工不提供开关', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    const source = await human.addMember('builder', { projectRefs: [project.projectRef], model: MOCK_MODEL })
    const thread = await human.startDiscussion(project, 'Thread seed')
    const created = await ctx.agentTeam.createEphemeralMember({
      requestId: requestId('ephemeral-dispatch'), workspaceId, threadRef: thread.threadRef, sourceMemberId: source.memberId,
    })
    await expect(ctx.agentTeam.setMemberEphemeral({
      requestId: requestId('ephemeral-thread-switch'), workspaceId, memberId: created.status.member.memberId, ephemeral: false,
    })).rejects.toThrow(/Thread/)
  }, 30_000)

  it('同帖追问保留上下文，换到另一帖自动清零', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, human } = await realHarness(adapter)
    const project = await human.createProject('Release')
    const member = await human.addMember('builder', { projectRefs: [project.projectRef], model: MOCK_MODEL })
    const threadA = await human.startDiscussion(project, 'Thread A seed')
    const threadB = await human.startDiscussion(project, 'Thread B seed')
    const sessionOf = () => ctx.agentTeam.membersForClient({ workspaceId })
      .find(status => status.member.memberId === member.memberId)!.member.sessionId

    // 第 k 个请求消费第 k 个应答，所以「上一回合的答案」可以按请求序号算出来。
    const markers = ['TRANSITION_ANSWER', 'A1_ANSWER', 'A2_ANSWER', 'B1_ANSWER', 'SPARE_ANSWER']
    for (const marker of markers) adapter.enqueue(textResponse(marker))
    const on = await ctx.agentTeam.setMemberEphemeral({
      requestId: requestId('ephemeral-on'), workspaceId, memberId: member.memberId, ephemeral: true,
    })
    expect(on.ephemeral).toBe(true)
    const onSession = sessionOf()
    await settle(ctx as never, onSession as never)

    const ask = async (threadRef: typeof threadA.threadRef, body: string) => {
      const index = adapter.requests.length
      await human.reply(threadRef, `@builder ${body}`)
      await waitFor(() => adapter.requests.length > index ? true : undefined)
      await ctx.agents.get(sessionOf())?.whenIdle()
      return { index, request: adapter.requests[index]! }
    }

    const a1 = await ask(threadA.threadRef, 'A1')
    expect(a1.request.sessionId).toBe(onSession)
    const a2 = await ask(threadA.threadRef, 'A2')
    expect(a2.request.sessionId).toBe(onSession)
    // 同帖追问：上一回合的答案仍在上下文里。
    expect(JSON.stringify(a2.request.messages)).toContain(markers[a2.index - 1])

    const b1 = await ask(threadB.threadRef, 'B1')
    expect(b1.request.sessionId).not.toBe(onSession)
    const b1Messages = JSON.stringify(b1.request.messages)
    for (let index = 0; index < b1.index; index += 1) {
      if (adapter.requests[index]!.sessionId !== onSession) continue
      expect(b1Messages).not.toContain(markers[index])
    }
  }, 30_000)
})
