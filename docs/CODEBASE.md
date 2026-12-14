# Nanobrowser codebase guide

What every folder and file does, how a task flows through them, and how to read the flow logs.
Written for v0.3.0 (commit 09ffdf4). Tests (`__tests__/`) are listed by folder, not file by file.

---

## 1. The big picture

Nanobrowser is **only a Chrome extension**. There is no backend server. The AI model is called straight from the
extension's service worker with the user's own API key.

It has two halves:

| Half | Folder | What it is |
|---|---|---|
| **The extension** | `src/agent`, `src/extension`, `src/llm`, `src/store`, `src/side-panel`, `src/options`, `src/ui` | The product: chat panel, settings, the one AI agent loop, model providers, storage. |
| **The browser control layer** | `src/browser-control` | A deterministic engine (no AI in it) that reads a page, acts on it, and reports what happened. The agent drives it. |

Where the code runs:

| Context | Files | Notes |
|---|---|---|
| **Service worker** (background) | `entrypoints/background.ts` → `src/extension/*`, `src/agent/*`, `src/llm/*`, `src/browser-control/*` | Owns every run. Almost all flow logs appear here. |
| **Side panel page** | `entrypoints/sidepanel/` → `src/side-panel/*` | Only draws events and sends commands. Holds no run state. |
| **Settings page** | `entrypoints/options/` → `src/options/*` | Reads/writes `chrome.storage` directly. |
| **Inside the web page** | `src/browser-control/probe/source.ts` | The only code injected into pages, in an isolated world the page cannot see. |

### The flow in one paragraph

You type in the **side panel** → it sends a `send` command over a `chrome.runtime` port → the worker's
**RunManager** saves the message and starts an **AgentLoop** → each **turn** the loop sends the conversation to the
**model** → the model answers with **tool calls** (`snapshot`, `click`, `set`, `fill_form`, …) → each call goes to the
**browser control layer**, which attaches to the tab with `chrome.debugger`, reads the page's accessibility tree
(**observe**) or finds the element, checks it can be acted on, asks the user if it is a submit/pay/delete (**gate**),
sends real input, waits for the page to settle and returns a **receipt** plus the page **diff** → the loop gives the
results back to the model → repeat until the model calls **`done`** → the summary is shown in the panel.

The full diagram is in `browser-agent-extention/docs/nanobrowser-flow.md`.

---

## 2. Top-level files and folders

```
nanobrowser/
├── entrypoints/          Thin WXT entry files, one per extension page / the worker
├── src/                  All the code
│   ├── agent/            The AI agent loop (one model call + its tools per turn)
│   ├── background/       Developer-only: test panel backend, automated checks, scenarios
│   ├── browser-control/  The layer: observe a page, act on it, report (no AI)
│   ├── extension/        Worker wiring: runs, panel protocol, permissions, tabs, cards
│   ├── llm/              Model providers, streaming, retries, model facts
│   ├── options/          Settings page + welcome page (React)
│   ├── side-panel/       The chat UI (React)
│   ├── store/            IndexedDB + chrome.storage: conversations, settings, keys
│   ├── test-panel/       Developer-only panel for driving the layer by hand
│   └── ui/               Shared UI pieces, i18n, panel protocol types
├── fixtures/             Local test pages, fixture server, fake model, autorun runner
├── public/               Icons, locales (_locales), static files copied into the build
├── docs/                 This guide
└── config files          (below)
```

