import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
if (!process.env.TEST_DATABASE_URL && existsSync('.env')) {
  const testUrl = parseEnv(readFileSync('.env', 'utf8')).TEST_DATABASE_URL
  if (testUrl) process.env.TEST_DATABASE_URL = testUrl
}
if (process.env.CI && !process.env.TEST_DATABASE_URL)
  throw Error('CI requires an isolated local PostgreSQL service')
