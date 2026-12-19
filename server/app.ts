import express from 'express'
import { security, failure, type Config } from './security'
import { journeys, type ParkingProof } from './journeys'
import type { Maps } from './maps'
import { Fault } from './fault'
import { answer } from './knowledge'
import { voice, type Talker } from './voice'
import { evaluation } from './evaluation'
import { agent, type Agent } from './agent'

export function application(
  c: Config,
  maps: Maps,
  parking: ParkingProof = async (p) => (await answer(c.pool, p, 'accessible parking')).claims.length > 0,
  ai?: Agent,
  realtime?: Talker,
) {
  const app = express()
  // Signed place details for ten points can exceed the small login envelope.
  app.use(
    ['/api/v1/drafts', '/api/v1/trips', '/api/v1/places', '/api/v1/interpret'],
    express.json({ limit: '128kb', strict: true, inflate: false }),
  )
  const small = express.json({ limit: '16kb', strict: true, inflate: false })
  app.use((req, res, next) => (req.path === '/api/v1/voice' ? next() : small(req, res, next)))
  security(app, c)
  evaluation(app)
  agent(app, c, ai)
  voice(app, c, ai, realtime)
  journeys(app, c, maps, parking, ai)
  app.use(() => {
    throw new Fault('NOT_FOUND', 404)
  })
  app.use(failure)
  return app
}
