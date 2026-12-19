import './env'
import { poolFor } from '../server/db'
import { Inference, settings, safeError, type Decision } from '../server/openai'
import { candidates, embedding } from '../server/money'
import { promptHash, validateProposal } from '../server/contract'
import { inputStop } from '../domain/trip'
import { requireThat } from '../server/fault'
const env = process.env
requireThat(!env.CI && !env.VERCEL && env.PERMIT_DEVELOPMENT === 'yes', 'MANUAL_ONLY')
const pool = poolFor(env.DATABASE_URL ?? '')
try {
  const client = new Inference(pool, settings(env))
  const list = await client.check()
  requireThat(list.length === 5, 'MODEL_ACCESS')
  console.log('Verified project and availability', list.length, 'models including', embedding)
  const decision: Decision = {
    kind: 'trip',
    input: {
      text: 'Take me to the mall and stop for gas. I need accessible parking at the mall. Which entrance is near a lift?',
      hasOrigin: true,
    },
  }
  for (const model of candidates) {
    if (!process.argv.includes('--contract')) {
      console.log(model, 'input', await client.count(model, decision))
      continue
    }
    const key = 'dev-contract-' + promptHash + '-' + model
    if ((await pool.query('select key from reservations where key=$1', [key])).rowCount) {
      console.log(model, 'previously reserved')
      continue
    }
    const result = await client.call(model, decision, { bucket: 'development', key })
    const { output, requestId: _, ...meta } = result
    let approved = false
    try {
      approved = !!validateProposal(
        output,
        decision.input,
        inputStop('start', 'Public origin'),
        Date.now(),
      ).plan
    } catch (e) {
      console.log('Decision rejected', safeError(e))
    }
    console.log({ ...meta, approved })
    if (!approved) console.log('Use manual entry until this candidate passes the contract.')
  }
} catch (e) {
  console.log('Stopped', safeError(e))
  process.exitCode = 1
} finally {
  console.table((await pool.query('select bucket,held,settled from budgets order by bucket')).rows)
  await pool.end()
}
