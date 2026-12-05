import type { ODataEntity, ODataOperationOptions } from './model'

export interface ODataBoundActionDefaultValuesOptions extends ODataOperationOptions {
  /** Values already supplied by the app, its annotations, or the user; these are not replaced. */
  existingValues?: Record<string, unknown>
}

export interface ODataBoundActionDefaultValuesMetadata {
  actionName: string
  bindingParameterType: string
  defaultValuesFunction: string
  functionName: string
  functionParameters: Array<{ name: string, type: string, collection: boolean, enum: boolean }>
  returnProperties: string[]
}

interface SchemaInfo {
  element: Element
  namespace: string
  alias?: string
}

/** Find the Common.DefaultValuesFunction overload for a bound action. */
export function parseODataBoundActionDefaultValues(metadataXml: string, actionReference: string): ODataBoundActionDefaultValuesMetadata | undefined {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData action metadata discovery requires a DOMParser implementation.')

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return undefined
  const schemas: SchemaInfo[] = Array.from(document.getElementsByTagNameNS('*', 'Schema')).map(element => ({
    element,
    namespace: element.getAttribute('Namespace') ?? '',
    alias: element.getAttribute('Alias') ?? undefined,
  }))
  const requested = parseQualifiedName(actionReference)
  if (!requested.name)
    return undefined
  const signatureStart = actionReference.indexOf('(')
  const requestedParameterTypes = signatureStart < 0
    ? undefined
    : splitParameterTypes(actionReference.slice(signatureStart + 1, actionReference.lastIndexOf(')')))
  const actionCandidates = schemas
    .filter(schema => !requested.namespace || schema.namespace === requested.namespace || schema.alias === requested.namespace)
    .flatMap(schema => Array.from(schema.element.children)
      .filter(element => element.localName === 'Action'
        && element.getAttribute('Name') === requested.name
        && element.getAttribute('IsBound') === 'true')
      .filter((element) => {
        if (!requestedParameterTypes)
          return true
        const parameterTypes = Array.from(element.children)
          .filter(child => child.localName === 'Parameter')
          .map(parameter => canonicalType(parameter.getAttribute('Type') ?? '', schemas))
        return parameterTypes.length === requestedParameterTypes.length
          && parameterTypes.every((type, index) => type === canonicalType(requestedParameterTypes[index], schemas))
      })
      .map(element => ({ schema, element })))
  const actions = actionCandidates.filter(({ schema, element }) => {
    const actionParameters = Array.from(element.children).filter(child => child.localName === 'Parameter')
    const actionTargets = operationTargets(schema, element.getAttribute('Name') ?? '', actionParameters)
    const actionAnnotations = [
      ...Array.from(element.children).filter(child => child.localName === 'Annotation'),
      ...Array.from(document.getElementsByTagNameNS('*', 'Annotations'))
        .filter(block => actionTargets.includes(block.getAttribute('Target') ?? ''))
        .flatMap(block => Array.from(block.children).filter(child => child.localName === 'Annotation')),
    ]
    return actionAnnotations.some(annotation => (annotation.getAttribute('Term') ?? '').endsWith('.DefaultValuesFunction'))
  })

  if (actions.length === 0)
    return undefined
  if (actions.length > 1)
    throw new TypeError(`The bound action reference "${actionReference}" is ambiguous. Include its parameter signature.`)

  const { schema: actionSchema, element: action } = actions[0]
  const actionParameters = Array.from(action.children).filter(child => child.localName === 'Parameter')
  const bindingParameter = actionParameters[0]
  const bindingType = bindingParameter?.getAttribute('Type')
  if (!bindingParameter || !bindingType)
    throw new TypeError(`The bound action "${actionReference}" has no binding parameter in CSDL.`)

  const actionTargets = operationTargets(actionSchema, action.getAttribute('Name') ?? '', actionParameters)
  const actionAnnotations = [
    ...Array.from(action.children).filter(child => child.localName === 'Annotation'),
    ...Array.from(document.getElementsByTagNameNS('*', 'Annotations'))
      .filter(block => actionTargets.includes(block.getAttribute('Target') ?? ''))
      .flatMap(block => Array.from(block.children).filter(child => child.localName === 'Annotation')),
  ]
  const functionReference = actionAnnotations
    .find(annotation => (annotation.getAttribute('Term') ?? '').endsWith('.DefaultValuesFunction'))
    ?.getAttribute('String')
    ?.trim()
  if (!functionReference)
    return undefined

  const requestedFunction = parseQualifiedName(functionReference)
  if (!requestedFunction.name)
    throw new TypeError(`The DefaultValuesFunction reference "${functionReference}" is invalid.`)
  const functionSchemas = schemas.filter(schema => !requestedFunction.namespace
    || schema.namespace === requestedFunction.namespace
    || schema.alias === requestedFunction.namespace)
  const actionBindingType = canonicalType(bindingType, schemas)
  const matchingFunctions = functionSchemas.flatMap(schema => Array.from(schema.element.children)
    .filter(element => element.localName === 'Function'
      && element.getAttribute('Name') === requestedFunction.name
      && element.getAttribute('IsBound') === 'true')
    .map(element => ({ schema, element })))
    .filter(({ element }) => {
      const parameters = Array.from(element.children).filter(child => child.localName === 'Parameter')
      const functionBindingType = parameters[0]?.getAttribute('Type')
      if (!functionBindingType || canonicalType(functionBindingType, schemas) !== actionBindingType)
        return false
      return parameters.slice(1).every((parameter) => {
        const actionParameter = actionParameters.slice(1).find(candidate => candidate.getAttribute('Name') === parameter.getAttribute('Name'))
        return actionParameter
          && canonicalType(actionParameter.getAttribute('Type') ?? '', schemas) === canonicalType(parameter.getAttribute('Type') ?? '', schemas)
      })
    })

  if (matchingFunctions.length === 0)
    throw new TypeError(`No bound DefaultValuesFunction overload for "${functionReference}" matches action binding type "${bindingType}".`)
  if (matchingFunctions.length > 1)
    throw new TypeError(`The DefaultValuesFunction reference "${functionReference}" has multiple overloads for binding type "${bindingType}".`)

  const { schema: functionSchema, element: functionElement } = matchingFunctions[0]
  const functionParameters = Array.from(functionElement.children)
    .filter(child => child.localName === 'Parameter')
    .slice(1)
    .map((parameter) => {
      const typeReference = parameter.getAttribute('Type') ?? ''
      const collection = /^Collection\((.*)\)$/.exec(typeReference)
      return {
        name: parameter.getAttribute('Name') ?? '',
        type: canonicalType(collection?.[1] ?? typeReference, schemas),
        collection: Boolean(collection),
        enum: schemas.some(schema => Array.from(schema.element.children).some(type =>
          type.localName === 'EnumType'
          && `${schema.namespace}.${type.getAttribute('Name')}` === canonicalType(typeReference, schemas))),
      }
    })

  for (const parameter of functionParameters) {
    const actionParameter = actionParameters.slice(1).find(candidate => candidate.getAttribute('Name') === parameter.name)
    if (!actionParameter || canonicalType(actionParameter.getAttribute('Type') ?? '', schemas) !== canonicalType(parameter.type, schemas))
      throw new TypeError(`DefaultValuesFunction parameter "${parameter.name}" must match a non-binding action parameter by name and type.`)
    if (parameter.collection)
      throw new TypeError(`Collection-valued DefaultValuesFunction parameter "${parameter.name}" is not supported.`)
  }

  const returnType = Array.from(functionElement.children).find(child => child.localName === 'ReturnType')?.getAttribute('Type')
  if (!returnType || returnType.startsWith('Edm.') || /^Collection\(/.test(returnType))
    throw new TypeError(`DefaultValuesFunction "${functionReference}" must return a complex type.`)
  const canonicalReturnType = canonicalType(returnType, schemas)
  const returnTypeElement = schemas.flatMap(schema => Array.from(schema.element.children)
    .filter(type => type.localName === 'ComplexType'
      && `${schema.namespace}.${type.getAttribute('Name')}` === canonicalReturnType))[0]
  if (!returnTypeElement)
    throw new TypeError(`DefaultValuesFunction "${functionReference}" must return a declared complex type.`)
  const returnProperties = Array.from(returnTypeElement.children)
    .filter(child => child.localName === 'Property')
    .map(property => property.getAttribute('Name') ?? '')
    .filter(Boolean)

  return {
    actionName: `${actionSchema.namespace}.${action.getAttribute('Name')}`,
    bindingParameterType: actionBindingType,
    defaultValuesFunction: functionReference,
    functionName: `${functionSchema.namespace}.${functionElement.getAttribute('Name')}`,
    functionParameters,
    returnProperties,
  }
}

/** Encode action default-function arguments using SAPUI5's V4 Requestor literal rules. */
export function formatODataV4FunctionLiteral(value: unknown, type: string, isEnum = false): string {
  if (value === undefined)
    throw new TypeError('An OData V4 function argument cannot be undefined.')
  if (value === null)
    return 'null'

  switch (type) {
    case 'Edm.Binary': return `binary'${String(value)}'`
    case 'Edm.Boolean':
    case 'Edm.Byte':
    case 'Edm.Double':
    case 'Edm.Int16':
    case 'Edm.Int32':
    case 'Edm.SByte':
    case 'Edm.Single': return String(value)
    case 'Edm.Date':
    case 'Edm.DateTimeOffset':
    case 'Edm.Decimal':
    case 'Edm.Guid':
    case 'Edm.Int64':
    case 'Edm.TimeOfDay': return String(value)
    case 'Edm.Duration': return `duration'${String(value)}'`
    case 'Edm.String': return `'${String(value).replace(/'/g, '\'\'')}'`
    default:
      if (isEnum)
        return `${type}'${String(value)}'`
      throw new TypeError(`Unsupported OData V4 function argument type "${type}".`)
  }
}

export function mergeODataActionDefaultValues(results: ODataEntity[], existingValues: Record<string, unknown> = {}): ODataEntity {
  if (results.length === 0)
    return {}
  const first = results[0]
  return Object.fromEntries(Object.entries(first).filter(([name, value]) => {
    if (Object.hasOwn(existingValues, name))
      return false
    return results.slice(1).every(result => Object.hasOwn(result, name) && JSON.stringify(result[name]) === JSON.stringify(value))
  }))
}

function operationTargets(schema: SchemaInfo, name: string, parameters: Element[]): string[] {
  const types = parameters.map(parameter => parameter.getAttribute('Type') ?? '')
  return [
    `${schema.namespace}.${name}(${types.join(',')})`,
    ...(schema.alias ? [`${schema.alias}.${name}(${types.join(',')})`] : []),
    `${name}(${types.join(',')})`,
  ]
}

function parseQualifiedName(reference: string): { namespace?: string, name?: string } {
  const signatureIndex = reference.indexOf('(')
  const qualifiedName = (signatureIndex < 0 ? reference : reference.slice(0, signatureIndex)).trim()
  const dotIndex = qualifiedName.lastIndexOf('.')
  return dotIndex < 0
    ? { name: qualifiedName }
    : { namespace: qualifiedName.slice(0, dotIndex), name: qualifiedName.slice(dotIndex + 1) }
}

function canonicalType(type: string, schemas: SchemaInfo[]): string {
  const collection = /^Collection\((.*)\)$/.exec(type)
  if (collection)
    return `Collection(${canonicalType(collection[1], schemas)})`
  const dotIndex = type.indexOf('.')
  if (dotIndex < 0)
    return type
  const prefix = type.slice(0, dotIndex)
  const schema = schemas.find(candidate => candidate.alias === prefix)
  return schema ? `${schema.namespace}${type.slice(dotIndex)}` : type
}

function splitParameterTypes(signature: string): string[] {
  const types: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < signature.length; index++) {
    if (signature[index] === '(') {
      depth++
    }
    else if (signature[index] === ')') {
      depth--
    }
    else if (signature[index] === ',' && depth === 0) {
      types.push(signature.slice(start, index).trim())
      start = index + 1
    }
  }
  const last = signature.slice(start).trim()
  if (last)
    types.push(last)
  return types
}