| File | What it does |
|---|---|
| `package.json` | Scripts (`dev`, `build`, `test`, `autorun`, …) and dependencies. |
| `wxt.config.ts` | WXT build config: manifest (permissions, commands, icons), output folder `dist/`, Vite plugins, Puppeteer stub alias. |
| `tsconfig.json` | TypeScript settings; `@src/*` alias. |
| `vite-env.d.ts` | Types for `import.meta.env` (autorun URL, PostHog keys). |
| `vitest.config.mts` | Unit test config. |
| `eslint.config.js` | Lint rules, including the **import rules** (the layer imports nothing outside its folder; others reach it only via `src/browser-control/index.ts`). |
| `tailwind.config.ts` | Tailwind theme (system fonts, brand colours). |
| `web-ext.config.ts` | `pnpm dev` does not launch a browser; load `dist/` by hand. |
| `.prettierrc`, `.prettierignore` | Formatting (2 spaces, single quotes, width 120). |
| `.npmrc` | Refuses package versions younger than 32 h (supply-chain safety). |
| `.env.example` | PostHog analytics key/host for production builds. |
| `.gitattributes`, `.gitignore` | Git settings. |
| `AGENTS.md` / `CLAUDE.md` | Design rules for AI assistants (same file). Read it before changing the layer. |
| `README.md`, `CONTRIBUTING.md`, `PRIVACY.md`, `SECURITY.md`, `LICENSE` | Project pages. Licence is Apache-2.0. |
| `.github/` | CI (`ci.yml`: prettier, lint, type-check, test, build), file guard, issue templates. |

---

## 3. `entrypoints/` — extension entry files

| File | What it does |
|---|---|
| `background.ts` | The service worker. Registers the product wiring (`src/extension`) and the developer test extension (`src/background`). Listeners must register synchronously. |
| `sidepanel/index.html` | The chat panel page → `src/side-panel/index.tsx`. |
| `options/index.html` | Settings page → `src/options/index.tsx`. |
| `welcome/index.html` | First-run page → `src/options/welcome-main.tsx`. |
| `permission/index.html` | Microphone permission page → `src/side-panel/mic-permission.tsx`. |
| `offscreen/index.html`, `offscreen/main.ts` | Offscreen document: turns text into a Blob URL for `chrome.downloads` (the worker cannot). |
| `testpanel/index.html` | Developer test panel → `src/test-panel/`. Opened with the `open-test-panel` command. |

---

## 4. `src/side-panel/` — the chat UI (React)

A view only: draws the worker's events, sends commands. Never reads the stores.

| File | What it does |
|---|---|
| `index.tsx` | Mounts the React app. |
| `App.tsx` | The panel: transcript, composer, history, cards, starters. |
| `client.ts` | **The panel's end of the port.** `PanelClient` connects to the worker, sends commands (`send`, `stop`, `answer`, …), reconnects after a worker restart and catches up by sequence number. |
| `state.ts` | Panel state built only from worker events. |
| `Composer.tsx` | Message box: Enter sends, Shift+Enter new line, mode menu, model picker, Send ↔ Stop. |
| `Transcript.tsx` | Messages, answers (Markdown), notices, Copy/Edit/Retry. |
| `Activity.tsx` | The "Working… / Worked for 12s" block with one row per tool call. |
| `activity-label.ts` | Turns a tool call + receipt into a plain-language row. |
| `Cards.tsx` | **Approval cards** (write card, ask_user, hand-over). Approve/Decline answers go back to the worker. |
| `NoticeCard.tsx` | Neutral notices (no model, mic blocked). |
| `RunControls.tsx` | Continue after turn cap, Resume after restart, queued messages. |
| `TabBar.tsx` | The conversation's tabs and the `@` picker to share another tab. |
| `History.tsx` | "Recent tasks": search, rename, export, delete. |
| `ModelMenu.tsx` | Model picker with reasoning-effort pills. |
| `Markdown.tsx` | Safe Markdown renderer (no raw HTML, safe links only). |
| `RatingCard.tsx`, `WhatsNewCard.tsx` | Store-rating prompt; what's-new after update. |
| `message-time.ts` | "5 minutes ago" labels. |
| `mic-permission.tsx` | Microphone permission page. |
| `test-hook.ts` | Lets autorun checks drive the panel; compiled away in normal builds. |
| `__tests__/` | Unit tests for activity labels, cards, Markdown safety, model picking. |

## 5. `src/options/` — settings and welcome pages (React)

