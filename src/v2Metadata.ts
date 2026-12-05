interface EntitySetInfo { element: Element, name: string, typeName: string }
interface EntityTypeInfo { element: Element, name: string, typeName: string, schema: Element }

export interface ODataV2NavigationInfo {
  sourceEntityTypeName: string
  targetEntitySet?: string
  collection?: boolean
}

export interface ODataV2MetadataExtension {
  name: string
  value: string
  namespace: string | null
  attributes?: ODataV2MetadataExtension[]
  children?: ODataV2MetadataExtension[]
}

export interface ODataV2MetadataNode {
  [name: string]: unknown
  extensions?: ODataV2MetadataExtension[]
}

export interface ODataV2Schema extends ODataV2MetadataNode {
  namespace?: string
  alias?: string
  entityType?: ODataV2MetadataNode[]
  complexType?: ODataV2MetadataNode[]
  association?: ODataV2MetadataNode[]
  entityContainer?: ODataV2MetadataNode[]
  annotations?: ODataV2MetadataNode[]
}

export interface ODataV2ServiceMetadata extends ODataV2MetadataNode {
  dataServices?: ODataV2MetadataNode & {
    dataServiceVersion?: string
    maxDataServiceVersion?: string
    schema?: ODataV2Schema[]
  }
}

interface MetadataElementSchema {
  attributes?: readonly string[]
  children?: readonly string[]
  text?: boolean
  namespace?: string
}

const metadataEdmxNamespace = 'http://schemas.microsoft.com/ado/2007/06/edmx'
const metadataEdmNamespaces = new Set([
  'http://schemas.microsoft.com/ado/2006/04/edm',
  'http://schemas.microsoft.com/ado/2007/05/edm',
  'http://schemas.microsoft.com/ado/2008/01/edm',
  'http://schemas.microsoft.com/ado/2008/09/edm',
  'http://schemas.microsoft.com/ado/2009/08/edm',
  'http://schemas.microsoft.com/ado/2009/11/edm',
  'http://docs.oasis-open.org/odata/ns/edm',
])
const metadataDataServicesNamespace = 'http://schemas.microsoft.com/ado/2007/08/dataservices/metadata'

function metadataElement(
  attributes?: readonly string[],
  children?: readonly string[],
  text = false,
  namespace?: string,
): MetadataElementSchema {
  return { attributes, children, text, namespace }
}

