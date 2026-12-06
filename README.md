# @ui5-vue/odata

[![CI](https://github.com/etiiiR/ui5-vue-odata/actions/workflows/ci.yml/badge.svg)](https://github.com/etiiiR/ui5-vue-odata/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Vue 3.5+](https://img.shields.io/badge/vue-3.5%2B-42b883.svg)](https://vuejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](https://www.typescriptlang.org)
[![OData V2 and V4](https://img.shields.io/badge/OData-V2%20%7C%20V4-e9730c.svg)](https://www.odata.org)

**OData V2 and V4 models for Vue 3**, with the semantics UI5 developers know: batch groups, ETags, drafts, CSRF tokens and backend messages. They are exposed as reactive composables, so they work with any Vue UI, not only [`@ui5-vue/components`](https://github.com/etiiiR/ui5-vue-components).

![Request flow: a Vue component binds through useODataList to the OData model, which sends requests to the OData service](docs/images/odata-flow.svg)

## Features

- **Composables:** `useODataList`, `useODataContext`, `useODataProperty` and `useODataMessages` return Vue refs. Reads still in flight are cancelled when the component unmounts.
- **V4 and V2:** `createODataV4Model` and `createODataV2Model` share one binding API.
- **Writes done right:** CSRF token fetch and retry, `If-Match` ETags, `$batch` with `$auto` or named groups, `submitBatch` and `resetChanges`.
- **Drafts:** create, edit, activate and discard, with draft status for list rows.
- **Metadata:** types inferred from `$metadata`, annotations, value helps and filter conditions.
- **Messages:** server messages become field value states (`valueState`, `valueStateText`).

## Installation

The package is not on npm yet. Build it and its peer `@ui5-vue/core` from source (Node.js 22.12+, pnpm 10):

```sh
git clone https://github.com/etiiiR/ui5-vue-core.git
git clone https://github.com/etiiiR/ui5-vue-odata.git
for repo in ui5-vue-core ui5-vue-odata; do
  (cd "$repo" && pnpm install --frozen-lockfile && pnpm build && pnpm pack --pack-destination ../packs)
done

# in your app
npm install vue ./packs/ui5-vue-core-0.1.0.tgz ./packs/ui5-vue-odata-0.1.0.tgz
```

After the npm release: `npm install @ui5-vue/odata @ui5-vue/core vue`.

## Quick start

```vue
<script setup lang="ts">
import { useODataList } from '@ui5-vue/odata'
import { createODataV4Model } from '@ui5-vue/odata/v4'

interface Category { KategorieId: string, Bezeichnung: string, Tiefe: number }

const model = createODataV4Model({ serviceUrl: '/odata/planning/' })
const { rows, loading, error, loadMore } = useODataList<Category>(model, '/Kategorien', {
  $select: ['KategorieId', 'Bezeichnung', 'Tiefe'],
  $orderby: 'Bezeichnung',
  pageSize: 20,
})
</script>

<template>
  <p v-if="loading">
    Loading…
  </p>
  <p v-else-if="error">
    {{ error.message }}
  </p>
  <ul v-else>
    <li v-for="row in rows" :key="row.KategorieId">
      {{ row.Bezeichnung }} (level {{ row.Tiefe }})
    </li>
  </ul>
  <button @click="loadMore()">
    More
  </button>
</template>
```

Create the model once, outside the component or in a store, and share it.

## API at a glance

| Call                                                                        | Returns                                                                                               |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `createODataV4Model({ serviceUrl })` / `createODataV2Model({ serviceUrl })` | The model: metadata, caches, batch queue                                                              |
| `useODataList(model, path, parameters)`                                     | `rows`, `contexts`, `loading`, `error`, `totalCount`, `loadMore()`, `refresh()`, `sort()`, `filter()` |
| `useODataContext(model, path)`                                              | `object`, `context`, `loading`, `error`, `ready`, `refresh()` for one entity                          |
| `useODataProperty(model, context, 'Name')`                                  | A property binding with `value`, `messages`, `valueState`, `valueStateText` and `setValue()`          |
| `model.bindList` / `bindContext` / `bindProperty`                           | The UI5-style binding objects, for code outside components                                            |
| `model.submitBatch(group)` / `resetChanges()`                               | Send or discard queued changes                                                                        |

Filters use the familiar descriptor shape: `{ path, operator, value1, value2 }`, nested with `filters` and `and`.

The full binding reference, including count modes, side effects, retry-after handling and canonical paths, is in the [component guide](https://github.com/etiiiR/ui5-vue-components/blob/main/docs/guide.md#bind-an-odata-service).

## V4 editing modes

Pass `mode` to `useODataDraftEditor` or `useODataDraftSession`. Existing callers default to `'draft'`, which acquires the backend lock on Edit and writes changes to the server draft.

```ts
const editor = useODataDraftEditor(model, activeContext, 'Products', {
  mode: 'local',
  localStorageScope: accountId,
  localLock: { acquireAction: 'ProductsService.AcquireEditLock', releaseAction: 'ProductsService.ReleaseEditLock' },
})
```

In `'local'` mode, Edit opens a local copy of an existing active object. Fields bound through the session write their changes to browser `localStorage`, including fields on existing child rows. Opening Edit again restores those values. Use an account and tenant identifier as the storage scope when they share a browser and service URL. Cancel clears the local changes.

Save calls the configured bound acquire action on the active root, sends PATCH requests directly to the active entities, and calls the release action. Changes to multiple entities share one atomic OData changeset. Local mode never creates, activates, or discards a server draft. It keeps the browser copy if the write fails and attempts to release the lock even when the save is cancelled.

The two actions receive the same client-generated `X-Edit-Lock` token as the PATCH requests. The backend must enforce the lock across conflicting writes, bind it to the authenticated user and object, and make release safe to retry. It should expire abandoned locks and enforce the original ETags where provided. The CAP demo includes a two-minute lock for **Local changes** in its single-process service.

Use `mode: 'collaborative'` to opt in to sharing on a V4 service that exposes a [DraftRoot ShareAction](https://sap.github.io/odata-vocabularies/vocabularies/Common.html#DraftRootType). The app supplies the selected users and their service-defined access roles.

```ts
const editor = useODataDraftEditor(model, context, 'Products', { mode: 'collaborative' })
await editor.edit()
if (editor.session.state.value === 'editing') {
  await editor.share?.({ Users: selectedUsers })
}
```

The service manages participation and authorization. Use your normal context or side-effect refresh flow to load updates from other participants.

## Try it against a real service

The components repository ships a small SAP CAP service with V4 and V2 endpoints, drafts and CSRF handling. Its OData stories use this package:

```sh
cd ui5-vue-components
pnpm cap:install && pnpm storybook
```

![How the packages fit together](docs/images/architecture.svg)

## Development

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test
pnpm build && pnpm check:package
```

The development install uses the `@ui5-vue/core` archive in `vendor/`. The published package declares it as a peer dependency.

## License

Copyright 2026 Etienne Roulet. Licensed under the [Apache License, Version 2.0](LICENSE). [NOTICE](NOTICE) and [THIRDPARTY.md](THIRDPARTY.md) list the third-party material, such as the Apache-2.0 OpenUI5 texts.

### Attribution

If you use this project, please consider crediting **Etienne Roulet** in your README, documentation, or app credits. You can use “UI5 Vue OData by Etienne Roulet.”

## Trademarks

This is an independent open-source project. It is not affiliated with, sponsored by, or endorsed by SAP SE. SAP, SAPUI5, OpenUI5, UI5, SAP Fiori and other SAP product names and logos are trademarks or registered trademarks of SAP SE (or an SAP affiliate company) in Germany and other countries. They are used here only to describe compatibility.
