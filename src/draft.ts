import type { ODataOperationOptions } from './model'

export interface ODataDraftActions {
  /** Service-relative operation path declared by Common.DraftRoot.NewAction. */
  newAction?: string
  edit?: string
  activate?: string
  discard?: string
  prepare?: string
  share?: string
}

export interface ODataEntityKeyProperty {
  name: string
  type?: string
}

export interface ODataDraftParameterDefault {
  kind: 'literal' | 'path' | 'odata-literal'
  value: string | number | boolean | null
}

export interface ODataDraftNewActionParameter {
  name: string
  type: string
  nullable: boolean
  collection: boolean
  optional: boolean
  mandatory: boolean
  hidden: boolean
  label?: string
  maxLength?: number
  precision?: number
  scale?: number
  defaultValue?: ODataDraftParameterDefault
}

export interface ODataDraftNewActionMetadata {
  /** Bound operation path, or the legacy service-root import name. */
  actionPath: string
  /** @deprecated Use actionPath; retained as the operation/import's local name. */
  importName: string
  actionName: string
  defaultValuesFunction?: string
  parameters: ODataDraftNewActionParameter[]
}

/** OData V2 function-import declaration used to invoke a Common.DraftRoot action. */
export interface ODataV2DraftFunctionImport {
  name: string
  method: 'GET' | 'POST'
  parameters: Array<{ name: string, type?: string, nullable: boolean }>
}

export interface ODataDraftNewActionDefaultOptions extends ODataOperationOptions {
  /** Values returned by the action's Common.DefaultValuesFunction or supplied by the app. */
  defaultValues?: Record<string, unknown>
  /** Data used to resolve path defaults from UI.ParameterDefaultValue. */
  parameterContext?: Record<string, unknown>
  /** Fetch the action's Common.DefaultValuesFunction (defaults to true). */
  loadServiceDefaults?: boolean
}

export interface ODataDraftNewActionOptions extends ODataDraftCreateOptions, ODataDraftNewActionDefaultOptions {}

export type ODataDraftAction = 'edit' | 'activate' | 'discard' | 'prepare'

export type ODataDraftMode = 'draft' | 'collaborative' | 'local'

export interface ODataDraftShareUser {
  UserID: string
  UserAccessRole: string
}

export interface ODataDraftShareOptions {
  Users: readonly ODataDraftShareUser[]
  ShareAll?: boolean
  IsDeltaUpdate?: boolean
}

/** Bound actions that acquire and release an active-object lock using X-Edit-Lock. */
export interface ODataLocalEditLock {
  acquireAction: string
  releaseAction: string
}

export interface ODataDraftSessionOptions extends ODataDraftOperationOptions {
  /** The group for property updates. Lifecycle action requests use groupId separately. */
  updateGroupId?: string
  /** V4 editing strategy. Defaults to the existing server draft flow. */
  mode?: ODataDraftMode
  /** A user/tenant namespace for local edits on services shared by multiple accounts. */
  localStorageScope?: string
  /** Backend lock actions for saving local changes directly to active entities. */
  localLock?: ODataLocalEditLock
}

export interface ODataDraftOperationOptions extends ODataOperationOptions {
  /** Use the draft entity DELETE endpoint on services such as SAP CAP. */
  discardMethod?: 'DELETE'
  actions?: Partial<ODataDraftActions>
  preserveChanges?: boolean
  sideEffectsQualifier?: string
}

export interface ODataDraftCreateOptions extends ODataOperationOptions {
  /** Entity key order from CSDL. If omitted, the model resolves it from `$metadata`. */
  keyProperties?: string[]
  /** EDM primitive types used to serialize key literals when `keyProperties` is supplied. */
  propertyTypes?: Record<string, string>
  /** Service-relative action path, or service-root import name for legacy CSDL. */
  newAction?: string
}

const ACTION_REFERENCES: Record<ODataDraftAction, string> = {
  edit: 'EditAction',
  activate: 'ActivationAction',
  discard: 'DiscardAction',
  prepare: 'PreparationAction',
}

const FALLBACK_NAMES: Record<ODataDraftAction, string[]> = {
  edit: ['Edit', 'draftEdit'],
  activate: ['Activate', 'draftActivate'],
  discard: ['Discard', 'draftDiscard'],
  prepare: ['Prepare', 'draftPrepare'],
}

