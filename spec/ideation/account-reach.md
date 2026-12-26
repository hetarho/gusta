---
gusta-kind: ideation
---
# IDEATION account-reach
> st:open@261224 | stage:1 | Every account of the accounts view can be used wherever the owner works

## vision
The owner: "the method does not matter: once an account is registered, it can be used everywhere". The owner explicitly allowed GUSTA to move a sign-in between the owner's machines.
The owner wants the accounts shown in the accounts view to be usable "on any server". Today an agy sign-in serves the lobby alone, and each machine keeps its own sign-ins.

## explored
- [o] Every room of one server uses every account, agy included ← ARCH-18 keeps a tool whose sign-in cannot be shared in the lobby alone; whether agy's sign-in can be shared without the rest of its profile is not measured
- [o] One sign-in serves every machine, with GUSTA moving the credential ← changes ARCH-16 (GUSTA never reads, stores or copies a credential); the owner said yes on 261224; two machines refreshing one sign-in is not measured
- [?] Rooms, shape A: share agy's sign-in alone, as claude and codex do ← needs a credential location apart from the profile; agy's refresh renames over the token's own path, so a link does not survive; not measured
- [?] Rooms, shape B: the agy account lives with the project user alone, and the lobby does not run agy ← one sign-in, nothing shared with the administrator, ARCH-18's boundary unchanged; the lobby loses agy
- [?] Rooms, shape C: each user keeps its own agy sign-in, so the owner signs in twice for the same account ← nothing shared; against "registered once, used everywhere"
- [?] Rooms, shape D: share agy's whole folder and start lobby sessions with profile settings off ← how agy loads commands from its profile is not measured; a missed path gives a project administrator rights
- [x] Machines share the list of accounts (tool and label) and the owner signs in once per machine ← the owner wants one registration to serve every machine

## shape
- Rooms: measure whether agy's sign-in can be shared with the project user without the rest of its profile, then open agy to rooms. If only the whole folder can be shared, the owner decides again.
- Machines: no channel between two machines exists today except the Git remote, which must not carry a credential. A narrow machine-to-machine identity is new.
- Machines, three shapes found: (1) the owner sends one account from machine X to machine Y over an authenticated channel, both keep the long-lived sign-in; (2) X alone refreshes and Y receives a short-lived token at the start of a turn; (3) the sign-in stays on X and Y runs its sessions on X.
- Recommended order: measure how each tool's server treats one sign-in refreshed from two machines. If both stay signed in, build (1). If one is signed out, build (2) for the tools that allow it.
- GUSTA still never shows a credential and never writes one to a log, a report or Git.
- v1 excludes merging usage and limits between machines.

## views
- -

## prototype
- -

## domains
- [?] ARCH: ARCH-16 (one machine, never reads or stores a credential) and ARCH-18 (a tool whose sign-in cannot be shared runs in the lobby alone)
- [?] HYPER: HYPER-5 (an identity between servers), HYPER-10 (send and receive in the accounts view), HYPER-13 (where to sign in again), HYPER-17 (fixed commands)

## open
- Does a tool's server rotate the refresh token and refuse the earlier one? Needs two machines with the same sign-in.
- Which machine receives a sign-in when it runs no hyper server?
- The owner asked on 261226 to review opening agy to rooms (a room reported agy as not installed and signed out while the accounts view showed it signed in). Which of shapes A to D? Recommended: measure A, and fall back to B when no separate credential location exists. Asked, not answered.
- The accounts view does not mark an account that serves the lobby alone, and a room's coordinator explains it as not installed. Fix with whichever shape is chosen, or alone when none is.
- For agy in project rooms: the tool is not installed for the project user, and its token refresh replaces the token file at its own path. A measurement needs administrator rights and a signed-in disposable profile.
