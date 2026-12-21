---
gusta-kind: review
---
# REVIEW follow-chat-replies
> st:converted@261222 | scope:vscode/chat/view/main.js vscode/chat/view/index.html vscode/chat/view/style.css vscode/chat/view/board.js | at:7b58092 | base:ARCH@2

## summary
- Let readers inspect an earlier answer while new text arrives and return to the latest message in one action.

## findings
- F1 [o] P2 vscode/chat/view/main.js:194–256: a reader away from the end has no direct return path and can lose focus when the response finishes ← long replies are hard to follow in a narrow panel →T003

## notes
- Local Yammy delegation for VS Code usability, two hours at ux. Approved for isolated testing only. The owner chooses what lands. 73 minutes left at approval, including independent review and package checks.
- Base 7b580929ff303800f8a40bd8d8bbc0509309dc87 on macOS, Node 26.8.1. With a simulated 1600 px transcript, 600 px viewport and scrollTop 250, the view stayed 750 px above the end with no return control, while focus moved to the composer after the reply.
- Run the real view with simulated scrolling, progress and state updates. Check uninterrupted reading, one explicit return and continued tracking during streaming. Include hidden and re-shown chat.
- Preserve generation boundaries, approval focus, the send protocol and normal following at the end. No GUI or screen reader claims.
