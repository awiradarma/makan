# Test suite

| Command | What it runs |
|---|---|
| `npm test` | `unit` + `functions` projects (no external services, ~3 s) |
| `npm run test:coverage` | same, with V8 coverage (`coverage/index.html`) |
| `npm run test:rules` | `rules` project against the Firebase **Firestore + Storage emulators** (needs `firebase` CLI + Java 21+; the Firestore emulator jar is downloaded on first use) |
| `npm run test:all` | everything |

Timezone is pinned to `America/Chicago` in [vitest.config.ts](../vitest.config.ts) so date tests are deterministic.

## Layout

- `tests/unit` – React + lib tests (jsdom). Firestore is replaced by the in-memory fake in `tests/helpers/fakeFirestore.ts`
  (queries, merge/dotted updates, increment/serverTimestamp/deleteField sentinels, 500-op batch limit, live `onSnapshot`,
  `__failNext(op)` failure injection).
- `tests/functions` – Cloud Function handlers (`emailWebhook`, `parseReceiptPhoto`, Gemini `parser`) with `firebase-admin`,
  `firebase-functions` and `@google/generative-ai` mocked (`tests/helpers/adminFake.ts`).
- `tests/rules` – `firestore.rules` / `storage.rules` against real emulators.

## Known-defect tests (`it.fails`)

Every confirmed bug has a test that asserts the **correct** behaviour and is wrapped in `it.fails(...)`, grouped under a
`known defects (flip to passing once fixed)` block. They currently pass *because the bug exists*. When you fix a bug the test
starts failing with "Expect test to fail" — just change `it.fails` to `it` to turn it into a regression test.

Not automatable without a code change: the photo-parse failure that leaves the spinner stuck (`it.todo` in `AddOrder.test.tsx`).
