import { expect, it } from 'vitest'
import { verifiedPool } from '../server/runtime'

// This fixture is a reserved example. No connection or name resolution occurs.
const fixture =
  'postgresql://sounding_app:fictional@ep-example-pooler.us-east-1.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require'
it('requires the dedicated hosted role, pooled endpoint and verified TLS', () => {
  expect(verifiedPool(fixture)).toBe(true)
  const invalid = [
    '',
    'unparseable',
    fixture.replace('sounding_app', 'neondb_owner'),
    fixture.replace('-pooler', ''),
    fixture.replace('.neon.tech', '.neon.tech.example.org'),
    fixture.replace('verify-full', 'require'),
    fixture.replace('require', 'disable'),
    fixture.replace('fictional', ''),
    fixture.replace('neondb', 'other'),
    fixture + '&ssl=false',
    fixture + '&sslmode=disable',
    fixture + '&options=debug',
  ]
  for (const input of invalid) expect(verifiedPool(input)).toBe(false)
})
