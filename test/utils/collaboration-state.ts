// The API's own checks of a collaboration state it is sent, as the asserts on CollaborationState make them.
export function stateViolations(body: Record<string, unknown>, field?: string) {
  return [
    ...(body.htmlHash === null || body.htmlHash === undefined ? [{ propertyPath: 'htmlHash', message: 'This value should not be null.' }] : String(body.htmlHash).length > 255 ? [{ propertyPath: 'htmlHash', message: 'This value is too long. It should have 255 characters or less.' }] : []),
    ...(!body.state ? [{ propertyPath: 'state', message: 'This value should not be blank.' }] : String(body.state).length > 8388608 ? [{ propertyPath: 'state', message: 'This value is too long.' }] : []),
    ...(field !== undefined && (!field || field.length > 255) ? [{ propertyPath: 'field', message: 'This value should not be blank.' }] : []),
  ]
}

export function invalidState(body: Record<string, unknown>, field?: string) {
  const violations = stateViolations(body, field)
  return violations.length ? Object.assign(new Error('422'), { response: { status: 422 }, data: { violations } }) : undefined
}
