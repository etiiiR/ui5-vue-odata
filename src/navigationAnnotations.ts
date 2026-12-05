import type { ODataV2Model } from './v2'
import type { ODataV4Model } from './v4'

/** The unavailable actions per semantic object (Common.v1.SemanticObjectUnavailableActions). */
export type Ui5SemanticObjectUnavailableActions = Record<string, string[]>
/** The attribute mappings per semantic object (Common.v1.SemanticObjectMapping): { semanticObject: { localProperty: semanticAttribute } }. */
export type Ui5SemanticObjectMappings = Record<string, Record<string, string>>

const common = 'com.sap.vocabularies.Common.v1'
const communication = 'com.sap.vocabularies.Communication.v1'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string')
    return value
  const candidate = record(value).String ?? record(value).$String
  return typeof candidate === 'string' ? candidate : undefined
}

function path(value: unknown): string | undefined {
  const candidate = record(value).PropertyPath ?? record(value).$PropertyPath ?? record(value).Path ?? record(value).$Path
  return typeof candidate === 'string' ? candidate : undefined
}

function contextValue(context: Record<string, unknown> | null | undefined, property: string) {
  return property.split('/').reduce<unknown>((value, segment) => record(value)[segment], context)
}

function annotatedValue(value: unknown, context: Record<string, unknown> | null | undefined) {
  const property = path(value)
  return property ? text(contextValue(context, property)) : text(value)
}

async function metadataAt(model: ODataV2Model | ODataV4Model, dataPath: string) {
  if (model.version === '4.0') {
    const meta = (model as ODataV4Model).getMetaModel()
    return record(await meta.requestObject(meta.getMetaPath(dataPath)))
  }
  const meta = (model as ODataV2Model).getMetaModel()
  await meta.loaded()
  return record(meta.getMetaContext(dataPath)?.getObject())
}

function annotation(node: Record<string, unknown>, name: string, qualifier = '') {
  const term = qualifier ? `${name}#${qualifier}` : name
  return node[`@${term}`] ?? node[term]
}

export async function retrieveUi5NavigationAnnotations(options: {
  model: ODataV2Model | ODataV4Model
  fieldPath: string
  semanticObject?: string
  context?: Record<string, unknown> | null
  contactPath?: string
}) {
  const [node, contactNode] = await Promise.all([
    metadataAt(options.model, options.fieldPath),
    options.contactPath ? metadataAt(options.model, options.contactPath) : {},
  ])
  const qualifiers = new Set([''])
  for (const key of Object.keys(node)) {
    const [name, qualifier] = key.replace(/^@/, '').split('#')
    if (name === `${common}.SemanticObject` && qualifier)
      qualifiers.add(qualifier)
  }
  const mappings: Ui5SemanticObjectMappings = {}
  const unavailableActions: Ui5SemanticObjectUnavailableActions = {}
  for (const qualifier of qualifiers) {
    const semantic = annotatedValue(annotation(node, `${common}.SemanticObject`, qualifier), options.context) ?? (!qualifier ? options.semanticObject : undefined)
    if (!semantic)
      continue
    const entries = annotation(node, `${common}.SemanticObjectMapping`, qualifier)
    if (Array.isArray(entries)) {
      mappings[semantic] = Object.fromEntries(entries.flatMap((entry) => {
        const property = record(entry).LocalProperty
        const local = path(property) ?? text(property)
        const target = text(record(entry).SemanticObjectProperty)
        return local && target ? [[local, target]] : []
      }))
    }
    const actions = annotation(node, `${common}.SemanticObjectUnavailableActions`, qualifier)
    if (Array.isArray(actions))
      unavailableActions[semantic] = actions.map(text).filter((value): value is string => value !== undefined)
  }
  const contact = record(annotation(contactNode, `${communication}.Contact`))
  const details = ['fn', 'title', 'org', 'role'].flatMap(key => annotatedValue(contact[key], options.context) ?? [])
  for (const [key, valueKey] of [['tel', 'uri'], ['email', 'address']] as const) {
    const entries = contact[key]
    if (Array.isArray(entries))
      details.push(...entries.flatMap(entry => annotatedValue(record(entry)[valueKey], options.context) ?? []))
  }
  return { mappings, unavailableActions, contactDetails: details }
}
