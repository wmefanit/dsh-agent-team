// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentTeamInboxActor, AgentTeamMainThreadCard, AgentTeamThread } from '@contexera/dsh-agent-team/types'
import { runtimeWithTeam, type ClientTestBench, type MainStreamSeedEntry } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')

const humanActor = { memberId: 'member:human', name: 'human' } as AgentTeamInboxActor
const builderActor = { memberId: 'member:builder', name: 'builder' } as AgentTeamInboxActor

function discussionCard(threadRef: string, preview: string, newestSequence: number, occurredAt: string, options?: {
  readonly sender?: AgentTeamInboxActor
  readonly participants?: readonly AgentTeamInboxActor[]
  readonly replies?: number
}): AgentTeamMainThreadCard {
  const sender = options?.sender ?? humanActor
  return {
    threadRef: threadRef as AgentTeamMainThreadCard['threadRef'],
    anchor: {
      messageRef: `message:${threadRef}` as AgentTeamMainThreadCard['anchor']['messageRef'],
      sender: sender.memberId,
      preview,
      sequence: newestSequence - 1,
      occurredAt,
    },
    replyCount: options?.replies ?? 0,
    participants: options?.participants ?? [sender],
    newestSequence,
    newestOccurredAt: occurredAt,
    newestActor: sender,
  }
}

function cardEntry(sequence: number, occurredAt: string, card: AgentTeamMainThreadCard): MainStreamSeedEntry {
  return { kind: 'thread-card', sequence, occurredAt, card }
}

function taskCard(base: AgentTeamMainThreadCard): AgentTeamMainThreadCard {
  return {
    ...base,
    task: {
      taskRef: 'task:1' as NonNullable<AgentTeamMainThreadCard['task']>['taskRef'],
      taskNumber: 1,
      status: 'todo',
      resolution: 'open',
      accountable: humanActor.memberId,
      liveClaimOwners: [],
    },
  }
}

async function openDiscussionsProject(options: {
  readonly entries: readonly MainStreamSeedEntry[]
  readonly extraThreads?: readonly AgentTeamThread[]
  readonly seededMessages?: Parameters<typeof runtimeWithTeam>[0] extends infer O ? O extends { seededMessages?: infer S } ? S : never : never
  readonly seedTaskless?: boolean
  readonly seedThreadRef?: string
}): Promise<ClientTestBench> {
  const b = await runtimeWithTeam({
    mode: 'team', workspaceId: 'w1', initialProjects: true,
    mainStreamEntries: [...options.entries],
    ...(options.seededMessages === undefined ? {} : { seededMessages: options.seededMessages }),
    ...(options.seedTaskless === undefined ? {} : { seedTaskless: options.seedTaskless }),
    ...(options.seedThreadRef === undefined ? {} : { seedThreadRef: options.seedThreadRef }),
  })
  if (options.extraThreads !== undefined && options.extraThreads.length > 0) {
    const base = b.viewProjects.getMockImplementation()!
    b.viewProjects.mockImplementation(async (request) => {
      const result = await base(request)
      if (!result.ok) return result
      const threads = [...new Map([...options.extraThreads!, ...result.value.threads].map(thread => [thread.threadRef, thread])).values()]
      return { ...result, value: { ...result.value, threads } }
    })
  }
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  expect(await b.view.findByRole('heading', { name: '# engineering' })).toBeTruthy()
  return b
}

