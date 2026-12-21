---
gusta-kind: ssot
gusta-parent: KIT
gusta-first: [2, 4, 6]
---
# SKILL Skill design
> r1 | How the shipped skills are divided and written.

## decisions
- SKILL-1 [o] The kit ships 23 skills: 16 spec skills, 2 entries (`gusta`, `gusta-yammy`), 4 meta skills (`gusta-config`, `gusta-init`, `gusta-update`, `gusta-send-issue`) and `gusta-create-toolkit`. `test/skill-rules.test.mjs` checks the count and the entries.
- SKILL-2 [o] One role per skill
  | skill | role |
  |---|---|
  | gusta | guide: picks one skill and hands over |
  | gusta-start | start conversation: hands work to `vibe loop` units (a request argument as a planning unit) and judges the receipts; never implements, plans or repairs itself |
  | gusta-sketch | planning host: makes the idea concrete stage by stage in conversation; never edits product code |
  | design-mode | design host: changes only the code the person describes |
  | create-ssot, update-ssot | planner |
  | create-task, implement-task | engineer |
  | review-task | reviewer of a submitted commit |
  | doc-review | meaning-preserving editor |
  | create-narrative | writer |
  | create-toolkit | toolkit author |
  | manage-work | work-group coordinator |
  | self-improve, self-improve-remote | improvement coordinator (Yammy, PR) |
  | improve | host of a large improvement; the user adopts |
  | review-code | refactoring proposer; the user adopts |
- SKILL-3 [o] A proposal converts through its owner: an adopted review-code finding becomes tasks through gusta-sketch; a policy change found by doc-review goes to gusta-update-ssot.
- SKILL-4 [o] Common rules: all 16 spec skills carry the same five lines; rule 1 differs only in gusta-create-architecture and gusta-sketch. Change them all together; `test/skill-rules.test.mjs` enforces it.
  - each skill keeps its own questioning style per cfg.level (expert, mid, novice)
- SKILL-5 [o] SKILL.md bodies are written in Korean →~SPEC-7
- SKILL-6 [o] Context budget: a skill sentence is paid every time it loads.
  - a skill holds only what the model does: commands, order, judgment, output
  - never write CLI internals or a rule the CLI enforces through its refusal message; the refusal is the instruction at that moment. When moving a rule into a CLI message, confirm the message really says it
  - send a rare path to `references/` and leave one line saying when to read it
  - before adding a sentence for one incident, find one to delete. A deleted rule leaves no trace ("no longer …")
  - shrink by deleting duplicates, background and CLI-enforced rules; never by merging sentences or moving a prohibition or default into parentheses or a line end
  - one actor and at most three rules per bullet, at most 300 characters per line, one name per concept
  - text that always loads for a reader keeps what to do now, what not to do and what to do on failure
  - `test/context-budget.test.mjs` checks sizes by load frequency: cut duplicates first; when a required step, exception or check would be lost, raise only that limit with the measured evidence

## chg
- r1 261221 initial
