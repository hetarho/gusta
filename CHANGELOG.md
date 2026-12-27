# Changelog

## 0.26.7

Released: 2026-12-27.

- The buttons of a coordinator's question in a Hyper conversation stay pressable when a line of the server follows the question. They still lock once the owner answered or the coordinator answered again, and a saved conversation that is opened again follows the same rule.
- The accounts view of a Hyper server shows each Codex account's used share, the share that is left and the reset time. The usage is read through `account/rateLimits/read` of `codex app-server` and recorded where routing's switch rule reads it.
- Usage is recorded per window with its reset time, and an account has a pace: the unused share of its longest window per day until the reset. Among a tool's accounts under the switch rule, routing takes the one with the highest pace. `vibe loop` and `work run` read the pace at each dispatch.
- `gusta accounts refresh` reads the usage and reset times of every signed-in account. `gusta agents` and `gusta accounts list` show each account's reset. The first routing of a day starts the read on a machine without a Hyper server, and a Hyper server reads every account once a day and on a refresh request.
- Two tests that failed now and then under load wait for the event they depend on: a rooms test removes its folder only after the stopped run ended, and the owner view test awaits the end of a move.
- Known limits: the choice buttons were not looked at on a screen. No real Codex account was read: the reply follows the schema of codex-cli 0.180.0. With a line of the server after an open question, the hint to answer shows its plain text. `gusta accounts refresh` was not run against the real tools. The lobby, the embedded chat and `vibe ab` still order accounts by the pace of the time their catalog was built.
- These changes passed the full test suite together and each task was reviewed by a second session.

## 0.26.6

Released: 2026-12-27.

- An external device that closed its browser opens the same session on a Hyper server again, with no code and no approval, until the session ends. The session cookie lives for the session's idle time and is set again at each use. The server's record still decides whether a session is valid.
- The idle time of an external session also offers 24 hours, beside 30 minutes, 1 hour, 4 hours and 8 hours.
- A project names the environment values its product needs with `gusta hyper live values --set` or `publish --values`. The server keeps each name, description and whether it is needed, and answers Live and a publish request with each value's state, never with a value. An entry that leaves `needed` out counts as needed.
- The values sheet of a Hyper room lists each value on one line and shows one alone with its description. Live and a waiting publish card say how many needed values are empty, and the card's count follows a save, a delete and a new list without a reload.
- A project added by a Hyper server carries GUSTA's files in a commit of their own from the start. When the install or its commit is refused, the project stays added and `gusta hyper add` prints the reason.
- Known limits: none of this was looked at in a browser or on a phone. Whether a real browser keeps the session cookie over a close and reopen was not observed. A restart of the server still ends every external session.
- These changes passed the full test suite together and each task was reviewed by a second session.

## 0.26.5

Released: 2026-12-27.

- A device whose external session on a Hyper server ended by its idle time reconnects without a new code. For 24 hours the external page shows Reconnect beside the code entry. A press asks the trusted devices, and the owner's approval starts a new session with the scope, the lobby reading and the idle time of the ended one. Both screens show the same confirmation number and the device's label.
- The right to reconnect ends with a log-out, an end or a removal from a trusted device, a refused request, 3 requests in a row without an answer, a disconnected external host name and a restart of the server. The external access section lists the devices that may reconnect and removes one or all.
- A trusted device with notifications on shows a system notification for a waiting reconnect request. Pressing it opens the external access section of Settings.
- A Hyper server keeps Claude Code, Codex and agy at their newest version. Each tool's own update stays on, and once an hour the server updates a tool whose copy stayed behind the newest published version for more than 24 hours, only while no work goes on. The `hyper-tools-update` setting is `on` by default, and `off` stops what the server does by itself.
- The lobby's Settings shows each agent tool's installed and newest version and updates at a press. The owner also updates by hand in a terminal or by asking in the lobby, with the setting at `off` too. A notice is posted for a tool still behind after 3 days and for a tool that does not start or lost a sign-in after an update.
- During an update of the agent tools a message, an approval and a command sent to the lobby or a room wait and go on by themselves after it.
- A session writes the text of an inbox line in the owner's language, cfg.lang. `vibe inbox rewrite` replaces the text of saved lines in one write, and a request to translate the inbox is carried out through it.
- The Live view of a Hyper room lists the owner's connected host names before the address under the preview base.
- Known limits: none of this has run on a real Hyper server yet. The reconnection was not tried from a real external device, and no agent tool was updated by a real server with this version. "End all" in the external access section ends the active sessions and leaves the list of devices that may reconnect, which has its own button.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone.

## 0.26.4

Released: 2026-12-26.

- What GUSTA creates for a piece of work goes away once that work is in the land branch. `vibe prune` covers session worktrees, integration candidates, Yammy candidates and the unchosen variants of a decided comparison, with their branches here and on the remote, and it runs after a loop that ended with an error too. A landing by squash or rebase counts as landed.
- Nothing that holds work is removed: a worktree with a changed or untracked file, one in which a session works, a candidate or variant the owner has not decided on, a branch GUSTA did not create, and a remote branch that moved since GUSTA pushed it all stay. `prune-branches: false` keeps every branch and worktree.
- A Hyper server removes a conversation's workspace and its branch once its work has landed, it holds no changed file, no turn works in it and its conversation had no message for one hour. The conversation stays, and its next message makes a new workspace. The list of past conversations marks the workspaces that hold work not landed, with size and age, and the owner removes one there after a confirmation.
- A Hyper server runs the removal for every project at its start and every hour, and tells the room in one line what was removed and what was kept.
- A preview loses its worktree however it closes. A preview whose server no longer runs closes, and a preview of the land branch closes when nobody opened it for 24 hours. A comparison's previews close when its choice is recorded.
- Run records under the project's Git directory are removed 14 days after their work landed, and Git's own maintenance runs after a removal.
- A Hyper upgrade keeps the running version and the one before it and removes older version folders.
- A hand-over from the Hyper lobby to a room whose last conversation works opens a new conversation there, where it used to be refused.
- A probe of a tool that ignores its time limit is killed. The tests remove their folders and end their fixture processes.
- Known limits: none of this has run on a real Hyper server yet, so what the first hourly removal frees there is not measured. Leftover processes and temporary folders of earlier test runs are not removed by this version. The lobby's wider rights are not part of it.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone.

## 0.26.3

Released: 2026-12-26.

- The install lock `.gusta-lock.json` carries no install time. Two installs of the same version with the same files write the same lock, so a release and a Hyper update that both wrote it merge without a conflict. An existing lock loses the value at the next install.
- A Hyper update takes the remote land branch before it commits, and commits nothing when the installed files are already on the branch. It commits nothing past a blocked move and keeps a newer GUSTA that the remote already has.
- The close mark of the update notice in the Hyper lobby sits in the corner of the card, where it stood in a row of its own under the words.
- Known limits: when the local and the remote land branch have moved apart or the remote cannot be read, the update commits as before, and locks of two different versions can still conflict. No real Hyper update has run with this change yet.
- These changes passed the full test suite together and each task was reviewed by a second session, except the close mark, which no second session reviewed. None of them was looked at in a browser or on a phone.

## 0.26.2

Released: 2026-12-26.

- A tool whose sign-in cannot be shared between the two users of a Hyper server has two sign-ins on one account: one for the lobby and one for rooms. A room runs the tool from the project user's own sign-in, and each sign-in works without the other.
- The accounts service starts, reports and removes the sign-in for rooms. Removing the account removes that sign-in too.
- The Accounts card of such an account shows a line for the lobby and a line for rooms, each with its state, its account and its sign-in button.
- A project session that lacks the sign-in for rooms says so and points to Accounts, where it used to report the tool as not installed.
- `gusta accounts` is the short form of `gusta agents accounts` and lists the accounts without arguments.
- The sign-in relay keeps credentials out of what the owner sees: a value after a credential label, a quoted value, a quoted label, an Authorization header and a credential that arrives apart from its label.
- While a chat turn waits for `vibe loop` or `work run`, its plan carries each running task, its phase and the count of finished tasks. The plan sheet of a room shows one line for each under the current step, and the pill of a wide window shows the first.
- A turn that stays open for background work is named as waiting. The pill says that it waits for delegated work and the sheet shows the time waited.
- A turn in which the session answers several times shows and saves each answer by itself with its time, also after a reload.
- Text that arrives inside the update limit reaches the screen even when nothing follows it.
- Known limits: nobody has signed a tool in for rooms on a real server yet, so `agy login` as the project user is not measured. Sign-in notices are not split between the lobby and rooms: a sign-in on one side also clears the notice of the other.
- These changes passed the full test suite together and each task was reviewed by a second session, except the fix to the first review of the rooms' sign-in, whose review did not run. None of them was looked at in a browser or on a phone.

## 0.26.1

Released: 2026-12-26.

- The Hyper lobby gets a notice only for what the owner has to know: a question, a rights or publish request, the end of a run, a failed turn, an account switch, an expired sign-in, and a preview or a published version that failed. An ordinary answer and a turn the owner stopped post none, and earlier notices of ordinary answers are no longer shown. Nothing is deleted.
- A room is marked unread from its results, without a notice. The room list carries the newest ended turn or run of each room.
- The notice panel has a button that marks all notices read at once. It is shown while a notice is unread.
- Home lists the rooms of each group by their last chat, the latest first, and every room row shows its day and time.
- The model control stands in the input box, in the lobby and in a room's Chat view, and the header's title is a name only. The header and the tab line stay in place while the owner reads and types.
- Delegated sessions run at the tool's own setting by default. `<tool>:difficulty` in `agents-models` keeps the routing by difficulty, and `<tool>:<model>` is unchanged. The `agents` sheets of the web client and of the editor's Chat show three choices: the tool's setting, by difficulty and one model. Model names carry the version the tool reports.
- A saved model that the tool no longer lists is shown as no longer listed and can be cleared.
- `gusta work scout --effort` runs each scout at exactly that effort, or refuses the whole command before a session starts and names the efforts the model takes.
- A project's GUSTA update in a Hyper room reaches the land branch in a commit of its own, and the card says whether it did. A workspace that holds work of its own takes GUSTA's files from the land branch in one commit on its branch. A workspace's own change to one of those files refuses the step, and the message names the file.
- A line told between two turns stands between them when the clock shows one time for both.
- Known limits: a room's unread mark for an ordinary answer is lost when more than 20,000 later events were recorded before the server restarts. The land branch steps of a GUSTA update were not run on a server with two users. A time on home is worded when it is drawn, so today turns into yesterday at the next redraw.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone.

## 0.26.0

Released: 2026-12-26.

- A Hyper room hosts the project's product on the server itself, in a fourth view, Live. One commit of the release branch is built and started beside the running version, and it takes over the address only after it answers. A version that fails to build or does not answer leaves the running one in place, and the view says why.
- Live shows the product's card, the publish button with the count of commits ahead, and rows that open sheets for host names, environment values, earlier versions and build records. The last five published versions are kept and the owner returns to one of them. Stop and start are in the view.
- Only the owner's press publishes. A project session asks with `gusta hyper live publish`, and the conversation shows a card with the commit, the count ahead and the commands when they change. The card has two answers, publish and not now. `gusta hyper live status` reads the state.
- A product answers under `live--<project>` of the preview domain and under host names of the owner's inside the zone of the saved DNS token. The server makes the DNS record and the certificate, and a name that fails to connect is not opened. Disconnecting the preview domain closes the product's names too.
- Environment values are entered in Live and kept on the server only. The client lists their names and never shows a value again. Build records and the product's output are shown with saved values masked. A session working in a project on the same server could read the values from the running product, and the sheet says so.
- A request reaches a product only over a connection that the product's own service unit holds. The server needs `ss` with cgroup support for that check, and `gusta hyper doctor` reports it as `port-owner`.
- Removing a project stops its product and removes its host names, kept versions and saved values.
- The web client wears smoked glass in all four themes: one type scale, tabs like browser tabs, the status and the plan in a pill outside the conversation, and notices as toasts. The owner's messages stand at the right and the answers at the left. Previews and Progress have a new-conversation button in the header, and the header takes a second line where larger text leaves no room.
- The conversation tabs and the Yammy line stay in sight on a phone, and the mark of a working conversation turns while it works.
- The server has no limit of open previews. The `hyper-preview-limit` setting is gone, and a line left in a settings file is ignored.
- Known limits: hosting was checked by unit tests only. Real service units, real DNS, proxy and certificates were not run. Live does not wear the smoked glass yet apart from its text sizes. The Live button publishes the tip of the release branch at the press, which can hold commits that arrived after the count was read. A publish notice sends no push notification. In rare orders of events, the line that tells a publishing's end stands one turn off when a conversation is reopened, and a card can lose its outcome-unknown note after a lost answer.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone.

## 0.25.15

Released: 2026-12-25.

- Progress in a Hyper room is a dashboard. Four counts stand on top: to choose, can start, in progress and finished. A count shows its part alone, and chips inside a part switch between kinds. The part that opens first is the first one with lines.
- The count to choose holds only what blocks work: questions, rights requests, parked items, answers waited for and candidates not chosen yet. Provisional decisions and proposals stand under their own chips and are not counted.
- A task can start when every task before it has landed and no session holds it. A blocked task names what blocks it: the earlier task, a parked item or the session holding it.
- A pick opens a conversation with the request prepared and sends nothing. Starting a task or choosing a candidate fills an empty conversation, or a new one, and text already in the input box stays in front. A provisional decision or a proposal opens the decision box at its kind.
- While the connection is lost, the buttons that start a task or choose a candidate are hidden. A room that needs a GUSTA install or update shows no start button.
- Known limit: a server of an earlier version reports 0 for can start and blocked. A candidate chosen on another device can show as not chosen until this server syncs.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone.

## 0.25.14

Released: 2026-12-25.

- A version move in Hyper waits until no conversation of the lobby or of a room is answering. The 10 minute cut is gone, and a turn is cut only when the owner says so. No new turn begins from the start of a move until the new version has passed its start check. Messages sent meanwhile wait with their photos and are delivered in order afterwards.
- While a move waits, the lobby says so in one line, with the version and the conversations it waits for. A button beside it starts the move now and asks once more first, naming the answers that would be cut.
- A move back to a version that does not know waiting messages keeps their text and photos. The next version that knows them shows them again, in the lobby also after its conversation opens. It does not send them by itself, and withdrawing one puts its text and photos back into the input box.
- A move away from a running server of an earlier version starts no turn between the last look at its answers and the restart, and waits for a project's GUSTA install or update to end.
- Known limit: the update from 0.25.13 or earlier to this version is still run by the earlier version. It waits for the lobby's answer for at most 10 minutes and can cut a turn of a room, so start that update while no room answers.
- Hyper wears the night gallery look. Every view stands on its theme's wall tile with a lit band behind the header and a still lamp over what scrolls, and answers, cards and sheets have paper grain. Answers and cards hang in a slim dark frame, the primary button is a brass plate, choices and secondary buttons are tickets, and sheets carry one gilt rail. Theme samples, the pairing page, the external page and empty lists wear the same staging.
- Known limit: a panel colour changed by hand in the lobby is covered by the wall tile.
- In a room the tool and the model stand before the status under the title, so they stay readable beside a long status.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone, and freezing an earlier server before a restart was not run on a real service.

## 0.25.13

Released: 2026-12-25.

- A room in Hyper reads its preference context and saves its settings sheet as the project user. The server no longer fails with a permission error on the private record of recent choices.
- A test guards the server paths that open a project's runtime files, so one that uses the server's own rights fails there.

## 0.25.12

Released: 2026-12-25.

- An answer's table is drawn as a table in Hyper. A table wider than the phone scrolls sideways inside itself.
- A message with photos sent while a turn works is no longer refused. It waits with its photos and is delivered with them when the turn ends. Withdrawing it puts the text and the photos back into the input box.
- Messages sent during one turn each show their answer below them, while the turn works and after the conversation is read again. Earlier they stacked above one joined answer.
- A turn that was stopped, failed or was cut by a restart keeps the text it had written, with how it ended below it.
- A room has a button for a new conversation in its header. The photographs at the top of the lobby and in an empty conversation are gone.
- A device that still shows the client of another version reloads itself once when it meets the server. The text being typed and its photos are kept, and the first page is no longer stored by the browser.
- Opening a conversation asks the server only for events after the turns it shows, not from the first one. A read that fails or is not answered is tried again by itself, and the conversation says meanwhile that it may be behind.
- Text that a turn is still writing is checked for secret values before it is sent or saved, also across a message read in the middle of the turn.

