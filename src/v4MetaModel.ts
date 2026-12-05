import type { ODataActionParameterVisibilityExpression } from './actionParameterVisibility'
import type { ODataV4TypeConstraints, ODataV4TypeFormatOptions } from './v4Types'
import { visibilityOperatorArity } from './actionParameterVisibility'
import { getODataV4MetaPath } from './v4Metadata'
import { createODataV4PropertyType, ODataV4EdmType } from './v4Types'

type MetadataNode = Record<string, unknown>
type MetadataScope = MetadataNode & {
  $Annotations: Record<string, MetadataNode>
  $EntityContainer?: string
  $Reference?: Record<string, MetadataNode>
}

export interface ODataV4AnnotationDocument {
  readonly uri: string
  readonly url: string
  readonly xml: string
}

interface ReferencedSchema {
  namespace: string
  url: string
  localNamespaces: readonly string[]
}

interface ParsedReferenceMetadata {
  schemas: ReferencedSchema[]
  includesAnnotations: boolean
}

const referenceMetadataByScope = new WeakMap<MetadataScope, ParsedReferenceMetadata>()

function addReferenceMetadata(
  document: Document,
  baseUrl: string | undefined,
  aliases: Map<string, string>,
): { references: Record<string, MetadataNode>, metadata: ParsedReferenceMetadata } {
  const references: Record<string, MetadataNode> = {}
  const metadata: ParsedReferenceMetadata = { schemas: [], includesAnnotations: false }
  const localNamespaces = Array.from(document.getElementsByTagNameNS('*', 'Schema'))
    .map(schema => schema.getAttribute('Namespace'))
    .filter((namespace): namespace is string => Boolean(namespace))
  for (const reference of Array.from(document.getElementsByTagNameNS('*', 'Reference'))) {
    const uri = reference.getAttribute('Uri')
    if (!uri)
      continue
    const includeElements = Array.from(reference.children).filter(child => child.localName === 'Include')
    const includes: Record<string, string> = {}
    for (const [index, include] of includeElements.entries()) {
      const namespace = include.getAttribute('Namespace')
      if (!namespace)
        continue
      includes[String(index)] = namespace
      const alias = include.getAttribute('Alias')
      if (alias)
        aliases.set(alias, namespace)
      if (baseUrl)
        metadata.schemas.push({ namespace, url: new URL(uri, baseUrl).href, localNamespaces })
    }
    const referenceNode: MetadataNode = { $Include: includes }
    if (Array.from(reference.children).some(child => child.localName === 'IncludeAnnotations')) {
      metadata.includesAnnotations = true
      referenceNode.$IncludeAnnotations = true
    }
    references[uri] = referenceNode
  }
  return { references, metadata }
}

const validationMinimum = '@Org.OData.Validation.V1.Minimum'
const validationMaximum = '@Org.OData.Validation.V1.Maximum'
const validationExclusive = '@Org.OData.Validation.V1.Exclusive'
const digitSequence = '@com.sap.vocabularies.Common.v1.IsDigitSequence'

function literalAnnotationValue(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return value
  const annotation = value as MetadataNode
  for (const key of ['$Decimal', '$Int', '$Int64', '$String', '$Bool']) {
    if (Object.hasOwn(annotation, key))
      return annotation[key]
  }
  return value
}

function facetValue(nodes: MetadataNode[], name: string): unknown {
  for (let index = nodes.length - 1; index >= 0; index--) {
    const value = nodes[index]?.[name]
    if (value !== undefined)
      return value
  }
  return undefined
}

function annotationValue(nodes: MetadataNode[], name: string): unknown {
  for (let index = nodes.length - 1; index >= 0; index--) {
    const value = nodes[index]?.[name]
    if (value !== undefined)
      return literalAnnotationValue(value)
  }
  return undefined
}

