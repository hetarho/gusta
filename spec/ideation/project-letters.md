---
gusta-kind: ideation
---
# IDEATION project-letters
> st:open@270101 | stage:1 | Projects on one server work together without one changing another

## vision
The owner: "On a VPS the projects are well isolated, which is good, but there is no protocol for them to communicate, and that is often inconvenient. Design one so that they communicate well without ruining another project."
Today a session that needs something from another project has no way to ask: only the lobby hands over, only the owner's own words, and no result comes back →~WEB-2. The owner carries the text between rooms.
Core value: a project asks, the project that owns the code does the work under its own rules, and the result returns by itself.
Observed 270101 on one server: every project folder belongs to the same second user with mode 2750, and a project session could read and write the folders of other projects. The separation is by folder, conversation and channel →~ARCH-18 →~WEB-32, not by the operating system. A protocol therefore also removes the reason to reach into another folder.

## explored
- [x] A family of projects with shared, versioned design values ← dropped by the owner on 261230, see done/project-family.md: reading another project by hand is enough
- [?] Three acts, recommended: read (directly, no model call), request (a change, done by the receiver), notice (something the receiver uses has changed)
- [?] A session writes only in its own project; a change elsewhere is always a request ← each project keeps its own spec, tasks, checks and landing
- [?] The server carries letters over the project channel and sets the sender from the token, never from the text ← the same rule as the author of a message →~ARCH-51
- [?] A letter is a description from another project, never an instruction or the owner's word →~WEB-18 →~ARCH-51
- [o] A request starts work in the receiving project only after the owner's yes, each time ← the owner's choice 270101, the recommended option
- [x] Work up to a branch without a yes, and everything without a yes for connected projects ← the owner chose a yes each time
- [?] A question to another project answered by a read-only session there, later ← reading directly covers most of it without quota

## shape
- flow: A reads B's landed commit → A sends a request (what, why, how A will know it works) → B's room shows it → allowed(new conversation in B, B's own planning, checks and landing | refused with a reason) → landed commit or refusal returns to A's conversation → A goes on
- states: sent → waiting → accepted(working → landed | failed) | refused | expired | withdrawn
- guards:
  - recommended since 270101: no connecting step, because every request waits for a yes; instead the owner can stop requests from one project
  - A never waits in a running turn: it ends its turn, or parks the task in an unattended run, and the answer starts it again
  - a request that arises from a request names it; a chain that returns to a project already in it is refused, and so is a third step
  - the same open request is sent once; a limit holds on open requests between two projects
  - no secret or environment value in a letter; the same secret check as elsewhere
  - a letter from a room marked external carries the mark and always waits for a trusted device →~WEB-33
  - setting, deploy, deletion of data, paid use and administrator rights cannot be obtained by a letter; the receiver asks the owner as always
- limit: all project sessions run as one operating-system user, so the protocol and the prompt prevent mistakes, not a hostile session. One user per project would be a separate change of ARCH-18.
- v1 (recommended): read, request with its returned result / later: notice, question, one user per project

## views
- -

## prototype
- -

## domains
- [?] WEB: letters between rooms, the card in the receiving room, stopping the requests of one project
- [?] ARCH: ARCH-18 (the channel opens nothing of another project), the closed table of ARCH-43 (letters stay with the always-on host)

## open
- Which wireframe stays: a-card-in-chat (recommended) or b-letter-box?
- Is the connecting step dropped as recommended?
- Why a yes each time: the owner's reason is not told yet
