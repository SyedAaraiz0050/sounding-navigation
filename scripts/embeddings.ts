import './env'
import { poolFor } from '../server/db'
import { Inference, safeError, settings } from '../server/openai'
import { corpus } from '../knowledge/sources'
import { digest } from '../server/knowledge'
import { embedding } from '../server/money'
import { requireThat } from '../server/fault'
const env = process.env
requireThat(!env.CI && !env.VERCEL && env.PERMIT_DEVELOPMENT === 'yes', 'MANUAL_ONLY')
const pool = poolFor(env.DATABASE_URL ?? '')
try {
  const client = new Inference(pool, settings(env))
  requireThat((await client.check()).includes(embedding), 'MODEL_ACCESS')
  for (const u of corpus) {
    const text = u.topic + ' ' + u.qualifier + ' ' + u.summary
    requireThat(Buffer.byteLength(text) <= 128, 'SIZE')
    const current = (
      await pool.query('select content_hash, embedding_model from passages where id=$1', [u.id])
    ).rows[0]
    requireThat(current?.content_hash === digest(u), 'SEED_FIRST')
    if (current.embedding_model === embedding) continue
    const vector = await client.embed(text, 'development', undefined, 'ingest-' + digest(u))
    await pool.query(
      'update passages set embedding=$1,embedding_model=$2 where id=$3 and content_hash=$4',
      [vector, embedding, u.id, digest(u)],
    )
  }
  console.log('Embeddings complete', corpus.length)
} catch (e) {
  console.log('Stopped', safeError(e))
  process.exitCode = 1
} finally {
  console.table((await pool.query('select bucket,held,settled from budgets order by bucket')).rows)
  await pool.end()
}
