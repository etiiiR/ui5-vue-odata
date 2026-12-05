import type { ODataV2ServiceAnnotations } from './v2Annotations'
import type { ODataV2ServiceMetadata } from './v2Metadata'

type MetadataRecord = Record<string, unknown>
type MetadataLoader = () => Promise<{ metadata: ODataV2ServiceMetadata, annotations: ODataV2ServiceAnnotations | null }>
type CodeListReader = (collectionPath: string, query: Record<string, number>) => Promise<readonly unknown[]>
type AnnotationProvider = () => ODataV2ServiceAnnotations | null
type ValueListRequester = (qualifiedPropertyNames: readonly string[]) => Promise<void>

/** One SAP currency or unit customizing entry loaded from a V2 code list. */
export interface ODataV2CodeListEntry {
  StandardCode?: string
  Text?: string
  UnitSpecificScale?: string | number
}

const sapDataNamespace = 'http://www.sap.com/Protocols/SAPData'

function record(value: unknown): MetadataRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as MetadataRecord : undefined
}

function records(value: unknown): MetadataRecord[] {
  return (Array.isArray(value) ? value : value === undefined ? [] : [value])
    .map(record)
    .filter((item): item is MetadataRecord => Boolean(item))
}

function metadataName(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function expressionPath(value: unknown, expression: 'Path' | 'String'): string | undefined {
  if (typeof value === 'string')
    return value
  const object = record(value)
  return metadataName(object?.[expression])
}

function nestedValue(value: unknown, path: string): unknown {
  let current = value
  for (const segment of path.split('/').filter(Boolean))
    current = record(current)?.[segment]
  return current
}

function qualifiedNameMatches(candidate: MetadataRecord, name: string): boolean {
  const namespace = metadataName(candidate.namespace)
  const alias = metadataName(candidate.alias)
  const parts = name.split('.')
  if (parts.length < 2)
    return parts.at(-1) === candidate.name
  const localName = parts.at(-1)
  const requestedNamespace = parts.slice(0, -1).join('.')
  return localName === candidate.name && (requestedNamespace === namespace || requestedNamespace === alias)
}

function extensionAnnotations(node: MetadataRecord): void {
  const extensions = records(node.extensions)
  for (const extension of extensions) {
    if (extension.namespace !== sapDataNamespace || typeof extension.name !== 'string')
      continue
    node[`sap:${extension.name}`] = extension.value
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const child = record(item)
        if (child)
          extensionAnnotations(child)
      }
    }
    else {
      const child = record(value)
      if (child && child !== node)
        extensionAnnotations(child)
    }
  }
}

function applyAnnotationTerms(target: MetadataRecord, terms: Record<string, unknown> | undefined): void {
  if (terms)
    Object.assign(target, terms)
}

function applyServiceAnnotations(metadata: MetadataRecord, annotations: ODataV2ServiceAnnotations | null): void {
  if (!annotations)
    return

  const schemas = records(record(metadata.dataServices)?.schema)
  for (const schema of schemas) {
    const namespace = metadataName(schema.namespace)
    if (!namespace)
      continue
    for (const entityType of records(schema.entityType)) {
      const typeName = `${namespace}.${String(entityType.name ?? '')}`
      applyAnnotationTerms(entityType, record(annotations[typeName]) as Record<string, unknown> | undefined)
      for (const property of records(entityType.property)) {
        const byType = record(annotations.propertyAnnotations?.[typeName])
        applyAnnotationTerms(property, record(byType?.[String(property.name ?? '')]) as Record<string, unknown> | undefined)
      }
      for (const navigation of records(entityType.navigationProperty)) {
        const byType = record(annotations.propertyAnnotations?.[typeName])
        applyAnnotationTerms(navigation, record(byType?.[String(navigation.name ?? '')]) as Record<string, unknown> | undefined)
      }
    }

    for (const container of records(schema.entityContainer)) {
      const containerName = `${namespace}.${String(container.name ?? '')}`
      const containerAnnotations = record(annotations.EntityContainer?.[containerName])
      applyAnnotationTerms(container, record(annotations[containerName]) as Record<string, unknown> | undefined)
      for (const entitySet of records(container.entitySet)) {
        applyAnnotationTerms(entitySet, record(containerAnnotations?.[String(entitySet.name ?? '')]) as Record<string, unknown> | undefined)
      }
      for (const functionImport of records(container.functionImport)) {
        const functionImportName = String(functionImport.name ?? '')
        const functionImportAnnotations = record(containerAnnotations?.[functionImportName])
        applyAnnotationTerms(functionImport, functionImportAnnotations)
        for (const parameter of records(functionImport.parameter)) {
          const parameterName = String(parameter.name ?? '')
          applyAnnotationTerms(parameter, record(containerAnnotations?.[`${functionImportName}/${parameterName}`]))
        }
      }
    }
  }
}

