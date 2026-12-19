import { expect, it } from 'vitest'
import { inputStop, type Plan } from '../domain/trip'
import { verifyContext } from '../server/context-checks'
import { deadline } from '../server/contract'

const base = (): Plan => ({
  deadline: null,
  strict: false,
  stops: [
    inputStop('start', 'Origin'),
    inputStop('s1', 'gas', 'fuel'),
    inputStop('s2', 'coffee shop', 'coffee'),
    inputStop('end', 'mall'),
  ],
})
it('distinguishes a parking constraint on the café from one at the destination', () => {
  const text = 'I need a quiet coffee shop with accessible parking before my destination East Hall.'
  const p = base()
  p.stops[2]!.quiet = 'preferred'
  p.stops[3]!.parking = 'required'
  expect(() => verifyContext(text, p)).toThrow('WRONG_TARGET')
  p.stops[2]!.parking = 'required'
  p.stops[3]!.parking = 'none'
  expect(() => verifyContext(text, p)).not.toThrow()
  p.stops[2]!.quiet = 'required'
  expect(() => verifyContext(text, p)).toThrow('WRONG_TARGET')
  expect(() => verifyContext('The coffee shop must be quiet.', p)).not.toThrow()
})
it('guards independently scoped hard requirements even in requests containing a soft preference', () => {
  const input = 'I prefer coffee but need accessible parking at the mall.'
  const p = base()
  p.stops[2]!.parking = 'required'
  expect(() => verifyContext(input, p)).toThrow('WRONG_TARGET')
  p.stops[2]!.parking = 'none'
  p.stops[3]!.parking = 'required'
  expect(() => verifyContext(input, p)).not.toThrow()
  expect(() =>
    verifyContext(
      'Take me to the mall and stop for gas. I need accessible parking at the mall. Which entrance is near a lift?',
      p,
    ),
  ).not.toThrow()
  expect(() => verifyContext('Accessible parking at the pharmacy.', p)).toThrow('WRONG_TARGET')
})
it('catches order errors when an addition references an existing stop', () => {
  const p = base(),
    q = base()
  q.stops.splice(1, 0, inputStop('s3', 'drugstore', 'pharmacy'))
  expect(() => verifyContext('Get coffee then fuel on the way to the mall.', p)).toThrow('STOP_ORDER')
  expect(() => verifyContext('Add a drugstore after coffee.', q, p)).toThrow('STOP_ORDER')
  expect(() => verifyContext('Add a drugstore before fuel.', q, p)).not.toThrow()
})
it('does not read a street number as an arrival time', () => {
  expect(deadline('Meet at 48 Kenmount Road', null, 0)).toEqual({ deadline: null, strict: false })
  expect(() => deadline('Arrive at 4', null, 0)).toThrow()
})
