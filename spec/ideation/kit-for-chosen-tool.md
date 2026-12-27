---
gusta-kind: ideation
---
# IDEATION kit-for-chosen-tool
> st:open@261227 | stage:0 | A room lets the owner install GUSTA for a tool the project lacks it for, from the phone, instead of refusing the message with a step only a terminal can do

## vision
A project can have GUSTA for one tool only. A room still offers every signed-in and allowed tool, and a message to a tool without GUSTA in the project is refused with "Commit the GUSTA files for it on the land branch, then send the message again". The owner on a phone cannot do that step and has no button. The owner wants to be led to the install from the room, as for a missing or older GUSTA.

Owner's report (261227): chose a tool in a new conversation of a room whose project has GUSTA for another tool only, sent the first message, and got that refusal. The tool itself was signed in and allowed. Asked to plan the improvement.

## explored
- [?] Where the install is offered: a card with one button in the conversation whose tool lacks GUSTA (recommended, the same pattern as the held room) | installed by itself when the owner chooses the tool | no install in the room, the tool is only marked in the sheet
- [?] The sheet of tools marks a tool the project has no GUSTA for, with the reason, and it can still be pressed (recommended) | it cannot be pressed until installed | no mark
- [?] After a successful install the message that was refused is sent by itself (recommended, the owner already pressed send) | it stays in the input box as today
- [o] The install runs in the project's folder without a model call, adds the tool's files beside those the project has, commits GUSTA's own files alone and reaches the land branch, as the Install and Update button does. ← the existing path of the held room and of adding a project
- [o] The workspace of the conversation then takes the files from the land branch by itself, as today.

## shape
- flow: owner chooses a tool → sends a message → project has no GUSTA for it(card with Install for <tool> → CLI, no model call → result) → workspace takes it from the land branch → the turn begins
- v1: the card and its button in a room's conversation, the mark in the sheet of tools / not: removing a tool's GUSTA from a project, installing for every tool at once, the lobby

## views
- -

## prototype
- -

## domains
- [?] HYPER: HYPER-46 — a conversation whose tool has no GUSTA in the project leads the owner to install it for that tool; today "The server installs nothing there"
- [?] HYPER: HYPER-38 — the sheet of tools says which tool the project has no GUSTA for

## open
- Where is the install offered: a card with a button, by itself at the choice of the tool, or a mark only?
- Is the refused message sent by itself after the install?
- Does a delegated session routed to a tool without GUSTA in the project need the same check? To be read from the code before stage 4.
