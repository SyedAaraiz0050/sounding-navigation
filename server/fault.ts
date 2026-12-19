export class Fault extends Error {
  constructor(
    public code: string,
    public status = 422,
    public nextAction = 'edit',
    public after?: number,
  ) {
    super(code)
  }
}
export function requireThat(
  value: unknown,
  code = 'INVALID_REQUEST',
  status = 422,
  action = 'edit',
): asserts value {
  if (!value) throw new Fault(code, status, action)
}
