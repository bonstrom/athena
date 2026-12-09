# Audit Bug Fixes

Fix the confirmed bugs from the December 2026 code audit, test-first: each bug gets a Jest test that fails against the current code, then the fix that makes it pass. Cosmetic oddities and repo housekeeping (stray files, unused dependencies, stale docs) are out of scope.

## For Future Agents

As work proceeds: mark checkboxes `- [x]` as items complete; when a phase is done, set its status to `Complete` and write its **Phase Summary** (what was done, key decisions, anything needed to continue with zero context); run the phase's **Verification Plan** and record the result before moving on. When all phases are done, fill in **Final Recap** and **Deployment Plan**.

Read `AGENTS.md` first. Rules for this plan:

- **Test first, every item.** Write the test, run it, and confirm it fails for the reason the item describes (`npm test -- --testPathPatterns="<File>"`). Only then change production code. If a test passes before the fix, the bug is not what the item says: stop, re-read the code, and either correct the test or record in the Phase Summary that the bug could not be reproduced. Do not fix code without a failing test.
- **Line numbers are from commit `e8457e1`** and will drift. Locate code by the quoted identifiers.
- **Use the fixtures in `src/testUtils/index.ts`** and the store-mock patterns in `AGENTS.md`. Put tests in the existing test file for the module.
- **One commit per phase on `main`, no push.** Commit only after `npm run check` passes. The user pushes.
- **No Windows paths.** Work only inside the WSL Linux filesystem; never touch `/mnt/<drive>` or run `.exe` files.
- Phases are independent unless a phase says otherwise; they are ordered by severity.

Decisions already made by the user:

| Question                                       | Decision                                                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Leaving a chat while a reply streams           | The reply keeps streaming in the background and is there on return.                                                                         |
| `ModelsSettings.tsx` / `ProvidersSettings.tsx` | Delete them. Nobody configures custom models; model changes ship with a deploy.                                                             |
| Bugs only custom models can reach              | Fix the thinking-tag parser and the non-streaming tool-call rejection. Leave the alternating-roles filter and wider Anthropic adapter gaps. |
| Deleting a sprite                              | Confirm first, then delete the sprite with its chat topic and messages.                                                                     |
| Analytics after deleting a topic               | Spend is permanent: headline totals keep counting it, matching Trends.                                                                      |
| Commits                                        | One per phase, not pushed.                                                                                                                  |

## Phase 1: Data loss

Status: Complete