| File | What it does |
|---|---|
| `index.tsx`, `App.tsx` | Settings page shell; each section reads/writes `chrome.storage`. |
| `GeneralSection.tsx` | Default mode (Ask/Auto), turn cap, languages, theme, page border, shortcut key. |
| `ProvidersSection.tsx` | Providers, API keys, base URLs, models, default model, context window. Calls `src/llm` to test models. |
| `model-test.ts` | Tests one model (API facts, then probes) and stores what was learnt. |
| `VoiceCard.tsx`, `MicrophoneCard.tsx` | Voice input model; microphone status. |
| `PermissionsSection.tsx` | Site rules (Allow / Ask / Block), browser features, microphone. |
| `BrowserFeaturesCard.tsx` | Optional Chrome permissions (tab groups, notifications, downloads). |
| `MemorySection.tsx` | Custom instructions sent in the system prompt. |
| `ShortcutsSection.tsx` | Saved prompts started with `/`. |
| `DataSection.tsx`, `PrivacyCard.tsx` | Storage, delete everything, old conversations, analytics switches. |
| `AboutSection.tsx`, `licences.ts` | Version and dependency licences. |
| `SettingsCard.tsx` | Card layout component. |
| `Welcome.tsx`, `welcome-main.tsx` | First-run: intro, pick a model, safety tips. |
| `__tests__/` | Licence list, model test storage, site input. |

## 6. `src/ui/` — shared UI code

| File | What it does |
|---|---|
| `protocol.ts` | **The panel protocol**: every command the panel sends and every event the worker sends back. |
| `components.tsx`, `icons.tsx`, `index.css`, `theme.ts`, `hooks.ts` | Shared components, icons, styles, light/dark theme, storage hook. |
| `i18n.ts`, `language.tsx`, `locales/*.json` | UI languages (English, Simplified and Traditional Chinese). |
| `mode-menu.tsx`, `auto-notice.tsx` | Ask/Auto mode menu and the Auto notice. |
| `shortcuts.tsx` | Shortcut list and editor. |
| `voice.ts` | Records audio, converts to WAV, sends to the voice model. |
| `manifest-permissions.ts`, `optional-permissions.ts` | Chrome permission lists and the request for optional ones. |
| `links.ts`, `whats-new.ts` | Website links; what's-new entries. |
| `__tests__/` | Locale completeness, manifest permissions, voice. |

---

## 7. `src/extension/` — wiring in the service worker

| File | What it does |
|---|---|
| `index.ts` | Starts the product in the worker: panel listener, RunManager, restore, install hooks. |
| `panel-port.ts` | **Worker end of the panel port.** Only the extension's own panel may connect; commands are queued in order and passed to the RunManager. |
| `run-manager.ts` | **The heart of the worker.** One run per conversation: handles `send`/`stop`/`continue`/`answer`, saves messages, picks the model, opens the layer session, builds the system prompt and tools, runs `AgentLoop`, records status, notices, restore after restart. |
| `agent-session.ts` | Creates the layer **session** for a conversation (hand-over policy, write policy, blocked sites) and the `layerPort` the loop calls. |
| `layer.ts` | Creates the one layer **Controller** for the worker and routes its prompts to the right conversation. Also where layer calls are logged (audit). |
| `prompt-broker.ts` | **Approval cards.** Turns the layer's confirm/ask requests and the loop's hand-overs into cards in the panel, waits for the answer. |
| `permissions.ts` | Ask/Auto mode, per-site rules, `decideWrite` (does a submit/delete/upload run or ask?). |
| `bindings.ts` | TabScope: which tabs belong to which conversation; tab groups. |
| `models.ts` | Resolves the conversation's model + effort to a callable model using stored keys. |
| `journal.ts` | Numbers every panel event and keeps a recent window so a reconnecting panel catches up. |
| `panel.ts` | Opens the side panel per tab. |
| `border.ts` | The glowing border around pages the agent is working on. |
| `downloads.ts` | Saves agent-made files via offscreen Blob URLs. |
| `notify.ts` | System notifications when a run needs you or finishes. |
| `selection.ts` | "Ask Nanobrowser about this" context-menu item. |
| `thumbnail.ts` | Small JPEG thumbnails of screenshots. |
| `analytics.ts`, `analytics-payload.ts` | Anonymous daily ping and usage counts (off-able). |
| `first-run.ts`, `upgrade.ts`, `uninstall.ts` | Install defaults, migration from v0.2, uninstall survey page. |
| `__tests__/` | Border, downloads, journal, live model pair, prompt broker, upgrade, analytics. |