function actionName(reference: string | undefined): { namespace?: string, name?: string, signature?: string } {
  if (!reference)
    return {}
  const operation = reference.split('/').at(-1) ?? reference
  const signatureStart = operation.indexOf('(')
  const qualifiedName = (signatureStart < 0 ? operation : operation.slice(0, signatureStart)).trim()
  const separator = qualifiedName.lastIndexOf('.')
  const signature = signatureStart < 0 ? undefined : operation.slice(signatureStart + 1, operation.lastIndexOf(')'))
  return separator < 0
    ? { name: qualifiedName, ...(signature !== undefined ? { signature } : {}) }
    : { namespace: qualifiedName.slice(0, separator), name: qualifiedName.slice(separator + 1), ...(signature !== undefined ? { signature } : {}) }
}

function propertyValue(record: Element, name: string): string | undefined {
  const value = Array.from(record.children).find(child => child.localName === 'PropertyValue' && child.getAttribute('Property') === name)
  return value?.getAttribute('String')
    ?? Array.from(value?.children ?? []).find(child => child.localName === 'String')?.textContent?.trim()
    ?? undefined
}

/** Resolve SAP Common.DraftRoot lifecycle actions and collection-bound NewAction from OData CSDL XML. */
export function parseODataDraftActions(metadataXml: string, entitySetName: string): ODataDraftActions | undefined {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData draft action discovery requires a DOMParser implementation.')

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return undefined

  const schemas = Array.from(document.getElementsByTagNameNS('*', 'Schema'))
  const entitySet = Array.from(document.getElementsByTagNameNS('*', 'EntitySet'))
    .find(element => element.getAttribute('Name') === entitySetName)
  const typeName = entitySet?.getAttribute('EntityType')
  if (!entitySet || !typeName)
    return undefined

  const separator = typeName.lastIndexOf('.')
  const typePrefix = separator < 0 ? '' : typeName.slice(0, separator)
  const shortTypeName = separator < 0 ? typeName : typeName.slice(separator + 1)
  const typeSchema = schemas.find(schema => !typePrefix
    || schema.getAttribute('Namespace') === typePrefix
    || schema.getAttribute('Alias') === typePrefix)
  const namespace = typeSchema?.getAttribute('Namespace') ?? typePrefix
  const fullTypeName = namespace ? `${namespace}.${shortTypeName}` : typeName
  const alias = typeSchema?.getAttribute('Alias')
  const aliasTypeName = alias ? `${alias}.${shortTypeName}` : ''
  const container = Array.from(typeSchema?.children ?? []).find(child => child.localName === 'EntityContainer')
  const containerName = container?.getAttribute('Name')
  const targets = [
    containerName && namespace ? `${namespace}.${containerName}/${entitySetName}` : '',
    containerName && alias ? `${alias}.${containerName}/${entitySetName}` : '',
  ].filter(Boolean)
  const entityType = Array.from(typeSchema?.children ?? []).find(child => child.localName === 'EntityType' && child.getAttribute('Name') === shortTypeName)
  const annotationBlocks = Array.from(document.getElementsByTagNameNS('*', 'Annotations'))
    .filter(block => [typeName, fullTypeName, aliasTypeName, ...targets].includes(block.getAttribute('Target') ?? ''))
  const annotations = [
    ...Array.from(entitySet.children).filter(child => child.localName === 'Annotation'),
    ...Array.from(entityType?.children ?? []).filter(child => child.localName === 'Annotation'),
    ...annotationBlocks.flatMap(block => Array.from(block.children).filter(child => child.localName === 'Annotation')),
  ]
  const draftAnnotation = annotations.find(annotation => (annotation.getAttribute('Term') ?? '').endsWith('.DraftRoot'))
  const record = Array.from(draftAnnotation?.children ?? []).find(child => child.localName === 'Record')
  if (!record)
    return undefined

  const boundActions = Array.from(document.getElementsByTagNameNS('*', 'Action'))
    .filter((action) => {
      const bindingParameter = Array.from(action.children).find(child => child.localName === 'Parameter')
      return action.getAttribute('IsBound') === 'true'
        && [typeName, fullTypeName, aliasTypeName].includes(bindingParameter?.getAttribute('Type') ?? '')
    })
  const legacyImports = Array.from(document.getElementsByTagNameNS('*', 'FunctionImport'))
    .filter((operation) => {
      const actionFor = operation.getAttribute('sap:action-for')
        ?? operation.getAttributeNS('http://www.sap.com/Protocols/SAPData', 'action-for')
      return [typeName, fullTypeName, aliasTypeName].includes(actionFor ?? '')
    })

  const resolveLegacyNewActionImport = (reference: string | undefined): string | undefined => {
    if (!reference)
      return undefined
    const parts = reference.split('/')
    const importName = parts.at(-1)
    const containerReference = parts.at(-2)
    if (!importName || !containerReference)
      return undefined

    const containerSeparator = containerReference.lastIndexOf('.')
    const containerNamespace = containerSeparator < 0 ? undefined : containerReference.slice(0, containerSeparator)
    const containerName = containerSeparator < 0 ? containerReference : containerReference.slice(containerSeparator + 1)
    const containerSchema = containerNamespace
      ? schemas.find(schema => schema.getAttribute('Namespace') === containerNamespace || schema.getAttribute('Alias') === containerNamespace)
      : undefined
    const containers = (containerSchema ? [containerSchema] : schemas).flatMap(schema =>
      Array.from(schema.children).filter(child => child.localName === 'EntityContainer' && child.getAttribute('Name') === containerName),
    )
    if (containers.length !== 1)
      return undefined

    const actionImport = Array.from(containers[0]!.children)
      .find(child => (child.localName === 'ActionImport' || child.localName === 'FunctionImport') && child.getAttribute('Name') === importName)
    if (actionImport?.localName === 'FunctionImport')
      return importName
    const operationReference = actionImport?.getAttribute('Action')
    if (!operationReference)
      return undefined
    const operation = actionName(operationReference)
    const operationSchema = operation.namespace
      ? schemas.find(schema => schema.getAttribute('Namespace') === operation.namespace || schema.getAttribute('Alias') === operation.namespace)
      : typeSchema
    const unboundAction = Array.from(operationSchema?.children ?? []).find(child =>
      child.localName === 'Action'
      && child.getAttribute('Name') === operation.name
      && child.getAttribute('IsBound') !== 'true',
    )
    // Action imports are invoked at the service root using the import's own name.
    return unboundAction ? importName : undefined
  }

  const resolveNewAction = (reference: string | undefined): string | undefined => {
    if (!reference)
      return undefined

    const operation = actionName(reference)
    if (operation.name) {
      const operationSchemas = operation.namespace
        ? schemas.filter(schema => schema.getAttribute('Namespace') === operation.namespace || schema.getAttribute('Alias') === operation.namespace)
        : typeSchema ? [typeSchema] : schemas
      const bindingTypes = new Set([
        `Collection(${typeName})`,
        `Collection(${fullTypeName})`,
        ...(aliasTypeName ? [`Collection(${aliasTypeName})`] : []),
      ])
      const candidates = operationSchemas.flatMap(schema => Array.from(schema.children)
        .filter(element => element.localName === 'Action'
          && element.getAttribute('Name') === operation.name
          && element.getAttribute('IsBound') === 'true')
        .filter((element) => {
          const parameters = Array.from(element.children).filter(child => child.localName === 'Parameter')
          if (!bindingTypes.has(parameters[0]?.getAttribute('Type') ?? ''))
            return false
          if (!operation.signature)
            return true
          return parameters.map(parameter => parameter.getAttribute('Type') ?? '').join(',') === operation.signature
        })
        .filter((element) => {
          const returnType = Array.from(element.children).find(child => child.localName === 'ReturnType')?.getAttribute('Type')
          return !returnType || [typeName, fullTypeName, aliasTypeName].includes(returnType)
        }))
      if (candidates.length > 1)
        throw new TypeError(`The DraftRoot NewAction reference "${reference}" is ambiguous for entity set "${entitySetName}".`)
      const candidate = candidates[0]
      if (candidate) {
        const operationNamespace = candidate.parentElement?.getAttribute('Namespace')
        return `${entitySetName}/${operationNamespace ? `${operationNamespace}.` : ''}${candidate.getAttribute('Name')}`
      }
    }

    // Older/custom services may still point NewAction at an unbound ActionImport.
    return resolveLegacyNewActionImport(reference)
  }

  const resolveAction = (reference: string | undefined, fallbackNames: string[]): string | undefined => {
    const referenceParts = actionName(reference)
    const referenceSchema = referenceParts.namespace
      ? schemas.find(schema => schema.getAttribute('Namespace') === referenceParts.namespace
        || schema.getAttribute('Alias') === referenceParts.namespace)
      : undefined
    const canonicalReferenceNamespace = referenceSchema?.getAttribute('Namespace') ?? referenceParts.namespace
    const byReference = referenceParts.name
      ? boundActions.find(action => action.getAttribute('Name') === referenceParts.name
        && (!canonicalReferenceNamespace || action.parentElement?.getAttribute('Namespace') === canonicalReferenceNamespace))
      : undefined

    const legacyByReference = referenceParts.name
      ? legacyImports.find(operation => operation.getAttribute('Name') === referenceParts.name)
      : undefined

    // A declared DraftRoot action owns the mapping; do not silently substitute another action.
    if (reference) {
      return byReference
        ? `${byReference.parentElement?.getAttribute('Namespace')}.${byReference.getAttribute('Name')}`
        : legacyByReference?.getAttribute('Name') ?? undefined
    }

    for (const name of fallbackNames) {
      const lower = name.toLowerCase()
      const canonical = lower.startsWith('draft') ? lower.slice(5) : `draft${name}`.toLowerCase()
      const action = boundActions.find(candidate => [lower, canonical].includes(candidate.getAttribute('Name')?.toLowerCase() ?? ''))
      if (action)
        return `${action.parentElement?.getAttribute('Namespace')}.${action.getAttribute('Name')}`
      const functionImport = legacyImports.find(candidate => [lower, canonical].includes(candidate.getAttribute('Name')?.toLowerCase() ?? ''))
      if (functionImport)
        return functionImport.getAttribute('Name') ?? undefined
    }
    return undefined
  }

  const result = Object.fromEntries((Object.keys(ACTION_REFERENCES) as ODataDraftAction[]).flatMap((kind) => {
    const resolved = resolveAction(propertyValue(record, ACTION_REFERENCES[kind]), FALLBACK_NAMES[kind])
    return resolved ? [[kind, resolved]] : []
  })) as ODataDraftActions
  const newAction = resolveNewAction(propertyValue(record, 'NewAction'))
  if (newAction)
    result.newAction = newAction
  const share = resolveAction(propertyValue(record, 'ShareAction'), [])
  if (share)
    result.share = share
  return result
}