function pathDecorate(value: unknown, path: string): unknown {
  if (Array.isArray(value))
    return value.map((item, index) => pathDecorate(item, `${path}/${index}`))
  const object = record(value)
  if (!object)
    return value

  const result: MetadataRecord = {}
  for (const [name, child] of Object.entries(object))
    result[name] = pathDecorate(child, `${path}/${name}`)

  const pathElements = ['association', 'associationSet', 'complexType', 'entityContainer', 'entitySet', 'entityType', 'functionImport', 'navigationProperty', 'parameter', 'property', 'end']
  if (pathElements.some(name => path.includes(`/${name}/`)) && typeof result.name === 'string')
    result.$path = path
  return result
}

function metadataSnapshot(metadata: ODataV2ServiceMetadata, annotations: ODataV2ServiceAnnotations | null): ODataV2ServiceMetadata {
  const copy = JSON.parse(JSON.stringify(metadata)) as ODataV2ServiceMetadata
  extensionAnnotations(copy as MetadataRecord)
  applyServiceAnnotations(copy as MetadataRecord, annotations)
  return pathDecorate(copy, '') as ODataV2ServiceMetadata
}

function joinMetaPath(base: string, relative?: string): string | undefined {
  if (relative === undefined || relative === '')
    return base || '/'
  if (relative.startsWith('/'))
    return relative
  return `${base.replace(/\/+$/, '')}/${relative}`
}

function resolvePath(path: string | undefined, context?: ODataV2MetaContext | string): string | undefined {
  if (path?.startsWith('/'))
    return path
  const base = typeof context === 'string' ? context : context?.getPath()
  if (!base)
    return path ? undefined : '/'
  return joinMetaPath(base, path)
}

function valueAtPath(root: unknown, path: string): unknown {
  let value: unknown = root
  const segments = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  for (const segment of segments) {
    const object = record(value)
    const array = Array.isArray(value) ? value : undefined
    const indexSegment = segment.match(/^\[(\d+)\]$/)
    const key = indexSegment?.[1] ?? segment
    if (array) {
      const index = /^\d+$/.test(key) ? Number(key) : -1
      value = index >= 0 ? array[index] : undefined
    }
    else {
      value = object?.[key]
    }
    if (value === undefined)
      return undefined
  }
  return value
}

/** A read-only context into the loaded SAP OData V2 metadata tree. */
export class ODataV2MetaContext {
  constructor(readonly model: ODataV2MetaModel, private readonly path: string) {}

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

/** Read-only Vue-first facade over the SAP OData V2 metadata and annotation tree. */
export class ODataV2MetaModel {
  private metadata?: ODataV2ServiceMetadata
  private loading?: Promise<void>
  private loadError?: unknown
  private readonly codeListPromises = new Map<string, Promise<Record<string, ODataV2CodeListEntry> | null>>()
  private readonly codeListCollectionPromises = new Map<string, Promise<Record<string, ODataV2CodeListEntry>>>()
  private readonly valueListPromises = new Map<string, Promise<Record<string, unknown>>>()
  private pendingValueListRequests: Array<{
    key: string
    context: ODataV2MetaContext
    target: { kind: 'property' | 'parameter', owner: string, child: string }
    resolve: (value: Record<string, unknown>) => void
    reject: (error: unknown) => void
  }> = []

  private valueListFlushTimer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly load: MetadataLoader,
    private readonly readCodeList: CodeListReader,
    private readonly getAnnotations: AnnotationProvider,
    private readonly requestValueLists: ValueListRequester,
  ) {}

