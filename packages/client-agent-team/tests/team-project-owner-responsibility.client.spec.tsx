// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

async function openOwners() {
  const b = await runtimeWithTeam({ initialProjects: true })
  fireEvent.click(b.view.getByRole('button', { name: '团队' }))
  expect(await b.view.findByText('# engineering')).toBeTruthy()
  fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
  fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑项目' }))
  const editor = b.view.getByRole('dialog', { name: '编辑项目' })
  fireEvent.click(within(editor).getByRole('tab', { name: '负责人与职责' }))
  return { b, editor, owners: await within(editor).findByRole('group', { name: '负责人' }) }
}

/** Grant an Agent owner through the UI; the responsibility is recorded afterwards in the right pane. */
async function grant(b: Awaited<ReturnType<typeof runtimeWithTeam>>, owners: HTMLElement, handle: string): Promise<void> {
  fireEvent.click(within(owners).getByRole('button', { name: `添加负责人 @${handle}` }))
  await within(owners).findByRole('button', { name: `移除负责人 @${handle}` })
}

/** Let the write's refresh chain and the dialog's pending state settle. */
async function settle(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

/** The responsibility line rendered on an owner's seat in the left pane. */
function seat(owners: HTMLElement, memberId: string): HTMLElement {
  const line = owners.querySelector(`[data-team-project-owner-responsibility="${memberId}"]`)
  expect(line).toBeTruthy()
  return line as HTMLElement
}

describe('Project owner responsibility', () => {
  it('grants an owner without text and states the missing responsibility plainly', async () => {
    const { b, owners } = await openOwners()
    await grant(b, owners, 'builder')
    expect(b.addProjectOwner).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', projectRef: 'project:engineering', memberId: 'member:builder',
    }))
    expect(b.addProjectOwner.mock.calls[0]![0].responsibility).toBeUndefined()
    // The refreshed projection drives the reading: unspecified is a fact about
    // the grant, not a fault, and the seat still offers the way to record one.
    await waitFor(() => { expect(seat(owners, 'member:builder').textContent).toBe('未说明') })
    expect(within(owners).getByRole('button', { name: '编辑 @builder 的责任' })).toBeTruthy()
    // The right pane follows the only Agent owner and opens on the stored (empty) text.
    expect((within(owners).getByLabelText('@builder 的责任') as HTMLTextAreaElement).value).toBe('')
    // The Human owns every Project and has no responsibility to describe, so that seat carries no such control.
    expect(within(owners).queryByRole('button', { name: '编辑 @human 的责任' })).toBeNull()
    expect(owners.querySelector('[data-team-project-owner-responsibility="member:human"]')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('records the text through the right pane and shows what the Host stored', async () => {
    const { b, owners } = await openOwners()
    await grant(b, owners, 'builder')
    const field = within(owners).getByLabelText('@builder 的责任') as HTMLTextAreaElement
    expect(field.value).toBe('')
    fireEvent.change(field, { target: { value: '负责 Host 与账本' } })
    fireEvent.click(within(owners).getByRole('button', { name: '保存责任' }))
    await waitFor(() => { expect(b.updateProjectOwner).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', projectRef: 'project:engineering', memberId: 'member:builder',
      responsibility: '负责 Host 与账本', requestId: expect.any(String),
    })) })
    // A committed edit rides the projection refresh: the stored text stands on the seat.
    await waitFor(() => { expect(seat(owners, 'member:builder').textContent).toBe('负责 Host 与账本') })
    await settle()
    expect(await within(owners).findByText('职责已保存。')).toBeTruthy()
    expect((within(owners).getByRole('button', { name: '保存责任' }) as HTMLButtonElement).disabled).toBe(true)
    // Replacing the text never re-grants: the seat stays an owner throughout.
    expect(b.addProjectOwner).toHaveBeenCalledTimes(1)
    expect(b.removeProjectOwner).not.toHaveBeenCalled()
    expect(within(owners).getByRole('button', { name: '移除负责人 @builder' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('cancels an edit without writing to the Host', async () => {
    const { b, owners } = await openOwners()
    await grant(b, owners, 'builder')
    fireEvent.change(within(owners).getByLabelText('@builder 的责任'), { target: { value: '丢掉的草稿' } })
    fireEvent.click(within(owners).getByRole('button', { name: '取消' }))
    expect((within(owners).getByLabelText('@builder 的责任') as HTMLTextAreaElement).value).toBe('')
    expect(b.updateProjectOwner).not.toHaveBeenCalled()
    expect(seat(owners, 'member:builder').textContent).toBe('未说明')
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('clears a recorded responsibility by submitting blank text', async () => {
    const { b, owners } = await openOwners()
    await grant(b, owners, 'builder')
    fireEvent.change(within(owners).getByLabelText('@builder 的责任'), { target: { value: '负责 Host 与账本' } })
    fireEvent.click(within(owners).getByRole('button', { name: '保存责任' }))
    await waitFor(() => { expect(seat(owners, 'member:builder').textContent).toBe('负责 Host 与账本') })
    await settle()
    fireEvent.change(within(owners).getByLabelText('@builder 的责任'), { target: { value: '   ' } })
    fireEvent.click(within(owners).getByRole('button', { name: '保存责任' }))
    // Blank is a real instruction — clear the text — so it goes to the Host as an empty value rather than a no-op.
    await waitFor(() => { expect(b.updateProjectOwner).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:builder', responsibility: '   ' })) })
    await waitFor(() => { expect(seat(owners, 'member:builder').textContent).toBe('未说明') })
    expect(within(owners).getByRole('button', { name: '移除负责人 @builder' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('keeps a refused write visible and leaves the recorded text standing', async () => {
    const { b, owners } = await openOwners()
    await grant(b, owners, 'builder')
    fireEvent.change(within(owners).getByLabelText('@builder 的责任'), { target: { value: '负责 Host 与账本' } })
    fireEvent.click(within(owners).getByRole('button', { name: '保存责任' }))
    await waitFor(() => { expect(seat(owners, 'member:builder').textContent).toBe('负责 Host 与账本') })
    await settle()
    b.failProjectOwnerWrite('Project owner responsibility write refused')
    fireEvent.change(within(owners).getByLabelText('@builder 的责任'), { target: { value: '没写进去' } })
    fireEvent.click(within(owners).getByRole('button', { name: '保存责任' }))
    expect((await within(owners).findByRole('alert')).textContent).toBe('Project owner responsibility write refused')
    // The draft stays in the editor so the Human can retry, and the projection still holds the old text.
    expect((within(owners).getByLabelText('@builder 的责任') as HTMLTextAreaElement).value).toBe('没写进去')
    expect((within(owners).getByRole('button', { name: '保存责任' }) as HTMLButtonElement).disabled).toBe(false)
    expect(seat(owners, 'member:builder').textContent).toBe('负责 Host 与账本')
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('loads the selected owner\'s stored responsibility when switching seats', async () => {
    const { b, owners } = await openOwners()
    await grant(b, owners, 'builder')
    await grant(b, owners, 'worker')
    fireEvent.change(within(owners).getByLabelText('@builder 的责任'), { target: { value: '负责 Host 与账本' } })
    fireEvent.click(within(owners).getByRole('button', { name: '保存责任' }))
    await waitFor(() => { expect(seat(owners, 'member:builder').textContent).toBe('负责 Host 与账本') })
    await settle()
    // Selecting another owner resets the editor to that owner's stored text.
    fireEvent.click(within(owners).getByRole('button', { name: '编辑 @worker 的责任' }))
    expect((within(owners).getByLabelText('@worker 的责任') as HTMLTextAreaElement).value).toBe('')
    fireEvent.change(within(owners).getByLabelText('@worker 的责任'), { target: { value: '负责测试' } })
    fireEvent.click(within(owners).getByRole('button', { name: '保存责任' }))
    await waitFor(() => { expect(b.updateProjectOwner).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:worker', responsibility: '负责测试' })) })
    await waitFor(() => { expect(seat(owners, 'member:worker').textContent).toBe('负责测试') })
    await settle()
    // Switching back shows what the Host stored for the first owner.
    fireEvent.click(within(owners).getByRole('button', { name: '编辑 @builder 的责任' }))
    expect((within(owners).getByLabelText('@builder 的责任') as HTMLTextAreaElement).value).toBe('负责 Host 与账本')
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })
})
