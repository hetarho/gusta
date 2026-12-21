---
gusta-kind: ssot
gusta-parent: VISION
gusta-first: [1, 2, 8, 10, 11]
---
# ARCH Architecture
> r1 | Stack, structure, conventions, verification and release of the GUSTA kit.

## decisions
- ARCH-1 [o] Product stage and support scope
  - product-stage: beta
  - supported-browsers: none ← no product surface runs in a browser; the `site/` page carries no compatibility promise
  - supported-platforms: Node.js ≥20 (package engines) on Linux x64, macOS arm64 and x64, Windows x64; VS Code ≥1.106, also over Remote-SSH, WSL and Dev Containers; agent CLIs that run work: Claude Code, Codex, Antigravity (`agy`); Copilot, Gemini CLI, OpenCode and Cursor read the shared skills
  - supported-app-versions: the VS Code extension needs a global CLI at or above its `minimumCli` (`vscode/chat/runtime.cjs`) and guides installing or updating an older one
  - excluded-support: Node.js below 20; editors other than VS Code; native binaries for other hosts (they run the JS engine)
  - support-review: before entering production
  - validation-baseline: measured 261221: CI Node 24 and native tests on ubuntu-latest; release native tests on macos-15, macos-15-intel, windows-2025; Claude Code 2.1.353, codex-cli 0.179.0, agy 1.6.1; Node 20 unverified (no CI job)
- ARCH-2 [o] Stack
  - CLI: Node.js ESM (`.mjs`) on `node:` built-ins; package.json has no dependencies
  - extension: `vscode/`, CommonJS with a webview chat and no dependencies; it calls the global CLI
  - site: `site/`, static files Netlify publishes as they are (`netlify.toml`), no build step
- ARCH-3 [o] The CLI stays on Node. Rust (`native/`) only serves measured hot paths and the JS engine stays complete as the parity reference. ← a rewrite costs a second implementation of every rule without a measured need
  - `GUSTA_NATIVE=0` forces the JS engine
  - an npm install never needs Cargo; hosts without a bundled binary run JS
- ARCH-4 [o] Every model runs as a CLI agent (claude, codex, agy) with its own tools and sessions. No direct model-API provider path. ← one adapter shape for every role
- ARCH-5 [o] Names
  - npm package `@haeram/gusta`; command and folders `gusta`; environment variables and constants `GUSTA_`
  - skills: the entry `gusta`, every other skill prefixed `gusta-`; a skill's folder name equals its frontmatter `name`
- ARCH-6 [o] Folder structure
  - `skills/<name>/`: `SKILL.md` (frontmatter `name`, `description`), `references/` (detail read on demand), `assets/` (templates), `agents/openai.yaml` (Codex only); the shipped product
  - `skills/gusta-create-architecture/assets/{STATE,FORMAT}.md`: target-project templates; FORMAT is the notation source
  - `skills/gusta-start/references/`: the delegation contract; `unit.md` is the only gusta-start document a loop unit prompt carries
  - `src/` CLI modules, `bin/` entry scripts, `test/` node:test files with `fixtures/` and `helpers/`, `scripts/` build, pack and measurement
  - `vscode/` extension, `site/` website, `native/` Rust engine, `docs/` user docs and `docs/design-notes.md`
  - `spec/` this repository's own plan; `.claude/skills/` and `.agents/` the installed release, never edited by hand
- ARCH-7 [o] Module map
  | area | modules |
  |---|---|
  | session prompts | `agent-adapter` (unit, worker, reviewer, scout, variant, scaffold, bench) |
  | spec documents | `spec-format` (reference grammar), `spec-lint`, `spec-context` (brief assembler), `state-doc`, `task-doc` |
  | settings | `settings` (the SETTINGS registry), `branchPlan` (branch strategy) |
  | coordination | `coord-doc`, `coord-branch`, `vibe-coord` |
  | execution | `vibe-loop`, `loop-*`, `external-wait`, `secret-guard`, `provider-limits`, `work-*`, `agent-catalog`, `agent-route` |
  | other | `agent-block`, `migrate`, `prune`, `version-bump`, `verification-plan`, `e2e-policy`, `workspace-prepare`, `toolkit*`, `vibe-ab*`, `vibe-sketch`, `vibe-design` |
- ARCH-8 [o] Module boundaries ← low coupling, high cohesion
  - one responsibility per module and one dependency direction; pure logic apart from I/O (Git, files, network, time, randomness)
  - the outside world is injected at the boundary (`deps`, `injected`)
  - when a test gets heavy, fix the structure, not the test
- ARCH-9 [o] Settings and branches have one owner each.
  - SETTINGS keys, defaults and meanings live only in the `src/settings.mjs` registry
  - branch strategy resolves through `branchPlan`; skills and CLI never hardcode a branch name (`main` and the like)
- ARCH-10 [o] Test policy
  - `node --test` runs files in parallel, never the tests inside one file: split a slow test into its own file
  - other devices are reproduced with a bare remote and two clones; agents with fake providers; no model calls and no push to a real branch
  - reuse existing tests where they cover the change; add a test only for a real verification gap; never a test that copies source strings or the implementation
  - a skill edit is checked by its affected contract and structure tests (`test/skill-rules.test.mjs`, `test/context-budget.test.mjs`)
- ARCH-11 [o] Verification tiers →=KIT-5
  - task, before each done commit: `npm run validate`
  - the task tier also runs the test files covering the changed modules with node --test, never the whole suite
  - batch, before code push or final completion: `npm run check`
  - CI, after code push: GitHub Actions CI on main pushes and pull requests
- ARCH-12 [o] Release ← a release needs a CHANGELOG entry and the extension's own version, so SETTINGS version is off
  - main moves only when the owner decides a release: raise the version and CHANGELOG on develop, then `vibe deploy`
  - fetch origin before raising a version: other devices release too
  - npm: `npm version patch|minor|major`; after CI passes on main, `release.yml` publishes only a version npm does not have, through Trusted Publishing (OIDC) with no token secret
  - VS Code extension: its own version in `vscode/package.json`; `release-vscode.yml` releases a new stable version as `vscode-vX.Y.Z` with the VSIX and its SHA-256; `publish-marketplace.yml` publishes that release
  - after each release push confirm CI, Publish and the npm version
  - publishing details (pinned npm, npm/cli#10078 workaround): `docs/design-notes.md`, section 배포 세부
- ARCH-13 [o] `site/` follows the README: the philosophy and name text change together, and the English and Korean pages keep one structure.
- ARCH-14 [o] GUSTA builds itself with the released CLI. ← a change to the loop must not break the loop that runs it
  - loops, units and workers run the globally installed release; never `npm link` the working copy for GUSTA runs
  - `.claude/skills/` and `.agents/` hold that release's install, refreshed by `/gusta update`; edits go to `skills/`
  - a change to `skills/`, `src/` or `bin/` reaches this repository's own runs only once it is released and installed

## chg
- r1 261221 initial