// This schema mirrors the metadata handler bundled by OpenUI5 1.153.0's datajs.
const metadataSchema: Record<string, MetadataElementSchema> = {
  Annotations: metadataElement(['Target', 'Qualifier'], ['Annotation*', 'TypeAnnotation*', 'ValueAnnotation*']),
  Annotation: metadataElement(['Term'], ['Record', 'Collection']),
  Association: metadataElement(['Name'], ['End*', 'ReferentialConstraint', 'TypeAnnotation*', 'ValueAnnotation*']),
  AssociationSet: metadataElement(['Name', 'Association'], ['End*', 'TypeAnnotation*', 'ValueAnnotation*']),
  Binary: metadataElement(undefined, undefined, true),
  Bool: metadataElement(undefined, undefined, true),
  Collection: metadataElement(undefined, ['String*', 'Int*', 'Float*', 'Decimal*', 'Bool*', 'DateTime*', 'DateTimeOffset*', 'Guid*', 'Binary*', 'Time*', 'Collection*', 'Record*']),
  CollectionType: metadataElement(['ElementType', 'Nullable', 'DefaultValue', 'MaxLength', 'FixedLength', 'Precision', 'Scale', 'Unicode', 'Collation', 'SRID'], ['CollectionType', 'ReferenceType', 'RowType', 'TypeRef']),
  ComplexType: metadataElement(['Name', 'BaseType', 'Abstract'], ['Property*', 'TypeAnnotation*', 'ValueAnnotation*']),
  DateTime: metadataElement(undefined, undefined, true),
  DateTimeOffset: metadataElement(undefined, undefined, true),
  Decimal: metadataElement(undefined, undefined, true),
  DefiningExpression: metadataElement(undefined, undefined, true),
  Dependent: metadataElement(['Role'], ['PropertyRef*']),
  Documentation: metadataElement(undefined, undefined, true),
  End: metadataElement(['Type', 'Role', 'Multiplicity', 'EntitySet'], ['OnDelete']),
  EntityContainer: metadataElement(['Name', 'Extends', 'm:IsDefaultEntityContainer'], ['EntitySet*', 'AssociationSet*', 'FunctionImport*', 'TypeAnnotation*', 'ValueAnnotation*']),
  EntitySet: metadataElement(['Name', 'EntityType'], ['TypeAnnotation*', 'ValueAnnotation*']),
  EntityType: metadataElement(['Name', 'BaseType', 'Abstract', 'OpenType', 'm:HasStream'], ['Key', 'Property*', 'NavigationProperty*', 'TypeAnnotation*', 'ValueAnnotation*']),
  EnumType: metadataElement(['Name', 'UnderlyingType', 'IsFlags'], ['Member*']),
  Float: metadataElement(undefined, undefined, true),
  Function: metadataElement(['Name', 'ReturnType'], ['Parameter*', 'DefiningExpression', 'ReturnType', 'TypeAnnotation*', 'ValueAnnotation*']),
  FunctionImport: metadataElement(['Name', 'ReturnType', 'EntitySet', 'IsSideEffecting', 'IsComposable', 'IsBindable', 'EntitySetPath', 'm:HttpMethod', 'm:IsAlwaysBindable'], ['Parameter*', 'ReturnType', 'TypeAnnotation*', 'ValueAnnotation*']),
  Guid: metadataElement(undefined, undefined, true),
  Int: metadataElement(undefined, undefined, true),
  Key: metadataElement(undefined, ['PropertyRef*']),
  LabeledElement: metadataElement(['Name'], ['Path', 'String', 'Int', 'Float', 'Decimal', 'Bool', 'DateTime', 'DateTimeOffset', 'Guid', 'Binary', 'Time', 'Collection', 'Record', 'LabeledElement', 'Null']),
  Member: metadataElement(['Name', 'Value']),
  NavigationProperty: metadataElement(['Name', 'Relationship', 'ToRole', 'FromRole', 'ContainsTarget'], ['TypeAnnotation*', 'ValueAnnotation*']),
  Null: metadataElement(),
  OnDelete: metadataElement(['Action']),
  Path: metadataElement(undefined, undefined, true),
  Parameter: metadataElement(['Name', 'Type', 'Mode', 'Nullable', 'DefaultValue', 'MaxLength', 'FixedLength', 'Precision', 'Scale', 'Unicode', 'Collation', 'ConcurrencyMode', 'SRID'], ['CollectionType', 'ReferenceType', 'RowType', 'TypeRef', 'TypeAnnotation*', 'ValueAnnotation*']),
  Principal: metadataElement(['Role'], ['PropertyRef*']),
  Property: metadataElement(['Name', 'Type', 'Nullable', 'DefaultValue', 'MaxLength', 'FixedLength', 'Precision', 'Scale', 'Unicode', 'Collation', 'ConcurrencyMode', 'CollectionKind', 'SRID', 'm:MimeType', 'm:FC_ContentKind', 'm:FC_KeepInContent', 'm:FC_NsPrefix', 'm:FC_NsUri', 'm:FC_SourcePath', 'm:FC_TargetPath'], ['CollectionType', 'ReferenceType', 'RowType', 'TypeAnnotation*', 'ValueAnnotation*']),
  PropertyRef: metadataElement(['Name']),
  PropertyValue: metadataElement(['PropertyPath', 'Property', 'Path', 'String', 'Int', 'Float', 'Decimal', 'Bool', 'DateTime', 'DateTimeOffset', 'Guid', 'Binary', 'Time'], ['Path', 'String', 'Int', 'Float', 'Decimal', 'Bool', 'DateTime', 'DateTimeOffset', 'Guid', 'Binary', 'Time', 'Collection', 'Record', 'LabeledElement', 'Null']),
  Record: metadataElement(['Type'], ['PropertyValue*']),
  ReferenceType: metadataElement(['Type']),
  ReferentialConstraint: metadataElement(undefined, ['Principal', 'Dependent']),
  ReturnType: metadataElement(['ReturnType', 'Type', 'EntitySet'], ['CollectionType', 'ReferenceType', 'RowType']),
  RowType: metadataElement(undefined, ['Property*']),
  String: metadataElement(undefined, undefined, true),
  Schema: metadataElement(['Namespace', 'Alias'], ['Using*', 'EntityContainer*', 'EntityType*', 'Association*', 'ComplexType*', 'Function*', 'ValueTerm*', 'Annotations*']),
  Time: metadataElement(undefined, undefined, true),
  TypeAnnotation: metadataElement(['Term', 'Qualifier'], ['PropertyValue*']),
  TypeRef: metadataElement(['Type', 'Nullable', 'DefaultValue', 'MaxLength', 'FixedLength', 'Precision', 'Scale', 'Unicode', 'Collation', 'SRID']),
  Using: metadataElement(['Namespace', 'Alias']),
  ValueAnnotation: metadataElement(['Term', 'Qualifier', 'Path', 'String', 'Int', 'Float', 'Decimal', 'Bool', 'DateTime', 'DateTimeOffset', 'Guid', 'Binary', 'Time'], ['Path', 'String', 'Int', 'Float', 'Decimal', 'Bool', 'DateTime', 'DateTimeOffset', 'Guid', 'Binary', 'Time', 'Collection', 'Record', 'LabeledElement', 'Null']),
  ValueTerm: metadataElement(['Name', 'Type'], ['TypeAnnotation*', 'ValueAnnotation*']),
  Edmx: metadataElement(['Version'], ['DataServices', 'Reference*', 'AnnotationsReference*'], false, metadataEdmxNamespace),
  DataServices: metadataElement(['m:DataServiceVersion', 'm:MaxDataServiceVersion'], ['Schema*'], false, metadataEdmxNamespace),
}