- [x] **Stop during Regenerate keeps the original question.** `stopSending` in `src/store/ChatStore.ts` (~1668-1712) deletes both ids in `currentRequestMessageIds`; on a retry `userMessageId` is the pre-existing user row. Test (`ChatStore.test.ts`): topic with U1 and A1, start `regenerateResponse`, call `stopSending`; expect U1 and A1 still in the DB mock and in `messagesByTopic`, only the new placeholder deleted, and U1's `activeResponseId` back on A1. Fix: record on the request whether the user row was created by it, and delete only rows the request created.
- [x] **Leaving a chat no longer stops the request.** `src/pages/ChatView.tsx` (~67-73) calls `stopSending()` in the effect cleanup. Test (`ChatView.test.tsx`): render with `sending: true`, change `topicId`, expect `stopSending` not called. Fix: remove the call from the cleanup (keep `cancelled = true`).
- [x] **A background request finishes into its own topic.** With the request no longer stopped, every write in `sendMessageStream` must target the request's topic, not `currentTopicId`. Test (`ChatStore.test.ts`): start a stream in topic A, set `currentTopicId` to B (via `fetchMessages`), complete the stream; expect the final assistant content in `messagesByTopic[A]`, nothing added to B. Add the same test for the failure path (`failed: true` on the user row, placeholder marked deleted, ~1623-1626) and the image/music paths (~1008, 1021, 1084, 1097). Fix: give `updateMessage` an explicit topic id (or look the topic up from the message) in those paths.
- [x] **Composer state while another topic's request runs.** `sending` is global, so only one request runs at a time. Test (`Composer.test.tsx`): `sending: true` with `streaming.topicId` different from the open topic; expect the send button disabled with a label saying another chat is still replying, and no Stop button that would cancel the other topic's request. Fix in `Composer.tsx`.
- [x] **Curator: generating a part never saves an empty part list.** `generatePartContent` in `src/components/CuratorView.tsx` (~852-869) reads `getPartsForCycle(cycleId)` after the LLM call; `loadCyclesForTopic` in `src/store/CuratorStore.ts` (~83) has replaced `days` with another topic's rows by then, so `saveCourseParts(cycleId, [])` deletes the course. Test (`CuratorView.test.tsx` or a new `CuratorStore.test.ts`): start a generation for cycle A, call `loadCyclesForTopic(B)`, resolve the LLM call; expect cycle A's `learningDays` rows unchanged apart from the generated part. Fix: add a store action that updates one part by `cycleId` + `dayNumber` inside a Dexie transaction, reading the current rows from the DB rather than from store state, and keeping each row's `id`; use it from `generatePartContent`. Make `saveCourseParts` refuse an empty list.
- [x] **Backups from an older schema version restore.** `replaceDatabaseFromBackup` in `src/services/backupService.ts` (~116-124) rejects any `databaseVersion` that differs from the live one. Test (`backupRestore.integration.test.ts`, fake-indexeddb): export at the current version, rewrite `databaseVersion` in the file to the previous version (with that version's shape for any table that changed), restore; expect success and upgraded rows. Second test: a backup with a higher version than the live DB is rejected with a message telling the user to update the app, and live data is untouched. Fix: let `AthenaDatabase` take an optional database name in its constructor; after `importDB` into the staging name, close it and reopen the staging database with `new AthenaDatabase(stagingName)` so the normal `version()` upgrades run, then read the staged rows. Update the existing test that expects "Database version differs" (`backupService.test.ts` ~632).
- [x] **Merge accepts older backups the same way.** `mergeBackup` (~325) calls `importInto` without `acceptVersionDiff`. Test: merge an older-version backup; expect rows present and upgraded. Fix: route merge through the same staging-and-upgrade step, then `bulkPut` into the live tables in one transaction.
- [x] **Cheap checks before the expensive export.** Restore runs a full `exportDB` safety backup before the version check (~234 vs ~252), and merge downloads a pre-import backup before a merge that then fails. Test: a too-new backup triggers neither `exportDB` nor `triggerDownload`. Fix: validate version first.

### Verification Plan

- `npm test -- --testPathPatterns="ChatStore|ChatView|Composer|Curator|backup"` passes.
- `npm run check` passes.
- `git stash` the production changes only (keep tests) and confirm each new test fails; restore. Record the count of new tests in the Phase Summary.

### Phase Summary

Commits `1293d52` (chat and backup items) and `9816326` (the curator item, done with the Phase 5 curator work). Every item had a failing test first except one, noted below.

- **Stop during Regenerate.** `currentRequestMessageIds` carries `reusedUserMessage` (the question's previous `activeResponseId` and `failed`) on a retry. `stopSending` deletes only the new placeholder, restores those fields and returns `null` so the composer is not refilled with a question that is still in the chat. The same restore runs when the stop lands while the placeholder is being written.
- **Leaving a chat.** `ChatView` no longer calls `stopSending` in its cleanup. `updateMessage` / `updateMessageStateOnly` take an optional `topicId`, used by the failure and image/music paths so a background request writes into its own topic. The success path already did this: its test passed before any change and is kept as a regression guard.
- **Composer.** `busyElsewhere` is derived from `currentRequestTopicId` (falling back to `streaming.topicId`, which is unset for image/music requests). The send button is disabled and labelled "Another chat is still replying"; the text field stays editable so a draft can be typed.
- **Backups.** `AthenaDatabase` is exported and takes an optional name. An older backup is imported into a staging database, reopened with `new AthenaDatabase(stagingName)` so the real upgrades run, then read; same-version backups are read straight from the staging import. Merge uses the same staging step and one `bulkPut` transaction. A backup from a newer app is rejected before any export or download with an "update the app" message. The staging database is deleted on every path, including a failed import.
- **Curator.** New store action `updateCoursePart(cycleId, dayNumber, patch)` reads the row from the DB in a transaction and keeps its id; `generatePartContent` uses it. `saveCourseParts` throws on an empty list.
- **Left as is:** the BAK-01 test in `backupService.test.ts` still expects "Database version differs". It exercises the mock-only fallback path, where that behaviour still exists.
- **Known gaps, not in scope:** a regenerate that fails (rather than is stopped) still leaves the question's `activeResponseId` on the deleted placeholder. Opening another chat resets the global `webSearchEnabled` / `autoReadEnabled` flags, so auto-read does not fire for a reply that finishes in the background.
- Verification: full check green after each merge (84 suites, 1526 tests after the curator commit). The "stash production code and re-run" pass was done by the curator/debate agent (38 tests failed with production code reverted) but not as a separate pass for the chat and backup items; each of those failures was observed before its fix. Nothing was run in a browser.

## Phase 2: Forks and topic state

Status: Complete

- [x] **Forking reloads the message list.** `forkTopic` in `src/store/TopicStore.ts` (~638) relies on a `ChatView` effect that was removed; `handleFork` in `src/components/MessageBubble.tsx` (~393) never calls `fetchMessages`. Test (`TopicStore.test.ts`): U1 A1 U2 A2, fork at A1; expect `messagesByTopic[topicId]` to contain only rows with the new `forkId` (copies of U1, A1). Fix: after the fork transaction, call `useChatStore.getState().fetchMessages(topicId, newForkId)`; correct the stale comment.
- [x] **Preload respects the active fork.** `preloadTopics` in `ChatStore.ts` (~349) caches all forks; the cached fast path in `fetchMessages` (~541) serves them. Test (`ChatStore.test.ts`): topic with `activeForkId: 'f1'` and rows in `main` and `f1`; after `preloadTopics`, then `fetchMessages(topicId)`, expect only `f1` rows. Fix: filter preload by each topic's `activeForkId` (default `'main'`).
- [x] **`refreshTopicMessages` reads the fork from the DB when the topic list is not loaded** (~577), matching what `e8457e1` did for `fetchMessages`. Test first.
- [x] **Regenerate finds the question by `parentMessageId`.** `regenerateResponse` (~1651) picks the nearest preceding user row by array position. Test: U1 A1 U2 A2 plus A1′ (child of U1, created last); regenerate A1′; expect the request to carry U1's content and U1's `activeResponseId` to change, U2 untouched. Fix: look up `messages.find((m) => m.id === assistant.parentMessageId)`, falling back to the positional lookup only when `parentMessageId` is missing.
- [x] **Context order follows the conversation, not creation time, for regenerated answers.** `getTopicContext` in `TopicStore.ts` (~240-289, ~319) walks by `created`, so a regenerated answer to U1 is emitted after A2. Test: same fixture; expect the order U1, A1′, U2, A2. Fix: emit each user row followed by its active response.
- [x] **A late `fetchMessages` does not hijack `currentTopicId`.** (~555-573.) Test: start `fetchMessages('A')` with a deferred DB promise, run `fetchMessages('B')` on a cached topic, resolve A; expect `currentTopicId === 'B'` and `selectedModel` unchanged by A, while A's rows are still cached. Fix: a module-level request counter; only the latest call sets `currentTopicId`, `selectedModel` and the per-view flags.
- [x] **`currentTopicId` is cleared on Home.** `Composer.tsx` (~204, ~1086-1103, ~1137-1181, ~1639-1651) applies prompt selection, context limit, Inspect and Scratchpad to the last-opened topic. Test (`Home.test.tsx` / `Composer.test.tsx`): open topic A, render Home, tick a predefined prompt; expect `updateTopicPromptSelection` not called for A, and the selection applied to the topic created on send. Fix: add `clearCurrentTopic` to the chat store, call it from `Home`; hold the Home composer's selections in local state and pass them to `createTopic`.
- [x] **Reply suggestions are discarded if the topic changed.** (~1602.) Test: finish a reply in A, switch to B before the suggestion call resolves; expect `pendingSuggestions` empty. Fix: compare the request's topic with `currentTopicId` before setting.
- [x] **Pinning from "Edit Context" on a non-current topic updates that topic's cache.** `updateMessageContext` (~594-605) patches `messagesByTopic[currentTopicId]`. Test first; fix by keying on the message's `topicId`.

### Verification Plan

- `npm test -- --testPathPatterns="ChatStore|TopicStore|Composer|Home|MessageBubble"` passes.
- `npm run check` passes.
- Confirm each new test fails without the production change, as in Phase 1.

### Phase Summary

Commit on `main`: "Fix fork loading, regenerate targeting, and stale topic state". All 9 items had a failing test first (24 new tests failed with production code reverted; 8 more are controls).

- **Fork reload.** `forkTopic` calls `useChatStore.getState().fetchMessages(topicId, newForkId)` after the transaction. `TopicStore.ts` now imports `ChatStore` (a circular import; both sides use the other only inside functions, and `npm run build` succeeds). The test asserts the call, since `ChatStore` is mocked in that file; there is no end-to-end test across both real stores.
- **Preload and cache.** `preloadTopics` filters by the topic's active fork. The cached fast path in `fetchMessages` is used only when every cached row is on the active fork. A shared `findTopic` helper (topic list, then DB) serves fetch, refresh and preload.
- **Regenerate** looks up the question by `parentMessageId`. If the parent is set but not in the cached list it does nothing, rather than guessing by position.
- **Context order.** `getTopicContext` moves an active answer that was created after a later turn to just before the next user turn following its question; nothing else changes order. All existing `CTX-` tests pass.
- **Late loads.** A module-level `topicOpenRequest` counter: only the latest `fetchMessages` call sets `currentTopicId`, the model and the per-view flags; a stale call still caches its rows. The saved per-topic model is now applied after the DB read.
- **Home.** `clearCurrentTopic` (also clears pending suggestions) is called by Home on mount. With no topic open, the composer holds prompt selection and context limit locally and passes them as a third `onSend` argument; Home forwards them to `createTopic('topic', settings)`.
- **Suggestions** and their loading flag are set only when the request's topic is the open one.
- **`updateMessageContext`** patches whichever cached list contains the message.
- **Known gap:** if the reload after a fork fails, the user sees "Failed to fork topic" although the fork was written.
- Verification: full check green after merge (84 suites, 1687 tests); `npm run build` succeeds. One conflict in `Home.test.tsx` with the Phase 4 commit was resolved by keeping both new test blocks. Nothing was run in a browser.

## Phase 3: LLM requests

Status: Complete

- [x] **Context budget never collapses.** `buildPayload` in `src/services/llmService.ts` (~1012-1017): `min(userBudget, 0.9 × contextWindow) − reservedCompletionTokens`, floored at 1. Tests (`llmService.test.ts`): (a) `maxContextTokens = 4000`, default model, a 3,000-token history is sent untrimmed apart from what exceeds the budget; (b) model with `maxTokensOverride: 32768` at `maxContextTokens = 16000` keeps more than two messages. Fix: extract `computePromptTokenBudget(model, userBudget)` where the reserve is capped at half of `min(userBudget, 0.9 × contextWindow)`; use it in `buildPayload` and in `src/components/TopicContextDialog.tsx` (~63), which duplicates the formula.
- [x] **Trimming never removes the current question.** (~1020-1040, `findOldestRemovableUnit` ~958-982.) Test: `[system, assistant, user, assistant(tool_calls), tool]` over budget, for both OpenAI and Anthropic formats; expect the `user` message still present and the request not starting with a tool call. Fix: treat the most recent user message as unremovable; after it, only whole assistant-plus-tool groups other than the last may be removed.
- [x] **Token estimate counts tool content.** `src/services/estimateTokens.ts` (~19-27) counts only `text` parts. Test (`estimateTokens.test.ts`): a message with an Anthropic `tool_result` block and one with OpenAI `tool_calls` arguments each count above zero. Fix: include `tool_result` content, `tool_use` input and `tool_calls` arguments.
- [x] **Thinking-tag parser keeps partial tags and switches tags.** `ThinkTagStreamSplitter` (~1271-1350). Export the class for tests. Tests: chunks `['if (a <', ' b) {']` → content `if (a < b) {`; `['<think>abc</think>hello']` → reasoning `abc`, content `hello`; `['<think>a', 'bc</th', 'ink>hello']` → reasoning `abc`, content `hello`. Fix: in `handleToken`, take the buffer into a local and clear it before calling `processChunk`; compute `tag` inside the loop.
- [x] **Non-streaming replies with tool calls are accepted.** `parseResponse` (~500-515) throws on `content: null`. Test: a response with `content: null` and one `tool_calls` entry parses to empty content plus the tool call; a response without `usage` parses with zero token counts. Fix: reject only when both content and tool calls are absent; default missing usage to zeros.
- [x] **Selected-model migration keeps Terra users on Terra.** `src/store/ProviderStore.ts` (~155): `builtin-gpt-5-6-terra` migrates to `builtin-gpt-6-1-sol`. Test (`ProviderStore.test.ts`): stored `builtin-gpt-5-6-terra` becomes `builtin-gpt-6-1-terra`. Fix the mapping. Users already migrated cannot be told apart from Sol users and are left alone.
- [x] **Summary warnings show their text.** `ChatStore.ts` (~1868, ~1910) call `addNotification(text, 'warning')`, putting the severity in the message slot. Test: expect `addNotification` called with `(text, undefined, 'warning')`. Fix both calls.
- [x] **Thinking toggle reflects the store.** `Composer.tsx` (~815) reads `useChatStore.getState().thinkingMode` during render. Test (`Composer.test.tsx`): click "Off", expect the Off button to have `aria-pressed="true"`. Fix: subscribe with `useChatStore((s) => s.thinkingMode)`.
- [x] **Thinking and effort fields are only sent to models that support them.** `buildPayload` (~1045-1093) sends the global `thinkingMode` / `reasoningEffort` regardless of `supportsThinking`. Test: a model with `supportsThinking: false` and store `thinkingMode: 'disabled'`, `reasoningEffort: 'high'` produces a payload with neither field. Fix: gate on `supportsThinking` and on the model's effort list.
- [x] **Debate custom instructions are sent once.** `src/store/DebateStore.ts` (~197-220) puts them in the system message and `buildPayload` prepends them again. Test (`DebateStore.test.ts`): the phase-1 request body contains the instructions text once (`requestBodyText`). Fix: pass `includeCustomInstructions: false` as the consensus call already does.
- [x] **`forceTemperature` removed (resolved; was an open question).** History shows the field was superseded on purpose: commit `9a8c3d9` ("kimi web search temp fix") set `supportsTemperature: false` on the Kimi models because the Moonshot API rejects a custom temperature, which stopped the forced value from being sent. Since then the field only hid the composer's temperature presets. Sending it again would have reintroduced the rejection, so the field is deleted and `supportsTemperature` is the single switch: when false, no `temperature` is sent and the composer hides the presets. Requests to every built-in model are byte-for-byte unchanged. Visible change: the GPT-6 models, which used to show the presets greyed out with "(Not supported)", now hide them like Kimi. A load-time migration strips the stale field from stored models. Tests written first: `Composer.test.tsx` "hides the temperature selection UI when the model does not accept a temperature" (failed: presets rendered with "(Not supported)") and `ProviderStore.test.ts` "drops the retired forceTemperature field from stored models" (failed: field still present). `llmService.test.ts` "temperature resolution" now asserts no `temperature` key for such models and the requested value otherwise.

### Verification Plan

- `npm test -- --testPathPatterns="llmService|estimateTokens|ProviderStore|DebateStore|Composer|TopicContextDialog"` passes.
- `npm run check` passes.
- Confirm each new test fails without the production change.

### Phase Summary

Commits `e4acd95` (nine items), `1f72147` (debate instructions) and `0b73413` (`forceTemperature`). Every item had a failing test first.

- **Budget.** `computePromptTokenBudget(model, userBudget)` in `llmService.ts`: the reply reserve is `min(maxTokensOverride ?? 4096, half of min(userBudget, 0.9 × contextWindow))`. Used by `buildPayload` and `TopicContextDialog.tsx`. A test checks every built-in at every context size offered in Settings gets at least 1,000 prompt tokens.
- **Trimming.** `findOldestRemovableUnit` never offers the most recent real user message (Anthropic `tool_result` messages do not count as user). After it, only a whole assistant-plus-results round that has a later round may be dropped. Tested for both message formats.
- **Token estimate** counts `tool_result` content, `tool_use` input and `tool_calls` name and arguments, in the count and the cache key. Side effect: the fallback usage estimate for providers that send no usage is higher for tool-heavy turns.
- **`ThinkTagStreamSplitter`** is exported; the buffer is taken before `processChunk`, and the active tag is resolved inside the loop.
- **Non-streaming tool calls.** `parseResponse` rejects only when there is neither content nor tool calls; content becomes `''`; missing usage gives zeros.
- **Terra migration**, **summary warnings**, **thinking toggle subscription**: as planned.
- **Thinking and effort gating.** The global `thinkingMode` / `reasoningEffort` are ignored unless the model has `supportsThinking`. Gated on that flag only, not on the effort list, because DeepSeek V4 and Kimi 2.x support thinking without a list. A model's own `thinkingToggle` / `reasoningEffort` are still sent. Request bodies were compared before and after for every built-in: the eleven thinking models are byte-identical; the six non-thinking ones (Kimi v1 8k, Mistral Large, Mistral Medium 3.5, ZAI GLM 5.2, MiniMax M2.7, MiniMax M3) differ only after the user has used the Thinking or Effort controls on another model in the same session, in which case they no longer receive `thinking` and `reasoning_effort` / `output_config.effort`.
- **Existing tests changed:** two `_runSummarize` assertions that pinned the buggy call shape; `CTX-04` in `TopicContextDialog.test.tsx` now expects 1 dropped turn instead of 2 because the budget at 6,000 context rose from 1,904 to 3,000.
- **Known gap:** the context dialog's drop preview shares the budget but still uses its own "oldest first, keep 2" loop.
- Verification: full check green after merge (84 suites, 1654 tests). Nothing was checked against a live provider.

## Phase 4: Rendering, search and settings

Status: Complete

- [x] **Mermaid diagrams keep their styling.** `sanitizeSvg` in `src/components/MarkdownWithCode.tsx` (`FORBID_TAGS: ['style']` ~327, `removeExternalResources` ~445) strips the `<style>` Mermaid emits; the tests mock Mermaid, so capture a real fixture: render a small flowchart with the real `mermaid` package in a scratch Node script, save the SVG string under `src/testUtils/`. Test (`MarkdownWithCode.test.tsx`): with the mock returning that fixture, the rendered container still has a `<style>` whose rules are all prefixed with the diagram's `#mermaid-…` id, and contains no `@import` or `url(`. Keep the existing REN-01 tests green: a `<style>` in a plain ` ```svg ` fence is still removed. Fix: a Mermaid-only sanitise path that keeps `<style>` after dropping every rule not scoped to the diagram id and every `@import` / `url(`.
- [x] **Inline `style` cannot overlay the app.** The `style` attribute is allowed with only `url(` filtered (~329-390). Test: an SVG with `style="position:fixed;z-index:99999;…"` renders without `position` or `z-index`. Fix: drop `position`, `z-index`, `inset`/`top`/`left`/`right`/`bottom` declarations from inline styles.
- [x] **Saving the name does not reset instruction drafts.** `src/pages/Settings.tsx` (~177-181): one effect resets three inputs when any stored value changes. Test (`Settings.test.tsx`): type in Custom Instructions, change the name and blur, expect the draft text still present. Fix: one effect per field.
- [x] **Search finds new content.** `src/components/GlobalSearch.tsx` (~106-108, ~142-167, ~181-227, ~255-293) builds Fuse indexes once per mode and never clears them. Test (`GlobalSearch.test.tsx`): search, add a topic and a message to the mocked stores, search again, expect the new ones in the results and a deleted topic gone. Fix: clear the cached indexes when the topic list changes or the search box gains focus.
- [x] **Clicking a message hit in another chat scrolls to it.** `GlobalSearch.tsx` (~472-478) sets `highlightedMessageId`, then the still-mounted old `MessageList` (~335-352) clears it. Test (`MessageList.test.tsx`): `highlightedMessageId` not in the current list is left set; after the list changes to one containing it, it scrolls and then clears. Fix: store the target as `{ topicId, messageId }` and let a list clear it only when the topic matches.
- [x] **Debate hits are not duplicated in "All" mode.** (~340-363, ~425-436.) Test: one debate message matching the query yields one result and no duplicate React key warning. Fix: dedupe by message id.
- [x] **Tab leaves the search box.** (~484-489.) Test: Tab keydown is not default-prevented. Fix: move mode cycling to another key (e.g. Alt+ArrowDown) or drop it; keep the mode buttons.
- [x] **Trends controls stay when the range is empty.** `src/components/Analytics.tsx` (~1060): controls are inside `{trends.length > 0 && (`. Test (`Analytics.test.tsx`): with `computeTrendsRange` returning `[]`, the Range select is still rendered with an empty-state message. Fix: gate only the chart and table. Remove the redundant `void loadStats()` in the Days `onChange` (~1098-1101), which loads with the old value.
- [x] **Trends cost chart uses the display currency.** (~1151 vs ~1198.) Test: with currency SEK, the chart series equals the converted values. Fix: convert in the series and label the axis.
- [x] **Tool-usage chart counts real failures.** (~1293) reconstructs failures from a rounded percentage. Test: 1000 calls, 3 failures → 3 failed. Fix: expose `failureCount` from `analyticsService.ts` (~703) and use it.
- [x] **Rename shows the current name.** `src/components/TopicListItem.tsx` (~57): `useState(topic.name)` is never resynced. Test (`TopicListItem.test.tsx`): rerender with a new name, open Rename, expect the new name; saving an empty name is rejected. Fix: set `editedName` when entering edit mode; trim and reject empty.
- [x] **Enter during IME composition does not send a debate message.** `src/components/DebateComposer.tsx` (~27-32). Test (`DebateComposer.test.tsx`): keydown Enter with `isComposing: true` does not call send. Fix: add the check `Composer.tsx` (~522) already has; same in the fork rename field (`ForkTabs.tsx` ~344).
- [x] **Turning internal backup off does not turn external on.** `Settings.tsx` (~212-218, ~346-361). Test: with a stored handle and mode `internal`, disabling leaves mode `none`. Fix: run the handle-adoption check once on mount only, or clear the handle when leaving external mode.
- [x] **Home's recent list hides sprite chats.** `src/components/ChatWelcome.tsx` (~22) vs the filter in `TopicList.tsx` (~123-128). Test first; share one filter helper.
- [x] **Price ranges are not rendered as maths.** `preprocessMarkdown` in `MarkdownWithCode.tsx` (~597-645). Tests (`MarkdownWithCode.preprocess.test.tsx`): `It costs $5-$10 per month.` and `from $3M to $5M ($2M increase)` come out with every `$` escaped; `array\[0\] and \[1\]` is left as text; `\[x\]` inside a table cell does not split the row. Existing maths tests in `MarkdownWithCode.math.test.tsx` must stay green. Fix: tighten the "valid inline math" pattern so a `$` followed by a digit and closed by a `$` followed by a digit is treated as currency; only convert `\[…\]` to display maths when it stands on its own line.

### Verification Plan

- `npm test -- --testPathPatterns="MarkdownWithCode|Settings|GlobalSearch|MessageList|Analytics|TopicListItem|DebateComposer|ChatWelcome"` passes.
- `npm run check` passes.
- Confirm each new test fails without the production change.
- `npm run build` succeeds (this phase touches rendering imports).

### Phase Summary

Commit `ae9f15c`. All 15 items had a failing test first.

- **Mermaid.** `sanitizeSvg(svg, id)` rebuilds a stylesheet for Mermaid output only, from validated pieces: rules whose every selector starts with `#<diagram id>`, and `@keyframes` renamed to `<id>-<name>`. Everything else is dropped (other at-rules, `url(` and similar, escapes, comments, positioning). The fixture `src/testUtils/mermaidFlowchart.svg` was rendered by the real `mermaid` package under jsdom with only text measurement stubbed. Ten diagram types in both themes were run through it in a throwaway test; the only rules lost were five dark-theme `[data-look="neo"]` rules using `stroke:url(#…-gradient)`. Mindmap needs canvas and is untested. The `REN-…` tests are unchanged.
- **Inline styles** lose `position`, `z-index`, `top/right/bottom/left` and `inset*`; a style with a backslash escape is removed whole.
- **Settings:** one effect per draft field. Backup handle adoption runs once per mount, and disabling internal backup clears the stored handle (which also clears the stored last-backup time).
- **Search:** indexes are cleared when the box gains focus and when the query is emptied (not on topic-list change, which would miss new messages). The highlight target is `{ topicId, messageId }` (`highlightedMessage` / `setHighlightedMessage` in `ChatStore`), and a list acts on it only when it is showing that topic. Debate hits are deduplicated in All mode. Tab is no longer intercepted.
- **Analytics UI:** Trends controls always render; the cost series is converted with `convertFromUsd` and labelled with the currency; `ToolUsageRow.failureCount` feeds the tool chart.
- **Rename**, **IME Enter** (debate composer and fork rename), **sprite chats hidden on Home** (`src/utils/spriteChats.ts`, shared with `TopicList`): as planned.
- **Prices and brackets.** A `$…$` span that opens on `$<digit>` and whose closing `$` is followed by a digit is two prices. `\[…\]` on its own line is display maths; mid-line it converts only when not preceded by a word character and the content has LaTeX syntax (`\`, `^`, `=`, `{`, `}`); inside a table row it becomes inline maths so the row is not split. This differs from the plan's "own line only", which would have broken an existing test.
- **Known gaps:** content arriving while the search box stays focused mid-query is not found until the query is cleared or the box refocused. `$5 or 10$?` is still read as maths.
- Verification: full check green after merge (84 suites, 1583 tests at that point); `npm run build` succeeded in the agent's worktree. Nothing was run in a browser, so Mermaid's appearance is unconfirmed.

## Phase 5: Debate, curator, checklist, pixel

Status: Complete

Debate (`src/store/DebateStore.ts`, tests in `DebateStore.test.ts`):

- [x] **One side failing aborts the other.** (~196-225, ~530-543.) Test: side A rejects while B is pending; expect `controller.abort()` called and no `streamingContentB` updates after the rejection. Fix: abort in the `catch`; clear `streamingContentA/B/Consensus` in the round's `finally`.
- [x] **A reload does not block the debate for 30 minutes.** (~42-58.) Test: an unexpired lease written by a different session id is taken over when its heartbeat is older than a short window (e.g. 30 s); a lease with a fresh heartbeat still blocks. Fix: store a per-tab owner id and a heartbeat refreshed during the round; set `debateSending` before awaiting the lease so a double-submit is ignored rather than reported as another tab.
- [x] **Debate progress is per topic.** (~21-31, ~174; `src/components/DebateView.tsx` ~159-169.) Test (`DebateView.test.tsx`): a round running for topic X shows no banner, live columns or Stop button on topic Y. Fix: store the running topic id and compare in the view.
- [x] **Deleting a topic stops its debate.** Test: delete the topic mid-round; expect the abort and no `messages.add` for that topic afterwards. Fix: abort from `deleteTopicsFromDb`'s caller and check the topic still exists before each phase's insert.
- [x] **Debate columns stop force-scrolling when the reader has scrolled up.** `DebateView.tsx` (~47-53). Test: with the column scrolled away from the bottom, a streaming update does not call `scrollIntoView`. Fix: only follow when already near the bottom.

Curator (`src/components/CuratorView.tsx`, `src/store/CuratorStore.ts`):

- [x] **Part ids are stable across saves.** `saveCourseParts` (~144-145) assigns a new id to every part on every save. Test: save, then save again with one part changed; ids unchanged. Fix: reuse the existing row id per `dayNumber` (the single-part update from Phase 1 already does; apply the same to `saveCourseParts`).
- [x] **"Generate, then complete" completes the right part only on success.** (~1348-1365.) Test: generation succeeds → that part is completed; generation fails → it is not completed and the cycle phase is not set to `completed`. Fix: have `generatePartContent` return whether it saved, and complete by `cycleId` + `dayNumber`.
- [x] **A part is never generated twice at once.** (~874-882, ~1358-1363, ~1379-1383.) Test: Continue while the silent prefetch of the same part is pending triggers one LLM call. Fix: an in-flight map keyed by `cycleId:dayNumber` whose promise the second caller awaits.
- [x] **Single-card regenerate is cancellable and batch-safe.** (~1137, ~1168-1171.) Test: regenerate card 2, then "Regenerate all" before it resolves; the old response does not land in the new batch. Fix: register the controller in `suggestionAbortRefs` and tag requests with a batch id.
- [x] **The outline survives a reload.** (~1327-1341, ~781.) Test: with `outlineRef` empty and the outline JSON present in the topic's messages, the next part prompt contains the original answer spine and question. Fix: rebuild the outline from the stored outline message before falling back to titles.
- [x] **`loadCyclesForTopic` ignores stale loads.** (`CuratorStore.ts` ~52-88.) Test: load A (deferred) then B; A resolving last leaves B's data. Fix: request counter.
- [x] **Deleting a topic deletes its curator rows.** `deleteTopicsFromDb` in `TopicStore.ts` (~33-60) leaves `learningCycles` / `learningDays`. Test first; add both tables to the transaction.

Checklist (`src/store/ChecklistStore.ts`, tests in `ChecklistStore.test.ts` / `ChecklistView.test.tsx`):

- [x] **Generating and editing are per topic.** (~1192, ~1226, ~1464-1480, ~759-770; `ChecklistView.tsx` ~560-562, ~786.) Tests: with an edit running for topic A, the view for B is interactive and shows none of A's stream, tool log or "Last edit"; a generation that finishes after switching away still saves into its own topic. Fix: store the owning topic id beside `generating` / `editing`, compare in the view, reset `lastEditSummary` / `toolLog` / `lastToolLog` in `loadChecklist`, and persist a generation result to its topic even when it is not active.
- [x] **An edit aborted by navigation records an outcome.** (~1480.) Test: the history ends with a terminal entry stating how many changes were applied. Fix: write the same entry the stopped path writes.
- [x] **Empty or one-character ids do not resolve.** `resolveById` (~69-74) and its unguarded callers (~460, ~569, ~607, ~677). Test: `delete_checklist_items {"itemIds": [""]}` on a one-item tab deletes nothing and returns an error. Fix: require the full id or a prefix of at least `SHORTENED_ID_LENGTH`.
- [x] **A later success does not hide an earlier tool failure.** (~1412-1417.) Test: one failing and one succeeding `update_checklist_item` still yields the "Some checklist changes failed" warning. Fix: track failures per call, not per tool name; do not count "Tool not implemented." as success.
- [x] **The warning icon is not driven by the text "Error:".** `src/components/ChecklistComposer.tsx` (~49). Test: a task titled "Handle Error: timeout" with a successful edit shows no warning. Fix: a boolean from the store.

Pixel (`src/store/PixelStore.ts`, `src/pages/PixelArt.tsx`, `src/components/PixelCanvas.tsx`, `src/pixel/*`):

- [x] **Deleting a sprite asks first and removes its chat.** (`PixelStore.ts` ~164-179, `PixelArt.tsx` ~1115-1117.) Tests: clicking delete opens `ConfirmDialog` and deletes nothing until confirmed; `deleteDocument` deletes the `chatTopicId` topic and its messages, and removes the document from state before the awaited DB delete so a concurrent `persist()` cannot re-add it.
- [x] **The eraser works with an empty active palette.** `PixelCanvas.tsx` (~197): `if (!canPaint) return;` precedes the eraser branch. Test first; move the guard so it applies only to tools that need a colour.
- [x] **No-op edits do not create undo steps.** `src/pixel/ops.ts` (~634), `PixelStore.ts` (~422-431). Test (`ops.test.ts`, `PixelStore.test.ts`): a fill on a pixel already that colour leaves `revision` and the undo stack unchanged. Fix: compare pixels before bumping.
- [x] **An exact sprite name beats an id prefix.** `src/services/pixelTools.ts` (~209-213). Test (`pixelTools.test.ts`): sprite named `a` plus another whose id starts with `a` → `documentId: "a"` resolves to the named sprite. Fix: order is exact id, exact name, then prefix.
- [x] **`.gpl` export writes the real column count.** `src/pixel/palette.ts` (~234). Test: export a 16-column palette and re-import → 16 columns.

### Verification Plan

- `npm test -- --testPathPatterns="Debate|Curator|Checklist|Pixel|pixel|ops|TopicStore"` passes.
- `npm run check` passes.
- Confirm each new test fails without the production change.

### Phase Summary

Commits `9d8ffcd` (checklist, pixel) and `9816326` (debate, curator). All 22 items had a failing test first.

Debate:

- Each phase has its own abort controller chained to the round's; a failure aborts the other side and late tokens are ignored. The round's `finally` clears streaming text, but only if it still owns the controller.
- The lease carries `heartbeatAt`, refreshed every 10 s. A lease is live only if its heartbeat is under 75 s old (not 30 s: browsers throttle background-tab timers to about one per minute). Leases without a heartbeat, left by the previous version, count as stale. `heartbeatAt` is a local type extension in `DebateStore.ts`, not on `OperationLease`; it is not indexed, so no schema version was needed.
- `debateTopicId` records the running round's topic; `DebateView` is idle unless it matches. Starting a debate while another topic's round runs shows a notification.
- `TopicStore` exports `onTopicsDeleted(listener)`; `DebateStore` subscribes when the first round starts and stops the round. Every debate insert checks in a transaction that the topic still exists.
- Columns follow the stream only when within 80 px of the bottom.

Curator:

- `saveCourseParts` reuses row ids per `dayNumber`. `completeCoursePart(cycleId, dayNumber)` replaces completing by a stale id, and runs only when generation saved. `generatePartOnce` deduplicates concurrent generations. Single-card regenerate is abortable and tagged with a batch counter. `rebuildOutlineFromMessages` restores the outline and question after a reload. `loadCyclesForTopic` has a request counter. `deleteTopicsFromDb` deletes `learningCycles` and `learningDays`.

Checklist:

- `generatingTopicIds` (a list, so topic B can generate while A's generation finishes) and `editingTopicId` replace the global flags in the view. A generation that finishes after switching away is saved to its own topic. Opening another topic aborts a running edit (the store allows one edit at a time and the old one could not progress anyway), and every aborted edit writes a terminal history entry.
- `resolveById` needs the full id or a prefix of at least `SHORTENED_ID_LENGTH`. Tool failures are tracked per call; a failure is cleared only by a success of the same tool in a later round, so model retries do not warn. An unknown tool is an error. The composer warning uses the store boolean `toolCallFailed`.

Pixel:

- Sprite deletion opens `ConfirmDialog`; `deleteDocument` removes the sprite from state first, deletes the row, then calls `deleteTopic(chatTopicId)`. The eraser and eyedropper work with an empty active palette. `applyOps` returns the same document for a no-op, so no undo step or revision bump. Sprite lookup order is exact id, exact name, prefix. `serializeGpl` writes the real column count.

Known gaps: a topic deleted in another tab stops its debate at the next insert rather than immediately. `outlineRef` in `CuratorView` is not reset when switching between two curator topics. Stop followed by an immediate restart of a debate on the same topic can still report "another tab" until the old round releases its lease. A later-round success of the same checklist tool on a different target still clears an earlier failure.

Verification: full check green after each merge (84 suites, 1526 tests). Nothing was run in a browser; the lease heartbeat and multi-tab behaviour are verified only against a mocked lease table with fake timers.

## Phase 6: Analytics accounting

Status: Complete

Depends on Phase 1 (merge goes through the staging step).

- [x] **Merging a backup does not double-count.** `mergeBackup` overwrites `analyticsSnapshots` and the `analyticsRollupLedger` row in `userSettings`, so live days missing from the backup are re-added by the next rollup (`src/services/analyticsRollupService.ts` ~308-322, ~353-388). Test (`backupRestore.integration.test.ts`): live DB with messages on days 1-3, rolled up; merge a backup holding only day 1; run the rollup; expect day 2 and 3 snapshots unchanged. Fix: exclude `analyticsSnapshots`, the rollup ledger and marker rows, and `operationLeases` from merge; the next rollup adds genuinely new imported records through the ledger.
- [x] **Read the snapshot shape and decide how headline totals are sourced.** Before coding: check what `analyticsSnapshots` rows hold per day (cost, tokens, counts, per-model and per-provider breakdowns) against what `computeLocalStats` in `src/services/analyticsService.ts` (~398) returns. Record the finding and the chosen approach in this file. Preferred: totals, by-provider and by-model come from the snapshots plus any records not yet rolled up. If the snapshots lack a breakdown, extend the contribution and snapshot value shape (no index change, so no new Dexie `version()` is needed unless a stored shape must be migrated).
- [x] **Deleted topics keep their spend in headline totals.** Test (`analyticsService.test.ts`): roll up a topic costing $5, delete the topic, expect recorded cost, by-provider, by-model and the export to still include $5 and to equal the Trends sum. Fix per the decision above.
- [x] **Deleting never erases history through a rebuild.** `runRollup`'s rebuild-from-scratch path and `rebuildAnalyticsOwnership` recompute from live rows only. Test: after deleting a topic, a rebuild leaves that topic's spend in the snapshots. Fix: ledger entries whose source record no longer exists are kept as tombstones and re-applied on rebuild.
- [x] **`cleanDatabase` follows the same rule.** `src/services/databaseHealthService.ts` (~124-129) hard-deletes messages. Test (`databaseHealthService.test.ts`): totals before and after a clean are equal.
- [x] **Re-importing your own analytics export does not double "Combined".** `analyticsService.ts` (~809-815). Test: importing a file whose `deviceId` equals this device's is rejected with a notification. Fix: compare with `useAuthStore.getState().deviceId`.
- [x] **A malformed analytics import is rejected.** (~809; `Analytics.tsx` ~771.) Test: `{"format":"athena-analytics-v1","deviceId":"x","stats":{}}` is refused and not stored. Fix: a type guard over the `stats` fields the component reads.

### Verification Plan

- `npm test -- --testPathPatterns="analytics|Analytics|backup|databaseHealth"` passes.
- `npm run check` passes.
- Confirm each new test fails without the production change.

### Phase Summary

Commit on `main`: "Keep analytics totals after deletes and stop double-counting on merge". Every item had a failing test first. Most new tests are in `src/services/__tests__/analyticsRetention.integration.test.ts` (fake-indexeddb, real services, real `TopicStore.deleteTopic`).

**Design decision for headline totals.** A snapshot row has no per-model, per-operation, cache-token or summary figures, and counts differently from `computeLocalStats` (operations count as messages; provider tokens are raw). Sourcing totals from snapshots would have changed today's numbers for live data. So: **headline totals = live rows, exactly as before, plus ledger entries whose row no longer exists.**

- `computeLocalStats` and `computeProviderBreakdown` read the `analyticsRollupLedger` row and add every `message:<id>` / `operation:<id>` entry whose id is not in the live tables. A record that still exists is counted from its row only, so nothing is counted twice and records not yet rolled up still count.
- Each ledger entry gains an optional `usage` object (type, model, provider id, attributed prompt tokens, cache tokens, summary figures) so by-model, by-operation and summary cost survive deletion. It is outside the fingerprint, so changing it never touches a snapshot.
- Topic deletion and `cleanDatabase` run a rollup first (`rollupBeforeDelete`), so records not yet rolled up reach the ledger before their rows go.
- `rebuildAnalyticsOwnership` keeps ledger entries with no live row and rebuilds snapshots from them.
- New module `src/services/analyticsLedger.ts` holds the ledger types and `collectRetiredRecords`.
- No Dexie version or index change. Old ledger entries without `usage` are handled at read time.

**Existing users on first load.** The startup rollup adds `usage` to the ledger entries of live records; snapshots are untouched. Topics deleted before this update that are still in the ledger start counting at once, so recorded cost rises to match Trends. They appear under their recorded provider, in a by-model row "Deleted records (model not recorded)"; deleted operations appear as "deleted (type not recorded)".

**Other items.**

- Merge skips `analyticsSnapshots`, `operationLeases`, and the `userSettings` rows for the ledger, marker, last id and `analyticsOwnershipRebuilt`.
- `importAnalytics` rejects this device's own export, and validates `stats` with `readImportedStats` (required: `totalMessages`, `totalCost`, `messagesByType`, `messagesByModel`; other missing fields are filled with zero or empty values so older v1/v2 exports still import). Malformed sources already in `localStorage` are ignored on read.

**Where totals can still disagree or lose spend.**

- Message counts include deleted records (to match Trends); size distributions, attachments, latency and first/last activity cover existing rows only.
- The legacy-cursor rebuild in `runRollup` (a database from before the ledger existed) still rebuilds from live rows only.
- Other hard-delete paths (`ChatStore` `bulkDelete` / `delete`, one in `DebateStore`) do not roll up first. A record removed there before any rollup saw it is lost from both totals and Trends; rollups run after every reply, so the window is small.
- A failed pre-delete rollup is logged and the deletion proceeds.
- Merge does not import the backup's own deleted-topic history.
- The ledger keeps one entry per record forever, as before.
- No UI note says totals include deleted topics.

Verification: full `npm run check` green on `main` (85 suites, 1716 tests) and `npm run build` succeeds. One fix was needed after merging: the new integration test's `summaryScheduler` mock lacked `registerLazySummaryHandler`, which `ChatStore` calls at import now that `TopicStore` imports it (Phase 2). Nothing was run in a browser.

## Phase 7: Remove the custom model and provider settings

Status: Complete

No failing-test step here: this is deletion of unreachable code. The proof is that nothing else changes.

- [x] Delete `src/components/ModelsSettings.tsx`, `ModelsSettings.test.tsx`, `ProvidersSettings.tsx`, `ProvidersSettings.test.tsx`.
- [x] Replace the "Add a model in Settings" link in `src/components/ModelSelector.tsx` and the error text in `llmService.ts` with wording that points at adding an API key for a provider, which is what Settings offers.
- [ ] ~~Remove store actions left with no caller (`addProvider`, `updateProvider`, `deleteProvider`, `addModel`, `deleteModel` in `ProviderStore.ts`) and their tests.~~ Not done, on purpose: see the summary.
- [x] Remove `MessageBubbleTyping.tsx` and its test (imported only by its test).

### Verification Plan

- `grep -rn "ModelsSettings\|ProvidersSettings" src` returns nothing.
- `npm run check` passes.
- `npm run build` succeeds.

### Phase Summary

Done together with the `forceTemperature` fix (Phase 3), in one commit, because `ModelsSettings.tsx` was the last reader of that field.

- The two settings components, `MessageBubbleTyping.tsx` and their three test files are deleted. The empty-model-list link now reads "Add an API key in Settings" and the service error reads "No models are available. Add a provider API key in Settings."
- The provider-store CRUD actions were kept. About a dozen `ProviderStore.test.ts` cases use `addProvider` / `addModel` as setup for behaviour that is still live (local keyless providers, storage-quota notifications, custom models surviving migration), and the store still loads and preserves custom models from older saved configurations. Removing the actions would mean rewriting those tests for no runtime change. They are small and covered; delete them later only together with custom-model support as a whole.
- Verification: `grep` returns nothing; `npm run check` passed (80 suites, 1432 tests). `npm run build` was not run for this phase on its own; it runs at the end of Phase 4.

## Final Recap

All seven phases are complete on `main` (local commits, not pushed). 75 of the 76 planned items are done; the one left out on purpose is removing the provider-store add/delete actions (Phase 7). The suite went from 1440 tests in 83 suites to 1716 in 85 (three unused components and their suites were deleted). `npm run check` and `npm run build` pass.

How it was done: each phase was implemented test-first, mostly by agents in separate git worktrees, and each agent's single commit was cherry-picked onto `main` and re-checked. One item's test passed before any change (the success path of a background request already wrote to its own topic) and was kept as a regression guard; every other bug was reproduced by a failing test before its fix.

What changes for users, in order of visibility:

- A reply keeps streaming when you leave the chat. While it runs, the send button in other chats is disabled with "Another chat is still replying".
- Stop during Regenerate keeps the original question and answer.
- Forking shows the new fork immediately; reloading a forked topic shows one fork, not all of them merged.
- Backups from older versions restore and merge; backups from a newer version are refused with an "update the app" message.
- Analytics totals no longer drop when a topic is deleted, so recorded cost may rise on first load to match Trends.
- Mermaid diagrams keep their styling (unverified in a browser).
- Deleting a sprite asks first and deletes its chat.
- The temperature presets are hidden for models that take no temperature; the custom model and provider settings components are gone.

Not verified anywhere: behaviour in a real browser, and behaviour against live providers. Things worth a manual look after deploying: a Mermaid diagram in light and dark themes; a Kimi model with web search; leaving a chat mid-reply and coming back; forking; restoring an old backup file; the Analytics page totals; a debate after reloading mid-round (Continue is refused for up to 75 s).

Follow-ups noted but not done: the known gaps listed in each Phase Summary; the older global console filter list in `src/setupTests.ts`; the housekeeping items from the audit that were out of scope (stray committed files, unused dependencies, stale docs under `docs/`).

## Deployment Plan

1. Review the local commits: `git log --oneline e8457e1..main`.
2. Run `npm run check`; expect 85 suites and 1716 tests passing.
3. Optional but recommended: `npm start` and walk through the manual checks listed in the Final Recap, with a copy of real data (export a backup first from the deployed app).
4. `git push origin main`.
5. `npm run deploy` (runs the tests and the production build, then publishes `build/` to GitHub Pages).
6. Open https://bonstrom.github.io/athena, hard-reload, and confirm the build stamp on the Settings page shows the new deploy time.
7. There is no database schema change in this work (still version 23), so no migration runs on first load. The analytics ledger gains per-record usage details during the first background rollup; the Analytics totals may rise then if topics were deleted in the past.
8. Rollback: `git revert` the affected phase commit and redeploy. No stored data needs converting back; the extra `usage` field on ledger entries and the `heartbeatAt` field on debate leases are ignored by the previous code.
9. The agent branches `worktree-agent-*` are local leftovers whose commits are all on `main`; delete them with `git branch -D` when no longer wanted.