function propertyTypeConstraints(nodes: MetadataNode[], edmType: string): ODataV4TypeConstraints | undefined {
  const constraints: ODataV4TypeConstraints = {}
  if (facetValue(nodes, '$Nullable') === false)
    constraints.nullable = false

  if (edmType === 'Edm.String') {
    const maxLength = facetValue(nodes, '$MaxLength')
    if (typeof maxLength === 'number' && Number.isFinite(maxLength))
      constraints.maxLength = maxLength
    const isDigitSequence = annotationValue(nodes, digitSequence)
    if (typeof isDigitSequence === 'boolean')
      constraints.isDigitSequence = isDigitSequence
  }

  if (edmType === 'Edm.Decimal' || edmType === 'Edm.DateTimeOffset' || edmType === 'Edm.TimeOfDay') {
    const precision = facetValue(nodes, '$Precision')
    if (typeof precision === 'number' || typeof precision === 'string')
      constraints.precision = precision
  }
  if (edmType === 'Edm.Decimal') {
    const scale = facetValue(nodes, '$Scale')
    if (typeof scale === 'number' || typeof scale === 'string')
      constraints.scale = scale
    const minimum = annotationValue(nodes, validationMinimum)
    const maximum = annotationValue(nodes, validationMaximum)
    if (typeof minimum === 'number' || typeof minimum === 'string')
      constraints.minimum = minimum
    if (typeof maximum === 'number' || typeof maximum === 'string')
      constraints.maximum = maximum
    const minimumExclusive = annotationValue(nodes, `${validationMinimum}${validationExclusive}`)
    const maximumExclusive = annotationValue(nodes, `${validationMaximum}${validationExclusive}`)
    if (typeof minimumExclusive === 'boolean')
      constraints.minimumExclusive = minimumExclusive
    if (typeof maximumExclusive === 'boolean')
      constraints.maximumExclusive = maximumExclusive
  }
  if (edmType === 'Edm.DateTimeOffset')
    constraints.V4 = true

  return Object.keys(constraints).length ? constraints : undefined
}

function createPropertyType(property: MetadataNode | undefined, dataPath: string, formatOptions?: ODataV4TypeFormatOptions): ODataV4EdmType {
  if (!property || typeof property.$Type !== 'string')
    return createODataV4PropertyType(undefined, formatOptions)

  const indexedCollectionItem = /\/\d+$/.test(dataPath)
  if ((property.$Collection === true || property.$isCollection === true) && !indexedCollectionItem)
    return createODataV4PropertyType(undefined, formatOptions)

  const type = createODataV4PropertyType(property.$Type, formatOptions)
  if (type.edmType === 'Raw')
    return type
  return createODataV4PropertyType(property.$Type, formatOptions, propertyTypeConstraints([property], property.$Type))
}

function effectiveFormatOptions(
  property: MetadataNode | undefined,
  dataPath: string,
  formatOptions: ODataV4TypeFormatOptions | undefined,
  modelParseKeepsEmptyString: boolean,
): ODataV4TypeFormatOptions | undefined {
  if (!property || typeof property.$Type !== 'string')
    return formatOptions
  if ((property.$Collection === true || property.$isCollection === true) && !/\/\d+$/.test(dataPath)) {
    const options = formatOptions ? { ...formatOptions } : {}
    delete options.parseKeepsEmptyString
    return Object.keys(options).length ? options : undefined
  }
  const options = formatOptions ? { ...formatOptions } : {}
  if (property.$Type === 'Edm.String') {
    if (modelParseKeepsEmptyString && options.parseKeepsEmptyString !== false)
      options.parseKeepsEmptyString = true
    else if (options.parseKeepsEmptyString === modelParseKeepsEmptyString)
      delete options.parseKeepsEmptyString
  }
  else {
    delete options.parseKeepsEmptyString
  }
  return Object.keys(options).length ? options : undefined
}

function specialPropertyType(dataPath: string, formatOptions?: ODataV4TypeFormatOptions): ODataV4EdmType | undefined {
  const name = dataPath.slice(dataPath.lastIndexOf('/') + 1)
  if (['$count', '$selectionCount', '@$ui5.node.groupLevelCount', '@$ui5.node.level'].includes(name))
    return createODataV4PropertyType('Edm.Int64', formatOptions)
  if (name.startsWith('@$ui5.context.is') || name.startsWith('@$ui5.node.is'))
    return createODataV4PropertyType('Edm.Boolean', formatOptions)
  return undefined
}

const expressionAttributes = [
  'String',
  'Bool',
  'Int',
  'Int64',
  'Decimal',
  'Float',
  'Guid',
  'Date',
  'DateTimeOffset',
  'TimeOfDay',
  'Duration',
  'Binary',
  'Path',
  'PropertyPath',
  'NavigationPropertyPath',
  'AnnotationPath',
  'ModelElementPath',
  'UrlRef',
  'EnumMember',
]

function parsedAttribute(value: string): unknown {
  if (value === 'true')
    return true
  if (value === 'false')
    return false
  if (/^-?\d+$/.test(value))
    return Number(value)
  if (/^-?(?:\d+\.\d*|\d*\.\d+)$/.test(value))
    return Number(value)
  return value
}

