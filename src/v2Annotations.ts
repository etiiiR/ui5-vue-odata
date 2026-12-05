import type { ODataV2ServiceMetadata } from './v2Metadata'

export interface ODataV2ServiceAnnotations {
  [target: string]: unknown
  propertyAnnotations?: Record<string, Record<string, Record<string, unknown>>>
  EntityContainer?: Record<string, Record<string, Record<string, unknown>>>
  annotationReferences?: Record<string, string | Record<string, string>>
  termDefinitions?: Record<string, string>
  annotationsAtArrays?: Array<Array<string | number>>
}

export interface ODataV2AnnotationSourceResult {
  type: 'url' | 'xml'
  data?: string
  xml: string
  annotations: ODataV2ServiceAnnotations
}

export type ODataV2AnnotationLoadResult = ODataV2AnnotationSourceResult | Error

function elementChildren(element: Element): Element[] {
  return Array.from(element.children)
}

function descendantsByName(element: Document, localName: string): Element[] {
  return Array.from(element.getElementsByTagName('*')).filter(node => node.localName === localName)
}

function aliasesFor(document: Document): Map<string, string> {
  const aliases = new Map<string, string>()
  for (const schema of descendantsByName(document, 'Schema')) {
    const alias = schema.getAttribute('Alias')
    const namespace = schema.getAttribute('Namespace')
    if (alias && namespace)
      aliases.set(alias, namespace)
  }
  for (const include of descendantsByName(document, 'Include')) {
    const alias = include.getAttribute('Alias')
    const namespace = include.getAttribute('Namespace')
    if (alias && namespace)
      aliases.set(alias, namespace)
  }
  return aliases
}

function expandAliases(value: string, aliases: Map<string, string>): string {
  let result = value
  for (const [alias, namespace] of [...aliases].sort(([left], [right]) => right.length - left.length)) {
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    result = result.replace(new RegExp(`(^|[\\s/])${escapedAlias}\\.`, 'g'), `$1${namespace}.`)
  }
  return result
}

function expressionAttributes(element: Element, aliases: Map<string, string>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:') || ['Term', 'Qualifier', 'Target', 'Property', 'Type'].includes(attribute.localName))
      continue
    const value = attribute.localName === 'EnumMember'
      ? attribute.value.split(/\s+/).map(part => expandAliases(part, aliases)).join(' ')
      : attribute.localName === 'Type'
        ? expandAliases(attribute.value, aliases)
        : attribute.value
    result[attribute.localName] = value
  }
  return result
}

function annotationTerm(element: Element, inheritedQualifier: string | null, aliases: Map<string, string>): string | undefined {
  const term = element.getAttribute('Term')
  if (!term)
    return undefined
  const qualifier = element.getAttribute('Qualifier') || inheritedQualifier
  return `${expandAliases(term, aliases)}${qualifier ? `#${qualifier}` : ''}`
}

