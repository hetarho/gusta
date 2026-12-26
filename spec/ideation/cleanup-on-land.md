---
gusta-kind: ideation
---
# IDEATION cleanup-on-land
> st:open@261226 | stage:0 | What GUSTA makes on a server goes away once its work has landed

## vision
The owner asked the lobby to look at the server for weak points in size and speed, "whether branches are only created and never deleted". The lobby measured on 261226 (GUSTA 0.26.2, 8 vCPU, 31 GiB, 387 G disk): worktrees 21 G in two days, 95 processes that never end holding about 5 G, 2,903 temp folders, five preview servers up for hours.
The owner's words: "worktrees, branches, preview servers and the like must all be deleted on the basis of landing on main". "If the room works, can it not hand over? Make a new chat and hand over there." "The hyper orchestrator must have nearly the same rights as the user."

## explored
- [o] A workspace, its branch and its preview go away once their work is in the land branch ← the owner said so on 261226; changes HYPER-41 (a conversation keeps its workspace for good, the server deletes no workspace)
- [o] A hand-over to a room whose last conversation works goes to a new conversation ← the owner said so on 261226; changes HYPER-2; `rooms.newConversation` and the conversation argument of `rooms.send` exist
- [?] What is removed of work that has not landed: nothing, or after an age with the owner's yes
- [?] Whether a landed branch is deleted on the remote too ← the lobby wrote "local and remote", the owner did not
- [?] What "nearly the same rights as the user" means for the lobby ← HYPER-2 and HYPER-17 say it never reads a project's files and never works in a project; ARCH-18 keeps administrator rights away from project text

## shape
- Scout findings, 261226, what removes nothing today:
  - chat workspaces and their `gusta-chat-*` branches: never removed, by HYPER-41.
  - preview worktrees: removed only when the branch is gone or landed after it was seen ahead. Not on an owner's close, a dead port or a failed start. A preview of the land branch itself never counts as landed. A squash or rebase landing is not seen.
  - integration worktrees: kept after a failed or conflicting gate.
  - `yammy/*` worktrees: removed only after a choice lands, never by prune. Plain `ab stop` keeps every variant. Variant servers have no time limit.
  - session worktrees: `vibe prune` skips them after a loop that ended with an error.
  - `.git/gusta/v1`: `loops/<tag>/` and `logs/check-*`, `logs/run-*` are never removed. No `git gc` runs anywhere.
  - version folders: an upgrade removes no older version.
  - `gusta-agent-*` temp folders stay when the adapter is killed.
- The 95 processes and most temp folders are leftovers of this repository's own tests, run by sessions on the server, not of the product: a fixture that ignores SIGTERM outlives `execFile`'s timeout, and several test files never remove their fixtures. The product's version probe sends no SIGKILL after its timeout.

## views
- -

## prototype
- -

## domains
- [?] HYPER: HYPER-2 (hand-over), HYPER-6 (when a preview closes and what closing removes), HYPER-41 (workspace lifetime), HYPER-21 (kept versions), HYPER-17 (the lobby's rights)
- [?] ARCH: ARCH-4 or ARCH-27 (what a landing removes), ARCH-18 (the lobby's rights)

## open
- What happens to a workspace whose work has not landed?
- Is a landed branch deleted on the remote too?
- What should the lobby be able to do that it cannot do today?