/** Resolve the V2 FunctionImport declaration referenced by a DraftRoot annotation. */
export function parseODataV2DraftFunctionImport(metadataXml: string, entitySetName: string, actionReference: string, allowUnbound = false): ODataV2DraftFunctionImport | undefined {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData V2 draft action discovery requires a DOMParser implementation.')
  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return undefined
  const operationName = actionReference.split('/').at(-1)?.split('(')[0]
  if (!operationName)
    return undefined
  const entitySet = Array.from(document.getElementsByTagNameNS('*', 'EntitySet')).find(element => element.getAttribute('Name') === entitySetName)
  const typeName = entitySet?.getAttribute('EntityType')
  if (!typeName)
    return undefined
  const schemas = Array.from(document.getElementsByTagNameNS('*', 'Schema'))
  const separator = typeName.lastIndexOf('.')
  const typePrefix = separator < 0 ? '' : typeName.slice(0, separator)
  const typeSchema = schemas.find(schema => !typePrefix || schema.getAttribute('Namespace') === typePrefix || schema.getAttribute('Alias') === typePrefix)
  const fullTypeName = `${typeSchema?.getAttribute('Namespace') ?? typePrefix}${separator >= 0 ? `.${typeName.slice(separator + 1)}` : typeName}`
  const aliasTypeName = typeSchema?.getAttribute('Alias') ? `${typeSchema.getAttribute('Alias')}.${typeName.slice(separator + 1)}` : ''
  const operation = Array.from(document.getElementsByTagNameNS('*', 'FunctionImport')).find((candidate) => {
    const actionFor = candidate.getAttribute('sap:action-for')
      ?? candidate.getAttributeNS('http://www.sap.com/Protocols/SAPData', 'action-for')
    return candidate.getAttribute('Name') === operationName
      && ((allowUnbound && !actionFor) || [typeName, fullTypeName, aliasTypeName].includes(actionFor ?? ''))
  })
  if (!operation)
    return undefined
  const method = operation.getAttribute('m:HttpMethod')
    ?? operation.getAttributeNS('http://schemas.microsoft.com/ado/2007/08/dataservices/metadata', 'HttpMethod')
  return {
    name: operationName,
    method: method?.toUpperCase() === 'GET' ? 'GET' : 'POST',
    parameters: Array.from(operation.children)
      .filter(child => child.localName === 'Parameter' && (child.getAttribute('Mode') ?? 'In') === 'In')
      .map(parameter => ({
        name: parameter.getAttribute('Name') ?? '',
        type: parameter.getAttribute('Type') ?? undefined,
        nullable: parameter.getAttribute('Nullable') !== 'false',
      }))
      .filter(parameter => Boolean(parameter.name)),
  }
}

