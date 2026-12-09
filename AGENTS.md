# Athena — Agent Guide

Browser-based LLM chat client: React, Vite, TypeScript, Zustand, MUI, Dexie (IndexedDB). Single package, all source in `src/`. Deployed to https://bonstrom.github.io/athena.

## Before finishing any task

Run `npm run check` and make sure it passes. It runs, in order:

1. `npm run typecheck` — `tsc` over all of `src/`, **including test files**
2. `npm run lint` — ESLint, failing on any warning (`--max-warnings 0`)
3. `npm run format:check` — `prettier --check .`
4. `npm test -- --ci` — the Jest suite

Fix failures in the code. Do not weaken the checks to get a pass: no new `eslint-disable` comments, relaxed rules, `--max-warnings` changes, or skipped tests unless the rule genuinely adds no value in that spot (then explain why in the comment).

## Git

Single-developer repo: commit and push directly to `main` when asked to commit; no feature branches or PRs needed.

## Commands

| Command             | Purpose                                                       |
| ------------------- | ------------------------------------------------------------- |
| `npm install`       | Install dependencies                                          |
| `npm start`         | Dev server on :3000 (runs `prebuild` first)                   |
| `npm run check`     | Typecheck → lint → format check → tests. Run before finishing |
| `npm run typecheck` | Type-check everything, including tests                        |
| `npm test`          | Jest once (`-- --watch` to watch)                             |
| `npm run lint:fix`  | ESLint autofix (see pitfalls)                                 |
| `npm run pretty`    | Prettier write, whole repo                                    |
| `npm run build`     | Production build (type-checks app code only)                  |
| `npm run deploy`    | GitHub Pages deploy (`predeploy` runs tests + build)          |

Single test file: `npm test -- --testPathPatterns="ComponentName"`.

No env vars needed; API keys are entered in the Settings UI and stored obfuscated in localStorage.

## Conventions

- **Types:** no `any` / `as any`. Parse untrusted data (e.g. `JSON.parse`) as `unknown` and narrow with type guards. Explicit function return types (including effect cleanups: `return (): void => …`).
- **Unused parameters:** prefix with `_` (e.g. `(_token: string): void => undefined`), not `void token;`.
- **Formatting:** Prettier (`.prettierrc`: single quotes, width 120, one JSX attribute per line). Formatted files use LF line endings.
- **Lint config:** `eslint.config.mjs` (flat config, `typescript-eslint` `strictTypeChecked`). Some newer preset rules are turned off there pending adoption; enable them one at a time, fixing all hits.
- **State:** Zustand stores in `src/store/`. Cross-store access via `useXxxStore.getState()`; never call hooks outside components.
- **Database:** Dexie schema, migrations and all data types (`Message`, `Topic`, …) live in `src/database/AthenaDb.ts`. Schema changes add a new `version()`; never edit a shipped one. Migrations log failures with a `[migration-error]` prefix and rethrow to abort the upgrade.
- **IDs:** `crypto.randomUUID()`.
- **Security:** sanitize any LLM-produced HTML/SVG/MathML with DOMPurify before rendering. API keys are obfuscated (`src/utils/security.ts`), not encrypted — don't describe them as encrypted.
- **Key entry points:** `src/App.tsx` (routes), `src/services/llmService.ts` (OpenAI- and Anthropic-format calls, streaming, tool loops), `src/store/ChatStore.ts` (messages, forks, built-in tools), `src/types/provider.ts` (built-in providers and models), `src/components/MarkdownWithCode.tsx` (Markdown/KaTeX/Mermaid/SVG rendering).

## Testing

- Jest + jsdom, configured in `package.json`; transforms in `babel.config.cjs`; setup and polyfills in `src/setupTests.ts`.
- ESM-only packages are mapped to manual mocks in `src/__mocks__/` or CJS builds via `moduleNameMapper` in `package.json`. A new ESM dependency may need a mapping.
- **A passing test prints nothing.** No `console.error` / `console.warn` / `console.log` output, stack traces, React `act(...)` warnings or unhandled-rejection messages in the output of a green run. When you see noise from a passing test — one you wrote or one that was already there — silence it as part of your task:
  - First fix the cause: complete the mock, await the pending update, wrap the state change in `act`, or handle the rejection.
  - If the code under test is _meant_ to log (an error path, a migration failure), spy on that console method inside the test, assert the expected call, and restore it: `const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined); … expect(spy).toHaveBeenCalledWith(…); spy.mockRestore();`
  - Never silence globally (a file-level `console.error = jest.fn()`, Jest `--silent`), and never swallow a log you have not asserted on; unexpected output must stay visible. `src/setupTests.ts` has an older list of filtered messages: do not add to it, and when you touch a test that depends on an entry, move the suppression into that test and delete the entry.
  - Check with `npm test -- --ci 2>&1 | grep -B2 -A12 "console\.\(error\|warn\|log\)"`: it should print nothing.
- Use the typed fixtures and helpers exported from `src/testUtils/index.ts` (`createMessage`, `createTopic`, `createUserChatModel`, `renderWithTheme`, `requestBodyText`, …) instead of partial objects with casts.
- Mock return types must be explicit (e.g. `jest.fn((): number[] => …)`). `.github/copilot-instructions.md` has more type-safe mock patterns.

Store mocks:

```ts
// Store whose .getState() is used outside React
jest.mock('../store/ChatStore', () => ({
  useChatStore: Object.assign(jest.fn(), { getState: jest.fn() }),
}));
const mockChat = useChatStore as unknown as MockStoreHookWithGetState<ChatSlice, ChatState>;

// Plain hook
jest.mock('../store/AuthStore', () => ({ useAuthStore: jest.fn() }));
const mockAuth = useAuthStore as unknown as jest.Mock<AuthSelectorState>;
```

Fresh store state per test: `jest.isolateModules(() => { const { useTopicStore } = require('../store/TopicStore'); … })`.

## Known pitfalls

- **`npm run build` does not type-check tests** (`tsconfig.build.json` excludes them). Use `npm run typecheck` / `npm run check`.
- **`eslint --fix` has removed casts that were needed.** After any autofix, run `npm run check` and `npm run build`.
- **`require()` inside `jest.isolateModules`** needs `// eslint-disable-next-line @typescript-eslint/no-require-imports` on each line.
- **`eslint-disable-next-line` and Prettier:** if Prettier splits a statement, the directive can end up above the wrong line. Put it directly above the offending expression.
- **Dexie runs in tests:** mock `athenaDb` or use `jest.isolateModules()` for stores that touch it at import time.
- **Duplicate keys in object literals** (e.g. `createTopic({ id: 'a', …, id: 'b' })`) are type errors, and only the last value is used. Pass each override once.
- **Formatting commits:** `.git-blame-ignore-revs` lists them; add new bulk-format commits there.

## Improvement backlog

- **ISSUE-4..9** — Coverage gaps: `DebateView.tsx`, `backupService.ts`, `ChatStore.ts` (streaming, tool loops, fork switching, summaries), `ProviderStore.ts` (migration edge cases), `MessageBubble.tsx`, `Settings.tsx` (error states, import/restore, balance fetchers).
- **ISSUE-10** — Tell users in the UI that API keys are obfuscated, not encrypted (`src/utils/security.ts`, `src/pages/Settings.tsx`).
