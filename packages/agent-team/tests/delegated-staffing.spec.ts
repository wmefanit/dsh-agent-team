import { describe, expect, it } from 'vitest'
import {
  DELEGATED_STAFFING_ACTIONS,
  DEFAULT_HIRE_MODEL_DEFAULT,
  delegatedActionsFor,
  delegatedStaffingFrom,
  defaultHireModelFrom,
  hasAnyDelegatedStaffing,
  parseModelRouteString,
  sanitizeDelegatedStaffing,
} from '../src/delegated-staffing.ts'

describe('delegated-staffing config helpers', () => {
  it('defaults to empty grants and my/pi_7 default hire model', () => {
    expect(DEFAULT_HIRE_MODEL_DEFAULT).toBe('my/pi_7')
    expect(DELEGATED_STAFFING_ACTIONS).toEqual(['create_member', 'join_workspace', 'set_project_owner'])
    expect(delegatedStaffingFrom([])).toEqual([])
    expect(hasAnyDelegatedStaffing([], 'member:a')).toBe(false)
    expect(delegatedActionsFor([], 'member:a', 'ws-1')).toEqual([])
    expect(defaultHireModelFrom('  my/pi_8  ')).toBe('my/pi_8')
    expect(defaultHireModelFrom('   ')).toBeUndefined()
    expect(defaultHireModelFrom(42)).toBeUndefined()
  })

  it('sanitizes per (memberId, workspaceId) without widening actions across workspaces', () => {
    const sanitized = sanitizeDelegatedStaffing([
      { memberId: 'member:lead', workspaceIds: ['ws-1', 'ws-1'], actions: ['create_member', 'create_member'] },
      { memberId: 'member:lead', workspaceIds: ['ws-2'], actions: ['join_workspace'] },
    ])
    expect(sanitized).toEqual([
      { memberId: 'member:lead', workspaceIds: ['ws-1'], actions: ['create_member'] },
      { memberId: 'member:lead', workspaceIds: ['ws-2'], actions: ['join_workspace'] },
    ])
    expect(hasAnyDelegatedStaffing(sanitized, 'member:lead')).toBe(true)
    expect(hasAnyDelegatedStaffing(sanitized, 'member:other')).toBe(false)
    expect(delegatedActionsFor(sanitized, 'member:lead', 'ws-1')).toEqual(['create_member'])
    expect(delegatedActionsFor(sanitized, 'member:lead', 'ws-2')).toEqual(['join_workspace'])
    expect(delegatedActionsFor(sanitized, 'member:lead', 'ws-forbidden')).toEqual([])
  })

  it('rejects malformed entries, unknown actions, and empty ids', () => {
    expect(() => sanitizeDelegatedStaffing([{ memberId: '', workspaceIds: ['ws-1'], actions: ['create_member'] }])).toThrow(/memberId/)
    expect(() => sanitizeDelegatedStaffing([{ memberId: 'member:a', workspaceIds: [''], actions: ['create_member'] }])).toThrow(/workspaceIds/)
    expect(() => sanitizeDelegatedStaffing([{ memberId: 'member:a', workspaceIds: ['ws-1'], actions: ['delete_member' as never] }])).toThrow(/not supported/)
    expect(delegatedStaffingFrom([{ memberId: 'member:a', workspaceIds: ['ws-1'], actions: ['archive_member'] }])).toBeUndefined()
    expect(delegatedStaffingFrom('invalid')).toBeUndefined()
  })

  it('parses provider/model strictly and rejects malformed strings', () => {
    expect(parseModelRouteString('my/pi_7')).toEqual({ provider: 'my', model: 'pi_7' })
    expect(parseModelRouteString('  openai / gpt-5  ')).toEqual({ provider: 'openai', model: 'gpt-5' })
    expect(parseModelRouteString('pi_7')).toBeUndefined()
    expect(parseModelRouteString('/pi_7')).toBeUndefined()
    expect(parseModelRouteString('my/')).toBeUndefined()
    expect(parseModelRouteString('a/b/c')).toBeUndefined()
    expect(parseModelRouteString('')).toBeUndefined()
  })
})
