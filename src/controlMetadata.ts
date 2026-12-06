import type { MaybeRefOrGetter } from 'vue'
import type { ODataActionParameterVisibilityExpression } from './actionParameterVisibility'
import type { ODataAnalyticalChartConfig } from './analyticalSeries'
import type { ODataDraftRowMetadata } from './draftStatus'
import type { ODataFilterCondition, ODataFilterConditions, ODataFilterExpression } from './filterConditions'
import type { ODataContext, ODataSideEffectPathExpression, ODataSorter } from './model'
import type { ODataV2Model } from './v2'
import type { ODataV4Model } from './v4'
import { computed, shallowRef, toValue, watch } from 'vue'
import { odataAnalyticalAggregationMethods } from './analyticalSeries'
import { formatODataDisplayValue } from './displayFormat'
import { getODataV4MetaPath } from './v4Metadata'

export type { ODataActionParameterVisibilityExpression } from './actionParameterVisibility'

const ui = 'com.sap.vocabularies.UI.v1'
const common = 'com.sap.vocabularies.Common.v1'
const capabilities = 'Org.OData.Capabilities.V1'
const aggregation = 'Org.OData.Aggregation.V1'
const analytics = 'com.sap.vocabularies.Analytics.v1'

export interface ODataControlDescriptor {
  key: string
  path: string
  label: string
  edmType?: string
  facets?: { nullable?: boolean, maxLength?: number | string, precision?: number | string, scale?: number | string }
  required?: boolean
  readonly?: boolean
  /** V2 entity-set sap:updatable-path on the current row. */
  entityUpdatePath?: string
  hidden?: boolean
  hiddenFilter?: boolean
  fieldControlPath?: string
  hiddenPath?: string
  importance?: 'High' | 'Medium' | 'Low'
  /** `false` when the service excludes the property from `$orderby` (Capabilities.SortRestrictions, or `sap:sortable`). */
  sortable?: boolean
  /** `false` when the service excludes the property from `$filter` (Capabilities.FilterRestrictions, or `sap:filterable`). */
  filterable?: boolean
  /** The service requires this property in collection filters. */
  filterRequired?: boolean
  filterDefaultValue?: string
  filterExpression?: ODataFilterExpression
  /** V2 sap:display-format="Date" of an Edm.DateTime property (a date without time). */
  displayFormat?: 'Date'
  /** Common.IsCalendarDate of an Edm.String (yyyyMMdd) date. */
  isCalendarDate?: boolean
  /** The fiscal (Common.IsFiscal*) or calendar (Common.IsCalendar*) period annotation of the property. */
  periodType?: string
  draftEditingStatus?: 'basic' | 'full'
  textPath?: string
  textArrangement?: 'TextFirst' | 'TextLast' | 'TextOnly' | 'TextSeparate'
  /** V2 sap:unit companion property. */
  unitPath?: string
  valueList?: Readonly<Record<string, unknown>>
  /** Common.ValueListWithFixedValues (V4) or sap:value-list="fixed-values" (V2): the value list is a fixed set of values. */
  valueListFixedValues?: boolean
  sideEffects?: readonly ODataSideEffectPathExpression[]
  annotation?: { target: string, term: string, index: number }
}

export type ODataControlMetadataRequest = (
  | { version: 2, model: Pick<ODataV2Model, 'getMetaModel'> }
  | { version: 4, model: Pick<ODataV4Model, 'getMetaModel'> }
) & {
  path: string
  context?: ODataContext
  term?: 'LineItem' | 'PresentationVariant' | 'SelectionPresentationVariant' | 'SelectionFields' | 'FieldGroup' | 'Identification'
  qualifier?: string
  /** Qualifier of the UI.SelectionVariant used for filter defaults. */
  selectionVariant?: string
  /** Qualifier of the UI.Chart used by analytical pages. */
  chartQualifier?: string
  properties?: readonly string[]
  discoverProperties?: boolean
  discoverActions?: boolean
  /** LineItem only: put the `Common.SemanticKey` properties that the LineItem does not list in front of its columns. */
  includeSemanticKeys?: boolean
}

export interface ODataControlMetadata {
  version: ODataControlMetadataRequest['version']
  dataPath: string
  contextPath?: string
  fields: ODataControlDescriptor[]
  diagnostics: string[]
  defaultSorters?: ODataSorter[]
  actions?: ODataObjectPageAction[]
  draft?: ODataDraftRowMetadata
  searchable?: boolean
  selectionVariantConditions?: ODataFilterConditions
  analyticalChart?: ODataAnalyticalChartConfig
  analyticalChartError?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function propertyFacets(node: Record<string, unknown>) {
  const facet = (name: 'MaxLength' | 'Precision' | 'Scale') => {
    const value = node[`$${name}`] ?? node[name[0]!.toLowerCase() + name.slice(1)]
    return typeof value === 'number' || typeof value === 'string' ? value : undefined
  }
  return { maxLength: facet('MaxLength'), precision: facet('Precision'), scale: facet('Scale') }
}

function annotation(node: Record<string, unknown> | undefined, term: string): unknown {
  return node?.[`@${term}`] ?? node?.[term]
}
/** FiscalMetadata#isTermDefaultTrue: a tag annotation without a value is true (V2 `{ Bool }`, V4 a boolean). */
function termTrue(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === 'false')
    return false
  const bool = record(value)?.Bool
  return bool === undefined ? true : bool !== 'false'
}
/** FiscalMetadata.aAnnotations, then the CalendarMetadata annotations. */
const periodTypes = ['IsFiscalYear', 'IsFiscalPeriod', 'IsFiscalYearPeriod', 'IsFiscalQuarter', 'IsFiscalYearQuarter', 'IsFiscalWeek', 'IsFiscalYearWeek', 'IsDayOfFiscalYear', 'IsCalendarYear', 'IsCalendarWeek', 'IsCalendarMonth', 'IsCalendarQuarter', 'IsCalendarYearWeek', 'IsCalendarYearMonth', 'IsCalendarYearQuarter']

/** Property paths of a Capabilities restriction collection; entries are plain paths or `{ $PropertyPath }` records. */
function restrictedProperties(restrictions: unknown, name: string): ReadonlySet<string> {
  const entries = record(restrictions)?.[name]
  return new Set(Array.isArray(entries)
    ? entries.flatMap((entry) => {
        const path = typeof entry === 'string' ? entry : string(record(entry)?.$PropertyPath ?? record(entry)?.PropertyPath)
        return path ? [path] : []
      })
    : [])
}

function relativePropertyPath(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N}_$.]+(?:\/[\p{L}\p{N}_$.]+)*$/u.test(value)
    && !value.split('/').some(segment => segment === '.' || segment === '..')
}