## 8. `src/agent/` — the AI agent loop

| File | What it does |
|---|---|
| `loop.ts` | **`AgentLoop`.** `run()` repeats: deliver queued user messages → add page header → manage context → `streamTurn` (model call) → `runBatch` (reads in parallel, actions one by one) → `afterToolCall` (guards, verification debt) → until `done`. |
| `tools.ts` | The tool list the model gets: the layer's catalogue minus `eval`/`devtools`, plus `done`, `read_attachment`, `save_file`. Also `kindOf` (read / mutate / wait / control). |
| `prompt.ts` | The system prompt (short and stable for caching). |
| `header.ts` | The per-turn "browser state" block (tabs, URLs, time) added after the last message. |
| `context.ts` | Builds the messages sent to the model from stored entries. |
| `guards.ts` | **Loop guards**: same call with no effect 3× → stop; 5 errors in a row → stop; same call 3× in 6 → nudge. |
| `completion.ts` | **Verification debt**: an action whose result was not seen blocks `done` with "success". |
| `elision.ts` | Context step 1: replace old large texts with stubs. |
| `compaction.ts` | Context steps 2–3: summarise older history with the model; shorten recent part. |
| `records.ts` | Writes messages, intent records (before an action runs) and tool results to storage. |
| `restore.ts` | What to do with a run cut off by a worker restart. |
| `run.ts` | Model effort per turn, learning model limits; `runChat` (no-tool reply). |
| `ports.ts` | Interfaces the loop uses to reach the layer and the host (so tests can fake them). |
| `attachments.ts` | User-attached images/text files and `read_attachment`. |
| `save-file.ts` | `save_file` tool. |
| `display.ts` | What the panel shows for a conversation branch. |
| `export.ts` | Export a conversation as Markdown. |
| `index.ts` | Folder entry. |
| `testing/` | Fake layer and scripted-model helpers for tests. |
| `__tests__/` | Loop, context, compaction, overflow, reasoning, restore, records, attachments, guards via scenarios. |

## 9. `src/llm/` — models

| File | What it does |
|---|---|
| `stream.ts` | **`streamTurn`**: one streaming model call per turn via the Vercel AI SDK; retries 3× on 429/5xx/network with backoff; returns text, tool calls, usage, finish reason. |
| `providers.ts` | Provider factories: Anthropic, OpenAI, Gemini, OpenRouter, OpenAI-compatible, Ollama, LM Studio, Bedrock. |
| `catalogue.ts` | Known model facts (reasoning, limits) as data. |
| `profiles.ts` | A model's profile (context window, output limit, vision) from overrides, tests, API, catalogue. |
| `model-info.ts` | Reads model facts from a vendor's model API. |
| `connection.ts` | Model lists and model tests for the settings page. |
| `errors.ts`, `overflow.ts` | Provider error parsing; "context too large" detection. |
| `limiter.ts` | One-at-a-time queue for local servers. |
| `transcribe.ts` | Voice-to-text. |
| `scripted.ts` | Fake model for tests. |
| `index.ts` | Folder entry. Knows nothing about browsers. |
| `__tests__/` | Streaming, providers, catalogue, reasoning wire format, errors, live check (opt-in). |

## 10. `src/store/` — storage