function metadataScriptCase(value: string): string {
  if (!value)
    return value
  if (value.length > 1 && value.slice(0, 2) === value.slice(0, 2).toUpperCase())
    return value
  return value[0]!.toLowerCase() + value.slice(1)
}

function metadataExtension(element: Element): ODataV2MetadataExtension {
  const attributes = Array.from(element.attributes)
    .filter(attribute => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
    .map(attribute => metadataAttributeExtension(attribute))
  return {
    name: element.localName,
    value: element.textContent ?? '',
    attributes,
    children: Array.from(element.children).map(child => metadataExtension(child)),
    namespace: element.namespaceURI,
  }
}

function metadataAttributeExtension(attribute: Attr): ODataV2MetadataExtension {
  return { name: attribute.localName, value: attribute.value, namespace: attribute.namespaceURI }
}

function parseMetadataElement(element: Element): ODataV2MetadataNode | undefined {
  const schema = metadataSchema[element.localName]
  if (!schema)
    return undefined
  if (schema.namespace ? element.namespaceURI !== schema.namespace : !metadataEdmNamespaces.has(element.namespaceURI ?? ''))
    return undefined

  const result: ODataV2MetadataNode = {}
  const extensions: ODataV2MetadataExtension[] = []
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/')
      continue
    const namespace = attribute.namespaceURI
    let schemaName: string | undefined
    if (namespace == null || metadataEdmNamespaces.has(namespace))
      schemaName = attribute.localName
    else if (namespace === metadataDataServicesNamespace)
      schemaName = `m:${attribute.localName}`

    const feedCustomization = schemaName?.match(/^(m:FC_.*)_\d+$/)
    if (feedCustomization)
      schemaName = feedCustomization[1]

    if (schemaName && schema.attributes?.includes(schemaName))
      result[metadataScriptCase(attribute.localName)] = attribute.value
    else
      extensions.push(metadataAttributeExtension(attribute))
  }

  for (const child of Array.from(element.children)) {
    const childName = child.localName
    const childSchema = childName === 'Documentation'
      ? { isArray: true, propertyName: 'documentation' }
      : schema.children?.map((name) => {
          const isArray = name.endsWith('*')
          const elementName = isArray ? name.slice(0, -1) : name
          return childName === elementName ? { isArray, propertyName: metadataScriptCase(elementName) } : undefined
        }).find(Boolean)

    if (childSchema) {
      const childValue = parseMetadataElement(child)
      if (childSchema.isArray) {
        const values = (result[childSchema.propertyName] ??= []) as ODataV2MetadataNode[]
        values.push(childValue as ODataV2MetadataNode)
      }
      else {
        result[childSchema.propertyName] = childValue
      }
    }
    else {
      extensions.push(metadataExtension(child))
    }
  }

  if (schema.text)
    result.text = element.textContent ?? ''
  if (extensions.length)
    result.extensions = extensions
  return result
}