function resolveQualifiedName(value: string, aliases: Map<string, string>): string {
  const separator = value.indexOf('.')
  if (separator < 0)
    return value
  const namespace = value.slice(0, separator)
  return aliases.has(namespace) ? `${aliases.get(namespace)}${value.slice(separator)}` : value
}

function resolveAnnotationPath(value: string, aliases: Map<string, string>) {
  return value.split('/').map(segment => segment.startsWith('@') ? `@${resolveQualifiedName(segment.slice(1), aliases)}` : segment).join('/')
}

function annotationKey(element: Element, aliases: Map<string, string>): string | undefined {
  const term = element.getAttribute('Term')
  if (!term)
    return undefined
  const qualifier = element.getAttribute('Qualifier')
  return `@${resolveQualifiedName(term, aliases)}${qualifier ? `#${qualifier}` : ''}`
}

function parseScalarExpression(kind: string, value: string, aliases: Map<string, string>, preservePaths: boolean): unknown {
  if (kind === 'EnumMember')
    return value.split(/\s+/).map(member => resolveQualifiedName(member, aliases)).join(' ')
  if (kind === 'Path' || kind === 'AnnotationPath') {
    const path = resolveAnnotationPath(value, aliases)
    return kind === 'Path' && preservePaths ? { $Path: path } : path
  }
  if (kind === 'String' || kind === 'Decimal' || ((kind === 'Int' || kind === 'Int64') && !Number.isSafeInteger(Number(value))))
    return value
  return parsedAttribute(value)
}

function parseExpression(element: Element, aliases: Map<string, string>, preservePaths = false): unknown {
  for (const attribute of expressionAttributes) {
    const value = element.getAttribute(attribute)
    if (value !== null)
      return parseScalarExpression(attribute, value, aliases, preservePaths)
  }

  if (element.localName === 'Null')
    return null
  if (element.localName === 'Path' || element.localName === 'AnnotationPath' || element.localName === 'EnumMember' || (preservePaths && expressionAttributes.includes(element.localName)))
    return parseScalarExpression(element.localName, element.textContent?.trim() ?? '', aliases, preservePaths)
  const children = Array.from(element.children)
  if (element.localName === 'Collection')
    return children.map(child => parseExpression(child, aliases, preservePaths))
  if (element.localName === 'Record') {
    const record: MetadataNode = {}
    const type = element.getAttribute('Type')
    if (type)
      record.$Type = resolveQualifiedName(type, aliases)
    for (const child of children) {
      if (child.localName === 'PropertyValue') {
        const name = child.getAttribute('Property')
        if (name) {
          const value = parseExpression(child, aliases, preservePaths)
          const action = typeof record.$Type === 'string' && /\.DataField(?:For|With)Action$/.test(record.$Type)
          record[name] = name === 'Action' && action && typeof value === 'string' ? resolveQualifiedName(value, aliases) : value
        }
      }
      else if (child.localName === 'Annotation') {
        const key = annotationKey(child, aliases)
        if (key)
          record[key] = parseAnnotationExpression(child, aliases, key)
      }
    }
    return record
  }
  if (preservePaths && element.localName !== 'Annotation' && element.localName !== 'PropertyValue'
    && !expressionAttributes.includes(element.localName)) {
    return undefined
  }
  if (children.length === 1)
    return parseExpression(children[0]!, aliases, preservePaths)
  if (children.length > 1)
    return children.map(child => parseExpression(child, aliases, preservePaths))
  return element.textContent?.trim() ?? ''
}

function parseVisibilityExpression(element: Element, aliases: Map<string, string>): ODataActionParameterVisibilityExpression | undefined {
  const operator = element.localName as keyof typeof visibilityOperatorArity
  if (Object.hasOwn(visibilityOperatorArity, operator)) {
    const operands = Array.from(element.children)
      .filter(child => child.localName !== 'Annotation')
      .map(child => parseVisibilityExpression(child, aliases))
    if (operands.length === visibilityOperatorArity[operator] && operands.every(operand => operand !== undefined))
      return { operator, operands }
    return
  }
  const literal = parseExpression(element, aliases, true)
  if (literal === null || typeof literal === 'string' || typeof literal === 'number' || typeof literal === 'boolean')
    return literal
  if (literal && typeof literal === 'object' && '$Path' in literal && typeof literal.$Path === 'string')
    return { $Path: literal.$Path }
}