| File | What it does |
|---|---|
| `db.ts` | IndexedDB schema (via `idb`). |
| `conversations.ts` | Conversations as append-only entry trees (branches for Edit/Restart). |
| `types.ts` | Every stored shape (entries, runs, usage, guard state). |
| `settings.ts` | Settings, providers and **API keys** in `chrome.storage.local` (keys never logged or exported). |
| `storage.ts` | Cached, live `chrome.storage` value helper. |
| `attachments.ts` | Attachment limits. |
| `shortcuts.ts` | Shortcuts stored as `SKILL.md` text. |
| `analytics.ts`, `rating.ts`, `whats-new.ts`, `legacy.ts` | Analytics state, rating card rule, what's-new flag, v0.2 data. |
| `index.ts` | Folder entry. |
| `__tests__/` | Conversations, legacy, rating, shortcuts, storage. |

---

## 11. `src/browser-control/` — the layer (no AI)

Rules it never breaks (from `AGENTS.md`): acts only on the node the agent was shown; stale refs fail; retries only
before input is sent; reports *dispatched / page reacted / expected state* separately; observing never changes the page;
every wait has a budget; submit/pay/delete need a person.

### Entry and protocol

| File | What it does |
|---|---|
| `index.ts` | **The only file other code may import.** Exports the Controller, helpers, `flowLog`. |
| `protocol/catalogue.ts` | Every tool as data: name, description, argument schema, read-only flag, capability. |
| `protocol/schemas.ts` | Zod request schemas (targets, `set`, `fill_form`, `navigate`, …). |
| `protocol/results.ts` | Result shapes: `Result`, `ActionReceipt` (target, mechanism, dispatched, effect, postcondition, sensitive, allowedBy), `PageState`, snapshot data. |
| `protocol/errors.ts` | Error codes (`REF_STALE`, `OBSCURED`, `USER_DECLINED`, `USER_STEP`, …), each saying whether input reached the page. |
| `protocol/index.ts` | Folder entry. |

### `core/` — controller and shared pieces

| File | What it does |
|---|---|
| `controller.ts` | **`Controller` and `Session`.** `Session.call(tool, args)` validates args, picks the tab, blocks while a dialog/card is open, takes the per-tab lock, runs the tool handler, renders the result text, masks secrets, and writes an **audit** entry. Also attaches tabs, tracks dialogs and file choosers. |
| `refs.ts` | Refs like `e12`: a durable label bound to (session, frame, document, node). Stale refs fail closed. |
| `lock.ts` | One action or capture at a time per tab. |
| `ports.ts` | Interfaces for CDP, frames, tabs, prompts (implemented by `host/`, faked in tests). |
| `probe-client.ts` | Talks to the injected probe in each frame's isolated world. |
| `geometry.ts` | Coordinates across frames for hit tests and clicks. |
| `navigation-guard.ts`, `url-policy.ts` | Navigation allow/deny/block lists, enforced before and at the network. |
| `redact.ts` | Replaces typed/set values with `‹redacted, N characters›` for logs; masks known secrets in results. |
| `text.ts` | Builds result text; page text goes inside an untrusted-content boundary with a per-session nonce. |
| `site.ts`, `hash.ts` | Site key from a URL; short text fingerprint. |
| `flow-log.ts` | **The flow logger** (see section 14). |

### `core/perception/` — reading the page

| File | What it does |
|---|---|
| `capture.ts` | **Tier 1 capture**: `Accessibility.getFullAXTree` for each frame (max 20 frames, depth 5), plus field facts for masking. |
| `layout.ts` | **Tier 2**: `DOMSnapshot.captureSnapshot` — finds clickables the accessibility tree misses (clickable divs) and gives geometry. |
| `enrich.ts` | Merges tier 2 into the outline (adds layout-only controls, labels from nearby text). |
| `outline.ts` | Turns the capture into an outline: cleans wrappers, adds states/values, **stitches iframes under their `<iframe>`**, assigns refs. |
| `observe.ts` | Builds the **Observation**: outline cut to the 30k-character budget, with notices for anything left out. |
| `window.ts` | Keeps the part near the viewport when the page is too long. |
| `diff.ts` | Line diff between the last outline and the new one (what an action changed). |
| `masking.ts` | Hides passwords, card numbers, one-time codes. |
| `read.ts` | Page or element as Markdown/text for the `read` tool. |
| `ax.ts` | Accessibility-tree types and helpers. |