/** Parse V2 `$metadata` into the legacy datajs object shape returned by OpenUI5's getServiceMetadata(). */
export function parseODataV2ServiceMetadata(metadataXml: string): ODataV2ServiceMetadata | undefined {
  if (typeof DOMParser === 'undefined')
    return undefined
  try {
    const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
    if (document.querySelector('parsererror') || document.documentElement?.localName !== 'Edmx')
      return undefined
    return parseMetadataElement(document.documentElement) as ODataV2ServiceMetadata | undefined
  }
  catch {
    return undefined
  }
}

function childrenNamed(element: Element | Document, localName: string): Element[] {
  return Array.from(element.children).filter(child => child.localName === localName)
}

function splitQualifiedName(value: string): { namespaceOrAlias?: string, name: string } {
  const separator = value.lastIndexOf('.')
  return separator < 0
    ? { name: value }
    : { namespaceOrAlias: value.slice(0, separator), name: value.slice(separator + 1) }
}

function schemaForName(schemas: Element[], value: string): Element | undefined {
  const { namespaceOrAlias } = splitQualifiedName(value)
  return schemas.find(schema => !namespaceOrAlias
    || schema.getAttribute('Namespace') === namespaceOrAlias
    || schema.getAttribute('Alias') === namespaceOrAlias)
}

function entityTypeForName(schemas: Element[], value: string): EntityTypeInfo | undefined {
  const { name } = splitQualifiedName(value)
  const schema = schemaForName(schemas, value)
  const element = schema && childrenNamed(schema, 'EntityType').find(candidate => candidate.getAttribute('Name') === name)
  if (!schema || !element)
    return undefined
  return {
    element,
    name,
    typeName: `${schema.getAttribute('Namespace')}.${name}`,
    schema,
  }
}

function entitySetForName(document: Document, name: string): EntitySetInfo | undefined {
  const element = Array.from(document.getElementsByTagNameNS('*', 'EntitySet'))
    .find(candidate => candidate.getAttribute('Name') === name)
  const typeName = element?.getAttribute('EntityType')
  if (!element || !typeName)
    return undefined
  return { element, name, typeName }
}

function sameQualifiedName(reference: string | null, schema: Element, name: string): boolean {
  if (!reference)
    return false
  const { namespaceOrAlias, name: referencedName } = splitQualifiedName(reference)
  return referencedName === name && (!namespaceOrAlias
    || schema.getAttribute('Namespace') === namespaceOrAlias
    || schema.getAttribute('Alias') === namespaceOrAlias)
}

