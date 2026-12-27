// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { failNext, runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')

async function openThreadPage(options?: Parameters<typeof runtimeWithTeam>[0]) {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seededMessages: [
    { body: '帮我看看这个方案', occurredAt: '2026-10-14T09:00:00.000Z' },
  ], ...options })
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  fireEvent.click(await b.view.findByRole('button', { name: /^打开 Task #1：/ }))
  expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
  return b
}

describe('follower visibility and cancellation controls', () => {
  it('shows the Thread follower count, reasons, and cancels one Member without an optimistic repaint', async () => {
    const b = await openThreadPage({
      seedFollowers: ['member:human', 'member:builder'],
      seedFollowerReasons: { 'member:builder': 'claim' },
    })
    const count = await b.view.findByRole('button', { name: '关注中（2人）' })
    fireEvent.click(count)
    const dialog = await b.view.findByRole('dialog', { name: '关注中的成员' })
    const builderRow = dialog.querySelector('[data-team-follower="member:builder"]') as HTMLElement
    expect(await within(builderRow).findByText('@builder')).toBeTruthy()
    expect(within(builderRow).getByText('正在认领')).toBeTruthy()
    const humanRow = dialog.querySelector('[data-team-follower="member:human"]') as HTMLElement
    expect(within(humanRow).queryByRole('button', { name: '取消他的关注' })).toBeNull()

    fireEvent.click(within(builderRow).getByRole('button', { name: '取消他的关注' }))
    await waitFor(() => expect(b.changeAttention).toHaveBeenCalledWith(expect.objectContaining({
      action: 'unfollow', targetMemberId: 'member:builder', taskRef: 'task:1',
    })))
    await waitFor(() => expect(b.view.getByRole('button', { name: '关注中（1人）' })).toBeTruthy())
    expect(dialog.querySelector('[data-team-follower="member:builder"]')).toBeNull()
  })

  it('keeps the Thread follower list unchanged and reports the failure when the Host refuses', async () => {
    const b = await openThreadPage({
      seedFollowers: ['member:human', 'member:builder'],
      seedFollowerReasons: { 'member:builder': 'self' },
    })
    fireEvent.click(await b.view.findByRole('button', { name: '关注中（2人）' }))
    const dialog = await b.view.findByRole('dialog', { name: '关注中的成员' })
    const builderRow = dialog.querySelector('[data-team-follower="member:builder"]') as HTMLElement
    expect(within(builderRow).getByText('主动关注')).toBeTruthy()
    failNext(b.changeAttention, '取消失败（测试）')
    fireEvent.click(within(builderRow).getByRole('button', { name: '取消他的关注' }))
    expect(await within(dialog).findByRole('alert')).toHaveProperty('textContent', '取消失败（测试）')
    expect(b.view.getByRole('button', { name: '关注中（2人）' })).toBeTruthy()
    expect(dialog.querySelector('[data-team-follower="member:builder"]')).not.toBeNull()
  })

  it('shows the same follower control in the Project discussion panel head', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskless: true, seededMessages: [
      { body: '帮我看看这个方案', occurredAt: '2026-10-14T09:00:00.000Z' },
    ], seedFollowers: ['member:human', 'member:builder'], seedFollowerReasons: { 'member:builder': 'self' } })
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^打开讨论：/ }))
    const panel = await b.view.findByRole('complementary', { name: '讨论' })
    fireEvent.click(await within(panel).findByRole('button', { name: '关注中（2人）' }))
    const dialog = await within(panel).findByRole('dialog', { name: '关注中的成员' })
    const builderRow = dialog.querySelector('[data-team-follower="member:builder"]') as HTMLElement
    expect(await within(builderRow).findByText('@builder')).toBeTruthy()
    fireEvent.click(within(builderRow).getByRole('button', { name: '取消他的关注' }))
    await waitFor(() => expect(b.changeAttention).toHaveBeenCalledWith(expect.objectContaining({
      action: 'unfollow', targetMemberId: 'member:builder', threadRef: 'thread:1',
    })))
    await waitFor(() => expect(within(panel).getByRole('button', { name: '关注中（1人）' })).toBeTruthy())
  })

  it('shows Main stream followers on the Project page and cancels one by projectRef', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true,
      seedMainFollowers: ['member:human', 'member:builder'],
      seedFollowerReasons: { 'member:builder': 'project-owner' } })
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.findByRole('tab', { name: '主对话' }))
    fireEvent.click(await b.view.findByRole('button', { name: '关注中（2人）' }))
    const dialog = await b.view.findByRole('dialog', { name: '关注中的成员' })
    const builderRow = dialog.querySelector('[data-team-follower="member:builder"]') as HTMLElement
    expect(await within(builderRow).findByText('@builder')).toBeTruthy()
    expect(within(builderRow).getByText('项目负责人')).toBeTruthy()
    fireEvent.click(within(builderRow).getByRole('button', { name: '取消他的关注' }))
    await waitFor(() => expect(b.changeAttention).toHaveBeenCalledWith(expect.objectContaining({
      action: 'unfollow', targetMemberId: 'member:builder', projectRef: 'project:engineering',
    })))
    await waitFor(() => expect(b.view.getByRole('button', { name: '关注中（1人）' })).toBeTruthy())
  })
})
