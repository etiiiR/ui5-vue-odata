import { defineConfig, presetWind3, transformerDirectives, transformerVariantGroup } from 'unocss'

// Utility classes for Storybook pages and samples. The components themselves use the Horizon stylesheets.
export default defineConfig({
  presets: [presetWind3()],
  transformers: [transformerDirectives(), transformerVariantGroup()],
})