### `core/interaction/` — acting on the page

| File | What it does |
|---|---|
| `resolve.ts` | Ref → live node; checks it is still the same element. |
| `actionability.ts` | Playwright-style checks: attached, enabled, visible, stable, not covered (hit test up the frame chain). **All retries happen here**, before input is sent. |
| `classify.ts` | Decides whether an action is submit / pay / delete / grant (from the name and form facts). |
| `gate.ts` | **Confirmation gate**: classified writes go to the host's write policy or the user's card; payments and secret fields are always the user's step. |
| `preflight.ts` | Checks where a link would navigate before clicking. |
| `pointer.ts` | Sends trusted mouse input via CDP; re-checks the target on press and release. |
| `keys.ts`, `key-guard.ts` | Which key is really sent; guards keys so they reach only the judged element. |
| `evidence.ts` | **Settle and effect**: baseline before input, poll up to 1.5 s, verdict `changed` / `unattributable` / `none`, postcondition check. |
| `withheld.ts` | Safely releases a key/button held when a dialog interrupts. |

### `core/tools/` — tool handlers

| File | Tools |
|---|---|
| `index.ts` | Tool name → handler map. |
| `observe.ts` | `snapshot`, `find`, `read`, `screenshot` (read-only). `observeTab` is where every page read starts. |
| `act.ts` | `click`, `hover`, `scroll`: resolve → actionability → gate → dispatch → receipt. |
| `text.ts` | `set` (fields, checkboxes, **selects by option label**), `type`, `press`; reads every value back. |
| `fill.ts` | `fill_form`: several `set`s in order, stop at first error, optional submit. |
| `navigate.ts` | `navigate`, tab open/close with the navigation policy. |
| `tabs.ts` | `tabs` list/select. |
| `wait.ts` | `wait` for text, URL, element state or time. |
| `dialog.ts` | `handle_dialog` (alert/confirm/prompt). |
| `upload.ts` | `upload` files into inputs / file choosers. |
| `ask.ts` | `ask_user`: hand a step (login, CAPTCHA, code) to the person. |
| `labels.ts` | Draws ref labels onto screenshots (in the extension, never in the page). |

### `host/` — Chrome-specific implementations

| File | What it does |
|---|---|
| `connection.ts` | One attached tab: Puppeteer connection over `chrome.debugger`, per-command timeouts, events, detach. |
| `puppeteer.ts` | The only Puppeteer import; connects via `ExtensionTransport`. |
| `frame-topology.ts` | Reads Puppeteer's frame tree (incl. cross-origin/out-of-process iframes) and their CDP sessions. |
| `cdp-session.ts` | Sends raw CDP commands to a frame's session. Elements are never touched through Puppeteer. |
| `page-port.ts` | Keyboard and navigation via Puppeteer; screenshots via raw CDP. |
| `chrome-host.ts` | `chrome.tabs` and `chrome.storage` behind the core's interfaces. |
| `puppeteer-browsers-stub.ts` | Build stub for an unused Puppeteer import. |

### `probe/` — code that runs in the page

| File | What it does |
|---|---|
| `source.ts` | The probe (isolated world): element state, hit tests, form facts, setting values, select options, text digests. |
| `index.ts` | The probe as a string constant to inject. |

---

## 12. Developer-only code