  loaded(): Promise<void> {
    if (!this.loading) {
      this.loading = this.load()
        .then(({ metadata, annotations }) => {
          this.metadata = metadataSnapshot(metadata, annotations)
          this.loadError = undefined
        })
        .catch((error: unknown) => {
          this.loading = undefined
          this.loadError = error
          throw error
        })
    }
    return this.loading
  }

  getObject<T = unknown>(path?: string, context?: ODataV2MetaContext | string): T | undefined {
    if (!this.metadata) {
      if (this.loadError !== undefined)
        throw this.loadError
      void this.loaded().catch(() => undefined)
      return undefined
    }
    const resolved = resolvePath(path, context)
    return resolved === undefined ? undefined : valueAtPath(this.metadata, resolved) as T | undefined
  }

  getProperty<T = unknown>(path?: string, context?: ODataV2MetaContext | string): T | undefined {
    return this.getObject<T>(path, context)
  }

  async requestObject<T = unknown>(path?: string, context?: ODataV2MetaContext | string): Promise<T | undefined> {
    await this.loaded()
    const resolved = resolvePath(path, context)
    return resolved === undefined ? undefined : valueAtPath(this.metadata, resolved) as T | undefined
  }

  createBindingContext(path?: string, context?: ODataV2MetaContext | string): ODataV2MetaContext | null {
    const resolved = resolvePath(path, context)
    if (!resolved)
      return null
    return this.getObject(resolved) === undefined ? null : new ODataV2MetaContext(this, resolved)
  }

  getMetaContext(dataPath: string): ODataV2MetaContext | null {
    if (!this.metadata) {
      void this.loaded().catch(() => undefined)
      return null
    }
    if (!dataPath)
      return null
    if (!dataPath.startsWith('/'))
      throw new Error(`Not an absolute path: ${dataPath}`)

    const parts = dataPath.split('/').filter(Boolean)
    const sourceName = parts.shift()?.split('(', 1)[0]
    if (!sourceName)
      return null
    const entitySet = this.getODataEntitySet(sourceName)
    let qualifiedType: string | undefined
    let currentType: MetadataRecord | null = null
    let currentPath: string | undefined
    if (entitySet) {
      qualifiedType = metadataName(entitySet.entityType)
      currentType = qualifiedType ? this.getODataEntityType(qualifiedType) : null
      currentPath = qualifiedType ? this.getODataEntityType(qualifiedType, true) : undefined
    }
    else {
      const functionImport = this.getODataFunctionImport(sourceName)
      const functionImportPath = this.getODataFunctionImport(sourceName, true)
      if (!functionImport || !functionImportPath)
        throw new Error(`Entity set or function import not found: ${sourceName}`)
      if (parts.length === 0)
        return new ODataV2MetaContext(this, functionImportPath)

      qualifiedType = metadataName(functionImport.returnType)
      if (qualifiedType?.startsWith('Collection(') && qualifiedType.endsWith(')'))
        qualifiedType = qualifiedType.slice('Collection('.length, -1)
      currentType = qualifiedType ? this.getODataEntityType(qualifiedType) ?? this.getODataComplexType(qualifiedType) : null
      const entityTypePath = qualifiedType ? this.getODataEntityType(qualifiedType, true) : undefined
      const complexTypePath = qualifiedType ? this.getODataComplexType(qualifiedType, true) : undefined
      currentPath = typeof entityTypePath === 'string' ? entityTypePath : typeof complexTypePath === 'string' ? complexTypePath : undefined
    }

    if (qualifiedType && !currentType)
      throw new Error(`Type not found: ${qualifiedType}`)
    while (parts.length) {
      const segment = parts[0]!.split('(', 1)[0]!
      if (!currentType)
        throw new Error(`Type not found: ${qualifiedType}`)
      const associationEnd = this.getODataAssociationEnd(currentType, segment)
      if (associationEnd) {
        const multiplicity = metadataName(associationEnd.multiplicity)
        if (multiplicity === '1' && parts[0] !== segment)
          throw new Error(`Multiplicity is 1: ${parts[0]}`)
        parts.shift()
        qualifiedType = metadataName(associationEnd.type)
        currentType = qualifiedType ? this.getODataEntityType(qualifiedType) : null
        currentPath = qualifiedType ? this.getODataEntityType(qualifiedType, true) : undefined
        continue
      }

      const propertyParts = parts.slice()
      const propertyPath = this.getODataProperty(currentType, propertyParts, true)
      if (propertyParts.length)
        throw new Error(`Property not found: ${propertyParts.join('/')}`)
      if (!propertyPath)
        throw new Error(`Property not found: ${segment}`)
      currentPath = typeof propertyPath === 'string' ? propertyPath : undefined
      parts.splice(0, parts.length)
    }
    return currentPath ? new ODataV2MetaContext(this, currentPath) : null
  }

