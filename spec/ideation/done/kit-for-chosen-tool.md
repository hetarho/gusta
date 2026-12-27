---
gusta-kind: ideation
---
# IDEATION kit-for-chosen-tool
> st:converted@261227 | stage:3 | A room lets the owner install GUSTA for a tool the project lacks it for, from the phone, instead of refusing the message with a step only a terminal can do

## vision
A project can have GUSTA for one tool only. A room still offers every signed-in and allowed tool, and a message to a tool without GUSTA in the project is refused with "Commit the GUSTA files for it on the land branch, then send the message again". The owner on a phone cannot do that step and has no button. The owner wants to be led to the install from the room, as for a missing or older GUSTA.

Owner's report (261227): chose a tool in a new conversation of a room whose project has GUSTA for another tool only, sent the first message, and got that refusal. The tool itself was signed in and allowed. Asked to plan the improvement.

## explored
- [o] The install is offered by a card with one button in the conversation whose tool lacks GUSTA. ← owner chose it (261227) over an install at the choice of the tool and over a mark alone
- [x] Installed by itself when the owner chooses the tool ← a tool chosen by mistake would leave a commit in the project
- [x] No install in the room, the tool only marked in the sheet ← the owner on a phone still could not install
- [o] The sheet of tools notes a tool the project has no GUSTA for, and it can still be pressed.
- [o] After a successful install what stands in the input box is sent by itself. ← the owner pressed send before
- [o] The install runs in the project's folder without a model call, adds the tool's files beside those the project has, commits GUSTA's own files alone and reaches the land branch, as the Install and Update button does.
- [o] The workspace of the conversation then takes the files from the land branch by itself, as today.
- [x] The same check for a delegated session routed to a tool without GUSTA in the project ← not part of this request: a unit carries its own skill in the prompt and reads only the skills it routes to from the folder; left as an inbox suggestion

## shape
- flow: owner chooses a tool → sends a message → project has no GUSTA for it(card with Install for <tool> → CLI, no model call → result) → workspace takes it from the land branch → the turn begins
- v1: the card and its button in a room's conversation, the mark in the sheet of tools / not: removing a tool's GUSTA from a project, installing for every tool at once, the lobby

## views
- -

## prototype
- -

## domains
- [o] HYPER: HYPER-46 — a conversation whose tool has no GUSTA in the project leads the owner to install it for that tool →HYPER
- [o] HYPER: HYPER-38 — the sheet of tools says which tool the project has no GUSTA for →HYPER

## open
- -