function parseAnnotationExpression(element: Element, aliases: Map<string, string>, key: string) {
  if (key === '@com.sap.vocabularies.UI.v1.Hidden') {
    const value = Array.from(element.children).find(child => child.localName !== 'Annotation')
    const source = value && !expressionAttributes.some(attribute => element.hasAttribute(attribute)) ? value : element
    const expression = parseVisibilityExpression(source, aliases)
    if (typeof expression === 'boolean')
      return expression
    if (expression && typeof expression === 'object')
      return '$Path' in expression ? expression.$Path : expression
    return
  }
  return parseExpression(element, aliases, /\.(?:FilterDefaultValue|ParameterDefaultValue|SelectionVariant|SelectionPresentationVariant|SemanticObject|SemanticObjectMapping|Contact)(?:#.*)?$/.test(key))
}

function applyInlineAnnotations(node: MetadataNode, element: Element, aliases: Map<string, string>, includeAnnotations: boolean) {
  if (!includeAnnotations)
    return

  const apply = (annotation: Element, prefix = '') => {
    const key = annotationKey(annotation, aliases)
    if (!key)
      return
    const combinedKey = `${prefix}${key}`
    node[combinedKey] = parseAnnotationExpression(annotation, aliases, key)
    for (const nested of Array.from(annotation.children).filter(child => child.localName === 'Annotation'))
      apply(nested, combinedKey)
  }

  for (const child of Array.from(element.children).filter(child => child.localName === 'Annotation')) {
    apply(child)
  }
}

function metadataAttributes(element: Element, aliases: Map<string, string>): MetadataNode {
  const result: MetadataNode = {}
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.name === 'Name' || attribute.name === 'Term' || attribute.name === 'Qualifier' || attribute.name === 'Target')
      continue
    const key = attribute.name === 'EntityType' ? '$Type' : `$${attribute.name}`
    let value: unknown = parsedAttribute(attribute.value)
    if (attribute.name === 'Type' || attribute.name === 'EntityType' || attribute.name === 'BaseType' || attribute.name === 'UnderlyingType' || attribute.name === 'Action' || attribute.name === 'Function') {
      const collection = attribute.value.match(/^Collection\((.*)\)$/)
      if (collection) {
        result.$Collection = true
        value = resolveQualifiedName(collection[1]!, aliases)
      }
      else {
        value = resolveQualifiedName(attribute.value, aliases)
      }
    }
    result[key] = value
  }
  return result
}

function metadataElement(element: Element, aliases: Map<string, string>, includeAnnotations: boolean): MetadataNode {
  const node = metadataAttributes(element, aliases)
  node.$kind = element.localName
  applyInlineAnnotations(node, element, aliases, includeAnnotations)

  for (const child of Array.from(element.children)) {
    if (child.localName === 'Annotation')
      continue
    if (child.localName === 'Key') {
      node.$Key = Array.from(child.children).filter(item => item.localName === 'PropertyRef').map((item) => {
        const name = item.getAttribute('Name') ?? ''
        const alias = item.getAttribute('Alias')
        return alias ? { [alias]: name } : name
      })
      continue
    }
    if (child.localName === 'NavigationPropertyBinding') {
      const path = child.getAttribute('Path')
      const target = child.getAttribute('Target')
      if (path && target) {
        const targetSegments = target.split('/')
        const entitySetName = targetSegments[targetSegments.length - 1]
        if (entitySetName) {
          const bindings = node.$NavigationPropertyBinding as Record<string, string> | undefined ?? {}
          bindings[path] = entitySetName
          node.$NavigationPropertyBinding = bindings
        }
      }
      continue
    }
    if (child.localName === 'Annotations')
      continue

    const name = child.getAttribute('Name')
    if (!name)
      continue
    const converted = metadataElement(child, aliases, includeAnnotations)
    if (child.localName === 'Action' || child.localName === 'Function') {
      const existing = node[name]
      node[name] = existing === undefined ? [converted] : [...existing as MetadataNode[], converted]
    }
    else {
      node[name] = converted
    }
  }
  return node
}

