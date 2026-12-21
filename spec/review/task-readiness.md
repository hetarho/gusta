---
gusta-kind: review
---
# REVIEW task-readiness
> st:converted@261222 | scope:vscode/chat/view/board.js | at:7b58092 | base:ARCH@2

## summary
- Make the Tasks count agree with what can actually start and keep held work visible.

## findings
- F1 [o] P2 vscode/chat/view/board.js:7–34: bug: taskOrder ignores ready false in monitor snapshots ← a blocked lane or a coordinator-only task can be presented as runnable →T004

## notes
- Local Yammy delegation for VS Code usability, two hours at ux. Approved for isolated testing only. The owner chooses what lands. 49 minutes left at approval, including independent review and package checks.
- Base 7b580929ff303800f8a40bd8d8bbc0509309dc87 on macOS, Node 26.8.1. Supplying the real task graph output for a blocked and a todo task in one lane plus an independent todo produced two ready rows with one eligible task.
- Render the actual board using blocked-lane and coordinator-only snapshots, including an older snapshot with no ready flag. Verify counts, guidance and grouping in both languages.
- Presentation only. Preserve task routing, execution, monitoring, conflict and dependency semantics.
- Result. In the six-task fixture the ready count dropped from three to one, matching the planner. For a single held task it dropped from one to zero. All rows remain visible.
- Independent review of the worker submission. The reviewer approved 380890ab5a29 after checking all 28 affected tests and 288 combinations of task states.
- Checks before the candidate is published. Task lint and `node --test test/vscode-board-ready.test.mjs test/vscode-chat.test.mjs` passed. Run the full ARCH batch on the isolated candidate. Final verification and approval travel with the candidate receipt.
- Limit. The rendered board was inspected with a Node VM. Older monitors without a ready flag continue to use the original classification.