  getFunctionImportParameterContext(functionName: string, parameterName: string): ODataV2MetaContext {
    const functionImportPath = this.getODataFunctionImport(functionName, true)
    if (typeof functionImportPath !== 'string')
      throw new Error(`Function import "${functionName}" not found`)
    const functionImport = record(this.getObject(functionImportPath))
    const parameters = records(functionImport?.parameter)
    const index = parameters.findIndex(parameter => parameter.name === parameterName)
    if (index < 0)
      throw new Error(`Parameter "${parameterName}" not found for function import "${functionName}"`)
    const context = this.createBindingContext(`${functionImportPath}/parameter/${index}`)
    if (!context)
      throw new Error(`Metadata context not found for function import parameter "${parameterName}"`)
    return context
  }

  getODataValueLists(propertyOrParameterContext: ODataV2MetaContext): Promise<Record<string, unknown>> {
    const path = propertyOrParameterContext.getPath()
    const isProperty = /^\/dataServices\/schema\/\d+\/(?:complexType|entityType)\/\d+\/property\/\d+$/.test(path)
    const isFunctionParameter = /^\/dataServices\/schema\/\d+\/entityContainer\/\d+\/functionImport\/\d+\/parameter\/\d+$/.test(path)
    if (!isProperty && !isFunctionParameter)
      throw new Error(`"${path}" neither references a property nor a function import parameter`)
    return this.loaded().then(() => {
      const property = record(propertyOrParameterContext.getObject())
      const target = this.getAnnotationTarget(path, isProperty ? 'property' : 'parameter')
      const valueLists = this.readValueLists(property, target)
      const defaultValueList = record(valueLists[''])
      const collectionPath = expressionPath(defaultValueList?.CollectionPath, 'String')
      if (collectionPath && this.getODataEntitySet(collectionPath))
        return valueLists
      if (!property?.['sap:value-list'] || !target)
        return valueLists
      return this.queueValueListRequest(propertyOrParameterContext, target)
    })
  }

