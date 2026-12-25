// The API's own checks of a collaboration state it is sent, as the asserts on CollaborationState and CurrentResourceVersion make them.
export function stateViolations(body: Record<string, unknown>, field?: string) {
  return [
    ...(body.htmlHash === null || body.htmlHash === undefined ? [{ propertyPath: 'htmlHash', message: 'This value should not be null.' }] : String(body.htmlHash).length > 255 ? [{ propertyPath: 'htmlHash', message: 'This value is too long. It should have 255 characters or less.' }] : []),
    ...(!body.state ? [{ propertyPath: 'state', message: 'This value should not be blank.' }] : String(body.state).length > 8388608 ? [{ propertyPath: 'state', message: 'This value is too long.' }] : []),
    ...(field !== undefined && (!field || field.length > 255) ? [{ propertyPath: 'field', message: 'This value should not be blank.' }] : []),
  ]
}

export function forVersionViolations(forVersion: unknown, current: number, stored?: number | null) {
  if (forVersion === null || forVersion === undefined) {
    return [{ propertyPath: 'forVersion', message: 'This value should not be null.' }]
  }
  return forVersion === current || forVersion === stored ? [] : [{ propertyPath: 'forVersion', message: `This state is for version ${forVersion}, but the resource is at version ${current}.` }]
}
