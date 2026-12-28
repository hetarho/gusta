---
gusta-kind: review
---
# REVIEW confirm-clear-choice
> st:converted@261222 | scope:vscode/chat/view/gallery.js vscode/README.md | at:7b58092 | base:ARCH@2

## summary
- Make it clear how to undo a saved choice without discarding any options or work.

## findings
- F1 [o] P2 vscode/chat/view/gallery.js:131–162: unchecking the last saved option disables Save and hides Clear, while the separate Clear action takes effect immediately ← the same intent can lead to a dead end or an accidental change →T006

## notes
- Local Yammy delegation for VS Code usability, two hours at ux. Approved for isolated testing only. The owner chooses what lands. 23 minutes left at approval, including independent review and package checks.
- Base 7b580929ff303800f8a40bd8d8bbc0509309dc87 on macOS, Node 26.8.1. An existing VM fixture reproduced a disabled save control after unchecking the sole saved option. The Clear action with unchanged selection sent a clear request without confirmation.
- Compare the request log, keyboard focus and options in the real gallery script before and after the last untick. Check cancel, stale revisions, errors, and the single-choice variant.
- Use the existing clear action and revision check only. Keep options and work, persistence, sharing policy, trust and discard flows unchanged. Test on local fixtures only.
- Result. All four new interaction cases failed on the base and passed after the change. Clearing through either path now requires confirmation and sends one revision-bound request. The initial focus is Cancel.
- Independent review of the worker submission. The reviewer approved cb642cfd791f after verifying the confirmation, cancellation, revision changes and existing save flow in 41 affected tests.
- Checks before the candidate is published. Task lint and `node --test test/vscode-gallery.test.mjs test/vscode-chat.test.mjs` passed. Run the full ARCH batch on the isolated candidate. Final verification and approval travel with the candidate receipt.
- Limit. Only fixtures exercised the selection and late-result paths. No live choices, actual device sync or editor UI were exercised.
