---
gusta-kind: ideation
---
# IDEATION account-reach
> st:open@261224 | stage:0 | Every account of the accounts view can be used wherever the owner works

## vision
The owner wants the accounts shown in the accounts view to be usable "on any server". Today an agy sign-in serves the lobby alone, and each machine keeps its own sign-ins.

## explored
- [?] Every room of one server uses every account, agy included ← ARCH-18 keeps a tool whose sign-in cannot be shared in the lobby alone; whether agy's sign-in can be shared without the rest of its profile is not measured
- [?] One sign-in serves every machine, with GUSTA moving the credential ← against ARCH-16 (GUSTA never reads, stores or copies a credential); a security decision that needs the owner's explicit yes; two machines refreshing one sign-in is not measured
- [?] Machines share the list of accounts (tool and label) and the owner signs in once per machine ← changes no decision

## shape
- -

## views
- -

## prototype
- -

## domains
- [?] ARCH: ARCH-16 and ARCH-18

## open
- Which reading does the owner mean: every room of this server, every machine with the credential moved, or every machine with the list only?
- For agy in project rooms: the tool is not installed for the project user, and its token refresh replaces the token file at its own path. A measurement needs administrator rights and a signed-in disposable profile.
