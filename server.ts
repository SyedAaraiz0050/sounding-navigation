import express from 'express'
import { runtime } from './server/runtime'
const service = express()
service.disable('x-powered-by')
service.disable('etag')
// The Express entry point owns "/" before platform rewrites run. The builder
// embeds only the exact public shell with its fingerprinted asset paths.
declare const __SOUNDING_HTML__: string
if (typeof __SOUNDING_HTML__ === 'string') {
  service.get('/', (_req, res) =>
    res.set('Cache-Control', 'public, max-age=0, must-revalidate').type('html').send(__SOUNDING_HTML__),
  )
}
let backend: ReturnType<typeof runtime> | undefined
service.use((req, res, next) => {
  try {
    backend ??= runtime()
  } catch {
    res
      .status(503)
      .set('Cache-Control', 'no-store')
      .json({ code: 'CONFIG_REQUIRED', nextAction: 'retry' })
    return
  }
  backend.app(req, res, next)
})
export default service
