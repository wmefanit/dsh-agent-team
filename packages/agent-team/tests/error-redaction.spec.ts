import { describe, expect, it } from 'vitest'
import { redactSensitiveText } from '../src/redaction.ts'

describe('diagnostic redaction', () => {
  it('redacts bearer tokens and provider keys without losing the failure context', () => {
    const redacted = redactSensitiveText('gateway 503: Authorization: Bearer sk-proj-abc123456789 rejected')
    expect(redacted).toContain('gateway 503')
    expect(redacted).not.toContain('sk-proj')
    expect(redacted).not.toContain('abc123456789')
  })

  it('redacts api key, token, password and secret assignments', () => {
    const redacted = redactSensitiveText('provider failed: OPENAI_API_KEY=sk-live-secret123456 token: tok_abcdef123456 password="hunter2"')
    expect(redacted).toContain('provider failed')
    expect(redacted).not.toContain('sk-live-secret123456')
    expect(redacted).not.toContain('tok_abcdef123456')
    expect(redacted).not.toContain('hunter2')
  })

  it('redacts credentials embedded in URLs', () => {
    const redacted = redactSensitiveText('connect https://user:topsecret@gateway.example/v1 failed')
    expect(redacted).toBe('connect https://[redacted]@gateway.example/v1 failed')
  })
})
