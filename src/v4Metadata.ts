/** Map an OData V4 data path to its OpenUI5 metadata-model path. */
export function getODataV4MetaPath(path: string): string {
  const stripContextSegments = (dataPath: string) => dataPath.replace(/\([^/]*|\/-?\d+/g, '')
  if (path.startsWith('/'))
    return stripContextSegments(path)
  const relativePath = path.startsWith('(') ? path : `/${path}`
  return stripContextSegments(relativePath).slice(1)
}

/** Resolve the qualified CSDL entity-container name exposed as $EntityContainer. */
export function parseODataV4EntityContainerName(metadataXml: string): string | undefined {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData entity-container discovery requires a DOMParser implementation.')

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return undefined

  for (const container of Array.from(document.getElementsByTagNameNS('*', 'EntityContainer'))) {
    const schema = container.parentElement
    const name = container.getAttribute('Name')
    const namespace = schema?.getAttribute('Namespace')
    if (schema?.localName === 'Schema' && name)
      return namespace ? `${namespace}.${name}` : name
  }

  return undefined
}

interface NavigationMetadata {
  partner?: string
  collection: boolean
}

interface PropertyMetadata {
  type?: string
  collection: boolean
  navigation?: NavigationMetadata
}

interface StructuredTypeMetadata {
  baseType?: string
  properties: Map<string, PropertyMetadata>
}

interface BoundOperationMetadata {
  bindingParameter?: {
    name: string
    type?: string
    collection: boolean
  }
}

interface PathSegmentMetadata {
  navigation?: NavigationMetadata
  boundOperations?: BoundOperationMetadata[]
}

function resolveTypeName(typeName: string | undefined, aliases: Map<string, string>): string | undefined {
  if (!typeName)
    return undefined
  const collection = typeName.match(/^Collection\((.*)\)$/)
  const name = collection?.[1] ?? typeName
  const separator = name.lastIndexOf('.')
  if (separator < 0)
    return name
  const namespace = name.slice(0, separator)
  return `${aliases.get(namespace) ?? namespace}.${name.slice(separator + 1)}`
}

function pathSegments(path: string): string[] {
  return path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
}

function segmentName(segment: string): string {
  const predicateIndex = segment.indexOf('(')
  return predicateIndex >= 0 && segment.endsWith(')') ? segment.slice(0, predicateIndex) : segment
}

function resolveQualifiedName(name: string, aliases: Map<string, string>): string {
  const separator = name.lastIndexOf('.')
  if (separator < 0)
    return name
  const namespace = name.slice(0, separator)
  return `${aliases.get(namespace) ?? namespace}.${name.slice(separator + 1)}`
}

function isNumericSegment(segment: string): boolean {
  return /^-?\d+$/.test(segment)
}

/** Return OpenUI5-style metadata-path reductions for navigation partners and bound-operation parameters. */
export function getODataV4PathReductions(metadataXml: string, path: string, basePath: string): string[] {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData path reduction requires a DOMParser implementation.')

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return [path]

  const aliases = new Map<string, string>()
  const structuredTypes = new Map<string, StructuredTypeMetadata>()
  const entitySets = new Map<string, string>()
  const boundOperations = new Map<string, BoundOperationMetadata[]>()
  const schemas = Array.from(document.getElementsByTagNameNS('*', 'Schema'))

  for (const schema of schemas) {
    const namespace = schema.getAttribute('Namespace')
    const alias = schema.getAttribute('Alias')
    if (namespace && alias)
      aliases.set(alias, namespace)
  }

  for (const schema of schemas) {
    const namespace = schema.getAttribute('Namespace')
    const alias = schema.getAttribute('Alias')
    for (const type of Array.from(schema.children).filter(child => child.localName === 'EntityType' || child.localName === 'ComplexType')) {
      const shortName = type.getAttribute('Name')
      if (!shortName)
        continue
      const fullName = namespace ? `${namespace}.${shortName}` : shortName
      const properties = new Map<string, PropertyMetadata>()
      for (const child of Array.from(type.children)) {
        if (child.localName !== 'Property' && child.localName !== 'NavigationProperty')
          continue
        const name = child.getAttribute('Name')
        if (!name)
          continue
        const propertyType = child.getAttribute('Type') ?? undefined
        const collection = Boolean(propertyType?.startsWith('Collection('))
        const isNavigation = child.localName === 'NavigationProperty'
        properties.set(name, {
          type: resolveTypeName(propertyType, aliases),
          collection,
          navigation: isNavigation
            ? { partner: child.getAttribute('Partner') ?? undefined, collection }
            : undefined,
        })
      }
      structuredTypes.set(fullName, {
        baseType: resolveTypeName(type.getAttribute('BaseType') ?? undefined, aliases),
        properties,
      })
      if (alias)
        structuredTypes.set(`${alias}.${shortName}`, structuredTypes.get(fullName)!)
    }

    for (const operation of Array.from(schema.children).filter(child => child.localName === 'Action' || child.localName === 'Function')) {
      const name = operation.getAttribute('Name')
      if (!name || operation.getAttribute('IsBound') !== 'true')
        continue
      const parameters = Array.from(operation.children).filter(child => child.localName === 'Parameter')
      const bindingParameter = parameters[0]
      const bindingParameterName = bindingParameter?.getAttribute('Name')
      const key = namespace ? `${namespace}.${name}` : name
      if (!bindingParameter || !bindingParameterName)
        continue
      const metadata: BoundOperationMetadata = {
        bindingParameter: {
          name: bindingParameterName,
          type: resolveTypeName(bindingParameter.getAttribute('Type') ?? undefined, aliases),
          collection: (bindingParameter.getAttribute('Type') ?? '').startsWith('Collection('),
        },
      }
      const overloads = [...(boundOperations.get(key) ?? []), metadata]
      boundOperations.set(key, overloads)
      if (alias)
        boundOperations.set(`${alias}.${name}`, overloads)
    }

    for (const container of Array.from(schema.children).filter(child => child.localName === 'EntityContainer')) {
      for (const entitySet of Array.from(container.children).filter(child => child.localName === 'EntitySet')) {
        const name = entitySet.getAttribute('Name')
        const type = resolveTypeName(entitySet.getAttribute('EntityType') ?? undefined, aliases)
        if (name && type)
          entitySets.set(name, type)
      }
    }
  }

  const getProperty = (typeName: string | undefined, name: string): PropertyMetadata | undefined => {
    let type = typeName
    const visited = new Set<string>()
    while (type && !visited.has(type)) {
      visited.add(type)
      const metadata = structuredTypes.get(type)
      const property = metadata?.properties.get(name)
      if (property)
        return property
      type = metadata?.baseType
    }
    return undefined
  }

  const isCompatibleBindingType = (receiverType: string | undefined, bindingType: string | undefined): boolean => {
    let type = receiverType
    const visited = new Set<string>()
    while (type && !visited.has(type)) {
      if (type === bindingType)
        return true
      visited.add(type)
      type = structuredTypes.get(type)?.baseType
    }
    return false
  }

  const getPathMetadata = (segments: string[]): PathSegmentMetadata[] => {
    const result: PathSegmentMetadata[] = []
    let currentType = entitySets.get(segmentName(segments[0] ?? ''))
    let operationBindingParameter: BoundOperationMetadata['bindingParameter']
    for (const [index, segment] of segments.entries()) {
      const name = segmentName(segment)
      if (index === 0 || isNumericSegment(name) || name.startsWith('@')) {
        result.push({})
        continue
      }
      if (name === '$Parameter') {
        operationBindingParameter = result[index - 1]?.boundOperations?.length === 1
          ? result[index - 1]?.boundOperations?.[0]?.bindingParameter
          : undefined
        result.push({})
        continue
      }
      if (operationBindingParameter) {
        if (name === operationBindingParameter.name)
          currentType = operationBindingParameter.type
        operationBindingParameter = undefined
        result.push({})
        continue
      }
      if (name.startsWith('#')) {
        result.push({})
        currentType = resolveTypeName(name.slice(1), aliases)
        continue
      }
      const operationOverloads = boundOperations.get(resolveQualifiedName(name, aliases))
      if (operationOverloads) {
        result.push({
          boundOperations: operationOverloads.filter((operation) => {
            const parameter = operation.bindingParameter
            return parameter && isCompatibleBindingType(currentType, parameter.type)
          }),
        })
        continue
      }
      const property = getProperty(currentType, name)
      result.push({ navigation: property?.navigation })
      currentType = property?.type
    }
    return result
  }

  const originalSegments = pathSegments(path)
  const baseDepth = pathSegments(basePath).length
  if (originalSegments.length <= baseDepth)
    return [path]

  const reductions = new Set<string>([path])
  const pending = [originalSegments]
  while (pending.length) {
    const segments = pending.pop()!
    const metadata = getPathMetadata(segments)
    for (let index = baseDepth; index < segments.length - 1; index++) {
      const first = metadata[index]
      const partner = first?.navigation
      if (partner?.partner) {
        const partnerIndex = isNumericSegment(segmentName(segments[index + 1]!)) ? index + 2 : index + 1
        const second = metadata[partnerIndex]?.navigation
        if (partnerIndex < segments.length && second && !second.collection
          && segmentName(segments[partnerIndex]!) === partner.partner
          && second.partner === segmentName(segments[index]!)) {
          const reduced = [...segments]
          reduced.splice(index, partnerIndex - index + 1)
          const reducedPath = `${path.startsWith('/') ? '/' : ''}${reduced.join('/')}`
          if (!reductions.has(reducedPath)) {
            reductions.add(reducedPath)
            pending.push(reduced)
          }
        }
      }

      const parameter = first?.boundOperations?.length === 1 ? first.boundOperations[0]?.bindingParameter : undefined
      if (parameter && segments[index + 1] === '$Parameter' && segments[index + 2] === parameter.name) {
        const reduced = [...segments]
        reduced.splice(index, 3)
        const reducedPath = `${path.startsWith('/') ? '/' : ''}${reduced.join('/')}`
        if (!reductions.has(reducedPath)) {
          reductions.add(reducedPath)
          pending.push(reduced)
        }
      }
    }
  }

  return [...reductions]
}
