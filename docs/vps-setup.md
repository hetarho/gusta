# Set up the always-on server on a VPS

`gusta vps` sets up one always-on server for all your projects, used from your phone. It serves one owner. The server's agent sessions run the same commands as `gusta web`. [한국어](#한국어)

## Install GUSTA and start the server

Use a Linux machine with systemd, a home machine included, and a root or administrator account. Project rooms need Linux 5.12+ and util-linux 2.39+ to use your signed-in accounts. Choose **one** of the two paths below.

### Fresh VPS without Node.js or npm

Connect over SSH as `root`, or run `sudo -i` first if you signed in as an administrator. Check `cat /etc/os-release` and paste only the block for your Ubuntu version. If you saw `npm: command not found`, start at the top of that block.

**Ubuntu 26.04 LTS** ships [Node.js 22](https://packages.ubuntu.com/resolute/nodejs) and [npm](https://packages.ubuntu.com/resolute/npm) as separate packages.

```sh
apt-get update &&
apt-get install -y ca-certificates git nodejs npm &&
node -v && npm -v &&
npm install -g @haeram/gusta@latest &&
gusta vps
```

**Ubuntu 24.04 LTS** (amd64 or arm64) ships [Node.js 18](https://packages.ubuntu.com/noble/nodejs). GUSTA needs 20 or newer. Here `mktemp` creates a temporary file for the [NodeSource setup script](https://github.com/nodesource/distributions/blob/master/scripts/deb/setup_24.x). Bash runs it as root to add the repository, then `rm` deletes the script. The NodeSource package includes npm.

```sh
apt-get update &&
apt-get install -y ca-certificates curl sudo git &&
setup=$(mktemp) &&
curl -fsSL https://deb.nodesource.com/setup_24.x -o "$setup" &&
bash "$setup" &&
rm "$setup" &&
apt-get install -y 'nodejs=24.*' &&
node -v && npm -v &&
npm install -g @haeram/gusta@latest &&
gusta vps
```

Both blocks print the Node.js and npm versions before installing GUSTA. If a command fails, the block stops there. Fix the first error before retrying.

### Already have Node.js and npm

On any supported Linux server, check that `node -v` shows 20 or newer and `npm -v` prints a version. Both must be available system-wide. As root, omit `sudo`.

```sh
sudo npm install -g @haeram/gusta@latest &&
gusta vps
```

### First run

It checks the server, creates two users, installs the agent tool you choose and signs it in. That agent then installs what is still missing, such as Git, the GitHub client (`gh`), the Tailscale client and the container runtime. The server starts and shows a pairing code, with what the agent installed and only the steps of yours that are still open. If a step stops, do what it shows and run `gusta vps` again. On a running server the same command shows its status.

Do only the steps it shows as yours:

- Sign in to the agent tool, and to any other tool you asked for.
- Sign in to GitHub for project work, or skip it. The first run installs the `gh` client for this step. If the client is still missing, the step says so and offers to check again or to skip, and `gusta vps doctor` reports `git-client` as `missing`: install `gh`, or give the project user an SSH key. The server starts either way.
- Approve the server's join to your private network with the link it shows, and turn on the network's HTTPS certificates if it asks.
- If your provider has a firewall and you connect a preview domain or an external host name, open port 443 there.
- For a preview domain, make the DNS token.

`gusta vps doctor` reports each requirement as `ready`, `missing` or `owner-only` without calling a model.

Hosting a project's product also needs `ss` with its `--cgroup` option, from the system package `iproute2` (`iproute` on Fedora). The first run installs it when it is missing. On a server set up earlier, `gusta vps doctor` reports `port-owner` as `missing`: the server works, but no product is published and a product's address answers 502. Install or update the package, for example with `sudo apt-get install -y iproute2`. The next request works without a restart.

Agents look at a product they make through pictures of its pages, which the server takes with a browser of the machine. That needs a browser that is no snap and a Korean font, without which Korean text on a picture is empty boxes. The first run installs both when they are missing: `google-chrome-stable` from Google's package source on Ubuntu and Debian x86_64, and `fonts-noto-cjk`. The server works without them, and then the agents judge the product from its code. On a server set up earlier, `gusta vps doctor` reports `page-browser` and `korean-font` as `missing`. Install them on Ubuntu or Debian x86_64 with Google's package, which also adds Google's signed package source for updates. Do not use Ubuntu's `chromium-browser`, which only starts a snap. Elsewhere install a `chromium` package that is no snap.

```sh
cd /tmp && wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt-get install -y ./google-chrome-stable_current_amd64.deb fontconfig fonts-noto-cjk fonts-noto-color-emoji
```

## Pair your phone

Put the phone on the same private network, open the HTTPS address shown with the code and enter the code. It works once, for 10 minutes. To register another phone or computer of yours for lasting use on the private network, open **Settings**, **Connection** on a paired device and press **Add** on the **Add my device** card. A sheet shows a code with its time left, also good once, for 10 minutes; closing it drops the digits, and opening it again makes a new code. This is not external access, which is temporary. On the server, `gusta vps pair` prints a new code, `gusta vps devices` lists devices and `gusta vps devices revoke <id>` removes one.

## Notifications

A paired device can show a notification when a project needs you or work ends, also while the client is closed. It is off until you turn it on, on each device for itself:

1. On that device, open the client over HTTPS. On a phone, install it to the home screen if you want the notification to open the installed app.
2. In Settings, under Notifications, press **Turn on** and allow notifications when the browser asks. **Turn off** in the same place ends them for that device alone.

A notification is sent when a room asks you a question or offers option buttons, when a project asks for administrator rights, when a run ends and when a turn fails. It shows the project's name and which of these happened, in the client's language on that device, never the question, the answer or other text of the project. Pressing it opens the room. A device whose client is in the foreground shows none. The lobby's notices stay the record.

The message passes the push service of the browser's vendor, for Chrome Google's `fcm.googleapis.com`. It sees the device's address there, the time and the size, never the content. The server needs outbound HTTPS to it, and the control plane stays closed to the internet. dev and the external page send no notifications. Revoking a device ends them.

## Two planes

The server has two planes. The control plane accepts only paired devices and reaches your phone over your private network. The preview plane is separate and serves previews only.

## Add projects and use them

The lobby hands work to the right project and reads a project's files to answer your questions. It changes nothing in a project itself. Every project has a room where you answer, approve and stop.

Ask in the lobby, or run:

```sh
gusta vps add <git-url|folder>
gusta vps projects
```

`folder` is the name of a Git repository already in the root folder, `/srv/gusta`. `gusta vps remove <id|name>` takes a project off the server and keeps its folder. Project rooms use Claude Code or Codex; an agy sign-in serves the lobby only.

To see a branch, ask for a preview in the project's room. In a project folder, `gusta vps preview list` and `gusta vps preview stop <id|branch>` list and close its previews. At most 6 are open at once. **Anyone who has a preview address can open it without signing in.**

The server survives a closed terminal and a reboot. `gusta vps status` shows it, `gusta vps stop` stops it, and `gusta vps start`, run in `/srv/gusta`, starts it.

## Conversations

The lobby and each room hold several conversations at once, and the open ones are tabs in a line under the header.

- **Run several.** The lobby’s new-conversation button or the room menu’s **New conversation** opens an empty conversation in front; while an empty one is open, it goes to that one. Each conversation runs by itself, so you can send into one while another answers or works. A tab shows whether its conversation works, needs an answer, has stopped or has a result you have not read. Every paired device shows the same tabs, and they survive a restart.
- **Close a tab.** Closing asks nothing and stops nothing: a turn or a run goes on, and only **Stop** stops it. The conversation is then among the past ones. Closing the last tab leaves an empty conversation open.
- **Find a past one.** The button at the end of the tab line lists every conversation, open or closed, the one used last first. Pressing one opens its tab at once, at the end of the line, and calls no model. A message continues it. Without a connection you can still read a closed one, but it gets no tab until you press it again or send a message.
- **Nothing is removed.** Every conversation is kept whole; only `/clear` empties one. Conversations saved by an earlier GUSTA version are taken over, except what that version had already cut. After a return to that version, what you said since does not show there until you upgrade again.

Every conversation of a room runs in the project's folder and changes no tracked file there. A conversation gets a work folder when it starts to change files, not before: a Git worktree under `.gusta-worktrees` beside the project's folder, on a branch `gusta-chat-…` that starts at the project's land branch. The project's `prepare` commands run there. Finished work reaches the project through the land branch, and the work folder is removed, with its branch here and on the remote, once its work has landed, it holds no changed or untracked file, and no turn or run works in it. The conversation stays, and its next change of files makes a new work folder. A work folder whose work has not landed stays: the room lists it with the past conversations, and you can remove it there. The settings stay those of the project's folder. A project without a commit has no work folder: make the first commit in its one conversation. If a tool with edit access cannot make or change the work folder, the coordinator says that Bypass access is needed.

**After an external session.** Once an external session has commanded a room (see External access), every rights request of that room waits for a trusted device, and the conversations it commanded keep that mark for good. To end the room's mark, on a trusted device close the tabs of those conversations, wait until nothing in them works, and then start a new conversation in the room. Opening one of them again, or a message into it, marks the room again.

## Theme, room menu and settings

On a trusted device, open the lobby's **Settings** and choose one of the four theme samples: walnut, midnight, forest or ebony. Walnut is the default. The server keeps your choice and paired devices and active external sessions show it at once, without a reload. The pairing page shows it before pairing; the public external page uses walnut until a session starts.

In a room, the menu at the top right opens **Project settings**, **Inbox**, **Yammy**, **New conversation** and **Past conversations**, in that order. An unavailable action is dimmed with its reason. The menu marks an inbox waiting for your answer and its inbox row shows the count. The lobby has no room menu.

Open **Project settings** there for one project, or the **GUSTA settings** part of lobby **Settings** for values for every project. Rows group the settings by purpose and show a name, description and key. Choose a button, use a switch or enter a value and press Save. A project can inherit the every-project value or return to it. Server settings are changed in the lobby. Changes apply to new sessions; work already running is left alone. A change that widens permissions or publishes work asks for your yes. A refused value leaves the old value and shows why. The agents policy and Yammy scope open their own sheet. The external host and preview base can only be turned off in GUSTA settings; connect a name in its connection screen.

## The inbox

Open **Inbox** from the room menu to read the project's coordination entries without starting a model. Filter by all, waiting, parked, decided or suggested; counts appear on the filters and older entries load as you scroll. Press a shortened entry to read it whole. **Confirm** removes a decided, parked or suggested entry and leaves a log line; you can undo it until the sheet closes. **Answer** on a waiting entry or **Change** on a decided entry puts its text in the conversation input; send it yourself to continue. Entries are settled one at a time.

## Install or update a project's GUSTA

If a project's GUSTA is missing or older than the server's, its room and the home list say **Install** or **Update**. You can still read conversations, previews and progress, but the card replaces the input and no new message or Yammy run starts. The server updates a project with an older GUSTA by itself, after each start of the server and once running work in its room has ended. The card then shows that the update runs, and the input comes back at its end. A missing GUSTA is installed only when you press **Install** on a trusted device; the button is dimmed while work is running. The install or update runs without a model, changes only GUSTA files and commits those files separately, and pushes that commit when the project has a remote and nothing else would be published with it. It will not overwrite uncommitted changes to those files. A failure leaves the card with its reason; success brings the input back. If the project is newer, the room says the server is behind and does not hold it.

**When a card stays.** Read the reason on it. If it names files with uncommitted changes, commit or undo those changes in the project's folder, then press **Update**. For another reason, repair what it names and press **Update**. The server also tries again by itself after the next turn or run of that room and after its next start.

Before each new turn or approved proposal, the server also checks GUSTA for that tool in the conversation's own folder. A work folder that lacks it gets it from the land branch by itself, unless a run works there. With all its work landed it advances to the latest land branch; otherwise it takes only GUSTA’s files of that branch, in one commit on its own branch. It takes nothing when one of those files was changed in the work folder: the refused message then names the files and says what to commit or merge. A message waiting for a running turn is checked before the next turn and stays in the conversation with the reason if refused. Work already running is not stopped.

## Who holds what

- The lobby administers the server with administrator rights. It runs as the user `gusta` and holds no Git host credential.
- Project rooms and previews run as the user `gusta-work`. They have no administrator rights and ask for them through an approval card.
- The Git host sign-in belongs to `gusta-work`. Project work clones, fetches and pushes with it.
- Every project runs under that one user, so projects are not separated from each other.
- Anyone with a preview address can open it.

## Accounts

The Accounts view in the web client adds, signs in and removes accounts, and shows their usage. Claude Code and Codex can hold more than one; work moves on when an account reaches its limit. Only you sign an account in.

On the server the accounts belong to `gusta`, so run the commands as that user:

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta agents accounts list
```

The other forms are `gusta agents accounts add <tool> <label>` (for a second sign-in, for example `add claude work`), `gusta agents accounts sign-in <tool> [label]` and `gusta agents accounts remove <tool> <label>`. `remove` unregisters the account and keeps its profile folder.

## Rights requests

A project that needs administrator rights shows an approval card in its room, and the lobby gets a notice. The card shows the project's request as written. Answer with one of three:

- **Allow once.** The lobby does the work and tells the room, which continues.
- **Always allow** this kind for this project. Later requests of that kind need no card. The room lists these, and you can withdraw one there.
- **Refuse.** The room hears your words, if you add any.

An allowed container request prepares rootless Docker for `gusta-work`. GUSTA does not yet connect project sessions to it.

## Letters between projects

A project changes only its own files. For work in another project it sends a letter (`gusta web letter`), which does nothing until you allow it in the receiving project.

## Preview domain

Without a domain, preview addresses are `http://<label>.<host>:4601` on the address `web-bind` names. They open only where your private network resolves those names; with the default loopback address they stay on the server.

To open previews publicly under your own domain, using Cloudflare:

1. Only on a server that is neither x64 nor arm64, the architectures with a recorded SHA-256, put a Caddy build that has the Cloudflare DNS module at `/usr/local/bin/caddy`.
2. In Cloudflare, make a token from the "Edit zone DNS" template and select only that one zone. The server cannot see a token's other permissions.
3. In Settings in the web client, enter the preview base, such as `preview.example.com`, and the token.

A Caddy with that module that is already on the server is used as it is. Without one, on x64 or arm64 with a recorded SHA-256, the server downloads the binary this project builds, and runs it only after its SHA-256 equals the recorded one.

The server creates the wildcard record, gets the certificate and sets the base. It never shows the token again. The automatic setup needs the server's public address on one of its own network interfaces; behind address translation, set the channel up by hand (below). Disconnect in the same place to close the previews to the public. The lobby can use `gusta web domain`; that command works only as the user `gusta`, not from your own shell.

## Live

A room's **Live** view hosts the project's product on this server. The project's coordinator supplies the build and serve commands and asks to publish with `gusta web live publish`; nothing is public until you press publish in Live or on the card in the room.

The coordinator also names the environment values the product needs, with `gusta web live values --set '<JSON list>'` or with `--values '<JSON list>'` on `gusta web live publish`. Each entry has `name`, `needed` (true unless given), `open` (false unless given), `about`, `form` and `without`. A newer list replaces the earlier one, and `[]` empties it.

A value is secret unless it is open. The coordinator marks a value open only when it is no secret, and sets or changes an open one with `gusta web live values --name <NAME> --value <text>`, without a card or a press. The server refuses to keep a name or a value that holds a credential as open. `gusta web live status` prints each name as needed or optional and empty or saved, with the value of an open one and never that of a secret one.

You enter every secret value yourself, in the values sheet of Live on a trusted device, where you also see and change the open ones. No command takes a secret value, and a session never asks you for one in the conversation. A name that left the list keeps its saved value until you remove it. A changed value applies from the next publishing.

## External access

The private network stays the way in for your trusted devices, the paired ones. External access is for a place where you cannot use that network. It gives a temporary session with limited rights under a host name of your own, such as `remote.example.com`. It is off until you connect a host name, and it works with or without a preview domain.

### Connect a host name

The automatic setup uses Cloudflare and needs the server's public address on one of its own network interfaces.

1. Choose a name that is not listed in `web-hostnames` and is not under the preview base, including a preview base you connect later.
2. In Cloudflare, make a token from the "Edit zone DNS" template and select only that one zone. It is kept apart from the preview token.
3. If your provider has a firewall, open port 443 there. The proxy binary is the one of the preview domain, step 1 above.
4. On a trusted device, open **Settings**, **Connection**, press **Connect a host name** on the external access card and enter the name and the token.

The server creates the DNS record, gets a certificate for that name and shows each step. A step that fails says why.

Instead of step 4 you can connect in a terminal on the server. Run the command as the user `gusta`; it does not work from your own shell:

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta vps external connect remote.example.com --token-file - < token-file
```

`--token-file` takes a file that holds only the token, or `-` for standard input. `gusta vps external status` and `gusta vps external disconnect` run the same way. Disconnecting here or in Settings ends every external session and closes the external page. A connected preview domain stays.

### Set up the channel by hand

With another DNS provider, behind address translation or with your own proxy:

- Create the DNS record and the certificate for the name yourself.
- Have your proxy or tunnel on the server forward HTTPS for that name to `127.0.0.1:4603`, and never to the control port 4600.
- The proxy passes `Host` on unchanged (many replace it by default), and passes `Origin`, `Cookie` and `Set-Cookie` on.
- It does not buffer the event stream or cut it while it is open, and it accepts request bodies of 1 MB.
- Set `publish-external-hostname` to the name, and `publish-external-port` if 4603 is taken, then restart the server:

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta config set --global publish-external-hostname remote.example.com
```

GUSTA then installs no proxy and creates no DNS record. Settings shows the name as set by hand. To turn it off, set `publish-external-hostname` to `-` the same way and restart.

### Use it

1. On a trusted device, open **Settings**, **Connection** and press **Allow external access**. In the sheet, choose the scope (every project or the ones you tick), whether the lobby's conversations are readable (no unless you choose it) and the time under **Ends after no use for**: 30 minutes (chosen beforehand), 1 hour, 4 hours, 8 hours or 24 hours. Then press **Make a code**.
2. On the other device, open `https://remote.example.com` and enter the code. It has 8 digits, works once and expires after 2 minutes. Five wrong entries discard it, and a new code replaces it. The server takes at most 10 entries a minute.
3. Both screens show the same 6-digit confirmation number, and your trusted device also shows the external device, “Ends {time} after the last use.” with the chosen time, and the scope. Approve within 2 minutes, only if the numbers match. If they differ or you did not ask, refuse.

A session stays open while you use it and ends the chosen time after the last use. Before that, only these close it: **Log out** on the external page, ending it in Settings (one or all), disconnecting the host name, or a stop or restart of the server. Closing the browser does not: the device opens the same session again, without a code, until the session ends. A page left open does not count as use. Settings lists each active session with its start and the same rule. Work a session started in a room goes on.

**Reconnecting.** A device whose session ended by its idle time may ask for a new one without a code, for 24 hours after that end. Its external page then shows **Reconnect** beside the code entry. Press it, and a trusted device shows the request as a reconnection with the same confirmation number, the device, the idle time and the scope; one with notifications on also gets a notification. Approve within 2 minutes, only if the numbers match. The new session has the scope, the lobby reading and the idle time of the ended one, with the projects of it that are still registered, and when it ends by its idle time the 24 hours start again.

The right to reconnect ends, and the device starts with a code again, after: **Log out** on the external page, ending the session or removing the device in Settings, a refused request, 3 requests in a row without an answer, disconnecting the host name, or a stop or restart of the server. The page then shows the code entry alone and never says why. Under external access, Settings lists the devices that may reconnect with the scope and the time until which they may, apart from the active sessions. **Remove** takes the right from one device and **Remove all** from every one; ending all sessions leaves this list as it is.

### What it allows and where it stops

In a room in scope you see the tabs and the list of past conversations. You can read them, send a message with images into any of them, answer a question, choose on a plan, press Stop, start a new conversation, run Yammy, and see preview addresses. The page has no control to close a tab or to choose a model. From outside, a preview address opens only with a connected preview domain.

- **The lobby is read-only.** You see the room list with each room's state and the notices of the rooms in scope. The lobby's open conversations appear as tabs only if the code allowed it, without an input box, a list of past ones or a new-conversation button; its closed ones never appear. It takes no message, hand-over or button.
- **A room out of scope does not exist** for the session: it is in no list, notice, preview or event. Notices about accounts, sign-ins, your screens and the server are not shown either.
- **Never from an external session:** accounts and sign-ins; the preview domain and the external host name; server administration and upgrades; adding or removing a project; closing a tab or `/clear`; memory and procedures; your own screens, their buttons and the look; tool, model, language and theme settings; GUSTA settings, the inbox and installing or updating a project’s GUSTA; pairing, pairing codes, external codes, the list of external sessions and the list of devices that may reconnect; opening or closing a preview; answering a rights request, withdrawing an always-allowed kind or changing any other permission. The `/config` and `/agents` commands are refused. The server refuses all of this itself, not only the page.
- **Always allow pauses.** Once an external session sends a message, answers a question, chooses on a plan, starts a new conversation or runs Yammy in a room, every rights request of that room waits for a trusted device, also for work you send from there. The external page shows such a request as waiting for a trusted device and cannot answer it. The pause survives the end of the session and a restart. A new conversation on a trusted device ends it only once the commanded conversations are closed and idle; on a trusted device the room shows the mark and how to end it. A commanded conversation keeps its own mark for good, so opening it again or a message into it pauses the room again ([Conversations](#conversations)).
- **The scope limits the web, not the server.** Every project runs as the one user `gusta-work`, so work started in a room in scope can still reach another project's files. A project added after the approval is out of scope.
- **Sessions end at a restart** of the server.
- **The host name is public:** it appears in certificate logs.
- **Nothing is kept on the external device** but the session's cookie and the reconnect mark: no draft, last shown tab, read mark, offline copy or home-screen install.
- **The external page uses walnut before a session starts.** An active session shows the chosen theme, without your custom colours, typefaces or screens.

### Check it on first use

No connection has been made on a real server yet, and these screens have not been opened in a browser. The first time:

1. Run `gusta vps external status` as above and expect `connected` (`manual` for a name set by hand).
2. Open the external page from a device that is off the private network. In **Settings**, **Connection** press **Allow external access** and **Make a code**, enter the code, compare the number and press **Approve**.
3. Send a message in a room and see the answer arrive without reloading.
4. End the session in Settings and see the external page return to the code entry.
5. With a preview domain connected too, open a preview as well. The one proxy serves both, and the two together have not been tried.

## Change the screens (dev and prod)

Ask in the lobby for other colours or typefaces, or for a new screen with buttons that send a request to the lobby. prod is what you use. The lobby puts the change on dev, a view-only second instance, and gives you its link. Look, then answer **keep** or **drop**. You can ask to undo the last keep, and prod returns by itself if it fails to start. The built-in screens change only in colours and typefaces. Settings lists your additions; ask the lobby to remove one.

The lobby uses `gusta web screens` and `gusta web owner` for this.

## Upgrades

The lobby shows the running version and a newer one. Ask it to upgrade. The new version starts on dev, your additions are migrated one by one, and the report says for each whether it was kept, changed or not possible on this version. One that is not possible stays in the list, switched off. When there is no addition, or every one was kept as is, the upgrade moves to prod without asking. Otherwise prod keeps the old version until you answer keep. The command is `gusta vps upgrade`.

The move restarts the server and does not wait for open answers. A turn that works in the lobby or a room is cut and goes on by itself after the restart, and messages that waited are delivered then. After each start the server also updates the projects whose GUSTA is older than its own; see [Install or update a project's GUSTA](#install-or-update-a-projects-gusta).

## Agent tool updates

Claude Code, Codex and agy keep their own automatic update, and GUSTA never turns it off. Once an hour the server reads each tool's installed and newest version. It updates a tool only when the tool stayed behind its newest version for more than 24 hours.

- **Nothing is replaced during work.** While a lobby or room turn, a project run or a sign-in to an agent tool goes on, the server updates no tool and tries again at a later hourly check. Work you started in a terminal, outside the server, is not seen: end it before you update by hand.
- **Update now.** Press the button in the agent tools part of lobby **Settings**, ask in the lobby, or run `gusta vps tools update` on the server. This updates every tool that is behind, without the 24 hours. During work it is refused and names what works. `gusta vps tools status` shows the versions and the last result. Only a trusted device starts an update.
- **Turn the server's part off.** Set `host-tools-update` to `off` in the GUSTA settings part of lobby **Settings**. The server then updates no tool by itself and posts no notice about one. It still shows the versions, and the button, `gusta vps tools update` and a request in the lobby still update every tool that is behind. A tool's own update is not affected.
- **A notice** comes in two cases, once for each version: a tool is still behind 3 days after the newer version was published (with the reason, when an update failed), or after the server's update a tool does not start or an account is no longer signed in. Sign that account in again under accounts.
- **No earlier version is restored.** The server never returns a tool to an earlier version, also when the new one does not work.
- **Not updated by this:** the Git host's client, the private network client and the container runtime. A tool that is not installed is not installed by this, and a GUSTA upgrade changes no agent tool.

The server's update has not yet run on a real tool: whether each tool's update command succeeds is first seen at the server's first update.

## Memory and procedures

The lobby saves what you tell it about yourself and the server, and the steps of server tasks that worked. It says when a step rests on one. Read and delete entries in Settings, under memory. A deleted entry leaves the list but stays in the Git history of your folder on the server. Project rooms cannot read them. The lobby uses `gusta web memory` for this.

## Supported scope

GUSTA is at the alpha stage.

- Server: Linux with systemd, Git and Node.js 20 or newer.
- Automatic setup: Tailscale for the private network and Cloudflare for the preview domain and the external host name.
- Web client: the latest stable Chrome on Android and desktop. Other browsers are not supported.
- One owner per server.

**An older server that ran under your own account is set up again.** The first run says so and asks before it goes on. Projects, devices and accounts are added again under the new users; nothing is moved or deleted.

Not yet tried on a real server: the whole first run, account sharing between the two users, containers, changing screens and upgrading through dev and prod, the preview proxy, including its download and running next to Tailscale's HTTPS on port 443, and external access.

## Set up by hand

With another private network or DNS provider. dev needs Tailscale to serve its HTTPS address, so on a server without it, screen changes and upgrades cannot be checked on dev.

- Private network: serve an HTTPS name that forwards to `127.0.0.1:4600`, and set `web-hostnames` to it. `gusta vps doctor` shows the command that sets it for the server's user.
- Previews: forward a wildcard HTTPS name such as `*.preview.example.com` to `127.0.0.1:4601` with your own certificate and proxy or tunnel, then set `publish-preview-base` to `preview.example.com` the same way, or ask the lobby to.

The server's settings are global settings of `gusta`: `web-bind`, `web-port`, `web-hostnames`, `publish-preview-port`, `host-dev-port`, `publish-preview-base`, `publish-external-hostname` and `publish-external-port`. After changing one by hand, run `gusta vps stop` and then `gusta vps start` in `/srv/gusta`.

The settings file keeps each of these settings, and `host-tools-update`, under its old key, which starts with `hyper-`, until a later release. A CLI older than this release takes the old key alone.

## 한국어

`gusta vps`는 모든 프로젝트를 맡고 휴대폰으로 쓰는 상시 서버를 VPS에 준비합니다. 소유자 한 사람만 씁니다. 서버의 에이전트 세션은 같은 명령을 `gusta web`으로 실행합니다.

### GUSTA 설치와 서버 시작

systemd가 있는 Linux 컴퓨터와 root 또는 관리자 계정이 필요합니다. 집에 있는 컴퓨터도 됩니다. 프로젝트 방에서 로그인한 계정을 쓰려면 Linux 5.12 이상과 util-linux 2.39 이상이 필요합니다. 아래 두 방법 중 **하나만** 실행하세요.

#### Node.js와 npm이 없는 새 VPS

SSH로 `root` 계정에 접속하세요. 관리자 계정으로 접속했다면 먼저 `sudo -i`를 실행하세요. `cat /etc/os-release`로 Ubuntu 버전을 확인하고 해당하는 블록 하나만 붙여 넣으세요. `npm: command not found`가 떴다면 해당 블록의 첫 줄부터 실행하세요.

**Ubuntu 26.04 LTS**에서는 기본 저장소에서 [Node.js 22](https://packages.ubuntu.com/resolute/nodejs)와 [npm](https://packages.ubuntu.com/resolute/npm)을 각각 설치할 수 있습니다.

```sh
apt-get update &&
apt-get install -y ca-certificates git nodejs npm &&
node -v && npm -v &&
npm install -g @haeram/gusta@latest &&
gusta vps
```

**Ubuntu 24.04 LTS**(amd64 또는 arm64)의 기본 패키지는 [Node.js 18](https://packages.ubuntu.com/noble/nodejs)입니다. GUSTA에는 20 이상이 필요합니다. 아래의 `mktemp`는 [NodeSource 설정 스크립트](https://github.com/nodesource/distributions/blob/master/scripts/deb/setup_24.x)를 받을 임시 파일을 만듭니다. `bash`로 이 스크립트를 root 권한으로 실행해 저장소를 추가한 뒤 `rm`으로 스크립트만 지웁니다. NodeSource의 Node.js 24 패키지에는 npm도 들어 있습니다.

```sh
apt-get update &&
apt-get install -y ca-certificates curl sudo git &&
setup=$(mktemp) &&
curl -fsSL https://deb.nodesource.com/setup_24.x -o "$setup" &&
bash "$setup" &&
rm "$setup" &&
apt-get install -y 'nodejs=24.*' &&
node -v && npm -v &&
npm install -g @haeram/gusta@latest &&
gusta vps
```

두 블록 모두 GUSTA 설치 전에 Node.js와 npm 버전을 차례로 출력합니다. 중간에 실패하면 그 단계에서 멈춥니다. 첫 오류를 해결한 뒤 다시 실행하세요.

#### Node.js와 npm이 이미 있는 서버

`node -v`로 Node.js 20 이상인지, `npm -v`로 npm 버전이 나오는지 확인하세요. 둘 다 시스템 전체에 설치되어 있어야 합니다. root라면 `sudo`를 빼세요.

```sh
sudo npm install -g @haeram/gusta@latest &&
gusta vps
```

#### 첫 실행

서버를 확인하고, 사용자 두 명을 만들고, 고른 에이전트 도구를 설치해 로그인합니다. 그다음에는 그 에이전트가 Git, GitHub 클라이언트(`gh`), Tailscale 클라이언트, 컨테이너 런타임처럼 빠진 것을 설치합니다. 마지막으로 서버가 시작되고, 에이전트가 설치한 것과 아직 남은 소유자의 할 일만 함께 페어링 코드가 나옵니다. 단계가 멈추면 안내대로 한 뒤 `gusta vps`를 다시 실행하세요. 실행 중인 서버에서는 같은 명령이 상태를 보여 줍니다.

직접 할 일은 화면에 소유자 차례로 나오는 것뿐입니다.

- 에이전트 도구에 로그인합니다. 추가로 고른 도구도 마찬가지입니다.
- 프로젝트 작업에 쓸 GitHub에 로그인합니다. 건너뛸 수도 있습니다. 이 단계에 쓰는 `gh` 클라이언트는 첫 실행이 설치합니다. 그래도 클라이언트가 없으면 단계에서 그 사실을 알리고 다시 확인하거나 건너뛰게 합니다. 이때 `gusta vps doctor`는 `git-client`를 `missing`으로 알려 주므로, `gh`를 설치하거나 프로젝트 사용자에게 SSH 키를 만드세요. 어느 쪽이든 서버는 시작됩니다.
- 표시되는 링크로 서버의 사설망 참여를 승인하고, 요청이 있으면 사설망의 HTTPS 인증서를 켭니다.
- 서버 업체에 방화벽이 있고 미리보기 도메인이나 외부 호스트 이름을 연결한다면 거기서 443 포트를 엽니다.
- 미리보기 도메인을 쓰려면 DNS 토큰을 만듭니다.

`gusta vps doctor`는 모델을 부르지 않고 항목마다 `ready`, `missing`, `owner-only`를 알려 줍니다.

프로젝트의 제품을 호스팅하려면 `--cgroup` 옵션이 있는 `ss`도 필요합니다. 시스템 패키지 `iproute2`(Fedora에서는 `iproute`)에 들어 있고, 없으면 첫 실행이 설치합니다. 전에 설정한 서버에 없으면 `gusta vps doctor`가 `port-owner`를 `missing`으로 알려 줍니다. 이때 서버는 작동하지만 제품을 게시할 수 없고 제품 주소는 502로 답합니다. `sudo apt-get install -y iproute2`처럼 패키지를 설치하거나 업데이트하세요. 다시 시작하지 않아도 다음 요청부터 작동합니다.

에이전트는 만든 제품을 화면 사진으로 살펴보고, 서버가 이 기기의 브라우저로 사진을 찍습니다. snap이 아닌 브라우저와 한글 글꼴이 필요하며, 글꼴이 없으면 사진의 한글이 빈 네모로 나옵니다. 둘 다 없으면 첫 실행이 설치합니다. Ubuntu와 Debian x86_64에서는 Google 패키지 저장소의 `google-chrome-stable`과 `fonts-noto-cjk`입니다. 없어도 서버는 작동하며, 그때는 에이전트가 코드만 보고 제품을 판단합니다. 전에 설정한 서버에 없으면 `gusta vps doctor`가 `page-browser`와 `korean-font`를 `missing`으로 알려 줍니다. Ubuntu나 Debian x86_64에서는 Google 패키지로 설치하세요. 이 패키지는 업데이트용 Google 서명 패키지 저장소도 추가합니다. Ubuntu의 `chromium-browser`는 snap을 실행할 뿐이므로 쓰지 마세요. 다른 환경에서는 snap이 아닌 `chromium` 패키지를 설치하세요.

```sh
cd /tmp && wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt-get install -y ./google-chrome-stable_current_amd64.deb fontconfig fonts-noto-cjk fonts-noto-color-emoji
```

### 휴대폰 연결하기

휴대폰을 같은 사설망에 두고, 코드와 함께 나온 HTTPS 주소를 열어 코드를 입력합니다. 코드는 10분 동안 한 번만 쓸 수 있습니다. 내 다른 휴대폰이나 PC를 사설망에서 계속 쓰도록 등록하려면, 연결된 기기에서 **설정**의 **연결**을 열고 **내 기기 추가** 카드의 **추가**를 누릅니다. 시트에 코드와 남은 시간이 보이며 이 코드도 10분 동안 한 번만 쓸 수 있습니다. 시트를 닫으면 번호가 사라지고 다시 열면 새 코드를 만듭니다. 잠깐 쓰는 외부 접속과는 다릅니다. 서버에서는 `gusta vps pair`로 새 코드를 출력하고, `gusta vps devices`로 기기를 보고, `gusta vps devices revoke <id>`로 해제합니다.

### 알림

연결된 기기는 프로젝트가 당신을 찾거나 맡긴 일이 끝날 때, 클라이언트를 닫아 둔 상태에서도 알림을 띄울 수 있습니다. 기본은 꺼짐이며 기기마다 따로 켭니다.

1. 그 기기에서 클라이언트를 HTTPS로 엽니다. 휴대폰에서 알림이 설치한 앱을 열게 하려면 홈 화면에 설치합니다.
2. 설정의 기기 알림에서 **켜기**를 누르고 브라우저가 물으면 알림을 허용합니다. 같은 곳의 **끄기**는 그 기기의 알림만 끕니다.

방이 질문하거나 선택지 버튼을 내놓을 때, 프로젝트가 관리자 권한을 요청할 때, 실행이 끝날 때, 턴이 실패할 때 알림을 보냅니다. 알림에는 프로젝트 이름과 어떤 일인지만 그 기기의 클라이언트 언어로 나오며, 질문·답변 등 프로젝트의 글은 나오지 않습니다. 누르면 그 방이 열립니다. 클라이언트가 화면에 떠 있는 기기에는 띄우지 않습니다. 기록은 로비의 알림에 남습니다.

메시지는 브라우저 제조사의 푸시 서비스를 거칩니다. Chrome은 Google의 `fcm.googleapis.com`입니다. 그 서비스는 거기에 등록된 기기 주소, 시각, 크기를 보며 내용은 보지 못합니다. 서버는 그곳으로 나가는 HTTPS가 필요하고, 제어 평면은 인터넷에 열지 않습니다. dev와 외부 페이지는 알림을 보내지 않습니다. 기기를 해제하면 알림도 끝납니다.

### 두 평면

서버는 두 평면으로 나뉩니다. 제어 평면은 연결한 기기만 받고 사설망을 거쳐 휴대폰에 닿습니다. 미리보기 평면은 따로 있고 미리보기만 보여 줍니다.

### 프로젝트 추가하고 쓰기

로비는 작업을 알맞은 프로젝트에 넘기고, 질문에는 프로젝트의 파일을 읽어 답합니다. 프로젝트 안에서는 아무것도 바꾸지 않습니다. 프로젝트마다 있는 방에서 답하고, 승인하고, 멈춥니다.

로비에 요청하거나 다음을 실행합니다.

```sh
gusta vps add <git-url|folder>
gusta vps projects
```

`folder`는 루트 폴더 `/srv/gusta`에 이미 있는 Git 저장소 이름입니다. `gusta vps remove <id|name>`은 서버에서만 빼고 폴더는 남깁니다. 프로젝트 방은 Claude Code나 Codex를 쓰고, agy 로그인은 로비에서만 씁니다.

브랜치를 보려면 프로젝트 방에서 미리보기를 요청하세요. 프로젝트 폴더에서 `gusta vps preview list`로 보고 `gusta vps preview stop <id|branch>`로 닫습니다. 동시에 6개까지 열립니다. **미리보기 주소를 아는 사람은 로그인 없이 열 수 있습니다.**

서버는 터미널을 닫거나 재부팅해도 유지됩니다. `gusta vps status`로 보고, `gusta vps stop`으로 멈추고, `/srv/gusta`에서 `gusta vps start`로 시작합니다.

### 대화

로비와 각 방은 대화 여러 개를 동시에 두며, 열린 대화는 머리줄 아래 한 줄의 탭입니다.

- **여러 대화 쓰기.** 로비의 새 대화 버튼이나 방 메뉴의 **새 대화**는 빈 대화를 열어 앞으로 가져옵니다. 빈 대화가 이미 열려 있으면 그 대화로 갑니다. 대화는 각자 진행되므로 한 대화가 답하거나 작업하는 동안 다른 대화에 보낼 수 있습니다. 탭은 그 대화가 작업 중인지, 답이 필요한지, 멈췄는지, 읽지 않은 결과가 있는지 보여 줍니다. 연결한 모든 기기에 같은 탭이 보이고 재시작해도 남습니다.
- **탭 닫기.** 닫을 때 묻지 않고 아무것도 멈추지 않습니다. 턴과 실행은 계속되며 **중지**만 멈춥니다. 닫은 대화는 지난 대화에 들어갑니다. 마지막 탭을 닫으면 빈 대화가 열립니다.
- **지난 대화 찾기.** 탭 줄 끝의 버튼은 열렸든 닫혔든 모든 대화를 최근에 쓴 순서로 보여 줍니다. 대화를 누르면 바로 탭 줄 맨 끝에 탭으로 열리고 모델은 부르지 않습니다. 메시지를 보내면 그 대화가 이어집니다. 연결이 끊겼을 때는 닫힌 대화를 탭 없이 읽을 수 있고, 다시 누르거나 메시지를 보내면 탭이 됩니다.
- **지워지지 않습니다.** 모든 대화는 전부 보관되며 `/clear`만 대화를 비웁니다. 이전 GUSTA 버전이 저장한 대화는 그대로 가져오되, 그 버전이 이미 잘라 낸 것은 되살릴 수 없습니다. 그 버전으로 되돌리면 그 뒤의 대화는 다시 업그레이드할 때까지 보이지 않습니다.

방의 모든 대화는 프로젝트 폴더에서 돌며 거기서는 추적 파일을 바꾸지 않습니다. 대화가 파일을 바꾸기 시작할 때에야 작업 폴더가 생깁니다. 프로젝트 폴더 옆 `.gusta-worktrees` 아래의 Git worktree이며, 프로젝트의 land 브랜치에서 시작한 `gusta-chat-…` 브랜치를 씁니다. 프로젝트의 `prepare` 명령이 거기서 실행됩니다. 끝난 작업은 land 브랜치를 거쳐 프로젝트에 들어갑니다. 작업이 반영됐고, 바뀌었거나 추적하지 않는 파일이 없고, 그 안에서 도는 턴이나 실행이 없으면 작업 폴더는 이 기기와 원격의 브랜치와 함께 지워집니다. 대화는 남고, 다음에 파일을 바꿀 때 새 작업 폴더가 생깁니다. 반영하지 않은 작업이 있는 작업 폴더는 남습니다. 방의 지난 대화 목록에 표시되며 거기서 지울 수 있습니다. 설정은 프로젝트 폴더의 것을 씁니다. 커밋이 하나도 없는 프로젝트에는 작업 폴더가 없으니 그 하나의 대화에서 첫 커밋을 만드세요. 편집만 허용한 접근에서 도구가 작업 폴더를 만들거나 고치지 못하면 조정자가 바이패스 접근이 필요하다고 알립니다.

**외부 세션을 쓴 뒤.** 외부 세션이 어떤 방에 명령하면(외부 접속 참고) 그 방의 모든 권한 요청은 신뢰 기기를 기다리며, 명령받은 대화에는 그 표시가 계속 남습니다. 방의 표시를 끝내려면 신뢰 기기에서 그 대화들의 탭을 닫고, 그 대화에서 진행 중인 일이 없을 때 방에서 새 대화를 시작하세요. 그 대화를 다시 열거나 메시지를 보내면 방에 다시 표시됩니다.

### 테마와 방 메뉴, 설정

신뢰 기기에서 로비의 **설정**을 열고 네 테마 견본 walnut, midnight, forest, ebony 중 하나를 고르세요. 기본은 walnut입니다. 선택은 서버에 저장되어 연결한 기기와 활성 외부 세션에 새로 고침 없이 바로 보입니다. 페어링 페이지는 연결 전에도 선택한 테마를 보이고, 공개 외부 페이지는 세션이 시작되기 전까지 walnut을 보입니다.

방 오른쪽 위 메뉴에는 **프로젝트 설정**, **결정함**, **Yammy**, **새 대화**, **지난 대화**가 이 순서로 있습니다. 지금 실행할 수 없는 항목은 이유와 함께 흐리게 보입니다. 답을 기다리는 결정함 항목이 있으면 메뉴에 표시되고 결정함 행에 개수가 나옵니다. 로비에는 방 메뉴가 없습니다.

한 프로젝트의 값은 방 메뉴의 **프로젝트 설정**, 모든 프로젝트의 값은 로비 **설정**의 **GUSTA 설정**에서 바꿉니다. 목적별 행에 이름, 설명, 키가 보입니다. 버튼이나 스위치를 누르거나 값을 입력하고 저장하세요. 프로젝트는 모든 프로젝트의 값을 물려받거나 그 값으로 되돌릴 수 있습니다. 서버 설정은 로비에서 바꿉니다. 변경은 다음 세션부터 적용되고 진행 중인 작업은 그대로입니다. 권한을 넓히거나 공개하는 변경은 먼저 확인합니다. 거절된 값은 이전 값을 유지하고 이유를 보입니다. agents 정책과 Yammy 범위는 전용 시트에서 바꿉니다. 외부 호스트와 미리보기 기준 이름은 GUSTA 설정에서 끄기만 할 수 있고, 이름 연결은 각 연결 화면에서 합니다.

### 결정함

방 메뉴에서 **결정함**을 열면 모델 호출 없이 프로젝트의 조정 기록을 읽습니다. 전체, 답변 대기, 보류, 결정, 제안으로 걸러 보고 개수도 확인하세요. 스크롤하면 이전 항목이 나오고, 잘린 글을 누르면 전체를 볼 수 있습니다. 결정·보류·제안의 **확인**은 항목을 결정함에서 빼고 로그에 한 줄을 남깁니다. 시트를 닫기 전에는 되돌릴 수 있습니다. 대기 항목의 **답변**이나 결정 항목의 **변경**은 글을 대화 입력란에 넣으며, 직접 보내야 이어집니다. 항목은 하나씩 처리합니다.

### 프로젝트 GUSTA 설치 또는 업데이트

프로젝트에 GUSTA가 없거나 서버보다 오래되면 방과 홈 목록에 **설치** 또는 **업데이트**가 표시됩니다. 대화·미리보기·진행 상황은 계속 읽을 수 있지만 입력란 대신 카드가 나오고 새 메시지나 Yammy 실행은 시작하지 않습니다. GUSTA가 오래된 프로젝트는 서버가 시작할 때마다 스스로 업데이트하며, 방에서 진행 중인 작업이 있으면 끝난 뒤에 합니다. 그동안 카드에 업데이트 중이라고 보이고, 끝나면 입력란이 돌아옵니다. GUSTA가 없는 프로젝트는 신뢰 기기에서 **설치**를 눌러야만 설치됩니다. 작업 중에는 버튼이 흐리게 보입니다. 모델 없이 GUSTA 파일만 바꾸어 별도 커밋하고, 프로젝트에 원격 저장소가 있고 다른 커밋이 함께 공개되지 않을 때 그 커밋을 push합니다. 해당 파일의 커밋하지 않은 변경은 덮어쓰지 않습니다. 실패하면 이유와 카드가 남고 성공하면 입력란이 돌아옵니다. 프로젝트가 서버보다 최신이면 서버가 뒤처졌다고 알리고 방은 멈추지 않습니다.

**카드가 남아 있을 때.** 카드의 이유를 읽으세요. 커밋하지 않은 변경이 있는 파일을 알려 주면 프로젝트 폴더에서 그 변경을 커밋하거나 되돌린 뒤 **업데이트**를 누르세요. 다른 이유면 알려 준 문제를 고치고 **업데이트**를 누르세요. 서버도 그 방의 다음 턴이나 실행이 끝난 뒤와 다음에 시작할 때 스스로 다시 시도합니다.

새 턴이나 승인된 제안을 시작하기 전마다 서버는 그 턴이 도는 폴더에 해당 도구의 GUSTA가 있는지도 확인합니다. 이전 버전의 작업 폴더에서 이어 가는 대화라면, GUSTA가 없거나 오래된 작업 폴더은 실행이 작업 중이 아니면 land 브랜치에서 스스로 가져옵니다. 작업이 모두 반영됐으면 최신 land 브랜치로 이동하고, 그렇지 않으면 그 브랜치의 GUSTA 파일만 자기 브랜치에 커밋 하나로 가져옵니다. 작업 폴더에서 그 파일을 바꿨으면 아무것도 가져오지 않고, 거절 메시지가 파일 이름과 커밋하거나 합쳐야 할 내용을 알려 줍니다. 진행 중인 턴을 기다린 메시지도 다음 턴 전에 검사하며, 거절되면 이유와 함께 대화에 남습니다. 진행 중인 작업은 멈추지 않습니다.

### 누가 무엇을 가지는가

- 로비는 관리자 권한으로 서버를 관리합니다. `gusta` 사용자로 실행되며 Git 호스트 자격 증명이 없습니다.
- 프로젝트 방과 미리보기는 `gusta-work` 사용자로 실행됩니다. 관리자 권한이 없고, 승인 카드로 요청합니다.
- Git 호스트 로그인은 `gusta-work`의 것입니다. 프로젝트 작업은 이것으로 clone·fetch·push합니다.
- 모든 프로젝트가 그 사용자 하나로 실행되므로 프로젝트끼리는 분리되지 않습니다.
- 미리보기 주소를 아는 사람은 누구나 열 수 있습니다.

### 계정

웹 클라이언트의 계정 화면에서 계정을 추가·로그인·해제하고 사용량을 봅니다. Claude Code와 Codex는 계정을 여러 개 둘 수 있고, 한 계정이 한도에 닿으면 다음 계정으로 이어 갑니다. 로그인은 소유자만 합니다.

서버의 계정은 `gusta` 사용자의 것이므로 명령도 그 사용자로 실행합니다.

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta agents accounts list
```

그 밖의 형태는 `gusta agents accounts add <tool> <label>`(계정을 하나 더 둘 때는 예를 들어 `add claude work`), `gusta agents accounts sign-in <tool> [label]`, `gusta agents accounts remove <tool> <label>`입니다. `remove`는 등록만 해제하고 프로필 폴더는 남깁니다.

### 권한 요청

관리자 권한이 필요한 프로젝트는 방에 승인 카드를 띄우고 로비에 알림을 보냅니다. 카드에는 프로젝트가 쓴 요청이 그대로 보입니다. 셋 중 하나로 답합니다.

- **이번만 허용.** 로비가 작업한 뒤 방에 알리고, 방은 이어서 진행합니다.
- 이 프로젝트의 이 종류는 **항상 허용.** 이후 같은 종류는 카드 없이 처리합니다. 방에서 목록을 보고 철회할 수 있습니다.
- **거절.** 덧붙인 말이 있으면 방에 전합니다.

컨테이너 요청을 허용하면 `gusta-work`용 rootless Docker를 준비합니다. GUSTA는 아직 프로젝트 세션을 여기에 연결하지 않습니다.

### 미리보기 도메인

도메인이 없으면 미리보기 주소는 `web-bind`가 가리키는 주소의 `http://<label>.<host>:4601`입니다. 사설망이 그 이름을 풀 수 있는 곳에서만 열리며, 기본값인 루프백이면 서버 안에서만 열립니다.

Cloudflare에 있는 내 도메인으로 미리보기를 공개하려면 다음을 합니다.

1. SHA-256이 기록된 x64·arm64가 아닌 서버에서만 Cloudflare DNS 모듈이 든 Caddy를 `/usr/local/bin/caddy`에 둡니다.
2. Cloudflare에서 "Edit zone DNS" 템플릿으로 토큰을 만들고 그 zone 하나만 선택합니다. 서버는 토큰의 다른 권한을 볼 수 없습니다.
3. 웹 클라이언트의 설정에서 `preview.example.com` 같은 미리보기 기준 이름과 토큰을 넣습니다.

서버에 그 모듈이 든 Caddy가 이미 있으면 그대로 씁니다. 없고 SHA-256이 기록된 x64·arm64라면 서버가 이 프로젝트에서 빌드한 실행 파일을 내려받고, SHA-256이 기록된 값과 같을 때만 실행합니다.

서버가 와일드카드 레코드를 만들고 인증서를 받은 뒤 기준 이름을 설정합니다. 토큰은 다시 보여 주지 않습니다. 자동 설정은 서버의 공인 주소가 자신의 네트워크 인터페이스에 있어야 합니다. 주소 변환(NAT) 뒤라면 아래처럼 직접 설정하세요. 같은 곳에서 연결을 해제하면 공개 미리보기가 닫힙니다. 로비는 `gusta web domain`을 쓸 수 있습니다. 이 명령은 `gusta` 사용자로만 동작하며 소유자의 셸에서는 안 됩니다.

### 라이브

방의 **라이브** 화면은 프로젝트의 제품을 이 서버에서 호스팅합니다. 프로젝트의 조정자가 빌드·서빙 명령을 주고 `gusta web live publish`로 게시를 요청합니다. 라이브나 방의 카드에서 게시를 누르기 전에는 아무것도 공개되지 않습니다.

조정자는 제품에 필요한 환경 값의 이름도 알려 줍니다. `gusta web live values --set '<JSON 목록>'`을 쓰거나 `gusta web live publish`에 `--values '<JSON 목록>'`을 붙입니다. 항목마다 `name`, `needed`(주지 않으면 true), `open`(주지 않으면 false), `about`, `form`, `without`이 있습니다. 새 목록은 이전 목록을 대신하고 `[]`는 목록을 비웁니다.

값은 공개로 표시하지 않으면 비밀입니다. 조정자는 비밀이 아닌 값만 공개로 표시하고, 공개 값은 `gusta web live values --name <NAME> --value <text>`로 카드나 누름 없이 넣거나 바꿉니다. 자격 증명이 든 이름이나 값은 서버가 공개로 두기를 거절합니다. `gusta web live status`는 이름마다 필수인지 선택인지, 비어 있는지 저장됐는지를 보여 주며, 공개 값은 함께 보여 주고 비밀 값은 보여 주지 않습니다.

비밀 값은 모두 신뢰 기기의 라이브 값 시트에서 직접 넣고, 공개 값도 거기서 보고 바꿉니다. 비밀 값을 받는 명령은 없고, 세션은 대화에서 비밀 값을 묻지 않습니다. 목록에서 빠진 이름의 저장된 값은 직접 지울 때까지 남습니다. 바꾼 값은 다음 게시부터 적용됩니다.

### 외부 접속

신뢰 기기(연결한 기기)가 서버에 들어오는 길은 계속 사설망입니다. 외부 접속은 그 사설망을 쓸 수 없는 곳을 위한 것입니다. `remote.example.com` 같은 내 호스트 이름에서 권한이 제한된 임시 세션을 엽니다. 호스트 이름을 연결하기 전에는 꺼져 있고, 미리보기 도메인이 없어도 쓸 수 있습니다.

#### 호스트 이름 연결하기

자동 설정은 Cloudflare를 쓰며, 서버의 공인 주소가 자신의 네트워크 인터페이스에 있어야 합니다.

1. `web-hostnames`에 없고 미리보기 기준 이름(나중에 연결할 것 포함)에 속하지 않는 이름을 고릅니다.
2. Cloudflare에서 "Edit zone DNS" 템플릿으로 토큰을 만들고 그 zone 하나만 선택합니다. 미리보기 토큰과 따로 보관합니다.
3. 서버 업체에 방화벽이 있으면 거기서 443 포트를 엽니다. 프록시 실행 파일은 위 미리보기 도메인의 1번과 같습니다.
4. 신뢰 기기에서 **설정**의 **연결**을 열고 외부 접속 카드의 **호스트 이름 연결**을 눌러 이름과 토큰을 넣습니다.

서버가 DNS 레코드를 만들고 그 이름의 인증서를 받으며 단계를 보여 줍니다. 실패한 단계는 이유를 알려 줍니다.

4번 대신 서버의 터미널에서 연결할 수도 있습니다. `gusta` 사용자로 실행하며, 소유자의 셸에서는 동작하지 않습니다.

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta vps external connect remote.example.com --token-file - < token-file
```

`--token-file`에는 토큰만 담은 파일이나 표준 입력 `-`를 줍니다. `gusta vps external status`와 `gusta vps external disconnect`도 같은 방식으로 실행합니다. 여기나 설정에서 연결을 해제하면 모든 외부 세션이 끝나고 외부 페이지가 닫힙니다. 연결한 미리보기 도메인은 남습니다.

#### 채널 직접 설정하기

다른 DNS 업체를 쓰거나, 주소 변환(NAT) 뒤에 있거나, 직접 준비한 프록시를 쓸 때입니다.

- 그 이름의 DNS 레코드와 인증서를 직접 만듭니다.
- 서버의 프록시나 터널이 그 이름의 HTTPS를 `127.0.0.1:4603`으로 넘기게 합니다. 제어 포트 4600으로는 넘기지 않습니다.
- 프록시는 `Host`를 바꾸지 않고(기본으로 바꾸는 것이 많습니다), `Origin`·`Cookie`·`Set-Cookie`를 그대로 넘깁니다.
- 이벤트 스트림을 모아 두거나 열려 있는 동안 끊지 않고, 1 MB의 요청 본문을 받습니다.
- `publish-external-hostname`에 이름을 넣고, 4603을 이미 쓰면 `publish-external-port`도 바꾼 뒤 서버를 다시 시작합니다.

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta config set --global publish-external-hostname remote.example.com
```

이때 GUSTA는 프록시를 설치하지 않고 DNS 레코드도 만들지 않습니다. 설정에는 직접 설정한 이름으로 보입니다. 끄려면 같은 방식으로 `publish-external-hostname`을 `-`로 하고 다시 시작합니다.

#### 사용하기

1. 신뢰 기기에서 **설정**의 **연결**을 열고 **외부 접속 허용**을 누릅니다. 시트에서 범위(모든 프로젝트 또는 고른 프로젝트), 로비 대화들 읽기(고르지 않으면 불가), **사용하지 않으면 끝나는 시간**(30분(미리 선택됨)·1시간·4시간·8시간·24시간)을 정하고 **코드 만들기**를 누릅니다.
2. 다른 기기에서 `https://remote.example.com`을 열고 코드를 입력합니다. 코드는 8자리이고 한 번만 쓸 수 있으며 2분 뒤 만료됩니다. 다섯 번 틀리면 버려지고, 새 코드를 발급하면 이전 코드는 없어집니다. 서버는 1분에 10번까지만 입력을 받습니다.
3. 두 화면에 같은 6자리 확인 번호가 보이고, 신뢰 기기에는 외부 기기, 고른 시간을 넣은 “마지막 사용 후 {time}이 지나면 끝납니다.”, 범위도 보입니다. 번호가 같을 때만 2분 안에 승인합니다. 다르거나 내가 요청하지 않았으면 거절합니다.

세션은 사용하는 동안 열려 있고, 마지막 사용 후 고른 시간이 지나면 끝납니다. 그 전에 세션을 닫는 것은 외부 페이지의 **로그아웃**, 설정에서 종료(하나 또는 모두), 호스트 이름 연결 해제, 서버 중지나 재시작뿐입니다. 페이지를 열어 두기만 한 것은 사용이 아닙니다. 설정에는 활성 세션마다 시작 시각과 같은 규칙이 보입니다. 세션이 방에서 시작한 작업은 계속됩니다.

**다시 연결.** 미사용 시간으로 세션이 끝난 기기는 그 뒤 24시간 동안 코드 없이 새 세션을 요청할 수 있습니다. 이때 그 기기의 외부 페이지에는 코드 입력 옆에 **다시 연결**이 보입니다. 누르면 신뢰 기기에 다시 연결 요청으로 같은 확인 번호, 기기, 미사용 시간, 범위가 보이고, 알림을 켠 신뢰 기기에는 알림도 옵니다. 번호가 같을 때만 2분 안에 승인합니다. 새 세션은 끝난 세션의 범위, 로비 읽기, 미사용 시간을 그대로 가지며 프로젝트는 그중 아직 등록된 것입니다. 새 세션이 미사용 시간으로 끝나면 24시간이 다시 시작됩니다.

다시 연결할 권리는 다음 뒤에 끝나고, 그 기기는 다시 코드로 시작합니다: 외부 페이지의 **로그아웃**, 설정에서 그 세션을 종료하거나 기기를 제거, 요청 거절, 답 없이 끝난 요청 3번 연속, 호스트 이름 연결 해제, 서버 중지나 재시작. 그 뒤 페이지에는 코드 입력만 보이고 이유는 알려 주지 않습니다. 설정의 외부 접속에는 다시 연결할 수 있는 기기가 활성 세션과 따로, 범위와 가능한 시각과 함께 보입니다. **제거**는 한 기기의, **모두 제거**는 모든 기기의 권리를 없앱니다. 세션을 모두 종료해도 이 목록은 그대로입니다.

#### 할 수 있는 것과 한계

범위 안의 방에는 탭과 지난 대화 목록이 보입니다. 대화를 읽고, 어느 대화에든 이미지를 포함한 메시지를 보내고, 질문에 답하고, 계획에서 선택하고, 중지·새 대화·Yammy 실행을 하고, 미리보기 주소를 볼 수 있습니다. 탭을 닫거나 모델을 고르는 버튼은 없습니다. 밖에서는 미리보기 도메인을 연결해야 미리보기 주소가 열립니다.

- **로비는 읽기 전용입니다.** 범위 안 방의 목록과 방마다의 상태, 알림이 보입니다. 로비의 열린 대화는 코드에서 허용한 경우에만 탭으로 보이며, 입력란·지난 대화 목록·새 대화 버튼은 없습니다. 닫은 로비 대화는 보이지 않습니다. 메시지·작업 넘기기·버튼은 받지 않습니다.
- **범위 밖의 방은 세션에 없는 방입니다.** 목록·알림·미리보기·이벤트 어디에도 나오지 않습니다. 계정·로그인·소유자 화면·서버에 관한 알림도 보이지 않습니다.
- **외부 세션에서는 절대 할 수 없는 것:** 계정과 로그인, 미리보기 도메인과 외부 호스트 이름, 서버 관리와 업그레이드, 프로젝트 추가·제거, 탭 닫기와 `/clear`, 기억과 절차, 소유자 화면·그 버튼·모습, 도구·모델·언어·테마 설정, GUSTA 설정과 결정함, 프로젝트 GUSTA 설치·업데이트, 페어링·페어링 코드·외부 코드·외부 세션 목록·다시 연결할 수 있는 기기 목록, 미리보기 열기·닫기, 권한 요청에 답하기·항상 허용 철회·그 밖의 권한 부여와 변경. `/config`와 `/agents` 명령은 거절됩니다. 이 모두는 페이지뿐 아니라 서버가 직접 거절합니다.
- **항상 허용이 멈춥니다.** 외부 세션이 어떤 방에 메시지를 보내거나, 질문에 답하거나, 계획에서 선택하거나, 새 대화를 시작하거나, Yammy를 실행하면 그 방의 모든 권한 요청은 신뢰 기기를 기다립니다. 신뢰 기기에서 보낸 작업도 같습니다. 외부 페이지에는 그런 요청이 신뢰 기기를 기다리는 것으로 보이며 답할 수 없습니다. 세션이 끝나거나 서버를 재시작해도 남습니다. 신뢰 기기의 새 대화는 명령받은 대화를 모두 닫고 진행 중인 일이 없을 때만 표시를 끝내며, 신뢰 기기의 방에는 표시와 끝내는 방법이 보입니다. 명령받은 대화에는 표시가 계속 남으므로, 다시 열거나 메시지를 보내면 방이 다시 멈춥니다([대화](#대화)).
- **범위는 웹을 제한할 뿐 서버를 격리하지 않습니다.** 모든 프로젝트가 `gusta-work` 사용자 하나로 실행되므로, 범위 안 방에서 시작한 작업이 다른 프로젝트의 파일에 닿을 수 있습니다. 승인 뒤에 추가한 프로젝트는 범위 밖입니다.
- **서버를 재시작하면 세션이 끝납니다.**
- **호스트 이름은 공개됩니다.** 인증서 공개 로그에 남습니다.
- **외부 기기에는 세션 쿠키와 다시 연결 표식만 남습니다.** 초안, 마지막에 본 탭, 읽음 표시, 오프라인 사본, 홈 화면 설치가 없습니다.
- **외부 페이지는 세션 시작 전 walnut입니다.** 활성 세션에는 선택한 테마가 보이지만 직접 바꾼 색·글꼴·화면은 적용되지 않습니다.

#### 처음 쓸 때 확인하기

아직 실제 서버에서 연결한 적이 없고, 이 화면들을 브라우저에서 열어 보지 않았습니다. 처음에는 다음을 확인하세요.

1. 위 방식으로 `gusta vps external status`를 실행해 `connected`(직접 설정한 이름은 `manual`)를 확인합니다.
2. 사설망 밖의 기기에서 외부 페이지를 엽니다. **설정**의 **연결**에서 **외부 접속 허용**, **코드 만들기**를 눌러 나온 코드를 입력하고, 번호를 비교해 **승인**합니다.
3. 방에 메시지를 보내고 새로 고침 없이 답이 오는지 봅니다.
4. 설정에서 세션을 종료하고 외부 페이지가 코드 입력으로 돌아가는지 봅니다.
5. 미리보기 도메인도 연결했다면 미리보기도 하나 엽니다. 프록시 하나가 둘을 함께 제공하며, 둘을 함께 시험한 적은 없습니다.

### 화면 바꾸기 (dev와 prod)

로비에 색·글꼴 변경이나, 로비로 요청을 보내는 버튼이 있는 새 화면을 요청하세요. prod는 평소 쓰는 화면입니다. 로비가 변경을 보기 전용 두 번째 인스턴스인 dev에 올리고 링크를 줍니다. 확인한 뒤 **keep** 또는 **drop**으로 답하세요. 마지막 keep은 되돌려 달라고 할 수 있고, prod가 시작하지 못하면 스스로 되돌아갑니다. 기본 화면은 색과 글꼴만 바꿀 수 있습니다. 추가분은 설정에서 보고, 지울 때는 로비에 요청합니다.

로비는 여기에 `gusta web screens`와 `gusta web owner`를 씁니다.

### 업그레이드

로비에 실행 중인 버전과 새 버전이 보입니다. 업그레이드를 요청하면 새 버전이 dev에서 시작되고, 추가분을 하나씩 옮긴 뒤 유지·변경·이 버전에서는 불가 중 무엇인지 보고합니다. 불가한 것은 꺼진 채 목록에 남습니다. 추가분이 없거나 모두 그대로 유지되면 묻지 않고 prod로 넘깁니다. 그 밖에는 keep으로 답하기 전까지 prod가 이전 버전을 유지합니다. 명령은 `gusta vps upgrade`입니다.

넘길 때 서버가 다시 시작하며, 진행 중인 답을 기다리지 않습니다. 로비나 방에서 작업 중이던 턴은 끊겼다가 재시작 뒤 스스로 이어지고, 대기하던 메시지도 그때 전달됩니다. 서버는 시작할 때마다 자기보다 GUSTA가 오래된 프로젝트도 업데이트합니다. [프로젝트 GUSTA 설치 또는 업데이트](#프로젝트-gusta-설치-또는-업데이트)를 보세요.

### 에이전트 도구 업데이트

Claude Code, Codex, agy는 스스로 하는 자동 업데이트를 그대로 유지하고, GUSTA는 그것을 끄지 않습니다. 서버는 한 시간마다 도구별 설치 버전과 최신 버전을 읽습니다. 도구가 최신 버전보다 24시간 넘게 뒤처져 있을 때만 서버가 업데이트합니다.

- **작업 중에는 아무것도 바꾸지 않습니다.** 로비나 방의 턴, 프로젝트 실행, 에이전트 도구 로그인이 진행 중이면 서버는 도구를 업데이트하지 않고 다음 시간별 검사에서 다시 시도합니다. 서버 밖 터미널에서 시작한 작업은 서버가 보지 못합니다. 직접 업데이트하기 전에 그 작업을 끝내세요.
- **지금 업데이트하기.** 로비 **설정**의 에이전트 도구 부분에 있는 버튼을 누르거나, 로비에 요청하거나, 서버에서 `gusta vps tools update`를 실행합니다. 24시간을 기다리지 않고 뒤처진 도구를 모두 업데이트합니다. 작업 중이면 거절하고 무엇이 작업 중인지 알려 줍니다. `gusta vps tools status`는 버전과 마지막 결과를 보여 줍니다. 업데이트는 신뢰한 기기에서만 시작할 수 있습니다.
- **서버의 업데이트 끄기.** 로비 **설정**의 GUSTA 설정 부분에서 `host-tools-update`를 `off`로 바꿉니다. 그러면 서버는 스스로 도구를 업데이트하지 않고 도구에 관한 알림도 올리지 않습니다. 버전은 계속 보여 주고, 버튼과 `gusta vps tools update`, 로비 요청은 off에서도 뒤처진 도구를 모두 업데이트합니다. 도구 자체의 자동 업데이트에는 영향이 없습니다.
- **알림**은 두 경우에 버전마다 한 번 옵니다. 새 버전이 나온 지 3일이 지나도 도구가 뒤처져 있을 때(업데이트가 실패했다면 그 이유와 함께), 그리고 서버가 업데이트한 뒤 도구가 시작되지 않거나 계정의 로그인이 풀렸을 때입니다. 로그인이 풀린 계정은 계정에서 다시 로그인합니다.
- **이전 버전으로 되돌리지 않습니다.** 새 버전이 동작하지 않아도 서버는 도구를 이전 버전으로 돌리지 않습니다.
- **이 기능이 업데이트하지 않는 것:** Git 호스트 클라이언트, 사설망 클라이언트, 컨테이너 런타임. 설치되지 않은 도구를 설치하지 않고, GUSTA 업그레이드는 에이전트 도구를 바꾸지 않습니다.

서버의 업데이트는 아직 실제 도구에 실행된 적이 없습니다. 도구별 업데이트 명령이 성공하는지는 서버의 첫 업데이트에서 처음 확인됩니다.

### 기억과 절차

로비는 소유자가 자신과 서버에 대해 알려 준 것과, 성공한 서버 작업의 단계를 저장합니다. 거기에 근거한 단계는 그렇다고 말합니다. 설정의 기억 화면에서 읽고 지웁니다. 지운 항목은 목록에서 빠지지만 서버에 있는 소유자 폴더의 Git 이력에는 남습니다. 프로젝트 방은 읽을 수 없습니다. 로비는 여기에 `gusta web memory`를 씁니다.

### 지원 범위

GUSTA는 alpha 단계입니다.

- 서버: systemd가 있는 Linux, Git, Node.js 20 이상.
- 자동 설정: 사설망은 Tailscale, 미리보기 도메인과 외부 호스트 이름은 Cloudflare.
- 웹 클라이언트: Android와 데스크톱의 최신 안정 Chrome. 다른 브라우저는 지원하지 않습니다.
- 서버 하나에 소유자 한 사람.

**소유자 계정으로 실행하던 이전 서버는 다시 설정합니다.** 첫 실행이 이를 알리고 계속할지 묻습니다. 프로젝트·기기·계정은 새 사용자 아래에 다시 추가하며, 옮기거나 지우는 것은 없습니다.

실제 서버에서 아직 시험하지 않은 것: 첫 실행 전체, 두 사용자의 계정 공유, 컨테이너, dev와 prod를 거치는 화면 변경과 업그레이드, 미리보기 프록시(내려받기와 443 포트의 Tailscale HTTPS와 함께 쓰는 경우 포함), 외부 접속.

### 직접 설정하기

다른 사설망이나 DNS 업체를 쓸 때입니다. dev는 HTTPS 주소를 여는 데 Tailscale이 필요하므로, Tailscale이 없는 서버에서는 화면 변경과 업그레이드를 dev에서 확인할 수 없습니다.

- 사설망: `127.0.0.1:4600`으로 넘기는 HTTPS 이름을 만들고 `web-hostnames`에 넣습니다. 서버 사용자에게 설정하는 명령은 `gusta vps doctor`가 보여 줍니다.
- 미리보기: 직접 준비한 인증서와 프록시(또는 터널)로 `*.preview.example.com` 같은 와일드카드 HTTPS 이름을 `127.0.0.1:4601`에 넘긴 뒤, 같은 방식으로 `publish-preview-base`를 `preview.example.com`으로 설정하거나 로비에 요청합니다.

서버 설정은 `gusta`의 전역 설정인 `web-bind`, `web-port`, `web-hostnames`, `publish-preview-port`, `host-dev-port`, `publish-preview-base`, `publish-external-hostname`, `publish-external-port`입니다. 직접 바꾼 뒤에는 `gusta vps stop`을 실행하고 `/srv/gusta`에서 `gusta vps start`를 실행하세요.

이후 릴리스에서 바뀔 때까지 설정 파일은 이 설정들과 `host-tools-update`를 `hyper-`로 시작하는 옛 키로 저장합니다. 이 릴리스보다 오래된 CLI는 옛 키만 받습니다.
