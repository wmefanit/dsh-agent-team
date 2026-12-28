/**
 * The Human seat's two Workspace-rules Remotes: read returns the stored text
 * with the digest a write must name, and write refuses an oversized text or a
 * stale digest with typed errors while leaving the stored file untouched. The
 * written file is the same one every participating Member reads at the next
 * step, so the injection path is exercised end to end.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MANAGER_TOOL_NAMES } from '../src/manager-tool-policy.ts'
import { AGENT_TEAM_TOOL_NAMES } from '../src/member-tool-policy.ts'
import { WORKSPACE_RULES_MAX_BYTES, workspaceRulesFile, type WorkspaceRulesTag } from '../src/workspace-rules-context.ts'
import { realHarness, requestId } from './helpers/member-harness.ts'

async function step(ctx: Parameters<typeof agentEvents>[0], agent: Agent): Promise<readonly UserMessage[]> {
  const decision: PreStepDecision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [], turn: 1, step: 1, signal: new AbortController().signal,
    modelSelection: { provider: 'mock', model: 'mock' },
  }, async () => ({ kind: 'enter', messages: [] }))
  const messages = decision.kind === 'enter' ? decision.messages : []
  for (const message of messages) agent.session.append('user/message', message, { surfaceOp: 'append' })
  return messages
}

function rulesTexts(messages: readonly UserMessage[]): string[] {
  return messages.flatMap(message => {
    const tag = (message.source as { readonly workspaceRules?: WorkspaceRulesTag }).workspaceRules
    return tag === undefined ? [] : [message.content[0]?.type === 'text' ? message.content[0].text : '']
  })
}

describe('Workspace rules Remotes', () => {
  it('reads an absent file as empty, writes it at the Host path, and answers with the new digest', async () => {
    const { ctx, workspaceId } = await realHarness()
    const file = workspaceRulesFile(join(process.env.DSH_HOME!, 'agent-team'), workspaceId)
    const before = await ctx.agentTeam.getWorkspaceRules({ workspaceId })
    expect(before).toEqual({ text: '', byteSize: 0, maxBytes: WORKSPACE_RULES_MAX_BYTES, exists: false, digest: 'absent' })

    const text = '- 只改必要的文件。\n- 改完跑测试。\n'
    const written = await ctx.agentTeam.setWorkspaceRules({ workspaceId, text, expectedDigest: before.digest })
    expect(written).toMatchObject({ text, byteSize: Buffer.byteLength(text, 'utf8'), maxBytes: WORKSPACE_RULES_MAX_BYTES, exists: true })
    expect(written.digest).not.toBe(before.digest)
    expect(await ctx.agentTeam.getWorkspaceRules({ workspaceId })).toEqual(written)

    const second = await ctx.agentTeam.setWorkspaceRules({ workspaceId, text: '- 更新后的规则。\n', expectedDigest: written.digest })
    expect(second.text).toBe('- 更新后的规则。\n')
    expect(second.digest).not.toBe(written.digest)
  })

  it('refuses a text over the 8 KiB budget with the typed error and leaves the file unchanged', async () => {
    const { ctx, workspaceId } = await realHarness()
    const file = workspaceRulesFile(join(process.env.DSH_HOME!, 'agent-team'), workspaceId)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '- keep me\n')
    const tooLarge = 'a'.repeat(WORKSPACE_RULES_MAX_BYTES + 1)
    await expect(ctx.agentTeam.setWorkspaceRules({ workspaceId, text: tooLarge })).rejects.toMatchObject({
      code: 'team/workspace-rules-too-large',
      details: { byteSize: WORKSPACE_RULES_MAX_BYTES + 1, maxBytes: WORKSPACE_RULES_MAX_BYTES },
    })
    expect(await ctx.agentTeam.getWorkspaceRules({ workspaceId })).toMatchObject({ text: '- keep me\n', exists: true })
  })

  it('refuses a stale digest with the stored digest and keeps the newer text', async () => {
    const { ctx, workspaceId } = await realHarness()
    const file = workspaceRulesFile(join(process.env.DSH_HOME!, 'agent-team'), workspaceId)
    const empty = await ctx.agentTeam.getWorkspaceRules({ workspaceId })
    const first = await ctx.agentTeam.setWorkspaceRules({ workspaceId, text: '- first\n', expectedDigest: empty.digest })
    const second = await ctx.agentTeam.setWorkspaceRules({ workspaceId, text: '- second\n', expectedDigest: first.digest })
    await expect(ctx.agentTeam.setWorkspaceRules({ workspaceId, text: '- stale draft\n', expectedDigest: first.digest }))
      .rejects.toMatchObject({ code: 'team/workspace-rules-conflict', details: { digest: second.digest } })
    expect(await ctx.agentTeam.getWorkspaceRules({ workspaceId })).toMatchObject({ text: '- second\n', digest: second.digest })
  })

  it('rejects an unknown Workspace on both Remotes', async () => {
    const { ctx } = await realHarness()
    const unknown = WorkspaceId('workspace:not-registered')
    await expect(ctx.agentTeam.getWorkspaceRules({ workspaceId: unknown })).rejects.toThrow('unknown Workspace')
    await expect(ctx.agentTeam.setWorkspaceRules({ workspaceId: unknown, text: '- x\n' })).rejects.toThrow('unknown Workspace')
  })

  it('writes the file every participating Member reads at the next step', async () => {
    const { ctx, workspaceId } = await realHarness()
    const added = await ctx.agentTeam.addMember({ requestId: requestId('rules-remote-member'), workspaceId,
      handle: 'rules-remote', description: 'reads rules', presetId: 'team-member', projectRefs: [],
      model: { provider: 'mock', model: 'mock' } })
    expect(added.status.availability, JSON.stringify(added.status)).toBe('active')
    const member = ctx.agents.get(added.status.member.sessionId)!
    const empty = await ctx.agentTeam.getWorkspaceRules({ workspaceId })
    await ctx.agentTeam.setWorkspaceRules({ workspaceId, text: '- Human 刚写入的规则。\n', expectedDigest: empty.digest })
    const blocks = rulesTexts(await step(ctx, member))
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toContain('- Human 刚写入的规则。')
  })

  it('is not exposed as any Member or manager tool', () => {
    const tools = [...AGENT_TEAM_TOOL_NAMES, ...MANAGER_TOOL_NAMES] as readonly string[]
    expect(tools.filter(name => /rule/i.test(name))).toEqual([])
  })
})
