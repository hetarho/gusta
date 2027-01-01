---
gusta-kind: ideation
---
# IDEATION project-letters
> st:converted@270101 | stage:3 | Projects on one server work together without one changing another

## vision
The owner: "On a VPS the projects are well isolated, which is good, but there is no protocol for them to communicate, and that is often inconvenient. Design one so that they communicate well without ruining another project."
Today a session that needs something from another project has no way to ask: only the lobby hands over, only the owner's own words, and no result comes back →~WEB-2. The owner carries the text between rooms.
Core value: a project asks, the project that owns the code does the work under its own rules, and the result returns by itself.
Observed 270101 on one server: every project folder belongs to the same second user with mode 2750, and a project session could read and write the folders of other projects. The separation is by folder, conversation and channel →~ARCH-18 →~WEB-32, not by the operating system. A protocol therefore also removes the reason to reach into another folder.

## explored
- [x] A family of projects with shared, versioned design values ← dropped by the owner on 261230, see project-family.md: reading another project by hand is enough
- [o] Read directly, ask for a change by letter, get the end back ← the receiving project keeps its own spec, checks and landing
- [o] The owner allows each letter ← the owner's choice 270101
- [x] Work up to a branch without a yes, and everything without a yes for connected projects ← the owner chose a yes each time
- [x] A step that connects two projects first ← each letter waits for a yes anyway; the letters of one project can be stopped instead
- [x] Notices of a change, questions to another project and one operating-system user per project: deferred to ideation/project-letters-later ← not needed for the first useful result

## shape
- flow: read the landed code → letter → card in the receiving room → allowed(a conversation of its own, own planning, checks and landing | refused) → the end returns to the sender → it goes on
- v1: read, letter, answer, end / not: notice, question, one user per project

## views
- [o] a-card-in-chat: the letter, its progress and its end are cards in the conversations → project-letters/a-card-in-chat.html
- [x] b-letter-box: letters gathered in a sheet of the menu, one at a time ← the owner chose the card in the conversation; a letter in a menu is noticed late

## prototype
- -

## domains
- [o] WEB: letters between projects, the card at both ends, notices and external sessions →WEB
- [o] ARCH: what the project channel gives of another project, letters in the closed table of the host →ARCH

## open
- -
