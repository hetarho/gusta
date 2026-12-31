# Engineering study

A maintainer tool that compares ways of assigning work on small synthetic projects (EVAL-1 to EVAL-6). It is not part of the published kit. Checks, CI and ordinary conversations never start a live run.

There are two studies:

- **engineering**: one strong model given the request directly, against the installed GUSTA workflow. Aids can be added one at a time.
- **coordination**: a quick coordinator against a strong reference, with one fixed expert.

Every command needs `--out <study folder>` outside this repository and writes only there. Reading copies for live calls are temporary folders that are removed after each call. Run the commands from the repository root. Below, `run` stands for:

```sh
run() { node scripts/engineering-eval/run.mjs "$@"; }
```

## Try it without a model

```sh
run example --out /tmp/pilot-example
run replay --out /tmp/pilot-example
```

`example` runs both engineering controls and a coordination comparison with made-up answers, changes, times and grades: plan, project copies, both changes, decisions, blind packets, reports. `replay` rebuilds every record from its kept artifacts and fails when an observation differs. The records are marked `fixture`, the reports start with **SIMULATED EXAMPLE**, and neither a simulation nor a replay is ever ranked.

## What is in a study folder

| Path | Content | Share |
|---|---|---|
| `plan.json` | the frozen plan with digests of cases and grading rules | yes |
| `packets.json` | blind packets | the assessor only |
| `shared/` | reports as Markdown and JSON, without message text, paths, accounts or session IDs | yes |
| `sessions/` | project copies, handoffs and session files | no |
| `private/` | records, transcripts, snapshots, attempts, the grading key | no |

## Plan

`run plan --out <folder> --config <file>` freezes the study. Bounds are required and hold for the whole plan. A changed choice needs a new folder.

```json
{
  "study": "coordination",
  "cases": ["display-single", "display-drift", "save-unknown"],
  "conditions": ["fast-ondemand", "reference-ondemand"],
  "repetitions": 3,
  "roles": {
    "fast": { "tool": "claude", "model": "sonnet", "effort": "medium" },
    "reference": { "tool": "claude", "model": "opus", "effort": "high" },
    "expert": { "tool": "codex", "model": "gpt-6.3-astra", "effort": "high" }
  },
  "bounds": { "calls": 120, "elapsedMs": 7200000, "fileBytes": 200000 }
}
```

The combinations are one example, not a recommendation. Use the exact names that `gusta agents --json` lists. Another study can hold Fable or Opus as the expert, or try another quick coordinator; change one role at a time. Omit `cases` for all five.

- `*-ondemand`: the coordinator decides whether to call the expert.
- `*-prescribed`: both coordinators get the same recorded review and no expert is called. Every case needs recorded advice (`display-single`, `display-drift` and `save-offline` have it).

## Live coordination

This starts paid model sessions on your accounts. Run it yourself, never from a worker or a check.

```sh
run live --out <folder> --dry-run   # checks the pinned routes, calls no model
run live --out <folder> --live
```

- Tool, model and effort must be allowed by the project's agent policy (`--root <project>`, this repository by default). A refused combination makes its rows `unavailable` and starts nothing.
- Time starts at the request and includes routing and assembly.
- Every launch counts, retries and failures too. The tool may send a malformed answer back once, so two launches are reserved before each call. A study therefore stops when fewer than two are left.
- At the session limit, the deadline or Ctrl-C, the running call is ended and every remaining trial gets an `incomplete` row. A killed run counts with its reservation, and its trial is not repeated.
- The coordinator's folder is empty. Only the expert gets the project files. A session that changes its folder fails its row.

Reading only is asked for, not enforced by a sandbox on every tool, and a Codex reader keeps the MCP servers of its own setting. Use an account and machine setup without private servers, instructions or learned preferences: what the machine adds reaches both conditions.

## Direct and GUSTA sessions

Use an engineering plan. The two controls get the same files, request, constraints and implementer.

```json
{
  "study": "engineering",
  "cases": ["display-single"],
  "conditions": ["direct", "current"],
  "repetitions": 3,
  "roles": { "implementer": { "tool": "codex", "model": "gpt-6.3-astra", "effort": "high" } },
  "workflow": {
    "policy": { "tools": ["codex", "claude"] },
    "routing": { "reviewer": { "tool": "claude", "model": "opus", "effort": "high" } }
  },
  "bounds": { "calls": 60, "elapsedMs": 14400000, "fileBytes": 200000 }
}
```

For each trial, in plan order:

