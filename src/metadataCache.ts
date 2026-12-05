/**
 * Persistent cache for service metadata and annotations, like sap.ui.core.cache.CacheManager in SAPUI5: an OData V2
 * model whose `$metadata` URL carries a `sap-context-token` (the Fiori launchpad adds it; it changes whenever the
 * service changes) reads its metadata and initial annotations from this cache instead of the network on later visits.
 *
 * The default cache uses IndexedDB when the browser offers it and does nothing otherwise. Replace it with
 * `setODataPersistentCache` (for example an in-memory cache in tests) or pass `null` to turn persistent caching off.
 */
export interface ODataPersistentCache {
  get: (key: string) => Promise<string | undefined>
  set: (key: string, value: string) => Promise<void>
}

const cacheBusterSegment = /\/~[\w-]+~[A-Z0-9]?\//

/** ODataModel.hasContextToken: the URL has a non-empty `sap-context-token` parameter. */
export function hasODataContextToken(url: string): boolean {
  const query = url.split('?')[1]
  return query ? Boolean(new URLSearchParams(query.split('#')[0]).get('sap-context-token')) : false
}

/** ODataModel.isAnnotationsCacheable: every annotation URI has a context token or a cache buster segment. */
export function areODataAnnotationsCacheable(uris: readonly string[]): boolean {
  return uris.every(uri => hasODataContextToken(uri) || cacheBusterSegment.test(uri))
}

/** A key-value store in one IndexedDB object store. Every failure is swallowed: the cache only saves requests. */
export function createODataIndexedDbCache(databaseName = 'ui5-vue-odata-cache', storeName = 'entries'): ODataPersistentCache {
  let database: Promise<IDBDatabase | undefined> | undefined
  const open = () => {
    database ??= new Promise((resolve) => {
      try {
        const request = indexedDB.open(databaseName, 1)
        request.onupgradeneeded = () => request.result.createObjectStore(storeName)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => resolve(undefined)
        request.onblocked = () => resolve(undefined)
      }
      catch {
        resolve(undefined)
      }
    })
    return database
  }
  const run = async <T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) => {
    const db = await open()
    if (!db)
      return undefined
    return new Promise<T | undefined>((resolve) => {
      try {
        const request = action(db.transaction(storeName, mode).objectStore(storeName))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => resolve(undefined)
      }
      catch {
        resolve(undefined)
      }
    })
  }
  return {
    get: async (key) => {
      const value = await run<unknown>('readonly', store => store.get(key))
      return typeof value === 'string' ? value : undefined
    },
    set: async (key, value) => {
      await run('readwrite', store => store.put(value, key))
    },
  }
}

let configured: ODataPersistentCache | null | undefined

/** The cache the models use: the configured one, else IndexedDB when available. */
export function getODataPersistentCache(): ODataPersistentCache | null {
  if (configured !== undefined)
    return configured
  configured = typeof indexedDB === 'undefined' ? null : createODataIndexedDbCache()
  return configured
}

/** Replace the persistent metadata cache; `null` turns it off, `undefined` restores the default. */
export function setODataPersistentCache(cache: ODataPersistentCache | null | undefined): void {
  configured = cache
}
