---
gusta-kind: ideation
---
# IDEATION account-reach
> st:ready@261226 | stage:1 | Every account of the accounts view can be used wherever the owner works

## vision
The owner: "the method does not matter: once an account is registered, it can be used everywhere". The owner explicitly allowed GUSTA to move a sign-in between the owner's machines.
The owner wants the accounts shown in the accounts view to be usable "on any server". Today an agy sign-in serves the lobby alone, and each machine keeps its own sign-ins.

## explored
- [o] Every room of one server uses every account, agy included: the owner signs in a second time for rooms (shape C) ← the owner chose it on 261226 over measuring a shared sign-in: the lobby must use the tool too, signing in twice is acceptable, and reaching the goal matters more than the extra step
- [o] One sign-in serves every machine, with GUSTA moving the credential ← changes ARCH-16 (GUSTA never reads, stores or copies a credential); the owner said yes on 261224; two machines refreshing one sign-in is not measured
- [x] Rooms, shape A: share agy's sign-in alone, as claude and codex do ← not chosen; needs a credential location apart from the profile; agy's refresh renames over the token's own path, so a link does not survive; not measured
- [x] Rooms, shape B: the agy account lives with the project user alone, and the lobby does not run agy ← not chosen, and shape C covers it when the owner signs in for rooms alone; one sign-in, nothing shared with the administrator, ARCH-18's boundary unchanged; the lobby loses agy
- [x] Rooms, shape D: share agy's whole folder and start lobby sessions with profile settings off ← not chosen; how agy loads commands from its profile is not measured; a missed path gives a project administrator rights
- [x] Machines share the list of accounts (tool and label) and the owner signs in once per machine ← the owner wants one registration to serve every machine

## shape
- Rooms: written to ARCH r41 and HYPER r48, tasks T473 to T476.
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
- [?] ARCH: ARCH-16 (one machine, never reads or stores a credential) for the machines part. The rooms part is in ARCH-16 and ARCH-18 at r41.
- [?] HYPER: HYPER-5 (an identity between servers), HYPER-10 (send and receive in the accounts view), HYPER-17 (fixed commands) for the machines part. The rooms part is in HYPER-10 and HYPER-13 at r48.

## open
- Does a tool's server rotate the refresh token and refuse the earlier one? Needs two machines with the same sign-in.
- Which machine receives a sign-in when it runs no hyper server?