function uiAnnotationReference(value: unknown, name: string): string | undefined {
  const reference = record(value)
  const path = string(value) ?? string(reference?.$AnnotationPath ?? reference?.$Path)
  const match = path?.match(/^@(?:com\.sap\.vocabularies\.UI\.v1|UI)\.([^/#]+)(#[^/#]+)?$/)
  return match?.[1] === name ? `${ui}.${name}${match[2] ?? ''}` : undefined
}

function readAnalyticalChart(
  chart: Record<string, unknown>,
  path: string,
  supportsSearch: boolean,
  findAnnotation: (term: string) => { value: unknown } | undefined,
  readProperty: (path: string) => Record<string, unknown> | undefined,
): ODataAnalyticalChartConfig | undefined {
  const dimensions: unknown[] = Array.isArray(chart.Dimensions) ? chart.Dimensions : []
  const [dimension] = dimensions
  if (dimensions.length !== 1 || !relativePropertyPath(dimension) || dimension.includes('/'))
    return
  const dimensionProperty = readProperty(dimension)
  if (dimensionProperty?.$kind !== 'Property' || dimensionProperty.$Collection)
    return

  const configured: unknown[] = [...(Array.isArray(chart.Measures) ? chart.Measures : []), ...(Array.isArray(chart.DynamicMeasures) ? chart.DynamicMeasures : [])]
  if (configured.length > 1)
    return
  const measure = string(configured[0])
  const config: ODataAnalyticalChartConfig = {
    path,
    dimension,
    title: string(chart.Title) || string(annotation(dimensionProperty, `${common}.Label`)) || dimension,
    chartType: string(chart.ChartType)?.split('/').at(-1),
    supportsSearch,
  }
  if (!configured.length)
    return config
  if (measure && /^[a-z_]\w*$/i.test(measure) && findAnnotation(`${aggregation}.CustomAggregate#${measure}`))
    return { ...config, customAggregate: measure }
  const dynamic = measure?.match(/^@(?:(?:com\.sap\.vocabularies\.Analytics\.v1|Analytics)\.AggregatedProperty|(Org\.OData\.Aggregation\.V1|Aggregation)\.CustomAggregate)#([a-z_]\w*)$/i)
  if (!dynamic?.[2])
    return
  if (dynamic[1])
    return findAnnotation(`${aggregation}.CustomAggregate#${dynamic[2]}`) ? { ...config, customAggregate: dynamic[2] } : undefined

  const details = record(findAnnotation(`${analytics}.AggregatedProperty#${dynamic[2]}`)?.value)
  const method = odataAnalyticalAggregationMethods.find(method => details?.AggregationMethod === method)
  const property = details?.AggregatableProperty
  if (!method || !relativePropertyPath(property) || property.includes('/'))
    return
  const aggregateProperty = readProperty(property)
  if (aggregateProperty?.$kind === 'Property' && !aggregateProperty.$Collection)
    return { ...config, measure: { path: property, method } }
}

function filterLiteral(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' ? String(value) : undefined
}

function selectionRange(value: unknown): ODataFilterCondition | undefined {
  const range = record(value)
  const sign = string(range?.Sign)?.split('/').at(-1)
  const option = string(range?.Option)?.split('/').at(-1)
  const low = filterLiteral(range?.Low)
  if ((sign !== 'I' && sign !== 'E') || !low?.trim())
    return
  const exclude = sign === 'E'
  switch (option) {
    case 'NE':
      return { operator: 'EQ', value: low, exclude: !exclude }
    case 'NB':
    case 'BT': {
      const high = filterLiteral(range?.High)
      return high?.trim() ? { operator: 'BT', value: low, endValue: high, exclude: option === 'NB' ? !exclude : exclude } : undefined
    }
    case 'CP':
    case 'NP': {
      const pattern = /^\*?([^*+]+)\*?$/.exec(low)
      if (!pattern?.[1])
        return
      const startsWithWildcard = low.startsWith('*')
      const endsWithWildcard = low.endsWith('*')
      const operator = startsWithWildcard ? endsWithWildcard ? 'Contains' : 'EndsWith' : endsWithWildcard ? 'StartsWith' : 'EQ'
      return { operator, value: pattern[1], exclude: option === 'NP' ? !exclude : exclude }
    }
    case 'EQ':
    case 'GE':
    case 'GT':
    case 'LE':
    case 'LT':
      return { operator: option, value: low, exclude }
  }
}

function selectionVariantConditions(value: unknown, diagnostics: string[], target: string): ODataFilterConditions {
  const entries = record(value)?.SelectOptions
  const result = new Map<string, ODataFilterCondition[]>()
  const invalid = new Set<string>()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const option = record(entry)
    const path = string(option?.PropertyName) ?? string(record(option?.PropertyName)?.$PropertyPath)
    if (!relativePropertyPath(path) || invalid.has(path) || !Array.isArray(option?.Ranges))
      continue
    const ranges = option.Ranges.map(selectionRange)
    if (ranges.includes(undefined)) {
      diagnostics.push(`${target}/${path}: unsupported SelectionVariant range`)
      invalid.add(path)
      result.delete(path)
      continue
    }
    result.set(path, [...(result.get(path) ?? []), ...ranges.filter(range => range !== undefined)])
  }
  return Object.fromEntries(result)
}

function propertySideEffects(sources: readonly { node: Record<string, unknown> }[]) {
  const bySource = new Map<string, Map<string, ODataSideEffectPathExpression>>()
  const term = `@${common}.SideEffects`
  for (const { node } of sources) {
    for (const [key, value] of Object.entries(node)) {
      if (key !== term && !key.startsWith(`${term}#`))
        continue
      const effect = record(value)
      if (!effect || effect.TriggerAction || !Array.isArray(effect.SourceProperties))
        continue
      const targets = new Map<string, ODataSideEffectPathExpression>()
      for (const [entries, name] of [[effect.TargetProperties, '$PropertyPath'], [effect.TargetEntities, '$NavigationPropertyPath']] as const) {
        if (!Array.isArray(entries))
          continue
        for (const entry of entries) {
          const path = string(entry) ?? string(record(entry)?.[name])
          if (path === undefined)
            continue
          const wildcard = name === '$PropertyPath' && (path === '*' || (path.endsWith('/*') && relativePropertyPath(path.slice(0, -2))))
          if (wildcard || (name === '$NavigationPropertyPath' && path === '') || relativePropertyPath(path))
            targets.set(`${name}:${path}`, name === '$PropertyPath' ? { $PropertyPath: path } : { $NavigationPropertyPath: path })
        }
      }
      for (const source of effect.SourceProperties) {
        const path = string(source) ?? string(record(source)?.$PropertyPath)
        if (!relativePropertyPath(path) || !targets.size)
          continue
        const effects = bySource.get(path) ?? new Map<string, ODataSideEffectPathExpression>()
        for (const [key, target] of targets)
          effects.set(key, target)
        bySource.set(path, effects)
      }
    }
  }
  return bySource
}

function controlMetadataDataPath(path: string, contextPath?: string): string | undefined {
  return path.startsWith('/')
    ? path
    : contextPath !== undefined ? `/${[contextPath.replace(/^\/+|\/+$/g, ''), path].filter(Boolean).join('/')}` : undefined
}

/** Identify the schema target independently of a V4 entity's key or draft state. */
export function getODataControlMetadataTarget(request?: ODataControlMetadataRequest): string | undefined {
  if (!request)
    return
  const dataPath = controlMetadataDataPath(request.path, request.path.startsWith('/') ? undefined : request.context?.getPath())
  return dataPath && request.version === 4 ? getODataV4MetaPath(dataPath) : dataPath
}

export async function resolveODataControlMetadata(request: ODataControlMetadataRequest): Promise<ODataControlMetadata> {
  const contextPath = request.context?.getPath()
  const dataPath = controlMetadataDataPath(request.path, contextPath)
  if (!dataPath)
    throw new Error('A relative metadata path requires an OData context.')

  const termName = request.term ?? 'LineItem'
  const qualifiedTerm = (name: string, qualifier?: string) => `${ui}.${name}${qualifier ? `#${qualifier}` : ''}`
  const annotationSources: { target: string, node: Record<string, unknown> }[] = []
  function addSource(sourceTarget: string, node?: Record<string, unknown>) {
    if (node)
      annotationSources.push({ target: sourceTarget, node })
  }
  function findAnnotation(term: string) {
    for (const source of annotationSources) {
      const value = annotation(source.node, term)
      if (value !== undefined)
        return { target: source.target, value }
    }
  }
  let target = dataPath
  let readProperty: (path: string) => Record<string, unknown> | undefined
  let sortRestrictions: unknown
  let filterRestrictions: unknown
  let requiredFilterProperties: ReadonlySet<string> | undefined
  let requiredInsertProperties: ReadonlySet<string> | undefined
  let searchable: boolean | undefined
  let v2Update: { readonly: boolean, path?: string } | undefined
  let resolveActions: ((entries: unknown) => Promise<ODataObjectPageAction[]>) | undefined
  let draft: ODataDraftRowMetadata | undefined
  const propertyNames = new Set<string>()
  if (request.version === 4) {
    const meta = request.model.getMetaModel()
    target = meta.getMetaPath(dataPath).replace(/\/$/, '')
    const source = await meta.requestObject<Record<string, unknown>>(target)
    if (source)
      searchable = record(annotation(source, `${capabilities}.SearchRestrictions`))?.Searchable !== false
    sortRestrictions = annotation(source, `${capabilities}.SortRestrictions`)
    filterRestrictions = annotation(source, `${capabilities}.FilterRestrictions`)
    requiredFilterProperties = restrictedProperties(filterRestrictions, 'RequiredProperties')
    requiredInsertProperties = restrictedProperties(annotation(source, `${capabilities}.InsertRestrictions`), 'RequiredProperties')
    const type = string(source?.$Type)
    if (request.discoverActions !== false && (termName === 'LineItem' || termName === 'PresentationVariant' || termName === 'SelectionPresentationVariant'))
      resolveActions = entries => readEntityActions(meta, entries, type)
    const typeMetadata = type ? await meta.requestObject<Record<string, unknown>>(`/${type}`) : source
    function addProperties(node: Record<string, unknown> | undefined) {
      if (request.discoverProperties && node) {
        for (const [name, value] of Object.entries(node)) {
          const property = record(value)
          if (property?.$kind === 'Property' && typeof property.$Type === 'string' && property.$Type.startsWith('Edm.') && !property.$isCollection && !property.$Collection)
            propertyNames.add(name)
        }
      }
    }
    addProperties(typeMetadata)
    let base = string(typeMetadata?.$BaseType)
    const inherited = new Set<string>()
    addSource(target, source)
    if (type)
      addSource(`/${type}`, typeMetadata)
    while (base && !inherited.has(base)) {
      inherited.add(base)
      const baseType = meta.getObjectIfLoaded<Record<string, unknown>>(`/${base}`)
      addProperties(baseType)
      addSource(`/${base}`, baseType)
      base = string(baseType?.$BaseType)
    }
    readProperty = path => meta.getObjectIfLoaded(`${target}/${path}`)
    if (request.discoverProperties) {
      for (const path of requiredFilterProperties)
        propertyNames.add(path)
    }
    const draftFlags = ['IsActiveEntity', 'HasDraftEntity'].filter(name => readProperty(name)?.$Type === 'Edm.Boolean')
    if (draftFlags.includes('IsActiveEntity')) {
      const header = record(annotation(source, `${ui}.HeaderInfo`) ?? annotation(typeMetadata, `${ui}.HeaderInfo`))
      const title = record(header?.Title)?.Value
      const expandRestrictions = annotation(source, `${capabilities}.ExpandRestrictions`)
      const blocked = restrictedProperties(filterRestrictions, 'NonFilterableProperties')
      const draftFilters = draftFlags.length === 2 && readProperty('SiblingEntity')?.$kind === 'NavigationProperty'
        && record(filterRestrictions)?.Filterable !== false
        && ![...draftFlags, 'SiblingEntity', 'SiblingEntity/IsActiveEntity'].some(name => blocked.has(name))
      const canFilterByOwner = readProperty('DraftAdministrativeData/InProcessByUser')?.$Type === 'Edm.String'
        && !blocked.has('DraftAdministrativeData') && !blocked.has('DraftAdministrativeData/InProcessByUser')
      draft = {
        properties: draftFlags,
        titlePath: relativePropertyPath(title) ? title : undefined,
        expandAdministrativeData: readProperty('DraftAdministrativeData')?.$kind === 'NavigationProperty'
          && record(expandRestrictions)?.Expandable !== false && !restrictedProperties(expandRestrictions, 'NonExpandableProperties').has('DraftAdministrativeData'),
        editingStatus: draftFilters ? canFilterByOwner ? 'full' : 'basic' : undefined,
      }
    }
  }
  else {
    const meta = request.model.getMetaModel()
    await meta.loaded()
    const context = meta.getMetaContext(dataPath)
    const entity = context?.getObject<Record<string, unknown>>()
    const [source, ...related] = dataPath.split('/').filter(Boolean)
    const entitySet = source && !related.length ? meta.getODataEntitySet(source.split('(', 1)[0]!) : undefined
    if (entitySet) {
      const path = entitySet['sap:updatable-path']
      v2Update = { readonly: String(entitySet['sap:updatable']) === 'false', path: relativePropertyPath(path) ? path : undefined }
    }
    target = context?.getPath() ?? dataPath
    addSource(target, entity)
    const inherited = new Set<string>()
    function addProperties(node: Record<string, unknown> | undefined) {
      if (request.discoverProperties && Array.isArray(node?.property)) {
        for (const item of node.property) {
          const property = record(item)
          const name = string(property?.name)
          if (name && string(property?.type)?.startsWith('Edm.'))
            propertyNames.add(name)
        }
      }
    }
    addProperties(entity)
    for (let base = string(entity?.baseType); base && !inherited.has(base);) {
      inherited.add(base)
      const baseType = meta.getODataEntityType(base)
      addProperties(baseType ?? undefined)
      addSource(meta.getODataEntityType(base, true) ?? target, baseType ?? undefined)
      base = string(baseType?.baseType)
    }
    readProperty = (path) => {
      try {
        const parts = path.split('/')
        const name = parts.pop()!
        const parentPath = [dataPath.replace(/\/$/, ''), ...parts].join('/')
        const parent = meta.getMetaContext(parentPath)?.getObject<Record<string, unknown>>()
        const relationship = meta.getODataAssociationEnd(parent, name)
        if (relationship)
          return { $kind: 'NavigationProperty', $isCollection: relationship.multiplicity === '*' }
        return meta.getODataProperty(parent, name) ?? undefined
      }
      catch {
        return undefined
      }
    }
  }

  const result: ODataControlMetadata = { version: request.version, dataPath, contextPath, fields: [], diagnostics: [] }
  if (searchable !== undefined)
    result.searchable = searchable
  if (draft)
    result.draft = draft
  const unqualifiedTable = termName === 'LineItem' && !request.qualifier
  const explicitCombined = termName === 'SelectionPresentationVariant'
  const combinedTerm = qualifiedTerm('SelectionPresentationVariant', explicitCombined ? request.qualifier : undefined)
  const combined = explicitCombined || unqualifiedTable || termName === 'SelectionFields' ? findAnnotation(combinedTerm) : undefined
  function linkedVariant(name: 'SelectionVariant' | 'PresentationVariant') {
    const member = record(combined?.value)?.[name]
    const reference = uiAnnotationReference(member, name)
    const inline = record(member)
    if (reference)
      return findAnnotation(reference)
    if (combined && inline && !('$AnnotationPath' in inline) && !('$Path' in inline))
      return { target: combined.target, value: inline }
  }
  const linkedSelection = linkedVariant('SelectionVariant')
  const linkedPresentation = linkedVariant('PresentationVariant')
  const useCombined = Boolean(record(linkedSelection?.value) && record(linkedPresentation?.value))
  if (!useCombined) {
    const issue = combined
      ? `${combined.target}: ${combinedTerm} must reference a SelectionVariant and a PresentationVariant`
      : `${target}: missing ${combinedTerm}`
    if (explicitCombined)
      throw new TypeError(issue)
    if (combined)
      result.diagnostics.push(issue)
  }

  const selectionTerm = qualifiedTerm('SelectionVariant', request.selectionVariant)
  const variant = useCombined && request.selectionVariant === undefined ? linkedSelection : findAnnotation(selectionTerm)
  if (variant) {
    result.selectionVariantConditions = selectionVariantConditions(variant.value, result.diagnostics, variant.target)
    if (request.discoverProperties) {
      for (const path of Object.keys(result.selectionVariantConditions))
        propertyNames.add(path)
    }
  }
  else if (request.selectionVariant) {
    result.diagnostics.push(`${target}: missing ${selectionTerm}`)
  }
  let term = qualifiedTerm(termName, request.qualifier)
  const explicitPresentation = termName === 'PresentationVariant'
  const presentationTerm = qualifiedTerm('PresentationVariant', explicitPresentation ? request.qualifier : undefined)
  const presentation = record(useCombined ? linkedPresentation?.value : findAnnotation(presentationTerm)?.value)
  const visualizations: unknown[] = Array.isArray(presentation?.Visualizations) ? presentation.Visualizations : []
  if (request.version === 4) {
    const chartTerm = request.chartQualifier === undefined
      ? visualizations.map(entry => uiAnnotationReference(entry, 'Chart')).find(candidate => candidate && findAnnotation(candidate))
      : qualifiedTerm('Chart', request.chartQualifier)
    const definition = findAnnotation(chartTerm ?? qualifiedTerm('Chart'))
    const chart = record(definition?.value)
    const transformations = record(findAnnotation(`${aggregation}.ApplySupported`)?.value)?.Transformations
    const supportsSearch = Array.isArray(transformations) && transformations.includes('search')
    if (chart)
      result.analyticalChart = readAnalyticalChart(chart, dataPath, supportsSearch, findAnnotation, readProperty)
    if (definition && !result.analyticalChart)
      result.analyticalChartError = 'This chart requires one dimension and at most one supported aggregate measure.'
    else if (!definition && request.chartQualifier !== undefined)
      result.analyticalChartError = `Chart annotation ${chartTerm} was not found.`
  }

  if (explicitPresentation || explicitCombined || unqualifiedTable) {
    const lineItem = visualizations.map(entry => uiAnnotationReference(entry, 'LineItem'))
      .find(candidate => candidate && Array.isArray(findAnnotation(candidate)?.value))
    const fallbackLineItem = qualifiedTerm('LineItem')
    const visualization = lineItem ?? (useCombined && Array.isArray(findAnnotation(fallbackLineItem)?.value) ? fallbackLineItem : undefined)
    if (visualization)
      term = visualization
    if ((explicitPresentation || explicitCombined) && !visualization && request.properties === undefined && !request.discoverProperties) {
      result.diagnostics.push(`${target}: ${explicitCombined ? combinedTerm : presentationTerm} has no supported LineItem visualization`)
      return result
    }
    if (visualization && Array.isArray(presentation?.SortOrder)) {
      const seen = new Set<string>()
      const blocked = restrictedProperties(sortRestrictions, 'NonSortableProperties')
      result.defaultSorters = presentation.SortOrder.flatMap((entry: unknown) => {
        const sorter = record(entry)
        const path = sorter?.Property
        if (!relativePropertyPath(path) || seen.has(path))
          return []
        const property = readProperty(path)
        if (!property || !string(property.$Type ?? property.type) || property.$isCollection || property.$Collection
          || (property.$kind && property.$kind !== 'Property') || String(property['sap:sortable']) === 'false'
          || record(sortRestrictions)?.Sortable === false || blocked.has(path)) {
          return []
        }
        const parts = path.split('/')
        if (parts.slice(0, -1).some((_, index) => {
          const parent = readProperty(parts.slice(0, index + 1).join('/'))
          return parent?.$Collection || parent?.$isCollection
        })) {
          return []
        }
        seen.add(path)
        return [{ path, descending: sorter?.Descending === true || sorter?.Descending === 'true' }]
      })
    }
  }
  const definition = findAnnotation(term)
  const value = definition?.value
  if (resolveActions && Array.isArray(value) && value.some(isActionRecord)) {
    const actions = (await resolveActions(value)).filter(action => !action.determining)
    if (actions.length)
      result.actions = actions
  }
  const entries: unknown = request.properties ?? (request.discoverProperties ? [...propertyNames] : undefined) ?? (termName === 'FieldGroup' ? record(value)?.Data : value)
  if (!Array.isArray(entries)) {
    result.diagnostics.push(`${target}: missing or invalid ${term}`)
    return result
  }
  const counts = new Map<string, number>()
  // sap.fe getImportance: LineItem columns of semantic keys and insert-required properties are always High.
  const highImportancePaths = termName === 'LineItem' ? new Set([...semanticKeyPaths(findAnnotation(`${common}.SemanticKey`)?.value), ...(requiredInsertProperties ?? [])]) : undefined
  const sideEffects = request.version === 4 ? propertySideEffects(annotationSources) : undefined
  const actionKeys = new Set(result.actions?.map(action => action.key))
  for (const [index, entry] of entries.entries()) {
    const item = record(entry)
    if (actionKeys.has(`${string(item?.Action)?.split('(', 1)[0]}#${index}`))
      continue
    const type = string(item?.$Type ?? item?.RecordType)
    const path = typeof entry === 'string' ? entry : item?.Value
    if (!relativePropertyPath(path) || (type && !['DataField', `${ui}.DataField`, 'UI.DataField'].includes(type))) {
      result.diagnostics.push(`${target}/@${term}[${index}]: unsupported field or action`)
      continue
    }
    const segments = path.split('/')
    const parents = segments.slice(0, -1).map((_, index) => readProperty(segments.slice(0, index + 1).join('/')))
    const property = readProperty(path)
    const edmType = string(property?.$Type ?? property?.type)
    if (!edmType || !property || property.$isCollection || property.$Collection
      || parents.some(parent => parent?.$Collection || parent?.$isCollection)
      || (property.$kind && property.$kind !== 'Property')) {
      result.diagnostics.push(`${target}/${path}: expected a scalar property on this row`)
      continue
    }
    const crossesNavigation = parents.some(parent => parent?.$kind === 'NavigationProperty')
    // Entity-set restrictions describe the set's own properties, not those reached through a navigation.
    const ownProperty = segments.length === 1
    const restricted = (restrictions: unknown, flag: string, list: string, attribute: string) => {
      if (!ownProperty)
        return undefined
      if (request.version === 2)
        return String(property[attribute]) === 'false' ? false : undefined
      return record(restrictions)?.[flag] === false || restrictedProperties(restrictions, list).has(path) ? false : undefined
    }
    const expressions = record(filterRestrictions)?.FilterExpressionRestrictions
    const expression = request.version === 2
      ? ({ 'single-value': 'SingleValue', 'multi-value': 'MultiValue', 'interval': 'SingleRange' } as const)[String(property['sap:filter-restriction']) as 'single-value' | 'multi-value' | 'interval']
      : string(Array.isArray(expressions)
          ? record(expressions.find((entry) => {
            const candidate = record(entry)?.Property
            return (string(candidate) ?? string(record(candidate)?.$PropertyPath)) === path
          }))?.AllowedExpressions
          : undefined)?.split('/').at(-1)
    const filterExpression = ['SingleValue', 'MultiValue', 'SingleRange', 'MultiRange', 'SearchExpression', 'MultiRangeOrSearchExpression'].includes(expression ?? '')
      ? expression as ODataFilterExpression
      : undefined
    const label = string(item?.Label ?? annotation(property, `${common}.Label`) ?? property['sap:label'])
    const hidden = annotation(item, `${ui}.Hidden`) ?? annotation(property, `${ui}.Hidden`)
    const fieldControl = annotation(item, `${common}.FieldControl`) ?? annotation(property, `${common}.FieldControl`) ?? property['sap:field-control']
    const control = string(fieldControl)
    const importance = string(annotation(item, `${ui}.Importance`))?.split('/').at(-1)
    const text = annotation(property, `${common}.Text`) ?? property['sap:text']
    const unit = request.version === 2 ? property['sap:unit'] : undefined
    const arrangement = string(annotation(property, `${common}.Text@${ui}.TextArrangement`) ?? annotation(property, `${ui}.TextArrangement`))?.split('/').at(-1)
    const textArrangement = arrangement === 'TextFirst' || arrangement === 'TextLast' || arrangement === 'TextOnly' || arrangement === 'TextSeparate' ? arrangement : undefined
    const rawValueList = annotation(property, `${common}.ValueList`)
    const valueList = record(rawValueList)
    if (hidden !== undefined && typeof hidden !== 'boolean' && !relativePropertyPath(hidden))
      result.diagnostics.push(`${target}/${path}: unsupported UI.Hidden expression`)
    if (fieldControl !== undefined && !control)
      result.diagnostics.push(`${target}/${path}: unsupported Common.FieldControl expression`)
    if (text !== undefined && !relativePropertyPath(text))
      result.diagnostics.push(`${target}/${path}: unsupported Common.Text expression`)
    if (rawValueList !== undefined && !valueList)
      result.diagnostics.push(`${target}/${path}: invalid Common.ValueList record`)
    const count = (counts.get(path) ?? 0) + 1
    counts.set(path, count)
    const nullable = String(property.$Nullable ?? property.nullable) !== 'false'
    result.fields.push({
      key: count === 1 ? path : `${path}#${count}`,
      path,
      label: label ?? path.split('/').at(-1)!,
      edmType,
      facets: { nullable, ...propertyFacets(property) },
      required: control?.endsWith('/Mandatory') || !nullable,
      readonly: crossesNavigation || control?.endsWith('/ReadOnly') || (annotation(property, 'Org.OData.Core.V1.Computed') === true) || property['sap:updatable'] === 'false' || v2Update?.readonly === true,
      ...(v2Update?.path ? { entityUpdatePath: v2Update.path } : {}),
      hiddenFilter: annotation(item, `${ui}.HiddenFilter`) === true || annotation(property, `${ui}.HiddenFilter`) === true || undefined,
      hidden: hidden === true || control?.endsWith('/Inapplicable') || (hidden === undefined && property['sap:visible'] === 'false'),
      fieldControlPath: relativePropertyPath(control) && !control.includes('FieldControlType/') ? control : undefined,
      hiddenPath: relativePropertyPath(hidden) ? hidden : undefined,
      sortable: restricted(sortRestrictions, 'Sortable', 'NonSortableProperties', 'sap:sortable'),
      filterable: restricted(filterRestrictions, 'Filterable', 'NonFilterableProperties', 'sap:filterable'),
      filterRequired: (request.version === 4 ? requiredFilterProperties?.has(path) : String(property['sap:required-in-filter']) === 'true') || undefined,
      filterDefaultValue: filterLiteral(annotation(property, `${common}.FilterDefaultValue`)),
      filterExpression,
      ...(request.version === 2 && property['sap:display-format'] === 'Date' ? { displayFormat: 'Date' as const } : {}),
      ...(termTrue(annotation(property, `${common}.IsCalendarDate`)) ? { isCalendarDate: true } : {}),
      ...(periodTypes.some(type => termTrue(annotation(property, `${common}.${type}`))) ? { periodType: periodTypes.find(type => termTrue(annotation(property, `${common}.${type}`))) } : {}),
      importance: highImportancePaths?.has(path) ? 'High' : importance === 'High' || importance === 'Medium' || importance === 'Low' ? importance : undefined,
      textPath: relativePropertyPath(text) ? text : undefined,
      textArrangement,
      ...(relativePropertyPath(unit) ? { unitPath: [...segments.slice(0, -1), unit].join('/') } : {}),
      valueList,
      ...(annotation(property, `${common}.ValueListWithFixedValues`) === true || property['sap:value-list'] === 'fixed-values' ? { valueListFixedValues: true } : {}),
      ...(sideEffects?.has(path) ? { sideEffects: [...sideEffects.get(path)!.values()] } : {}),
      annotation: request.properties || request.discoverProperties ? undefined : { target: definition?.target ?? target, term, index },
    })
  }
  if (request.includeSemanticKeys && termName === 'LineItem' && request.properties === undefined) {
    const present = new Set(result.fields.map(field => field.path))
    const semanticKeys = semanticKeyPaths(findAnnotation(`${common}.SemanticKey`)?.value).filter(path => !present.has(path))
    if (semanticKeys.length) {
      const keyColumns = await resolveODataControlMetadata({ ...request, properties: semanticKeys, includeSemanticKeys: false, discoverActions: false })
      result.fields.unshift(...keyColumns.fields)
      result.diagnostics.push(...keyColumns.diagnostics)
    }
  }
  return result
}

/** Property paths of a `Common.SemanticKey` collection (V4 `{ $PropertyPath }` entries or plain names). */
function semanticKeyPaths(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const path = typeof entry === 'string' ? entry : string(record(entry)?.$PropertyPath ?? record(entry)?.PropertyPath)
        return path ? [path] : []
      })
    : []
}

export interface ODataControlOverrides {
  fields?: readonly ODataControlDescriptor[]
  defaults?: Partial<Omit<ODataControlDescriptor, 'key' | 'path'>>
  overrides?: Readonly<Record<string, Partial<Omit<ODataControlDescriptor, 'key'>>>>
}

/** Manual lists (including an empty list) win over annotation defaults. */
/**
 * The annotations of an entity set and its entity type (V4 `@term` keys, V2 `term` keys), the entity set ones first:
 * the source of the entity-level terms (UI.FieldGroup, UI.FilterFacets, UI.SelectionVariant, UI.PresentationVariant).
 */
export async function resolveODataEntityAnnotations(request: Pick<ODataControlMetadataRequest, 'version' | 'model' | 'path'>): Promise<Record<string, unknown>> {
  const dataPath = request.path.replace(/\/$/, '')
  if (request.version === 4) {
    const meta = (request.model as Pick<ODataV4Model, 'getMetaModel'>).getMetaModel()
    const target = meta.getMetaPath(dataPath).replace(/\/$/, '')
    const source = await meta.requestObject<Record<string, unknown>>(target)
    const type = string(source?.$Type)
    const typeMetadata = type ? await meta.requestObject<Record<string, unknown>>(`/${type}`) : undefined
    const annotations = (node: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(node ?? {}).filter(([key]) => key.startsWith('@')))
    return { ...annotations(typeMetadata), ...annotations(source) }
  }
  const meta = (request.model as Pick<ODataV2Model, 'getMetaModel'>).getMetaModel()
  await meta.loaded()
  const entity = meta.getMetaContext(dataPath)?.getObject<Record<string, unknown>>()
  return Object.fromEntries(Object.entries(entity ?? {}).filter(([key]) => key.includes('.v1.') || key.startsWith('com.sap.vocabularies')))
}

/** A qualified V2 entity type name ("Namespace.Type") names the entity type (its namespace may be missing on the object). */
function sameEntityType(type: string | undefined, entity: Record<string, unknown> | undefined) {
  const name = string(entity?.name)
  const namespace = string(entity?.namespace)
  return Boolean(type && name) && (namespace ? type === `${namespace}.${name}` : type === name || type!.endsWith(`.${name}`))
}

/** A navigation property to one entity (cardinality 1 or 0..1) whose properties can be filtered. */
export interface ODataFilterableNavigation {
  name: string
  /** The label of the target entity type (Common.Label / sap:label). */
  label?: string
}

/**
 * MetadataAnalyser#_getFilterableAssociations: the navigation properties with cardinality 1 or 0..1 to another
 * entity type, which are not marked as not filterable or as hidden filters.
 */
export async function resolveODataFilterableNavigations(request: Pick<ODataControlMetadataRequest, 'version' | 'model' | 'path'>): Promise<ODataFilterableNavigation[]> {
  const dataPath = request.path.replace(/\/$/, '')
  const label = (node: Record<string, unknown> | undefined) => string(annotation(node, `${common}.Label`)) ?? string(node?.['sap:label'])
  if (request.version === 4) {
    const meta = (request.model as Pick<ODataV4Model, 'getMetaModel'>).getMetaModel()
    const target = meta.getMetaPath(dataPath).replace(/\/$/, '')
    const source = await meta.requestObject<Record<string, unknown>>(target)
    const type = string(source?.$Type)
    const typeMetadata = type ? await meta.requestObject<Record<string, unknown>>(`/${type}`) : undefined
    const blocked = restrictedProperties(annotation(source, `${capabilities}.FilterRestrictions`), 'NonFilterableProperties')
    const result: ODataFilterableNavigation[] = []
    for (const [name, value] of Object.entries(typeMetadata ?? {})) {
      const property = record(value)
      if (property?.$kind !== 'NavigationProperty' || property.$isCollection || blocked.has(name) || string(property.$Type) === type)
        continue
      const annotations = meta.getObjectIfLoaded<Record<string, unknown>>(`${target}/${name}@`) ?? {}
      if (annotation(annotations, `${ui}.HiddenFilter`) === true)
        continue
      const targetType = string(property.$Type) ? await meta.requestObject<Record<string, unknown>>(`/${string(property.$Type)}`) : undefined
      result.push({ name, ...(label(targetType) ? { label: label(targetType) } : {}) })
    }
    return result
  }
  const meta = (request.model as Pick<ODataV2Model, 'getMetaModel'>).getMetaModel()
  await meta.loaded()
  const entity = meta.getMetaContext(dataPath)?.getObject<Record<string, unknown>>()
  const navigations = Array.isArray(entity?.navigationProperty) ? entity.navigationProperty as Array<Record<string, unknown>> : []
  const isOwnType = (type: string | undefined) => sameEntityType(type, entity)
  return navigations.flatMap((navigation) => {
    const name = string(navigation.name)
    if (!name || String(navigation['sap:filterable']) === 'false' || annotation(navigation, `${ui}.HiddenFilter`) === true)
      return []
    const end = meta.getODataAssociationEnd(entity, name) as { type?: string, multiplicity?: string } | null | undefined
    if (!end || isOwnType(end.type) || (end.multiplicity !== '1' && end.multiplicity !== '0..1'))
      return []
    const targetType = end.type ? meta.getODataEntityType(end.type) as Record<string, unknown> | null | undefined : undefined
    const targetLabel = label(targetType ?? undefined)
    return [{ name, ...(targetLabel ? { label: targetLabel } : {}) }]
  })
}

/** The parameter entity set of a parameterized (analytical) entity set: MetadataAnalyser#getParametersByEntitySetName. */
export interface ODataParameterization {
  /** The parameter entity set (sap:semantics="parameters"). */
  entitySet: string
  /** The navigation property from the parameter entity type to the results. */
  navigation: string
  /** The results entity type is an aggregate (sap:semantics="aggregate", an analytical query). */
  aggregate: boolean
  /** The key properties of the parameter entity type. */
  parameters: ReadonlyArray<{ name: string, type: string, label: string, optional: boolean, maxLength?: number }>
}

/**
 * The parameterization of an OData V2 entity set: a navigation property to an entity type with sap:semantics
 * "parameters" (its key properties are the parameters, sap:parameter="optional" marks optional ones) whose navigation
 * property leads back to the results. OData V4 uses Common.ResultContext on the parameter type.
 */
export async function resolveODataParameterization(request: Pick<ODataControlMetadataRequest, 'version' | 'model' | 'path'>): Promise<ODataParameterization | null> {
  if (request.version === 4) {
    const [entitySet, ...navigation] = request.path.replace(/^\//, '').replace(/\/$/, '').split('/')
    if (!entitySet || ![entitySet, ...navigation].every(segment => /^[a-z_]\w*$/i.test(segment)))
      return null
    const model = request.model as ODataV4Model
    const meta = model.getMetaModel()
    const path = `/${entitySet}`
    const root = await meta.requestObject<{ $Type?: string }>(path)
    const type = root?.$Type && await meta.requestObject<Record<string, unknown>>(`/${root.$Type}`)
    if (!type || type[`@${common}.ResultContext`] !== true || !Array.isArray(type.$Key))
      return null
    const names = type.$Key.filter((entry): entry is string => typeof entry === 'string')
    if (!names.length)
      return null
    const metadata = await resolveODataControlMetadata({ version: 4, model, path, properties: names, discoverActions: false })
    const parameters = names.flatMap(name => metadata.fields.filter(field => field.path === name).map(field => ({
      name,
      type: field.edmType ?? 'Edm.String',
      label: field.label,
      optional: false,
      maxLength: typeof field.facets?.maxLength === 'number' ? field.facets.maxLength : undefined,
    })))
    return parameters.length === names.length ? { entitySet, navigation: navigation.join('/'), aggregate: true, parameters } : null
  }
  const meta = (request.model as Pick<ODataV2Model, 'getMetaModel'>).getMetaModel()
  await meta.loaded()
  const dataPath = request.path.replace(/\/$/, '')
  const entity = meta.getMetaContext(dataPath)?.getObject<Record<string, unknown>>()
  if (!entity)
    return null
  const navigations = Array.isArray(entity.navigationProperty) ? entity.navigationProperty as Array<Record<string, unknown>> : []
  for (const navigation of navigations) {
    const name = string(navigation.name)
    const end = name ? meta.getODataAssociationEnd(entity, name) as { type?: string, multiplicity?: string } | null | undefined : undefined
    if (!name || !end?.type || sameEntityType(end.type, entity) || (end.multiplicity !== '1' && end.multiplicity !== '0..1'))
      continue
    const setEnd = meta.getODataAssociationSetEnd?.(entity, name) as { entitySet?: string } | null | undefined
    const parameterType = meta.getODataEntityType(end.type) as Record<string, unknown> | null | undefined
    const keys = (parameterType?.key as { propertyRef?: Array<{ name?: string }> } | undefined)?.propertyRef
    if (!setEnd?.entitySet || parameterType?.['sap:semantics'] !== 'parameters' || !keys?.length)
      continue
    const properties = Array.isArray(parameterType.property) ? parameterType.property as Array<Record<string, unknown>> : []
    const back = (Array.isArray(parameterType.navigationProperty) ? parameterType.navigationProperty as Array<Record<string, unknown>> : [])
      .find(entry => sameEntityType((meta.getODataAssociationEnd(parameterType, string(entry.name) ?? '') as { type?: string } | null | undefined)?.type, entity))
    return {
      entitySet: setEnd.entitySet,
      navigation: string(back?.name) ?? '',
      aggregate: entity['sap:semantics'] === 'aggregate',
      parameters: keys.flatMap(({ name: key }) => {
        const property = properties.find(entry => entry.name === key)
        if (!key || !property)
          return []
        const maxLength = Number.parseInt(String(property.maxLength ?? ''), 10)
        return [{ name: key, type: string(property.type) ?? 'Edm.String', label: string(annotation(property, `${common}.Label`)) ?? string(property['sap:label']) ?? key, optional: property['sap:parameter'] === 'optional', ...(Number.isFinite(maxLength) ? { maxLength } : {}) }]
      }),
    }
  }
  return null
}

export function useODataControlMetadata(
  request: MaybeRefOrGetter<ODataControlMetadataRequest | undefined>,
  options: MaybeRefOrGetter<ODataControlOverrides> = {},
) {
  const metadata = shallowRef<ODataControlMetadata>()
  const error = shallowRef<unknown>()
  const loading = shallowRef(false)
  const requestedMetadata = computed(() => toValue(options).fields === undefined ? toValue(request) : undefined)
  const requestedProperties = computed<readonly string[] | undefined>((previous) => {
    const next = requestedMetadata.value?.properties?.slice()
    return next && previous && next.length === previous.length && next.every((property, index) => property === previous[index])
      ? previous
      : next
  })
  watch([
    () => requestedMetadata.value?.version,
    () => requestedMetadata.value?.model,
    () => getODataControlMetadataTarget(requestedMetadata.value),
    () => requestedMetadata.value?.term,
    () => requestedMetadata.value?.qualifier,
    () => requestedMetadata.value?.selectionVariant,
    () => requestedMetadata.value?.chartQualifier,
    requestedProperties,
    () => requestedMetadata.value?.discoverProperties,
    () => requestedMetadata.value?.discoverActions,
    () => requestedMetadata.value?.includeSemanticKeys,
  ], async (_, _previous, onCleanup) => {
    const source = requestedMetadata.value
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    metadata.value = undefined
    error.value = undefined
    loading.value = Boolean(source)
    if (!source)
      return
    try {
      const result = await resolveODataControlMetadata(source)
      if (!cancelled)
        metadata.value = result
    }
    catch (cause) {
      if (!cancelled)
        error.value = cause
    }
    finally {
      if (!cancelled)
        loading.value = false
    }
  }, { immediate: true })
  return {
    fields: computed(() => {
      const config = toValue(options)
      return config.fields ?? metadata.value?.fields.map(field => ({
        ...field,
        ...config.defaults,
        ...(Object.hasOwn(config.overrides ?? {}, field.key) ? config.overrides?.[field.key] : undefined),
      })) ?? []
    }),
    diagnostics: computed(() => metadata.value?.diagnostics ?? []),
    defaultSorters: computed(() => metadata.value?.defaultSorters ?? []),
    actions: computed(() => metadata.value?.actions ?? []),
    draft: computed(() => metadata.value?.draft),
    searchable: computed(() => metadata.value?.searchable),
    selectionVariantConditions: computed(() => metadata.value?.selectionVariantConditions),
    analyticalChart: computed(() => metadata.value?.analyticalChart),
    analyticalChartError: computed(() => metadata.value?.analyticalChartError),
    loading,
    error,
  }
}

/** Render Common.Text arrangement using a text property present on the current entity. */
/** The key, with its text by Common.Text / TextArrangement. With a language, typed values are formatted for display. */
export function formatODataControlText(field: ODataControlDescriptor | undefined, value: unknown, context?: ODataContext, language?: string): string {
  const key = language === undefined ? String(value ?? '') : formatODataDisplayValue(field, value, language)
  if (!field?.textPath || !context)
    return key
  const text = String(context.getProperty(field.textPath) ?? '')
  if (!text)
    return key
  const arrangement = field.textArrangement ?? 'TextFirst'
  if (arrangement === 'TextSeparate')
    return key
  if (arrangement === 'TextOnly' || !key || key === text)
    return text
  return arrangement === 'TextLast' ? `${key} (${text})` : `${text} (${key})`
}

export interface ODataObjectPageFacet {
  key: string
  label: string
  path: string
  term: NonNullable<ODataControlMetadataRequest['term']>
  qualifier?: string
  hidden?: boolean
  hiddenPaths?: readonly string[]
}

export interface ODataObjectPageFacetGroup {
  key: string
  label: string
  kind: 'reference' | 'collection'
  facets: ODataObjectPageFacet[]
}

export interface ODataObjectPageMetadata {
  typeName?: string
  titlePath?: string
  descriptionPath?: string
  facets: ODataObjectPageFacet[]
  sectionGroups: ODataObjectPageFacetGroup[]
  headerGroups: ODataObjectPageFacetGroup[]
  actions: ODataObjectPageAction[]
}

export interface ODataObjectPageActionParameter {
  name: string
  label: string
  type: string
  nullable: boolean
  optional: boolean
  collection: boolean
  mandatory?: boolean
  valueList?: Readonly<Record<string, unknown>>
  hidden?: boolean
  hiddenPath?: string
  hiddenExpression?: { bindingParameter: string, expression: ODataActionParameterVisibilityExpression }
  facets?: Omit<NonNullable<ODataControlDescriptor['facets']>, 'nullable'>
  defaultValue?: { path: string } | { value: string | number | boolean | null }
}

export interface ODataObjectPageActionParameterGroup {
  key: string
  label?: string
  parameters: readonly string[]
}

export interface ODataObjectPageAction {
  key: string
  name: string
  reference: string
  label: string
  determining?: boolean
  hidden?: boolean
  hiddenPath?: string
  available?: boolean
  availablePath?: string
  parameters: ODataObjectPageActionParameter[]
  parameterGroups?: readonly ODataObjectPageActionParameterGroup[]
}

const core = 'Org.OData.Core.V1'

function isActionRecord(entry: unknown): entry is Record<string, unknown> {
  const field = record(entry)
  return !!field && [`${ui}.DataFieldForAction`, 'UI.DataFieldForAction'].includes(String(field.$Type)) && field.Inline !== true
}

function actionParameterContextPath(value: unknown, bindingName: string) {
  const prefix = `${bindingName}/`
  const path = typeof value === 'string' && value.startsWith(prefix) ? value.slice(prefix.length) : undefined
  return relativePropertyPath(path) ? path : undefined
}

function actionParameterDefault(value: unknown, bindingName: string): ODataObjectPageActionParameter['defaultValue'] {
  const path = actionParameterContextPath(record(value)?.$Path, bindingName)
  if (path)
    return { path }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return { value }
}

function readActionParameterGroups(annotations: Record<string, unknown>, parameterNames: readonly string[]): ODataObjectPageActionParameterGroup[] {
  const facets = annotation(annotations, `${ui}.OperationParameterFacets`)
  if (!Array.isArray(facets))
    return []
  const remaining = new Set(parameterNames)
  return facets.flatMap((entry) => {
    const facet = record(entry)
    const target = uiAnnotationReference(facet?.Target, 'FieldGroup')
    if (!target)
      return []
    const group = record(annotation(annotations, target))
    const data = group?.Data
    if (!Array.isArray(data))
      return []
    const parameters = data.flatMap((entry) => {
      const name = string(record(entry)?.Value)
      return name && remaining.delete(name) ? [name] : []
    })
    return parameters.length ? [{ key: target, label: string(facet?.Label) ?? string(group?.Label), parameters }] : []
  })
}

async function readEntityActions(meta: ReturnType<ODataV4Model['getMetaModel']>, entries: unknown, entityType: string | undefined): Promise<ODataObjectPageAction[]> {
  if (!Array.isArray(entries) || !entityType)
    return []
  const actions = await Promise.all(entries.map(async (entry, index): Promise<ODataObjectPageAction | undefined> => {
    if (!isActionRecord(entry))
      return undefined
    const field = entry
    const action = string(field.Action)
    const name = action?.split('(', 1)[0]
    if (!name || !/^\w+(?:\.\w+)+$/.test(name))
      return undefined
    const overloads = await meta.requestObject<unknown[]>(`/${name}`)
    const candidates = Array.isArray(overloads)
      ? overloads.flatMap((overload) => {
          const operation = record(overload)
          if (operation?.$kind !== 'Action' || operation.$IsBound !== true)
            return []
          const parameters = Object.entries(operation).flatMap(([name, node]) => {
            const parameter = record(node)
            const type = string(parameter?.$Type)
            return parameter?.$kind === 'Parameter' && type ? [{ name, type, parameter }] : []
          })
          const binding = parameters[0]
          if (binding?.type !== entityType || binding.parameter.$Collection)
            return []
          const reference = `${name}(${parameters.map(({ type, parameter }) => parameter.$Collection ? `Collection(${type})` : type).join(',')})`
          const bindingReference = `${name}(${binding.type})`
          return !action?.includes('(') || action === reference || action === bindingReference
            ? [{ operation, reference, bindingReference, binding, parameters: parameters.slice(1) }]
            : []
        })
      : []
    if (candidates.length !== 1)
      return undefined
    const { operation, reference, bindingReference, binding, parameters } = candidates[0]!
    const actionAnnotations = {
      ...operation,
      ...meta.getObjectIfLoaded<Record<string, unknown>>(`/$Annotations/${name}`),
      ...meta.getObjectIfLoaded<Record<string, unknown>>(`/$Annotations/${bindingReference}`),
      ...meta.getObjectIfLoaded<Record<string, unknown>>(`/$Annotations/${reference}`),
    }
    const availability = annotation(actionAnnotations, `${core}.OperationAvailable`)
    const parameterGroups = readActionParameterGroups(actionAnnotations, parameters.map(parameter => parameter.name))
    const hidden = annotation(field, `${ui}.Hidden`)
    const rawPath = string(availability)
    const prefix = `${binding.name}/`
    const availabilityPath = rawPath?.startsWith(prefix) ? rawPath.slice(prefix.length) : rawPath
    return {
      key: `${name}#${index}`,
      name,
      reference,
      label: string(field.Label) ?? name.split('.').at(-1)!,
      determining: field.Determining === true || undefined,
      hidden: hidden === true || undefined,
      hiddenPath: relativePropertyPath(hidden) ? hidden : undefined,
      available: typeof availability === 'boolean' ? availability : undefined,
      availablePath: relativePropertyPath(availabilityPath) ? availabilityPath : undefined,
      ...(parameterGroups.length ? { parameterGroups } : {}),
      parameters: parameters.map(({ name: parameterName, type, parameter }) => {
        const annotations = {
          ...parameter,
          ...meta.getObjectIfLoaded<Record<string, unknown>>(`/$Annotations/${name}/${parameterName}`),
          ...meta.getObjectIfLoaded<Record<string, unknown>>(`/$Annotations/${bindingReference}/${parameterName}`),
          ...meta.getObjectIfLoaded<Record<string, unknown>>(`/$Annotations/${reference}/${parameterName}`),
        }
        const facets = propertyFacets(parameter)
        const mandatory = annotation(annotations, `${common}.FieldControl`) === `${common}.FieldControlType/Mandatory`
        const valueList = record(annotation(annotations, `${common}.ValueList`))
        const defaultValue = actionParameterDefault(annotations[`@${ui}.ParameterDefaultValue`], binding.name)
        const visibility = annotation(annotations, `${ui}.Hidden`)
        const hiddenPath = actionParameterContextPath(visibility, binding.name)
        const expression = record(visibility)?.operator !== undefined
          ? visibility as ODataActionParameterVisibilityExpression
          : !hiddenPath && relativePropertyPath(visibility) ? { $Path: visibility } : undefined
        return {
          name: parameterName,
          type,
          label: string(annotation(annotations, `${common}.Label`)) ?? parameterName,
          nullable: parameter.$Nullable !== false,
          optional: annotation(annotations, `${core}.OptionalParameter`) !== undefined,
          collection: parameter.$Collection === true,
          ...(mandatory ? { mandatory: true } : {}),
          ...(valueList ? { valueList } : {}),
          ...(visibility === true ? { hidden: true } : {}),
          ...(hiddenPath ? { hiddenPath } : {}),
          ...(expression ? { hiddenExpression: { bindingParameter: binding.name, expression } } : {}),
          ...(Object.values(facets).some(value => value !== undefined) ? { facets } : {}),
          ...(defaultValue ? { defaultValue } : {}),
        }
      }),
    }
  }))
  return actions.filter(action => action !== undefined)
}

export async function resolveODataObjectPageMetadata(request: ODataControlMetadataRequest): Promise<ODataObjectPageMetadata> {
  const path = controlMetadataDataPath(request.path, request.context?.getPath() || undefined)
  if (!path)
    throw new Error('A relative object page metadata path requires an OData context.')

  let source: Record<string, unknown> | undefined
  let type: Record<string, unknown> | undefined
  if (request.version === 4) {
    const meta = request.model.getMetaModel()
    source = await meta.requestObject(meta.getMetaPath(path))
    if (typeof source?.$Type === 'string')
      type = await meta.requestObject(`/${source.$Type}`)
  }
  else {
    const meta = request.model.getMetaModel()
    await meta.loaded()
    source = meta.getMetaContext(path)?.getObject<Record<string, unknown>>()
  }

  const header = record(annotation(source, `${ui}.HeaderInfo`) ?? annotation(type, `${ui}.HeaderInfo`))
  const title = record(header?.Title)?.Value
  const description = record(header?.Description)?.Value
  const readGroups = (term: 'Facets' | 'HeaderFacets') => {
    const groups: ODataObjectPageFacetGroup[] = []
    const facets: ODataObjectPageFacet[] = []
    const facetKeys = new Set<string>()
    const groupKeys = new Set<string>()
    function availableKey(base: string, keys: Set<string>) {
      let key = base
      for (let occurrence = 2; keys.has(key); occurrence++)
        key = `${base}#${occurrence}`
      keys.add(key)
      return key
    }

    function addFacets(entries: unknown, parent?: ODataObjectPageFacetGroup, hiddenPaths: readonly string[] = [], inheritedHidden = false) {
      if (!Array.isArray(entries))
        return
      for (const entry of entries) {
        const facet = record(entry)
        if (!facet)
          continue
        const visibility = annotation(facet, `${ui}.Hidden`)
        const hidden = inheritedHidden || visibility === true
        const conditions = relativePropertyPath(visibility) ? [...hiddenPaths, visibility] : hiddenPaths
        const label = string(facet.Label)
        if (facet.Facets) {
          if (parent || !label) {
            addFacets(facet.Facets, parent, conditions, hidden)
          }
          else {
            const group: ODataObjectPageFacetGroup = { key: availableKey(string(facet.ID) ?? label, groupKeys), label, kind: 'collection', facets: [] }
            addFacets(facet.Facets, group, conditions, hidden)
            if (group.facets.length)
              groups.push(group)
          }
          continue
        }
        const target = string(facet.Target)
        const match = target?.match(/^(?:(.+)\/)?@(?:com\.sap\.vocabularies\.UI\.v1|UI)\.(LineItem|PresentationVariant|SelectionPresentationVariant|Identification|FieldGroup)(?:#(.+))?$/)
        const variant = match?.[2] === 'PresentationVariant' || match?.[2] === 'SelectionPresentationVariant'
        if (!match || (match[1] && !relativePropertyPath(match[1])) || ((term === 'HeaderFacets' || request.version !== 4) && variant) || (term === 'HeaderFacets' && match[2] === 'LineItem'))
          continue
        const annotationTerm = match[2] as ODataObjectPageFacet['term']
        const key = availableKey(string(facet.ID) ?? target!, facetKeys)
        const reference: ODataObjectPageFacet = {
          key,
          label: label ?? match[3] ?? annotationTerm,
          path: match[1] ?? '',
          term: annotationTerm,
          qualifier: match[3],
          hidden: hidden || undefined,
          hiddenPaths: conditions.length ? conditions : undefined,
        }
        facets.push(reference)
        if (parent)
          parent.facets.push(reference)
        else
          groups.push({ key: availableKey(reference.key, groupKeys), label: reference.label, kind: 'reference', facets: [reference] })
      }
    }
    addFacets(annotation(source, `${ui}.${term}`) ?? annotation(type, `${ui}.${term}`))
    return { groups, facets }
  }
  const details = readGroups('Facets')
  const identification = annotation(source, `${ui}.Identification`) ?? annotation(type, `${ui}.Identification`)
  return {
    typeName: string(header?.TypeName),
    titlePath: relativePropertyPath(title) ? title : undefined,
    descriptionPath: relativePropertyPath(description) ? description : undefined,
    facets: details.facets,
    sectionGroups: details.groups,
    headerGroups: readGroups('HeaderFacets').groups,
    actions: request.version === 4 ? await readEntityActions(request.model.getMetaModel(), identification, string(source?.$Type)) : [],
  }
}
