import { describe, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { missingReportToolDenial, type MissingReportObligation } from '../src/missing-report-nudge.ts'
import type { AgentTeamProjectRef, AgentTeamThreadRef } from '../src/types.ts'

const workspace = WorkspaceId('workspace:reminder')
const threadRef = 'thread:original' as AgentTeamThreadRef
const projectRef = 'project:original' as AgentTeamProjectRef
const obligations: MissingReportObligation[] = [
  { workspaceId: workspace, scope: { kind: 'thread', threadRef }, sourceSequence: 1, nudged: true },
  { workspaceId: workspace, scope: { kind: 'main', projectRef }, sourceSequence: 2, nudged: true },
]
const reply = { action: 'reply', workspace, threadRef, body: 'Done.' }
const post = { action: 'post', workspace, projectRef, body: 'Done.' }
const deny = (args: unknown) => missingReportToolDenial(obligations, 'capability', args)

// The proxy may offer several targets, but the whole batch must be admitted
// before any inner call runs. The direct and proxy paths share one policy.
describe('missing-report capability admission', () => {
  it.each([reply, post])('admits the same original-source message directly and through the proxy: %j', args => {
    expect(missingReportToolDenial(obligations, 'team_message', args)).toBeUndefined()
    expect(deny({ action: 'call', name: 'team_message', args })).toBeUndefined()
  })

  it.each(['team_inbox', 'team_view', 'team_thread'])('admits read-only %s calls', name => {
    expect(deny({ action: 'call', name, args: {} })).toBeUndefined()
  })

  it.each(['board', 'list'])('admits only read-only team_task action %s', action => {
    expect(deny({ action: 'call', name: 'team_task', args: { action } })).toBeUndefined()
  })

  it('admits explicit schemas for only the allowed Team tools', () => {
    expect(deny({ action: 'describe', name: 'team_message' })).toBeUndefined()
    expect(deny({ action: 'describe', names: ['team_inbox', 'team_view', 'team_thread', 'team_task', 'team_message'] })).toBeUndefined()
  })

  it('admits a safe batch, with calls taking precedence over name/args', () => {
    expect(deny({ action: 'call', name: 'bash', args: {}, calls: [
      { name: 'team_thread', args: { action: 'read', threadRef } },
      { name: 'team_message', args: reply },
      { name: 'team_message', args: post },
    ] })).toBeUndefined()
  })

  it.each([
    { action: 'call', name: 'team_message', args: { ...reply, threadRef: 'thread:other' } },
    { action: 'call', name: 'team_message', args: { ...reply, workspace: 'workspace:other' } },
    { action: 'call', name: 'team_message', args: { ...post, projectRef: 'project:other' } },
    { action: 'call', name: 'team_message', args: { ...post, workspace: 'workspace:other' } },
    { action: 'call', name: 'team_message', args: { ...reply, action: 'edit' } },
    { action: 'call', name: 'team_task', args: { action: 'claim' } },
    { action: 'call', name: 'team_attention', args: { action: 'follow' } },
    { action: 'call', name: 'bash', args: {} },
    { action: 'call', name: 'capability', args: { action: 'call', name: 'team_message', args: reply } },
    { action: 'call', name: 'team_message', args: reply, calls: [{ name: 'bash', args: {} }] },
    { action: 'call', calls: [{ name: 'team_message', args: reply }, { name: 'bash', args: {} }] },
    { action: 'call', calls: [{ name: 'team_message', args: reply }, { name: 'team_message', args: { ...reply, threadRef: 'thread:other' } }] },
    { action: 'describe', names: ['team_message', 'bash'] },
    { action: 'describe', name: 'capability' },
    { action: 'list' },
    { action: 'unknown', name: 'team_message', args: reply },
  ])('rejects non-whitelisted and out-of-scope proxy requests: %j', args => {
    expect(deny(args)).toContain('Missing-report reminder turn:')
  })

  it.each([null, [], {}, { action: 'call' }, { action: 'call', calls: [] },
    { action: 'call', calls: [null] }, { action: 'call', calls: [{}] },
    { action: 'call', name: ['team_message', 'bash'], args: reply },
    { action: 'call', name: 'team_message', args: null },
    { action: 'describe' }, { action: 'describe', names: [] },
    { action: 'describe', names: ['team_message', 1] },
  ])('fails closed for malformed or empty proxy requests: %j', args => {
    expect(deny(args)).toContain('Missing-report reminder turn:')
  })

  it('keeps bash disabled and requires an outstanding original source', () => {
    expect(missingReportToolDenial(obligations, 'bash', {})).toContain('is disabled')
    expect(missingReportToolDenial([], 'capability', { action: 'call', name: 'team_message', args: reply })).toContain('original source')
  })
})
