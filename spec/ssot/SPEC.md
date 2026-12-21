---
gusta-kind: ssot
gusta-parent: KIT
gusta-first: [1, 2]
---
# SPEC Spec document rules
> r1 | How the kit's spec documents are defined, checked and assembled into briefs.

## decisions
- SPEC-1 [o] FORMAT is the notation source. Parts that define one document change together.
  - document skeletons: the FORMAT skeleton line, the `assets/` templates and `src/spec-lint.mjs`
  - SETTINGS: the `src/settings.mjs` registry
  - SESSIONS: the `coord-doc` parser and its write-time validation
  - a change to the `spec/` structure adds one migration (`src/migrate.mjs`)
- SPEC-2 [o] A decision is a decision block: a head line plus indented sub-items or a table, never one long line.
- SPEC-3 [o] SSOT purity: `ssot/` keeps only the rules in force now (decisions, reasons, constraints, chg). The final checks of gusta-create-ssot and gusta-update-ssot change together.
- SPEC-4 [o] Lint has three layers.
  - error: structure violation
  - warning: consistency drift
  - review candidate: semantic quality; it never changes the exit code and gusta-doc-review judges it
  - a length signal counts the length of one line, never of a block
- SPEC-5 [o] One brief assembler (`assembleBrief`) builds every brief.
  - a decision travels as its whole block
  - `→!` and `→=` are followed to the end; a referrer is context and stays a reference
  - the model gets the task and its direct grounds first; a deferred block leaves its reason and a lookup on the same source
  - one source per brief: the working tree or one commit
- SPEC-6 [o] History: `tasks/done/` is kept but never grounds a current rule. Ideation records only the stages gusta-sketch finished and the ideas it deferred.
- SPEC-7 [o] Spec output documents, templates included, are in English. A document literal a skill quotes equals FORMAT's English value. Exceptions: NARRATIVE.md and `reports/` use cfg.lang.

## chg
- r1 261221 initial
