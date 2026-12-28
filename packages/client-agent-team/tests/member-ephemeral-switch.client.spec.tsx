// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { failNext, runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>

const SWITCH = '临时工（一次性）'

async function enterTeam(seed?: (b: Bench) => void): Promise<Bench> {
  const b = await runtimeWithTeam({ initialProjects: true })
  seed?.(b)
  fireEvent.click(b.view.getByRole('button', { name: '团队' }))
  await b.view.findByText('builder')
  return b
}

async function openAgentEditor(b: Bench, handle: string): Promise<HTMLElement> {
  fireEvent.click(b.view.getByRole('button', { name: `${handle} 的操作` }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
  return b.view.getByRole('dialog', { name: '编辑 Agent' })
}

async function editorFor(b: Bench, handle: string): Promise<HTMLElement> {
  return b.view.queryByRole('dialog', { name: '编辑 Agent' }) ?? await openAgentEditor(b, handle)
}

/** The switch lives in the dialog's "Access & maintenance" tab. */
function openAccessTab(editor: HTMLElement): void {
  fireEvent.click(within(editor).getByRole('tab', { name: '权限与维护' }))
}

describe('设为临时工开关', () => {
  it('编辑 Agent：开启即清空上下文，关闭转回常驻', async () => {
    const b = await enterTeam()
    const editor = await openAgentEditor(b, 'builder')
    openAccessTab(editor)
    const toggle = within(editor).getByRole('switch', { name: SWITCH })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(within(editor).getByText(/开启将立即清空当前上下文/)).toBeTruthy()

    fireEvent.click(toggle)
    await waitFor(() => expect(b.setMemberEphemeral).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', memberId: 'member:builder', ephemeral: true,
    })))
    expect(await b.view.findByText('已设为临时工，上下文已清空。')).toBeTruthy()
    expect((await editorFor(b, 'builder')).querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')

    fireEvent.click((await editorFor(b, 'builder')).querySelector('[role="switch"]')!)
    await waitFor(() => expect(b.setMemberEphemeral).toHaveBeenLastCalledWith(expect.objectContaining({
      memberId: 'member:builder', ephemeral: false,
    })))
    expect(await b.view.findByText('已转回常驻员工。')).toBeTruthy()
    expect((await editorFor(b, 'builder')).querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  })

  it('运行中被拒：显示真实原因，开关不翻转', async () => {
    const b = await enterTeam()
    const editor = await openAgentEditor(b, 'builder')
    openAccessTab(editor)
    failNext(b.setMemberEphemeral, '成员正在运行，空闲后再切换')
    fireEvent.click(within(editor).getByRole('switch', { name: SWITCH }))
    const reason = await within(editor).findByText('成员正在运行，空闲后再切换')
    expect(reason.closest('[role="alert"]')).not.toBeNull()
    expect((await editorFor(b, 'builder')).querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  })

  it('派入 Thread 的临时工不提供开关', async () => {
    const b = await enterTeam(bench => { bench.seedEphemeralMember({ handle: '审查员-临时#1', threadRef: 'thread:1', projectRef: 'project:engineering' }) })
    await b.view.findByText('审查员-临时#1')
    const editor = await openAgentEditor(b, '审查员-临时#1')
    openAccessTab(editor)
    expect(within(editor).getByText(/不提供开关/)).toBeTruthy()
    expect(within(editor).queryByRole('switch', { name: SWITCH })).toBeNull()
  })

  it('新建 Agent 可勾选临时工', async () => {
    const b = await enterTeam()
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    const dialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'temp-reviewer' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '模型' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'DeepSeek Chat' }))
    const toggle = within(dialog).getByRole('switch', { name: SWITCH })
    expect(within(dialog).getByText(/开启将立即清空当前上下文/)).toBeTruthy()
    fireEvent.click(toggle)
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMember).toHaveBeenLastCalledWith(expect.objectContaining({
      handle: 'temp-reviewer', ephemeral: true,
    })))
  })
})
