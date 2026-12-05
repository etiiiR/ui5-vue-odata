import type { ComputedRef, Ref, ShallowRef } from 'vue'
import type { ODataBatchGroupState, ODataModel } from './model'
import { computed, readonly, ref, shallowRef } from 'vue'

export interface ODataBatchGroup {
  readonly id: string
  readonly state: ComputedRef<ODataBatchGroupState>
  readonly busy: Readonly<Ref<boolean>>
  readonly error: Readonly<ShallowRef<Error | undefined>>
  submit: () => Promise<void>
  reset: () => Promise<void>
}

/** Vue state and explicit submit/reset operations for a single model group. */
export function useODataBatchGroup(model: ODataModel, groupId = model.defaultUpdateGroupId): ODataBatchGroup {
  if (!groupId.trim())
    throw new TypeError('An OData batch group ID must not be empty.')
  const state = computed(() => model.getBatchGroupState(groupId))
  const busy = ref(false)
  const error = shallowRef<Error>()

  async function run(action: () => Promise<void>) {
    if (busy.value || state.value.inFlight)
      throw new Error(`OData group "${groupId}" already has a request in progress.`)
    busy.value = true
    error.value = undefined
    try {
      await action()
    }
    catch (cause) {
      const failure = cause instanceof Error ? cause : new Error(String(cause))
      error.value = failure
      throw failure
    }
    finally {
      busy.value = false
    }
  }

  return {
    id: groupId,
    state,
    busy: readonly(busy),
    error: readonly(error),
    submit: () => run(() => model.submitBatch(groupId)),
    reset: () => run(() => model.resetChanges(groupId)),
  }
}