  private readValueLists(
    property: MetadataRecord | undefined,
    target?: { kind: 'property' | 'parameter', owner: string, child: string },
  ): Record<string, unknown> {
    const valueLists: Record<string, unknown> = {}
    const candidates = {
      ...property,
      ...(target ? this.readTargetAnnotations(target) : {}),
    }
    for (const [name, value] of Object.entries(candidates)) {
      const match = /^com\.sap\.vocabularies\.Common\.v1\.ValueList(?:#(.*))?$/.exec(name)
      if (match)
        valueLists[match[1] ?? ''] = value
    }
    return valueLists
  }

  private readTargetAnnotations(target: { kind: 'property' | 'parameter', owner: string, child: string }): MetadataRecord {
    const annotations = this.getAnnotations()
    const terms = target.kind === 'property'
      ? record(record(annotations?.propertyAnnotations)?.[target.owner])?.[target.child]
      : record(record(annotations?.EntityContainer)?.[target.owner])?.[target.child]
    return record(terms) ?? {}
  }

  private getAnnotationTarget(path: string, kind: 'property' | 'parameter'): { kind: 'property' | 'parameter', owner: string, child: string } | undefined {
    const propertyMatch = /^\/dataServices\/schema\/(\d+)\/(complexType|entityType)\/(\d+)\/property\/(\d+)$/.exec(path)
    const parameterMatch = /^\/dataServices\/schema\/(\d+)\/entityContainer\/(\d+)\/functionImport\/(\d+)\/parameter\/(\d+)$/.exec(path)
    if (kind === 'property' && propertyMatch) {
      const [, schemaIndex, typeKind, typeIndex, propertyIndex] = propertyMatch
      const schema = record(this.getObject(`/dataServices/schema/${schemaIndex}`))
      const type = record(this.getObject(`/dataServices/schema/${schemaIndex}/${typeKind}/${typeIndex}`))
      const property = record(this.getObject(path))
      if (!schema || !type || !property)
        return undefined
      return {
        kind,
        owner: `${String(schema.namespace ?? '')}.${String(type.name ?? '')}`,
        child: String(property.name ?? propertyIndex),
      }
    }
    if (kind === 'parameter' && parameterMatch) {
      const [, schemaIndex, containerIndex, functionIndex] = parameterMatch
      const schema = record(this.getObject(`/dataServices/schema/${schemaIndex}`))
      const container = record(this.getObject(`/dataServices/schema/${schemaIndex}/entityContainer/${containerIndex}`))
      const functionImport = record(this.getObject(`${path.slice(0, path.lastIndexOf('/parameter/'))}`))
      const parameter = record(this.getObject(path))
      if (!schema || !container || !functionImport || !parameter)
        return undefined
      return {
        kind,
        owner: `${String(schema.namespace ?? '')}.${String(container.name ?? '')}`,
        child: `${String(functionImport.name ?? functionIndex)}/${String(parameter.name ?? '')}`,
      }
    }
    return undefined
  }

  private queueValueListRequest(
    context: ODataV2MetaContext,
    target: { kind: 'property' | 'parameter', owner: string, child: string },
  ): Promise<Record<string, unknown>> {
    const key = `${target.owner}/${target.child}`
    const cached = this.valueListPromises.get(key)
    if (cached)
      return cached

    let resolve!: (value: Record<string, unknown>) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<Record<string, unknown>>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    this.valueListPromises.set(key, promise)
    this.pendingValueListRequests.push({ key, context, target, resolve, reject })
    if (this.valueListFlushTimer === undefined) {
      this.valueListFlushTimer = setTimeout(() => {
        this.valueListFlushTimer = undefined
        void this.flushValueListRequests()
      }, 0)
    }
    return promise
  }

  private async flushValueListRequests(): Promise<void> {
    const requests = this.pendingValueListRequests
    this.pendingValueListRequests = []
    if (!requests.length)
      return
    const names = [...new Set(requests.map(request => request.key))].sort()
    try {
      await this.requestValueLists(names)
      for (const request of requests) {
        const valueLists = this.readValueLists(record(request.context.getObject()), request.target)
        if (!Object.keys(valueLists).length)
          throw new Error(`No value lists returned for ${request.key}`)
        request.resolve(valueLists)
      }
    }
    catch (error) {
      for (const request of requests)
        request.reject(error)
    }
  }

  getODataEntityContainer(): MetadataRecord | null
  getODataEntityContainer(asPath: false): MetadataRecord | null
  getODataEntityContainer(asPath: true): string | undefined
  getODataEntityContainer(asPath: boolean): MetadataRecord | string | null | undefined
  getODataEntityContainer(asPath = false): MetadataRecord | string | null | undefined {
    const schemas = records(record(this.metadata?.dataServices)?.schema)
    let found: { container: MetadataRecord, path: string } | undefined
    for (const [schemaIndex, schema] of schemas.entries()) {
      for (const [containerIndex, container] of records(schema.entityContainer).entries()) {
        if (container.isDefaultEntityContainer === 'true')
          found = { container, path: `/dataServices/schema/${schemaIndex}/entityContainer/${containerIndex}` }
      }
    }
    if (!found && schemas.length === 1) {
      const containers = records(schemas[0]!.entityContainer)
      if (containers.length === 1)
        found = { container: containers[0]!, path: '/dataServices/schema/0/entityContainer/0' }
    }
    return found ? asPath ? found.path : found.container : asPath ? undefined : null
  }

  getODataEntitySet(name: string): MetadataRecord | null
  getODataEntitySet(name: string, asPath: false): MetadataRecord | null
  getODataEntitySet(name: string, asPath: true): string | undefined
  getODataEntitySet(name: string, asPath: boolean): MetadataRecord | string | null | undefined
  getODataEntitySet(name: string, asPath = false): MetadataRecord | string | null | undefined {
    const containerPath = this.getODataEntityContainer(true)
    const container = this.getODataEntityContainer()
    const entitySets = records(container && typeof container === 'object' ? container.entitySet : undefined)
    const index = entitySets.findIndex(entitySet => entitySet.name === name)
    if (index < 0 || typeof containerPath !== 'string')
      return asPath ? undefined : null
    return asPath ? `${containerPath}/entitySet/${index}` : entitySets[index]
  }

  getODataEntityType(name: string): MetadataRecord | null
  getODataEntityType(name: string, asPath: false): MetadataRecord | null
  getODataEntityType(name: string, asPath: true): string | undefined
  getODataEntityType(name: string, asPath: boolean): MetadataRecord | string | null | undefined
  getODataEntityType(name: string, asPath = false): MetadataRecord | string | null | undefined {
    return this.findType(name, 'entityType', asPath)
  }

  getODataComplexType(name: string): MetadataRecord | null
  getODataComplexType(name: string, asPath: false): MetadataRecord | null
  getODataComplexType(name: string, asPath: true): string | undefined
  getODataComplexType(name: string, asPath: boolean): MetadataRecord | string | null | undefined
  getODataComplexType(name: string, asPath = false): MetadataRecord | string | null | undefined {
    return this.findType(name, 'complexType', asPath)
  }

  getODataFunctionImport(name: string): MetadataRecord | null
  getODataFunctionImport(name: string, asPath: false): MetadataRecord | null
  getODataFunctionImport(name: string, asPath: true): string | undefined
  getODataFunctionImport(name: string, asPath: boolean): MetadataRecord | string | null | undefined
  getODataFunctionImport(name: string, asPath = false): MetadataRecord | string | null | undefined {
    const [containerName, importName] = name.includes('/') ? name.split('/', 2) : [undefined, name]
    let containerPath: string | undefined
    let container: MetadataRecord | null
    if (containerName) {
      const entry = this.findNamedElement('entityContainer', containerName)
      containerPath = entry?.path
      container = entry?.value ?? null
    }
    else {
      const defaultPath = this.getODataEntityContainer(true)
      containerPath = typeof defaultPath === 'string' ? defaultPath : undefined
      const defaultContainer = this.getODataEntityContainer()
      container = defaultContainer && typeof defaultContainer === 'object' ? defaultContainer : null
    }
    if (!container || !containerPath)
      return asPath ? undefined : null
    const imports = records(container.functionImport)
    const index = imports.findIndex(item => item.name === importName)
    if (index < 0)
      return asPath ? undefined : null
    return asPath ? `${containerPath}/functionImport/${index}` : imports[index]
  }

  private* typeHierarchy(type: MetadataRecord | null | undefined): IterableIterator<MetadataRecord> {
    const seen = new Set<MetadataRecord>()
    while (type && !seen.has(type)) {
      seen.add(type)
      yield type
      const base = metadataName(type.baseType)
      type = base ? this.getODataEntityType(base) ?? this.getODataComplexType(base) : undefined
    }
  }

  private findNavigationProperty(type: MetadataRecord | null | undefined, name: string): MetadataRecord | undefined {
    for (const current of this.typeHierarchy(type)) {
      const navigation = records(current.navigationProperty).find(item => item.name === name)
      if (navigation)
        return navigation
    }
  }

  getODataAssociationEnd(entityType: MetadataRecord | null | undefined, name: string): MetadataRecord | null {
    const navigation = this.findNavigationProperty(entityType, name)
    if (!navigation)
      return null
    const relationship = metadataName(navigation.relationship)
    const association = relationship ? this.findNamedElement('association', relationship)?.value : undefined
    return records(association?.end).find(item => item.role === navigation.toRole) ?? null
  }

  getODataAssociationSetEnd(entityType: MetadataRecord | null | undefined, name: string): MetadataRecord | null {
    const navigation = this.findNavigationProperty(entityType, name)
    const association = metadataName(navigation?.relationship)
    if (!association)
      return null
    const container = this.getODataEntityContainer()
    const associationNode = this.findNamedElement('association', association)
    const associationSets = records(container && typeof container === 'object' ? container.associationSet : undefined)
    const associationSet = associationSets.find((item) => {
      const associationSetName = metadataName(item.association)
      return associationSetName === association || Boolean(associationSetName && associationNode && this.findNamedElement('association', associationSetName)?.path === associationNode.path)
    })
    return records(associationSet?.end).find(item => item.role === navigation?.toRole) ?? null
  }

  getODataProperty(entityType: MetadataRecord | null | undefined, name: string | string[]): MetadataRecord | null
  getODataProperty(entityType: MetadataRecord | null | undefined, name: string | string[], asPath: false): MetadataRecord | null
  getODataProperty(entityType: MetadataRecord | null | undefined, name: string | string[], asPath: true): string | undefined
  getODataProperty(entityType: MetadataRecord | null | undefined, name: string | string[], asPath: boolean): MetadataRecord | string | null | undefined
  getODataProperty(entityType: MetadataRecord | null | undefined, name: string | string[], asPath = false): MetadataRecord | string | null | undefined {
    const parts = Array.isArray(name) ? name : [name]
    let currentType = entityType
    let property: MetadataRecord | undefined
    let propertyPath: string | undefined
    while (currentType && parts.length) {
      const owner = [...this.typeHierarchy(currentType)].find(type => records(type.property).some(item => item.name === parts[0]))
      if (!owner)
        break
      const properties = records(owner.property)
      const index = properties.findIndex(item => item.name === parts[0])
      parts.shift()
      property = properties[index]
      const typePath = metadataName(owner.$path)
      propertyPath = typePath ? `${typePath}/property/${index}` : undefined
      if (parts.length) {
        const typeName = metadataName(property.type)
        currentType = typeName ? this.getODataComplexType(typeName) as MetadataRecord | null : null
      }
    }
    return asPath ? propertyPath : property ?? null
  }

  /** Request SAP's currency customizing declared by the V2 service metadata. */
  requestCurrencyCodes(): Promise<Record<string, ODataV2CodeListEntry> | null> {
    return this.requestCodeList('CurrencyCodes')
  }

  /** Request SAP's unit-of-measure customizing declared by the V2 service metadata. */
  requestUnitsOfMeasure(): Promise<Record<string, ODataV2CodeListEntry> | null> {
    return this.requestCodeList('UnitsOfMeasure')
  }

  refresh(): never {
    throw new Error('Unsupported operation: ODataMetaModel#refresh')
  }

  private requestCodeList(term: 'CurrencyCodes' | 'UnitsOfMeasure'): Promise<Record<string, ODataV2CodeListEntry> | null> {
    const cached = this.codeListPromises.get(term)
    if (cached)
      return cached.then(codeList => codeList ? { ...codeList } : null)

    const request = this.loadCodeList(term)
    this.codeListPromises.set(term, request)
    return request.then(codeList => codeList ? { ...codeList } : null)
  }

  private async loadCodeList(term: 'CurrencyCodes' | 'UnitsOfMeasure'): Promise<Record<string, ODataV2CodeListEntry> | null> {
    await this.loaded()
    const annotationName = `com.sap.vocabularies.CodeList.v1.${term}`
    const container = this.getODataEntityContainer()
    const annotation = record(container?.[annotationName])
    const serviceUrl = expressionPath(annotation?.Url, 'String')
    if (!annotation || !serviceUrl)
      return null
    if (serviceUrl !== './$metadata')
      throw new Error(`${annotationName}/Url must be './$metadata'.`)

    const collectionPath = expressionPath(annotation.CollectionPath, 'String')
    if (!collectionPath || collectionPath.startsWith('/') || collectionPath.split('/').some(segment => segment === '.' || segment === '..') || /[?#]/.test(collectionPath))
      throw new Error(`${annotationName}/CollectionPath must be a relative entity set path.`)

    const entitySetName = collectionPath.split('/').at(-1)!
    const entitySet = this.getODataEntitySet(entitySetName)
    const entityTypeName = metadataName(entitySet?.entityType)
    const entityType = entityTypeName ? this.getODataEntityType(entityTypeName) : null
    if (!entitySet || !entityType)
      throw new Error(`Code list entity set or type not found: ${collectionPath}`)

    let codePath: string | undefined
    const alternateKeys = records(entityType['Org.OData.Core.V1.AlternateKeys'])
    if (alternateKeys.length) {
      if (alternateKeys.length !== 1)
        throw new Error(`Single alternative expected: ${collectionPath}/Org.OData.Core.V1.AlternateKeys`)
      const keys = records(alternateKeys[0]!.Key)
      if (keys.length !== 1)
        throw new Error(`Single key expected: ${collectionPath}/Org.OData.Core.V1.AlternateKeys/0/Key`)
      codePath = expressionPath(record(keys[0]!.Name)?.Path ?? keys[0]!.Name, 'Path')
    }
    else {
      const keyProperties = records(record(entityType.key)?.propertyRef)
      if (keyProperties.length !== 1)
        throw new Error(`Single key expected: ${collectionPath}`)
      codePath = metadataName(keyProperties[0]!.name)
    }
    if (!codePath)
      throw new Error(`Code list key path is missing: ${collectionPath}`)

    const keyMetadata = this.getODataProperty(entityType, codePath.split('/'))
    if (!keyMetadata)
      throw new Error(`Code list key property not found: ${collectionPath}/${codePath}`)
    const textPath = expressionPath(keyMetadata['com.sap.vocabularies.Common.v1.Text'], 'Path')
    const scalePath = expressionPath(keyMetadata['com.sap.vocabularies.Common.v1.UnitSpecificScale'], 'Path')
    const standardCodePath = expressionPath(keyMetadata['com.sap.vocabularies.CodeList.v1.StandardCode'], 'Path')
    if (!textPath || !scalePath)
      throw new Error(`Code list key annotations Common.Text and Common.UnitSpecificScale are required: ${collectionPath}/${codePath}`)

    const cachedCollection = this.codeListCollectionPromises.get(collectionPath)
    if (cachedCollection)
      return cachedCollection
    const request = this.readCodeList(collectionPath, { $skip: 0, $top: 5000 }).then((rows) => {
      const result: Record<string, ODataV2CodeListEntry> = {}
      for (const row of rows) {
        const code = nestedValue(row, codePath)
        if (code === undefined || code === null)
          continue
        const unitSpecificScale = nestedValue(row, scalePath)
        if (unitSpecificScale === null)
          continue
        const entry: ODataV2CodeListEntry = {
          Text: nestedValue(row, textPath) as string | undefined,
          UnitSpecificScale: unitSpecificScale as string | number | undefined,
        }
        if (standardCodePath)
          entry.StandardCode = nestedValue(row, standardCodePath) as string | undefined
        result[String(code)] = entry
      }
      return result
    })
    this.codeListCollectionPromises.set(collectionPath, request)
    return request
  }

  private findType(name: string, kind: 'entityType' | 'complexType', asPath: boolean): MetadataRecord | string | null | undefined {
    const schemas = records(record(this.metadata?.dataServices)?.schema)
    for (const [schemaIndex, schema] of schemas.entries()) {
      const type = records(schema[kind])
      const index = type.findIndex(candidate => qualifiedNameMatches({ ...candidate, namespace: schema.namespace, alias: schema.alias }, name))
      if (index >= 0)
        return asPath ? `/dataServices/schema/${schemaIndex}/${kind}/${index}` : type[index]
    }
    return asPath ? undefined : null
  }

  private findNamedElement(kind: 'entityContainer' | 'association', name: string): { value: MetadataRecord, path: string } | undefined {
    const schemas = records(record(this.metadata?.dataServices)?.schema)
    for (const [schemaIndex, schema] of schemas.entries()) {
      for (const [index, item] of records(schema[kind]).entries()) {
        const fullName = `${String(schema.namespace ?? '')}.${String(item.name ?? '')}`
        const aliasName = `${String(schema.alias ?? '')}.${String(item.name ?? '')}`
        if (name === item.name || name === fullName || name === aliasName) {
          return {
            value: item,
            path: `/dataServices/schema/${schemaIndex}/${kind}/${index}`,
          }
        }
      }
    }
    return undefined
  }
}
