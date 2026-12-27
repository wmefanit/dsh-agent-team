/**
 * Hide credentials that providers sometimes echo in error messages before a
 * diagnostic is stored or shown. Keep the surrounding text so the first
 * sentence still explains the failure.
 */
const RULES: readonly (readonly [RegExp, string])[] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\b(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{8,}\b/gi, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]'],
  [/([A-Za-z0-9_]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|authorization))\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]'],
  [/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@'],
]

export function redactSensitiveText(text: string): string {
  let redacted = text
  for (const [pattern, replacement] of RULES) redacted = redacted.replace(pattern, replacement)
  return redacted
}
