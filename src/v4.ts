import type { ComputedRef, Ref, ShallowRef } from 'vue'
import type { ODataDraftAction, ODataDraftActions, ODataDraftCreateOptions, ODataDraftNewActionDefaultOptions, ODataDraftNewActionMetadata, ODataDraftNewActionOptions, ODataDraftOperationOptions, ODataDraftSessionOptions, ODataDraftShareOptions, ODataEntityKeyProperty } from './draft'
import type { ODataBindingMode, ODataContext, ODataEntity, ODataListParameters, ODataMessageKeyProperty, ODataModelOptions, ODataPropertyBindingParameters, ODataProtocolVersion, ODataSideEffectPathExpression } from './model'
import type { ODataBoundActionDefaultValuesOptions } from './operations'
import type { ODataV4AnnotationDocument } from './v4MetaModel'
import { computed, getCurrentScope, onScopeDispose, reactive, ref, shallowRef } from 'vue'
import { getBoundCollectionPath, getTransientContextCollectionPath } from './contextInternals'
import { buildODataDraftEntityPath, parseODataDraftActions, parseODataDraftNewActionMetadata, parseODataEntityKeyProperties, resolveODataDraftNewActionParameters, withDraftActiveState } from './draft'
import { createODataLocalEdits } from './localEdits'
import { ODataModel, ODataPropertyBinding, ODataRequestError, validateODataV4GroupId } from './model'
import { formatODataV4FunctionLiteral, mergeODataActionDefaultValues, parseODataBoundActionDefaultValues } from './operations'
import { getODataV4MetaPath } from './v4Metadata'
import { ODataV4MetaModel } from './v4MetaModel'

export interface ODataDraftNewActionForm<T extends ODataEntity = ODataEntity> {
  readonly metadata: ShallowRef<ODataDraftNewActionMetadata | undefined>
  readonly parameters: Record<string, unknown>
  readonly loading: Ref<boolean>
  readonly error: ShallowRef<Error | undefined>
  readonly context: ShallowRef<ODataContext<T> | undefined>
  readonly ready: Promise<void>
  submit: (overrides?: Record<string, unknown>) => Promise<ODataContext<T>>
}

export type ODataDraftSessionState = 'idle' | 'active' | 'editing' | 'locked' | 'discarded'

export interface ODataDraftFieldBinding {
  readonly binding: ODataPropertyBinding
  commit: (value: unknown, sideEffects?: readonly ODataSideEffectPathExpression[]) => Promise<boolean>
  release: () => void
}

interface DraftFieldState {
  binding: ODataPropertyBinding
  context: ODataContext
  users: number
  commits: number
}

function hasDraftFieldChanges({ binding, commits }: DraftFieldState) {
  return commits > 0 || binding.pending.value || !!binding.error.value || !!binding.validationError.value
}

export interface ODataV4ModelOptions extends ODataModelOptions {
  /** Default group for model reads; SAP allows only `$auto` and `$direct`. */
  groupId?: '$auto' | '$direct'
  /** Enable shared V4 requests; SAP then supports only OneTime and OneWay property bindings. */
  sharedRequests?: boolean
  /** XML annotation document URL, or URLs, loaded alongside the V4 service metadata. */
  annotationURI?: string | readonly string[]
  /** Exclude annotations embedded in `$metadata` while retaining external annotation documents. */
  ignoreAnnotationsFromMetadata?: boolean
  /** Load schemas from CSDL references on demand. Defaults to `true`, matching SAPUI5. */
  supportReferences?: boolean
  /** Keep empty strings when parsing OData V4 String values. Defaults to `false` (SAPUI5 1.152+). */
  parseKeepsEmptyString?: boolean
}

/** Error passed to SAP OData V4's Retry-After handler for an HTTP 503 response. */
export interface ODataV4RetryAfterError extends Error {
  /** Earliest time indicated by the response's `Retry-After` header. */
  retryAfter: Date
  status: number
  statusText: string
  requestUrl: string
  resourcePath: string
  error?: unknown
}

/** Resolve to retry all waiting requests; rejecting propagates the same reason to them. */
export type ODataV4RetryAfterHandler = (error: ODataV4RetryAfterError) => Promise<void>

const reservedHttpHeaders = new Set([
  'accept',
  'accept-charset',
  'content-encoding',
  'content-id',
  'content-language',
  'content-length',
  'content-transfer-encoding',
  'content-type',
  'if-match',
  'if-none-match',
  'isolation',
  'odata-isolation',
  'odata-maxversion',
  'odata-version',
  'prefer',
  'sap-contextid',
])

function headerMap(headers?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = {}
  if (!headers)
    return result
  if (headers instanceof Headers) {
    headers.forEach((value, name) => result[name] = value)
  }
  else if (Array.isArray(headers)) {
    for (const [name, value] of headers)
      result[name] = value
  }
  else {
    Object.assign(result, headers)
  }
  return result
}

function findHeaderKey(headers: Record<string, string>, name: string): string | undefined {
  const normalizedName = name.toLowerCase()
  return Object.keys(headers).find(key => key.toLowerCase() === normalizedName)
}

function isValidHeaderValue(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && [...value].every((character) => {
    const code = character.charCodeAt(0)
    return code >= 0x20 && code <= 0x7E
  })
}