## 0.25.11

Released: 2026-12-25.

- Hyper has four themes taken from the website: walnut, midnight, forest and ebony. Walnut is the default, and the earlier clay look is gone. You choose the theme in the lobby's Settings and the server keeps it, so every device shows the same one. Large titles use the website's serif, and the wallpaper photographs dress the pairing and external entry pages, the top of the lobby and empty states.
- A room has one menu button at the top right. It opens a sheet with the project's settings, the inbox, Yammy, a new conversation and past conversations.
- Every GUSTA setting can be read and changed in Hyper: a project's in its room, the global ones in the lobby's Settings. Choices are button groups, on and off are switches. Changing the permission mode or a push, landing or deploy setting asks once before it saves. Saved settings are the ones new sessions run.
- A room shows the project's inbox in a sheet, filtered by kind. You can mark an entry as seen there, and answering or changing a decision puts the text into the input box.
- A room whose project has no GUSTA, or an older one than the server runs, shows a card in place of the input box with one button to install or update. The button runs without a model and commits GUSTA's own files alone. Work that is running goes on.
- A workspace opened before this release keeps its `land`, `push` and `plan` settings after the update, and unsetting one of them there changes that key alone. A push that was turned off can no longer come back this way.
- Known limit: `gusta migrate` run in a workspace that took over `push: false` from its project can still write `push: true` to `spec/SETTINGS.md`. Check that file after a migration.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone.

## 0.25.10

Released: 2026-12-24.

- In Hyper, the lobby and each room hold several conversations at once. The open ones are tabs, and a button at the end of the tab line lists every past conversation, which you can read to its first message and continue. Every further conversation of a room works in a workspace of its own.
- Opening a conversation loads its newest messages first and earlier ones as you scroll up. A long conversation no longer replays from its first event.
- The sheet under a conversation's title now chooses the orchestrator's tool as well as its model, at any time. A change of tool continues the conversation from its saved history, and a tool you chose is never left for another one by itself.
- A room's third view is Progress instead of Report: what waits for you, the sessions that run now, the tasks, the landing and the reports as short rows that open the whole report.
- Sessions merge each finished task into an integration branch, and the last session closes the work: it runs the full check once, repairs what fails and lands. A session no longer waits for sessions that began later, and a final check no longer waits for other sessions.
- These changes passed the full test suite together and each task was reviewed by a second session. None of them was looked at in a browser or on a phone.

## 0.25.9

Released: 2026-12-24.

- A message you send while Claude is answering reaches it at once in more cases. A Claude session that stays open after its answer, for example while a background run goes on, now takes your message. A message no longer waits because a turn was just starting or closing, or because an earlier message was waiting.
- Codex sessions that only read, such as reviewers and scouts, start without the Codex sandbox, and GUSTA checks what they left in the checkout. On a Linux server that forbids the sandbox, every Codex review used to fail without reading the commit and asked for a change.
- Recording a taste no longer makes a project's `spec/STATE.md` or `spec/TASTE.md` readable by its owner alone. On a Hyper server with two users, the room could not open after that.
- In Hyper, a rights request cut by a server restart ends as interrupted, not failed, and a finished rights card stands where the conversation tells its end.
- These changes passed the full test suite together. The Codex change was reviewed by a second session. The others were not: their reviews failed on the sandbox this release works around. None of them was looked at in a browser or on a phone.

## 0.25.8

Released: 2026-12-24.

- In Hyper, a message you send stands in the conversation at once, marked "Sending", and you can write the next one right away. Messages reach the server in the order you sent them. If the server refuses one, it returns to the input box with its photos and the reason. If the connection drops, GUSTA checks after reconnecting whether the message arrived. One that did not arrive returns to the input box and is not sent again by itself.
- Other presses in Hyper answer at once too. Stop shows "Stopping", a waiting message you take back is gone, and a new conversation or a Yammy run closes its sheet and shows the result. Buttons that answer a request, or change accounts, access, memory or the version, show "In progress" until the server confirms. When one fails, the earlier state is back with the reason.
- Room notices open in a panel from the top of the lobby, in place of the bottom sheet. Unread notices are a stack of cards: swipe a card away, press the button or use the left and right arrow keys to mark it read and see the next. The All tab lists every notice by day. Each device remembers what was read on it.
- In a room, the Yammy button stands on its own line above the input box and says why when it cannot be pressed. The plan shows its count and a progress bar. Times read in hours, minutes and seconds.
- Sheets in Hyper rise and leave smoothly, and buttons respond while pressed. With the reduced-motion setting of the device, they only fade or change at once.
- Stopping a run no longer changes the Git author of later commits. When the stopped project had no author, GUSTA used its own for that project and kept it for other projects of the same server, and for an author you set afterwards. Hyper on Linux with its two users was not affected.
- These changes passed the full test suite together. None of them was looked at in a browser or on a phone.

## 0.25.7

Released: 2026-12-24.

