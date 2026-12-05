import { defineConfig } from 'vite'
import { ui5VueLibraryBuild } from './libraryBuild.ts'

export default defineConfig(ui5VueLibraryBuild(import.meta.dirname))
