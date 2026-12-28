---
gusta-kind: review
---
# REVIEW bind-draft-images
> st:converted@261221 | scope:vscode/chat/view/main.js | at:7b58092 | base:ARCH@2

## summary
- Keep a pasted or dropped image with the message being composed even when preparation is slow.

## findings
- F1 [o] P1 vscode/chat/view/main.js:156–175: bug: the asynchronous queue can outlive the draft and deliver its image on a later request ← a fast send can change what the user shares →T001

## notes
- Local Yammy delegation for VS Code usability, two hours at ux. Approved for isolated testing only. The owner chooses what lands. 118 minutes left at approval, including independent review and package checks.
- Base 7b580929ff303800f8a40bd8d8bbc0509309dc87 on macOS, Node 26.8.1. A Node VM deferred image decoding during paste. Enter sent the first message without the image. The next send included it. A generation reset also let a late image appear. An attached image with the dollar-prefixed Yammy alias was sent as a command.
- Drive the real webview script with controlled decoding and encoding. Expect zero early sends or stale attachments, then one explicit send with the intended image. Check queued files, failed preparation and the valid image-only path.
- Keep transport, limits, access, persistence and unrelated commands unchanged. Stop on any cross-draft attachment. GUI layout remains unobserved.
- Result. Eight image scenarios failed before the fix and passed afterward. A held Enter sent one premature request before the correction and zero afterward. Pressing it again sent one complete request.
- Independent review of the worker submission. After correcting held Enter, the reviewer approved f0849bec00e4. No remaining findings.
- Checks before the candidate is published. Task lint and `node --test test/vscode-images.test.mjs test/vscode-yammy.test.mjs test/vscode-chat.test.mjs` passed. Run the full ARCH batch on the isolated candidate. Final verification and approval travel with the candidate receipt.
- Limit. The VM controls decode timing and cannot demonstrate the actual visual placement of the status.
