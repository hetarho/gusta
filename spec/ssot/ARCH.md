---
gusta-kind: ssot
gusta-parent: none
gusta-first: [1, 3, 5]
---
# ARCH Architecture
> r4 | Development and verification rules for the GUSTA kit.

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
- ARCH-9 [o] Settle `agents` in a Chat sheet before sending a request that starts a GUSTA skill. ← a coordinator turn spent only to report an unset setting is wasted
  - Yammy mode, `/gusta` and `/gusta-*` requests check `agents` first. When it is unset, Chat holds the request, opens the setup sheet and sends the same request after Save. Other messages are sent unchanged.
  - The sheet lists the tools `gusta agents` reports. Clicks set the fallback order. A Yammy request also shows the five cumulative Yammy scopes with the current one selected.
  - Save writes the project SETTINGS, or global settings when the owner picks all projects. Nothing changes before Save. Cancel returns the request to the composer. ← the tool list decides which paid tools run
  - The sheet changes only `agents` and `yammy-level`. Values must pass the settings registry.
- ARCH-10 [o] Show a skill's setting suggestion as a card under its answer.
  - A skill that stops because the request needs a different setting records the key, the suggested value and a one-line reason through the CLI in the turn's private files. Turn files follow →=ARCH-8.
  - The card shows the current and suggested values. It opens the →!ARCH-9 sheet with the suggestion selected. Save runs the original request again.
  - Suggestions cover `agents` and `yammy-level` only. Chat ignores keys or values the registry rejects. A suggestion never changes a setting without Save.
- ARCH-11 [o] Format answers from text alone. Model output is never HTML.
  - Render headings, numbered and bulleted lists, bold, inline code, fenced code and link text. Links show their text and never open.
  - Show inline code as a chip. Emphasize `gusta` commands and slash commands. A shell command chip copies the command. A slash command chip puts it in the composer.
  - A click never runs a command from an answer. ← model output never supplies a command

## chg
- r4 261222 ARCH-9+ ARCH-10+ ARCH-11+ Settle blocking settings in Chat sheets and format answers with command chips.
- r3 261222 ARCH-7+ ARCH-8+ Match Chat installs to the coordinator and show file-based turn progress.
- r2 261221 ARCH-2+ ARCH-5✎ Install local copies in each new worktree → verify the committed copies.
- r1 261221 Capture the existing kit architecture and configure fresh worktrees.
