---
gusta-kind: review
---
# REVIEW recover-chat-draft
> st:converted@261222 | scope:vscode/chat/host.cjs | at:7b58092 | base:ARCH@2

## summary
- Resume writing after a connection failure without retyping or sending a message.

## findings
- F1 [o] P2 vscode/chat/view/main.js:196–204: bug: reconnect discards unsent text even when the host carries the same chat ← a temporary interruption can lose the request →T002

## notes
- Local Yammy delegation for VS Code usability, two hours at ux. Approved for isolated testing only. The owner chooses what lands. 93 minutes left at approval, including independent review and package checks.
- Base 7b580929ff303800f8a40bd8d8bbc0509309dc87 on macOS, Node 26.8.1. In a Node VM, type a Korean draft, go offline, reconnect to the same chat and receive a ready state. The input becomes empty. The host already distinguishes carry and reset in vscode/chat/host.cjs:156–170.
- Replay the same events in the view and verify which transitions the host marks. The draft should survive exactly one matching transition. No automatic send. Other conversations start clean.
- Use only internal ephemeral view state. Preserve existing history, coordinator permissions, image limits and host to CLI messages. Do not store draft data or carry it across projects.
- Result. Seven reconnect scenarios failed on the base and passed on the candidate. Three additional probes confirmed that losing image support or lowering image limits no longer consumes the unsent draft.
- Independent review of the worker submission. The reviewer approved a38c57274c60 after checking changed image capabilities, 51 affected tests and eight limit probes.
- Checks before the candidate is published. Task lint and `node --test test/vscode-reconnect.test.mjs test/vscode-yammy.test.mjs test/vscode-chat.test.mjs` passed. Run the full ARCH batch on the isolated candidate. Final verification and approval travel with the candidate receipt.
- Limit. Only in-memory drafts are kept. If also selecting the independent image candidate, align its coordinator-switch fixture with the host generation signal before combined verification. The GUI was not observed.