function metadataScopeFromXml(
  metadataXml: string,
  annotationDocuments: readonly ODataV4AnnotationDocument[] = [],
  ignoreAnnotationsFromMetadata = false,
  metadataUrl?: string,
): MetadataScope {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData V4 metadata-model access requires a DOMParser implementation.')

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    throw new TypeError('The OData V4 $metadata response is not valid XML.')

  const schemaElements = Array.from(document.getElementsByTagNameNS('*', 'Schema'))
  const aliases = new Map<string, string>()
  const rootReferenceInfo = addReferenceMetadata(document, metadataUrl, aliases)
  const parsedReferences: ParsedReferenceMetadata = {
    schemas: [...rootReferenceInfo.metadata.schemas],
    includesAnnotations: rootReferenceInfo.metadata.includesAnnotations,
  }
  for (const schema of schemaElements) {
    const namespace = schema.getAttribute('Namespace')
    const alias = schema.getAttribute('Alias')
    if (namespace && alias)
      aliases.set(alias, namespace)
  }

  const scope: MetadataScope = { $Annotations: {} }
  if (Object.keys(rootReferenceInfo.references).length)
    scope.$Reference = rootReferenceInfo.references
  const version = document.documentElement.getAttribute('Version')
  if (version)
    scope.$Version = version
  const externalAnnotations: Array<{ target: string, element: Element }> = []
  const containers: Array<{ qualifiedName: string, isDefault: boolean }> = []

  for (const schema of schemaElements) {
    const namespace = schema.getAttribute('Namespace')
    if (!namespace)
      continue
    const schemaNode: MetadataNode = { $kind: 'Schema' }
    const alias = schema.getAttribute('Alias')
    if (alias)
      schemaNode.$Alias = alias
    scope[namespace] = schemaNode

    for (const child of Array.from(schema.children)) {
      if (child.localName === 'Annotations' && !ignoreAnnotationsFromMetadata) {
        const target = child.getAttribute('Target')
        if (target) {
          for (const annotation of Array.from(child.children).filter(item => item.localName === 'Annotation'))
            externalAnnotations.push({ target, element: annotation })
        }
        continue
      }
      if (child.localName === 'Annotation')
        continue
      const name = child.getAttribute('Name')
      if (!name)
        continue
      const converted = metadataElement(child, aliases, !ignoreAnnotationsFromMetadata)
      if (child.localName === 'Action' || child.localName === 'Function') {
        const existing = schemaNode[name]
        schemaNode[name] = existing === undefined ? [converted] : [...existing as MetadataNode[], converted]
      }
      else {
        schemaNode[name] = converted
      }
      if (child.localName === 'EntityContainer') {
        containers.push({
          qualifiedName: `${namespace}.${name}`,
          isDefault: child.getAttribute('IsDefaultEntityContainer') === 'true',
        })
      }
    }
  }

  const defaultContainer = containers.find(container => container.isDefault) ?? containers[0]
  if (defaultContainer)
    scope.$EntityContainer = defaultContainer.qualifiedName

  const applyExternalAnnotations = (annotations: Array<{ target: string, element: Element }>, sourceAliases: Map<string, string>) => {
    for (const { target, element } of annotations) {
      const key = annotationKey(element, sourceAliases)
      if (!key)
        continue
      const resolvedTarget = target.split('/').map(segment => resolveQualifiedName(segment, sourceAliases)).join('/')
      const annotationTarget = resolveMetadataScopePath(scope, resolvedTarget)
      const targetAnnotations = scope.$Annotations[resolvedTarget] ??= {}
      const targetNode = annotationTarget && typeof annotationTarget === 'object' && !Array.isArray(annotationTarget)
        ? annotationTarget as MetadataNode
        : targetAnnotations
      const apply = (annotation: Element, prefix = '') => {
        const nestedKey = annotationKey(annotation, sourceAliases)
        if (!nestedKey)
          return
        const combinedKey = `${prefix}${nestedKey}`
        const value = parseAnnotationExpression(annotation, sourceAliases, nestedKey)
        targetAnnotations[combinedKey] = value
        if (targetNode !== targetAnnotations)
          targetNode[combinedKey] = value
        for (const nested of Array.from(annotation.children).filter(child => child.localName === 'Annotation'))
          apply(nested, combinedKey)
      }
      apply(element)
    }
  }

  applyExternalAnnotations(externalAnnotations, aliases)

  for (const annotationSource of annotationDocuments) {
    const annotationDocument = new DOMParser().parseFromString(annotationSource.xml, 'application/xml')
    if (annotationDocument.querySelector('parsererror'))
      throw new TypeError('An OData V4 annotation document is not valid XML.')

    const sourceAliases = new Map(aliases)
    const annotationReferenceInfo = addReferenceMetadata(annotationDocument, annotationSource.url, sourceAliases)
    parsedReferences.schemas.push(...annotationReferenceInfo.metadata.schemas)
    parsedReferences.includesAnnotations ||= annotationReferenceInfo.metadata.includesAnnotations
    for (const schema of Array.from(annotationDocument.getElementsByTagNameNS('*', 'Schema'))) {
      const namespace = schema.getAttribute('Namespace')
      const alias = schema.getAttribute('Alias')
      if (namespace && alias)
        sourceAliases.set(alias, namespace)
    }

    const annotations = Array.from(annotationDocument.getElementsByTagNameNS('*', 'Annotations'))
      .flatMap((element) => {
        const target = element.getAttribute('Target')
        if (!target)
          return []
        return Array.from(element.children)
          .filter(child => child.localName === 'Annotation')
          .map(child => ({ target, element: child }))
      })
    applyExternalAnnotations(annotations, sourceAliases)
  }

  referenceMetadataByScope.set(scope, parsedReferences)

  return scope
}

