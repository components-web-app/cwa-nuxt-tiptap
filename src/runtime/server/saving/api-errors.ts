// Reads the status of a request the API refused, and what it found invalid in a 422, or the reason it gave for a refusal with none.
const CONFLICTS = ['component', 'pageData']

export function statusOf(error: unknown) {
  return (error as { status?: number, response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status
}

export function invalidReason(error: unknown) {
  const data = (error as { data?: { violations?: [], reason?: unknown } }).data
  const violations: { propertyPath?: string, message?: string }[] = data?.violations ?? []
  if (!violations.length && typeof data?.reason === 'string') {
    return data.reason
  }
  return violations.filter(({ propertyPath }) => !CONFLICTS.includes(propertyPath ?? '')).map(({ propertyPath, message }) => `${propertyPath}: ${message}`).join('; ')
}
