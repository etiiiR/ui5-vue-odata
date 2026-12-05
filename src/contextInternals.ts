import type { ODataContext, ODataEntity } from './model'
import { buildODataEntityPath, parseODataEntityKeyProperties } from './draft'

export interface ODataDeepCreateChild {
  context: ODataContext
  navigation: string
  index: number
  entitySet: string
  metadataXml: string
  submittedNavigationCollection: unknown[]
}

interface ODataDeepCreateParent {
  context: ODataContext
  navigation: string
  index: number
  submittedNavigationCollection: unknown[]
}

const boundCollectionPaths = new WeakMap<ODataContext, string>()
const transientCollectionPaths = new WeakMap<ODataContext, string>()
const deepCreateChildren = new WeakMap<ODataContext, ODataDeepCreateChild[]>()
const deepCreateParents = new WeakMap<ODataContext, ODataDeepCreateParent>()
const canonicalPathCaches = new WeakMap<object, Map<string, string>>()

function normalizeCanonicalPath(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`
  return normalized !== '/' ? normalized.replace(/\/+$/, '') : normalized
}

/** Keep the V2 deep-path to canonical-path mappings learned from loaded contexts. */
export function rememberCanonicalPath(owner: object, path: string, canonicalPath: string): void {
  const cache = canonicalPathCaches.get(owner) ?? new Map<string, string>()
  cache.set(normalizeCanonicalPath(path), normalizeCanonicalPath(canonicalPath))
  canonicalPathCaches.set(owner, cache)
}

/** Match OpenUI5's V2 cache lookup: exact paths first, then progressively shorter prefixes. */
export function resolveCanonicalPathFromCache(owner: object, path: string): string | undefined {
  const cache = canonicalPathCaches.get(owner) ?? new Map<string, string>()

  function resolve(candidate: string, visited = new Set<string>()): string | undefined {
    if (visited.has(candidate))
      return undefined
    visited.add(candidate)

    let canonicalPath = cache.get(candidate)
    if (canonicalPath !== candidate) {
      let startingPath = canonicalPath ?? candidate
      let endingPath = ''
      if (!canonicalPath) {
        const separator = startingPath.lastIndexOf('/')
        if (separator < 0)
          return undefined
        endingPath = startingPath.slice(separator)
        startingPath = startingPath.slice(0, separator)
      }
      const nextMatch = resolve(startingPath, new Set(visited))
      if (nextMatch && nextMatch !== startingPath)
        canonicalPath = `${nextMatch}${endingPath}`
    }
    return canonicalPath
  }

  return resolve(normalizeCanonicalPath(path))
}

/** Remove canonical aliases owned by a list path before that list reloads. */
export function clearCanonicalPathsForCollection(owner: object, path: string): void {
  const cache = canonicalPathCaches.get(owner)
  if (!cache)
    return
  const prefix = normalizeCanonicalPath(path)
  for (const candidate of cache.keys()) {
    if (candidate === prefix || candidate.startsWith(`${prefix}/`) || candidate.startsWith(`${prefix}(`))
      cache.delete(candidate)
  }
  if (cache.size === 0)
    canonicalPathCaches.delete(owner)
}

export function rememberBoundCollectionPath(context: ODataContext, path: string): void {
  boundCollectionPaths.set(context, path)
}

export function getBoundCollectionPath(context: ODataContext): string | undefined {
  return boundCollectionPaths.get(context) ?? transientCollectionPaths.get(context)
}

export function setTransientContextCollectionPath(context: ODataContext, path: string): void {
  transientCollectionPaths.set(context, path)
}

export function getTransientContextCollectionPath(context: ODataContext): string | undefined {
  return transientCollectionPaths.get(context)
}

export function addDeepCreateChild(
  parent: ODataContext,
  child: ODataContext,
  navigation: string,
  entitySet: string,
  metadataXml: string,
): number {
  const existing = parent.getProperty<unknown>(navigation)
  const collection = Array.isArray(existing) ? [...existing] : []
  const children = deepCreateChildren.get(parent) ?? []
  const sibling = children.find(link => link.navigation === navigation)
  const submittedNavigationCollection = sibling?.submittedNavigationCollection ?? collection
  const index = collection.length
  collection.push(child.getObject())
  parent.setProperty(navigation, collection)

  const link: ODataDeepCreateChild = { context: child, navigation, index, entitySet, metadataXml, submittedNavigationCollection }
  children.push(link)
  deepCreateChildren.set(parent, children)
  deepCreateParents.set(child, { context: parent, navigation, index, submittedNavigationCollection })
  transientCollectionPaths.set(child, entitySet)
  return index
}

export function getDeepCreateChildren(parent: ODataContext): readonly ODataDeepCreateChild[] {
  return deepCreateChildren.get(parent) ?? []
}

export function updateDeepCreateParent(child: ODataContext): void {
  const parentLink = deepCreateParents.get(child)
  if (!parentLink)
    return

  const collection = parentLink.context.getProperty<unknown>(parentLink.navigation)
  if (!Array.isArray(collection) || parentLink.index >= collection.length)
    return
  const next = [...collection]
  next[parentLink.index] = child.getObject()
  parentLink.context.setProperty(parentLink.navigation, next)
}

export function removeDeepCreateChild(child: ODataContext): void {
  const parentLink = deepCreateParents.get(child)
  if (!parentLink)
    return

  const children = deepCreateChildren.get(parentLink.context) ?? []
  const childPosition = children.findIndex(link => link.context === child)
  if (childPosition < 0) {
    deepCreateParents.delete(child)
    return
  }

  const collection = parentLink.context.getProperty<unknown>(parentLink.navigation)
  if (Array.isArray(collection) && parentLink.index < collection.length) {
    const next = [...collection]
    next.splice(parentLink.index, 1)
    parentLink.context.setProperty(parentLink.navigation, next)
  }

  children.splice(childPosition, 1)
  if (children.length === 0) {
    deepCreateChildren.delete(parentLink.context)
  }
  else {
    children.forEach((link) => {
      if (link.navigation === parentLink.navigation && link.index > parentLink.index) {
        link.index -= 1
        deepCreateParents.set(link.context, { ...parentLink, index: link.index })
      }
    })
  }
  deepCreateParents.delete(child)
}

export function rejectDeepCreateChildren(parent: ODataContext, error: Error): void {
  for (const child of getDeepCreateChildren(parent))
    child.context.rejectCreation(error)
}

export function failDeepCreateChildren(parent: ODataContext, error: Error): void {
  for (const child of getDeepCreateChildren(parent))
    child.context.failCreation(error)
}

/** Resolve each nested context after its transient root POST succeeds. */
export function completeDeepCreateChildren(parent: ODataContext): void {
  const children = getDeepCreateChildren(parent)
  const navigations = new Map<string, ODataDeepCreateChild[]>()
  for (const child of children) {
    const links = navigations.get(child.navigation) ?? []
    links.push(child)
    navigations.set(child.navigation, links)
  }

  for (const [navigation, links] of navigations) {
    const responseCollection = parent.getProperty<unknown>(navigation)
    const responseEntities = Array.isArray(responseCollection) ? responseCollection : []
    const submittedCollection = links[0].submittedNavigationCollection
    const length = Math.max(
      responseEntities.length,
      submittedCollection.length,
      ...links.map(link => link.index + 1),
    )
    const mergedCollection = Array.from({ length }, (_, index) => {
      const deepChild = links.find(link => link.index === index)
      const responseEntity = responseEntities[index]
      if (deepChild) {
        const submittedEntity = deepChild.context.getObject<ODataEntity>()
        return responseEntity && typeof responseEntity === 'object'
          ? { ...submittedEntity, ...responseEntity as ODataEntity }
          : submittedEntity
      }
      return responseEntity ?? submittedCollection[index]
    })
    parent.setProperty(navigation, mergedCollection)
  }

  for (const child of children) {
    const parentObject = parent.getObject<ODataEntity>()
    const rawNavigationValue = parentObject[child.navigation]
    const responseEntity = Array.isArray(rawNavigationValue) ? rawNavigationValue[child.index] : undefined
    const childEntity = responseEntity && typeof responseEntity === 'object'
      ? { ...child.context.getObject<ODataEntity>(), ...responseEntity as ODataEntity }
      : child.context.getObject<ODataEntity>()
    const keyProperties = parseODataEntityKeyProperties(child.metadataXml, child.entitySet)
    const hasKey = keyProperties?.length
      ? keyProperties.every(({ name }) => childEntity[name] !== undefined && childEntity[name] !== null)
      : false
    let path = child.context.getPath()
    if (hasKey) {
      try {
        path = buildODataEntityPath(child.entitySet, childEntity, keyProperties!)
      }
      catch {
        // Keep the child context transiently unaddressable when the service omitted key values.
      }
    }
    child.context.markCreated(path, childEntity, Boolean(hasKey))
    completeDeepCreateChildren(child.context)
  }
}