function expressionValue(element: Element, aliases: Map<string, string>): unknown {
  const name = element.localName
  const children = elementChildren(element)
  if (name === 'Annotation' || name === 'PropertyValue') {
    for (const [attribute, parser] of [
      ['String', (value: string) => value],
      ['Bool', (value: string) => value.toLowerCase() === 'true'],
      ['Int', (value: string) => Number(value)],
      ['Decimal', (value: string) => Number(value)],
      ['Float', (value: string) => Number(value)],
      ['EnumMember', (value: string) => value.split(/\s+/).map(part => expandAliases(part, aliases)).join(' ')],
      ['Path', (value: string) => expandAliases(value, aliases)],
      ['PropertyPath', (value: string) => expandAliases(value, aliases)],
      ['NavigationPropertyPath', (value: string) => expandAliases(value, aliases)],
      ['AnnotationPath', (value: string) => expandAliases(value, aliases)],
    ] as const) {
      const value = element.getAttribute(attribute)
      if (value !== null)
        return parser(value)
    }
  }
  if (name === 'Null')
    return null
  if (name === 'Collection')
    return children.map(child => expressionValue(child, aliases))
  if (name === 'Record') {
    const value: Record<string, unknown> = {}
    const recordType = element.getAttribute('Type')
    if (recordType)
      value.RecordType = expandAliases(recordType, aliases)
    for (const child of children) {
      if (child.localName === 'PropertyValue') {
        const property = child.getAttribute('Property')
        if (property)
          value[property] = expressionValue(child, aliases)
      }
      else if (child.localName === 'Annotation') {
        const term = annotationTerm(child, null, aliases)
        if (term)
          value[term] = expressionValue(child, aliases)
      }
      else {
        value[child.localName] = expressionValue(child, aliases)
      }
    }
    return { ...expressionAttributes(element, aliases), ...value }
  }
  if (children.length === 1 && ['Record', 'Collection'].includes(children[0]!.localName))
    return expressionValue(children[0]!, aliases)
  if (children.length === 0) {
    if (['String', 'Path', 'PropertyPath', 'NavigationPropertyPath', 'AnnotationPath', 'EnumMember'].includes(name)) {
      const text = element.textContent ?? ''
      return ['String'].includes(name) ? text : expandAliases(text.trim(), aliases)
    }
    if (name === 'Bool')
      return (element.textContent ?? '').trim().toLowerCase() === 'true'
    if (['Int', 'Float', 'Decimal'].includes(name))
      return Number((element.textContent ?? '').trim())
    return { [name]: element.textContent ?? '', ...expressionAttributes(element, aliases) }
  }
  const value: Record<string, unknown> = {}
  for (const child of children) {
    if (child.localName === 'Annotation') {
      const term = annotationTerm(child, null, aliases)
      if (term)
        value[term] = expressionValue(child, aliases)
    }
    else {
      const childValue = expressionValue(child, aliases)
      value[child.localName] = childValue
    }
  }
  return { ...expressionAttributes(element, aliases), ...value }
}

function entityContainerNames(metadata?: ODataV2ServiceMetadata): Set<string> {
  const names = new Set<string>()
  for (const schema of metadata?.dataServices?.schema ?? []) {
    const namespace = typeof schema.namespace === 'string' ? schema.namespace : ''
    const containers = schema.entityContainer
    if (!Array.isArray(containers))
      continue
    for (const container of containers) {
      const name = typeof container.name === 'string' ? container.name : ''
      if (namespace && name)
        names.add(`${namespace}.${name}`)
    }
  }
  return names
}

function mergeTerm(target: Record<string, unknown>, term: string, value: unknown): void {
  if (Array.isArray(value)) {
    target[term] = value.slice()
  }
  else if (value && typeof value === 'object') {
    const current = target[term]
    target[term] = { ...(current && typeof current === 'object' && !Array.isArray(current) ? current as Record<string, unknown> : {}), ...value as Record<string, unknown> }
  }
  else {
    target[term] = value
  }
}

function mergeTermMaps(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [term, value] of Object.entries(source))
    mergeTerm(target, term, value)
}

function mergeNestedTermMaps(target: Record<string, Record<string, Record<string, unknown>>>, source: Record<string, Record<string, Record<string, unknown>>>): void {
  for (const [typeName, paths] of Object.entries(source)) {
    target[typeName] ??= {}
    for (const [path, terms] of Object.entries(paths)) {
      target[typeName]![path] ??= {}
      mergeTermMaps(target[typeName]![path]!, terms)
    }
  }
}

