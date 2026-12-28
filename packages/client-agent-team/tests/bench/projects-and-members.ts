import { vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {
  AgentTeamAddMemberRequest,
  AgentTeamAttachmentApplication,
  AgentTeamCreateProjectRequest,
  AgentTeamMemberDiagnostic,
} from '@contexera/dsh-agent-team/types'

interface EphemeralScopeLike {
  readonly threadRef?: string
  readonly projectRef?: string
  readonly lastThreadRef?: string
  readonly sourceMemberId?: string
  readonly templateId?: string
  readonly baseHandle: string
  readonly createdAt: string
  readonly lastActiveAt: string
  readonly archivedAt?: string
}

interface MemberRow {
  member: {
    memberId: string
    workspaceId: string
    handle: string
    description: string
    presetId: string
    state: string
    sessionId: string
    model?: { provider: string; model: string }
  }
  workspaceIds: string[]
  availability: string
  presence: string
  diagnostic?: AgentTeamMemberDiagnostic
  ephemeral?: EphemeralScopeLike
}

interface CreateEphemeralRequestLike {
  readonly requestId: string
  readonly workspaceId: string
  readonly threadRef: string
  readonly sourceMemberId?: string
  readonly templateId?: string
  readonly handleBase?: string
  readonly description?: string
  readonly model?: { provider: string; model: string }
}

export interface SeedEphemeralMemberOptions {
  readonly memberId?: string
  readonly workspaceId?: string
  readonly handle?: string
  readonly threadRef?: string
  readonly projectRef?: string
  readonly archived?: boolean
  readonly sourceMemberId?: string
  readonly templateId?: string
  readonly presence?: 'available' | 'working' | 'error' | 'unavailable'
  readonly model?: { provider: string; model: string }
}

const TEMPLATE_LABELS: Readonly<Record<string, string>> = {
  reviewer: '审查员',
  'blind-reviewer': '盲审员',
  tester: '测试员',
}

export function createProjectsAndMembersDouble(options?: { readonly initialProjects?: boolean | undefined }) {
  const status = (
    memberId: string,
    workspaceId: string,
    handle: string,
    presence: 'available' | 'working' | 'error' | 'unavailable',
    diagnostic?: AgentTeamMemberDiagnostic,
    ephemeral?: EphemeralScopeLike,
  ): MemberRow => {
    const archived = ephemeral?.archivedAt !== undefined
    return {
      member: {
        memberId,
        workspaceId,
        handle,
        description: `${handle} description`,
        presetId: 'team-member',
        state: archived ? 'archived' : 'enabled',
        sessionId: `session:${memberId}`,
      },
      workspaceIds: [workspaceId],
      availability: archived ? 'archived' : presence === 'unavailable' ? 'unavailable' : 'active',
      presence: archived ? 'unavailable' : presence,
      ...(diagnostic === undefined ? {} : { diagnostic }),
      ...(ephemeral === undefined ? {} : { ephemeral }),
    }
  }

  let memberRows: MemberRow[] = [
    status('member:builder', 'w1', 'builder', 'available'),
    status('member:worker', 'w1', 'worker', 'working'),
    status('member:failed', 'w1', 'failed', 'error', { class: 'runtime', detail: 'model failed' }),
    status('member:offline', 'w1', 'offline', 'unavailable', { class: 'preset-composition', detail: 'preset missing' }),
    status('member:builder-beta', 'w2', 'builder', 'available'),
  ]
  let ephemeralCounter = 0
  const EPHEMERAL_AT = '2026-10-20T10:00:00.000Z'

  const seedEphemeralMember = (options: SeedEphemeralMemberOptions = {}): MemberRow => {
    ephemeralCounter += 1
    const memberId = options.memberId ?? `member:ephemeral-${ephemeralCounter}`
    const source = options.sourceMemberId === undefined
      ? undefined
      : memberRows.find(entry => entry.member.memberId === options.sourceMemberId)
    const templateId = options.templateId ?? (source === undefined ? 'reviewer' : undefined)
    const baseHandle = source?.member.handle ?? TEMPLATE_LABELS[templateId ?? 'reviewer'] ?? '审查员'
    const handle = options.handle ?? `${baseHandle}-临时#${ephemeralCounter}`
    const scope: EphemeralScopeLike = {
      threadRef: options.threadRef ?? 'thread:1',
      projectRef: options.projectRef ?? 'project:engineering',
      ...(source === undefined ? {} : { sourceMemberId: source.member.memberId }),
      ...(templateId === undefined ? {} : { templateId }),
      baseHandle,
      createdAt: EPHEMERAL_AT,
      lastActiveAt: EPHEMERAL_AT,
      ...(options.archived === true ? { archivedAt: EPHEMERAL_AT } : {}),
    }
    const entry = status(memberId, options.workspaceId ?? 'w1', handle, options.presence ?? (options.archived === true ? 'unavailable' : 'available'), undefined, scope)
    if (options.model !== undefined) entry.member.model = options.model
    memberRows = [...memberRows, entry]
    return entry
  }

  const members = vi.fn(async (request: { workspaceId?: string; threadRef?: string; includeArchivedEphemeral?: boolean }) => ({
    ok: true,
    value: memberRows.filter(entry => {
      if (request.workspaceId !== undefined && !entry.workspaceIds.includes(request.workspaceId)) return false
      const scope = entry.ephemeral
      if (scope === undefined) return true
      if (request.threadRef !== undefined && scope.threadRef !== undefined && scope.threadRef !== request.threadRef) return false
      const archived = scope.archivedAt !== undefined || entry.member.state === 'archived' || entry.member.state === 'inactive'
      return !archived || request.includeArchivedEphemeral === true
    }),
  }))

  const createEphemeralMember = vi.fn(async (request: CreateEphemeralRequestLike) => {
    const entry = seedEphemeralMember({
      workspaceId: request.workspaceId,
      threadRef: request.threadRef,
      ...(request.sourceMemberId === undefined ? {} : { sourceMemberId: request.sourceMemberId }),
      ...(request.templateId === undefined ? {} : { templateId: request.templateId }),
      ...(request.handleBase === undefined ? {} : { handle: request.handleBase }),
      ...(request.model === undefined ? {} : { model: request.model }),
    })
    if (request.description !== undefined) entry.member.description = request.description
    return {
      ok: true as const,
      value: { receipt: {}, status: entry, workspaceIds: entry.workspaceIds },
    }
  })

  const setMemberEphemeral = vi.fn(async (request: { requestId?: string; workspaceId?: string; memberId: string; ephemeral: boolean }) => {
    const entry = memberRows.find(row => row.member.memberId === request.memberId)
    if (entry === undefined) return { ok: false as const, error: { message: `unknown Member '${request.memberId}'` } }
    const recovered = !request.ephemeral && entry.ephemeral?.archivedAt !== undefined
    if (request.ephemeral) {
      entry.ephemeral = { baseHandle: entry.member.handle, createdAt: EPHEMERAL_AT, lastActiveAt: EPHEMERAL_AT }
    } else {
      delete entry.ephemeral
      if (recovered) {
        entry.member.state = 'enabled'
        entry.availability = 'active'
        entry.presence = 'available'
      }
    }
    return { ok: true as const, value: { memberId: request.memberId, ephemeral: request.ephemeral, recovered } }
  })

  const joinWorkspace = vi.fn(async (request: { memberId: string; workspaceId: string }) => {
    const member = memberRows.find(entry => entry.member.memberId === request.memberId)!
    if (!member.workspaceIds.includes(request.workspaceId)) member.workspaceIds.push(request.workspaceId)
    return { ok: true as const, value: {} }
  })

  const leaveWorkspace = vi.fn(async (request: { memberId: string; workspaceId: string }) => {
    const member = memberRows.find(entry => entry.member.memberId === request.memberId)!
    member.workspaceIds = member.workspaceIds.filter(id => id !== request.workspaceId)
    return { ok: true as const, value: {} }
  })

  const addMember = vi.fn(async (request: AgentTeamAddMemberRequest) => ({
    ok: true,
    value: {
      receipt: {},
      status: {
        member: {
          memberId: 'member:new',
          workspaceId: request.workspaceId,
          handle: request.handle,
          description: request.description,
          presetId: request.presetId,
          state: 'enabled',
          sessionId: 'session:new',
        },
        availability: 'active',
        presence: 'available',
      },
      workspaceIds: [request.workspaceId],
    },
  }))

  let projects: Array<Record<string, unknown>> = options?.initialProjects === true
    ? [{ projectRef: 'project:engineering', workspaceId: 'w1', name: 'engineering', description: 'Engineering work', createdAtSequence: 1 }]
    : []
  let memberships: Array<Record<string, unknown>> = []
  let owners: Array<{ projectRef: string; memberId: string; responsibility?: string }> = []

  const createProject = vi.fn(async (request: AgentTeamCreateProjectRequest) => {
    const project = {
      projectRef: 'project:new',
      workspaceId: request.workspaceId,
      name: request.name,
      description: request.description,
      createdAtSequence: 1,
    }
    projects = [...projects, project]
    return { ok: true, value: { receipt: {}, project, memberIds: [] } }
  })

  const updateProject = vi.fn(async (request: { requestId: string; workspaceId: string; projectRef: string; name: string; description: string }) => {
    projects = projects.map(project => project.projectRef === request.projectRef
      ? { ...project, name: request.name, description: request.description }
      : project)
    return { ok: true as const, value: { receipt: {}, project: projects.find(project => project.projectRef === request.projectRef) } }
  })

  let projectOwnerFailure: string | undefined
  const failProjectOwnerWrite = (message?: string): void => { projectOwnerFailure = message }
  const writeProjectOwner = (add: boolean) => async (request: { requestId: string; workspaceId: string; projectRef: string; memberId: string; responsibility?: string }) => {
    if (projectOwnerFailure !== undefined) return { ok: false as const, error: { message: projectOwnerFailure } }
    owners = owners.filter(owner => !(owner.projectRef === request.projectRef && owner.memberId === request.memberId))
    if (add) owners = [...owners, { projectRef: request.projectRef, memberId: request.memberId,
      ...(request.responsibility === undefined || request.responsibility.trim() === '' ? {} : { responsibility: request.responsibility.trim() }) }]
    return {
      ok: true as const,
      value: {
        receipt: {},
        projectRef: request.projectRef,
        ownerIds: owners.filter(owner => owner.projectRef === request.projectRef).map(owner => owner.memberId),
      },
    }
  }
  const addProjectOwner = vi.fn(writeProjectOwner(true))
  const removeProjectOwner = vi.fn(writeProjectOwner(false))
  const updateProjectOwner = vi.fn(async (request: { requestId: string; workspaceId: string; projectRef: string; memberId: string; responsibility: string }) => {
    if (projectOwnerFailure !== undefined) return { ok: false as const, error: { message: projectOwnerFailure } }
    // The Host replaces the text on the grant it already holds; it never regrants.
    owners = owners.map(owner => owner.projectRef === request.projectRef && owner.memberId === request.memberId
      ? { projectRef: owner.projectRef, memberId: owner.memberId, ...(request.responsibility.trim() === '' ? {} : { responsibility: request.responsibility.trim() }) }
      : owner)
    return { ok: true as const, value: { receipt: {}, projectRef: request.projectRef, ownerIds: owners.filter(owner => owner.projectRef === request.projectRef).map(owner => owner.memberId) } }
  })

  const updateMember = vi.fn(async (request: { requestId: string; memberId: string; handle: string; description: string; model?: { provider: string; model: string } }) => {
    memberRows = memberRows.map(entry => entry.member.memberId === request.memberId
      ? { ...entry, member: { ...entry.member, handle: request.handle, description: request.description, ...(request.model === undefined ? {} : { model: request.model }) } }
      : entry)
    const nextStatus = memberRows.find(entry => entry.member.memberId === request.memberId)
    return { ok: true as const, value: { receipt: {}, ...(nextStatus === undefined ? {} : { status: nextStatus }) } }
  })

  const recoverMember = vi.fn(async (request: { requestId: string; memberId: string }) => ({
    ok: true as const,
    value: { status: memberRows.find(entry => entry.member.memberId === request.memberId) },
  }))

  // Archival hides the row: the mock transitions the member the way the real
  // archiveMember remote does (state archived, availability archived).
  const archiveMember = vi.fn(async (request: { requestId: string; memberId: string }) => {
    memberRows = memberRows.map(entry => entry.member.memberId === request.memberId
      ? {
          ...entry,
          member: { ...entry.member, state: 'archived' },
          availability: 'archived',
          presence: 'unavailable',
          ...(entry.ephemeral === undefined ? {} : { ephemeral: { ...entry.ephemeral, archivedAt: EPHEMERAL_AT } }),
        }
      : entry)
    const archived = memberRows.find(entry => entry.member.memberId === request.memberId)
    return {
      ok: true as const,
      value: { receipt: {}, member: archived?.member, releasedClaims: [], removedAttention: [] },
    }
  })

  // Project archival hides the row from every view; the mock drops it like
  // the Host's workspace-scoped wake refetch would.
  const archiveProject = vi.fn(async (request: { requestId: string; workspaceId: string; projectRef: string }) => {
    const archived = projects.find(project => project.projectRef === request.projectRef)
    projects = projects.filter(project => project.projectRef !== request.projectRef)
    return { ok: true as const, value: { receipt: {}, project: archived, releasedClaims: [] } }
  })

  const modelCatalog = vi.fn(async () => ({
    ok: true as const,
    value: {
      groups: [{
        id: 'deepseek-official',
        name: 'DeepSeek',
        models: [
          { id: 'deepseek-chat', name: 'DeepSeek Chat', reasoning: { efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }] } },
          { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
        ],
      }],
      failures: [],
    },
  }))

  let putAttachmentCounter = 0
  const putAttachment = vi.fn(async (request: { requestId: string; name: string; mediaType?: string; bytesBase64: string }) => ({
    ok: true as const,
    value: {
      attachmentId: `attachment:${putAttachmentCounter += 1}`,
      path: `/cache/${request.name}`,
      name: request.name,
      byteSize: request.bytesBase64.length,
      mediaType: request.mediaType ?? 'application/octet-stream',
    },
  }))

  const getAttachment = vi.fn(async (request: { attachmentId: string }) => {
    if (request.attachmentId === 'attachment:2') {
      return { ok: false as const, error: new RemoteError('team/attachment-not-found', 'no longer cached', { attachmentId: request.attachmentId as never }) }
    }
    return { ok: true as const, value: { name: 'x', mediaType: 'image/png', byteSize: 8, bytesBase64: 'aGVsbG8=' } }
  })

  const openAttachment = vi.fn(async (_request: { attachmentId: string; action?: 'open' | 'reveal'; application?: string }) => ({
    ok: true as const,
    value: { opened: true },
  }))

  const attachmentApplications = vi.fn(async (_request: { attachmentId: string }): Promise<{
    ok: true
    value: readonly AgentTeamAttachmentApplication[]
  }> => ({
    ok: true,
    value: [],
  }))

  const seedProject = (project: Record<string, unknown>) => { projects = [...projects, project] }

  return {
    status,
    seedEphemeralMember,
    createEphemeralMember,
    setMemberEphemeral,
    members,
    joinWorkspace,
    leaveWorkspace,
    addMember,
    updateMember,
    recoverMember,
    archiveMember,
    createProject,
    updateProject,
    archiveProject,
    addProjectOwner,
    removeProjectOwner,
    updateProjectOwner,
    failProjectOwnerWrite,
    modelCatalog,
    putAttachment,
    getAttachment,
    openAttachment,
    attachmentApplications,
    seedProject,
    getProjects: () => projects,
    getMemberships: () => memberships,
    getOwners: () => owners,
  }
}
