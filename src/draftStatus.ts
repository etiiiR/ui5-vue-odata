import type { ODataContext, ODataFilterDescriptor, ODataListParameters } from './model'

export interface ODataDraftRowStatus {
  kind: 'draft' | 'locked' | 'unsaved'
  owner?: string
}

export interface ODataDraftRowMetadata {
  properties: string[]
  expandAdministrativeData: boolean
  titlePath?: string
  editingStatus?: 'basic' | 'full'
}

export const draftEditingStatusPath = '$draftEditingStatus'

export function draftEditingStatusOptions(mode: 'basic' | 'full') {
  return [
    { key: '', text: 'All' },
    { key: 'ownDraft', text: 'Own Draft' },
    ...(mode === 'full'
      ? [
          { key: 'locked', text: 'Locked by Another User' },
          { key: 'unsaved', text: 'Unsaved Changes by Another User' },
        ]
      : []),
    { key: 'unchanged', text: 'Unchanged' },
    { key: 'saved', text: 'All (Without Drafts)' },
  ]
}

export function draftEditingStatusFilter(value: string, mode: 'basic' | 'full'): ODataFilterDescriptor {
  const active = (value: boolean) => ({ path: 'IsActiveEntity', operator: 'EQ', edmType: 'Edm.Boolean', value1: value })
  const sibling = { path: 'SiblingEntity/IsActiveEntity', operator: 'EQ', value1: null }
  switch (value) {
    case 'ownDraft': return active(false)
    case 'saved': return active(true)
    case 'unchanged': return { and: true, filters: [active(true), { path: 'HasDraftEntity', operator: 'EQ', edmType: 'Edm.Boolean', value1: false }] }
    case 'locked':
    case 'unsaved':
      if (mode === 'full') {
        return { and: true, filters: [active(true), sibling, { path: 'DraftAdministrativeData/InProcessByUser', operator: value === 'locked' ? 'NE' : 'EQ', value1: '' }] }
      }
  }
  return { and: false, filters: [active(false), sibling] }
}

export function resolveODataDraftRowStatus(context: ODataContext | undefined): ODataDraftRowStatus | undefined {
  if (!context)
    return undefined
  if (context.getProperty('IsActiveEntity') === false)
    return { kind: 'draft' }
  if (context.getProperty('HasDraftEntity') !== true)
    return undefined
  if (context.getProperty('DraftAdministrativeData/DraftIsProcessedByMe') === true)
    return { kind: 'draft' }
  const processor = context.getProperty('DraftAdministrativeData/InProcessByUser')
  if (typeof processor === 'string' && processor.trim()) {
    const name = context.getProperty('DraftAdministrativeData/InProcessByUserDescription')
    return { kind: 'locked', owner: typeof name === 'string' && name.trim() ? name.trim() : processor.trim() }
  }
  if (context.getProperty('DraftAdministrativeData/DraftIsCreatedByMe') === true)
    return { kind: 'draft' }
  const changedBy = context.getProperty('DraftAdministrativeData/LastChangedByUser')
  return { kind: 'unsaved', owner: typeof changedBy === 'string' && changedBy.trim() ? changedBy.trim() : undefined }
}

function hasAdministrativeExpansion(expand: string) {
  let depth = 0
  let quoted = false
  let start = 0
  for (let index = 0; index <= expand.length; index++) {
    const char = expand[index] ?? ','
    if (char === '\'')
      quoted = !quoted
    if (quoted)
      continue
    if (char === '(') {
      depth++
    }
    else if (char === ')') {
      depth--
    }
    else if (char === ',' && depth === 0) {
      if (/^\s*(?:DraftAdministrativeData|\*)(?:\s*\(|\s*$)/.test(expand.slice(start, index)))
        return true
      start = index + 1
    }
  }
  return false
}

/** Enrich a row read without replacing an application's projection or nested expands. */
export function withODataDraftRowParameters(parameters: ODataListParameters | undefined, draft: ODataDraftRowMetadata | undefined): ODataListParameters | undefined {
  if (!draft || parameters?.$$aggregation)
    return parameters
  const select = parameters?.$select ?? parameters?.select
  const expand = parameters?.$expand ?? parameters?.expand
  const projection = Array.isArray(select) ? select.join(',') : select
  const expansions = Array.isArray(expand) ? expand.join(',') : expand ?? ''
  const existing = projection?.split(',').map(item => item.trim()).filter(Boolean)
  const $select = existing?.length && !existing.includes('*') ? [...new Set([...existing, ...draft.properties])] : select
  const $expand = draft.expandAdministrativeData && !hasAdministrativeExpansion(expansions)
    ? [expansions, 'DraftAdministrativeData'].filter(Boolean).join(',')
    : expand
  return { ...parameters, $select, $expand }
}
