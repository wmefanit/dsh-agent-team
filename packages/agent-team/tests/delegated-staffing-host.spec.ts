import { describe, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import AgentTeam from '../src/index.ts'
import { AGENT_TEAM_RULES_VERSION, AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import {
  type AgentTeamMemberId,
  type AgentTeamModelSelection,
  type AgentTeamOperation,
  type AgentTeamOperationId,
  type AgentTeamRequestId,
} from '../src/types.ts'

type VolatileCell<T> = { get(): T; set(next: T): void }

function makeVolatile<T>(initial: T): VolatileCell<T> {
  let value = initial
  return {
    get: () => value,
    set: (next: T) => { value = next },
  }
}

function memoryKvTable<K extends string, V>(): KvTable<K, V> {
  const store = new Map<K, V>()
  const table = {
    name: 'operations',
    get: (key: K) => store.get(key),
    has: (key: K) => store.has(key),
    set: async (key: K, value: V) => { store.set(key, value) },
    put: async (key: K, value: V) => { store.set(key, value) },
    delete: async (key: K) => { store.delete(key) },
    scan: async function* () { for (const [k, v] of store.entries()) yield [k, v] as [K, V] },
    list: async () => [...store.entries()].map(([key, value]) => ({ key, value })),
    all: async () => [...store.values()],
    keys: () => store.keys(),
    values: () => store.values(),
    entries: () => store.entries(),
    get size() { return store.size },
    clear: async () => { store.clear() },
    bulk: async (ops: readonly { type: 'set' | 'delete'; key: K; value?: V }[]) => {
      for (const op of ops) {
        if (op.type === 'set') store.set(op.key, op.value as V)
        else store.delete(op.key)
      }
    },
  }
  return table as unknown as KvTable<K, V>
}

async function makeHost() {
  const wsA = WorkspaceId('workspace:alpha')
  const wsB = WorkspaceId('workspace:beta')
  const ledger = new AgentTeamLedger(memoryKvTable<AgentTeamOperationId, AgentTeamOperation>(), {
    rulesVersion: AGENT_TEAM_RULES_VERSION,
  })
  await ledger.initialize()
  const grantsCell = makeVolatile<unknown[]>([])
  const modelCell = makeVolatile<string>('mock/fine')
  const validModels = new Set(['mock/fine', 'mock/alt'])
  const memberAgents = new Map<object, { memberId: AgentTeamMemberId; handle: string }>()
  const registeredWorkspaces = new Set<string>([wsA, wsB])
  const posted: Array<{ workspaceId: string; projectRef: string; body: string }> = []

  const team = Object.create(AgentTeam.prototype) as Record<string, unknown>
  team.config = {
    delegatedStaffing: grantsCell,
    defaultHireModel: modelCell,
  }
  team.ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  }
  team.requireAccepting = () => {}
  team.requireWorkspace = (workspaceId: WorkspaceId) => {
    if (!registeredWorkspaces.has(workspaceId)) throw new Error(`unknown workspace '${workspaceId}'`)
    return { id: workspaceId, path: '/tmp/test-ws' }
  }
  team.requireLedger = () => ledger
  team.memberForAgent = (agent: object) => memberAgents.get(agent)
  team.memberReadActor = (agent: object, workspaceId: WorkspaceId) => {
    const m = memberAgents.get(agent)
    return { kind: 'member', memberId: m?.memberId, workspaceId }
  }
  team.humanCall = (workspaceId: WorkspaceId) => agentTeamHumanActor()
  team.emitCommitted = () => {}
  team.committedValue = <T,>(r: { value: T }) => r.value
  team.assertModelRoute = async (model: AgentTeamModelSelection) => {
    const key = `${model.provider}/${model.model}`
    if (!validModels.has(key)) throw new Error(`provider/model '${key}' is not registered`)
  }
  team.handles = new Map()
  team.activateMember = async (member: { memberId: AgentTeamMemberId }) => {
    (team.handles as Map<AgentTeamMemberId, unknown>).set(member.memberId, { memberId: member.memberId })
  }
  team.memberStatus = (member: unknown) => ({ member, availability: 'active' })
  team.enqueueAddition = async <T,>(_reqId: string, fn: () => Promise<T>) => fn()
  team.postMainMessageAs = async (_actor: unknown, req: { workspaceId: string; projectRef: string; body: string }) => {
    posted.push(req)
    return { messageRef: 'msg:announce' }
  }
  team.bindMemberAgent = (memberId: AgentTeamMemberId, handle: string) => {
    const fakeAgent = { id: `agent:${memberId}` }
    memberAgents.set(fakeAgent, { memberId, handle })
    return fakeAgent as never
  }

  const createSeedMember = async (reqId: string, workspaceId: WorkspaceId, handle: string, description: string, model: AgentTeamModelSelection = { provider: 'mock', model: 'fine' }) => {
    const res = await ledger.addMember({
      requestId: reqId as AgentTeamRequestId,
      workspaceId,
      handle,
      description,
      presetId: 'team-member',
      member: {
        memberId: `member:${handle}` as AgentTeamMemberId,
        sessionId: SessionId(`session:${handle}`),
        workspaceId,
        handle,
        description,
        presetId: 'team-member',
        model,
        privateMemoryPath: `/tmp/${handle}`,
        state: 'enabled' as const,
      },
      projectRefs: [],
      actor: agentTeamHumanActor(),
    })
    return res.value.member
  }

  const createSeedProject = async (reqId: string, workspaceId: WorkspaceId, name: string) => {
    const res = await ledger.createProject({
      requestId: reqId as AgentTeamRequestId,
      workspaceId,
      name,
      description: `Project ${name}`,
      actor: agentTeamHumanActor(),
    })
    return res.value.project
  }

  return { team: team as unknown as AgentTeam, ledger, wsA, wsB, grantsCell, modelCell, posted, bindMemberAgent: team.bindMemberAgent as (id: AgentTeamMemberId, handle: string) => never, createSeedMember, createSeedProject }
}

describe('delegated staffing Host runtime security (real AgentTeam + AgentTeamLedger)', () => {
  it('allows authorized create_member in A and rejects cross-workspace B and project-of-B without leaving orphans', async () => {
    const h = await makeHost()
    const projB = await h.createSeedProject('proj-b', h.wsB, 'Beta')
    const lead = await h.createSeedMember('seed-lead', h.wsA, 'lead', 'WS-A lead')
    const leadAgent = h.bindMemberAgent(lead.memberId, lead.handle)
    h.grantsCell.set([{ memberId: lead.memberId, workspaceIds: [h.wsA], actions: ['create_member', 'join_workspace', 'set_project_owner'] }])

    const created = await h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'hire-1' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'dev-a',
      description: 'Builds A',
    })
    expect(created.outcome).toBe('committed')
    expect(created.model).toBe('mock/fine')
    expect(h.modelCell.get()).toBe('mock/fine')

    await expect(h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'hire-cross' as AgentTeamRequestId,
      workspaceId: h.wsB,
      handle: 'dev-b',
      description: 'Forbidden B',
    })).rejects.toThrow(/delegated_staffing_forbidden/)

    await expect(h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'hire-cross-proj' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'dev-c',
      description: 'Project belongs to B',
      projectRef: projB.projectRef,
    })).rejects.toThrow(/does not belong to authorized Workspace/)

    const handles = h.ledger.listMembers().map(m => m.handle)
    expect(handles).toContain('dev-a')
    expect(handles).not.toContain('dev-b')
    expect(handles).not.toContain('dev-c')
  })

  it('uses only live Agent identity and rejects spoofed memberId/callerMemberId parameters', async () => {
    const h = await makeHost()
    const lead = await h.createSeedMember('seed-lead', h.wsA, 'lead', 'Authorized lead')
    const other = await h.createSeedMember('seed-other', h.wsA, 'other', 'Unprivileged member')
    const otherAgent = h.bindMemberAgent(other.memberId, other.handle)
    h.grantsCell.set([{ memberId: lead.memberId, workspaceIds: [h.wsA], actions: ['create_member'] }])

    await expect(h.team.staffingCreateMemberForAgent(otherAgent, {
      requestId: 'spoof-1' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'spoofed',
      description: 'Attempt impersonation',
      ...({ memberId: lead.memberId, callerMemberId: lead.memberId } as object),
    })).rejects.toThrow(/delegated_staffing_forbidden/)
    expect(h.ledger.listMembers().map(m => m.handle)).not.toContain('spoofed')
  })

  it('immediately rejects calls from an already-live session after grant revocation', async () => {
    const h = await makeHost()
    const lead = await h.createSeedMember('seed-lead', h.wsA, 'lead', 'Lead')
    const leadAgent = h.bindMemberAgent(lead.memberId, lead.handle)
    h.grantsCell.set([{ memberId: lead.memberId, workspaceIds: [h.wsA], actions: ['create_member'] }])

    const ok = await h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'before-revoke' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'before-revoke',
      description: 'Valid hire',
    })
    expect(ok.outcome).toBe('committed')

    h.grantsCell.set([])
    await expect(h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'after-revoke' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'after-revoke',
      description: 'Must fail after revoke',
    })).rejects.toThrow(/delegated_staffing_forbidden/)
    expect(h.ledger.listMembers().map(m => m.handle)).not.toContain('after-revoke')
  })

  it('deduplicates repeated requestId and rejects conflicting reuse without duplicate members', async () => {
    const h = await makeHost()
    const lead = await h.createSeedMember('seed-lead', h.wsA, 'lead', 'Lead')
    const leadAgent = h.bindMemberAgent(lead.memberId, lead.handle)
    h.grantsCell.set([{ memberId: lead.memberId, workspaceIds: [h.wsA], actions: ['create_member'] }])

    const first = await h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'dup-hire' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'solo-dev',
      description: 'Only one',
    })
    const replay = await h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'dup-hire' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'solo-dev',
      description: 'Only one',
    })
    expect(replay.memberRef).toBe(first.memberRef)
    expect(h.ledger.listMembers().filter(m => m.handle === 'solo-dev')).toHaveLength(1)

    await expect(h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'dup-hire' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'different-dev',
      description: 'Conflicting payload',
    })).rejects.toThrow()
    expect(h.ledger.listMembers().map(m => m.handle)).not.toContain('different-dev')
  })

  it('rejects invalid hire model cleanly with zero orphan member and preserves default and existing members', async () => {
    const h = await makeHost()
    const lead = await h.createSeedMember('seed-lead', h.wsA, 'lead', 'Lead')
    const leadAgent = h.bindMemberAgent(lead.memberId, lead.handle)
    h.grantsCell.set([{ memberId: lead.memberId, workspaceIds: [h.wsA], actions: ['create_member'] }])

    await expect(h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'bad-model' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'ghost-dev',
      description: 'Bad model',
      model: 'no-such/bad',
    })).rejects.toThrow(/no-such\/bad/)
    await expect(h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'malformed-model' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'ghost-dev-2',
      description: 'Malformed model',
      model: 'bad-format',
    })).rejects.toThrow(/expected 'provider\/model'/)

    const validOverride = await h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'override-model' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'alt-dev',
      description: 'Explicit valid model',
      model: 'mock/alt',
    })
    expect(validOverride.model).toBe('mock/alt')
    expect(h.modelCell.get()).toBe('mock/fine')
    expect(h.ledger.getMember(lead.memberId)?.model).toEqual({ provider: 'mock', model: 'fine' })
    expect(h.ledger.listMembers().map(m => m.handle)).toEqual(['lead', 'alt-dev'])
  })

  it('prevents privilege escalation and preserves existing member fields across workspaces', async () => {
    const h = await makeHost()
    const projA = await h.createSeedProject('proj-a', h.wsA, 'Alpha')
    const lead = await h.createSeedMember('seed-lead', h.wsA, 'lead', 'Lead')
    const existing = await h.createSeedMember('seed-b', h.wsB, 'existing-b', 'Original B description', { provider: 'mock', model: 'alt' })
    const leadAgent = h.bindMemberAgent(lead.memberId, lead.handle)
    h.grantsCell.set([{ memberId: lead.memberId, workspaceIds: [h.wsA], actions: ['create_member', 'join_workspace', 'set_project_owner'] }])

    const hired = await h.team.staffingCreateMemberForAgent(leadAgent, {
      requestId: 'hire-plain' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'plain-dev',
      description: 'Plain worker',
    })
    expect(h.ledger.getMember(hired.memberRef)?.presetId).toBe('team-member')
    const hiredAgent = h.bindMemberAgent(hired.memberRef, hired.handle)
    await expect(h.team.staffingCreateMemberForAgent(hiredAgent, {
      requestId: 'self-escalate' as AgentTeamRequestId,
      workspaceId: h.wsA,
      handle: 'escalated',
      description: 'Cannot self-escalate',
    })).rejects.toThrow(/delegated_staffing_forbidden/)

    await h.team.staffingJoinWorkspaceForAgent(leadAgent, {
      requestId: 'join-existing' as AgentTeamRequestId,
      workspaceId: h.wsA,
      memberRef: existing.memberId,
    })
    await h.team.staffingSetProjectOwnerForAgent(leadAgent, {
      requestId: 'owner-add' as AgentTeamRequestId,
      workspaceId: h.wsA,
      projectRef: projA.projectRef,
      memberRef: existing.memberId,
      mode: 'add',
      responsibility: 'Handles Alpha integration',
    })
    const reloaded = h.ledger.getMember(existing.memberId)
    expect(reloaded?.description).toBe('Original B description')
    expect(reloaded?.model).toEqual({ provider: 'mock', model: 'alt' })
  })
})
