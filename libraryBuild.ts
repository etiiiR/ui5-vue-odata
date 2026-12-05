import type { UserConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { ui5LazyLocalesPlugin, ui5LocaleChunkGroup } from './ui5LazyLocalesPlugin.ts'

/** Every module of a package source folder (stories excluded), as `{ 'models/jsonModel': '<abs path>' }`. */
function sourceModules(source: string) {
  const entries: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory())
        walk(file)
      else if (/\.ts$/.test(entry.name) && !/\.(?:stories|d)\.ts$/.test(entry.name))
        entries[path.relative(source, file).replace(/\\/g, '/').replace(/\.ts$/, '')] = file
    }
  }
  walk(source)
  return entries
}

/**
 * Library build of a TypeScript-only package (@ui5-vue/core, @ui5-vue/odata): one ES module per source
 * module, so every `exports` subpath (`@ui5-vue/odata/v4`) exists in dist/. Vue and the other @ui5-vue packages stay
 * external; the generated message and locale modules load their non-English texts on demand, as in the application.
 */
export function ui5VueLibraryBuild(packageDir: string): UserConfig {
  const source = path.join(packageDir, 'src')
  return {
    publicDir: false,
    plugins: [ui5LazyLocalesPlugin()],
    build: {
      lib: { entry: sourceModules(source), formats: ['es'] },
      rollupOptions: {
        external: [/^vue$/, /^@ui5-vue\//],
        output: {
          preserveModules: true,
          preserveModulesRoot: source,
          entryFileNames: '[name].js',
          codeSplitting: { groups: [ui5LocaleChunkGroup] },
        },
      },
      outDir: path.join(packageDir, 'dist'),
      emptyOutDir: true,
      minify: false,
    },
  }
}