/** Resolve the collection-bound NewAction signature, dialog facets, and parameter defaults from CSDL. */
export function parseODataDraftNewActionMetadata(metadataXml: string, entitySetName: string): ODataDraftNewActionMetadata | undefined {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData draft action discovery requires a DOMParser implementation.')

  const draftActions = parseODataDraftActions(metadataXml, entitySetName)
  if (!draftActions?.newAction)
    return undefined
  const actionPath = draftActions.newAction

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return undefined
  const entitySet = Array.from(document.getElementsByTagNameNS('*', 'EntitySet'))
    .find(element => element.getAttribute('Name') === entitySetName)
  const entityTypeName = entitySet?.getAttribute('EntityType')
  if (!entitySet || !entityTypeName)
    return undefined

  const operationSegments = actionPath.split('/')
  const operationPath = operationSegments.at(-1) ?? actionPath
  let operation = actionName(operationPath)
  if (!operation.name)
    return undefined
  const schemas = Array.from(document.getElementsByTagNameNS('*', 'Schema'))
  let actionSchema = operation.namespace
    ? schemas.find(schema => schema.getAttribute('Namespace') === operation.namespace || schema.getAttribute('Alias') === operation.namespace)
    : schemas.find(schema => Array.from(schema.children).some(child => child.localName === 'EntitySet' && child.getAttribute('Name') === entitySetName))

  const isCollectionBound = operationSegments.length > 1
  if (!isCollectionBound) {
    const actionImports = Array.from(document.getElementsByTagNameNS('*', 'ActionImport'))
      .filter(actionImport => actionImport.getAttribute('Name') === operationPath)
    const actionImport = actionImports.find(candidate => candidate.parentElement === entitySet.parentElement)
      ?? (actionImports.length === 1 ? actionImports[0] : undefined)
    const actionReference = actionImport?.getAttribute('Action')
    if (!actionReference)
      return undefined
    operation = actionName(actionReference)
    actionSchema = operation.namespace
      ? schemas.find(schema => schema.getAttribute('Namespace') === operation.namespace || schema.getAttribute('Alias') === operation.namespace)
      : actionSchema
  }
  const operationName = operation.name
  if (!operationName)
    return undefined

  const entityTypeSeparator = entityTypeName.lastIndexOf('.')
  const entityTypeNamespace = entityTypeSeparator < 0 ? '' : entityTypeName.slice(0, entityTypeSeparator)
  const entityTypeShortName = entityTypeSeparator < 0 ? entityTypeName : entityTypeName.slice(entityTypeSeparator + 1)
  const entityTypeSchema = schemas.find(schema => !entityTypeNamespace
    || schema.getAttribute('Namespace') === entityTypeNamespace
    || schema.getAttribute('Alias') === entityTypeNamespace)
  const canonicalEntityType = `${entityTypeSchema?.getAttribute('Namespace') ?? entityTypeNamespace}${entityTypeNamespace ? '.' : ''}${entityTypeShortName}`
  const alias = entityTypeSchema?.getAttribute('Alias')
  const collectionBindingTypes = new Set([
    `Collection(${entityTypeName})`,
    `Collection(${canonicalEntityType})`,
    ...(alias ? [`Collection(${alias}.${entityTypeShortName})`] : []),
  ])
  const action = Array.from(actionSchema?.children ?? []).find(candidate =>
    candidate.localName === 'Action'
    && candidate.getAttribute('Name') === operationName
    && (isCollectionBound ? candidate.getAttribute('IsBound') === 'true' : candidate.getAttribute('IsBound') !== 'true')
    && (!isCollectionBound || collectionBindingTypes.has(Array.from(candidate.children).find(child => child.localName === 'Parameter')?.getAttribute('Type') ?? '')),
  )
  if (!action)
    return undefined

  const namespace = actionSchema?.getAttribute('Namespace') ?? operation.namespace ?? ''
  const actionAlias = actionSchema?.getAttribute('Alias')
  const actionNameCanonical = namespace ? `${namespace}.${operationName}` : operationName
  const actionNameAlias = actionAlias ? `${actionAlias}.${operationName}` : undefined
  const allParameters = Array.from(action.children).filter(child => child.localName === 'Parameter')
  const parameters = isCollectionBound ? allParameters.slice(1) : allParameters
  const parameterTypes = allParameters.map(parameter => parameter.getAttribute('Type') ?? '').join(',')
  const operationTargets = [
    `${actionNameCanonical}(${parameterTypes})`,
    ...(actionNameAlias ? [`${actionNameAlias}(${parameterTypes})`] : []),
    `${operation.name}(${parameterTypes})`,
    `${actionNameCanonical}(${parameters.map(parameter => parameter.getAttribute('Name') ?? '').join(',')})`,
    ...(actionNameAlias ? [`${actionNameAlias}(${parameters.map(parameter => parameter.getAttribute('Name') ?? '').join(',')})`] : []),
    actionNameCanonical,
    actionNameAlias ?? '',
    operation.name,
  ].filter(Boolean)
  const annotationBlocks = Array.from(document.getElementsByTagNameNS('*', 'Annotations'))
  const actionAnnotations = [
    ...Array.from(action.children).filter(child => child.localName === 'Annotation'),
    ...annotationBlocks
      .filter(block => operationTargets.includes(block.getAttribute('Target') ?? ''))
      .flatMap(block => Array.from(block.children).filter(child => child.localName === 'Annotation')),
  ]
  const defaultValuesFunction = actionAnnotations
    .find(annotation => (annotation.getAttribute('Term') ?? '').endsWith('.DefaultValuesFunction'))
    ?.getAttribute('String')
    ?.trim()

  const parameterMetadata = parameters.map((parameter): ODataDraftNewActionParameter => {
    const name = parameter.getAttribute('Name') ?? ''
    const typeReference = parameter.getAttribute('Type') ?? ''
    const collection = /^Collection\((.*)\)$/.exec(typeReference)
    const type = collection?.[1] ?? typeReference
    const parameterTargets = [
      ...operationTargets.flatMap(target => [`${target}/${name}`, `${target}(${name})`]),
      `${actionPath}/${name}`,
    ]
    const annotations = [
      ...Array.from(parameter.children).filter(child => child.localName === 'Annotation'),
      ...annotationBlocks
        .filter(block => parameterTargets.includes(block.getAttribute('Target') ?? ''))
        .flatMap(block => Array.from(block.children).filter(child => child.localName === 'Annotation')),
    ]
    const parameterAnnotation = (suffix: string) => annotations.find(annotation => (annotation.getAttribute('Term') ?? '').endsWith(suffix))
    const optionalAnnotation = parameterAnnotation('.OptionalParameter')
    const optionalRecord = Array.from(optionalAnnotation?.children ?? []).find(child => child.localName === 'Record')
    const optionalDefault = Array.from(optionalRecord?.children ?? [])
      .find(child => child.localName === 'PropertyValue' && child.getAttribute('Property') === 'DefaultValue')
    const defaultValue = parameterAnnotation('.ParameterDefaultValue')
      ? parseDraftParameterDefault(parameterAnnotation('.ParameterDefaultValue')!)
      : optionalDefault ? parseDraftParameterDefault(optionalDefault) : undefined
    const fieldControl = parameterAnnotation('.FieldControl')?.getAttribute('EnumMember') ?? ''
    const hiddenValue = parameterAnnotation('.Hidden')
    const hidden = hiddenValue ? parseDraftParameterDefault(hiddenValue) : undefined
    const labelAnnotation = parameterAnnotation('.Label')
    const label = labelAnnotation?.getAttribute('String')
      ?? Array.from(labelAnnotation?.children ?? []).find(child => child.localName === 'String')?.textContent?.trim()
    const maxLength = parseFacet(parameter.getAttribute('MaxLength'))
    const precision = parseFacet(parameter.getAttribute('Precision'))
    const scale = parseFacet(parameter.getAttribute('Scale'))
    const nullable = parameter.getAttribute('Nullable') !== 'false'
    const mandatory = !optionalAnnotation && (!nullable || fieldControl.endsWith('/Mandatory'))

    return {
      name,
      type,
      nullable,
      collection: Boolean(collection),
      optional: Boolean(optionalAnnotation),
      mandatory,
      hidden: hidden?.kind === 'literal' && hidden.value === true,
      ...(label ? { label } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      ...(precision !== undefined ? { precision } : {}),
      ...(scale !== undefined ? { scale } : {}),
      ...(defaultValue ? { defaultValue } : {}),
    }
  }).filter(parameter => Boolean(parameter.name))

  return {
    actionPath,
    importName: operationName,
    actionName: actionNameCanonical,
    ...(defaultValuesFunction ? { defaultValuesFunction } : {}),
    parameters: parameterMetadata,
  }
}

/** Combine app/service defaults, CSDL defaults, and explicit values for a NewAction call. */
export function resolveODataDraftNewActionParameters(
  metadata: ODataDraftNewActionMetadata,
  parameters: Record<string, unknown>,
  options: ODataDraftNewActionDefaultOptions = {},
  validateMandatory = true,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = { ...options.defaultValues }
  for (const parameter of metadata.parameters) {
    if (Object.hasOwn(parameters, parameter.name) || !parameter.defaultValue)
      continue
    const value = parameter.defaultValue.kind === 'path'
      ? resolveDraftContextPath(options.parameterContext, String(parameter.defaultValue.value))
      : parameter.defaultValue.value
    if (value !== undefined)
      resolved[parameter.name] = value
  }
  Object.assign(resolved, parameters)

  const missing = validateMandatory
    ? metadata.parameters.filter(parameter => parameter.mandatory
      && (resolved[parameter.name] === undefined || resolved[parameter.name] === null || resolved[parameter.name] === ''))
    : []
  if (missing.length > 0)
    throw new TypeError(`Missing mandatory NewAction parameter${missing.length === 1 ? '' : 's'}: ${missing.map(parameter => parameter.name).join(', ')}.`)
  return resolved
}

function resolveDraftContextPath(context: Record<string, unknown> | undefined, path: string): unknown {
  if (!context)
    return undefined
  return path.replace(/^\/+/, '').split('/').filter(Boolean).reduce<unknown>((value, segment) => {
    return value && typeof value === 'object' ? (value as Record<string, unknown>)[segment] : undefined
  }, context)
}

function parseDraftParameterDefault(element: Element): ODataDraftParameterDefault | undefined {
  const pathValue = ['Path', 'PropertyPath', 'NavigationPropertyPath', 'AnnotationPath']
    .map(name => element.getAttribute(name) ?? Array.from(element.children).find(child => child.localName === name)?.textContent?.trim())
    .find(value => value !== undefined && value !== '')
  if (pathValue !== undefined)
    return { kind: 'path', value: pathValue }

  const literalNames = ['String', 'Bool', 'Int', 'Int64', 'Float', 'Decimal', 'EnumMember', 'Guid', 'Date', 'DateTimeOffset', 'TimeOfDay']
  for (const name of literalNames) {
    const value = element.getAttribute(name)
      ?? Array.from(element.children).find(child => child.localName === name)?.textContent?.trim()
    if (value === null || value === undefined)
      continue
    if (name === 'Bool')
      return { kind: 'literal', value: value === 'true' }
    if (['Int', 'Int64', 'Float', 'Decimal'].includes(name)) {
      const numericValue = Number(value)
      return { kind: 'literal', value: Number.isFinite(numericValue) ? numericValue : value }
    }
    return { kind: name === 'EnumMember' ? 'odata-literal' : 'literal', value }
  }
  if (element.hasAttribute('Null') || Array.from(element.children).some(child => child.localName === 'Null'))
    return { kind: 'literal', value: null }
  return undefined
}

function parseFacet(value: string | null): number | undefined {
  if (!value || value === 'max')
    return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

/** Resolve ordered key properties and their EDM types for an entity set. */
export function parseODataEntityKeyProperties(metadataXml: string, entitySetName: string): ODataEntityKeyProperty[] | undefined {
  if (typeof DOMParser === 'undefined')
    throw new Error('OData key discovery requires a DOMParser implementation.')

  const document = new DOMParser().parseFromString(metadataXml, 'application/xml')
  if (document.querySelector('parsererror'))
    return undefined
  const entitySet = Array.from(document.getElementsByTagNameNS('*', 'EntitySet'))
    .find(element => element.getAttribute('Name') === entitySetName)
  const typeName = entitySet?.getAttribute('EntityType')
  if (!typeName)
    return undefined

  const schemas = Array.from(document.getElementsByTagNameNS('*', 'Schema'))
  const separator = typeName.lastIndexOf('.')
  const namespaceOrAlias = separator < 0 ? '' : typeName.slice(0, separator)
  const entityTypeName = separator < 0 ? typeName : typeName.slice(separator + 1)
  const schema = schemas.find(candidate => !namespaceOrAlias
    || candidate.getAttribute('Namespace') === namespaceOrAlias
    || candidate.getAttribute('Alias') === namespaceOrAlias)
  const entityType = Array.from(schema?.children ?? []).find(child => child.localName === 'EntityType' && child.getAttribute('Name') === entityTypeName)
  const key = Array.from(entityType?.children ?? []).find(child => child.localName === 'Key')
  if (!key)
    return undefined

  const propertyTypes = new Map(Array.from(entityType?.children ?? [])
    .filter(child => child.localName === 'Property')
    .map(property => [property.getAttribute('Name') ?? '', property.getAttribute('Type') ?? undefined]))
  const properties = Array.from(key.children)
    .filter(child => child.localName === 'PropertyRef')
    .map((propertyRef) => {
      const name = propertyRef.getAttribute('Name') ?? ''
      return { name, type: propertyTypes.get(name) }
    })
    .filter(property => Boolean(property.name))
  return properties.length > 0 ? properties : undefined
}

/** Build a persisted RAP draft context path from the key values returned by POST. */
export function buildODataDraftEntityPath(entitySet: string, entity: Record<string, unknown>, keyProperties: ODataEntityKeyProperty[]): string {
  const keys = keyProperties.filter(property => property.name !== 'IsActiveEntity')
  if (keys.length === 0)
    throw new TypeError(`The OData entity set "${entitySet}" has no key properties for a draft context.`)

  const entityPath = buildODataEntityPath(entitySet, entity, keys)
  return `${entityPath.slice(0, -1)},IsActiveEntity=false)`
}

/** Build a canonical entity path from CSDL key values. */
export function buildODataEntityPath(entitySet: string, entity: Record<string, unknown>, keyProperties: ODataEntityKeyProperty[]): string {
  if (keyProperties.length === 0)
    throw new TypeError(`The OData entity set "${entitySet}" has no key properties.`)
  const keyPredicate = keyProperties.map(({ name, type }) => {
    const value = entity[name]
    if (value === undefined || value === null)
      throw new TypeError(`The OData draft response is missing key property "${name}".`)
    const literal = serializeKeyLiteral(name, value, type)
    return `${name}=${literal}`
  }).join(',')
  return `${entitySet.replace(/^\/+|\/+$/g, '')}(${keyPredicate})`
}

function serializeKeyLiteral(name: string, value: unknown, type?: string): string {
  const text = String(value)
  if (!type || type === 'Edm.String')
    return `'${text.replace(/'/g, '\'\'')}'`
  if (type === 'Edm.Boolean') {
    if (value === true || text.toLowerCase() === 'true')
      return 'true'
    if (value === false || text.toLowerCase() === 'false')
      return 'false'
    throw new TypeError(`OData key property "${name}" must be a boolean.`)
  }
  if (/^Edm\.(?:Byte|SByte|Int16|Int32|Int64)$/.test(type)) {
    if (!/^[+-]?\d+$/.test(text))
      throw new TypeError(`OData key property "${name}" must be an integer.`)
    return text
  }
  if (/^Edm\.(?:Decimal|Single|Double)$/.test(type)) {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text))
      throw new TypeError(`OData key property "${name}" must be numeric.`)
    return text
  }
  return text
}