function qualifiedMetadataNode(scope: MetadataScope, qualifiedName: string): unknown {
  const separator = qualifiedName.lastIndexOf('.')
  if (separator < 0)
    return undefined
  const namespace = qualifiedName.slice(0, separator)
  const name = qualifiedName.slice(separator + 1)
  const schema = scope[namespace]
  return schema && typeof schema === 'object' ? (schema as MetadataNode)[name] : undefined
}

function metadataType(scope: MetadataScope, node: MetadataNode): MetadataNode | undefined {
  const type = node.$Type
  if (typeof type !== 'string')
    return undefined
  const resolved = qualifiedMetadataNode(scope, type)
  return resolved && typeof resolved === 'object' && !Array.isArray(resolved) ? resolved as MetadataNode : undefined
}

function metadataMember(scope: MetadataScope, node: unknown, name: string): unknown {
  if (!node || typeof node !== 'object')
    return undefined
  const source = node as MetadataNode
  if (Object.hasOwn(source, name))
    return source[name]

  if (source.$kind === 'EntitySet' || source.$kind === 'Singleton'
    || source.$kind === 'NavigationProperty' || source.$kind === 'Property') {
    const type = metadataType(scope, source)
    if (type)
      return metadataMember(scope, type, name)
  }
  if (source.$kind === 'EntityType' || source.$kind === 'ComplexType') {
    let base = source.$BaseType
    const visited = new Set<string>()
    while (typeof base === 'string' && !visited.has(base)) {
      visited.add(base)
      const baseType = qualifiedMetadataNode(scope, base)
      if (!baseType || typeof baseType !== 'object')
        break
      if (Object.hasOwn(baseType, name))
        return (baseType as MetadataNode)[name]
      base = (baseType as MetadataNode).$BaseType
    }
  }
  return undefined
}

function resolveMetadataScopePath(scope: MetadataScope, path: string): unknown {
  const segments = path.split('/').filter(Boolean)
  let current: unknown = scope
  const containerName = scope.$EntityContainer
  let defaultContainer: unknown
  if (containerName)
    defaultContainer = qualifiedMetadataNode(scope, containerName)

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!
    if (segment === '$EntityContainer') {
      current = defaultContainer ?? containerName
      continue
    }

    if (current === scope.$Annotations) {
      const remainingPath = segments.slice(index).join('/')
      const target = Object.keys(scope.$Annotations)
        .filter(candidate => remainingPath === candidate || remainingPath.startsWith(`${candidate}/`))
        .sort((left, right) => right.length - left.length)[0]
      if (target) {
        current = scope.$Annotations[target]
        index += target.split('/').length - 1
        continue
      }
    }

    let value: unknown
    if (current === scope && segment.includes('.'))
      value = qualifiedMetadataNode(scope, segment)
    else
      value = metadataMember(scope, current, segment)

    if (value === undefined && current === scope && defaultContainer && typeof defaultContainer === 'object')
      value = metadataMember(scope, defaultContainer, segment)
    current = value
  }
  return current
}

function resolveRelativePath(path: string | undefined, context?: ODataV4MetaContext | string): string | undefined {
  if (!path)
    return typeof context === 'string' ? context : context?.getPath()
  if (path.startsWith('/'))
    return path
  if (!context)
    return undefined
  if (path.startsWith('.') && !path.startsWith('./'))
    throw new Error(`Unsupported relative OData V4 metadata path: ${path}`)
  const relative = path.startsWith('./') ? path.slice(2) : path
  const contextPath = typeof context === 'string' ? context : context.getPath()
  return path.startsWith('@') || contextPath.endsWith('/') ? `${contextPath}${relative}` : `${contextPath}/${relative}`
}

/** A Vue-friendly context for a path in the read-only OData V4 metadata model. */
export class ODataV4MetaContext {
  constructor(readonly model: ODataV4MetaModel, private readonly path: string) {}