| Folder | What it is |
|---|---|
| `src/background/` | The layer's **test extension** in the worker: `index.ts` (registers it), `layer.ts` (test session), `panel-port.ts`/`rpc.ts`/`messages.ts` (test panel protocol), `prompts.ts` (test prompts), `spike-session.ts` (Session tab), `tabs.ts` (background-tab mode), `autorun.ts` (unattended runs), `fixtures-config.ts` (fixture host). |
| `src/background/checks/` | ~50 automated checks run with `pnpm autorun <check>` in real Chrome: panel features, providers, permissions, observe timing, frames, eval with real models (`eval.ts`, `eval-tasks.ts`), restart/restore, analytics, languages, accessibility. Each file's first comment says what it checks. |
| `src/background/scenarios/` | Reproductions of reported bugs, grouped in sets: A structure/network, B observation, C actions and confirmation, D enrichment, F agent loop, G permissions, I compromised model, U uploads, plus topic files (focus moves, masking, toggles, pay-now, deadlines). |
| `src/test-panel/` | React test panel: Act tab (call any tool with a form), Observe, Log (audit), Prompts, Scenarios, Checks, Session tabs. |
| `fixtures/` | `server.mjs` (local pages on port 8787, fake OpenAI-compatible model, request counters), `autorun.mjs` (build + launch Chrome for Testing + run checks), `chrome.mjs`/`find-chrome.mjs` (Chrome for Testing), `smoke-models.mjs` (real model smoke test), `upgrade/` (old v0.2 data), `pages/` (test pages, below). |

`fixtures/pages/` prefixes: `c-*` actions (alerts, dialogs, hover, **modal over a cross-site frame**, login, cookie
banner), `d-*` edge cases (deep DOM, overlays, late content, layout tables, scrolling frames, secrets, toggles, waits),
`e-*` small apps for evals (shop, mail, forum), `f-*` verification debt, `g-*` permissions and writes, `h-*` canary
(prompt-injection) pages, `u-*` upload/download, plus `form*`, `frames-*` (nested frames), `shadow-closed`,
`large-table`, `network*`.

---

## 13. One run, file by file

| Step | File | What happens | Log stage |
|---|---|---|---|
| 1 | `side-panel/Composer.tsx` → `client.ts` | You press Send; `send` command goes over the port. | |
| 2 | `extension/panel-port.ts` | Worker receives the command. | `PANEL` |
| 3 | `extension/run-manager.ts` `#send` → `#launch` | Saves message, resolves model, opens layer session, builds prompt + tools, creates `AgentLoop`. | `RUN start` |
| 4 | `agent/loop.ts` `run()` | Turn begins; context may be elided/compacted. | `TURN`, `CONTEXT` |
| 5 | `llm/stream.ts` `streamTurn` | Model call; reply text + tool calls. | `MODEL` |
| 6 | `agent/loop.ts` `#runBatch` / `#execute` | Each tool call starts. | `TOOL →` |
| 7 | `browser-control/core/controller.ts` `Session.call` | Validate, lock tab, run handler. | (`LAYER` at the end) |
| 8a | `core/tools/observe.ts` → `perception/*` | Snapshot: AX tree per frame, stitched, refs, budget. | `OBSERVE` |
| 8b | `core/tools/act.ts` / `text.ts` → `interaction/*` | Resolve ref, wait until actionable, classify, gate. | `ACT`, `GATE` |
| 9 | `extension/prompt-broker.ts` | If approval is needed, a card opens and waits. | `CARD` |
| 10 | `interaction/pointer.ts` / `text.ts`, `evidence.ts` | Input sent, page settles, receipt built, diff computed. | `LAYER` (receipt) |
| 11 | `agent/loop.ts` `afterToolCall` | Guards and verification debt; result back to the model. | `TOOL ←`, `GUARD` |
| 12 | loop repeats from step 4 until `done` | `done` is refused as "success" while actions are unverified. | `GUARD` |
| 13 | `extension/run-manager.ts` | Status saved, debugger detached, panel told. | `RUN end` |

---

## 14. Flow logs

### Turning them on

- **Development build** (`pnpm dev`): on automatically.
- **Any other build**: open `chrome://extensions` → Nanobrowser → *Inspect views: service worker* → in its console run:
  ```js
  globalThis.nbFlowLog = true
  ```
  Set it back to `false` to stop. It resets when the worker restarts.

Almost every line is printed in the **service worker console** (`chrome://extensions` → *service worker*), not in the
page's or the panel's console.

### Reading a line

```
TOOL    12:04:31.207 → set (mutate)                      { target: { ref: "e14" }, value: "‹redacted, 6 characters›" }
│       │            └ message                            └ click to expand details
│       └ time (UTC)
└ stage (coloured badge)
```

