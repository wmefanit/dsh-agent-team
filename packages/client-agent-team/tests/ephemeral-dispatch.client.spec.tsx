// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { failNext, runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')

async function openThreadPage(options?: Parameters<typeof runtimeWithTeam>[0]) {
  const b = await runtimeWithTeam({
    mode: 'team', workspaceId: 'w1', initialProjects: true,
    seededMessages: [{ body: '帮我看看这个方案', occurredAt: '2026-10-14T09:00:00.000Z' }],
    ...options,
  })
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  fireEvent.click(await b.view.findByRole('button', { name: /^打开 Task #1：/ }))
  expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
  return b
}

describe('ephemeral Member client controls', () => {
  it('dispatches from a Thread composer, inserts the generated mention, and reports failures in the dialog', async () => {
    const b = await openThreadPage()
    await b.updateMember({ requestId: 'model-seed', memberId: 'member:builder', handle: 'builder', description: 'builder description', model: { provider: 'mock', model: 'mock' } } as never)
    const textbox = b.view.getByRole('textbox', { name: '消息内容' }) as HTMLTextAreaElement

    fireEvent.change(textbox, { target: { value: '请审查一下' } })
    fireEvent.click(b.view.getByRole('button', { name: '一键派临时工' }))
    let dialog = await b.view.findByRole('dialog', { name: '一键派临时工' })
    const tester = within(dialog).getByRole('radio', { name: /测试员/ })
    fireEvent.click(tester)
    expect(tester).toHaveProperty('checked', true)
    expect(within(dialog).getByText('默认招人模型')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '派出' }))
    await waitFor(() => expect(b.createEphemeralMember).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', threadRef: 'thread:1', templateId: 'tester',
    })))
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    expect(textbox.value).toBe('请审查一下 @测试员-临时#1 ')

    fireEvent.change(textbox, { target: { value: '' } })
    fireEvent.click(b.view.getByRole('button', { name: '一键派临时工' }))
    dialog = await b.view.findByRole('dialog', { name: '一键派临时工' })
    const sourceSelect = within(dialog).getByRole('combobox') as HTMLSelectElement
    fireEvent.change(sourceSelect, { target: { value: 'member:builder' } })
    expect(within(dialog).getByRole('radio', { name: /审查员/ })).toHaveProperty('disabled', true)
    expect(within(dialog).getByText('跟随 @builder：mock/mock')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '派出' }))
    await waitFor(() => expect(b.createEphemeralMember).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', threadRef: 'thread:1', sourceMemberId: 'member:builder',
    })))
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    expect(textbox.value).toBe('@builder-临时#2 ')

    fireEvent.click(b.view.getByRole('button', { name: '一键派临时工' }))
    dialog = await b.view.findByRole('dialog', { name: '一键派临时工' })
    failNext(b.createEphemeralMember, '派出失败（测试）')
    fireEvent.click(within(dialog).getByRole('button', { name: '派出' }))
    expect(await within(dialog).findByRole('alert')).toHaveProperty('textContent', '派出失败（测试）')
    expect(b.view.getByRole('dialog', { name: '一键派临时工' })).toBeTruthy()
    expect(textbox.value).toBe('@builder-临时#2 ')
  })

  it('shows only active ephemerals of the current Thread in the composer mention menu', async () => {
    const b = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialProjects: true,
      seededMessages: [{ body: '帮我看看这个方案', occurredAt: '2026-10-14T09:00:00.000Z' }],
    })
    b.seedEphemeralMember({ handle: '审查员-临时#1', threadRef: 'thread:1', projectRef: 'project:engineering' })
    b.seedEphemeralMember({ handle: '审查员-临时#2', threadRef: 'thread:other', projectRef: 'project:engineering' })
    b.seedEphemeralMember({ handle: '审查员-临时#3', threadRef: 'thread:1', projectRef: 'project:engineering', archived: true })
    b.publishPresence()
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^打开 Task #1：/ }))
    expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
    const textbox = b.view.getByRole('textbox', { name: '消息内容' })
    fireEvent.change(textbox, { target: { value: '@' } })
    const options = [...b.view.container.querySelectorAll('[role="option"]')].map(node => node.textContent ?? '')
    expect(options.some(text => text.includes('@审查员-临时#1'))).toBe(true)
    expect(options.some(text => text.includes('@审查员-临时#2'))).toBe(false)
    expect(options.some(text => text.includes('@审查员-临时#3'))).toBe(false)
    expect(options.some(text => text.includes('@builder'))).toBe(true)
  })

  it('starts a Main stream Thread with the ephemeral spec and clears the draft after commit', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    expect(await b.view.findByRole('heading', { name: '# engineering' })).toBeTruthy()
    const textbox = b.view.getByRole('textbox', { name: '消息内容' }) as HTMLTextAreaElement
    fireEvent.change(textbox, { target: { value: '检查发布' } })
    fireEvent.click(b.view.getByRole('button', { name: '一键派临时工' }))
    const dialog = await b.view.findByRole('dialog', { name: '一键派临时工' })
    fireEvent.click(within(dialog).getByRole('radio', { name: /测试员/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '派出' }))
    await waitFor(() => expect(b.startThread).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', projectRef: 'project:engineering', kind: 'discussion', body: '检查发布',
      ephemeral: { templateId: 'tester' },
    })))
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    expect(textbox.value).toBe('')
  })

  it('keeps archived ephemerals out of the sidebar roster until the archived list is expanded', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedEphemeralMember({ handle: '审查员-临时#1', threadRef: 'thread:1', projectRef: 'project:engineering' })
    b.seedEphemeralMember({ handle: '审查员-临时#2', threadRef: 'thread:1', projectRef: 'project:engineering', archived: true })
    b.publishPresence()
    const active = (await b.view.findByText('审查员-临时#1')).closest('[data-agent-row]') as HTMLElement
    expect(within(active).getByText('临时')).toBeTruthy()
    expect(within(active).getByText('临时').getAttribute('title')).toContain('thread:1')
    expect(b.view.queryByText('审查员-临时#2')).toBeNull()
    expect(b.members.mock.calls.some(call => call[0]?.includeArchivedEphemeral === true)).toBe(false)

    const summary = b.view.getByText('已归档临时成员')
    const details = summary.closest('details') as HTMLDetailsElement
    details.open = true
    fireEvent(details, new Event('toggle'))
    await waitFor(() => expect(b.members).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', includeArchivedEphemeral: true,
    })))
    const archived = (await b.view.findByText('审查员-临时#2')).closest('[data-agent-row]') as HTMLElement
    expect(within(archived).getByText('临时·已归档')).toBeTruthy()
    expect(b.view.getByText('已归档的临时成员（1）')).toBeTruthy()
  })
})
