/** SAP OData V2 collection count strategies. */
export const ODataV2CountModes = {
  /** Fetch the count with a separate `$count` request before the first page. */
  Request: 'Request',
  /** Include `$inlinecount=allpages` until a count has been returned. */
  Inline: 'Inline',
  /** Include `$inlinecount=allpages` with every data request. */
  InlineRepeat: 'InlineRepeat',
  /** Fetch a separate count and include it with every data request. */
  Both: 'Both',
  /** Do not request a count from the service. */
  None: 'None',
} as const

export type ODataV2CountMode = typeof ODataV2CountModes[keyof typeof ODataV2CountModes]

export function isODataV2CountMode(value: unknown): value is ODataV2CountMode {
  return Object.values(ODataV2CountModes).includes(value as ODataV2CountMode)
}
