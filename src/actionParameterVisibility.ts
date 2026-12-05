export const visibilityOperatorArity = { If: 3, And: 2, Or: 2, Not: 1, Eq: 2, Ne: 2 } as const

export type ODataActionParameterVisibilityExpression = string | number | boolean | null
  | { $Path: string }
  | { operator: keyof typeof visibilityOperatorArity, operands: readonly ODataActionParameterVisibilityExpression[] }

export function evaluateVisibilityExpression(
  expression: ODataActionParameterVisibilityExpression | undefined,
  readPath: (path: string) => unknown,
): unknown {
  if (expression === null || typeof expression !== 'object')
    return expression
  if ('$Path' in expression)
    return readPath(expression.$Path)

  const { operator, operands } = expression
  const first = evaluateVisibilityExpression(operands[0], readPath)
  if (operator === 'If')
    return typeof first === 'boolean' ? evaluateVisibilityExpression(operands[first ? 1 : 2], readPath) : undefined
  if (operator === 'Not')
    return typeof first === 'boolean' ? !first : undefined
  if ((operator === 'And' && first === false) || (operator === 'Or' && first === true))
    return first

  const second = evaluateVisibilityExpression(operands[1], readPath)
  if (operator === 'And' || operator === 'Or') {
    if ((operator === 'And' && second === false) || (operator === 'Or' && second === true))
      return second
    return typeof first === 'boolean' && typeof second === 'boolean' ? second : undefined
  }
  if (first === undefined || second === undefined)
    return undefined
  return operator === 'Eq' ? first === second : first !== second
}
