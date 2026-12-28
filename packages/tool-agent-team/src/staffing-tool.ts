import { defineTool } from '@deepseek-ai/dsh-tools'
import { service } from './host-access.ts'

const requestId = (agentId: string, callId: string): string => `staffing:${agentId}:${callId}`

/**
 * Restricted staffing tool visible only to Members holding an active
 * `delegatedStaffing` grant on the Host. Caller identity is always resolved
 * from the live executing Agent — never from tool parameters.
 */
export const teamStaffing = defineTool({
  name: 'team_staffing',
  description: 'Perform delegated staffing actions strictly inside the Workspaces the Host authorized for you: create_member (hire a new Team Member directly into an authorized Workspace using the panel default model unless overridden for this call only), join_workspace (add an existing Member to an authorized Workspace without changing its model or other Workspace roles), or set_project_owner (add or update an Agent owner on a Project inside an authorized Workspace; removing owners, archiving Members, and editing staffing grants are forbidden). create_member with ephemeral hires a one-off temporary Member instead of a permanent one: it has no private memory, receives no Main stream broadcast, and is archived after the idle window.',
  parameters: {
    action: {
      type: 'string',
      required: true,
      enum: ['create_member', 'join_workspace', 'set_project_owner'],
      description: 'The delegated staffing action to perform.',
    },
    workspaceId: {
      type: 'string',
      required: true,
      description: 'Target Workspace id. Must be explicitly authorized for your Member in Host delegatedStaffing settings.',
    },
    handle: {
      type: 'string',
      description: 'create_member only: handle for the new Member (letters, digits, hyphens/underscores).',
    },
    description: {
      type: 'string',
      description: 'create_member only: concise standing role description for the new Member.',
    },
    model: {
      type: 'string',
      description: 'create_member only (optional): one-off provider/model route override for this hire only. Never modifies the panel default model.',
    },
    ephemeral: {
      type: 'boolean',
      description: 'create_member only: hire a one-off temporary Member. With threadRef it is dispatched into that Thread as 角色-临时#N; without one it is a Member-wide temporary the Human can switch back to permanent.',
    },
    threadRef: {
      type: 'string',
      description: 'create_member only, with ephemeral: the existing Thread (thread:...) the temporary is dispatched into. Omit for a Member-wide temporary.',
    },
    memberRef: {
      type: 'string',
      description: 'join_workspace or set_project_owner: target Member ref (member:...).',
    },
    projectRef: {
      type: 'string',
      description: 'set_project_owner (required) or create_member (optional announcement Project ref inside workspaceId).',
    },
    ownerMode: {
      type: 'string',
      enum: ['add', 'update'],
      description: 'set_project_owner only: add a new owner or update an existing owner responsibility (remove is forbidden).',
    },
    responsibility: {
      type: 'string',
      description: 'set_project_owner only: Project responsibility text for this owner.',
    },
    requestId: {
      type: 'string',
      description: 'Optional idempotency key; pass the same key when retrying a call so it never creates a duplicate Member.',
    },
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        requestId: { type: 'string', required: true },
        outcome: { type: 'string', required: true },
        action: { type: 'string', required: true },
        workspaceId: { type: 'string', required: true },
        memberRef: { type: 'string' },
        handle: { type: 'string' },
        model: { type: 'string' },
        projectRef: { type: 'string' },
        mode: { type: 'string' },
        ephemeral: { type: 'boolean' },
        responsibility: { type: 'string' },
      },
    } as const,
    render(_args, value) {
      const lines = [
        `team_staffing ${value.action} committed`,
        `requestId: ${value.requestId}`,
        `workspaceId: ${value.workspaceId}`,
        ...(value.memberRef === undefined ? [] : [`memberRef: ${value.memberRef}`]),
        ...(value.handle === undefined ? [] : [`handle: @${value.handle}`]),
        ...(value.model === undefined ? [] : [`model: ${value.model}`]),
        ...(value.projectRef === undefined ? [] : [`projectRef: ${value.projectRef}`]),
        ...(value.mode === undefined ? [] : [`mode: ${value.mode}`]),
        ...(value.ephemeral === undefined ? [] : [`ephemeral: ${value.ephemeral}`]),
        ...(value.responsibility === undefined || value.responsibility === '' ? [] : [`responsibility: ${value.responsibility}`]),
      ]
      return [{ type: 'text', text: lines.join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_staffing requires an Agent session')
    const host = service(agent)
    const rawId = typeof args.requestId === 'string' && args.requestId.trim() !== '' ? args.requestId.trim() : requestId(agent.id, exec.callId)
    const id = rawId as Parameters<typeof host.staffingCreateMemberForAgent>[1]['requestId']
    if (typeof args.workspaceId !== 'string' || args.workspaceId.trim() === '') {
      throw new Error('team_staffing requires workspaceId')
    }
    const workspaceId = args.workspaceId.trim() as Parameters<typeof host.staffingCreateMemberForAgent>[1]['workspaceId']
    if (args.action === 'create_member') {
      if (typeof args.handle !== 'string' || args.handle.trim() === '') {
        throw new Error('team_staffing create_member requires handle')
      }
      if (typeof args.description !== 'string' || args.description.trim() === '') {
        throw new Error('team_staffing create_member requires description')
      }
      const model = typeof args.model === 'string' && args.model.trim() !== '' ? args.model.trim() : undefined
      const projectRef = typeof args.projectRef === 'string' && args.projectRef.trim() !== ''
        ? args.projectRef.trim() as NonNullable<Parameters<typeof host.staffingCreateMemberForAgent>[1]['projectRef']>
        : undefined
      const ephemeral = args.ephemeral === true
      const threadRef = typeof args.threadRef === 'string' && args.threadRef.trim() !== ''
        ? args.threadRef.trim() as NonNullable<Parameters<typeof host.staffingCreateMemberForAgent>[1]['threadRef']>
        : undefined
      const res = await host.staffingCreateMemberForAgent(agent, {
        requestId: id,
        workspaceId,
        handle: args.handle.trim(),
        description: args.description.trim(),
        ...(model === undefined ? {} : { model }),
        ...(projectRef === undefined ? {} : { projectRef }),
        ...(ephemeral ? { ephemeral: true } : {}),
        ...(threadRef === undefined ? {} : { threadRef }),
      })
      return {
        requestId: String(res.requestId),
        outcome: res.outcome,
        action: 'create_member',
        workspaceId: String(res.workspaceId),
        memberRef: String(res.memberRef),
        handle: res.handle,
        model: res.model,
        ephemeral: res.ephemeral,
      }
    }
    if (args.action === 'join_workspace') {
      if (typeof args.memberRef !== 'string' || args.memberRef.trim() === '') {
        throw new Error('team_staffing join_workspace requires memberRef')
      }
      const res = await host.staffingJoinWorkspaceForAgent(agent, {
        requestId: id,
        workspaceId,
        memberRef: args.memberRef.trim() as Parameters<typeof host.staffingJoinWorkspaceForAgent>[1]['memberRef'],
      })
      return {
        requestId: String(res.requestId),
        outcome: res.outcome,
        action: 'join_workspace',
        workspaceId: String(res.workspaceId),
        memberRef: String(res.memberRef),
      }
    }
    if (args.action === 'set_project_owner') {
      if (typeof args.memberRef !== 'string' || args.memberRef.trim() === '') {
        throw new Error('team_staffing set_project_owner requires memberRef')
      }
      if (typeof args.projectRef !== 'string' || args.projectRef.trim() === '') {
        throw new Error('team_staffing set_project_owner requires projectRef')
      }
      const mode = args.ownerMode ?? 'add'
      if (mode !== 'add' && mode !== 'update') {
        throw new Error('team_staffing set_project_owner only supports add or update; removing owners is forbidden')
      }
      const res = await host.staffingSetProjectOwnerForAgent(agent, {
        requestId: id,
        workspaceId,
        projectRef: args.projectRef.trim() as Parameters<typeof host.staffingSetProjectOwnerForAgent>[1]['projectRef'],
        memberRef: args.memberRef.trim() as Parameters<typeof host.staffingSetProjectOwnerForAgent>[1]['memberRef'],
        mode,
        responsibility: typeof args.responsibility === 'string' ? args.responsibility : '',
      })
      return {
        requestId: String(res.requestId),
        outcome: res.outcome,
        action: 'set_project_owner',
        workspaceId: String(workspaceId),
        projectRef: String(res.projectRef),
        memberRef: String(res.memberRef),
        mode: res.mode,
        responsibility: res.responsibility,
      }
    }
    throw new Error(`team_staffing does not support action '${String(args.action)}'`)
  },
})
