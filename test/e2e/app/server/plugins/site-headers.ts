export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('cwa:collaboration:request', ({ host, headers }) => {
    headers['x-site'] = host
  })
})
