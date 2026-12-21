---
gusta-kind: ssot
gusta-parent: VISION
gusta-first: [1, 2, 9]
---
# KIT How the kit runs work
> r1 | Working principles every GUSTA skill and CLI path enforces in a target project.

## decisions
- KIT-1 [o] When goals conflict, keep this order: docs first, then fewer tokens, then fast implementation. A later goal is never dropped because of an earlier one.
- KIT-2 [o] Docs first: the spec is the first-class document. SSOT, STATE and tasks change before code.
  - document state goes to `spec/STATE.md`
  - session records go to SESSIONS.md on the coordination branch, only through `vibe` commands
  - the state of a person interacting now (an open design) stays in that checkout's Git directory (`src/interactive-state.mjs`)
- KIT-3 [o] Fewer tokens
  - read only the blocks needed: brief, excerpts, summary output
  - a fresh session per unit; no model call while waiting
  - the coordinator hands exploration, implementation and review to fresh sessions and takes back only conclusions
  - skill sentences cost tokens too →=SKILL-6
- KIT-4 [o] Fast implementation
  - a task runs only small deterministic checks of its change's impact
  - the full check runs once on a fixed integration candidate when every live participating session is ready; a session whose changes overlap no other does not wait (`--solo`)
  - after a failure only the failed and affected scope is checked again
  - a long loop runs the full check of a fixed commit in the background every few tasks (phase gate) and fixes a failure in the next step; it is an early warning only, and the final gate and time reservation stay
- KIT-5 [o] Verification: `skills/gusta-start/references/verification.md` is the canonical contract.
  - implementation always happens on a child branch; gusta-start and both self-improve skills work in a dedicated worktree
  - automatic E2E exists only at product stage production and runs only in CI →!ARCH-1
  - report only the acceptance, evidence and not-run items that actually happened
- KIT-6 [o] Work groups: the lane is the unit of assignment, review and integration.
  - a unit starts only after all of its outside deps are integrated
  - cycles between units are blocked at planning time
  - mechanical gates (integration, group verification) run in the CLI in the background
  - details: `docs/design-notes.md`, section 원칙 세부
- KIT-7 [o] Delegation has no path that waits for a person.
  - the only question is one failed start preflight; afterwards a recommended option, `vibe inbox add` and the report
  - billing, data deletion, personal data and security policy, and hard-to-reverse work, are parked
  - a permission prompt is a question too
  - the CLI sets a headless session's permission, tools, model and MCP from SETTINGS (`permission-mode`, `agents`, `headless-mcp`) and the task's `run:`
  - design mode is never part of delegation
- KIT-8 [o] Landing
  - one commit per task; work copies go to the remote with `session-push` (default on); landing follows `land`, `land-via` and `push` (default off)
  - when a session ends or stops, everything needed to continue is on the remote ← no device may hold resumable work alone
  - land advances only through a shared fixed candidate
  - the coordination branch is pushed at every event (`coord-push`)
  - planning documents: the SETTINGS plan branch is canonical (`vibe plan-sync`, `vibe plan-push`); for the same T### the first push wins
- KIT-9 [o] Project independence: no target project's name, domain, business rules or real task or decision IDs in code, skills, templates, examples or tests. ← the kit ships to every project
  - cases enter only as general rules; external measurements are anonymized
  - this repository's own spec IDs (T###, `<ID>-n`) count as a target project's and never appear in `skills/`, `src/`, `bin/` or `test/`
- KIT-10 [o] A target project keeps its product stage and support scope (environments, versions, exclusions, review point) in one approved ARCH decision. Canonical: `skills/gusta-create-architecture/references/product-support.md`.

## chg
- r1 261221 initial
