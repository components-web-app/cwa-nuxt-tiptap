// The address a connection is counted under: the last one in the proxy's chain, which the visitor cannot choose.
export function visitorAddress({ request }: { request: Request }) {
  const chain = request.headers.get('x-forwarded-for')
  return chain?.split(',').at(-1)?.trim() || request.headers.get('x-real-ip')?.trim() || undefined
}
