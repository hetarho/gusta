---
gusta-kind: ideation
---
# IDEATION room-progress-and-tool-choice
> st:open@261224 | stage:0 | The owner changes the orchestrator's tool at any time, and a room shows what is in progress instead of a long report

## vision
Two wants of the owner, said on 261224.
1. "Make the orchestrator choosable at any time." The sheet under the title lists only the models of the current tool, so the owner cannot move a conversation to another tool.
2. "There are Previews and Report now, and Report seems meaningless: it is a very long markdown file. Rather make a place where the work in progress can always be seen. Reports can be managed there too."
The owner also asked for a list of the work still being implemented, and got it in the conversation: nothing in the client shows it.

## explored
- [?] Tool choice in the same sheet as the model: the line under the title opens one sheet with the tools first and the models of the chosen tool below ← no new row or button in the header (HYPER-38)
- [?] The choice is per conversation, kept on the server, and applies from the next turn. A turn that works keeps its tool ← same rule as the model
- [?] Automatic stays the default and means the `orchestrator` setting and the `agents` policy (ARCH-15). A chosen tool is only for that conversation and writes no SETTINGS
- [?] After a change of tool the conversation continues from the saved history, as ARCH-12 already says. The sheet says so before the owner chooses ← the native session of the other tool cannot be continued
- [?] A chosen tool that reaches its usage limit: the conversation says so and stays on it, never moving by itself ← the owner chose it; automatic keeps the switch rule of the policy
- [?] A view "Progress" replaces the room's Report view: Chat, Previews, Progress (HYPER-10)
- [?] Progress shows, without a model call: the sessions that run now (loop, scout, worker, reviewer, with task, tool and model), tasks by state (working, done but not landed, left), what waits for the owner (questions, parked entries), the final check and the landing
- [?] Reports are rows at the end of Progress, newest first, each with its title, time and the short result. The long markdown opens only when a row is pressed
- [x] Keep Report as a view of its own ← the owner finds a long markdown file as a whole view meaningless

## shape
- flow: owner(line under the title) → sheet(automatic | tool → model) → next turn on that tool, from the saved history
- flow: owner(room → Progress) → running sessions | tasks | waiting for the owner | reports → row ⇒ its conversation, task or report
- v1: one room's progress / not: one view over every project on home, editing tasks from the view

## views
- -

## prototype
- -

## domains
- [?] HYPER-38: the choice names a tool and a model
- [?] HYPER-10: the room's third view is Progress
- [?] HYPER (new): what Progress shows and where it reads it
- [?] ARCH-12, ARCH-15: a conversation's own tool beside the setting and the policy

## open
- Go on with the recommended directions straight to the spec and tasks, or look at wireframes of Progress first?
- Does Progress belong to one room, or is there also one view over every project on home?
- Does a chosen tool stay when its usage limit is reached, or does the policy move the conversation?
