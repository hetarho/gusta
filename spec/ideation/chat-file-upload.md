---
gusta-kind: ideation
---
# IDEATION chat-file-upload
> st:open@261231 | stage:1 | Files such as zip and pdf can be attached in chat for the agent's work, and their storage cleans itself up

## vision
The web client's chat takes images only. The owner wants to give the agent files it can work from, such as a zip or a pdf, without uploads filling the server's disk.

## explored
- [o] Files are attached in the same input box as photos ← one place to attach
- [o] Uploaded files are cleaned up automatically ← the owner asked that they must not take much space
- [?] Proposed limits: 50 MB a file, 10 files a message, 1 GB a project
- [?] Proposed removal: 7 days after the last message of the conversation, and the oldest first when the project is over 1 GB; never a file of a waiting message or of work that runs
- [?] Proposed storage: outside the tracked files of the project, never committed unless the owner asks for the file to go into the project
- [?] Proposed handling: the server does not unpack an archive; the agent unpacks what it needs into a temporary folder with a size limit, which is removed with the file

## shape
- flow: owner picks files → upload with progress → send → agent reads the files by path → files removed at the limit, the message keeps their names
- v1: lobby and rooms of the web client, any file type / not: editing or previewing a file in the client

## views
- -

## prototype
- -

## domains
- [?] WEB: attaching files, limits and what the message shows (WEB-11, WEB-23)
- [?] ARCH: storage of uploaded files and their automatic removal (ARCH-33)

## open
- Which wireframe is kept: a-self-cleaning or b-file-shelf?
- Are the proposed limits and the removal after 7 days right?