1. `run prepare --out <folder>` makes `sessions/<trial>/change-1` with `project/`, `handoff.json` and an empty `session.json`.
2. Copy `project/` to a place where the session can see nothing else of the study, such as a container, and copy the result back afterwards. Other trials hold later requests.
3. For `current`, run `node <this repository>/bin/gusta.mjs install` in the project first. Its `spec/SETTINGS.md` already turns `push`, `session-push` and `coord-push` off. Keep them off and add no remote. Land the finished work in the project.
4. Start a fresh session with the planned model and effort. Give it the contents of `handoff.json` as the request; use `/gusta <request>` (`$gusta` in Codex) for `current`. Answer a question only with the frozen owner fact of the case, and record it as an `owner-answer` event.
5. Fill in `session.json`, then run `run prepare --out <folder> --trial <n>` again. It keeps the first result and makes `change-2` on it. Use another fresh session for that change.
6. `run import --out <folder> --trial <n>` checks the hidden behavior and writes the record.

```json
{
  "origin": "session",
  "requestAt": "2026-01-01T09:00:00Z",
  "completedAt": "2026-01-01T09:06:30Z",
  "launches": 1,
  "sessions": [{
    "role": "worker",
    "requested": { "tool": "codex", "model": "gpt-6.3-astra", "effort": "high" },
    "dispatched": { "tool": "codex", "model": "gpt-6.3-astra", "effort": "high" },
    "confirmed": { "tool": "codex", "model": "gpt-6.3-astra", "effort": null },
    "usage": null,
    "elapsedMs": 390000
  }],
  "events": [{ "type": "delivery", "at": "2026-01-01T09:00:07Z", "role": "worker", "id": "a", "text": "I will change the one label." }],
  "tools": [{ "at": "2026-01-01T09:00:20Z", "role": "worker", "name": "shell", "detail": "sed -n 1,20p src/labels.mjs" }]
}
```

- `requested` is what you asked for, `dispatched` what the tool was given (Claude runs `ultra` as `max`), `confirmed` what the provider reported. Leave anything unobserved `null`.
- Take tool records and times from the session's own log. Every role that acted needs its own entry in `sessions`.
- `origin` is `session`, `prompt-replay` for instructions pasted into a prompt, or `simulated`. Only `session` can count as `direct` or `current`. A `current` run also needs the installed kit of the planned version and a tool record of GUSTA in both changes.
- Missing provenance gives an `unmeasured` row that names what is missing.

When a bound is reached, `prepare` writes the remaining rows as `incomplete`. To stop earlier, end the session and use `run stop --out <folder> --reason cancelled`.

## A real conversation

A headless call returns only at the end, so it has no first response time. To measure one, talk to the coordinator yourself and import the messages with the times of one clock:

```sh
run import --out <folder> --trial <n> --session chat.json
```

```json
{
  "origin": "session",
  "requestAt": "2026-01-01T09:00:00Z",
  "launches": 1,
  "sessions": [{ "role": "coordinator", "requested": { "tool": "claude", "model": "sonnet", "effort": "medium" }, "dispatched": null, "confirmed": null }],
  "events": [
    { "type": "delivery", "at": "2026-01-01T09:00:01Z", "role": "coordinator", "text": "Hello!" },
    { "type": "delivery", "at": "2026-01-01T09:00:06Z", "role": "coordinator", "text": "I will change the one label every screen uses." },
    { "type": "recommendation", "at": "2026-01-01T09:00:20Z", "role": "coordinator", "text": "Change priceLabel only." }
  ],
  "decision": { "action": "proceed", "scope": "minimal", "rationale": "One rule already." }
}
```

The assessor credits the second message (`d2`), not the greeting. Add `review-start` and `review-end` events and a `review` object when an expert was called. Live chat and completion-only runs get separate reports. The latter still answers the questions about referrals and judgement.

## Grade and report

```sh
run packets --out <folder>                       # give packets.json to an independent assessor
run grade --out <folder> --grades grades.json    # [{ id, verdict, evidence, firstUseful, findings }]
run report --out <folder>
```

Export packets after the last trial. `report` prints the outcome of each comparison, or why the data cannot answer it.

## What each comparison isolates

| Comparison | What differs | What it cannot tell |
|---|---|---|
| `current` / `direct` | the whole method | which part of the method helped |
| `current-context` / `current` | better context | the effect of checks or an index |
| `context-checks` / `current-context` | risk prompts | whether they help without the context |
| `context-index` / `current-context` | the code index | the value in a large project |
| `context-both` / `current-context` | checks and index together | the share of each |
| `fast-ondemand` / `reference-ondemand` | the coordinator, its referrals included | judgement apart from the choice to refer |
| `fast-prescribed` / `reference-prescribed` | judgement after the same review | speed and referral |

## Limits

- Small synthetic cases and few repetitions describe these runs, not a general rate. A plan with fewer than three repetitions is never ranked.
- A provider that does not confirm the model and the effort leaves its rows unmatched, and the report says so. The live driver reads both from the session file that Claude or Codex writes under the account that ran. The file shows the setting the tool applied, not what the provider did with it. For `agy`, a missing file or two settings in one session the effort stays unknown and the comparison inconclusive.
- Session files are written by the maintainer. The checks find missing evidence, not a false statement.
- Blind packets mask known names. The files a workflow leaves behind can still show how the work was done.
- A result changes no route, setting or skill. A change to the product is a separate decision.
