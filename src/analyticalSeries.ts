import type { MaybeRefOrGetter } from 'vue'
import type { ODataFilterDescriptor } from './model'
import type { ODataV4Model } from './v4'
import { computed, ref, shallowRef, toValue, watch } from 'vue'
import { formatODataSearchText, serializeODataFilterInput } from './model'

export interface ODataAnalyticalQuery {
  path: string
  dimension: string
  measure?: { path: string, method: ODataAnalyticalAggregationMethod }
  customAggregate?: string
  filters?: readonly ODataFilterDescriptor[]
  searchText?: string
}

/** @internal */
export const odataAnalyticalAggregationMethods = ['sum', 'average', 'min', 'max', 'countdistinct'] as const
export type ODataAnalyticalAggregationMethod = typeof odataAnalyticalAggregationMethods[number]

export interface ODataAnalyticalChartConfig extends Omit<ODataAnalyticalQuery, 'filters' | 'searchText'> {
  title: string
  chartType?: string
  supportsSearch?: boolean
}

export interface ODataAnalyticalPoint {
  category: unknown
  value: number
}

const propertyPath = /^[a-z_]\w*(?:\/[a-z_]\w*)*$/i

interface AnalyticalRequest {
  path: string
  dimension: string
  resultProperty: string
  apply: string
}

function prepareRequest({ path, dimension, measure, customAggregate, filters, searchText }: ODataAnalyticalQuery): AnalyticalRequest {
  if (!propertyPath.test(dimension) || (measure && (!propertyPath.test(measure.path) || !odataAnalyticalAggregationMethods.includes(measure.method))))
    throw new TypeError('The analytical dimension or measure is invalid.')
  if (customAggregate !== undefined && (measure || !/^[a-z_]\w*$/i.test(customAggregate)))
    throw new TypeError('The analytical custom aggregate is invalid.')
  const resultProperty = customAggregate ?? 'AggregateValue'
  const aggregate = customAggregate ?? (measure ? `${measure.path} with ${measure.method} as ${resultProperty}` : `$count as ${resultProperty}`)
  const filter = serializeODataFilterInput(filters, '4.0')
  const search = formatODataSearchText(searchText)
  const apply = [search ? `search(${search})` : '', filter ? `filter(${filter})` : '', `groupby((${dimension}),aggregate(${aggregate}))`].filter(Boolean).join('/')
  return { path, dimension, resultProperty, apply }
}

export function useODataAnalyticalSeries(model: ODataV4Model, query: MaybeRefOrGetter<ODataAnalyticalQuery>) {
  const points = shallowRef<readonly ODataAnalyticalPoint[]>([])
  const loading = ref(false)
  const error = shallowRef<unknown>()

  const request = computed<AnalyticalRequest | { error: unknown }>((previous) => {
    try {
      const next = prepareRequest(toValue(query))
      // Track the reactive query fields while retaining the identity of an equivalent request.
      return previous && 'apply' in previous && previous.path === next.path && previous.apply === next.apply ? previous : next
    }
    catch (error) {
      return { error }
    }
  })

  watch(request, async (next, _, onCleanup) => {
    if ('error' in next) {
      points.value = []
      error.value = next.error
      loading.value = false
      return
    }
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    loading.value = true
    error.value = undefined
    try {
      const { path, dimension, resultProperty, apply } = next
      const result = await model.read<{ value: Record<string, unknown>[] }>(path, { $apply: apply }, { signal: controller.signal })
      if (!controller.signal.aborted) {
        const dimensionPath = dimension.split('/')
        points.value = result.value.flatMap((row) => {
          const value = row[resultProperty]
          if ((typeof value !== 'number' && typeof value !== 'string') || !Number.isFinite(Number(value)))
            return []
          const category = dimensionPath.reduce<unknown>((record, key) =>
            record && typeof record === 'object' ? (record as Record<string, unknown>)[key] : undefined, row)
          return [{ category, value: Number(value) }]
        })
      }
    }
    catch (cause) {
      if (!controller.signal.aborted) {
        points.value = []
        error.value = cause
      }
    }
    finally {
      if (!controller.signal.aborted)
        loading.value = false
    }
  }, { immediate: true })

  return { points, loading, error }
}
