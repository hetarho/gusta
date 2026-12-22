---
gusta-kind: ssot
gusta-parent: none
gusta-first: [1, 3, 5]
---
# ARCH Architecture
> r5 | Development and verification rules for the GUSTA kit.

## decisions
- ARCH-1 [o] Product stage and support scope
  - product-stage: alpha
  - supported-browsers: none dedicated to the CLI or editor extension
  - supported-platforms: Git and Node.js 20+ hosts. Bundle native readers for Linux x64, macOS arm64 and x64, and Windows x64. Keep the JavaScript fallback.
  - supported-app-versions: VS Code ^1.106.0 for the extension
  - excluded-support: Node.js below 20 and VS Code outside the extension engine range
  - support-review: Revisit support before beta or when changing the runtime, editor engine or native release matrix.
  - validation-baseline: macOS arm64, Node.js 26.8.1 and Git 2.44.0 (measured 261221). CI uses Node.js 24.
- ARCH-2 [o] Keep skill sources in `skills/`, Node.js ES modules in `src/` and CLI entry points in `bin/`.
  - Commit the shared and Claude skill installations with `.gusta-lock.json` so new clones and worktrees can start immediately. Regenerate them from `skills/` with `node ./bin/gusta.mjs install`.
  - `native/` accelerates reads while preserving JavaScript results. The CLI must work without a Rust toolchain.
  - `vscode/` packages the editor client separately. Keep `site/` consistent with the README.
- ARCH-3 [o] Update the spec before changing behavior. Keep project-specific data out of reusable kit files and anonymize external measurements.
  - Write spec documents in English and skill instructions in Korean. Follow the skill contracts in CLAUDE.md.
  - Separate policy from I/O and inject external dependencies at module boundaries.
- ARCH-4 [o] Use Git to isolate implementation and Yammy candidates on child branches.
  - Keep task state in the checkout and session coordination on the configured coordination branch through the CLI.
  - Use SETTINGS for branch and version policy. Only selected, independently reviewed Yammy candidates may land.
- ARCH-5 [o] Verification
  - prepare: `node ./bin/gusta.mjs check`
  - task, before each done commit: `node ./bin/gusta.mjs lint`
  - batch, before code push or final completion: `XDG_CONFIG_HOME="$PWD/node_modules/.gusta-check/config" XDG_STATE_HOME="$PWD/node_modules/.gusta-check/state" npm run check`
  - CI, after code push: GitHub Actions CI on pull requests and pushes to the release branch
  - Run affected deterministic tests for each task. Validate skill structure for skill changes. Run the full suite once per fixed integration candidate and retry failed or affected checks.
  - Isolate test settings and state in the verification worktree so the developer's agent list and language cannot affect fixtures.
  - CI runs Rust formatting, Clippy, tests and the native build before the package checks. Exclude automated E2E at alpha.
- ARCH-6 [o] Publish packages through their existing release workflows after CI passes. Internal setup leaves both package versions unchanged.
- ARCH-7 [o] Install Chat skills for the selected coordinator in the same project root used by the conversation.
  - Use the same target and layout for preview and confirmed installation. Keep plain CLI installs scoped to existing installations. A missing Yammy entry names a working installation command.
- ARCH-8 [o] Show the current turn's plan in Chat from files on the project machine.
  - Derive percentages from completed steps and a known total. Keep task integration and verification separate. Report elapsed time and the age of the last update when a tool is quiet.
  - Scope progress to a single turn. Keep it out of the checkout, conversation history and approvals. Ignore invalid data and preserve access restrictions. Never expose raw logs, command arguments or private reasoning.
- ARCH-9 [o] Edit the `agents` policy and the Yammy scope in a Chat sheet opened from a setting suggestion card.
  - The sheet shows the policy text, its saved interpretation and the tools `gusta agents` reports with sign-in state and known usage. It also shows the five cumulative Yammy scopes with the current one selected.
  - Save writes `yammy-level` to the project SETTINGS, or to global settings when the owner picks all projects. Nothing changes before Save. Cancel returns the request to the composer. ← the policy decides which paid tools run
  - Save sends a changed policy, its scope and the original request to the conversation's coordinator as one chat message. The coordinator saves the text with its interpretation →=ARCH-15 and states the interpretation before acting. ← only a model can interpret free text, and the change stays in the one session
  - The sheet changes only `agents` and `yammy-level`. Values must pass the settings registry.
