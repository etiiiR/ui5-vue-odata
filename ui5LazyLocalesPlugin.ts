import type { Plugin } from 'vite'
import { parseSync } from 'vite'

/**
 * Build plugin: loads UI5 texts and CLDR data per language instead of bundling every language.
 *
 * The generated modules in the `src` folders of the packages (`ui5*Messages.ts`, `ui5*LocaleData.ts`, ...) hold one object literal keyed by
 * language (`{ ar: {...}, de: {...}, en: {...}, ... }`). In the client build that literal becomes
 * `createUi5LazyLocaleMap({ en: {...} }, { de: () => import('<module>.de.ts'), ... })`: English stays in the
 * module (every accessor falls back to it), every other language is its own chunk. Dev, tests and the SSR build keep
 * the modules unchanged.
 *
 * A map is only rewritten when it has at least ten language keys including `en` and every value is a plain literal
 * (no identifiers, calls or template expressions), so moving a value into its own module cannot change its meaning.
 */

interface AstNode {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

const localeModule = /\/packages\/(?:core|odata|ui5-vue)\/src\/ui5\w*(?:Messages|LocaleData|LocaleMessages|Texts|Locale)\.ts$/
const languageKey = /^[a-z]{2,3}(?:_[a-z0-9]+)*$/i
/** The locale modules of all packages share the runtime of `@ui5-vue/core`. */
const runtime = '@ui5-vue/core/ui5LazyLocaleMap'

function propertyKey(property: AstNode) {
  const key = property.key as AstNode & { name?: string, value?: unknown }
  return property.computed ? undefined : key.name ?? (typeof key.value === 'string' ? key.value : undefined)
}

/** Literals only: objects, arrays, strings, numbers, booleans, null, negative numbers and expression-free templates. */
function isPlainLiteral(node: AstNode): boolean {
  switch (node.type) {
    case 'Literal':
      return true
    case 'TemplateLiteral':
      return (node.expressions as AstNode[]).length === 0
    case 'UnaryExpression':
      return node.operator === '-' && (node.argument as AstNode).type === 'Literal'
    case 'ArrayExpression':
      return (node.elements as Array<AstNode | null>).every(element => element !== null && isPlainLiteral(element))
    case 'ObjectExpression':
      return (node.properties as AstNode[]).every(property => property.type === 'Property' && !property.computed
        && !property.method && !property.shorthand && isPlainLiteral(property.value as AstNode))
    default:
      return false
  }
}

function isLanguageMap(node: AstNode): boolean {
  if (node.type !== 'ObjectExpression')
    return false
  const properties = node.properties as AstNode[]
  if (properties.length < 10 || !properties.every(property => property.type === 'Property' && languageKey.test(propertyKey(property) ?? '')))
    return false
  return properties.some(property => propertyKey(property) === 'en')
    && properties.every(property => ['ObjectExpression', 'ArrayExpression'].includes((property.value as AstNode).type) && isPlainLiteral(property.value as AstNode))
}

function findLanguageMaps(root: AstNode) {
  const maps: AstNode[] = []
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object')
      return
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    const ast = node as AstNode
    if (typeof ast.type !== 'string')
      return
    if (isLanguageMap(ast)) {
      maps.push(ast)
      return
    }
    for (const [key, value] of Object.entries(ast)) {
      if (key !== 'start' && key !== 'end')
        visit(value)
    }
  }
  visit(root)
  return maps
}

export interface Ui5LocaleModuleTransform {
  code: string
  /** The source of each language chunk, by the import id used in `code`. */
  chunks: Map<string, string>
}

/** Rewrites the language maps of one (already transpiled) locale module, or returns undefined when there are none. */
export function transformUi5LocaleModule(code: string, id: string): Ui5LocaleModuleTransform | undefined {
  const { program } = parseSync(id, code, { lang: 'js', sourceType: 'module' }) as unknown as { program: AstNode }
  const maps = findLanguageMaps(program)
  if (!maps.length)
    return undefined
  const chunks = new Map<string, string>()
  let output = code
  // Replace from the end so earlier offsets stay valid.
  for (const [mapIndex, map] of [...maps.entries()].reverse()) {
    const eager: string[] = []
    const loaders: string[] = []
    for (const property of map.properties as AstNode[]) {
      const language = propertyKey(property)!
      const value = property.value as AstNode
      const source = code.slice(value.start, value.end)
      if (language === 'en') {
        eager.push(`${JSON.stringify(language)}: ${source}`)
        continue
      }
      // A virtual sibling module per language (`ui5ButtonMessages.de.ts`): its chunk file and network entry name the language.
      const chunkId = `${id.slice(0, -'.ts'.length)}.${language}${maps.length > 1 ? `.${mapIndex}` : ''}.ts`
      chunks.set(chunkId, `export default ${source}\n`)
      loaders.push(`${JSON.stringify(language)}: () => import(${JSON.stringify(chunkId)})`)
    }
    output = `${output.slice(0, map.start)}__ui5LazyLocaleMap({ ${eager.join(', ')} }, { ${loaders.join(', ')} })${output.slice(map.end)}`
  }
  return { code: `import { createUi5LazyLocaleMap as __ui5LazyLocaleMap } from ${JSON.stringify(runtime)}\n${output}`, chunks }
}

const languageChunk = /\/packages\/(?:core|odata|ui5-vue)\/src\/ui5\w+\.([a-z]{2,3}(?:_[a-z0-9]+)*)(?:\.\d+)?\.ts$/i

/**
 * Code splitting group for `output.codeSplitting.groups`: all texts of one language in one chunk (`ui5-locale-de`), so
 * a page in German loads its language with one request (about 70 KB) instead of one per component, and the build emits
 * one file per language instead of one per module and language.
 */
export const ui5LocaleChunkGroup = {
  name: (id: string) => {
    const language = languageChunk.exec(id)?.[1]
    return language ? `ui5-locale-${language.toLowerCase()}` : null
  },
}

export function ui5LazyLocalesPlugin(): Plugin {
  const chunks = new Map<string, string>()
  return {
    name: 'ui5-lazy-locales',
    apply: 'build',
    resolveId(source) {
      return chunks.has(source) ? source : undefined
    },
    load(id) {
      return chunks.get(id)
    },
    transform(code, id, options) {
      if (options?.ssr || !localeModule.test(id))
        return undefined
      const result = transformUi5LocaleModule(code, id)
      if (!result)
        return undefined
      result.chunks.forEach((source, chunkId) => chunks.set(chunkId, source))
      return { code: result.code, map: null }
    },
  }
}
