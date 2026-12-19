import './env'
import { migrate, poolFor } from '../server/db'
const pool = poolFor(process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || '')
try {
  await migrate(pool)
  console.log('Schema up to date')
} finally {
  await pool.end()
}
