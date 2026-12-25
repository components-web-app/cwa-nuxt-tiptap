// Reads the status of a request the API refused, and what it found invalid in a 422.
const CONFLICTS = ['component', 'pageData']

export function statusOf(error: unknown) {
  return (error as { status?: number, response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status
}

export function invalidReason(error: unknown) {
  const violations: { propertyPath?: string, message?: string }[] = (error as { data?: { violations?: [] } }).data?.violations ?? []
  return violations.filter(({ propertyPath }) => !CONFLICTS.includes(propertyPath ?? '')).map(({ propertyPath, message }) => `${propertyPath}: ${message}`).join('; ')
}