export interface ODataDraftSession<T extends ODataEntity = ODataEntity> {
  readonly mode?: ODataDraftSessionOptions['mode']
  readonly context: ShallowRef<ODataContext<T> | undefined>
  readonly state: Readonly<Ref<ODataDraftSessionState>>
  readonly loading: Readonly<Ref<boolean>>
  readonly error: Readonly<ShallowRef<Error | undefined>>
  readonly pending: ComputedRef<boolean>
  readonly saveError: ComputedRef<Error | undefined>
  readonly lockedBy: Readonly<Ref<string | undefined>>
  readonly hasDraft: ComputedRef<boolean>
  readonly isOwnDraft: ComputedRef<boolean | undefined>
  readonly isActive: ComputedRef<boolean>
  bindProperty: <TValue = unknown>(path: string, options?: ODataPropertyBindingParameters, target?: ODataContext) => ODataPropertyBinding<TValue>
  /** Share a two-way property editor across controls that mount for the same context. */
  acquireProperty?: (path: string, target?: ODataContext) => ODataDraftFieldBinding
  submitChanges: () => Promise<void>
  edit: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  prepare: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  activate: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  discard: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  takeover: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  share?: (parameters: ODataDraftShareOptions, options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
}

interface ODataDraftSessionModel {
  readonly defaultUpdateGroupId: string
  bindProperty: <TValue = unknown>(path: string, context: ODataContext, options?: ODataPropertyBindingParameters) => ODataPropertyBinding<TValue>
  cancelQueuedPropertyWrites: (signals: ReadonlySet<AbortSignal>) => void
  editDraft: <T extends ODataEntity>(path: string, entitySet: string, options?: ODataDraftOperationOptions) => Promise<T | undefined>
  prepareDraft: <T extends ODataEntity>(path: string, entitySet: string, options?: ODataDraftOperationOptions) => Promise<T | undefined>
  activateDraft: <T extends ODataEntity>(path: string, entitySet: string, options?: ODataDraftOperationOptions) => Promise<T | undefined>
  discardDraft: (path: string, entitySet: string, options?: ODataDraftOperationOptions) => Promise<void>
  updateDraftContext?: (context: ODataContext, isActive: boolean, entity?: ODataEntity) => void
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function draftLockOwner(object: ODataEntity, error: ODataRequestError): string | undefined {
  const administrativeData = recordValue(object.DraftAdministrativeData)
  const payload = recordValue(error.payload)
  const serviceError = recordValue(payload?.error)
  const innerError = recordValue(serviceError?.innererror ?? serviceError?.innerError)
  const detailsValue = serviceError?.details ?? innerError?.errordetails ?? innerError?.details
  const details = Array.isArray(detailsValue) ? detailsValue.map(recordValue).filter((value): value is Record<string, unknown> => Boolean(value)) : []
  const owners = [
    object.InProcessByUser,
    object.InProcessByUserDescription,
    administrativeData?.InProcessByUser,
    administrativeData?.InProcessByUserDescription,
    ...details.flatMap(detail => [detail.user, detail.userName, detail.lockedBy, detail.inProcessByUser]),
  ]
  const directOwner = owners.find(value => typeof value === 'string' && value.trim())
  if (typeof directOwner === 'string')
    return directOwner.trim()

  const messages = [
    ...details.map(detail => detail.message),
    error.message,
  ].flatMap((message) => {
    const value = recordValue(message)?.value ?? message
    return typeof value === 'string' ? [value] : []
  })
  for (const message of messages) {
    const match = message.match(/\b(?:locked|edited|changed|processed)\s+by\s+(?:user\s+)?["']?([\w.@-]+)/i)
    if (match && !['another', 'other', 'someone'].includes(match[1]!.toLowerCase()))
      return match[1]
  }
  return undefined
}

/** Vue setup state for SAP RAP edit, lock-conflict, prepare, activate, and discard flows. */
export function useODataDraftSession<T extends ODataEntity>(
  model: ODataV4Model,
  initialContext: ODataContext<T>,
  entitySet: string,
  options: ODataDraftSessionOptions = {},
): ODataDraftSession<T> {
  return useODataDraftSessionForModel(model, initialContext, entitySet, options)
}

/** Shared session state machine used by the protocol-specific V2 and V4 setup composables. */
export function useODataDraftSessionForModel<T extends ODataEntity>(
  model: ODataDraftSessionModel,
  initialContext: ODataContext<T>,
  entitySet: string,
  options: ODataDraftSessionOptions = {},
): ODataDraftSession<T> {
  const mode = options.mode ?? 'draft'
  if (mode !== 'draft' && !(model instanceof ODataV4Model))
    throw new TypeError('Local and collaborative editing are available for OData V4 only.')
  const local = mode === 'local' && model instanceof ODataV4Model
    ? createODataLocalEdits(model, initialContext, options.localLock, options.localStorageScope)
    : undefined
  const context = shallowRef<ODataContext<T> | undefined>(initialContext)
  const initialActiveState = initialContext.getProperty<boolean | undefined>('IsActiveEntity')
  const state = ref<ODataDraftSessionState>(initialActiveState === true ? 'active' : initialActiveState === false ? 'editing' : 'idle')
  const loading = ref(false)
  const error = shallowRef<Error>()
  const lockedBy = ref<string>()
  const hasDraft = computed(() => !local && (state.value === 'editing' || state.value === 'locked'))
  const isOwnDraft = computed(() => local ? undefined : state.value === 'editing' ? true : state.value === 'locked' ? false : undefined)
  const isActive = computed(() => state.value === 'active' || state.value === 'discarded')
  const propertyBindings = shallowRef(new Set<ODataPropertyBinding<unknown>>())
  const fields = new Map<string, Map<string, DraftFieldState>>()
  let discarding = false
  let savingLocal = false
  let localTargets = new WeakMap<ODataContext, ODataContext>()
  const pending = computed(() => local?.pending.value || [...propertyBindings.value].some(binding => binding.pending.value))
  const saveError = computed(() => [...propertyBindings.value]
    .map(binding => binding.error.value ?? binding.validationError.value)
    .find((value): value is Error => value !== undefined))

  function disposePropertyBindings() {
    fields.clear()
    localTargets = new WeakMap()
    for (const binding of propertyBindings.value)
      binding.destroy()
    propertyBindings.value = new Set()
  }

  if (getCurrentScope())
    onScopeDispose(disposePropertyBindings)

  function mergedOptions(overrides?: ODataDraftOperationOptions): ODataDraftOperationOptions {
    const { updateGroupId: _updateGroupId, mode: _mode, localStorageScope: _localStorageScope, localLock: _localLock, ...operations } = options
    const etag = context.value?.getProperty<string>('@odata.etag') ?? context.value?.getProperty<string>('__metadata/etag')
    return {
      ...operations,
      ...overrides,
      etag: overrides?.etag ?? operations.etag ?? etag,
      actions: { ...options.actions, ...overrides?.actions },
    }
  }

  function requireContext(): ODataContext<T> {
    if (!context.value)
      throw new TypeError('The OData draft session has no active context.')
    return context.value
  }

  function requireState(...allowed: ODataDraftSessionState[]): ODataContext<T> {
    const current = requireContext()
    if (!allowed.includes(state.value))
      throw new TypeError(`Cannot run this draft operation while the session is "${state.value}".`)
    return current
  }

  async function flushProperties(): Promise<void> {
    let registered: ReadonlySet<ODataPropertyBinding>
    do {
      registered = propertyBindings.value
      await Promise.all([...registered].map(binding => binding.waitForInputs()))
    } while (registered !== propertyBindings.value)
    const bindings = [...registered].filter(binding => !binding.isDestroyed())
    const invalid = bindings
      .map(binding => binding.validationError.value ?? (local ? binding.error.value : undefined))
      .find(error => error !== undefined)
    if (invalid)
      throw invalid
    await Promise.all(bindings.map(binding => binding.flush()))
  }

  async function submitChanges(): Promise<void> {
    if (loading.value)
      throw new TypeError('An OData draft operation is already in progress.')
    loading.value = true
    error.value = undefined
    try {
      await flushProperties()
    }
    finally {
      loading.value = false
    }
  }

  function writableDraftContext(target?: ODataContext): ODataContext {
    const current = requireState('editing')
    const context = target === initialContext ? current : target ?? current
    if (context !== current) {
      const prefix = `${current.getPath().replace(/^\/+|\/+$/g, '')}/`
      const collection = getBoundCollectionPath(context)
      const belongsToDraft = [context.getPath(), collection].some(path => path?.replace(/^\/+/, '').startsWith(prefix))
      if (context.getModel() !== current.getModel() || !belongsToDraft
        || (!context.isAddressable && context.isTransient() !== true)
        || (local ? context.isTransient() === true || context.getProperty('IsActiveEntity') === false : context.getProperty('IsActiveEntity') === true)) {
        throw new TypeError('The field context must belong to the current draft and be writable.')
      }
      if (local) {
        const overlay = localTargets.get(context) ?? local.overlay(context)
        localTargets.set(context, overlay)
        return overlay
      }
    }
    return context
  }

  function bindProperty<TValue = unknown>(path: string, bindingOptions: ODataPropertyBindingParameters = {}, target?: ODataContext) {
    const context = writableDraftContext(target)
    const parameters = {
      useContextEtag: context.getModel()?.version === '4.0',
      ...bindingOptions,
      groupId: bindingOptions.groupId ?? options.updateGroupId ?? model.defaultUpdateGroupId,
    }
    const binding = local && model instanceof ODataV4Model
      ? new ODataPropertyBinding<TValue>(model, context, path.replace(/^\/+/, ''), parameters, (target, property, value) => {
          if (savingLocal || discarding)
            throw new Error('An OData edit operation is already in progress.')
          local.write(target, property, value)
        })
      : model.bindProperty<TValue>(path, context, parameters)
    if (discarding)
      binding.beginDraftDiscard()
    propertyBindings.value = new Set([...propertyBindings.value, binding as ODataPropertyBinding<unknown>])
    return binding
  }

  function acquireProperty(path: string, target?: ODataContext): ODataDraftFieldBinding {
    const entity = writableDraftContext(target)
    const entityPath = entity.getPath().replace(/^\/+|\/+$/g, '')
    const properties = fields.get(entityPath) ?? new Map<string, DraftFieldState>()
    const entry = properties.get(path) ?? { binding: bindProperty(path, { mode: 'TwoWay' }, target), context: entity, users: 0, commits: 0 }
    // A refreshed list provides new contexts for the same rows. Keep the binding
    // and its original ETag while there is a pending edit or an error to resolve.
    entry.context = entity
    if (!hasDraftFieldChanges(entry))
      entry.binding.setContext(entity)
    properties.set(path, entry)
    fields.set(entityPath, properties)
    entry.users++
    let released = false

    function isCurrent() {
      return fields.get(entityPath)?.get(path) === entry
    }

    function cleanUp() {
      if (entry.users || hasDraftFieldChanges(entry) || !isCurrent())
        return
      properties.delete(path)
      if (!properties.size)
        fields.delete(entityPath)
      const bindings = new Set(propertyBindings.value)
      bindings.delete(entry.binding)
      propertyBindings.value = bindings
      entry.binding.destroy()
    }

    return {
      binding: entry.binding,
      async commit(value, sideEffects) {
        if (released)
          return false
        entry.commits++
        let committed = false
        try {
          committed = await entry.binding.setExternalValue(value, sideEffects)
          return committed
        }
        finally {
          entry.commits--
          const { binding, context } = entry
          if (binding.context !== context && isCurrent() && !hasDraftFieldChanges(entry)) {
            if (committed)
              context.setProperty(path, binding.value.value)
            binding.setContext(context)
          }
          cleanUp()
        }
      },
      release() {
        if (released)
          return
        released = true
        entry.users--
        cleanUp()
      },
    }
  }

  async function runAction<TResult extends ODataEntity | void>(
    run: (path: string) => Promise<TResult>,
    nextState: ODataDraftSessionState,
    isActive?: boolean,
    flushPending = false,
  ): Promise<ODataDraftSessionState> {
    if (loading.value)
      throw new TypeError('An OData draft operation is already in progress.')
    const current = requireContext()
    discarding = nextState === 'discarded'
    loading.value = true
    error.value = undefined
    lockedBy.value = undefined
    try {
      if (discarding) {
        const writes = [...propertyBindings.value].map(binding => binding.beginDraftDiscard())
        model.cancelQueuedPropertyWrites(new Set(writes.flatMap(write => write.signals)))
        // Sent writes can update the ETag used for discard.
        await Promise.all(writes.map(write => write.settled))
      }
      else if (flushPending || nextState === 'active') {
        await flushProperties()
      }
      const entity = await run(current.path)
      if (entity && typeof entity === 'object')
        current.object.value = entity as T
      if (isActive !== undefined) {
        if (model.updateDraftContext) {
          model.updateDraftContext(current, isActive, entity as ODataEntity | undefined)
        }
        else {
          current.setPath(withDraftActiveState(current.path, isActive))
          if (current.getProperty('IsActiveEntity') !== isActive)
            current.setProperty('IsActiveEntity', isActive)
        }
      }
      state.value = nextState
      if (nextState === 'active' || nextState === 'discarded')
        disposePropertyBindings()
      return state.value
    }
    catch (cause) {
      const failure = cause instanceof Error ? cause : new Error(String(cause))
      if ((nextState === 'editing' || state.value === 'editing') && failure instanceof ODataRequestError && (failure.status === 409 || failure.status === 423)) {
        lockedBy.value = draftLockOwner(current.getObject(), failure)
        const service = current.getModel()
        if (!lockedBy.value && service?.version === '4.0' && current.getProperty('IsActiveEntity') === true) {
          // CAP may return a conflict without an owner if the draft was created after this context was read.
          const active = await service.read<ODataEntity>(current.getPath(), { $expand: 'DraftAdministrativeData' }).catch(() => undefined)
          if (active)
            lockedBy.value = draftLockOwner(active, failure)
        }
        error.value = failure
        state.value = 'locked'
        return state.value
      }
      error.value = failure
      throw failure
    }
    finally {
      if (discarding) {
        discarding = false
        for (const binding of propertyBindings.value)
          binding.resumeAfterDraftDiscard()
      }
      loading.value = false
    }
  }

  async function runLocal(run: () => Promise<void> | void) {
    if (loading.value)
      throw new TypeError('An OData edit operation is already in progress.')
    loading.value = true
    error.value = undefined
    lockedBy.value = undefined
    try {
      await run()
      return state.value
    }
    catch (cause) {
      const failure = cause instanceof Error ? cause : new Error(String(cause))
      error.value = failure
      if (failure instanceof ODataRequestError && (failure.status === 409 || failure.status === 423))
        lockedBy.value = draftLockOwner(initialContext.getObject(), failure)
      throw failure
    }
    finally {
      savingLocal = false
      loading.value = false
    }
  }

  return {
    mode,
    context,
    state,
    loading,
    error,
    pending,
    saveError,
    lockedBy,
    hasDraft,
    isOwnDraft,
    isActive,
    submitChanges,
    bindProperty,
    acquireProperty,
    edit(operationOptions) {
      if (local) {
        requireState('active', 'idle', 'discarded')
        return runLocal(() => {
          context.value = local.start()
          state.value = 'editing'
        })
      }
      // A lock-expired draft can be resumed by its original owner through EditAction with PreserveChanges=true.
      requireState('idle', 'active', 'locked')
      return runAction(
        path => model.editDraft<T>(path, entitySet, mergedOptions(operationOptions)),
        'editing',
        false,
      )
    },
    prepare(operationOptions) {
      requireState('editing')
      if (local)
        return runLocal(flushProperties)
      return runAction(
        path => model.prepareDraft<T>(path, entitySet, mergedOptions(operationOptions)),
        'editing',
        undefined,
        true,
      )
    },
    activate(operationOptions) {
      const current = requireState('editing')
      if (local) {
        return runLocal(() => local.withSaveLock(async () => {
          await flushProperties()
          savingLocal = true
          const changed = local.pending.value
          const { entity, releaseError } = await local.save(mergedOptions(operationOptions))
          if (entity) {
            initialContext.object.value = entity
          }
          else if (changed) {
            const { '@odata.etag': _etag, ...updated } = current.getObject<T>()
            initialContext.object.value = updated as T
          }
          disposePropertyBindings()
          context.value = initialContext
          state.value = 'active'
          local.clear()
          if (releaseError)
            throw releaseError
        }))
      }
      return runAction(
        path => model.activateDraft<T>(path, entitySet, mergedOptions(operationOptions)),
        'active',
        true,
      )
    },
    async discard(operationOptions) {
      requireState('editing')
      if (local) {
        return runLocal(async () => {
          savingLocal = true
          await local.releaseLock()
          local.clear()
          disposePropertyBindings()
          context.value = initialContext
          state.value = 'discarded'
        })
      }
      const result = await runAction(
        path => model.discardDraft(path, entitySet, mergedOptions(operationOptions)).then(() => undefined),
        'discarded',
      )
      if (result === 'discarded')
        context.value = undefined
      return result
    },
    share: mode === 'collaborative' && model instanceof ODataV4Model
      ? (parameters, operationOptions) => {
          requireState('editing')
          return runAction(async (path) => {
            await model.shareDraft(path, entitySet, parameters, mergedOptions(operationOptions))
          }, 'editing', undefined, true)
        }
      : undefined,
    takeover(operationOptions) {
      requireState('locked')
      return runAction(
        path => model.editDraft<T>(path, entitySet, { ...mergedOptions(operationOptions), preserveChanges: false }),
        'editing',
        false,
      )
    },
  }
}

/** Vue setup-state for a NewAction parameter form and its draft submission. */
export function useODataDraftNewAction<T extends ODataEntity>(
  model: ODataV4Model,
  entitySet: string,
  initialParameters: Record<string, unknown> = {},
  options: ODataDraftNewActionOptions = {},
): ODataDraftNewActionForm<T> {
  const metadata = shallowRef<ODataDraftNewActionMetadata>()
  const parameters = reactive({ ...initialParameters })
  const loading = ref(false)
  const error = shallowRef<Error>()
  const context = shallowRef<ODataContext<T>>()
  const ready = (async () => {
    loading.value = true
    error.value = undefined
    try {
      metadata.value = await model.getDraftNewActionMetadata(entitySet)
      const defaults = await model.getDraftNewActionParameterDefaults(entitySet, options, initialParameters)
      for (const [name, value] of Object.entries(defaults)) {
        if (!Object.hasOwn(initialParameters, name))
          parameters[name] = value
      }
    }
    catch (cause) {
      error.value = cause instanceof Error ? cause : new Error(String(cause))
      throw error.value
    }
    finally {
      loading.value = false
    }
  })()
  void ready.catch(() => undefined)

  return {
    metadata,
    parameters,
    loading,
    error,
    context,
    ready,
    async submit(overrides = {}) {
      await ready
      loading.value = true
      error.value = undefined
      try {
        const createdContext = await model.createDraftWithNewAction<T>(entitySet, { ...parameters, ...overrides }, {
          ...options,
          loadServiceDefaults: false,
        })
        context.value = createdContext
        return createdContext
      }
      catch (cause) {
        error.value = cause instanceof Error ? cause : new Error(String(cause))
        throw error.value
      }
      finally {
        loading.value = false
      }
    },
  }
}

interface ODataV4Collection<T> {
  'value'?: T[]
  '@odata.count'?: number | string
  '@odata.nextLink'?: string
  'error'?: { message?: string | { value?: string } }
}

type ODataV4MetadataNode = Record<string, unknown> & {
  $Collection?: boolean
  $Key?: unknown[]
  $NavigationPropertyBinding?: Record<string, string>
  $Type?: string
  $kind?: string
}

function v4EntityKeyPredicate(metaPath: string, entity: ODataEntity, metaModel: ODataV4MetaModel): string | undefined {
  if (typeof metaPath !== 'string' || !metaPath.startsWith('/') || metaPath.length < 2 || /[?#]/.test(metaPath) || metaPath.includes('//'))
    throw new TypeError(`OData V4 key-predicate metadata path must be an absolute entity-set path: ${String(metaPath)}`)
  if (!entity || typeof entity !== 'object' || Array.isArray(entity))
    throw new TypeError('OData V4 requestKeyPredicate() requires an entity object.')

  const entitySet = metaModel.getObjectIfLoaded<ODataV4MetadataNode>(metaPath)
  const entityTypeName = entitySet?.$Type
  if (typeof entityTypeName !== 'string')
    throw new Error(`No entity-set type metadata found at "${metaPath}".`)

  const entityType = metaModel.getObjectIfLoaded<ODataV4MetadataNode>(`/${entityTypeName}`)
  if (!entityType)
    throw new Error(`Entity type metadata "${entityTypeName}" referenced by "${metaPath}" was not found.`)
  const keyProperties = entityType.$Key
  if (!Array.isArray(keyProperties) || keyProperties.length === 0)
    throw new Error(`Entity type "${entityTypeName}" has no key properties according to metadata.`)

  const predicates: string[] = []
  for (const keyDefinition of keyProperties) {
    let alias: string
    let keyPath: string
    if (typeof keyDefinition === 'string') {
      alias = keyDefinition
      keyPath = keyDefinition
    }
    else if (keyDefinition && typeof keyDefinition === 'object' && !Array.isArray(keyDefinition)) {
      const [keyAlias, path] = Object.entries(keyDefinition as Record<string, unknown>)[0] ?? []
      if (!keyAlias || typeof path !== 'string')
        throw new Error(`Entity type "${entityTypeName}" contains an invalid key property definition.`)
      alias = keyAlias
      keyPath = path
    }
    else {
      throw new Error(`Entity type "${entityTypeName}" contains an invalid key property definition.`)
    }

    const segments = keyPath.split('/')
    if (segments.some(segment => !segment))
      throw new Error(`Entity type "${entityTypeName}" contains an invalid key path "${keyPath}".`)

    let currentValue: unknown = entity
    let currentTypePath = `/${entityTypeName}`
    let literal: string | undefined
    for (let index = 0; index < segments.length; index++) {
      const propertyName = segments[index]!
      const currentObject = recordValue(currentValue)
      if (!currentObject || !Object.hasOwn(currentObject, propertyName))
        return undefined
      const property = metaModel.getObjectIfLoaded<ODataV4MetadataNode>(`${currentTypePath}/${propertyName}`)
      if (!property || typeof property.$Type !== 'string')
        throw new Error(`Key property metadata for "${keyPath}" was not found on "${currentTypePath}".`)

      currentValue = currentObject[propertyName]
      const isLastSegment = index === segments.length - 1
      if (!isLastSegment) {
        if (property.$Collection)
          throw new Error(`OData V4 key path "${keyPath}" cannot traverse a collection property.`)
        if (!recordValue(currentValue))
          return undefined
        currentTypePath = `/${property.$Type}`
        continue
      }

      if (currentValue === undefined || `${propertyName}@odata.type` in currentObject)
        return undefined
      const isEnum = property.$Type.startsWith('Edm.')
        ? false
        : metaModel.getObjectIfLoaded<ODataV4MetadataNode>(`/${property.$Type}`)?.$kind === 'EnumType'
      literal = formatODataV4FunctionLiteral(currentValue, property.$Type, isEnum)
    }

    if (literal === undefined)
      return undefined
    const encodedValue = encodeURIComponent(literal)
    predicates.push(keyProperties.length > 1 ? `${encodeURIComponent(alias)}=${encodedValue}` : encodedValue)
  }

  return `(${predicates.join(',')})`
}

/** Vue 3 implementation of the read/list-binding core inspired by sap.ui.model.odata.v4.ODataModel. */
export class ODataV4Model extends ODataModel {
  readonly version: ODataProtocolVersion = '4.0'
  private readonly draftActions = new Map<string, Promise<ODataDraftActions | undefined>>()
  private readonly newActionMetadata = new Map<string, Promise<ODataDraftNewActionMetadata | undefined>>()
  private retryAfterHandler?: ODataV4RetryAfterHandler
  private retryAfterPromise?: Promise<void>
  private configuredGroupId: '$auto' | '$direct' = '$auto'
  private httpHeaders: Record<string, string> = {}
  private csrfHeaderRemoved = false
  private metaModel?: ODataV4MetaModel
  private readonly annotationUris: string[]
  private readonly ignoreAnnotationsFromMetadata: boolean
  private readonly supportReferences: boolean
  private readonly parseKeepsEmptyString: boolean

  override get defaultUpdateGroupId(): string {
    return this.getUpdateGroupId()
  }

  /** Return the OData protocol version, matching the SAP model API. */
  getODataVersion(): string {
    return this.version
  }

  /** Return the default group for reads, matching sap.ui.model.odata.v4.ODataModel. */
  getGroupId(): '$auto' | '$direct' {
    return this.configuredGroupId
  }

  /** Return the default update group, which falls back to the model's group ID. */
  getUpdateGroupId(): string {
    return this.configuredUpdateGroupId ?? this.getGroupId()
  }

  /** Set the SAP V4 Retry-After handler shared by all pending model requests. */
  setRetryAfterHandler(handler: ODataV4RetryAfterHandler | undefined): void {
    this.retryAfterHandler = handler
  }

  /** Set `odata.continue-on-error` for the current or next batch submitted for this group. */
  setContinueOnError(groupId: string): void {
    validateODataV4GroupId(groupId)
    if (groupId === '$direct')
      throw new Error('The $direct group uses the Direct submit mode and cannot be submitted as a batch.')
    this.enableContinueOnError(groupId)
  }

  protected override performFetch(url: URL, init: RequestInit): Promise<Response> {
    const retryPromise = this.retryAfterPromise
    return retryPromise
      ? retryPromise.then(() => super.performFetch(url, init))
      : super.performFetch(url, init)
  }

  protected override async processResponse(url: URL, init: RequestInit, initialResponse: Response, _modelEvents: boolean): Promise<Response> {
    let response = initialResponse
    while (response.status === 503 && response.headers.has('retry-after') && this.retryAfterHandler) {
      const retryError = await this.createRetryAfterError(url, response)
      const retryPromise = this.getOrCreateRetryAfterPromise(retryError)
      if (!retryPromise)
        return response

      // SAP rejects every waiting request with the handler's original rejection reason.
      await retryPromise

      if (init.signal?.aborted) {
        try {
          await response.body?.cancel()
        }
        catch {
          // Best-effort cleanup after the retry wait.
        }
        throw new DOMException('The OData request was aborted while waiting for Retry-After.', 'AbortError')
      }

      try {
        await response.body?.cancel()
      }
      catch {
        // The failed response body is no longer needed; retry even if cancellation fails.
      }
      response = await this.performFetch(url, init)
    }
    return response
  }

  private getOrCreateRetryAfterPromise(error?: ODataV4RetryAfterError): Promise<void> | undefined {
    if (!this.retryAfterPromise && error && this.retryAfterHandler) {
      const retryPromise = this.retryAfterHandler(error)
      this.retryAfterPromise = retryPromise
      void retryPromise.then(
        () => {
          if (this.retryAfterPromise === retryPromise)
            this.retryAfterPromise = undefined
        },
        () => {
          if (this.retryAfterPromise === retryPromise)
            this.retryAfterPromise = undefined
        },
      )
    }
    return this.retryAfterPromise
  }

  private async createRetryAfterError(url: URL, response: Response): Promise<ODataV4RetryAfterError> {
    const responseText = await response.text()
    const payload = this.parseErrorPayload(responseText)
    const responseBody = payload && typeof payload === 'object' ? payload as ODataEntity : undefined
    const odataError = responseBody?.error
    const error = new Error(`Communication error: ${response.status} ${response.statusText}`) as ODataV4RetryAfterError
    const retryAfterHeader = response.headers.get('retry-after')!
    const retryAfterSeconds = Number.parseInt(retryAfterHeader, 10)
    error.status = response.status
    error.statusText = response.statusText
    error.requestUrl = url.href
    error.resourcePath = url.pathname.startsWith(this.serviceUrl.pathname)
      ? url.pathname.slice(this.serviceUrl.pathname.length).replace(/^\/+/, '')
      : url.pathname.replace(/^\/+/, '')
    error.retryAfter = Number.isNaN(retryAfterSeconds)
      ? new Date(retryAfterHeader)
      : new Date(Date.now() + retryAfterSeconds * 1000)

    if (response.headers.get('content-type')?.split(';')[0] === 'application/json' && odataError && typeof odataError === 'object') {
      error.error = odataError
      const message = (odataError as ODataEntity).message
      if (typeof message === 'string')
        error.message = message
      else if (message && typeof message === 'object' && typeof (message as ODataEntity).value === 'string')
        error.message = (message as ODataEntity).value as string
    }
    else if (response.headers.get('content-type')?.split(';')[0] === 'text/plain' && responseText) {
      error.message = responseText
    }

    return error
  }

  constructor(options: ODataV4ModelOptions) {
    super(options)
    if (options.groupId !== undefined && options.groupId !== '$auto' && options.groupId !== '$direct')
      throw new Error('Group ID must be \'$auto\' or \'$direct\'')
    this.configuredGroupId = options.groupId ?? '$auto'
    if (options.updateGroupId !== undefined)
      validateODataV4GroupId(options.updateGroupId)
    this.httpHeaders = headerMap(options.headers)
    this.headers = this.httpHeaders
    this.annotationUris = options.annotationURI == null
      ? []
      : Array.isArray(options.annotationURI)
        ? [...options.annotationURI]
        : [options.annotationURI as string]
    if (options.ignoreAnnotationsFromMetadata !== undefined && options.ignoreAnnotationsFromMetadata !== true)
      throw new Error('Value for ignoreAnnotationsFromMetadata must be true')
    this.ignoreAnnotationsFromMetadata = options.ignoreAnnotationsFromMetadata === true
    this.supportReferences = options.supportReferences !== false
    if ('parseKeepsEmptyString' in options && options.parseKeepsEmptyString !== true)
      throw new Error('Value for parseKeepsEmptyString must be true')
    this.parseKeepsEmptyString = options.parseKeepsEmptyString === true
    const supportedModes: readonly ODataBindingMode[] = options.sharedRequests
      ? ['OneTime', 'OneWay']
      : ['OneTime', 'OneWay', 'TwoWay']
    const defaultMode = options.defaultBindingMode ?? (options.sharedRequests ? 'OneWay' : 'TwoWay')
    this.configureBindingModes(defaultMode, supportedModes)
  }

  /** Return a copy of the model-wide headers, optionally including SAP's session context ID. */
  getHttpHeaders(includeContextId = false): Record<string, string> {
    const headers = { ...this.httpHeaders }
    if (!includeContextId) {
      const contextIdKey = findHeaderKey(headers, 'SAP-ContextId')
      if (contextIdKey)
        delete headers[contextIdKey]
    }

    const csrfHeaderKey = findHeaderKey(headers, 'X-CSRF-Token')
    if (!csrfHeaderKey && !this.csrfHeaderRemoved) {
      const token = this.getCurrentCsrfToken()
      if (token)
        headers['X-CSRF-Token'] = token
    }
    return headers
  }

  /** Merge or remove custom headers, matching SAP V4 validation and request-queue rules. */
  changeHttpHeaders(headers?: Record<string, string | undefined> | null): void {
    const changes = new Map<string, { name: string, value: string | undefined }>()
    for (const [name, value] of Object.entries(headers ?? {})) {
      const normalizedName = name.toLowerCase()
      if (reservedHttpHeaders.has(normalizedName))
        throw new Error(`Unsupported header: ${name}`)
      if (changes.has(normalizedName))
        throw new Error(`Duplicate header ${name}`)
      if (value !== undefined && !isValidHeaderValue(value))
        throw new Error(`Unsupported value for header '${name}': ${String(value)}`)
      const headerValidation = new Headers()
      headerValidation.append(name, value ?? '')
      changes.set(normalizedName, {
        name: normalizedName === 'x-csrf-token' ? 'X-CSRF-Token' : name,
        value,
      })
    }

    if (this.hasOpenRequests())
      throw new Error('Unexpected open requests')

    const nextHeaders = { ...this.httpHeaders }
    for (const [normalizedName, change] of changes) {
      const previousName = findHeaderKey(nextHeaders, normalizedName)
      if (previousName)
        delete nextHeaders[previousName]
      if (change.value !== undefined)
        nextHeaders[change.name] = change.value
      if (normalizedName === 'x-csrf-token')
        this.csrfHeaderRemoved = change.value === undefined
    }

    this.httpHeaders = nextHeaders
    this.headers = nextHeaders
  }

  /** Return the cached read-only CSDL metadata model, matching the Vue-facing V4 API. */
  getMetaModel(): ODataV4MetaModel {
    return this.metaModel ??= new ODataV4MetaModel(
      () => this.getMetadata(),
      () => Promise.all(this.annotationUris.map(uri => this.requestAnnotationDocument(uri))),
      this.ignoreAnnotationsFromMetadata,
      this.metadataRequestUrl().href,
      url => this.requestReferencedMetadata(url),
      this.supportReferences,
      this.parseKeepsEmptyString,
    )
  }

  /** Whether automatically detected OData V4 String types preserve parsed empty strings. */
  getParseKeepsEmptyString(): boolean {
    return this.parseKeepsEmptyString
  }

  private async requestAnnotationDocument(uri: string): Promise<ODataV4AnnotationDocument> {
    const sourceUrl = new URL(uri, this.serviceUrl)
    const headers = this.requestHeaders()
    headers.set('Accept', 'application/xml')
    let xml = ''
    try {
      const response = await this.sendRequest(sourceUrl, {
        method: 'GET',
        headers,
        credentials: this.credentials,
      })
      xml = await this.readResponseText(response)
      if (!response.ok) {
        const error = new Error(`OData V4 annotation request failed (${response.status} ${response.statusText}): ${xml}`) as Error & { status?: number, statusText?: string, responseText?: string }
        error.status = response.status
        error.statusText = response.statusText
        error.responseText = xml
        throw error
      }
      return { uri, url: sourceUrl.href, xml }
    }
    catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      Object.assign(error, { source: { type: 'url', data: uri, xml } })
      throw error
    }
  }

  private async requestReferencedMetadata(uri: string): Promise<string> {
    const sourceUrl = new URL(uri)
    const headers = this.requestHeaders()
    headers.set('Accept', 'application/xml')
    let xml = ''
    try {
      const response = await this.sendRequest(sourceUrl, {
        method: 'GET',
        headers,
        credentials: this.credentials,
      })
      xml = await this.readResponseText(response)
      if (!response.ok) {
        const error = new Error(`OData V4 referenced metadata request failed (${response.status} ${response.statusText}): ${xml}`) as Error & { status?: number, statusText?: string, responseText?: string }
        error.status = response.status
        error.statusText = response.statusText
        error.responseText = xml
        throw error
      }
      return xml
    }
    catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      Object.assign(error, { source: { type: 'reference', data: uri, xml } })
      throw error
    }
  }

  /** @internal */
  override resolvePropertyType(context: ODataContext, path: string) {
    const contextPath = context.isTransient()
      ? getTransientContextCollectionPath(context) ?? context.getPath()
      : context.getPath()
    const dataPath = `/${contextPath.replace(/^\/+|\/+$/g, '')}/${path.replace(/^\/+/, '')}`
    return this.getMetaModel().requestUI5Type(dataPath)
  }

  /** Return the cached key predicate for an entity when its CSDL metadata is already loaded. */
  getKeyPredicate(metaPath: string, entity: ODataEntity): string | undefined {
    return v4EntityKeyPredicate(metaPath, entity, this.getMetaModel())
  }

  override async requestKeyPropertiesByPath(path: string): Promise<ODataMessageKeyProperty[]> {
    const metaModel = this.getMetaModel()
    const metaPath = getODataV4MetaPath(path)
    const entitySet = await metaModel.requestObject<Record<string, unknown>>(metaPath)
    const type = entitySet?.$Type
    if (typeof type !== 'string')
      return []
    const entityType = await metaModel.requestObject<Record<string, unknown>>(`/${type}`)
    const keys = entityType?.$Key
    if (!Array.isArray(keys))
      return []
    return keys.flatMap((key) => {
      if (typeof key === 'string')
        return [{ alias: key, path: key }]
      if (key && typeof key === 'object' && !Array.isArray(key)) {
        const [alias, path] = Object.entries(key as Record<string, unknown>)[0] ?? []
        return typeof alias === 'string' && typeof path === 'string' ? [{ alias, path }] : []
      }
      return []
    })
  }

  /** Request CSDL metadata and return the URI-encoded key predicate for an entity. */
  async requestKeyPredicate(metaPath: string, entity: ODataEntity): Promise<string | undefined> {
    return this.requestKeyPredicateForMetaPath(metaPath, entity)
  }

  private async requestKeyPredicateForMetaPath(metaPath: string, entity: ODataEntity): Promise<string | undefined> {
    const metaModel = this.getMetaModel()
    const entitySet = await metaModel.requestObject<ODataV4MetadataNode>(metaPath)
    const entityTypeName = entitySet?.$Type
    if (typeof entityTypeName === 'string') {
      const entityType = await metaModel.requestObject<ODataV4MetadataNode>(`/${entityTypeName}`)
      if (Array.isArray(entityType?.$Key)) {
        for (const definition of entityType.$Key) {
          const keyPath = typeof definition === 'string'
            ? definition
            : definition && typeof definition === 'object' && !Array.isArray(definition)
              ? Object.values(definition as Record<string, unknown>)[0]
              : undefined
          if (typeof keyPath !== 'string')
            continue
          let currentType = entityTypeName
          for (const segment of keyPath.split('/')) {
            const property = await metaModel.requestObject<ODataV4MetadataNode>(`/${currentType}/${segment}`)
            if (typeof property?.$Type !== 'string')
              break
            if (!property.$Type.startsWith('Edm.'))
              await metaModel.requestObject(`/${property.$Type}`)
            currentType = property.$Type
          }
        }
      }
    }
    return v4EntityKeyPredicate(metaPath, entity, metaModel)
  }

  /**
   * Request the canonical path for an entity-set context, matching the V4 context API.
   * @deprecated Use context.requestCanonicalPath().
   */
  requestCanonicalPath(context: ODataContext): Promise<string> {
    if (context.getModel() !== this)
      throw new TypeError('requestCanonicalPath() requires a context that belongs to this OData V4 model.')
    return context.requestCanonicalPath()
  }

  /** @internal */
  protected override async requestContextCanonicalPath(context: ODataContext): Promise<string> {
    const path = context.getPath()
    if (!context.isAddressable || context.isTransient())
      throw new Error(`${path}: No canonical path for transient entity`)
    if (!path.startsWith('/') || path.includes('?') || path.includes('#') || path.includes('//'))
      throw new TypeError(`OData V4 canonical path context must use an absolute entity-set path: ${path}`)

    const segments = path.slice(1).split('/').filter(Boolean)
    const entitySetSegment = segments[0]
    const entitySet = entitySetSegment?.split('(')[0]
    if (!entitySet || entitySet.includes(')'))
      throw new TypeError(`Context ${path} does not point to an entity-set entity.`)

    const metaModel = this.getMetaModel()
    const rootMetaPath = `/${entitySet}`
    let currentSet = await metaModel.requestObject<ODataV4MetadataNode>(rootMetaPath)
    let currentType = currentSet?.$Type
    if (typeof currentType !== 'string')
      throw new Error(`No entity-set type metadata found at "${rootMetaPath}".`)

    let keyMetaPath = rootMetaPath
    let navigationPath: string[] = []
    const canonicalSegments = [segments.length > 1 ? entitySetSegment! : entitySet]
    let isCollectionEntity = false
    for (const segment of segments.slice(1)) {
      const predicateIndex = segment.indexOf('(')
      const propertyName = decodeURIComponent(predicateIndex < 0 ? segment : segment.slice(0, predicateIndex))
      if (/^\d+$/.test(propertyName)) {
        isCollectionEntity = false
        continue
      }

      const property: ODataV4MetadataNode | undefined = await metaModel.requestObject<ODataV4MetadataNode>(`/${currentType}/${propertyName}`)
      if (property?.$kind !== 'NavigationProperty' || typeof property.$Type !== 'string')
        throw new Error(`Context ${path} does not point to a root entity-set entity.`)

      navigationPath = [...navigationPath, propertyName]
      const bindingTarget = currentSet?.$NavigationPropertyBinding?.[navigationPath.join('/')]
      if (bindingTarget) {
        currentSet = await metaModel.requestObject<ODataV4MetadataNode>(`/${bindingTarget}`)
        currentType = currentSet?.$Type
        if (typeof currentType !== 'string')
          throw new Error(`No entity-set type metadata found at "/${bindingTarget}".`)
        canonicalSegments.splice(0, canonicalSegments.length, bindingTarget)
        keyMetaPath = `/${bindingTarget}`
        navigationPath = []
      }
      else {
        currentType = property.$Type
        keyMetaPath = `${keyMetaPath}/${propertyName}`
        canonicalSegments.push(propertyName)
      }
      isCollectionEntity = Boolean(property.$Collection && predicateIndex < 0)
    }

    if (isCollectionEntity)
      throw new Error(`Context ${path} does not point to a root entity-set entity.`)

    const keyPredicate = await this.requestKeyPredicateForMetaPath(keyMetaPath, context.getObject<ODataEntity>())
    if (!keyPredicate)
      throw new Error(`${path}: Missing key properties for canonical entity path.`)
    canonicalSegments[canonicalSegments.length - 1] += keyPredicate
    return `/${canonicalSegments.join('/')}`
  }

  /** Refresh properties addressed by absolute service paths on every active root binding. */
  requestSideEffects(absolutePaths: readonly string[], groupId = this.defaultUpdateGroupId): Promise<void> {
    if (!Array.isArray(absolutePaths))
      throw new TypeError('OData V4 model requestSideEffects() requires an array of absolute paths.')
    if (typeof groupId !== 'string')
      throw new TypeError(`Invalid OData V4 group ID: ${String(groupId)}`)
    validateODataV4GroupId(groupId)

    for (const path of absolutePaths) {
      if (typeof path !== 'string' || !path.startsWith('/') || path.length < 2 || path.includes('?') || path.includes('#') || path.includes('//'))
        throw new TypeError(`An OData V4 model side-effect path must be an absolute service path: ${String(path)}`)
    }

    return this.requestSideEffectsOnRootBindings(absolutePaths, groupId)
  }

  /** Create a server-persisted RAP draft and return a keyed Vue context for editing. */
  async createDraft<T extends ODataEntity>(entitySet: string, properties: Partial<T>, options: ODataDraftCreateOptions = {}): Promise<ODataContext<T>> {
    const { keyProperties: configuredKeys, propertyTypes, ...requestOptions } = options
    const keyProperties = configuredKeys
      ? configuredKeys.map(name => ({ name, type: propertyTypes?.[name] }))
      : parseODataEntityKeyProperties(await this.getMetadata(), entitySet)
    if (!keyProperties?.length)
      throw new Error(`OData key metadata is missing for draft-enabled entity set "${entitySet}". Supply options.keyProperties to create a draft without CSDL key metadata.`)

    const headers = new Headers(requestOptions.headers)
    headers.set('Prefer', 'return=representation')
    // RAP interprets a POST without IsActiveEntity as a new draft. Match the
    // SAPUI5 create flow even if caller data contains a stale/active marker.
    const draftProperties: Partial<T> & { IsActiveEntity?: unknown } = { ...properties }
    delete draftProperties.IsActiveEntity
    const entity = await this.create<T>(entitySet, draftProperties, {
      ...requestOptions,
      headers,
      groupId: requestOptions.groupId ?? '$direct',
    })
    if (!entity || typeof entity !== 'object')
      throw new Error(`OData draft creation for "${entitySet}" returned no entity representation.`)
    if (entity.IsActiveEntity === true)
      throw new Error(`OData draft creation for "${entitySet}" returned an active entity.`)

    return this.createDraftContext(entitySet, entity, keyProperties)
  }

  /** Create a server draft through the collection-bound CSDL DraftRoot.NewAction action. */
  async createDraftWithNewAction<T extends ODataEntity>(entitySet: string, parameters: Record<string, unknown>, options: ODataDraftNewActionOptions = {}): Promise<ODataContext<T>> {
    const { keyProperties: configuredKeys, propertyTypes, newAction: configuredAction, defaultValues, parameterContext, loadServiceDefaults, ...requestOptions } = options
    const metadata = configuredKeys ? undefined : await this.getMetadata()
    const keyProperties = configuredKeys
      ? configuredKeys.map(name => ({ name, type: propertyTypes?.[name] }))
      : parseODataEntityKeyProperties(metadata!, entitySet)
    if (!keyProperties?.length)
      throw new Error(`OData key metadata is missing for draft-enabled entity set "${entitySet}". Supply options.keyProperties to create a draft without CSDL key metadata.`)

    const action = configuredAction ?? (await this.getDraftActions(entitySet))?.newAction
    if (!action)
      throw new Error(`No OData V4 DraftRoot NewAction is configured or declared for entity set "${entitySet}".`)

    const actionMetadata = configuredAction ? undefined : await this.getDraftNewActionMetadata(entitySet)
    let actionParameters = parameters
    if (actionMetadata) {
      const missingExplicit = actionMetadata.parameters.filter(parameter => parameter.mandatory
        && Object.hasOwn(parameters, parameter.name)
        && (parameters[parameter.name] === undefined || parameters[parameter.name] === null || parameters[parameter.name] === ''))
      if (missingExplicit.length > 0)
        throw new TypeError(`Missing mandatory NewAction parameter${missingExplicit.length === 1 ? '' : 's'}: ${missingExplicit.map(parameter => parameter.name).join(', ')}.`)

      const resolvedDefaults = await this.getDraftNewActionParameterDefaults(entitySet, {
        ...requestOptions,
        defaultValues,
        parameterContext,
        loadServiceDefaults,
      }, parameters)
      actionParameters = resolveODataDraftNewActionParameters(actionMetadata, parameters, {
        defaultValues: resolvedDefaults,
        parameterContext,
      })
    }
    const entity = await this.executeAction<T>(action, actionParameters, {
      ...requestOptions,
      groupId: requestOptions.groupId ?? '$direct',
    })
    return this.createDraftContext(entitySet, entity, keyProperties)
  }

  /** Resolve RAP draft operations from the Common.DraftRoot CSDL annotation. */
  async getDraftActions(entitySet: string): Promise<ODataDraftActions | undefined> {
    let pending = this.draftActions.get(entitySet)
    if (!pending) {
      pending = this.getMetadata().then(metadata => parseODataDraftActions(metadata, entitySet))
      this.draftActions.set(entitySet, pending)
      void pending.catch(() => this.draftActions.delete(entitySet))
    }
    return pending
  }

  /** Read the NewAction parameter signature and UI default metadata for a Vue form. */
  async getDraftNewActionMetadata(entitySet: string): Promise<ODataDraftNewActionMetadata | undefined> {
    let pending = this.newActionMetadata.get(entitySet)
    if (!pending) {
      pending = this.getMetadata().then(metadata => parseODataDraftNewActionMetadata(metadata, entitySet))
      this.newActionMetadata.set(entitySet, pending)
      void pending.catch(() => this.newActionMetadata.delete(entitySet))
    }
    return pending
  }

  /** Resolve parameter defaults for a Vue creation form without validating required fields. */
  async getDraftNewActionParameterDefaults(
    entitySet: string,
    options: ODataDraftNewActionDefaultOptions = {},
    actionParameters: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const metadata = await this.getDraftNewActionMetadata(entitySet)
    if (!metadata)
      return { ...options.defaultValues }

    const annotationDefaults = resolveODataDraftNewActionParameters(metadata, {}, options, false)
    const existingValues = { ...annotationDefaults, ...actionParameters }
    let serviceDefaults: Record<string, unknown> = {}
    if (options.loadServiceDefaults !== false && metadata.defaultValuesFunction) {
      const { defaultValues: _defaultValues, parameterContext: _parameterContext, loadServiceDefaults: _loadServiceDefaults, ...requestOptions } = options
      serviceDefaults = await this.getBoundActionDefaultValues(metadata.actionName, entitySet, existingValues, {
        ...requestOptions,
        existingValues,
      })
    }

    return { ...serviceDefaults, ...annotationDefaults }
  }

  /** Load SAP Common.DefaultValuesFunction values for a bound action on one or more entity contexts. */
  async getBoundActionDefaultValues(
    actionName: string,
    entityPaths: string | string[],
    actionParameters: Record<string, unknown> = {},
    options: ODataBoundActionDefaultValuesOptions = {},
  ): Promise<Record<string, unknown>> {
    const metadataXml = await this.getMetadata()
    const metadata = parseODataBoundActionDefaultValues(metadataXml, actionName)
    if (!metadata)
      return {}

    const paths = (Array.isArray(entityPaths) ? entityPaths : [entityPaths])
      .map(path => path.replace(/^\/+|\/+$/g, ''))
    if (paths.length === 0 || paths.some(path => !path))
      throw new TypeError('A bound action default-values request requires at least one entity context path.')

    const { existingValues = {}, ...requestOptions } = options
    const results = await Promise.all(paths.map(async (entityPath) => {
      const argumentsList = metadata.functionParameters.flatMap((parameter) => {
        if (!Object.hasOwn(actionParameters, parameter.name))
          return []
        const literal = formatODataV4FunctionLiteral(actionParameters[parameter.name], parameter.type, parameter.enum)
        return [`${encodeURIComponent(parameter.name)}=${encodeURIComponent(literal)}`]
      })
      const functionPath = `${entityPath}/${metadata.functionName}(${argumentsList.join(',')})`
      const result = await this.executeFunction<Record<string, unknown>>(functionPath, undefined, requestOptions)
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new TypeError(`DefaultValuesFunction "${metadata.defaultValuesFunction}" did not return a complex value.`)
      return Object.fromEntries(metadata.returnProperties
        .filter(name => Object.hasOwn(result, name))
        .map(name => [name, result[name]]))
    }))

    return mergeODataActionDefaultValues(results, { ...actionParameters, ...existingValues })
  }

  /** Enter draft mode by invoking the entity set's bound DraftRoot Edit action. */
  async editDraft<T extends ODataEntity>(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<T | undefined> {
    const action = await this.resolveDraftAction(entitySet, 'edit', options.actions)
    const { preserveChanges = true, ...requestOptions } = options
    return this.executeAction<T>(`${withDraftActiveState(entityPath, true)}/${action}`, { PreserveChanges: preserveChanges }, this.draftRequestOptions(requestOptions))
  }

  /** Share the current V4 draft with the users specified by the application. */
  async shareDraft(entityPath: string, entitySet: string, parameters: ODataDraftShareOptions, options: ODataDraftOperationOptions = {}): Promise<void> {
    const action = await this.resolveDraftAction(entitySet, 'share', options.actions)
    await this.executeAction(`${withDraftActiveState(entityPath, false)}/${action}`, {
      ShareAll: false,
      IsDeltaUpdate: true,
      ...parameters,
    }, this.draftRequestOptions(options))
  }

  /** Activate (publish) the current draft entity. */
  async activateDraft<T extends ODataEntity>(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<T | undefined> {
    const action = await this.resolveDraftAction(entitySet, 'activate', options.actions)
    const { sideEffectsQualifier = '', ...requestOptions } = options
    return this.executeAction<T>(`${withDraftActiveState(entityPath, false)}/${action}`, { SideEffectsQualifier: sideEffectsQualifier }, this.draftRequestOptions(requestOptions))
  }

  /** @internal */
  refreshAfterLocalSave(path: string): Promise<void> {
    return this.refreshAffectedBindings(path)
  }

  /** Discard the current draft and return to its last active representation. */
  async discardDraft(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<void> {
    if (options.discardMethod === 'DELETE') {
      await this.remove(withDraftActiveState(entityPath, false), this.draftRequestOptions(options))
      return
    }
    const action = await this.resolveDraftAction(entitySet, 'discard', options.actions)
    await this.executeAction(`${withDraftActiveState(entityPath, false)}/${action}`, {}, this.draftRequestOptions(options))
  }

  /** Run the entity set's bound DraftRoot PreparationAction before activation. */
  async prepareDraft<T extends ODataEntity>(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<T | undefined> {
    const action = await this.resolveDraftAction(entitySet, 'prepare', options.actions)
    const { sideEffectsQualifier = '', ...requestOptions } = options
    return this.executeAction<T>(`${withDraftActiveState(entityPath, false)}/${action}`, { SideEffectsQualifier: sideEffectsQualifier }, this.draftRequestOptions(requestOptions))
  }

  private async resolveDraftAction(entitySet: string, kind: ODataDraftAction | 'share', overrides?: Partial<ODataDraftActions>): Promise<string> {
    const action = overrides?.[kind] ?? (await this.getDraftActions(entitySet))?.[kind]
    if (!action)
      throw new Error(`No OData V4 draft ${kind} action is configured or declared for entity set "${entitySet}".`)
    return action
  }

  private createDraftContext<T extends ODataEntity>(entitySet: string, entity: T | undefined, keyProperties: ODataEntityKeyProperty[]): ODataContext<T> {
    if (!entity || typeof entity !== 'object')
      throw new Error(`OData draft creation for "${entitySet}" returned no entity representation.`)
    if (entity.IsActiveEntity === true)
      throw new Error(`OData draft creation for "${entitySet}" returned an active entity.`)
    const path = buildODataDraftEntityPath(entitySet, entity, keyProperties)
    return this.createContext<T>(path, { ...entity, IsActiveEntity: false })
  }

  private draftRequestOptions(options: ODataDraftOperationOptions): ODataDraftOperationOptions {
    const { actions: _actions, preserveChanges: _preserveChanges, sideEffectsQualifier: _sideEffectsQualifier, discardMethod: _discardMethod, ...requestOptions } = options
    return { ...requestOptions, groupId: requestOptions.groupId ?? '$direct' }
  }

  protected override buildListUrl(path: string, start: number, length: number, parameters: ODataListParameters, continuationLink?: string): URL {
    if (continuationLink)
      return this.buildContinuationUrl(continuationLink)
    const url = super.buildListUrl(path, start, length, parameters)
    if (parameters.$count !== false)
      url.searchParams.set('$count', 'true')
    return url
  }

  protected override parseListResponse<T extends ODataEntity>(payload: unknown): { items: T[], count?: number, nextLink?: string } {
    const collection = payload as ODataV4Collection<T>
    if (!collection || !Array.isArray(collection.value))
      throw new TypeError('The OData V4 response must contain a value array.')
    const count = collection['@odata.count'] === undefined ? undefined : Number(collection['@odata.count'])
    return {
      items: collection.value,
      count: Number.isFinite(count) ? count : undefined,
      nextLink: collection['@odata.nextLink'],
    }
  }
}

export function createODataV4Model(options: ODataV4ModelOptions): ODataV4Model {
  return new ODataV4Model(options)
}