| Stage | Printed by | Meaning |
|---|---|---|
| `PANEL` | `extension/panel-port.ts` | A command arrived from the side panel (`send`, `stop`, `answer`, `subscribe`, …). |
| `RUN` | `extension/run-manager.ts` | Run start (model, mode, tabs, tool list), run end (status, outcome, turns, tokens), or crash. |
| `TURN` | `agent/loop.ts` | A turn begins: how many messages/characters/tools are sent to the model. |
| `MODEL` | `agent/loop.ts` | The model's reply: finish reason, tool calls, time; details show the first line of its text and token usage. |
| `TOOL →` / `TOOL ←` | `agent/loop.ts` | A tool call starts (redacted arguments) / ends (`ok`, `error` or `skipped` + first line of the result). |
| `OBSERVE` | `browser-control/core/tools/observe.ts` | A page read: status, ref count, frames captured/skipped/failed, frames that could not be placed, time. Details list each frame's URL, status and node count. |
| `ACT` | `browser-control/core/interaction/actionability.ts` | The target is not ready yet (covered, moving, hidden, disabled) and is being retried. |
| `GATE` | `browser-control/core/interaction/gate.ts` | How an action was classified (submit / pay / delete / none) and why. |
| `CARD` | `extension/prompt-broker.ts` | An approval/question card opened in the panel, and how it was answered. |
| `LAYER` | `extension/layer.ts` (controller audit) | Every layer call's outcome: tool, tab, ok/error code, mechanism, **effect verdict**, postcondition, time. Details hold the full receipt. |
| `GUARD` | `agent/loop.ts` | A loop guard nudged or stopped the run, or `done` "success" was refused. |
| `CONTEXT` | `agent/loop.ts` | The conversation was elided, shortened or compacted to fit the model. |

### What a run looks like (example, not a recorded run)

```
PANEL   command send from the side panel
RUN     start 01J… · openai/gpt-4.1 · mode ask · tabs 1334014601
TURN    turn 1 · sending 2 messages, 1830 chars, 17 tools
MODEL   reply · finish tool-calls · 1 tool calls [snapshot] · 2140 ms
TOOL    → snapshot (read)
OBSERVE tab 1334014601 · complete · 84 refs · frames 2 captured, 0 skipped, 0 failed · 0 unplaced · 310 ms
LAYER   snapshot on tab 1334014601 → ok · 322 ms
TOOL    ← snapshot ok · …
TURN    turn 2 · sending 4 messages, 9120 chars, 17 tools
MODEL   reply · finish tool-calls · 1 tool calls [fill_form] · 3010 ms
TOOL    → fill_form (mutate)
GATE    set combobox "Invoice" → no category (not classified)
LAYER   fill_form on tab 1334014601 → ok · select-option · effect changed · postcondition met · 1450 ms
TOOL    ← fill_form ok · …
…
MODEL   reply · finish tool-calls · 1 tool calls [done] · 900 ms
TOOL    → done (control)
RUN     end 01J… · done / success · 5 turns · 41230 in / 820 out tokens
```

### What is never logged

- Values the agent types or sets (`set`, `type`, `fill_form`, prompt answers) — only their length.
- API keys, and the values of password, card and one-time-code fields (masked by the layer).
- Full page text — only counts, the first line of results, and frame URLs.

### Finding problems quickly

| You see | It means |
|---|---|
| `OBSERVE … 0 refs` or `frames … failed` | The page or a frame could not be read. Check the frame list in the details. |
| `… N unplaced` | A frame was captured but could not be placed under its `<iframe>` (often hidden/covered). |
| Many `ACT not actionable yet (OBSCURED …)` | Something covers the target (overlay, modal, cookie banner). |
| `LAYER … effect none · postcondition unmet` | Input was sent but the page did not react. |
| `GUARD stop: … had no effect 3 times` | The run was stopped for repeating a useless action. |
| `GUARD done "success" refused` | The model tried to finish without checking its last action. |
| `RUN end … failed` with `cause: provider` | The model provider returned an error (key, quota, network). |
