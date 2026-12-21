# Repository instructions

Read [CLAUDE.md](CLAUDE.md) for the repository structure, skill invariants, checks and release procedure.

Keep this package independent of every target project. Do not embed a target project's name, business concepts, rules, actual task IDs or decision IDs in source, skills, templates, examples or tests. Generalize observed failures into reusable workflow behavior. Anonymize external measurement identifiers while preserving the recorded metrics and limitations.

<!-- gusta:begin managed by gusta: do not edit inside this block (gusta-update rewrites it with "gusta agent-block"); write project rules outside it -->
## GUSTA

This project is built spec-first with GUSTA. `spec/` is the source of truth and code follows it.

- `auto-call: on`. For a request to plan, build, change, fix, review or configure this project, the first skill to invoke is `gusta`, with that request (`/gusta <request>`, `$gusta <request>` in Codex) — even when a skill named `gusta-*` describes the request exactly: `gusta` hands off to it. Invoke a `gusta-*` skill yourself only when the user names it or a GUSTA skill running in this conversation calls for it. Answer a question directly, without `gusta`: asking what, why, how, where things stand or for an opinion changes nothing. Also skip `gusta` in a conversation where a GUSTA skill is already running and in a session the gusta CLI started (its prompt carries its instructions). Implement only on a child branch. For an explicit `/gusta-yammy` (`$gusta-yammy` in Codex), invoke that skill directly. Save independent proposals and integrate only the user’s selection.
- Do not change behavior covered by a `spec/ssot/` decision without updating the spec first. Never assume branch names: branch, push, deploy and version behavior comes from `spec/SETTINGS.md`.
- Never start a browser or run E2E/Playwright-style tests in this session — not one affected spec, not for evidence — and write no new E2E spec unless the task's acceptance names it. Automated E2E runs in CI only, at product stage production only; the single local path is `vibe check --heavy`, which the CLI allows at production alone.

<!-- gusta:end -->
