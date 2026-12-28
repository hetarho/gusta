---
gusta-kind: review
---
# REVIEW history-keyboard
> st:converted@261222 | scope:vscode/chat/view/menus.js vscode/README.md | at:7b58092 | base:ARCH@2

## summary
- Find a saved conversation and resume it without leaving the keyboard.

## findings
- F1 [o] P2 vscode/chat/view/menus.js:39–69: Enter does nothing after filtering to a single result ← users have to tab or click after finding the chat →T005

## notes
- Local Yammy delegation for VS Code usability, two hours at ux. Approved for isolated testing only. The owner chooses what lands. 37 minutes left at approval, including independent review and package checks.
- Base 7b580929ff303800f8a40bd8d8bbc0509309dc87 on macOS, Node 26.8.1. With two saved chats and a unique Korean title fragment in the history search box, Enter left the dialog open with zero requests. Clicking the one match sent one request.
- Use the actual menu script in a Node VM, with two saved chats, the active chat and Korean query composition. Compare key events, focus and outbound conversation IDs.
- Keep existing explicit chat-switch, storage and trust semantics. No automatic navigation on typing or ambiguous matches.
- Result. With a single Korean title match, Enter now sends one conversation switch instead of zero. A click still sends exactly one. Composition and current-chat activation sent no switch. Arrow keys move focus between search and matching rows.
- Independent review of the worker submission. The reviewer approved d32631d5b218 after checking the interaction and 29 affected tests.
- Checks before the candidate is published. Task lint and `node --test test/vscode-history.test.mjs test/vscode-chat.test.mjs` passed. Run the full ARCH batch on the isolated candidate. Final verification and approval travel with the candidate receipt.
- Limit. The Node VM simulates keyboard events. Actual editor focus, native input methods and assistive technologies were not exercised.
