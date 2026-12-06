import type { ODataDraftOperationOptions, ODataLocalEditLock } from './draft'
import type { ODataEntity } from './model'
import type { ODataV4Model } from './v4'
import { shallowRef } from 'vue'
import { ODataContext, ODataRequestError } from './model'

interface LocalChanges {
  etag?: string
  childEtags?: Record<string, string>
  changes: Record<string, Record<string, unknown>>
}

function normalizePath(path: string) {
  return path.replace(/^\/+/, '')
}

export function createODataLocalEdits<T extends ODataEntity>(
  model: ODataV4Model,
  initial: ODataContext<T>,
  lock: ODataLocalEditLock | undefined,
  scope = '',
) {
  const root = normalizePath(initial.getPath())
  if (!initial.isAddressable || initial.isTransient() || initial.getProperty('IsActiveEntity') === false)
    throw new TypeError('Local editing requires an active, addressable OData V4 context.')

  const key = `ui5-vue.odata.local:${JSON.stringify([model.serviceUrl.href, scope, root])}`
  const lockName = `ui5-vue.odata.save:${JSON.stringify([model.serviceUrl.href, root])}`
  const pending = shallowRef(false)
  let savedText: string | null
  let edits: LocalChanges
  let heldLock: Headers | undefined

  function storage() {
    if (typeof localStorage === 'undefined')
      throw new Error('Local editing requires browser localStorage.')
    return localStorage
  }

  function start() {
    savedText = storage().getItem(key)
    edits = savedText === null
      ? { etag: initial.getProperty('@odata.etag'), changes: {} }
      : JSON.parse(savedText) as LocalChanges
    pending.value = Object.keys(edits.changes).length > 0
    return overlay(initial)
  }

  function assertCurrent() {
    if (storage().getItem(key) !== savedText)
      throw new Error('Local changes were updated in another editing session. Reopen the object to load them.')
  }

  function overlay<TEntity extends ODataEntity>(source: ODataContext<TEntity>) {
    const target = model.createContext(source.getPath(), source.getObject<TEntity>())
    for (const [path, value] of Object.entries(edits.changes[normalizePath(source.getPath())] ?? {}))
      target.setProperty(path, value)
    return target
  }

  function write(target: ODataContext, path: string, value: unknown) {
    assertCurrent()
    const entity = normalizePath(target.getPath())
    const changes = { ...edits.changes, [entity]: { ...edits.changes[entity], [path]: value } }
    const originalEtag = target.getProperty<string>('@odata.etag')
    const childEtags = entity !== root && originalEtag && !Object.hasOwn(edits.changes, entity)
      ? { ...edits.childEtags, [entity]: originalEtag }
      : edits.childEtags
    const next = { ...edits, changes, childEtags }
    const text = JSON.stringify(next)
    storage().setItem(key, text)
    savedText = text
    edits = next
    pending.value = true
    target.setProperty(path, value)
  }

  function clear() {
    // Preserve a newer copy if a second browser tab edited while Save was in flight.
    if (storage().getItem(key) === savedText)
      storage().removeItem(key)
    pending.value = false
  }

  async function releaseLock() {
    if (!heldLock || !lock)
      return
    try {
      await model.executeAction(`${root}/${lock.releaseAction}`, {}, { headers: heldLock, etag: '*', groupId: '$direct' })
    }
    catch (cause) {
      if (!(cause instanceof ODataRequestError) || cause.status !== 404)
        throw cause
    }
    heldLock = undefined
  }

  async function save(options: ODataDraftOperationOptions): Promise<{ entity?: T, releaseError?: Error }> {
    assertCurrent()
    await releaseLock()
    if (!pending.value)
      return {}
    if (!lock?.acquireAction || !lock.releaseAction)
      throw new Error('Saving local changes requires backend acquire and release lock actions.')

    const token = crypto.randomUUID()
    const headers = new Headers(options.headers)
    headers.set('X-Edit-Lock', token)
    const rootEtag = edits.etag ?? options.etag ?? headers.get('If-Match') ?? undefined
    headers.delete('If-Match')
    const request = { headers, signal: options.signal }
    try {
      await model.executeAction(`${root}/${lock.acquireAction}`, {}, { ...request, etag: rootEtag ?? '*', groupId: '$direct' })
    }
    catch (cause) {
      // A lost response can leave a lease on the server. The token makes cleanup safe.
      if (!(cause instanceof ODataRequestError) || cause.status >= 500) {
        heldLock = headers
        await releaseAfterFailure(cause)
      }
      throw cause
    }
    heldLock = headers

    try {
      assertCurrent()
      const entities = Object.entries(edits.changes)
      const groupId = entities.length === 1 ? '$direct' : `localSave.${token}`
      const deltas = entities.map(([path, properties]) => {
        const delta = new ODataContext(path, {})
        for (const [property, value] of Object.entries(properties))
          delta.setProperty(property, value)
        return { path, value: delta.getObject<ODataEntity>() }
      })
      const writes = deltas.map(({ path, value }) =>
        model.update(path, value, { ...request, groupId, etag: (path === root ? rootEtag : edits.childEtags?.[path]) ?? '*' }),
      )
      if (groupId === '$direct') {
        await writes[0]
      }
      else {
        const results = await Promise.allSettled([...writes, model.submitBatch(groupId)])
        const failed = results.find(result => result.status === 'rejected')
        if (failed?.status === 'rejected')
          throw failed.reason
      }
    }
    catch (cause) {
      await releaseAfterFailure(cause)
      throw cause
    }

    // Changes are committed at this point, so a failed unlock must never replay them.
    let releaseError: Error | undefined
    try {
      await releaseLock()
    }
    catch (cause) {
      releaseError = new Error('Changes were saved, but the backend lock could not be released.', { cause })
    }
    const entity = await model.read<T>(root, undefined, { headers: options.headers, groupId: '$direct' }).catch(() => undefined)
    await model.refreshAfterLocalSave(root).catch(() => undefined)
    return { entity, releaseError }
  }

  async function releaseAfterFailure(cause: unknown) {
    try {
      await releaseLock()
    }
    catch (cleanupError) {
      throw new AggregateError([cause, cleanupError], 'Saving failed and the backend lock could not be released.')
    }
  }

  function withSaveLock(run: () => Promise<void>) {
    const locks = globalThis.navigator?.locks
    return locks ? locks.request(lockName, run) : run()
  }

  return { pending, start, overlay, write, save, releaseLock, clear, withSaveLock }
}