- ARCH-10 [o] Show a skill's setting suggestion as a card under its answer.
  - A Chat coordinator that stops because the request needs a different setting records the key, the suggested value and a one-line reason in the turn's private files. Turn files follow →=ARCH-8.
  - The card shows the current and suggested values. It opens the →!ARCH-9 sheet with the suggestion filled in. Save runs the original request again.
  - Suggestions cover `agents` and `yammy-level` only. Chat ignores keys or values the registry rejects. A suggestion never changes a setting without Save.
- ARCH-11 [o] Format answers from text alone. Model output is never HTML.
  - Render headings, numbered and bulleted lists, bold, inline code, fenced code and link text. Links show their text and never open.
  - Show inline code as a chip. Emphasize `gusta` commands and slash commands. A shell command chip copies the command. A slash command chip puts it in the composer.
  - A click never runs a command from an answer. ← model output never supplies a command
- ARCH-12 [o] One Chat conversation is one coordinator session.
  - Every message, `/gusta-yammy` included, continues the conversation's native session and is saved in its history. ← what the owner sees as one session must be one
  - An approval applies only to the work it named. Local command results stay out of the session until `/share`.
  - A different coordinator tool, or a native session another client made stale, continues from the saved history.
- ARCH-13 [o] Lock Chat while a Yammy run it started keeps working.
  - A run keeps working while its Yammy run is open or a work run it started is active after the coordinator's turn ends.
  - The composer gives way to a band with the run's status and a Stop control. The status shows the deadline, saved and held candidates and the current step, read from files on the project machine. Reopening Chat shows the same band while the run works. ← a message sent meanwhile would act without the run's result
  - The band never exposes raw logs, command arguments or private reasoning.
  - Stop closes the Yammy run and stops the work runs it started. Saved candidates stay. The same Stop applies during the coordinator's Yammy turn.
  - When the run ends, Chat shows a summary card built without a model call: saved candidates, held items and the Choices link. The next message carries that result to the coordinator. ← no quota is spent while waiting
- ARCH-14 [o] The Chat coordinator changes settings only when the user asks for it in the conversation.
  - A message naming a key and value, or accepting values the coordinator has just proposed, is the ask. The coordinator writes them through the settings registry and reports the old and new values. ← the owner's command is the consent
  - It writes the project SETTINGS unless the user names all projects. It never changes a setting on its own initiative.
  - A read-only coordinator names the access the change needs.
- ARCH-15 [o] `agents` is a natural-language policy for the tools and models of every session GUSTA starts.
  - The default policy reads: "The session that started the conversation is the orchestrator. It starts suitable subagents from the signed-in tools whenever needed and mainly uses other tools once a tool's usage passes 90%." `agents` is never unset, so no run stops for it. ← the owner writes the policy freely instead of ordering tools
  - A comma list of tools stays valid and means those tools only, in that order.
  - The session that saves a policy saves its interpretation with it: tools to use, tools excluded and the switch rule. The CLI routes loop units, work workers and reviewers, scouts, variants, probes and Yammy from the interpretation without a model call. ← constraints in the text hold, and waiting never calls a model
  - When the text no longer matches its saved interpretation, the CLI routes by the default policy and warns until a session interprets it again.
  - The 90% switch applies to tools that report a usage percentage. Other tools switch when they hit a limit and show that their usage is unknown.
  - Task `run:` lines and explicit pins apply within the interpretation. A reviewer still prefers a tool other than the author's.

## chg
- r5 261222 ARCH-9✎ ARCH-10✎ ARCH-12+ ARCH-13+ ARCH-14+ ARCH-15+ Click-ordered agents sheet → natural-language agents policy saved through the coordinator. One session per Chat, a Yammy background lock and settings changed on the user's ask.
- r4 261222 ARCH-9+ ARCH-10+ ARCH-11+ Settle blocking settings in Chat sheets and format answers with command chips.
- r3 261222 ARCH-7+ ARCH-8+ Match Chat installs to the coordinator and show file-based turn progress.
- r2 261221 ARCH-2+ ARCH-5✎ Install local copies in each new worktree → verify the committed copies.
- r1 261221 Capture the existing kit architecture and configure fresh worktrees.
