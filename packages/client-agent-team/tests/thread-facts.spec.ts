import { describe, expect, it } from 'vitest'
import type { AgentTeamMessageRef, AgentTeamThreadReadFact } from '@contexera/dsh-agent-team/types'
import { firstUnreadMention } from '../src/client/thread-facts.ts'

function readFact(ref: string, body: string, overrides: { readonly unread?: boolean; readonly direct?: boolean } = {}): AgentTeamThreadReadFact {
  return {
    fact: {
      kind: 'message',
      sequence: 1,
      message: {
        messageRef: `message:${ref}` as AgentTeamMessageRef,
        projectRef: 'project:engineering' as never,
        threadRef: 'thread:1' as never,
        sender: 'member:iris' as never,
        body,
        topLevel: false,
        sequence: 1,
        occurredAt: '2026-09-13T03:01:00.000Z',
      },
      mentions: [],
      occurredAt: '2026-09-13T03:01:00.000Z',
    },
    unread: overrides.unread ?? true,
    direct: overrides.direct ?? false,
  }
}

describe('firstUnreadMention', () => {
  it('finds a body mention even when the structured direct flag is absent', () => {
    expect(firstUnreadMention([readFact('mention', '@human 看这里')], 'human')).toBe('message:mention')
  })

  it('finds a reply to the Human without a body mention when the Host marks it direct', () => {
    expect(firstUnreadMention([readFact('reply', '收到，这就改', { direct: true })], 'human')).toBe('message:reply')
  })

  it('skips read and unrelated facts, and returns the first matching unread Message', () => {
    const facts = [
      readFact('read', '普通进展', { unread: false, direct: true }),
      readFact('quiet', '普通进展'),
      readFact('reply', '收到，这就改', { direct: true }),
      readFact('later', '@human 后面这条'),
    ]
    expect(firstUnreadMention(facts, 'human')).toBe('message:reply')
  })
})