describe('Team Project discussions tab', () => {
  it('lists only taskless discussions newest activity first and counts them on the tab', async () => {
    const older = discussionCard('thread:1', '旧讨论：配色', 5, '2026-10-14T08:00:00.000Z', {
      participants: [humanActor], replies: 2,
    })
    const newer = discussionCard('thread:2', '新讨论：导航栏', 12, '2026-10-14T10:00:00.000Z', {
      sender: builderActor, participants: [builderActor, humanActor], replies: 4,
    })
    const task = taskCard(discussionCard('thread:3', '已经转任务', 9, '2026-10-14T09:30:00.000Z'))
    const b = await openDiscussionsProject({
      entries: [
        cardEntry(5, '2026-10-14T08:00:00.000Z', older),
        cardEntry(9, '2026-10-14T09:30:00.000Z', task),
        cardEntry(12, '2026-10-14T10:00:00.000Z', newer),
      ],
      extraThreads: [
        { threadRef: 'thread:1' as AgentTeamThread['threadRef'], revision: 5 },
        { threadRef: 'thread:2' as AgentTeamThread['threadRef'], revision: 12 },
        { threadRef: 'thread:3' as AgentTeamThread['threadRef'], taskRef: 'task:1' as NonNullable<AgentTeamThread['taskRef']>, revision: 9 },
      ],
    })
    b.seedInbox([{
      workspaceId: 'w1', projectRef: 'project:engineering',
      thread: { threadRef: 'thread:2', revision: 12 },
      unreadCount: 2, directCount: 0,
      previewText: '新讨论：导航栏', newestSequence: 12, newestOccurredAt: '2026-10-14T10:00:00.000Z',
    }])
    await waitFor(() => expect(b.viewProjects.mock.calls.length).toBeGreaterThan(1))

    const tab = b.view.getByRole('tab', { name: '讨论' })
    expect(tab.getAttribute('aria-selected')).toBe('false')
    expect(tab.querySelector('[data-team-count-badge]')?.textContent).toBe('2')

    fireEvent.click(tab)
    expect(tab.getAttribute('aria-selected')).toBe('true')
    const panel = b.view.getByRole('tabpanel')
    expect(panel.getAttribute('aria-labelledby')).toBe(tab.id)
    const rows = await waitFor(() => within(panel).getAllByRole('button', { name: /^打开讨论：/ }))
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('新讨论：导航栏')
    expect(rows[0]!.textContent).toContain('发起人 @builder')
    expect(rows[0]!.textContent).toContain('2 人')
    expect(rows[0]!.textContent).toContain('4 条回复')
    expect(rows[0]!.querySelector('time')?.getAttribute('dateTime')).toBe('2026-10-14T10:00:00.000Z')
    expect(rows[0]!.getAttribute('aria-label')).toContain('未读')
    expect(rows[0]!.querySelector('[data-team-count-badge]')?.textContent).toBe('2')
    expect(rows[1]!.textContent).toContain('旧讨论：配色')
    expect(rows[1]!.textContent).toContain('发起人 human')
    expect(rows[1]!.textContent).toContain('1 人')
    expect(rows[1]!.textContent).toContain('2 条回复')
    expect(rows[1]!.getAttribute('aria-label')).not.toContain('未读')
    expect(rows[1]!.querySelector('[data-team-count-badge]')).toBeNull()
    // A promoted Thread's card carries `task` and stays out of this list.
    expect(within(panel).queryByText('已经转任务')).toBeNull()
  })

  it('opens the discussion panel beside the feed when a row is clicked', async () => {
    const newer = discussionCard('thread:2', '新讨论：导航栏', 12, '2026-10-14T10:00:00.000Z')
    const b = await openDiscussionsProject({
      entries: [cardEntry(12, '2026-10-14T10:00:00.000Z', newer)],
      extraThreads: [{ threadRef: 'thread:2' as AgentTeamThread['threadRef'], revision: 12 }],
      seedTaskless: true,
      seedThreadRef: 'thread:2',
      seededMessages: [{ body: '新讨论：导航栏', occurredAt: '2026-10-14T10:00:00.000Z' }],
    })
    fireEvent.click(b.view.getByRole('tab', { name: '讨论' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^打开讨论：新讨论：导航栏/ }))
    await waitFor(() => expect(b.runtime.ctx.teamNavigation.getSnapshot()).toMatchObject({
      discussionRef: 'thread:2', projectRef: 'project:engineering',
    }))
    expect(b.view.getByRole('tab', { name: '主对话' }).getAttribute('aria-selected')).toBe('true')
    expect(await b.view.findByRole('complementary', { name: '讨论' })).toBeTruthy()
  })

  it('moves a discussion out of the list once it is promoted to a Task', async () => {
    const card = discussionCard('thread:2', '准备转任务', 12, '2026-10-14T10:00:00.000Z')
    const b = await openDiscussionsProject({
      entries: [cardEntry(12, '2026-10-14T10:00:00.000Z', card)],
      seedTaskless: true,
      seedThreadRef: 'thread:2',
      seededMessages: [{ body: '准备转任务', occurredAt: '2026-10-14T10:00:00.000Z' }],
    })
    const tab = b.view.getByRole('tab', { name: '讨论' })
    expect(tab.querySelector('[data-team-count-badge]')?.textContent).toBe('1')
    fireEvent.click(tab)
    expect(await b.view.findByRole('button', { name: /^打开讨论：准备转任务/ })).toBeTruthy()

    await act(async () => {
      await b.promoteThread({ requestId: 'promote-1', workspaceId: 'w1', threadRef: 'thread:2', baseRevision: 12 } as never)
    })
    await waitFor(() => expect(b.view.queryByRole('button', { name: /^打开讨论：/ })).toBeNull())
    expect(await b.view.findByText('还没有讨论')).toBeTruthy()
    await waitFor(() => expect(tab.querySelector('[data-team-count-badge]')).toBeNull())

    fireEvent.click(b.view.getByRole('tab', { name: '看板' }))
    expect(await b.view.findByRole('button', { name: '打开 Task #1' })).toBeTruthy()
  })

  it('shows a discussion started from the Main stream as soon as the tab is opened', async () => {
    const b = await openDiscussionsProject({ entries: [] })
    expect(await b.view.findByText('主对话还没有内容')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '讨论/任务' }))
    fireEvent.change(b.view.getByRole('textbox', { name: '消息内容' }), { target: { value: '导航栏怎么收' } })
    fireEvent.click(b.view.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(b.startThread).toHaveBeenCalledWith(expect.objectContaining({ kind: 'discussion', body: '导航栏怎么收' })))
    await waitFor(() => expect(b.view.getByRole('button', { name: /^打开讨论：导航栏怎么收/ })).toBeTruthy())
    // The Host commit invalidates the Project; the Client re-reads its catalog before the tab is opened.
    b.publishProjectUpdate()
    await waitFor(() => expect(b.view.getByRole('tab', { name: '讨论' }).querySelector('[data-team-count-badge]')?.textContent).toBe('1'))

    fireEvent.click(b.view.getByRole('tab', { name: '讨论' }))
    const panel = b.view.getByRole('tabpanel')
    expect(await within(panel).findByRole('button', { name: /^打开讨论：导航栏怎么收/ })).toBeTruthy()
  })

  it('keeps a failed discussion read retryable instead of showing an empty list', async () => {
    const b = await openDiscussionsProject({ entries: [] })
    b.mainStreamHistory.mockResolvedValueOnce({ ok: false, error: { message: 'discussion read failed' } } as never)
    fireEvent.click(b.view.getByRole('tab', { name: '讨论' }))
    const alert = await b.view.findByRole('alert')
    expect(alert.textContent).toContain('无法读取讨论：discussion read failed')
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    expect(await b.view.findByText('还没有讨论')).toBeTruthy()
  })
})
