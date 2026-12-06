import type { ComputedRef } from 'vue'
import type { ODataBatchGroup } from './batchGroup'
import type { ODataDraftOperationOptions, ODataDraftSessionOptions } from './draft'
import type { ODataContext, ODataEntity } from './model'
import type { ODataV2Model } from './v2'
import type { ODataDraftSession, ODataDraftSessionState, ODataV4Model } from './v4'
import { computed, ref, watch } from 'vue'
import { useODataBatchGroup } from './batchGroup'
import { useODataDraftSessionForModel } from './v4'

export interface ODataDraftEditor<T extends ODataEntity = ODataEntity> {
  readonly session: ODataDraftSession<T>
  readonly batch: ODataBatchGroup
  readonly busy: ComputedRef<boolean>
  readonly error: ComputedRef<Error | undefined>
  readonly indicator: ComputedRef<'Saving' | 'Saved' | 'Clear'>
  edit: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  prepare: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  activate: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  share?: ODataDraftSession<T>['share']
  discard: (options?: ODataDraftOperationOptions) => Promise<ODataDraftSessionState>
  submitDraftChanges: () => Promise<void>
}

/** Combine a draft session with the group used by the draft's property bindings. */
export function useODataDraftEditor<T extends ODataEntity>(
  model: ODataV2Model | ODataV4Model,
  context: ODataContext<T>,
  entitySet: string,
  options: ODataDraftSessionOptions = {},
): ODataDraftEditor<T> {
  const session = useODataDraftSessionForModel(model, context, entitySet, options)
  const batch = useODataBatchGroup(model, options.updateGroupId ?? model.defaultUpdateGroupId)
  const busy = computed(() => session.loading.value || batch.busy.value || batch.state.value.inFlight > 0)
  const actionError = ref<Error>()
  const error = computed(() => actionError.value ?? session.saveError.value
    ?? (session.state.value === 'locked' ? undefined : session.error.value) ?? batch.error.value)
  const saved = ref(false)

  let sentDraftWrite = false
  watch(() => batch.state.value.inFlight, (inFlight) => {
    if (inFlight && session.pending.value)
      sentDraftWrite = true
  }, { flush: 'sync' })
  watch([session.pending, session.state], ([pending, state], [wasPending]) => {
    if (pending)
      actionError.value = undefined
    saved.value = state === 'editing' && !pending && wasPending && sentDraftWrite && !session.saveError.value
    if (!pending)
      sentDraftWrite = false
  })
  const indicator = computed(() => {
    if (session.mode === 'local' || session.state.value !== 'editing' || error.value)
      return 'Clear'
    if (busy.value || (session.pending.value && !batch.state.value.queued))
      return 'Saving'
    return saved.value ? 'Saved' : 'Clear'
  })

  async function submitDraftChanges() {
    actionError.value = undefined
    try {
      await session.submitChanges()
    }
    catch (cause) {
      const failure = cause instanceof Error ? cause : new Error(String(cause))
      actionError.value = failure
      throw failure
    }
  }

  return {
    session,
    batch,
    busy,
    error,
    indicator,
    edit: session.edit,
    prepare: session.prepare,
    activate: session.activate,
    discard: session.discard,
    share: session.share,
    submitDraftChanges,
  }
}
