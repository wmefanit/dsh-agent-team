// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')

function inboxRow(threadRef: string, previewText: string, taskless = false) {
  return {
    workspaceId: 'w1',
    projectRef: 'project:engineering',
    projectName: 'engineering',
    ...(taskless ? {} : {
      taskNumber: 1,
      task: { taskRef: 'task:1', projectRef: 'project:engineering', threadRef, status: 'todo', resolution: 'open', accountable: 'member:human' },
    }),
    thread: { threadRef, ...(taskless ? {} : { taskRef: 'task:1' }), revision: 2 },
    unreadCount: 1,
    directCount: 0,
    previewText,
    newestSequence: 1,
    newestOccurredAt: '2026-10-14T09:00:00.000Z',
    newestActor: { memberId: 'member:human', name: 'human' },
    liveClaimOwners: [],
    reminders: [],
  }
}

async function openSeededProject(options: Parameters<typeof runtimeWithTeam>[0]) {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, ...options })
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  await b.view.findByRole('tab', { name: '主对话' })
  return b
}

describe('Thread title rename', () => {
  it('renames a Task from its Thread header and syncs the feed card, board, and Inbox', async () => {
    const b = await openSeededProject({
      seededMessages: [{ body: '实现 API 网关', occurredAt: '2026-10-14T09:00:00.000Z' }],
    })
    fireEvent.click(await b.view.findByRole('button', { name: /^打开 Task #1：实现 API 网关/ }))
    expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
    b.seedInbox([inboxRow('thread:1', '实现 API 网关')])
    expect(b.view.getByRole('button', { name: '编辑标题：实现 API 网关' })).toBeTruthy()

    fireEvent.click(b.view.getByRole('button', { name: '编辑标题：实现 API 网关' }))
    const dialog = b.view.getByRole('dialog', { name: '编辑标题' })
    const input = within(dialog).getByRole('textbox', { name: '标题' })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('标题不能为空')
    expect(b.renameThread).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: 'a'.repeat(201) } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('标题不能超过 200 个字符')
    expect(b.renameThread).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: '  1.0计划讨论  ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(b.renameThread).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', threadRef: 'thread:1', taskRef: 'task:1', title: '1.0计划讨论',
    })))
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '编辑标题' })).toBeNull())
    expect(await b.view.findByText('1.0计划讨论')).toBeTruthy()
    expect(b.view.getByRole('button', { name: '编辑标题：1.0计划讨论' })).toBeTruthy()

    fireEvent.click(b.view.getByRole('button', { name: '返回项目' }))
    expect(await b.view.findByRole('button', { name: /^打开 Task #1：1\.0计划讨论/ })).toBeTruthy()
    fireEvent.click(await b.view.findByRole('tab', { name: '看板' }))
    expect((await b.view.findByRole('button', { name: /^打开 Task #1/ })).textContent).toContain('1.0计划讨论')

    fireEvent.click(await b.view.findByRole('button', { name: /^收件箱/ }))
    await waitFor(() => {
      const row = b.view.container.querySelector('[data-team-inbox-row]')
      expect(row?.textContent).toContain('1.0计划讨论')
      expect(row?.textContent).not.toContain('实现 API 网关')
    })
  })

  it('renames a discussion from its Project panel and syncs the list, feed card, and Inbox', async () => {
    const b = await openSeededProject({
      seedTaskless: true,
      seededMessages: [{ body: '帮我看看这个方案', occurredAt: '2026-10-14T09:00:00.000Z' }],
    })
    fireEvent.click(await b.view.findByRole('button', { name: /^打开讨论：帮我看看这个方案/ }))
    const panel = await b.view.findByRole('complementary', { name: '讨论' })
    expect(within(panel).getByText('讨论 · #engineering')).toBeTruthy()
    b.seedInbox([inboxRow('thread:1', '帮我看看这个方案', true)])
    fireEvent.click(within(panel).getByRole('button', { name: '编辑标题：帮我看看这个方案' }))
    const dialog = b.view.getByRole('dialog', { name: '编辑标题' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: '标题' }), { target: { value: '新讨论标题' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(b.renameThread).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', threadRef: 'thread:1', title: '新讨论标题',
    })))
    await waitFor(() => expect(within(panel).getByText('新讨论标题')).toBeTruthy())
    expect(within(panel).queryByText('讨论 · #engineering')).toBeNull()
    expect(await b.view.findByRole('button', { name: /^打开讨论：新讨论标题/ })).toBeTruthy()

    fireEvent.click(within(panel).getByRole('button', { name: '关闭讨论' }))
    fireEvent.click(await b.view.findByRole('tab', { name: '讨论' }))
    expect(await b.view.findByRole('button', { name: /^打开讨论：新讨论标题/ })).toBeTruthy()

    fireEvent.click(await b.view.findByRole('button', { name: /^收件箱/ }))
    await waitFor(() => {
      const row = b.view.container.querySelector('[data-team-inbox-row]')
      expect(row?.textContent).toContain('新讨论标题')
    })
  })

  it('keeps the dialog open with the Host refusal and leaves the title unchanged', async () => {
    const b = await openSeededProject({
      seededMessages: [{ body: '实现 API 网关', occurredAt: '2026-10-14T09:00:00.000Z' }],
    })
    fireEvent.click(await b.view.findByRole('button', { name: /^打开 Task #1：实现 API 网关/ }))
    fireEvent.click(await b.view.findByRole('button', { name: '编辑标题：实现 API 网关' }))
    b.seedRenameThreadFailure('rename unavailable (spec)')
    const dialog = b.view.getByRole('dialog', { name: '编辑标题' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: '标题' }), { target: { value: '失败标题' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('rename unavailable (spec)')
    expect(within(dialog).getByRole('textbox', { name: '标题' })).toBeTruthy()
    expect(b.view.getByRole('button', { name: '编辑标题：实现 API 网关' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '编辑标题' })).toBeNull())
  })
})
