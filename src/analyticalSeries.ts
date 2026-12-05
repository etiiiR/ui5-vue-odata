import type { MaybeRefOrGetter } from 'vue'
import type { ODataFilterDescriptor } from './model'
import type { ODataV4Model } from './v4'
import { ref, shallowRef, toValue, watch } from 'vue'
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

export function useODataAnalyticalSeries(model: ODataV4Model, query: MaybeRefOrGetter<ODataAnalyticalQuery>) {
  const points = shallowRef<readonly ODataAnalyticalPoint[]>([])
  const loading = ref(false)
  const error = shallowRef<unknown>()

  watch(() => toValue(query), async ({ path, dimension, measure, customAggregate, filters, searchText }, _, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    loading.value = true
    error.value = undefined
    try {
      if (!propertyPath.test(dimension) || (measure && (!propertyPath.test(measure.path) || !odataAnalyticalAggregationMethods.includes(measure.method))))
        throw new TypeError('The analytical dimension or measure is invalid.')
      if (customAggregate !== undefined && (measure || !/^[a-z_]\w*$/i.test(customAggregate)))
        throw new TypeError('The analytical custom aggregate is invalid.')
      const resultProperty = customAggregate ?? 'AggregateValue'
      const aggregate = customAggregate ?? (measure ? `${measure.path} with ${measure.method} as ${resultProperty}` : `$count as ${resultProperty}`)
      const filter = serializeODataFilterInput(filters, '4.0')
      const search = formatODataSearchText(searchText)
      const apply = [search ? `search(${search})` : '', filter ? `filter(${filter})` : '', `groupby((${dimension}),aggregate(${aggregate}))`].filter(Boolean).join('/')
      const result = await model.read<{ value: Record<string, unknown>[] }>(path, { $apply: apply }, { signal: controller.signal })
      if (!controller.signal.aborted) {
        points.value = result.value.flatMap((row) => {
          const value = row[resultProperty]
          if ((typeof value !== 'number' && typeof value !== 'string') || !Number.isFinite(Number(value)))
            return []
          const category = dimension.split('/').reduce<unknown>((record, key) =>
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
