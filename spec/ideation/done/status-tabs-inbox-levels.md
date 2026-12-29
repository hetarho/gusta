---
gusta-kind: ideation
---
# IDEATION status-tabs-inbox-levels
> st:converted@261229 | stage:3 | The owner sees where the project stands in three tabs and settles the inbox by level

## vision
The owner said on 261229: a report is not something a person can read; judge whether it is worth keeping for search, and drop it if not. Files are kept only where they raise quality. The inbox is too hard to read and to judge.
Measured on 261229 in this project: 97 reports, 16 MB on disk. Their `decided` sections hold 35,079 lines, of which 670 are distinct: each report copies the whole inbox again. The inbox holds 808 lines: decided 577, suggest 181, parked 50.

## explored
- [o] Drop session reports: no new file, the saved ones deleted, the row in Live gone ← 98 % of the decided lines are copies, an old line reads like a current rule and misleads a search, and Git history keeps the old files
- [o] What reads reports today gets another source: an unfinished session (`openReports` in vibe status), the link of a notice, the decided and parked lines that gusta-create-toolkit reads ← they are the only machine readers with a use
- [x] Keep reports for a limited time ← a session that goes on needs only the state of the unfinished one, not a history
- [o] The view Live becomes Status with the tabs Progress, Live and Change Log ← the owner named the three tabs; Status covers all three
- [o] Progress: the lanes at work and how many tasks are left. Live: the address, the version and the state. Change Log: one entry for each deploy, loaded as the owner scrolls ← the owner's words
- [o] A drawn chevron icon in place of the text sign, at every place that uses it ← the sign looks squashed
- [o] The menu loses New conversation, Yammy and Past conversations ← each is reachable elsewhere
- [o] Every setting, of the project and of all projects, says in up to three lines what it is and what a change does; a short one stays short
- [o] Inbox levels, 1 = the owner must judge because it steers the product. Proposed four: 1 product direction, cost, deletion, privacy, security · 2 what a user sees or feels · 3 quality, speed, upkeep · 4 a record
- [o] An entry begins with why it needs a choice and what the product becomes, with the detail below
- [o] Three answers: approve, reject, detail in Chat. Approve all for one level, never for level 1
- [o] Guards for the answers ← accepted with the choice of b-one on 261229: the CLI puts cost, deletion, privacy and security at level 1 whatever the session says; reject on a decided line that is already built makes a request to change it; approve all first says how many stay as they are and how many become new tasks, and can be taken back; the saved lines are graded once by a session
- [o] Tasks are written by the strongest model of the account with the most quota left, and implementation goes to fitting agents ← the owner asked for this on 261229; each task names its `run:`

## shape
- flow: Status → Progress | Live | Change Log; menu → inbox → level → approve | reject | Chat
- v1: all of the above / not: a view across projects

## views
- [o] b-one: a level is picked, one entry is shown large with its reason, result and detail, and a judgement leads to the next → status-tabs-inbox-levels/b-one.html
- [x] a-list: the levels fold in one list, each with approve all ← the owner chose one entry at a time

## prototype
- -

## domains
- [o] ARCH: session reports removed, level and wording of an inbox line (ARCH-47, ARCH-48, ARCH-49) →ARCH
- [o] WEB: WEB-43, WEB-44, WEB-45, WEB-48, WEB-54, WEB-55, and the chevron as WEB-63 →WEB

## open
- -
