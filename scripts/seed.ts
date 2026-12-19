import './env'
import { poolFor } from '../server/db'
import { seed } from '../server/knowledge'
import { corpus } from '../knowledge/sources'
const pool = poolFor(process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || '')
try {
  await seed(pool)
  console.log('Reviewed passages:', corpus.length)
} finally {
  await pool.end()
}
