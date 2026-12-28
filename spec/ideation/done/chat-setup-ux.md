---
gusta-kind: ideation
---
# IDEATION chat-setup-ux
> st:converted@261222 | stage:3 | Settle blocking settings in Chat sheets and show commands as readable chips instead of text instructions.

## vision
Chat shows setting blockers as plain text ("set agents with this command, then run again"). Example: a Yammy request for UX work in the editor returned a report that agents is unset and yammy-level is performance, followed by shell commands to type. The owner should decide in a sheet and continue the same request. Commands and formatting in answers should be easy to scan.

## explored
- [o] Check before sending: when agents is unset, a request that starts a GUSTA skill (Yammy mode, /gusta, /gusta-*) opens the setup sheet first; saving sends the held request ← no coordinator turn is wasted and the check is deterministic
- [o] Blocked card: a skill that stops on a setting records a setting suggestion through the CLI in the turn's private files; Chat shows a card under the answer that opens the sheet, saves and runs the request again ← request-dependent needs such as Yammy scope are known only to the coordinator
- [x] Card after the reply only ← spends a coordinator turn on a blocker Chat can see in advance
- [x] Check before sending only ← misses scope needs that come from the request text
- [o] agents sheet: availability from gusta agents, click order numbers the fallback order, nothing is saved until Save ← the tool list decides which paid tools run
- [o] Save to the project SETTINGS by default with an option for all projects (global) ← same place as gusta-init
- [o] Yammy scope sheet lists the five cumulative levels (performance, quality, design, ux, product) with one line each
- [o] Command chips and richer formatting: inline code as a chip, gusta and slash commands emphasized, headings, lists and link text rendered
- [x] Command chips only ← headings and links would still show raw markup
- [o] Commands in answers are copied or inserted into the composer, never run ← Chat never takes commands from model output

## shape
- flow: send GUSTA request → check settings(ready → send | agents unset → setup sheet → save → send held request) · answer → setting suggestion → card → sheet → save → run request again
- v1: agents and yammy-level sheets, suggestion card, command chips, headings, lists and link text / not: a general settings editor, running commands from answers, opening links

## views
- [o] compact: one setup sheet for tool order, Yammy scope and save location; a suggestion card under the answer; accent command chips with copy or insert into the composer → chat-setup-ux/compact.html
- [x] guided: a two-step sheet, a scope staircase, terminal command blocks and a bar docked above the composer ← more clicks, the docked bar competes with the approval area and short commands take a whole line

## prototype
- [x] code-variants: compare running code side by side ← no behavior or performance question remained after the compact view

## domains
- [o] ARCH: Chat decisions for setting checks, suggestion cards and answer formatting next to ARCH-7 and ARCH-8 →ARCH

## open
- -
