// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { AgentTeamClientMemberStatus } from '@contexera/dsh-agent-team/types'
import { zh } from '../src/client/locales.ts'
import type { TeamSidebarProps } from '../src/client/slots.ts'
import { TeamMemberIdentity } from '../src/client/TeamMemberRow.tsx'

const t = ((key: keyof typeof zh, params?: Record<string, string | number>) => {
  let value: string = zh[key]
  for (const [name, replacement] of Object.entries(params ?? {})) value = value.replace(`{${name}}`, String(replacement))
  return value
}) as TeamSidebarProps['t']

afterEach(cleanup)

describe('member error row', () => {
  it('shows the redacted first sentence beside the error badge and keeps the full text in title', () => {
    const status = {
      member: { memberId: 'member:one', handle: '@builder', description: 'Builds' },
      availability: 'active',
      presence: 'error',
      capabilityState: 'applied',
      diagnostic: { class: 'runtime', detail: 'gateway 503: api_key=sk-live-secret123456 unavailable. Retry later.' },
    } as unknown as AgentTeamClientMemberStatus
    render(<TeamMemberIdentity status={status} t={t} />)
    const reason = screen.getByTitle(/gateway 503/)
    expect(reason.textContent).toBe('gateway 503: api_key=[redacted] unavailable.')
    expect(reason.textContent).not.toContain('sk-live-secret123456')
    expect(reason.getAttribute('title')).toContain('Retry later.')
  })
})