/** Parse SAP's V2 model annotation map from a CSDL XML metadata or annotation document. */
export function parseODataV2ServiceAnnotations(xml: string, metadata?: ODataV2ServiceMetadata): ODataV2ServiceAnnotations {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData V2 annotations require a DOMParser implementation.')
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (descendantsByName(document, 'parsererror').length > 0)
    throw new Error('There were errors parsing the OData V2 annotation XML.')

  const aliases = aliasesFor(document)
  const annotations: ODataV2ServiceAnnotations = {}
  const containers = entityContainerNames(metadata)

  for (const reference of descendantsByName(document, 'Reference')) {
    const uri = reference.getAttribute('Uri')
    if (!uri)
      continue
    for (const include of elementChildren(reference).filter(child => child.localName === 'IncludeAnnotations')) {
      const termNamespace = include.getAttribute('TermNamespace')
      const targetNamespace = include.getAttribute('TargetNamespace')
      if (!termNamespace)
        continue
      if (targetNamespace) {
        const target = annotations.annotationReferences ??= {}
        const byTarget = target[targetNamespace]
        const entries = byTarget && typeof byTarget === 'object' ? byTarget as Record<string, string> : {}
        entries[termNamespace] = uri
        target[targetNamespace] = entries
      }
      else {
        (annotations.annotationReferences ??= {})[termNamespace] = uri
      }
    }
  }

  for (const schema of descendantsByName(document, 'Schema')) {
    const namespace = schema.getAttribute('Namespace')
    const alias = schema.getAttribute('Alias')
    if (!namespace || !alias)
      continue
    for (const term of elementChildren(schema).filter(child => child.localName === 'Term')) {
      const name = term.getAttribute('Name')
      const type = term.getAttribute('Type')
      if (name && type)
        (annotations.termDefinitions ??= {})[`@${alias}.${name}`] = expandAliases(type, aliases)
    }
  }

  for (const group of descendantsByName(document, 'Annotations')) {
    const rawTarget = group.getAttribute('Target')
    if (!rawTarget)
      continue
    const target = expandAliases(rawTarget, aliases)
    const qualifier = group.getAttribute('Qualifier')
    const parentTarget = target.split('/', 1)[0]!
    const isContainer = containers.has(parentTarget)
    for (const annotation of elementChildren(group).filter(child => child.localName === 'Annotation')) {
      const term = annotationTerm(annotation, qualifier, aliases)
      if (!term)
        continue
      const value = expressionValue(annotation, aliases)
      const slash = target.indexOf('/')
      if (slash >= 0) {
        const owner = target.slice(0, slash)
        const propertyPath = target.slice(slash + 1)
        const map = isContainer
          ? (annotations.EntityContainer ??= {})
          : (annotations.propertyAnnotations ??= {})
        const byOwner = map[owner] ??= {}
        const byPath = byOwner[propertyPath] ??= {}
        mergeTerm(byPath, term, value)
      }
      else {
        const byTarget = annotations[target] && typeof annotations[target] === 'object'
          ? annotations[target] as Record<string, unknown>
          : (annotations[target] = {}) as Record<string, unknown>
        mergeTerm(byTarget, term, value)
      }
    }
  }

  return annotations
}

/** Merge annotations by target and term; later annotation files override earlier metadata values. */
export function mergeODataV2ServiceAnnotations(target: ODataV2ServiceAnnotations, source: ODataV2ServiceAnnotations): ODataV2ServiceAnnotations {
  const special = new Set(['propertyAnnotations', 'EntityContainer'])
  for (const [targetName, value] of Object.entries(source)) {
    if (special.has(targetName)) {
      const current = target[targetName] && typeof target[targetName] === 'object'
        ? target[targetName] as Record<string, Record<string, Record<string, unknown>>>
        : {}
      const incoming = value && typeof value === 'object'
        ? value as Record<string, Record<string, Record<string, unknown>>>
        : {}
      mergeNestedTermMaps(current, incoming)
      target[targetName] = current
    }
    else if (targetName === 'annotationsAtArrays' && Array.isArray(value)) {
      target.annotationsAtArrays = [...(target.annotationsAtArrays ?? []), ...value]
    }
    else if (targetName === 'annotationReferences' && value && typeof value === 'object') {
      const references = target.annotationReferences ??= {}
      for (const [namespace, entry] of Object.entries(value as Record<string, string | Record<string, string>>)) {
        if (entry && typeof entry === 'object')
          references[namespace] = { ...(references[namespace] as Record<string, string> | undefined), ...entry }
        else
          references[namespace] = entry
      }
    }
    else if (targetName === 'termDefinitions' && value && typeof value === 'object') {
      target.termDefinitions = { ...(target.termDefinitions ?? {}), ...value as Record<string, string> }
    }
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const current = target[targetName] && typeof target[targetName] === 'object'
        ? target[targetName] as Record<string, unknown>
        : {}
      mergeTermMaps(current, value as Record<string, unknown>)
      target[targetName] = current
    }
    else if (Array.isArray(value)) {
      target[targetName] = value.slice()
    }
    else {
      target[targetName] = value
    }
  }
  return target
}
