---
gusta-kind: ideation
---
# IDEATION chat-file-upload
> st:converted@261231 | stage:2 | Files such as zip and pdf can be attached in chat for the agent's work, and their storage cleans itself up

## vision
The web client's chat takes images only. The owner wants to give the agent files it can work from, such as a zip or a pdf, without uploads filling the server's disk.

## explored
- [o] Files are attached in the same input box as photos ← one place to attach
- [o] Uploaded files are cleaned up automatically ← the owner asked that they must not take much space
- [o] Limits: 50 MB a file, 10 files a message, 1 GB a project ← the owner confirmed the proposed rules
- [o] Removal: 7 days after the last message of the conversation, and the oldest first when the project is over 1 GB; never a file of a waiting message or of work that runs ← the owner confirmed the proposed rules
- [o] Storage: outside the tracked files of the project, never committed unless the owner asks for the file to go into the project ← the owner confirmed the proposed rules
- [o] Handling: the server does not unpack an archive; the agent unpacks what it needs into a temporary folder with a size limit, which is removed with the file ← the owner confirmed the proposed rules

## shape
- flow: owner picks files → upload with progress → send → agent reads the files by path → files removed at the limit, the message keeps their names
- v1: lobby and rooms of the web client, any file type / not: editing or previewing a file in the client

## views
- [o] a-self-cleaning: a file stands on its message with the days it is kept, and only its name stays after it is removed → chat-file-upload/a-self-cleaning.html
- [x] b-file-shelf: a list of the project's files with keep and delete ← it adds a screen to manage, and the owner wants the files to clean up by themselves

## prototype
- -

## domains
- [o] WEB: attaching files, limits and what the message shows (WEB-11, WEB-23) →WEB
- [o] ARCH: storage of uploaded files and their automatic removal (ARCH-33) →ARCH

## open
- -