  getPath(): string {
    return this.path
  }

  getObject<T = unknown>(path?: string): T | undefined {
    return this.model.getObject<T>(path, this)
  }

  requestObject<T = unknown>(path?: string): Promise<T | undefined> {
    return this.model.requestObject<T>(path, this)
  }
}

/** Read-only CSDL metadata access, patterned after sap.ui.model.odata.v4.ODataMetaModel. */
export class ODataV4MetaModel {
  private scope?: MetadataScope
  private scopeRequest?: Promise<MetadataScope>
  private scopeError?: unknown
  private readonly referenceUrlsByNamespace = new Map<string, Set<string>>()
  private readonly referenceDocumentRequests = new Map<string, Promise<MetadataScope>>()
  private readonly referenceSchemaRequests = new Map<string, Promise<void>>()
  private readonly registeredReferenceDocuments = new Set<string>()

  constructor(
    private readonly loadMetadata: () => Promise<string>,
    private readonly loadAnnotationDocuments: () => Promise<readonly ODataV4AnnotationDocument[]> = async () => [],
    private readonly ignoreAnnotationsFromMetadata = false,
    private readonly metadataUrl?: string,
    private readonly loadReferencedMetadata?: (url: string) => Promise<string>,
    private readonly supportReferences = true,
    private readonly modelParseKeepsEmptyString = false,
  ) {}

  getMetaPath(dataPath: string): string {
    return getODataV4MetaPath(dataPath)
  }

  getMetaContext(dataPath: string): ODataV4MetaContext {
    return new ODataV4MetaContext(this, this.getMetaPath(dataPath))
  }

  /** Return the SAP OData V4 primitive type when its metadata is already loaded. */
  getUI5Type(dataPath: string, formatOptions?: ODataV4TypeFormatOptions): ODataV4EdmType {
    const normalizedOptions = formatOptions && Object.keys(formatOptions).length ? formatOptions : undefined
    const specialType = specialPropertyType(dataPath, normalizedOptions)
    if (specialType)
      return specialType

    const property = this.getObjectIfLoaded<MetadataNode>(this.getMetaPath(dataPath))
    if (!normalizedOptions && property?.['$ui5.type'] instanceof ODataV4EdmType)
      return property['$ui5.type'] as ODataV4EdmType

    const effectiveOptions = effectiveFormatOptions(property, dataPath, normalizedOptions, this.modelParseKeepsEmptyString)
    const type = createPropertyType(property, dataPath, effectiveOptions)
    if (!normalizedOptions && property)
      property['$ui5.type'] = type
    return type
  }

  /** Request the SAP OData V4 primitive type for an absolute data-property path. */
  async requestUI5Type(dataPath: string, formatOptions?: ODataV4TypeFormatOptions): Promise<ODataV4EdmType> {
    const normalizedOptions = formatOptions && Object.keys(formatOptions).length ? formatOptions : undefined
    const specialType = specialPropertyType(dataPath, normalizedOptions)
    if (specialType)
      return specialType

    const property = await this.requestObject<MetadataNode>(this.getMetaPath(dataPath))
    if (!normalizedOptions && property?.['$ui5.type'] instanceof ODataV4EdmType)
      return property['$ui5.type'] as ODataV4EdmType

    const effectiveOptions = effectiveFormatOptions(property, dataPath, normalizedOptions, this.modelParseKeepsEmptyString)
    const type = createPropertyType(property, dataPath, effectiveOptions)
    if (!normalizedOptions && property)
      property['$ui5.type'] = type
    return type
  }

  getObject<T = unknown>(path?: string, context?: ODataV4MetaContext | string): T | undefined {
    const resolvedPath = resolveRelativePath(path, context)
    if (resolvedPath === undefined)
      return undefined
    if (!this.scope) {
      void this.requestScope().catch(() => undefined)
      return undefined
    }
    return resolveMetadataScopePath(this.scope, resolvedPath) as T | undefined
  }

  /** Resolve metadata synchronously for SAP-style model getters. */
  getObjectIfLoaded<T = unknown>(path?: string, context?: ODataV4MetaContext | string): T | undefined {
    if (this.scopeError !== undefined)
      throw this.scopeError
    if (!this.scope) {
      void this.requestScope().catch(() => undefined)
      throw new Error('Result pending')
    }
    const resolvedPath = resolveRelativePath(path, context)
    if (resolvedPath === undefined)
      return undefined
    return resolveMetadataScopePath(this.scope, resolvedPath) as T | undefined
  }