/** Add or replace the RAP IsActiveEntity key component without changing other key predicates. */
export function withDraftActiveState(entityPath: string, isActiveEntity: boolean): string {
  const queryIndex = entityPath.indexOf('?')
  const path = queryIndex < 0 ? entityPath : entityPath.slice(0, queryIndex)
  const query = queryIndex < 0 ? '' : entityPath.slice(queryIndex)
  const closingIndex = path.lastIndexOf(')')
  const openingIndex = path.lastIndexOf('(', closingIndex)
  if (openingIndex < 0 || closingIndex < openingIndex)
    throw new TypeError('An OData draft action requires an entity path with a key predicate.')

  const keys = path.slice(openingIndex + 1, closingIndex)
  if (!keys.trim())
    throw new TypeError('An OData draft action requires an entity path with a key predicate.')
  const state = `IsActiveEntity=${isActiveEntity}`
  const nextKeys = /(?:^|,)\s*IsActiveEntity\s*=\s*(?:true|false)(?=,|$)/i.test(keys)
    ? keys.replace(/(^|,)\s*IsActiveEntity\s*=\s*(?:true|false)(?=,|$)/i, (_match, prefix: string) => `${prefix}${state}`)
    : `${keys}${keys ? ',' : ''}${state}`
  return `${path.slice(0, openingIndex + 1)}${nextKeys}${path.slice(closingIndex)}${query}`
}
