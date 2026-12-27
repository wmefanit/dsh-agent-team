import { describe, expect, it } from 'vitest'
import { EmptyAdapter, realHarness, requestId } from './helpers/member-harness.ts'

describe('member runtime error diagnostics', () => {
  it('stores a redacted runtime reason and clears it when the member runs again', async () => {
    const adapter = new EmptyAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId, name: 'Release', description: '' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'builder', description: 'Builds', presetId: 'team-member', projectRefs: [project.project.projectRef], model: { provider: 'mock', model: 'mock' } })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    const status = () => ctx.agentTeam.members().find(item => item.member.memberId === memberId)

    ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new Error('gateway 503: api_key=sk-live-secret123456 unavailable') })
    expect(status()?.presence).toBe('error')
    expect(status()?.diagnostic?.detail).toContain('gateway 503')
    expect(status()?.diagnostic?.detail).not.toContain('sk-live-secret123456')
    expect(status()?.diagnostic?.detail).toContain('[redacted]')

    ctx.emit('agent/status', { agent, status: 'running' })
    expect(status()?.presence).toBe('available')
    expect(status()?.diagnostic).toBeUndefined()
  })
})