  async requestObject<T = unknown>(path?: string, context?: ODataV4MetaContext | string): Promise<T | undefined> {
    const resolvedPath = resolveRelativePath(path, context)
    if (resolvedPath === undefined)
      return undefined
    const scope = await this.requestScope()
    for (const segment of resolvedPath.split('/').filter(candidate => candidate.includes('.'))) {
      if (!qualifiedMetadataNode(scope, segment))
        await this.loadReferencedSchema(scope, segment)
    }
    return resolveMetadataScopePath(scope, resolvedPath) as T | undefined
  }

  private registerReferenceMetadata(scope: MetadataScope, documentUrl: string): void {
    if (!this.supportReferences || this.registeredReferenceDocuments.has(documentUrl))
      return
    const metadata = referenceMetadataByScope.get(scope)
    if (!metadata)
      return
    if (metadata.includesAnnotations)
      throw new Error(`Unsupported IncludeAnnotations in referenced metadata: ${documentUrl}`)

    for (const reference of metadata.schemas) {
      if (reference.localNamespaces.includes(reference.namespace))
        throw new Error(`A schema cannot be both included and defined in ${documentUrl}: ${reference.namespace}`)
      const urls = this.referenceUrlsByNamespace.get(reference.namespace) ?? new Set<string>()
      urls.add(reference.url)
      this.referenceUrlsByNamespace.set(reference.namespace, urls)
    }
    this.registeredReferenceDocuments.add(documentUrl)
  }

  private async loadReferencedSchema(scope: MetadataScope, qualifiedName: string): Promise<void> {
    if (!this.supportReferences || !this.loadReferencedMetadata)
      return
    const separator = qualifiedName.lastIndexOf('.')
    if (separator < 0)
      return
    const namespace = qualifiedName.slice(0, separator)
    if (Object.hasOwn(scope, namespace))
      return

    const urls = [...(this.referenceUrlsByNamespace.get(namespace) ?? [])]
    if (urls.length > 1)
      throw new Error(`A schema cannot span more than one document: ${namespace} is referenced by ${urls.join(', ')}`)
    const url = urls[0]
    if (!url)
      return

    let request = this.referenceSchemaRequests.get(namespace)
    if (!request) {
      request = (async () => {
        const referencedScope = await this.requestReferencedMetadataScope(url)
        const referencedSchema = referencedScope[namespace]
        if (!referencedSchema || typeof referencedSchema !== 'object' || Array.isArray(referencedSchema))
          return
        if (Object.hasOwn(scope, namespace))
          return
        scope[namespace] = referencedSchema
        for (const [target, annotations] of Object.entries(referencedScope.$Annotations)) {
          if (target !== namespace && !target.startsWith(`${namespace}.`) && !target.startsWith(`${namespace}/`))
            continue
          const existing = scope.$Annotations[target] ??= {}
          for (const [term, value] of Object.entries(annotations)) {
            if (!Object.hasOwn(existing, term))
              existing[term] = value
          }
        }
      })().catch((error: unknown) => {
        this.referenceSchemaRequests.delete(namespace)
        throw error
      })
      this.referenceSchemaRequests.set(namespace, request)
    }
    await request
  }

  private requestReferencedMetadataScope(url: string): Promise<MetadataScope> {
    let request = this.referenceDocumentRequests.get(url)
    if (!request) {
      request = this.loadReferencedMetadata!(url)
        .then(xml => metadataScopeFromXml(xml, [], this.ignoreAnnotationsFromMetadata, url))
        .then((scope) => {
          this.registerReferenceMetadata(scope, url)
          return scope
        })
        .catch((error: unknown) => {
          this.referenceDocumentRequests.delete(url)
          throw error
        })
      this.referenceDocumentRequests.set(url, request)
    }
    return request
  }

  private requestScope(): Promise<MetadataScope> {
    if (this.scope)
      return Promise.resolve(this.scope)
    if (!this.scopeRequest) {
      this.scopeRequest = Promise.all([this.loadMetadata(), this.loadAnnotationDocuments()])
        .then(([metadata, annotations]) => metadataScopeFromXml(metadata, annotations, this.ignoreAnnotationsFromMetadata, this.metadataUrl))
        .then((scope) => {
          if (this.metadataUrl)
            this.registerReferenceMetadata(scope, this.metadataUrl)
          this.scope = scope
          this.scopeError = undefined
          return scope
        })
        .catch((error: unknown) => {
          this.scopeRequest = undefined
          this.scopeError = error
          throw error
        })
    }
    return this.scopeRequest
  }
}
