import { expect, it } from 'vitest'
import { inputStop } from '../domain/trip'
import { deadline, proposal, validateProposal, type Proposal } from '../server/contract'
import { parseUsage } from '../server/openai'
const start = inputStop('start', 'Origin')
const clock = Date.parse('2026-12-18T18:00:00Z')
const text = 'Take me to the mall and stop for gas. Arrive in 45 minutes.'
const input = { text, hasOrigin: true }
const gas: Proposal = {
  intent: 'plan',
  destination: 'mall',
  stops: [{ slot: 's1', after: 'start', phrase: 'gas', kind: 'fuel', minutes: null }],
  requirements: [],
  deadline: 'in 45 minutes',
  request: ['geocode_place', 'search_nearby_places', 'estimate_stop_duration', 'compute_route'],
  clarify: 'destination',
}
it('asks which mall and anchors a relative deadline exactly once', () => {
  const v = validateProposal(gas, input, start, clock)
  expect(v.clarify).toBe('destination')
  expect(v.plan?.deadline).toBe(clock + 45 * 60000)
  const change: Proposal = {
    ...gas,
    intent: 'amend',
    destination: null,
    stops: [{ slot: 's2', after: 's1', kind: 'pharmacy', phrase: 'pharmacy', minutes: null }],
    deadline: null,
    clarify: null,
  }
  const amend = { text: 'Add a pharmacy after the gas station. Keep the deadline.', hasOrigin: true }
  const result = validateProposal(change, amend, start, clock + 60000, v.plan!)
  expect(result.plan?.stops.map((s) => s.kind)).toEqual(['venue', 'fuel', 'pharmacy', 'venue'])
  expect(result.plan?.deadline).toBe(v.plan!.deadline)
  expect(() =>
    validateProposal(
      { ...change, stops: [{ ...change.stops[0], after: 'start' }] },
      amend,
      start,
      clock + 60000,
      v.plan!,
    ),
  ).toThrow()
})
it('rejects fabricated facts, references, unknown tools, missing constraints and arithmetic', () => {
  expect(proposal.safeParse({ ...gas, coordinates: [0, 0] }).success).toBe(false)
  for (const v of [
    { destination: 'Imaginary Shopping Centre' },
    { request: ['save_trip'] },
    { deadline: null },
    { stops: [] },
    { stops: [{ ...gas.stops[0], after: 's3' }] },
  ]) {
    expect(() => validateProposal({ ...gas, ...v }, input, start, clock)).toThrow()
  }
  expect(() =>
    validateProposal(gas, { ...input, text: text + ' I require accessible parking.' }, start, clock),
  ).toThrow()
})
it('requires a future unambiguous day and time and supports before vs by', () => {
  expect(deadline('before 4:30 pm', 'before 4:30 pm', clock)).toEqual({
    strict: true,
    deadline: Date.parse('2026-12-18T20:00:00Z'),
  })
  expect(() => deadline('by 4:30', 'by 4:30', clock)).toThrow()
  expect(() => deadline('by 9 am', 'by 9 am', clock)).toThrow()
})
it('invalid accounting cannot be settled as zero', () => {
  expect(() =>
    parseUsage({ input_tokens: 50, output_tokens: 8, input_tokens_details: { cached_tokens: 0 } }),
  ).toThrow()
})
