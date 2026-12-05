import type { ODataControlDescriptor } from './controlMetadata'
import type { ODataV2Model } from './v2'
import { resolveODataControlMetadata, resolveODataEntityAnnotations } from './controlMetadata'

export interface ODataV2AnalyticalProperty extends ODataControlDescriptor {
  role: 'dimension' | 'measure'
}

export interface ODataV2AnalyticalMetadata {
  dimensions: ODataV2AnalyticalProperty[]
  measures: ODataV2AnalyticalProperty[]
  annotations: Record<string, unknown>
}

/** V2 analytical entity sets aggregate server-side according to the selected dimensions and measures. */
export async function resolveODataV2AnalyticalMetadata(model: Pick<ODataV2Model, 'getMetaModel'>, path: string): Promise<ODataV2AnalyticalMetadata> {
  const options = { version: 2 as const, model, path }
  const [metadata, annotations] = await Promise.all([
    resolveODataControlMetadata({ ...options, discoverProperties: true, discoverActions: false }),
    resolveODataEntityAnnotations(options),
  ])
  const meta = model.getMetaModel()
  const type = meta.getMetaContext(path)?.getObject<Record<string, unknown>>()
  const dimensions: ODataV2AnalyticalProperty[] = []
  const measures: ODataV2AnalyticalProperty[] = []
  for (const field of metadata.fields) {
    const role = meta.getODataProperty(type, field.path)?.['sap:aggregation-role']
    if (role === 'dimension')
      dimensions.push({ ...field, role })
    else if (role === 'measure')
      measures.push({ ...field, role })
  }
  return { dimensions, measures, annotations }
}
