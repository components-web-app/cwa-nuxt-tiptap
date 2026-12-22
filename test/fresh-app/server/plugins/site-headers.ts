export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('cwa:collaboration:request', ({ host, headers }) => {
    headers['x-site'] = host
  })
  nitroApp.hooks.hook('cwa:collaboration:request', ({ headers }) => {
    // @ts-expect-error a header is a string
    const site: number = headers['x-site']
    return void site
  })
  // @ts-expect-error a request names its host, not its site
  nitroApp.hooks.hook('cwa:collaboration:request', ({ site }) => site)
})