- Hyper can notify a paired device when a project needs you or work ends, also while the client is closed. Turn it on for each device in Settings; the client must be open over HTTPS. A notification is sent when a room asks a question or offers option buttons, a project asks for administrator rights, a run ends or a turn fails. It shows the project's name and which of these happened, never the question, the answer or other project text, and pressing it opens the room. It works in browsers that use Google's push service, such as Chrome on Android. The [setup guide](https://github.com/hetarho/gusta/blob/main/docs/hyper-setup.md) covers the steps and what that service sees.
- You can choose the model that answers in the lobby and in each room. The line under the title names it, and pressing it lists the models of the current tool with Automatic, the tool's own setting. A change applies from the next turn in the same conversation, holds on every paired device and stays after a restart. An external session has no model control.
- External access ends by use, not by a fixed length. A session stays open while you use it and ends 30 minutes, 1 hour, 4 hours or 8 hours after the last use, as chosen with its code. Before, it ended at its length or after 15 minutes without an action. A page left open does not count as use.
- A session GUSTA starts gets a model and an effort that fit its work when no task `run:` names them. It used the tool's own setting before. Scouts run on a mid-size model at medium effort, comparisons on a mid-size model at high effort, and loop units on a larger model at high effort. This can change the usage and speed of unattended work. An explicit `--model`, the `agents-models` setting and a task's `run:` still come first. The Chat coordinator and the lobby keep the tool's own setting.
- `gusta work scout --difficulty simple|normal|hard` sets how strong a scout is. A scout that fails or returns nothing runs once more on another tool or a stronger model within the same time limit.
- Every session of one `vibe ab` comparison runs on the tool, model and effort of its first session, also on another device. When an account reaches its limit, the next account of the same tool goes on. When the combination cannot run, the command stops before it starts a session and gives the reason and the reset time.
- GUSTA commits on a machine where Git has no author. It uses its own author for that command and the sessions it starts, says so once with the commands to set yours, and changes no Git configuration. The commits of a project update carry your configured author.
- Two loops that run at once no longer give their repair tasks the same number, and a loop follows its task when a merge renumbers it.
- These changes passed the full test suite together. None of them was looked at in a browser or on a phone, and no notification was sent through the real push service.

## 0.25.6

- In Hyper and VS Code 0.3.21, you can answer a coordinator's question with a button or type your own answer.
- During a response, Claude can receive a follow-up immediately. The chat shows when the message is passed on and when Claude reads it. Messages waiting for the next turn can still be withdrawn.
- The branch preview instructions explain how to serve the project on the assigned port and reach its API over HTTPS.
- The [Hyper setup guide](https://github.com/hetarho/gusta/blob/main/docs/hyper-setup.md) covers installing Node.js and npm on a fresh Ubuntu 26.04 or 24.04 VPS.

## 0.25.5

Released: 2026-12-24.

- An upgrade of the hyper server finds a version published moments ago. The install step asks the npm registry again and no longer trusts a cached package list, which had ended the upgrade in the step install.
- A move that restarts the server (a promotion or a return to the previous version) waits up to 10 minutes while the lobby is answering, and the upgrade progress line says so. This holds for an upgrade started by the button too.
- A lobby or room turn that a restart cut off shows as cut off with its reason after the next start, where it stayed as working. The prod service unit ends the agents of lobby turns when the server stops; a server gets this unit when a promotion writes the unit file again.
- External access: a trusted device can give a temporary, limited session to a device outside the private network, under a host name of your own. It is off until you connect a host name in Settings or with `gusta hyper external connect`. A session needs a one-time 8-digit code and an approval on the trusted device, covers only the projects you choose, and ends after its length (30 minutes to 8 hours) or 15 minutes without an action. The steps and limits are in `docs/hyper-setup.md`.
- The website and both READMEs name four places to use GUSTA: skills in other CLIs, the VS Code extension, the terminal UI and hyper.
- These changes passed the full test suite. The upgrade changes did not run on a real server.

## 0.25.4

Released: 2026-12-23.

- Room notices in the lobby of the hyper web client open in a bottom sheet. The lobby shows one line with the number of notices above the conversation, and pressing it opens the sheet, where a long list scrolls inside the sheet. The sheet closes by its close button, a press outside or Escape. A room, report or accounts link opens that screen and closes the sheet. The update notice stays in the lobby as before.
- The upgrade report and the always-allowed list in the lobby may take up to half the screen height, where they were cut at about a quarter.
- This change passed the full test suite and was not looked at in a browser.

## 0.25.3

Released: 2026-12-23.

- A project room of the hyper web client has a new-conversation button at the right end of its header, the same as the lobby's. The next message starts a fresh coordinator session without the earlier conversation, which stays in the project's saved history. Files, branches, tasks, reports and previews are untouched. The button is dimmed with the reason while a turn or run works.
- A room's header has a Yammy button. Its sheet asks how many hours the run takes (1, 2, 4 or 8, the project's `yammy-hours` first), which of the five Yammy scopes it may reach (the project's `yammy-level` first) and an optional text that tells the run what to look at. Confirming sends one `/gusta-yammy` message into the room. The chosen hours and scope hold for that run only and change no setting.
- `gusta-yammy` takes a scope for one run (`open --level`), kept in the run's record and not written to the settings.
- These changes passed the full test suite and were not looked at in a browser.

## 0.25.2

Released: 2026-12-23.

- A preview domain and a control address served on port 443 of the private network work on one server. The preview proxy listens on every address of the machine except the ones the private-network client reports as its own, and on all addresses when the client reports none. The server works the addresses out again at each start and rewrites the proxy configuration only when they differ.
- When port 443 is already taken, connecting a domain names up to six addresses listening on it, with the program where it is visible without administrator rights, in place of the firewall advice.
- After an upgrade the project user reads GUSTA from a root-owned copy the server renews at each start (`/opt/gusta-hyper-running`), so rooms read and stop a Yammy run again. The start check calls the running version as the project user and the upgrade returns to the previous version when that fails. A server that goes back to 0.25.1 or older runs that version's code and stays as before.
- You can send a message while the agent works. A message sent during a turn shows as waiting, can be withdrawn and goes to the next turn in the order sent; a slash command sent during a turn is refused with the reason. A message sent while a Yammy or work run is going starts a turn that is told the run has no result yet. Stop sits beside send at all times, and a run whose state cannot be read shows the reason and can be closed by the owner.
- The accounts screen and the agents sheet show usage for every Claude account, read from the tool's own usage command without a model call. An account without a figure says why: no report since sign-in, or the tool reports none. Codex and Antigravity report no figure GUSTA can read yet.
- The setting `agents-models` picks one model per tool for the sessions the coordinator hands work to (loop units, workers, reviewers, scouts and variants). Choose it in the agents sheet of the web client or the editor, or ask in Chat. An explicit `--model` still wins.
- The Chat coordinator may start one read-only scout without asking and names the sessions it started. Measured over one day, coordinators had delegated implementation and review but never scouting.
- These changes passed the full test suite. None of them ran on a real upgraded server or was looked at in a browser.

## 0.25.1

Released: 2026-12-23.

- The chat input of the hyper web client is one rounded box: the text on top, growing from one line to six, and a low row of small tools under it (photos, voice mode, send). Each tool keeps its place whatever the state (send turns into stop while a turn runs), and an empty box takes about 82 CSS px where the old input area took about 200.
- Text, bubbles, the header and buttons of the web client are smaller, and the client asks Chrome to follow the device's text size setting. Every size is a theme token, so the lobby can change one on your server within a fixed range.
- The lobby shows a notice with an update button when a newer GUSTA version exists, and a button in its header stays after you close the notice. The update moves to prod by itself when you have no additions or every one migrates unchanged, and waits for keep or drop when one changed. `gusta hyper upgrade start` does the same.
- The lobby has a new-conversation button. The next message starts a fresh agent session without the earlier conversation, which stays saved on the server. Memory, procedures, projects, rooms and notices are untouched.
- The accounts screen marks a signed-in and a signed-out account by colour, shape and weight, and emphasizes sign-in on a signed-out account only.
- Connecting a preview domain needs no binary placed by hand on Linux x64 and arm64. The server downloads the proxy this repository builds from pinned versions of Caddy and the Cloudflare DNS module ([release preview-proxy-1](https://github.com/hetarho/gusta/releases/tag/preview-proxy-1)) and runs it only when its SHA-256 matches the one in the package. A binary you placed yourself is still used.
- The first run has its agent install the GitHub client. While the client is missing, the Git host step and `gusta hyper doctor` say so, name installing it or an SSH key, and show no command that needs it. The server starts without it.
- The first run ends with what was installed and one "Still to do" list read from the check at that moment, in place of the installing agent's report.
- The web client shows the running GUSTA version. It read a field the server does not send.
- An upgrade is no longer shown as failed after an earlier one returned to the previous version.
- The first run, pairing a phone over the private network and a preview domain on Cloudflare ran on a real server with 0.25.0 (Ubuntu 26.04). The changes of this version passed their tests and were not looked at in a browser, and the update button was not run against a real upgrade.

## 0.25.0

Released: 2026-12-23.

- `gusta hyper` runs one always-on server for all your projects, used from your phone: a lobby that hands requests to projects, a room per project, notices, voice mode and a home-screen web client. `gusta hyper doctor`, `start`, `stop`, `status`, `serve`, `pair`, `devices`, `add`, `remove` and `projects` manage it. [Setup](docs/hyper-setup.md)
- On a Linux server with Node.js and GUSTA, `gusta hyper` alone sets the server up. It checks the machine, creates its two users, asks for one agent tool sign-in, has that agent install what is missing, starts the server and prints a pairing code. It waits where only you can act: a sign-in, joining the private network, pairing your phone.
- The lobby session administers the server, and project rooms and preview servers run as a second user without administrator rights. A project session asks with `gusta hyper request`; the web client shows an approval card to allow it once or always, and the lobby carries an allowed request out. `gusta hyper containers` prepares rootless Docker for the second user; project sessions do not use it yet.
- Paired devices reach the control plane. A separate preview plane serves branch previews (`gusta hyper preview`) and comparison variants.
- Previews open on your own domain, without the private network. `gusta hyper domain`, or the web client, takes a Cloudflare DNS token limited to one zone's DNS edits, creates the wildcard record and certificate and puts a proxy in front of the preview listener. Another DNS provider is set up by hand.
- `gusta agents accounts list | add | sign-in | remove` holds several sign-ins of Claude Code, Codex or agy and shows the identifier each tool reports. GUSTA runs the tool's own sign-in in the terminal or relays it to the web client. A session that hits a limit continues on the next account or tool. On a server, project rooms use the Claude Code and Codex sign-ins of the lobby, and agy runs in the lobby only.
- The server keeps your own screens and theme in a folder apart from the package. Ask the lobby to change a colour or add a screen, look at it on a second, dev instance of the control plane, then keep, drop or undo it (`gusta hyper owner`, `gusta hyper screens`). A screen is data drawn from a fixed catalog and runs no code.
- `gusta hyper upgrade` installs a new GUSTA version beside the running one, shows it on the dev instance and migrates your additions one by one.
- The lobby keeps what it learned about you and the server, and the steps of server tasks that worked, as files in your folder. `gusta hyper memory` and the web client list and delete them.
- The web client bundles open-source typefaces with reading sizes for phone and desktop. A paired device can pair another one.
- Not yet run end to end on a real server. The launch of a session as the second user, project folder ownership and sign-in sharing were measured on Ubuntu 26.04 with stand-in users; the [setup guide](docs/hyper-setup.md#supported-scope) lists what is untried.

## VS Code 0.3.20

Released: 2026-12-22.

- One chat is one coordinator session. A `/gusta-yammy` message continues the same session and stays in the chat history, so your next message can refer to what Yammy did. Before this, a Yammy turn ran in a separate session and the next answer had no context. Needs GUSTA 0.24.7 on the project machine.
- While a Yammy run started from chat is still working, a status band replaces the message box. It shows the deadline, saved and held candidates and the current step. **Stop** ends the run and the work runs it started; saved candidates stay. When the run ends, a summary card opens Choices, and your next message gives the coordinator the result.
- The settings sheet edits `agents` as a sentence. It shows how that sentence was interpreted, each tool's sign-in state and its usage when the tool reports it. Saving a changed policy sends it to the coordinator of the same chat, which saves the text with its interpretation. The Yammy scope is saved directly. A Yammy request no longer waits for the sheet, because `agents` always has a value.
- Ask the coordinator to change a setting, for example "set yammy-level to ux", and it makes the change and reports the old and new values. It does not change settings on its own.
- The extension asks to update a GUSTA CLI older than 0.24.7.

## 0.24.7

Released: 2026-12-22.

- `agents` is a policy written as a sentence. The default: the session that started the conversation is the orchestrator, it starts suitable subagents from the signed-in tools whenever needed, and it mainly uses other tools once a tool's usage passes 90%. A comma list such as `claude,codex` still means only those tools, in that order. `agents` is never unset, so delegation no longer stops on it.
- `gusta agents policy --set "<text>" --tools <list> --switch <n|->` saves the text with its interpretation (`agents-route`). Add `--global` for all projects. Every session the CLI starts is routed from that interpretation without a model call. If the text was edited by hand and no longer matches, routing uses the default policy and warns.
- Sessions record the usage percentage a tool reports, and `gusta agents` shows it per tool (`usage`, or unknown). Claude Code reports its seven-day usage; Codex and Antigravity report only token counts, so they switch when they hit a limit. A tool at or above the policy's switch percentage gives way to the other tools. Reviews still go to another tool first, unless every other tool is over the switch percentage.
- `--provider` refuses a tool the policy excludes (`not-in-policy`).
- The chat coordinator (`gusta chat`) keeps one native session for plain and `/gusta-yammy` messages and saves both in the history. It changes settings only when you ask for them by key and value, or accept values it just proposed.
- A chat turn records the Yammy run and the detached work runs it starts. The chat server holds new messages while that run works, stops it on request and gives the next message a summary of the result.
- Yammy work commands, toolkits, onboarding and the terminal home read the policy. The spec skills, `gusta-init`, `gusta-config` and FORMAT describe it.
- Installers that give up a turn number wait a short random moment before taking another, so concurrent installs no longer chase each other's numbers.

## VS Code 0.3.19

Released: 2026-12-22.

- Chat answers show headings, numbered and bulleted lists, and link text instead of raw `###`, `1.` and `[text](url)` markup. Commands appear as chips. Clicking a `gusta …` command copies it. Clicking a slash command such as `/gusta-yammy …` puts it in the message box for you to send. Nothing in an answer runs when you click it.
- If a project has no AI tools set (`agents`), a Yammy request opens a sheet before anything is sent. Choose the tools in the order to use them, the Yammy scope, and whether to save for this project or all projects. **Save and send** then sends the same request. Before this, the coordinator used a whole turn to report the missing setting and listed commands to type. Needs GUSTA 0.24.6 on the project machine.
- When the coordinator stops because a request needs a different setting, such as a wider Yammy scope, a card under its answer shows the current and suggested values. **Change and run again** opens the sheet with the suggestion selected and sends the request again after you save. Needs GUSTA 0.24.6.
- During multi-step work, chat shows the coordinator's plan with the current step and a percentage. It also shows how many tasks are integrated, running, in review or blocked, and which check is running, how much output it has produced and how long it has been quiet. Needs GUSTA 0.24.6.
- **Install skills** in chat installs for the coordinator you selected, in the project folder the chat uses. It also repairs a missing Yammy entry when skills are already installed, and Yammy can retry without reconnecting.

## 0.24.6

Released: 2026-12-22.

- The chat server behind VS Code (`gusta chat --stdio`) holds a Yammy request while `agents` is unset. It saves `agents` and `yammy-level` from the chat sheet to the project or global settings, accepts no other keys and validates values like `gusta vibe settings`.
- A chat coordinator that stops on a setting can leave a suggestion in the turn's private folder. Chat shows it only after checking the key and value.
- Chat coordinators keep a short plan in the turn's private folder. Work runs and checks report bounded counts there, so chat shows progress while a coordinator waits on a long command. Check output and command lines stay private.
- Chat installs skills for the selected coordinator at the chat's project root.

## VS Code 0.3.18

Released: 2026-12-22.

- An image you paste or drop stays with the message you are writing. While images are being prepared, chat says so and Send waits; a held Enter sends once. Before this, a quick send could leave an image behind and attach it to your next message.
- Reconnecting to the same chat or switching its coordinator keeps your unsent text, images and Yammy mode. A new chat, another folder or a trust change still starts empty. When the new connection cannot take the attached images, chat asks you to remove them instead of dropping the draft.
- **Tasks** counts only tasks that can be assigned now. Tasks held by their lane or reserved for the coordinator appear under **Not ready for assignment**. Before this, they were counted as ready.
- In **Chat history**, Enter opens the only match of a search, and Down and Up move between the search box and the results.
- **Choices** asks before clearing a saved selection. After you untick the last saved option, **Clear selection** is offered instead of a disabled Save.

## VS Code 0.3.17

Released: 2026-12-22.

- **Install GUSTA CLI** and **Update GUSTA CLI** wait for an install that another window is already running. Before this, accepting the update in two project windows at once ran npm twice over the same files: installs failed, and the `gusta` command could be gone until you installed it again.

## 0.24.5

Released: 2026-12-22.

- Starting `gusta` in two projects at once right after a CLI update no longer marks their updates as failed. Each start prepares the update branch of every registered project, and the one that lost the race recorded `reference already exists` although the branch was there. It now reports that branch, as `gusta projects list` shows.
- **Update now** in the terminal waits for an install already running in another terminal or in VS Code. When that install brought the offered version, it reports success without running npm again.

## VS Code 0.3.16

Released: 2026-12-21.

- While the coordinator works, chat says what it is doing (thinking, reading files, running a command, writing the answer) and how long the turn has run. Before this, agy showed only “Waiting for a response…” until its first words, often for 20 seconds or more. The activity needs GUSTA 0.24.4 on the project machine. An older CLI shows the elapsed time only.
- Up and Down in the chat box recall the messages you sent, as in a terminal. Past the newest one, your unsent draft comes back. In a message of several lines, the arrows move the caret until it reaches the first or last line.

## 0.24.4

Released: 2026-12-21.

- `gusta chat --stdio` reports what the coordinator is doing with each progress update: thinking, reading, searching, editing, running a command, checking the web, working with an agent, using another tool or writing the answer. Tool names, inputs and outputs stay with the coordinator. The terminal chat shows the same activity in its hint line.
- Lint reports a repeated `##` section in SSOT, STATE and task files as a structure error. Before this, the second section hid the first one's problems from lint while briefs still read both.
- A `\|` inside a STATE or task table cell no longer splits the row.
- `vibe task start` and `vibe task done` write `st` wherever it sits in a task's quote line, and rewrite the last one when the line repeats it.
- STATE's `## next` drops closed tasks and replaces the generated line even when the line has trailing or repeated spaces.
- Chat counts its 24,000-character limit on the typed text, not on the `[Image N]` labels added for pasted images.
- `gusta migrate` no longer flags tasks parked by the current adapter input cap as old workarounds.
- `vibe brief` parses each block's references once, and log sorting skips locale collation.

## VS Code 0.3.15

Released: 2026-12-21.

- Chat checks the GUSTA CLI on the project machine before it opens a conversation. A missing CLI, or one older than 0.24.3, puts **Install GUSTA CLI** or **Update GUSTA CLI** first and says why. Before this, an older CLI showed only a coordinator access error and an empty agy model list.
- On a remote host, the install command lets npm run GUSTA's own install script, then sets up with the copy it just installed. An older `gusta` earlier on PATH no longer answers that step.

## 0.24.3

Released: 2026-12-21.

- `gusta chat --stdio` tells VS Code its version, so the extension can offer an update before opening a conversation.
- `gusta setup` names another `gusta` that comes first on PATH. Terminals and remote chat would run that copy. When the copy is a global npm install, setup also prints the command that removes it.

## 0.24.2

Released: 2026-12-21.

- A command adapter that only hands its job to the built-in adapter is refused before any model runs. `vibe loop` ends at once with the way out, and `work run` records it as the failure reason. Run without the command adapter: the built-in route pages a large brief itself and keeps the task's `run:` route, usage-limit waits, sign-in checks and reviewer routing.
- `gusta migrate` adds one `suggest` line to the coordination inbox when entries there worked around the old adapter input cap, by implementing in the start conversation or by wrapping the built-in adapter. The entries stay for you to resolve. Before migrating, it syncs the coordination branch and then publishes the note.

## VS Code 0.3.14

Released: 2026-12-21.

- Paste or drop up to four images into the chat box, as in the agent CLIs. They go to the coordinator with your message and appear as `[Image 1]` in the transcript. Large images are scaled down first. Needs GUSTA 0.24.1 on the project machine.
- Choices asks before saving, preparing, archiving or discarding in the panel instead of a VS Code dialog. The sheet lists the options by number and takes the reason for a choice.
- The coordinator, Actions and Chat history menus open next to their buttons. The access button below the input is removed: change access in the coordinator menu, whose tooltip shows the current mode.

## 0.24.1

Released: 2026-12-21.

- `gusta chat --stdio` takes pasted images from VS Code and passes them with that message only: to Claude as image blocks, to Codex with `--image` and to agy as files it reads.

## VS Code 0.3.13

Released: 2026-12-21.

- Chat with one coordinator. It routes each request through the GUSTA skill and, with Bypass access, starts research, implementation and review itself after you confirm in chat. The Build and Research buttons and the action approval windows are removed.
- Tasks shows the remaining tasks in dependency order: what can start now comes first, and each waiting task shows what it waits for.
- Choices shows what to decide now. Choose an option, discard all to get new options or end the planning, or ask the coordinator in your own words.
- Choose Antigravity (agy) as the coordinator like Claude and Codex. The Google and OpenRouter options and research file attachments are removed.

## 0.24.0

Released: 2026-12-21.

- Run Antigravity CLI (agy) as a full agent like Claude and Codex for coordination, research, implementation and review, including automatic routing. Gemini Carbon, Neon, Helium and Hydrogen join the capability tiers.
- Remove OpenRouter, the Google built-in chat and research file sharing (`--context`). Every agent reads the workspace. `orchestrator: google` reads as `agy` and `openrouter` as `off`, and `gusta migrate` rewrites the setting.
- Saved chats use a new format. Update GUSTA on every device that shares a project folder to keep chat history.
- Coordinators follow the GUSTA entry skill and start agents with the bundled CLI after you confirm the scope in chat. Starting agents needs Bypass access. The chat commands `/scout`, `/retry`, `/crosscheck`, `/delegate`, `/start`, `/run` and `/check` are removed; ask the coordinator or use `gusta work`.
- Add `gusta choices discard` to drop every option in a list. Sketch then makes new options or ends the planning as you ask.

## VS Code 0.3.12

Released: 2026-12-21.

- Start new projects by describing the problem, the product and its essential value. Review VISION or save a draft before choosing a technology stack.

## 0.23.22

Released: 2026-12-21.

- Start the new project wizard with VISION. Confirm the three answers to begin planning, or save a draft and resume with `/gusta vision`.
- Initialize Git automatically for new projects, including projects started through the skill. Keep existing repositories and user files intact.
- Support `gusta new --confirm-vision` for scripts that supply all three answers.

## VS Code 0.3.10

Released: 2026-12-21.

- Ask about the problem and essential product value during project creation. Collect an optional local reason when saving a selection.
- Run the global CLI on the project host and offer installation and guided setup from VS Code.
- Create projects from Actions in a folder or empty window and open registered projects.

## 0.23.21

Released: 2026-12-21.

- Put confirmed product values from VISION first in task briefs. Keep bounded CHOICES and project TASTE, verify inferred reasons with the user and share confirmed principles on landing.
- Add guided setup, a machine-wide project list and `gusta new` for starting with a stack and an initial idea.
- Prepare local update branches in registered Git projects on global CLI upgrades. Keep working files, staged changes and remotes untouched.
- Add Markdown frontmatter, a parent-first SSOT outline and targeted briefs. Preview existing document changes with `gusta migrate --headers --dry-run`.

## VS Code 0.3.9

Released: 2026-12-20.

- Run Yammy with the selected Google · agy, Claude or Codex model. The agy approval shows the coordinator model and the project's subagent settings.
- Let the project route research, implementation and independent review. OpenRouter is disabled in the VS Code agent picker.

## 0.23.20

Released: 2026-12-20.

- Follow `vibe brief` pages across session logs, heartbeats and unrelated code commits. Changes to the brief or its pinned source still require a fresh snapshot. Run `--summary` once to refresh a snapshot from an earlier version.
- Read a task brief in a read-only checkout even when Git cannot save the task's starting point.
- Keep Markdown lookups with `--only` or `--section` within 28,000 UTF-8 bytes, including the next command. An oversized block stays whole on its own page. The first page keeps its 40,000-byte target.

## 0.23.19

Released: 2026-12-20.

- Start sessions with smaller task tables and grouped routing in `vibe status --compact` and `vibe loop --dry-run --compact`. Keep the original JSON fields when the flag is omitted.
- Give assigned workers and reviewers only the instructions for their roles. Preserve access to deferred rules, verification requirements and task results.
- Load fewer modules for `work status`, reuse Git lookups within one view and limit concurrent file reads on large boards. Report archive errors in file order.
- Include native readers for macOS on Apple Silicon and Intel, Linux x64 and Windows x64. The CLI can still run with JavaScript alone.

## VS Code 0.3.8

Released: 2026-12-19.

- Keep Google · agy as your coordinator and approve a separate Codex CLI session for Yammy. Research, implementation and independent review use Codex. Verify and apply saved choices with a separate approval.
- The model picker shows when `agy` is loading, how many models it found and a **Retry** button if the lookup fails. Switching coordinators or models in the same chat reuses the list.

## VS Code 0.3.6

Released: 2026-12-19.

- Select **Yammy** in Chat to find improvements with Claude or Codex. Enter a time limit or focus, or send an empty request to use project settings. Review the resulting candidates in **Choices**. The button switches off after one request.

## 0.23.18

Released: 2026-12-18.

- Validate the full reference graph and deliver whole blocks on demand. Follow the printed selectors to read deferred rules from the same source. Use `vibe brief --full` or `--json` for the entire graph.
- Reuse assigned briefs, send the current lane task to its worker and avoid repeating requests, progress notes and editable files. Use `vibe status --section summary` for routing and settings.
- Release wait listeners, completed notifications and runner resources. Coalesce overlapping heartbeats and checkpoints, and keep slow log writes from filling memory.

## 0.23.17

Released: 2026-12-18.

- Give the right way out when `vibe loop` parks a task whose brief is too large to send. When most of it comes from decisions pulled in through `→!` and `→=` references rather than the ones the task cites, the inbox line says how many and from how many domains, and asks you to narrow those references instead of splitting the task.

## 0.23.16

Released: 2026-12-18.

- Fix `vibe loop` stopping before any implementation when a task's brief is larger than 1 MiB, such as one with hundreds of global rules. The unit now gets the task, the decisions it cites or requires and the verification commands, and reads the rest page by page with `vibe brief --summary`. Workers in work plans get the same.
- When even that part is too large, send nothing to a model. The task is parked with its size, the limit and how to split it, instead of failing on one AI tool after another.
- Keep Korean and other non-ASCII text intact in large unit inputs. Characters split across read chunks were garbled.
- Spend fewer tokens per unit. The brief carries only the inbox lines about the task, and Claude reviews use a 5-minute prompt cache unless you set a lifetime. `vibe observe show` shows each role's starting context.

## 0.23.15 and VS Code 0.3.5

Released: 2026-12-18.

- See the prototypes of a Showcase from Choices. **View prototypes** in VS Code, and the same link in the browser gallery and `gusta choices list`, open the running prototypes side by side. When they are not running on the project machine, **Start prototypes** asks the coordinator to start them.
- In a remote VS Code window, forward the prototype ports before opening them, so each prototype loads.
- Replace blank prototype frames with the reason and the next step. The comparison page waits for an app that is still starting and reloads it after a restart or a rerun. It names a server that stopped, an app that refuses to be framed and a port your browser cannot reach.
- Compare prototypes one at a time on a narrow screen. Switch with the arrow buttons or the arrow keys, or choose side by side.

## 0.23.14 and VS Code 0.3.4

Released: 2026-12-18.

- Keep adopted branches and unfinished work on the remote. Plans in a personal checkout stay open through final verification. A closed plan releases its checkout.
- Check file paths for toolkit secrets as well as commit messages and file contents. Verify prototype branches before copying files and committing changes.
- Refresh Choices before continuing in VS Code, bind the request to the displayed revision and keep unsent chat drafts.

## VS Code 0.3.3

Released: 2026-12-18.

- Open Choices previews in the VS Code integrated browser in remote windows too. GUSTA forwards the preview port first. Your default browser opens the preview when VS Code has no integrated browser or forwards the preview on a different port.

## 0.23.13 and VS Code 0.3.2

Released: 2026-12-17.

- Fix `vibe plan-push` and `vibe sketch save` stopping on a planning commit larger than 4 MB, such as one that removes many large sketches. The secret check now streams the commit message and each changed file instead of buffering the diff.
- Close finished implementation plans that worked in a session's folder. `vibe prune` closes such a plan's record once its session ends, which also lets the session folder be cleaned up. Plans you started in your own checkout close once their tasks are integrated. Branches and folders stay with their owner, and unmerged work is kept and reported.
- List only current plans in `work monitor`, the terminal and VS Code. A closed plan stays readable by name.
- In VS Code, start a single task from **Tasks** with **Start**, or open the plan that already holds it. A saved selection in **Choices** gets **Apply and continue** (Sketch, Showcase) or **Verify and apply** (Yammy), which hands it to the coordinator by ID. **Archive** explains that it hides a set and keeps the work.

## 0.23.12 and VS Code 0.3.1

Released: 2026-12-17.

- Choose how to build prototypes in the terminal or VS Code project settings. Speed starts every option independently. Balanced, the default, shares selected code excerpts while starting options together. Tokens can also reuse a new file across just the options that need it.
- Keep each comparison’s original setting when you resume it. If a shared file is unavailable, the other options can build it independently.

## VS Code 0.3.0

Released: 2026-12-17.

- Open Choices previews for local projects in the VS Code integrated browser. Remote windows and VS Code versions without the integrated browser still use your default browser.

## 0.23.11

Released: 2026-12-17.

- Use Choices in the terminal, browser or VS Code to compare Sketch, Showcase and Yammy results. Save decisions across clones, prepare selected changes in isolation and retire verified copies after landing.
- Delegate tasks from guided menus. Confirm scope and dispatch separately, then track workers, review, corrections and verification.
- Start a new chat or reopen one across providers. Recent messages can follow a conversation, while each provider starts its own cache. Choose English (default) or Korean for the interface.
- Connect Antigravity inside GUSTA. VS Code 0.2.5 uses its bundled GUSTA runtime for local and remote chat.
- Check for CLI releases in the background on startup. Press F2 to review an available update and choose when to install it.

## 0.23.9

Released: 2026-12-17.

- Fix Google chat when Antigravity rejects the empty reviewer option. GUSTA still validates all returned actions and reviewers locally.
- GUSTA for VS Code 0.2.4 lists available model IDs from `agy models` when you select Google. The model picker also accepts manual IDs and the CLI default.

## 0.23.8

Released: 2026-12-17.

- Visit [gusta.haeram.me](https://gusta.haeram.me/) from GitHub, npm or GUSTA for VS Code 0.2.3. Existing website links forward to the same page on the new domain.

## 0.23.7

Released: 2026-12-17.

- Choose a coordinator and model in GUSTA for VS Code 0.2.2. The picker lists models from the project machine, accepts custom IDs and keeps unsent drafts when switching conversations.
- Choose read-only, edit or bypass access for Claude and Codex in VS Code. Confirming bypass lets the coordinator run commands and modify files directly without individual approvals, including on resumed turns. Use it only in a trusted, isolated environment.
- Start implementation from chat. Assign committed tasks to workers in separate worktrees, review the models and optional instructions, and approve the run. Research stays read-only.
- Choose models per worker, reviewer or research participant in chat with `provider:model`. Retries and cross-checks keep the selected research models. Use `gusta run --model` with Claude and Codex as well as Google and OpenRouter.

## 0.23.6

Released: 2026-12-17.

- Look for eight gold dots and a star lifted out of the top-right corner. The new GUSTA mark appears on the website, in the terminal and on the two entry skills.
- GUSTA for VS Code 0.2.1 uses the same mark in the Marketplace, both sidebars and the chat welcome screen.

## 0.23.5

Released: 2026-12-17.

- Manage workers and reviewers from Ctrl+G. Select prerequisites together, limit concurrent workers and cap assignments, reviews and retries per run.
- Inspect tasks, decisions, reviews and final verification with `gusta work monitor`. Reply to a pending question and resume the affected worker while other assignments continue.
- Retry failed research requests or ask agents to cross-check one another’s findings. Pass committed dependency outcomes and limitations to downstream CLI workers with `work run --handoff`.
- Connect the right-hand chat and work board in GUSTA for VS Code 0.2.0. Keep background jobs separate from the conversation, and review a fresh proposal if the execution plan changes.

## 0.23.4

Released: 2026-12-17.

- Open the full-screen terminal UI with `gusta`. Use Ctrl+O to browse folders and Tab for recent projects. Use `gusta run` to start a session directly.
- Press Enter on a board task to read the original task and its dependencies.
- Chat with Claude, Codex, Google or OpenRouter inside GUSTA. Use Ctrl+G to ask multiple agents, review a proposal, share results or assign work and review.
- Use `gusta config` or `/gusta config` to manage settings. The CLI supports
  `list`, `get`, `set`, `unset` and `path`. Existing `preference` commands still work.
- Open tasks, edit settings and launch a terminal session in the GUSTA VS Code extension.

## 0.23.3

Released: 2026-12-16.

- Open GUSTA skills directly in Antigravity CLI and other Agent Skills clients.
  Fresh installs include the shared skills. Existing installations keep their
  selected tools. Add shared skills once with `gusta install --agent shared`.
  Codex reads that same copy, so the installer moves its managed files after
  checking for local edits.
- Choose `agy`, `copilot`, `gemini` or `opencode` to coordinate a terminal session.
  `google` still opens built-in chat. Skills stay in the calling conversation.
- Set personal defaults with `gusta preference --global --set key=value`.
  Each missing project key inherits a global value before the package default.
  `gusta preference --unset key` restores inheritance for that key.

## 0.23.2

Released: 2026-12-16.

The 0.23.1 Git tag did not ship to npm. This release includes those changes.

- Resume pending work if a provider limit resets during dispatch.
  The runner refreshes its catalog and retries the unfilled slot.

- Choose Claude Code, Codex, Google or OpenRouter as the terminal coordinator.
  Google uses a signed-in Antigravity CLI. The `orchestrator` setting defaults to
  `off`. A skill keeps its calling session in charge. Existing `agents`
  preferences still control worker fallback.
- Dispatch tasks to multiple sessions and preview the context shared with remote providers.
- An optional Rust engine speeds up skill listing, validation and bulk archive checks.
  Other platforms use the JavaScript path.
- `/gusta update` preserves the set of installed tools. By default, `install`
  and `check` follow the tools in `.gusta-lock.json`. A new installation
  still includes both tools. Use `install --agent both` to add the other one.
  Repeating an unchanged install preserves the lock file. Migration accepts
  committed templates with CRLF line endings and preserves local rules.

## 0.23.0

Released: 2026-12-16.

- Stopped sessions keep their work on the Git remote for other devices.
  Whatever ends or stops a session, another device continues from that
  point. The copies follow `session-push`. Set it to `false` to keep work
  local.
- `vibe ab` keeps a remote copy of every A/B comparison.
  Each `start`, `run`, `exec` and `bench`, and each hub note or choice,
  pushes the variant branches and the record (`ab/<slug>/record`).
  - `vibe ab resume <slug>` continues a comparison on another device.
  - `vibe ab publish <slug>` commits pending variant edits and retries a push.
  - A variant session that dies has its partial work committed and pushed.
  - `vibe ab keep` and `vibe ab stop --remove` also remove the remote copy.
- `vibe loop` pushes the session branch after every unit and at every stop.
  The snapshots failed units left and the recovery state go with it. Run
  `vibe session open --kind start --tag <tag>` and `vibe loop --tag <tag>`
  on another device to continue. `--no-push-each-unit` defers the push to
  the stop. `--recover-metadata` publishes after a lost host.
- `vibe checkpoint` pushes `wip/<tag>` by default.
  It no longer needs `--handoff` or `push: true`.
- Work groups publish at every stop.
  Branches, uncommitted unit snapshots and the record (`work-record/<name>`)
  go up. `gusta work pull --work <name>` continues a group on another
  device and `gusta work publish` retries a push.
- Design mode saves every round with `vibe design save`.
  Nothing is committed on a code branch. `vibe design start --tag <tag>`
  restores the edits and the open design on another device.
- `vibe sketch save <slug>` publishes a sketch in the middle of a stage.
  It carries what is settled so far and the wireframes drawn. Another device
  continues the stage after `vibe plan-sync`. An ideation `stage:` may be `0`.
- Yammy pushes its run record and unreviewed candidates at every step.
  They stay outside the candidate list. `vibe yammy open --tag <tag>`
  continues a run on another device. `vibe yammy journal` syncs an
  experiment journal.
- A local landing with `push: false` pushes the landed commits first.
  They go to a work branch before the record says landed. `vibe push` with
  `land: current` pushes the work branch.
- Planning commits that miss the plan branch go to a backup branch.
  The refusal names `gusta-plan-<hash>`. With `plan: -`, a failed backup
  now returns `ok: false`.
- The session end and `inbox add` publish the coordination branch.
  They do so even during the remote backoff.
- These copies add branches and `refs/gusta/*` refs on the remote.
  A push after each unit can start branch CI in your project.

## 0.22.4

Released: 2026-12-16.

- Codex lists only `$gusta` and `$gusta-yammy`. Run `gusta install` to move
  the 21 internal skills to `.codex/gusta/`, then start a new session.
  Use `$gusta start` or `$gusta sketch` to select a step directly.

## 0.22.3

Released: 2026-12-15.

- Duplicate settings now block execution and edits until each key appears once. Settings retain CRLF line endings.
- Skill checks and upgrades accept CRLF checkouts of LF text files. Partial upgrades record each agent's version, and `outdated` flags mixed installations.
- Yammy blocks work after a failed setup and keeps locally saved candidates visible when upload settings change. A failed upload still requires a retry.
- Solo integration recognizes held work already included in a newer remote commit.
- Local planning can reserve task numbers with `plan: -`. Reservation errors distinguish remote refusals from competing writers.
- Planning status reuses identical task trees across branches and limits concurrent Git reads.
- Toolkit protection checks stop unattended work when secrets or spending limits cannot be checked.
- The English and Korean quick starts now cover planning, execution, Yammy, permissions and remote saves.

## 0.22.2

Released: 2026-12-15.

The 0.22.1 tag did not reach npm. This release includes those changes and
fixes solo integration when another session's work has already landed.

- A bare `/gusta` runs remaining work. Open-ended delegation starts Yammy.
  New requirements start collaborative planning with optional visual comparisons
  through task creation. Explicit implementation requests run immediately.
- `/gusta-yammy` explores improvements within a time budget and scope.
  Defaults are `yammy-hours: 2` and `yammy-level: performance`. Each option
  has its own worktree and branch. Only user-selected changes go through
  integration. The release step checks both branch tips.
- Request runs include revised tasks and skip unrelated routing previews.
  Status reuses a single integration snapshot and flags newer planning work.
- **Remote behavior change for existing installations.** With a remote,
  completed work is saved on a work branch even when `push: false`.
  The integration branch still follows its own publication policy.
  Set `session-push: false` to disable these extra copies with merge and
  `push: false`. Receipts identify failed uploads and how to retry.
  Local-only and pending plans get spec-only backups.

## 0.22.0

Released: 2026-12-15.

- **`auto-call` decides whether a conversation reaches for GUSTA by itself.**
  With the managed block on, `auto-call: true` (the default) tells a
  conversation to invoke the `gusta` skill first for a request that changes
  the project — never for a question. `false` makes GUSTA opt-in: its skills
  run only when the message names gusta (`/gusta`, `$gusta`). Set it with
  `/gusta preference`, then run `gusta agent-block`. Existing installations
  report a stale managed block until `gusta update` refreshes it.
- **`gusta agents` recommends a model and a permission mode for the
  conversation that opens gusta.** The model is named by what matters —
  balance for `/gusta start`, capability for `/gusta sketch` — with the
  matching models of each installed tool. The permission mode is one that
  raises no prompt: auto, where a reviewer model answers approvals, or bypass
  on an isolated machine. `/gusta init` reports both.
- **Unattended sessions no longer shape shell calls around permission
  prompts.** The rule against `cd` in a command is gone from the starting
  conversation and the unit contract; the bans on destructive commands stay.
  Measured on current Claude Code and Codex: the permission mode decides
  whether a prompt appears, not the shape of the call.
- A gusta command that fails because a sandbox keeps the Git repository
  read-only (Codex's default mode) says so and points to the permission mode.
- A run that fails preflight no longer names a report it did not write: the
  receipt's `report` is `null`.
- `/gusta` picks faster: a typed skill name is handed off directly, and
  `vibe status --section route --json` returns only what the choice needs.

## 0.21.0

Released: 2026-12-15.

- **Breaking change. Use `/gusta` in Claude Code and `$gusta` in Codex.**
  Try `/gusta` for a recommendation from project status, describe a request
  to choose between suggested skills, or type `/gusta start` to run a named
  skill directly. Claude Code hides the 21 internal skills from its menu and
  no longer runs a typed `/gusta-<name>`. Codex still lists all 22. Existing
  installations report a stale managed block until `gusta update` refreshes it.
- **The starting conversation delegates implementation and recovery.**
  `vibe loop --dry-run --json` returns the launch command and waiting
  instructions. The final receipt records `objectiveComplete` and gives the
  conversation one next step in `continuation`. Only `kind: run` includes a
  command to start or await another unit within the remaining budget.
  `vibe task start` guards the starting conversation in a solo checkout.
  A failed shared check can queue one repair task. The next run rechecks the
  same candidate after the repair, reusing valid check results. A second
  failure goes to the owner. A conflict with land gets one merge unit.
- **Automated E2E belongs in production CI.** Planning excludes it before
  production, including when ARCH has no approved product stage. Implementers
  never run it. Task checks refuse E2E and phase checks skip E2E-only commands.
  The final gate records E2E-only checks as skipped before production. At
  production it runs declared checks once. A mixed command runs whole with
  guidance to split it. Only production allows local CI reproduction with
  `vibe check --heavy`. A screen observation is requested only when acceptance
  calls for one. Briefs show the stage and lint and preflight flag drift.
- **Shorter instructions name who acts.** Descriptions distinguish neighboring
  skills. Unattended sessions stop for undecided `agents` and leave other
  undecided settings alone. Skill and unit instructions have a 300-character
  line limit, with prohibitions and failure handling stated explicitly.

## 0.20.0

Released: 2026-12-10.

- **A toolkit is written from what a project learned the hard way.**
  `/gusta-create-toolkit` turns a project's trial and error into a record of
  lessons — what was tried first, why it failed, what works now, the check
  that catches the mistake, the evidence — lets the owner pick which go in,
  and writes new task templates in the dependency order of the final
  structure. Finished tasks are not copied: a dropped path becomes one
  `Not:` line, what several tasks leaned on moves into an earlier task, and
  a problem the source never fixed is carried as open, not as a remedy. The
  scaffold asks for what a first draft leaves out: how the tasks get what
  the project already has (and a stand-in to check against), the task that
  connects the result to the project's real entry point, and the smallest
  sample project the kit fits. The skill only reads the project and carries
  no common rules.
- `gusta toolkit harvest [--match <word>] [--ref <ID>] [--tasks
  <T###..T###>] [--paths <prefix>]` gathers that evidence without changing
  anything: the scope's tasks, those a later goal names again (corrected)
  apart from those later ones lean on, every decision the scope's tasks cite
  ordered by how much it is the scope's own with the `old→new` changes made
  while the work went on, rejected and removed decisions, what unattended
  sessions decided with the options they did not take (session reports and
  the inbox), touched paths with the later tasks that moved the ones now
  gone, explore tasks, and what this device saw (units run again, failed
  units, notes). `--match` finds a feature by a word: its tasks by title or
  goal, its decisions by their text. The command prints a bounded reading
  list; `--json` is the whole record, each decision's full text included.
  Without a scope it prints one row per domain.
- `gusta toolkit manifest` prints what an author writes: every
  `toolkit.json` key, the template sections and the placeholders.
- `gusta toolkit lint` reads every file the package ships and refuses a
  scaffold slot (`<fill: …>`) nobody filled. With `--source <project>` it
  also refuses the source project's task and decision IDs and warns of its
  paths and name. A template that names a task by number (`T###`) is an
  error everywhere: a kit's own tasks are named with `{{task.<key>}}`. A
  passing lint names the next gate — a read by a fresh session that has only
  the package — since lint reads each file alone.
- Skill texts shortened elsewhere to keep the total within its budget; no
  rule changed.

## 0.19.0

Released: 2026-12-10.

- **Open gate acceptance has an executor, an owner path and an expiry.** A
  check's `owner` is `unit`, `runner`, `host` or `human`, decided when the
  check is written. An ARCH verification decision may declare
  `agent-runner: \`<command>\``; the gate owner runs it on the candidate, so
  runner-executable checks finish with nobody present. Other sessions offer
  their own observation with `vibe integration propose`, and only the owner
  settles with `vibe integration approve` (`--file`, `--decide <id>=pass|fail`,
  `--waive <id>`), which lands a verified gate in the same call. `vibe status`
  shows what waits first (`attention`) with paste-ready commands and an
  accept file. After the gate deadline, SETTINGS `agent-check-expiry`
  (`exclude` by default, or `hold`) holds only the sessions whose required
  checks stayed unobserved and lets the rest land; `vibe integration ready
  --rejoin` brings a held session back.
- A waiting-agent or verified gate whose owner is gone is taken over by the
  next `vibe integration finish`, which then lands its own work. A gate whose
  executor process on the same machine is gone is released.
- `finish --solo` no longer counts `spec/STATE.md` and `spec/reports/` as
  overlap.
- `vibe loop` holds a waiting closing gate until it lands or the run's
  deadline, retrying when the shared records move (no model calls), and the
  closing report says why a landing still waits and which commands to paste.
- **Changed**: `--push-each-unit` now pushes the session's own branch after
  every unit (never land), where SETTINGS allows code push. A loop that ends
  without landing pushes its session branch and closing report too.
- A parked task is given back (`todo`), and a loop's row names no task at
  the close, so a session no longer blocks its own gate.
- A final check whose tests only timed out runs once more alone
  (`GUSTA_RERUN=timeout`, `GUSTA_FAILED_TESTS`); a pass is recorded `flaky`.
  Reports say timeout or assertion. A phase gate that fails twice by
  timeouts alone queues no repair.
- Work outside any session: a unit may end `blocked` with `blocker.until`,
  the command that exits 0 when the work is over. The host records an inbox
  `waiting` line, checks the command itself and continues the task, in the
  same run or the next. `vibe inbox add --kind parked --until '<command>'`
  unparks a task when its cause is gone.
- **Changed**: `vibe ci wait` splits `unchecked` into `actions-not-run`,
  `no-run-on-public-page`, `no-auth` and `transport-failed` (these replace
  `no-run-within-grace` and `no-ci-access`), with `tried` and `hint`.
- **Toolkits**: `gusta toolkit add|update|remove|status|lint|verify`. A
  toolkit is a folder with a `toolkit.json` manifest and task templates
  without IDs. `add` checks the package, runs its optional
  `hooks.license-check`, merges the planning branch, settles the intake once
  (answers fixed in `spec/kits/<name>/INTAKE.md`), takes task numbers from
  the shared reservation, writes the tasks with `kit:<name>@<version>`, the
  install record `spec/kits/<name>/KIT.md` and the payload, lints, and makes
  one planning commit that it pushes to the planning branch. `update`
  rewrites only tasks nobody started; `remove` keeps started and finished
  ones. `verify` installs the kit into a copy of a sample project and runs
  the real unattended loop to done tasks, present outputs and passing
  commands; with `--adapter` no AI tool is probed. Selling, payment and
  licensing stay with the seller: `commerce` is shown as written.
  `vibe format --section kit` prints the notation.
- **Toolkit secrets stay on the device.** Values live in
  `<config home>/gusta/secrets/<project key>/<kit>.env`; the repository
  holds names only. A loop hands them to its units as environment variables.
  After every unit the host redacts the unit log and result and reads the
  unit's commits and uncommitted files for a value (as written, JSON-escaped,
  base64 or percent-encoded). Work that holds one is moved to a local ref,
  the branch returns to where the unit started, the task is parked and the
  run goes on; nothing of it is pushed or landed. Inbox and log lines,
  `plan-push` commits and `vibe checkpoint` snapshots that carry a value are
  refused. Once a kit's meter reaches a secret's `spendCap`, its open tasks
  are parked.

## 0.18.1

Released: 2026-12-07.

- With `push: false` and a remote, an integration gate now starts from this
  clone's land branch, which already holds earlier local landings. Commits
  that only the remote land has, such as a planning push from another
  device, are merged into the candidate. Before this change the gate
  started from the remote land. After one local landing, every later
  landing in that clone stopped at `land-moved` until someone pushed land.
- A verified gate no longer stays stuck. If land already holds its
  candidate (it was merged outside the gate, or a landing stopped before
  its record), any session's `vibe integration finish` records it as
  landed and then integrates its own work. If land moved to a commit the
  candidate lacks, the owner's finish (or `--token <token>`) moves the gate
  and its receipts to history. The next finish claims a fresh candidate
  and reuses cached successes. If land moved to a commit that the
  candidate already contains, the candidate still lands as a fast-forward.

## 0.18.0

Released: 2026-12-02.

- **Breaking**: `gusta-plan`, `gusta-sketch` and `gusta-showcase` are now one
  planning skill, `/gusta-sketch`. It shapes an idea in conversation through
  four stages, and the user can skip any of them: 1 ideate, 2 visualize
  (quick wireframes drawn with the project's own UI components), 3 prototype
  (coded variants) and 4 document (SSOT and tasks). Each round shows the
  stage progress. At the end of a stage the user continues, moves to the
  next stage, skips ahead or stops. Updating removes the old `gusta-plan`
  and `gusta-showcase` skill folders.
- `/gusta-sketch` saves progress only when a stage ends. It writes the
  ideation document's `stage:` and that stage's section (`## views`,
  `## prototype`), then runs `vibe plan-push`. Another device runs
  `vibe plan-sync` and `/gusta-sketch <slug>` to resume after the last
  finished stage. An unfinished stage starts again. Kept wireframes are
  committed under `spec/ideation/<slug>/` and deleted at conversion.
- **Breaking**: `vibe ab main` and `vibe ab pick` are removed, and so is
  gusta-design-mode's showcase path. A chosen prototype is no longer
  adopted into the checkout. `vibe ab keep <slug> --variant <v>` keeps it as
  a reference branch (`sketch/<slug>`, without the mock scaffold) and pushes
  it when a remote exists. Stage-4 tasks cite the branch in a new optional
  `ref:` task field, and the implementer reads it as a reference.
  `vibe prune` deletes the branch once every task that cites it is done.

## 0.17.14

Released: 2026-12-01.

- `/gusta-update` now submits its installation and migration commits for
  integration into the configured land branch. The project settings select
  a remote push, local merge or pull request. The update reports the result.
- A failed required browser check on the current candidate now puts the
  integration gate in `failed`. `vibe integration accept` returns the repair
  command. An existing `waiting-agent` gate with a saved required failure
  accepts a descendant commit under the same token and original deadline.
  The repaired SHA needs its own evidence. Pending required checks hold
  landing, and optional failures do not require a repair.

## 0.17.13

Released: 2026-12-01.

- Publishes the 0.17.12 changes below: 0.17.12's CI failed, so it never
  reached npm.
- Tests: the plan-cancellation test waits for the killed command to be reaped
  (the shell forks it, so it can linger as a zombie on a loaded runner), and
  `vibe ab bench` no longer shares a dev-server port with the A/B serve tests.

## 0.17.12

Released: 2026-12-01.

- SETTINGS `observe` (default false): while on, `vibe status` and loop
  unit/work worker prompts carry one line asking sessions to note what looks
  slow, costly or confusing with `vibe observe add` and move on, and the CLI
  keeps one local time/token line per loop unit and work session. Off, nothing
  is added to any prompt. `vibe observe show` summarizes notes, costly and
  outlying sessions and slow task checks; gusta-self-improve scouts start from
  it.
- `/gusta-improve`: a user-invoked skill for large or risky improvements (what
  gusta-self-improve parks for a person, or a directed refactor). It turns them
  into hypothesis variants, screens them without a model, measures the same
  task on each variant, and hands the one the person picks to gusta-plan.
- `vibe ab bench <slug> --prompt-file <task>` runs one task on every variant in
  rotating order, puts each worktree back to its last commit after every run,
  and reports median, range, cv and the ratio to the first variant for tokens,
  time and passing checks (`--command`).
- Skill texts drop about 2 KB of repeated or CLI-enforced sentences.

## 0.17.11

Released: 2026-11-30.

- `vibe prune` keeps a session worktree whose HEAD land already holds while
  it is still at work: a working or ready shared-integration participant, an
  active work group's checkout (adopted or owner session) or unit workspace,
  and any path the same sweep kept elsewhere stay, with the reason and the
  withdraw command that releases a participant.
- `work run` stops with outcome `target-lost` when its checkout disappears: each
  worker's change is committed in its own workspace and the attempt stays
  doing (directive `restored`) instead of freezing blocked, and
  `targetLost.restore.command` names the branch and commit to restore before
  rerunning.
- `vibe integration finish --solo` verifies and lands land plus this session
  alone; other live sessions are deferred with reason solo unless their changes
  since the common commit, or the touches of the task they are doing, overlap
  this session's changes (`solo-overlap`). Waits list what each working session
  is doing and name the option, and `coordination-unknown` reports its cause
  (`push-backoff`, `unpublished`, ...) instead of the whole coordination view.
- Agent acceptance has a `post-land` stage for checks only the landed commit's
  CI can show: the gate never waits for it, a landing returns it as
  `postLand`, and the loop report's next lists it with that commit's CI result.
- `vibe loop --review risky|all` (with `--reviewer-provider`/`--reviewer-model`)
  sends each completed task's commits to a read-only reviewer on another tool
  first before the next unit; P1/P2 findings become the next task (two fix
  rounds per task, then parked), and a review that cannot run is reported as
  not run.
- `vibe loop --wait-event` waits for a run started in the background a moment
  ago, carries a unit's judgment on its `unit-finished` line so a host waiting
  for both reports that unit once, and leaves out inbox lines about tasks
  another session owns.
- A unit that ends with continue and leaves its work uncommitted keeps the
  task's route for the next unit; the unit contract tells a unit with only the
  closing left to close the task instead of continuing.

## 0.17.10

Released: 2026-11-30.

- A task brief carries a referrer (a decision that points at a cited one) as
  context: what it requires or delegates to is listed as unfollowed instead of
  carried (`--deep` still follows it), so a hub decision's referrers no longer
  drag their own dependencies in. The task budget (`size.budget.over`) counts
  only what the task pulls in itself, not what global rules, the domain scope,
  referrers or flow·constraints require, and `size.byKind` shows where a
  brief's size comes from.
- `vibe status` lists reserved task IDs that a local branch has committed but
  the plan branch lacks (`unpublishedPlanning`) with the plan-push to run.
  gusta-update-ssot publishes its planning commit even while a doing task cites
  the changed SSOT, and reports the impact afterwards.
- An ideation dropped whole (no [o] in explored or domains, each [x] with its
  reason) converts without an adopted domain. A review finding adopted by the
  planning commit alone closes with `→<ID>-n` or `→cfg:<key>` instead of a
  task; lint checks that the target exists.
- Init and update confirm that required checks map to ARCH tiers or named
  plans from the execution summary, without running the full checks to validate
  that mapping. Start reviews that plan and changed inputs, repairing only
  missing or changed connections instead of repeating the project-rules audit.
- A gate cancelled or timed out while waiting for the heavy verification lock
  keeps that cause in its result. Shared integration retains earlier successful
  receipts and reports cancellation or exhausted time instead of suggesting an
  implementation repair.

## 0.17.9

Released: 2026-11-19.

- A timed `vibe loop` with a shared integration gate runs that gate once
  when the closing window opens. It used to repeat the window's flush until
  the deadline and then skip the gate, ending without a final check; now the
  window runs only a queued repair and the close runs the gate.
- Phase gates: every `batchSize` completed tasks (3 by default), a timed loop
  runs the batch checks on that commit in its own worktree in the background
  while units go on. A failure that repeats on a second run becomes one
  fix-gate task that runs next, so failures surface hours before the closing
  gate. A phase starts only when its measured time ends before the closing
  window. Its samples do not size the closing reserve, and the run is stopped
  and its worktree removed before the closing gate. `vibe loop --dry-run`
  shows `phaseGates`. The final gate and the reserve are unchanged.
- References shrink from 168KB to 124KB: verification, runner, workflow,
  loop-control, session and coordinator drop CLI internals and duplicates.
  The agentChecks format is its own small file, so units and workers no longer
  point at the whole verification contract. The command-adapter protocol
  moves to `gusta-manage-work/references/adapter.md`. Group verification no
  longer claims E2E, which runs in CI only. Reference sizes are capped too.
- Skills carry far less text for the same behavior. Every SKILL.md together
  drops from 217KB to 127KB: CLI internals, rules the CLI already rejects
  with a message, and restated procedures are gone, and rare branches moved
  to references.
- Skill descriptions say only when to call a skill (12.2KB to 4.9KB in all;
  they ride in every session). The five common rules shrink by half and no
  longer need per-skill exceptions for gusta-start and gusta-create-narrative.
- A `vibe loop` unit gets `gusta-start/references/unit.md`, its own contract,
  instead of the whole gusta-start skill: a task unit's prompt drops from
  35KB to 12KB, a planning unit's from 26KB to 6KB. gusta-implement-task
  keeps its own common rules there.
- `test/context-budget.test.mjs` caps descriptions, SKILL.md files, the unit
  prompts and the repository CLAUDE.md just above their current sizes.
- FORMAT names `gusta-self-improve` in the `land` setting.
- `work next` `complete` in a directly called session names the same path
  as autopilot: the owning session, then `vibe integration finish` (it said
  `vibe push --target <landFrom>`, which reached the same shared gate). The
  unused `landFrom` field is gone.
- gusta-create-ssot records deferred priorities as `[o]` scope exclusions
  (ideas to revisit go to ideation) instead of `[x]`, which FORMAT reserves
  for decisions no longer in force. Session tags are described as 2–8
  alphanumerics, matching the CLI.

## 0.17.8

Released: 2026-11-18.

- `gusta-showcase` continues in design mode once the person picks a main:
  `vibe ab main <slug> --variant <v> --tag <tag>` opens design mode on this
  checkout (moving to `design/<tag>` off a protected branch) with the main
  variant's worktree as the edit target. Every server and the hub stay up,
  the hub marks the main, and the session carries the other variants'
  strengths into it live. Picking another main commits the previous main's
  edits to its own branch.
- When the person says the design is done, `vibe ab pick <slug>` commits the
  main's pending edits to its branch, brings it into this checkout
  uncommitted without the mock scaffold, cleans up servers, hub and
  worktrees, and logs the adoption. The design ending follows: task checks,
  one commit, SSOT update, then `vibe integration finish` to the configured
  land branch. `vibe design verify|end` refuse while the main has not been
  picked, and `vibe ab stop --remove` also ends the showcase design.
- The design-mode ending updates the SSOT before submitting to the shared
  integration.
- `vibe ab add` (remix variants) is removed; refining the main in design
  mode covers it.

## 0.17.7

Released: 2026-11-18.

- New skill `gusta-plan`, now the planning entry point: give requirements all
  at once or grow them in conversation. Each requirement becomes a row in an
  interpretation table (decided, gap with a recommendation, conflict with an
  existing decision, sensitive `[?]`, needs a mockup, needs coded variants,
  deferred), and the decided table becomes SSOT and tasks pushed to the
  planning branch with `vibe plan-push`. What must be seen continues in
  `gusta-sketch`; what must be coded and compared is recorded and pointed to
  `/gusta-showcase`. `gusta-sketch` is now the visual path, and both share one
  ideation procedure and template (`gusta-plan/references/ideation.md`).
- Planning pointers name `/gusta-plan`: `gusta-start` with nothing to run, the
  loop's `needs-sketch` hint (the reason code is unchanged), the last task's
  STATE next, changing a provisional decision, adopted code-review findings
  and the managed agent-instructions block (run `gusta-update` to refresh it).
- Verification spends one deadline end to end: waiting for the heavy lock,
  preparing a candidate worktree and every gate command share the original
  budget. A cancelled or timed-out gate is reported as such, not as an
  environment failure, keeps its receipts and its deadline, and the prepare
  command's process group is cleaned up.
- Closing a task removes only its own IDs from generated STATE next lines and
  keeps other tasks and free-form handoffs untruncated.

## 0.17.6

Released: 2026-11-18.

- `vibe loop`: whatever a unit leaves uncommitted is kept as its snapshot
  (`refs/gusta/units/<tag>/…`, never published) whatever its outcome, so a
  unit ending `blocked` or `completed` with stray changes no longer stops the
  run on a dirty tree. Only a unit that wrote the host's report still stops it.
  A restart adopts the uncommitted work an older run left after its last unit
  (only the run's report committed since) as that unit's snapshot instead of
  refusing to start.
- Unit results gain `continue`: the unit made progress and a fresh unit
  carries on from its snapshot (continue, then split, then park, like a unit
  cut at its time limit), with its `next` handed to the continuation.
  `blocked` now needs `blocker.dependency` and `blocker.resume`; a blocked
  answer without an outside dependency goes back to the same session once to
  finish the work, and is taken as `continue` if it is still blocked. Host- or
  integration-owned agent checks are handed over not-run, never a blocker.
- A task whose unit ended unfinished with no commit and no newly checked
  acceptance runs its next unit on another tool in SETTINGS `agents` at the
  same level or a higher tier (route source `escalated`, event
  `route-escalated`, an inbox `decided` line). A `--provider` pin is kept.
- `vibe loop --wait-event` counts only the current run's events (or the run
  named with `--run <runId>`), so a restart of the same tag no longer returns
  the previous run's `stopped`/`finished` first; `--detach` returns the run's
  starting `cursor`. Waiting no longer prepares a session workspace.
- Shared integration: a failed or conflicted gate no longer blocks later
  integrations and plan-push forever. Past its deadline the next `finish`,
  `withdraw` or `plan-push` moves it to history as expired, and `vibe
  integration abandon --token <token>` releases one whose cause the cohort
  cannot fix. Receipts and cached successes stay.
- Shared integration: another session's ready work that land already holds is
  recorded landed outside the gate (unverified) before a cohort forms, so its
  commands no longer run.
- Shared integration: `--verify` commands naming a machine-local path (home,
  temp directory, npx cache, or any absolute path existing only on this
  machine) are refused on submission, and `vibe integration ready --verify` now
  records its commands. Such commands an older version stored on another
  device are reported `notRun` instead of failing the gate. A command whose own
  script or package is missing (`MODULE_NOT_FOUND`, `ENOENT`, "can't open
  file") is an environment failure, not an implementation defect.
- Upgrade with `/gusta-update`; upgrade every device of a project together.

## 0.17.5

Released: 2026-11-17.

- Agent results: a short candidate SHA expands to the full commit in the
  worker's workspace, a format error names the field and its form, and a result
  that breaks a format rule goes back to the same session once for corrected
  JSON instead of failing finished work. A task's own later report may redefine
  its acceptance IDs; another task reusing an ID is refused with the differing
  fields, and reassigned workers receive the recorded definitions.
- Shared integration: candidates live beside the other CLI worktrees (outside
  `.git`), new worktrees run the ARCH verification decision's `prepare:`
  commands before any check, and a prepare failure is reported as the
  environment's. `vibe beat --end` closes the session's participant,
  `vibe integration withdraw --participant <id>` lets an owner stop one that
  will not submit (landed outside the gate is recorded unverified), waits list
  each blocking session with its cause and next step, and a landing clears the
  unlanded rows it carries and removes its own candidate.
- `vibe session open` returns the session already opened with the same kind
  and tag; session commands report only the participant, not the whole record.
- `vibe check -- <program> <args...>` keeps argument boundaries; `vibe ci wait`
  reports a run it never saw as `unchecked`, waiting longer on the public page;
  `vibe design verify` with no task check is not a pass; `vibe inbox add`
  accepts a whole FORMAT line in `--file` and a list in `--ref`; `vibe <command>
  --help` shows that command; `vibe lint` points to `gusta lint`.
- Work groups: a built-in worker's `[x]` checks are recorded as `[v]`, contract
  mismatches name the part that moved, a note without a status waits for the
  next dispatch, a stuck operation names `work recover`, task submissions
  default to 15 minutes, and stopping the CLI stops its checks.
- Loop reports keep their headings apart when rewritten, and a run stopped by
  failing units says so. Task size budgets count only what the task pulls in
  itself (`taskChars`).

- Sessions on other devices no longer hold the shared gate when they are
  away: a paused session, one with no signal for 90 minutes or a ready one
  whose head cannot be fetched is deferred (never withdrawn, landed or taken
  over). A loop merges what landed into its branch at start and at every unit
  boundary (never rebasing), stops with `land-conflict` and the files on a
  conflict, and stops tasks another device took meanwhile, recording them in
  the inbox.
- `vibe session open --from-head` opens from HEAD despite uncommitted changes
  in the original checkout and lists them as `excluded`.
- `vibe integration finish --no-push` verifies and lands on the local land
  branch only; the next finish or push publishes that held landing as verified.
  `vibe design start` on a protected branch moves to `design/<tag>`.
- `vibe loop --request-file` lets the first unit plan a `/gusta-start
  <request>` and runs only the tasks it made and their deps, so planning reads
  leave the host session. `vibe loop --wait-event` waits without model calls
  for the next unit, judgment or end, for progress reports.
- `vibe task reserve` hands out task numbers once across worktrees and devices.
  A revision recording a change already implemented creates no task.
- `gusta upgrade-context --all --out` computes the inventory once; `gusta
  migrate` updates FORMAT lines still as the previously installed template
  had them and reports the rest with their provenance.
- `vibe prune` also removes landed session worktrees and branches and fulfilled
  number reservations. Agent checks that stay invalid after the repair become
  required not-run handoffs instead of failing the unit.
- Upgrade with `/gusta-update`; upgrade every device of a project together.

## 0.17.4

Released: 2026-11-17.

- Unit integration and sync refuse every spec lint error but only the warnings
  the unit added; warnings the base already had are reported as
  `specWarnings` for the starting conversation to clear.
- Verification-plan inputs in the working tree are fingerprinted with Git's
  file modes, so a umask such as 0002 no longer stops a committed success from
  being reused.

## 0.17.3

Released: 2026-11-16.

- Final gates run whenever they are asked: `vibe check --tier batch|group`
  never refuses for earlier failures, and a failure still returns the failed
  commands and a targeted fix. `vibe loop` and the shared integration keep
  queuing repairs for a failed gate within the deadline, closing reserve and
  unit limits. `vibe check --reset-gate`, `--max-gate-attempts`, the runtime
  `gates.json` record and the receipt field `failureSetComplete` are removed.
- Guidance describes current behavior only. The closing reserve is documented
  as it is computed (one full gate, one repair unit and CI), and
  `vibe design verify` as running task checks while batch and CI wait for the
  shared integration.
- Upgrade with `/gusta-update`.

## 0.17.2

Released: 2026-11-14.

- Shared integration waits for participating sessions across devices, pins one
  candidate and owner, and resumes failed or affected checks while retaining
  valid successes. Upgrade all participating devices together before using the
  new coordination protocol.
- Implementation uses child branches; gusta-start and both self-improvement
  paths use owned linked worktrees. Group unit publishing stays on the working
  branch, with the landing branch advanced only through shared integration.
- Keep automated E2E minimal and declared browser compatibility in CI.
  Candidate-scoped computer-use acceptance replaces selected E2E coverage;
  required checks without evidence remain pending. Local design verification
  runs task checks and defers the shared final gate and CI.
- Recommend product stage and support boundaries before implementation, record
  approved choices in ARCH, and freeze actual validation versions per candidate.
  Update audits inspect real tests, commands, configuration and approved support
  without silently shrinking existing commitments or assuming a product stage.
- Publication reuses successful, trusted CI for the exact commit instead of
  repeating the full suite. Provenance and publishing-tool checks remain enabled.

## 0.17.1

Released: 2026-11-13.

- Named verification plans (`vibe check --plan` or an ARCH `plan:` line) save
  successful checks separately and resume failed or unfinished checks. Reuse
  requires unchanged declared inputs, commands, environment and scope.
- Verification rejects input or plan changes during execution and checks the
  exact committed plan and selected inputs before carrying proof to a final
  candidate, including bookkeeping-only changes.
- Checker process groups are cleaned up after completion, failure, timeout and
  cancellation so owned child processes do not remain in the background.
- Skills reuse existing behavioral evidence, add tests only for real coverage
  gaps and recover with failed or affected checks instead of unconditionally
  repeating the full gate. Existing time and retry limits remain in force.

## 0.17.0

Released: 2026-11-13.

- Breaking: SETTINGS `agents` is required. `/gusta-init` shows the installed,
  logged-in Claude and Codex tools (`gusta agents`, no model calls) and asks
  which to use and in what order. `vibe loop`, `work run` and `vibe preflight`
  stop with `needs-init` until it is set; an explicit `--provider` still runs.
- Per-task model and effort: tasks carry `run:<tool>/<model>@<effort>`, which
  gusta-create-task picks as the cheapest sufficient option in the catalog, and
  are sized for one session (one concern, at most 5 non-test touches, a brief
  budget; lint hints above that). Loops and work groups route every unit
  deterministically — explicit flags, then the task's `run:`, then the first
  agent's own defaults — and move an unavailable recommendation to the nearest
  allowed capability. Reviewers prefer another tool; recovery units never route
  lower. Effort reaches the CLIs (Claude `--effort` and
  `CLAUDE_CODE_EFFORT_LEVEL`, Codex `model_reasoning_effort`); reports show
  recommended → actual.
- Usage-limit fallback: limit failures (a whole tool or one model family) are
  classified with their reset time and shared across the clone. The same task
  restarts on the next candidate inside `agents` without spending repair,
  failure, unit or gate counts. When every candidate is blocked the loop waits
  without model calls if the reset fits the deadline, else stops with
  `usage-limit`.
- The final gate runs once: `vibe check --tier batch|group` refuses a fourth run
  after three failed gate rounds per session, also outside `vibe loop`, and a
  failure points to the failed commands for a targeted fix. `vibe check
  --reset-gate` is for humans.
- Slow checks stay out of tasks: task-tier checks run once before commit
  through `vibe check --tier task`; their durations are recorded and commands
  averaging over 60 s are suggested (inbox) for the batch gate. Task acceptance
  lists task-tier checks only, ARCH verification decisions declare task/batch/CI
  tiers (lint hints when missing), and briefs keep pre-push verification
  decisions when tiers are undeclared.
- Upgrade with `/gusta-update`; the next spec skill you call sends you to
  `/gusta-init` for the `agents` question.

## 0.16.0

Released: 2026-11-13.

- Breaking: session coordination moves off code branches. Who is doing what
  (`active`), the decision inbox, the activity log and the new `unlanded` table
  (tasks finished but not yet on land) live in `SESSIONS.md` on an orphan
  coordination branch (SETTINGS `coord`, default `gusta`) that is never merged
  into or rebased onto work branches. Only the CLI writes it, through git
  plumbing, so the working tree, HEAD and index never change. Worktrees of one
  clone see each other at once and claims are atomic, with or without `push`.
- With a remote, every event (claim, release, inbox, task done, landed,
  checkpoint, session start/end, 30-minute loop refresh) pushes the
  coordination branch (`coord-push`, default `true`). Failures never block
  work and back off for 10 minutes. `vibe status` shows other sessions' branch
  and commit and whether that commit is on the remote yet, plus `held` and
  `unlanded` tasks. An existing `gusta` branch used for something else is
  refused — set `coord` to another name.
- New `vibe inbox add|resolve|list` and `vibe log`. Skills record session state
  only through `vibe beat|claim|inbox|log` (common rule 2). STATE keeps cfg,
  ssot, tasks, ideation, review, work and next; `## log` is no longer required.
- Upgrade every device of a project together, then run `/gusta-update`: its
  `gusta migrate` step moves STATE's `active`, `inbox` and `log` to the
  coordination branch and is safe to repeat from any checkout. Older CLIs claim
  through land's STATE and do not see newer sessions.
- `gusta-init` asks whether you run an integration branch: no — finished work
  lands on the default branch; yes — it collects on an integration branch such
  as `develop` and `vibe deploy` fast-forwards the default branch.
- Opt-in automatic versioning (SETTINGS `version: auto`): when the CLI advances
  the release branch (`deploy`, else `land`) it bumps `package.json` and its
  lock — minor when a newly confirmed `[o]` SSOT decision landed, patch
  otherwise, major only by hand (a manual bump is left alone). Skipped for
  `land-via: pr` and bookkeeping-only pushes; signed when `commit.gpgsign` is on.
- Opt-in agent instructions block (SETTINGS `agent-block`): `gusta agent-block`
  writes a short GUSTA pointer between `<!-- gusta:begin … -->` and
  `<!-- gusta:end -->` in the project's `CLAUDE.md`/`AGENTS.md`. Text outside
  the markers is never touched, and `CLAUDE.md` is never created where only
  `AGENTS.md` exists. `gusta check` reports a missing, stale or broken block.

## 0.15.2

Released: 2026-11-13.

- Add opt-in `usage-measurement` (default `false`) for local token, model and
  cache accounting across shared Claude/Codex adapters and native Claude
  conversations. Native reports use an exact session baseline and include only
  proven child sessions; duplicate observations and missing counters remain
  explicit rather than inflating totals or presenting unknown usage as zero.
- Save JSON and readable Markdown usage reports, and deliver their summary and
  clickable report link in the initiating start/self-improvement conversation's
  final reply. Native and adapter totals retain separate scopes and coverage
  limits; no prices, savings or subscription quota are inferred.

## 0.15.0

Released: 2026-11-12.

- Plan first, then let it run. New `/gusta-sketch` is the planning entry: it
  draws the idea as one self-contained HTML mockup page in the untracked
  `.tmp/sketch/<slug>/`, served on one local port by the new
  `vibe sketch serve|stop|status`, with variants side by side when there is a
  real choice. What the user decides becomes ARCH/SSOT and tasks through the
  internal planning skills; what they defer is recorded in `spec/ideation/`.
- `/gusta-start` only executes existing tasks, unattended: no mode question —
  it shows the run (tasks, order, gates, land/push, tasks other devices hold)
  and starts. With no runnable task it stops and points to `/gusta-sketch`;
  `vibe loop` stops with `needs-sketch` instead of planning untasked work.
- The together/hand-off mode is gone. Skills ask only when the user called
  them directly; anything gusta-start runs never asks (common rule 4).
- The `ideation` skill is removed; its document template moves to
  gusta-sketch. `gusta-showcase` (code variants, one port each) now says it
  carries the change from docs to code. `vibe format --section ideation`.

## 0.14.0

Released: 2026-11-12.

- Rename the package to GUSTA for its open-source release — *Gustum usque
  sere, tuum aperi.* The npm package is now `@haeram/gusta` (`npx @haeram/gusta ...`;
  npm refuses the unscoped `gusta` as too similar to an existing name and
  `@gusta` is another account's scope), its
  command `gusta`, the repository `hetarho/gusta`, and every skill takes the
  `gusta-` prefix (`ideation` keeps its name): start-vibe → gusta-start, start-design →
  gusta-design-mode, show-ab → gusta-showcase, self-improve →
  gusta-self-improve-remote, self-improve-local → gusta-self-improve,
  haeram-init → gusta-init, haeram-setting → gusta-preference, haeram-report →
  gusta-send-issue, update-haeram-spec-creator → gusta-update, and the internal
  skills become gusta-<name>.
- Breaking, no compatibility layer: the install lock is `.gusta-lock.json`,
  verification commands receive `GUSTA_*` (e.g. `GUSTA_DIFF_BASE`), runtime
  state lives in `.git/gusta/v1`, refs under `refs/gusta/`, sibling worktrees
  in `.gusta-worktrees`. Finish running loops, work groups and design mode,
  remove the old skills and lock, then install `gusta`; update ARCH commands
  that read `HAERAM_*`.
- gusta-send-issue (was haeram-report) now files its anonymized findings as a
  GitHub issue on `hetarho/gusta` after the user confirms the preview; without
  `gh` or a login it hands over the new-issue link and body instead. It never
  posts unattended.
- README rewritten in English (`README.ko.md` in Korean); detailed guides
  moved to `docs/`, past design notes to `docs/history/`.

## 0.13.1

Released: 2026-11-12.

- Add a read-only upgrade-context inventory covering first-party documents,
  scoped instructions and execution evidence. Upgrades audit even when current,
  recommend framework alignment and confirm semantic policy changes before
  updating settings and active documents; history and ownership stay protected.
- Refresh unattended loop verification from the current ARCH at unit and final
  boundaries so approved planning changes cannot leave the final gate running
  obsolete commands. Incomplete tier contracts remain blocked across restarts;
  explicit caller verification overrides remain unchanged.
- Stop specification migration before writing when SETTINGS is invalid. Preserve
  the original settings and legacy STATE configuration for an explicit correction
  instead of replacing invalid owner choices with inferred branch settings.

## 0.13.0

Released: 2026-11-12.

- Route out-of-format task statuses to repair instead of treating the
  specification as settled. Task units receive the implementation skill and
  provider-specific paths without duplicating common instructions.
- Accept task completion only with a dated archive, removed STATE row and no
  new specification lint errors. Give a rejected close one repair unit before
  parking it for the initiating conversation. Final integration and closing
  gates reject specification lint errors and unresolved close rejections. The
  host reconciles actual repaired evidence without a synthetic child report;
  explicit unverified WIP handoff remains available.
- Validate the committed candidate before final publication. An uncommitted
  specification repair cannot make an invalid commit publishable.
- Respect another active session's task ownership when repairing a malformed
  task close; repair does not authorize taking over its in-progress task.
- Keep IPv6-only A/B previews reachable when localhost resolves only to IPv4;
  serve results, status and hub frames share the verified loopback URL.
- Document standalone task start/close commands and the existing A/B scaffold,
  follow-up, residue and adoption flow.

## 0.12.4

- The initiating start-vibe conversation remains the orchestrator. CLI loops run
  fresh units and return durable results; a helper exit or its automatic repair
  limit does not complete the user's objective. The session re-plans recoverable
  failures within the original deadline and total budget, preserves cumulative
  attempts and required verification, and records CLI defects for later package
  maintenance. Detaching requires a real parent continuation connection.
- Bound final-gate recovery by progress: the default three-failed-round cap allows
  an extra repair for a strictly shrinking failed-command set in the same fully
  observed plan, or complete test IDs certified by a structured check adapter.
  Generic test logs remain diagnostic. New, unknown or interrupted failures do
  not earn an extension. Results expose
  attempts, pending repair tasks and actual publication. Add an explicit absolute
  `--deadline` and live deadline/reserve configuration with applied receipts;
  changing push frequency never establishes a deadline.
- Expose termination notification capability and parent-readable terminal
  evidence. Local outbox records and acknowledged hooks remain distinct from
  confirmed user delivery; launchers disclose missing automatic chat delivery.
- Add `vibe checkpoint --handoff` for remote continuation without final repair or
  integration. It preserves WIP on its own remote branch even when final push is
  disabled, retries an unchanged snapshot's remote push, and returns its ref,
  commit, unverified status and next action.
- Default `work status` to current ownership/work summaries; request history with
  `--details` and optionally `--work`. Add brief `--summary` and whole-block
  section paging without cutting required SSOT context. Skills select needed
  blocks/report sections instead of printing nested briefs and whole histories.
- Probe standalone execution in its actual checkout. Preflight distinguishes
  missing dependencies, network restrictions and permission failures; launcher
  instructions avoid redundant probes and irrelevant workspace installs.

## 0.12.3

- Headless sessions no longer stall on permissions. A `vibe loop` stopped at preflight because its Codex worker, in the default workspace-write sandbox, could not reach the network, and start-vibe allowed `--permission-mode bypass` only on the owner's explicit request — so an unattended run waited for a person who was not there. SETTINGS gains `permission-mode` (`bypass`|`acceptEdits`, default `bypass`) for every headless session the CLI starts to write code: `vibe loop` units, `work run` workers (new `work run --permission-mode`), show-ab variants and the `vibe preflight --probe` worker. `bypass` runs Claude with bypassPermissions and Codex with `--dangerously-bypass-approvals-and-sandbox`; `acceptEdits` keeps the old allow-list/sandbox behavior. An explicit `--permission-mode` overrides it for that run; reviewers stay read-only. A resumed Codex worker in bypass mode now keeps its session (`exec resume <id>`); it used to start a new one.
- CI nobody can read no longer holds the work. Without gh or a token, a private repository's public page is closed, so `vibe ci wait` polled until its deadline (inside `vibe loop`, the rest of the run's time) and returned `timed_out`, which queued a pointless fix-ci task. Now CI that no transport could read within the no-run grace (2 minutes by default) — or a checkout without a GitHub remote — returns `unchecked` (ok, never counted as a pass): the loop goes on without a repair task, the report lists `- CI <sha>: unchecked (...)` under checks and `- check CI later: <sha> <commit URL>` under next, and the `finished` notification carries `ciUnchecked` at level `attention`. CI that was read once is still waited for, so its outage stays `timed_out`. `vibe preflight`'s `ci-access` is now informational and never stops autopilot.

## 0.12.2

- See what a running agent is doing. Claude now runs with `--output-format stream-json`, so a `vibe loop` unit log and each `work run` dispatch log (`dispatch.log`, under `logs/<attempt>/`) fill as the session works instead of at the end; Codex already streamed. The result is still the schema-validated final `result` event. Dispatch records keep only the log path and a short `error` (the adapter's last plain stderr line), and no `work` command prints log content, so a worker's transcript never reaches the coordinator's context.
- Add `vibe loop` owner notifications beyond failures: `needs-judgment` (at most once per unit that adds inbox decided/parked or `[?]` items) and one `finished` run summary (status, units, items waiting for judgment, parked, push result, report). Every notification payload now carries `level` (`failure`/`attention`/`info`) so a `--notify-command` can filter.
- Add `work run --detach/--status/--stop`: a detached runner host that survives the terminal or chat ending, file-only status (never log content) that reports a dead host as `host-lost`, and a CLI stop so an unattended session never runs `kill`. A stop during the final group verify or prune now kills the verify and ends the run `interrupted` (it used to run to the end), and heartbeats continue through that phase so a long verify no longer looks stale. Pruning a merged unit also deletes its dispatch logs.
- A stopped or timed-out unit/group check now ends everything it started. Checks ran through `exec`, which signals only `/bin/sh`; a shell that forks its command (dash on Linux, or any compound command such as `npm test` spawning workers) left that command running after the gate gave up. Checks now run as their own process group, like `vibe check`.

## 0.12.1

- `vibe loop` no longer ends the run when a unit hits its time limit. The 1-hour unit limit catches a stuck session; before, one cut unit failed the whole run, its uncommitted files blocked every later step, and the closing gate and push were skipped, so a night of committed work stayed unpublished. Now a unit cut at its limit (or by the output cap) or a failed unit has its uncommitted changes snapshotted to a local ref (`refs/haeram/units/<tag>/<run>-<n>`, never pushed; staged-only content is kept as a second parent), only those paths return to HEAD, and the next fresh unit continues from the snapshot. A task cut again gets one split unit (narrow it, move the rest into dependent tasks), and a task still cut after that is parked in the inbox while other tasks run. Only a cut with no changes counts as a session failure, and a run stopped by session failures still sends what earlier units committed through the closing gate and push. A unit that reports success but leaves changes still stops the run with them in place, since they may be the owner's. Cuts are `unit-cut`/`unit-leftover`/`task-parked` events (no failure notification) and `cut (...)` report lines; kept snapshots are listed under the report's next.
- Unit limits follow the plan. An explore task's unit runs its timebox plus 30 minutes (it was cut at 1 hour regardless of `explore:2h`); an explore task whose timebox no longer fits the work window is skipped, and the run closes with `explore-no-time` when only such tasks remain. Every unit is capped at the start of the closing window instead of the deadline, so a long last unit cannot eat the gate's reserve, and no unit starts within 10 minutes of that window. The unit's assignment carries its limit, and the prompt tells it that cut work is handed on.
- Add `vibe loop --tasks 'T### ...'`: the run works only those tasks, plus tasks it creates for them (a split's follow-ups, a new prerequisite, gate/CI repairs), and closes with `scope-done` through the gate. It refuses to start when a scoped task waits on an unfinished task outside the scope. Task choice no longer depends on the STATE next line's format, which a unit had to keep rewriting. `--timeout-ms` and `--tasks` are now in `vibe --help`.

## 0.12.0

- Clean up after work by default. Runners left every unit worktree, branch and failed integration/review candidate behind, and `work cleanup` kept worktrees holding ignored install output and never deleted branches, so a long-running project accumulated dozens of `.haeram-worktrees` (tens of GB) and `task/*`, `work/*`, `wip/*` branches, some pushed. Now, with `prune-branches` on (the default), the CLI deletes what it created once nothing needs it: `work cleanup` removes the unit worktree with its ignored output and deletes the merged unit branch, its `refs/haeram/checkpoints/<attempt>` ref and the remote `wip/<attempt>` (`--push` groups), and force-removes the detached integration/review candidates; a runner prunes its integrated and released units when it stops (before releasing the group, so no session reads a unit mid-cleanup as live work); `vibe prune [--tag <tag>] [--work <name>]` — the last step of a session and of `vibe loop` — also deletes the session's `wip/<tag>` (locally once the tree is clean, on the remote once HEAD is on the push branch) and closes a finished group (no remaining tasks, branch merged into its base or push branch: planning worktree and `work/<name>` removed, status `pruned`). `vibe ab pick` / `stop --remove` delete variant branches too. Unmerged commits, uncommitted changes, live attempts, adopted (`--workspace current`) groups and branches checked out elsewhere stay and are reported under `kept`.
- Add `spec/SETTINGS.md`, package behavior the owner chose: one `- key: value  # note` line per key, a missing file or key means the default, an invalid value is a lint error and disables what reads it (prune refuses to guess). `vibe settings [--set key=value]` shows the effective values with their source and writes the file; the meta skill `/haeram-setting` shows them as a table and changes only the values named. The first key is `prune-branches` (default `true`; `false` restores the old keep-everything behavior).
- Branch strategy is a setting, not hardcoded `main`. SETTINGS gains `land` (where finished work lands: start-vibe session end, self-improve(-local), work groups; `current` = stay), `land-via` (`merge`|`pr`), `push`, `deploy` and `plan`. `vibe push` now lands per these: push true syncs and pushes to land as before; push false merges into the local land branch (land merged in first, so land only fast-forwards; its checkout must be clean); `pr` pushes the work branch and opens a PR into land (gh when available, else base/head are returned). New `vibe deploy` ("배포해줘") fast-forwards the deploy branch to land and refuses when deploy has commits land lacks. The planning branch defaults to land, else the repository default branch — no more implied `main`. Work groups that finish return `landFrom` and land with `vibe push --target <landFrom>`; the old "ask whether to merge into main" / "park the main merge" directives are gone. self-improve opens its PR into land. `vibe status` reports `settings` (with `unset`), and `vibe preflight` reports an undecided land without blocking (autopilot commits on the current branch; haeram-init settles it in pair mode).
- STATE cfg `push`/`plan` move to SETTINGS. They are still read while SETTINGS lacks the key (cfg push `<branch>` = land on it and push) — `vibe status`/`vibe settings` list them as `legacy`; lint stays quiet because integration requires a warning-free spec — and the new STATE template drops them. `haeram-spec-creator migrate [--dry-run]` applies structural migrations to spec/ idempotently (first: cfg push/plan → SETTINGS) and reports FORMAT drift (`format.missing`/`extra` per section), unset settings and lint. `haeram-spec-creator outdated` returns the installed (lock), running and latest npm versions plus CHANGELOG entries since the installed one; CHANGELOG.md now ships in the package.
- Add meta skills `/haeram-init` (asks only the unset settings — branch strategy presets: merge straight to the default branch, stage on an integration branch and deploy on request, PR, or commit only — and writes them with `vibe settings --set`) and `/update-haeram-spec-creator` (outdated → install → migrate → FORMAT merge keeping the project's own rules → lint → install and spec commits). Every spec skill's common rule 1 sends unset settings to haeram-init first; autopilot and runner-assigned sessions never ask and commit on the current branch.

## 0.11.0

- Add `/show-ab` and `vibe ab`: build 2–6 variants of one change in parallel and compare them side by side. `vibe ab start` creates a branch (`ab/<slug>/<v>`), a sibling worktree and a free port per variant and runs the dependency setup in all of them at once; `vibe ab run` launches one write-capable headless session (Claude or Codex, new `variant` adapter role) in a variant's worktree and commits its changes on the variant branch, returning only a summary and where to look; `vibe ab serve` starts each variant's dev server on its own `$PORT` and waits until it listens (a server that never listens is reported with its log tail); `vibe ab exec` runs one measurement in every variant, alternating them per repetition, and reports median/min/max and exit codes; `vibe ab pick` merges only the chosen variant into the current branch and cleans up, `vibe ab stop --remove` discards. Variants never edit spec/; adoption is recorded like a design ending (STATE log, then update-ssot if a rule changed). Pair mode only.
- Prompt-cache-aware waiting and returning. The bundle coordinator waits `work next --wait 3300`: it returns just before the 1-hour prompt cache expires, so waking reads its context at the cache price instead of rewriting all of it at 2× (0.10.0 used 3600, which landed just past the TTL). An autopilot launcher tells the user to come back in a new conversation — its state lives in the report, inbox and loop.json — instead of reviving an expired one. The loop's `- time:` line adds the input-token total and its cache-read share, so per-unit fresh sessions can be checked to still reuse the shared prompt prefix.
- `availableProvider` resolves the provider for one-off headless sessions and is shared by `work scout` and `vibe ab run`.
- Decisions, measurements and open questions: [docs/history/0.11.0.md](docs/history/0.11.0.md).

## 0.10.1

- `vibe loop` records where the time went, so the next speed-up is chosen from numbers. Each unit session gets its own check ledger (`HAERAM_CHECK_LOG`): `vibe check` appends every run, and the host reads it back with the unit's wall time and compact token usage. `loop.json` and the loop result carry `time` (implementation/planning/inbox/failed units with model and task-check time, closing gate, CI wait, host overhead, the three slowest units, token totals), and the closing report adds one `- time:` line under checks. Commands run outside `vibe check` count as model time.
- Add the meta skill `/haeram-report`: run it in a session that used haeram skills and it returns one markdown code block of evidence-backed improvements to the skills and CLI themselves (bugs, ambiguous or conflicting instructions, token and time waste, human time spent on non-decisions, missing capabilities), anonymized so it can move to this repository unchanged. It is read-only and carries no common spec rules.
- Token usage compaction moves to the agent adapter and is shared by `work scout` and loop units.

## 0.10.0

- Orchestrators delegate instead of reading and editing in their own context, whose every later turn re-sends what they read. Add `work scout --prompt-file <file> [--provider] [--model] [--timeout-ms]`: one read-only headless session (Claude plan mode, Codex read-only sandbox, 15-minute default) that returns only `summary`, structured `proposals[]` and compact token usage, so autopilot, headless and Codex orchestrators can hand off exploration like they hand off implementation and review to `work run`. self-improve-local and self-improve discover through scouts (native sub-sessions or `work scout`), and self-improve no longer implements in the coordinator session. The scout prompt's fields match the result schema.
- start-vibe autopilot always hands units to `vibe loop --detach` (fresh session per unit) instead of looping in the conversation; only a work-bundle coordinator stays, and it waits with `work next --wait 3600` in the background rather than waking every 9 minutes.
- Fix `vibe ci wait` without `gh` or a token: github.com job pages carry the job result only in the header text, so every finished run stayed `in_progress` until the timeout. A run that succeeded in 4 minutes now resolves on the first poll instead of after 30 minutes. Page status icons no longer appear as a failed step named `failed:`, and job names drop the stray `>`.

## 0.9.0

- State the philosophy at the top of the README and repository instructions: we curate, our taste is the product; spec first, minimal tokens, fast implementation; low coupling and high cohesion so unit tests stay fast. ARCH, create-task, implement-task, review-code, review-task and self-improve treat module boundaries, dependency injection and unit testability as part of the work.
- `vibe loop` reserves the tail of a timed run for the closing gate. Previously units could consume the whole budget and the time limit skipped final verification and publication entirely. The reserve is measured, not a fixed share: final-tier checks (`vibe check --tier batch|group`, `work finish`, `vibe design verify`), loop units and CI waits record their durations in the runtime `timings.json` (largest of the last 3 samples), and the reserve is the gate twice + one repair unit + CI. Only before the gate was ever measured does a run use 20% of max-hours; `--final-reserve-hours` overrides. No new unit starts inside it; the loop runs the gate, push and CI there (`final-window`). A failed gate queues a repair task with its log and failed tests, runs it inside the reserve and re-runs the gate once; a second failure stops without a push. Gate checks are bounded by the reserve rather than the unit timeout.
- `vibe check --tier task` refuses a command that ARCH declares only for the batch tier (the full suite) unless `--allow-final` records an explicit request, and flags task checks over 5 minutes with `slow`/`hint`.
- In autopilot, `work next` no longer tells a session to spawn a reviewer subagent for `needs-reviewer` (its permission prompt would stall an unattended session); a headless runner reviews, or the item is parked.
- Documentation pass for tokens and correctness: each rule stated once by its owner (verification tiers in start-vibe/references/verification.md, loop control in loop-control.md, self-improve rules in their skills), shorter `vibe format` state/report excerpts, and fixes for stale text (chg line format, ideation plan-push and STATE section order, push wording in `/start-vibe` questions, claims and `work run`, experiment verdicts, broken reference links, unpinned CLI versions). The README groups verification and push in one section and moves release history to CHANGELOG/docs; `기존 프로젝트 이관` now exists for the lint pointer.
- Stabilize the detached-host loop test, which removed its fixture while the host and supervisor were still writing their last events.

## 0.8.4

- Reproduce and fix cancelled loop finalization: immediate stop/signals/time limits never start closing checks with an aborted signal, interrupted verification is recorded separately from test failure, and every exit attempts a journaled host-metadata close. A local replacement runner treating any dirty report as unfinished implementation was a separate caller error.
- Add in-place `vibe loop --configure --push-each-unit|--no-push-each-unit`, durable applied receipts, `--wait-ms`, and `--stop-after-unit`. Configuration applies after the current unit and owned metadata commit, preserves the same host/deadline/unit budget, and keeps the verified-code push and post-push CI gates. Existing `--stop` remains immediate; cancellation intentionally skips new final verification/publication.
- Limit host ownership to the exact report and its own active row. Preserve unknown source/SSOT/task/STATE/report/index edits and stop publication instead of launching an implementation recovery session. Retry metadata operations once, record operational errors separately, and provide explicit metadata-only recovery without worker restart or clearing user stops. Host report commits now also occur at each unit boundary.
- Add atomic status, heartbeat, terminal-write fallback, independent supervisor readiness/lost-host detection, durable failure events/outbox, and an optional tested notification command. Only an actual successful hook invocation is acknowledged; external user delivery is never assumed. OS-wide restart supervision and external messaging integration remain separate operations work.
- Exercise complete unit-to-metadata-to-config-to-next-unit flows with fake workers, isolated Git publication, write/commit/configuration/status faults, real isolated host termination, cancellation, ownership isolation, budget preservation, unknown edits, notification acknowledgements, and verified SHA/CI protections.

## 0.8.3

- Pin the publishing npm CLI and enable its bundled Sigstore client's existing Rekor conflict recovery. A retry-after-success 409 fetches the recorded entry while preserving signing, transparency-log evidence and provenance; unsupported tool versions or configuration shapes fail closed. Exercise recovery and unrecoverable failures against the real publishing tools before release. Consumer dependencies and installation are unchanged.

## 0.8.2

- Add `self-improve-local`: the invoking session remains the orchestrator, read-only child sessions propose improvements before implementation, and only coordinator-approved tasks receive workers. Independent reviews and verification precede integration into the invoking branch; PR creation is not required and remote code push retains its separate authorization.
- Add optional `work start/configure --tasks` scoping across claims, boards, final gates and portable history. Preserve external dependencies and complete lanes, reject removal of running/integrated tasks, and leave unrelated todo unchanged while finishing the approved scope.
- Report the actual integration target for adopted local branches without asking to merge again. Keep final verification current across report-only commits while still invalidating changed code, so closing a local improvement does not repeat expensive suites.
- Separate periodic problem discovery from bounded iterative improvement of one frozen metric. Preserve the initial baseline, best candidate and rejected attempts; test a shared premise after repeated failures instead of retrying the same assumption. Vet measurement sensitivity, work/error counts and correctness before trusting speedups.
- Bundle a dependency-free experiment comparator and append-only JSONL journal with contract fingerprints, conservative noise thresholds, semantic exit codes, duplicate-ID protection and exclusive writes. Local keep decisions remain provisional until independent review and final verification.
- Add `self-improve`: discover recurring performance, test-cost and workflow problems without per-candidate instructions under a standing delegation; iterate one bounded hypothesis at a time, reuse the existing review/task/report workflow, require a separate-session review for every autonomous improvement, and prepare a PR. Large or behavior-changing proposals remain for owner judgment; automatic merge requires separate delegation.
- Add operating, measurement and review procedures plus reviewer/PR templates. Preserve verification scope, record raw comparable evidence and cumulative budgets, avoid repeated long simulations, and distinguish local benchmarks from full-run results. Missing review, execution budget or final checks remain explicit.
- Route explicit continuous-improvement requests and due, enabled idle coordinator sessions to the skill. Activation connects project agent instructions and, when available, a real external scheduler; installation alone does not run a background service. The built-in unit loop and its no-work termination are unchanged.

## 0.8.1

- Keep the open design out of STATE. A design is now checkout-local interactive state in the checkout's own Git directory (`haeram-interactive.json`, written by `vibe design start|end`): STATE travels with every planning commit and `vibe plan-push` to the planning branch and into every worktree, so a `## design` line there could reach unrelated worktrees and stop their push, preflight and loop. `vibe status`, `vibe push`, preflight and `vibe loop` read the local state, so only the designing checkout is held. Starting a design leaves the working tree clean.
- Common rule 2 asks before committing or pushing when `vibe status` reports `design`. FORMAT moves the design rules from State rules to Sessions; the STATE skeleton no longer has `## design`, and lint warns when a 0.8.0 `## design` section remains.

## 0.8.0

- Add `start-design`, a pair-only live design mode. It marks the checkout as designing in a new optional STATE section `## design` (`- since:<ISO UTC> | tag:<tag> | scope:<text>`, kept uncommitted next to the edits), keeps a hot-reload dev server up and edits code exactly as the user describes — no tests, e2e, task files, SSOT edits, commits or pushes while the design is open. When the user says the design is finished it runs every test, then makes one commit with the design, its test updates and STATE log `- YYMMDD design <area>: <what>`.
- Add `vibe design start|verify|end` (plain `vibe design` reports the open design). `start` resumes a design left open by an earlier conversation with its own since and tag. `verify` runs every ARCH task and batch command once on the uncommitted working tree at the batch tier, under the heavy lock and check cache; fast checks run first and a failure there skips the slow suites. `--verify <command>` overrides the batch commands.
- Every skill now asks whether the design is finished before any commit or push while STATE `## design` exists (common rule 2). `vibe status` reports `design` and routes `design` first; start-vibe asks the user in pair and parks it in autopilot. `vibe push` refuses, autopilot preflight fails with a needs-user `design` check and `vibe loop` stops while a design is open. STATE merges union the design section; lint checks one well-formed design line.

## 0.7.7

- Make one planning branch (STATE cfg `plan`, default `main`) the home of every task ID and planning document, whichever checkout or worktree plans. `vibe plan-sync` merges its latest before planning; `vibe plan-push` replays spec-only planning commits onto it (pushed when the remote has the branch, independent of cfg push; otherwise the clean local branch is fast-forwarded) and merges the result back so later task archiving cannot resurrect published tasks. A T### another checkout published first is refused with the colliding files, and the losing checkout renumbers. Commits touching code are refused. `plan: -` keeps the previous single-checkout behavior.

## 0.7.6

- Make start-vibe's default final verification coordinator-owned: workers and reviewers run affected unit tests and fast checks, units collect locally, and one host runs integration/e2e/full suites on the integrated candidate before the target-branch push. Align existing-group migration, skill handoffs and runner examples. Per-unit loop publication now requires explicit `--push-each-unit`; strict-mode `vibe claim` shares only ownership metadata on the remote tree while keeping pending code local.
- Automatically lock batch/group checks, recheck cached passes inside the lock, reject delegated final checks unless explicitly overridden with `--allow-final`, and fail final checks when the committed candidate changes. Guard pushes with `--verified-commit` so remote synchronization cannot silently publish unverified changes.

## 0.7.5

- Archive fully converted ideation documents under `spec/ideation/done/` and remove their STATE rows. Partial conversion stays ready; both create-ssot and update-ssot compare the adopted scope against the actual SSOTs before archiving. Preserve unresolved work in an active follow-up document.
- Lint ideation status, skeletons, domain mappings, unresolved items and archive/STATE conflicts. Keep inbox references valid across archival, accept legacy unmarked domains as adopted, and warn when legacy converted documents still need moving. Archived discussions are historical records rather than current planning inputs.

## 0.7.3

- Track runner integration failures and bounded transient retries by submission ID (or submitted commit), allowing repaired and reapproved attempts to integrate in the same run without repeatedly retrying a failed submission. Applies to Claude, Codex and command adapters.
- When approved submissions cannot integrate and no jobs remain, return `needs-attention` with their attempt IDs instead of waiting on unrelated decisions. Log decision-wait targets, questions and deadlines to stderr and runtime history.
- Default autopilot decision waits to 15 minutes (900000ms); explicit `--decision-wait-ms` still takes precedence. Pair mode keeps its immediate return for unanswered decisions so the user can decide; its unused two-hour wait default remains for compatibility. Coordinators resume immediately after a planning commit and express ordering through task dependencies and notes.

## 0.7.2

- Autopilot resolves reversible planning decisions through the planning skills and records its choices instead of waiting for a user. Blocked tasks receive a fresh recovery unit; CI failures queue a prioritized repair and continue within the configured limits. Persist pending repairs and final CI evidence for resumption.
- Task sessions run affected unit tests and fast checks. Integration/e2e suites run at the target-branch push or final completion gate, with one CI wait per code batch and explicit records of deferred checks.
- The publishing workflow runs its release gate once, avoiding a second identical run through the npm publish lifecycle.
- Remove target-project details from reusable instructions and examples; anonymize historical measurement identifiers. Document project independence for both coding agents.

## 0.7.1

- create-task: shared helpers and types get one common location named in impl notes (and in that task's touches), later tasks point to them by name; tunable values are written as config names, with the number only in the task that defines the config. Applies to solo work too, not only work-group foundations.
- implement-task: search for an existing helper/type/config before writing a new one; solo work may move a helper to a shared file outside touches (noted in limits), workers reuse or note it; read tunables through their config. Before the commit, skim the task's own diff for redefinitions, literal numbers that have a config, unread configs/exports, stale comments and repeated expressions.
- review-task: those same points are findings.

## 0.7.0

- Report with measurements, limits and migration steps: [docs/history/0.7.0.md](docs/history/0.7.0.md).
- One brief assembler for `vibe brief` (standalone) and `work brief` (work groups, runner, `vibe loop`): the task; the current rules of each cited domain (STATE cfg `brief: domain`, the default) or only the cited decisions (`brief: cited`); what they require (`→!`) or delegate to (`→=`), transitively; decisions that reference a cited one; the global rules (cfg `always`, default every ARCH decision); the flow·constraints of each domain it draws from; chg lines after a stale base; the inbox lines about it. Whole blocks, never cut to a size.
- Reference kinds in FORMAT: `→!` requires, `→=` canonical, `→~` related, `→` unclassified (every existing reference). Unclassified references are followed one hop from a block the task depends on and listed beyond it; `/` lists, `–` ranges, whole-domain `→ID` and bare IDs are parsed. Existing SSOTs are not reclassified.
- `vibe brief` takes `T###`, `ID-n` (with referrers), `ID` and `ID@rev` (history since rev), `--ref <commit>` and `--deep`; it prints markdown ending in an `end … chars:N` line (`--json` for data) and exits 1 when incomplete. Provenance: source (working tree with HEAD and dirty spec files, or one commit), domain path·rev·sha256, block path·lines·sha256.
- `decisionBlocks` keeps every line up to the next top-level bullet or heading (unindented tables and continuation lines were dropped before).
- lint: broken typed references are errors, broken unclassified ones and canonical cycles warnings, the unclassified count a review hint; cfg `always` entries must exist and cfg `brief` is `domain` or `cited`.
- create-task cites every decision a task's implementation must obey, so a project can move to `brief: cited` (measured on a 13-SSOT project: `cited` answered 13 of 25 policy questions on existing tasks, `domain` all 25).
- Skills read decisions through the brief; completeness is per block and per brief (`end` line, complete:yes) instead of "the doc's `## chg` is visible". Built-in adapters pass the brief to the model as markdown; adapter payloads keep the JSON shape.

## 0.6.0

- Report with measurements and limits: [docs/history/0.6.0.md](docs/history/0.6.0.md).
- Add `vibe loop`: serial fresh Claude/Codex sessions, single-unit results, one preflight/report/tag, bounded retries and work/time limits, stop markers, detached hosts and persistent logs/session IDs.
- Add `vibe ci wait` and `vibe push --wait-ci`: CLI-owned waiting with backoff, authenticated gh/token API or public HTML, exact commit checks, bounded no-run handling and workflow path filters. No anonymous API polling.
- Add standalone `vibe brief` and scoped FORMAT excerpts; summarize STATE and test output, retain full check logs and persist the task-start diff base.
- Default to task checks, one batch gate before a code push and CI after push; understand ARCH task/batch/CI decision sub-lines and flag missing tiers as review hints.
- Keep task commits while batching solo pushes/reports; retain strict remote claims with other sessions. Allow small bug/wording/style fixes without a task file under explicit size and policy limits.
- Shorten common skills and load work-group/pair details only when needed. Preserve the existing work runner and installer lock format for both agents.