function navigationTarget(
  document: Document,
  schemas: Element[],
  sourceSet: EntitySetInfo,
  sourceType: EntityTypeInfo,
  navigationName: string,
): ODataV2NavigationInfo | undefined {
  const navigation = childrenNamed(sourceType.element, 'NavigationProperty')
    .find(candidate => candidate.getAttribute('Name') === navigationName)
  if (!navigation)
    return { sourceEntityTypeName: sourceType.typeName }

  const relationship = navigation.getAttribute('Relationship')
  const targetRole = navigation.getAttribute('ToRole')
  const sourceRole = navigation.getAttribute('FromRole')
  const associationSchema = relationship ? schemaForName(schemas, relationship) : undefined
  const associationName = relationship ? splitQualifiedName(relationship).name : undefined
  const association = associationSchema && associationName
    ? childrenNamed(associationSchema, 'Association').find(candidate => candidate.getAttribute('Name') === associationName)
    : undefined
  const targetEnd = association && targetRole
    ? childrenNamed(association, 'End').find(candidate => candidate.getAttribute('Role') === targetRole)
    : undefined
  const targetTypeName = targetEnd?.getAttribute('Type')
  const collection = targetEnd?.getAttribute('Multiplicity') === '*'
  let targetEntitySet: string | undefined

  if (relationship && associationSchema && associationName && targetRole && sourceRole) {
    const associationSets = Array.from(document.getElementsByTagNameNS('*', 'AssociationSet'))
      .filter(candidate => sameQualifiedName(candidate.getAttribute('Association'), associationSchema!, associationName))
    for (const associationSet of associationSets) {
      const ends = childrenNamed(associationSet, 'End')
      const sourceEntitySet = ends.find(end => end.getAttribute('Role') === sourceRole)?.getAttribute('EntitySet')
      const relatedEntitySet = ends.find(end => end.getAttribute('Role') === targetRole)?.getAttribute('EntitySet')
      if (sourceEntitySet === sourceSet.name && relatedEntitySet) {
        targetEntitySet = relatedEntitySet
        break
      }
    }
  }

  if (!targetEntitySet && targetTypeName) {
    const targetType = entityTypeForName(schemas, targetTypeName)
    targetEntitySet = Array.from(document.getElementsByTagNameNS('*', 'EntitySet'))
      .find((candidate) => {
        const setTypeName = candidate.getAttribute('EntityType')
        const setType = setTypeName ? entityTypeForName(schemas, setTypeName) : undefined
        return Boolean(setType && targetType && setType.typeName === targetType.typeName)
      })
      ?.getAttribute('Name') ?? undefined
  }

  return {
    sourceEntityTypeName: sourceType.typeName,
    targetEntitySet,
    collection,
  }
}

/** Resolve a V2 collection/navigation path and its target entity set from classic EDM metadata. */
export function parseODataV2NavigationInfo(metadataXml: string, sourceCollectionPath: string, navigationPath: string): ODataV2NavigationInfo | undefined {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData V2 deep create requires a DOMParser implementation.')

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return undefined

  const schemas = Array.from(document.getElementsByTagNameNS('*', 'Schema'))
  const pathSegments = sourceCollectionPath.replace(/[?#].*$/, '').split('/').filter(Boolean)
  const firstSetName = pathSegments.shift()?.split('(', 1)[0]
  let currentSet = firstSetName ? entitySetForName(document, firstSetName) : undefined
  let currentType = currentSet ? entityTypeForName(schemas, currentSet.typeName) : undefined
  if (!currentSet || !currentType)
    return undefined

  for (const segment of pathSegments) {
    const propertyName = segment.split('(', 1)[0]!
    const navigation = navigationTarget(document, schemas, currentSet, currentType, propertyName)
    if (!navigation?.targetEntitySet)
      return undefined
    currentSet = entitySetForName(document, navigation.targetEntitySet)
    currentType = currentSet ? entityTypeForName(schemas, currentSet.typeName) : undefined
    if (!currentSet || !currentType)
      return undefined
  }

  return navigationTarget(document, schemas, currentSet, currentType, navigationPath)
}

/** Calculate a V2 canonical entity-set path for a keyed entity reached through navigation. */
export function calculateODataV2CanonicalPath(metadataXml: string, path: string): string | undefined {
  if (typeof DOMParser === 'undefined')
    return undefined

  const resourcePath = path.startsWith('/') ? path : `/${path}`
  const keyEnd = resourcePath.lastIndexOf(')')
  const segmentStart = resourcePath.lastIndexOf('/', keyEnd) + 1
  if (keyEnd < 0 || segmentStart <= 1)
    return undefined

  const keyedSegment = resourcePath.slice(segmentStart, keyEnd + 1)
  const keyStart = keyedSegment.indexOf('(')
  if (keyStart <= 0)
    return undefined

  const sourcePath = resourcePath.slice(0, segmentStart - 1)
  const navigationName = keyedSegment.slice(0, keyStart)
  const navigation = parseODataV2NavigationInfo(metadataXml, sourcePath, navigationName)
  if (!navigation?.targetEntitySet)
    return undefined

  return `/${navigation.targetEntitySet}${keyedSegment.slice(keyStart)}${resourcePath.slice(keyEnd + 1)}`
}
