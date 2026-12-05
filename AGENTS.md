# UI5 to Vue 3 Migration

## Goal

Migrate SAPUI5 frontend code to Vue 3 with TypeScript,
preserving existing business logic and backend behavior.

## Architecture

- Vue 3 Composition API
- Always use script setup with TypeScript
- Strict TypeScript, avoid any
- Vue Router for navigation
- Pinia for shared UI state
- Composables for reusable business logic
- Vite for development and building

## Migration

- Analyze existing UI5 implementation before rewriting.
- Preserve behavior, not legacy implementation patterns.
- Prefer incremental, feature-by-feature migration.
- Avoid direct DOM manipulation.
- Keep business logic outside Vue components.
- Never silently remove existing features.

## SAP Integration

- Preserve OData V4 semantics and Odata v2.
- Preserve ETags, batch requests, draft handling,
  CSRF protection, and backend message handling.
- Isolate OData access behind typed services.
- Keep server state distinct from UI state.
- Preserve Fiori Launchpad integration when required.
- Verify compatibility with the project's SAPUI5 version.

## UI5 Interoperability

- Do not treat native sap.ui controls as HTML elements.
- If retaining UI5 controls, implement a lifecycle-aware
  integration layer.
- Avoid unnecessary duplication of UI5 and Vue state.

## Quality

- Run typecheck, lint and relevant tests after changes.
- Add tests for migrated business behavior.
- Prefer small, focused changes.
- Do not add dependencies without justification.
