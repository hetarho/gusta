# GUSTA for VS Code

[**Install GUSTA from the Marketplace**](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta) · VS Code 1.106+ · [Website](https://gusta.haeram.me/)

Install Git and Node.js 20+ with npm on the project machine. In a trusted window, run **GUSTA: Install or Update Global CLI** and confirm the npm command. Follow the questions to choose language, coordinator, workers and permissions. Reopen them with **GUSTA: Global Setup**.

Choose **Actions → New Project** to create a Git repository under the selected folder. In an empty window, select a parent folder first. After the name, complete `spec/ssot/VISION.md` first. Describe the audience and problem, expected outcome and essential value. Confirm your answers or keep a draft, then choose a stack. Git initialization and the initial commit are automatic. The new project opens with its initial plan in `spec/ideation/initial.md`. **GUSTA: Registered Projects** shows local projects and their update results. Review and merge the local `gusta-update-<version>` branches created on CLI upgrades.

Open a project and press **F1 → GUSTA: Open Chat**. Pick a tool you’re signed in to and ask your first question. While the coordinator works, chat shows what it is doing and for how long. Press Up and Down in the chat box to recall messages you sent.

For multi-step requests with write access, Chat asks the coordinator to keep a short plan in a private file on the project machine. Expand the current step to see the full list. The percentage counts finished steps. GUSTA also reports integrated tasks and active checks separately. A quiet check shows the time since its last output. If no plan or task count is available, Chat shows activity and time without guessing a percentage. Progress files last for one turn.

![GUSTA in VS Code with tasks and settings on the left and design choices on the right](https://gusta.haeram.me/assets/img/gusta-vscode.png)

Ask the coordinator in chat to implement tasks. **Tasks** shows what is left and what can start now. **Choices** compares results. **Actions** opens agent, progress and project controls without typing a command. The language menu at the top of chat switches between English (default) and 한국어. You can also use **F1 → GUSTA: Change Language**. VS Code remembers your preference across projects.

## Find improvements with Yammy

Click **Yammy** next to the coordinator in Chat and send. A planning agent takes your seat, works one proposal into a running result and then asks you to look. Nothing is adopted until you say so. For a missing skill, choose your coordinator and use **Actions → Install skills** in that chat. Review the project root and installation plan, then retry your message. For Antigravity you can also run `gusta install --agent agy` at the project root.

Your selected **Claude**, **Codex** or **Antigravity (agy)** model coordinates Yammy. Set **Config → agents** for subagents. GUSTA routes research, implementation and independent review using the project's tool order, availability and task recommendations.

- Choose **Edit** or **Bypass** access for the coordinator.

**Start at once:** enter a time limit or focus, such as “Look for slow startup code for 30 minutes”, and press **Enter**. Send an empty request to use **Config → yammy-hours** and **yammy-level**. Click **Yammy** again to turn it off before sending. It switches off after one request.

**Set an interval:** `yammy-interval` (`6h`, `3d`; `off` by default) starts runs by itself on the always-on server (`gusta vps`), not in VS Code. Each run uses provider quota for up to `yammy-hours`.

**Take over:** write in the run's conversation at any time, without stopping the response. The planning agent leaves when you send and does not return. The message itself can show as Waiting until the response ends.

Candidates that earlier runs saved stay in **Choices**, where you decide which to apply.

## Choose what to keep

Open **Choices** in a trusted project, even before picking a coordinator. The set to decide now asks one question, and **Waiting for you** lists every set still awaiting your decision. The badge counts them. Use **Refresh** to see work completed on another device.

- **Sketch** lets you inspect drafts and keep one or several ideas. Open a preview to see a wireframe. Previews open in VS Code's integrated browser, in remote windows too. Your default browser opens them when VS Code has no integrated browser or cannot forward the preview on the same port.
- **Showcase** lets you compare approaches and choose one. For new comparisons, select **ab-mode** in **Config**. Speed starts all options independently. Balanced shares selected context while starting them together. Tokens can also reuse a new file across the options that need it. **View prototypes** opens the running prototypes side by side and forwards their ports in a remote window. When they are not running on the project machine, **Start prototypes** asks the coordinator to start them.
- **Yammy** lets you review improvements and select several together. After saving your selection, **Prepare for review** creates an isolated worktree for verification. It leaves your current branch unchanged.

**Choose this** saves one option for the coordinator. To keep several Sketch or Yammy options, tick them and choose **Save selection**. An optional reason stays in the project’s local choice history. GUSTA asks before promoting a guessed reason to a confirmed preference. Use `gusta taste show` to review preferences and recent choices. When project sync is enabled, you can continue from another clone. After saving, **Apply and continue** asks the coordinator to carry a Sketch or Showcase selection into the next planning step, and **Verify and apply** asks it to verify and land a Yammy selection. The button checks for changes and sends the set’s ID and revision to the coordinator. It keeps your chat draft. **Archive** removes a set from the list and keeps the work.

To undo a saved choice, choose **Clear selection** and confirm. If you untick the last option, you can also choose **Reset draft** to restore the saved selection. Clearing affects every device for shared sets and only this device for local sets. All options and work remain available.

When no option fits, type in **Ask in your own words** and choose **Ask the coordinator**. **Discard all and ask for new options** and **Discard all and end this planning** close the set after you confirm, on your other devices too when it is shared. The coordinator then makes new options or closes the planning. For Yammy, **Discard all and end this run** applies nothing and keeps the candidate branches. Each request checks the set first and sends only its ID and revision with your words.

## Remote SSH, WSL and Dev Containers

<details>
<summary>Connect chat to a remote project</summary>

Install GUSTA in **local VS Code**, then open the remote folder. Chat needs Node.js 20+, [terminal shell integration](https://code.visualstudio.com/docs/terminal/shell-integration) and a global GUSTA CLI on the remote host. Install Git and sign in to your provider tools there.

Run **GUSTA: Install or Update Global CLI** in the remote window or run `npm install -g @haeram/gusta@latest` there. Chat offers it first when the host has no GUSTA CLI or one older than the extension needs. Setup then names any older `gusta` earlier on PATH and the command that removes it. Each host has its own settings and project list. Reconnect chat after upgrading.

</details>

## Use the sidebar

Open the GUSTA icon in the Activity Bar in a trusted workspace. Local commands use the global npm installation. The extension offers to install it if it is missing.

- **Tasks** shows active tasks, dependencies and document issues. Select a task to open its Markdown file. Saving a task or STATE refreshes the board.
- **Config** shows effective values and sources. Select a key to change it for this project or use **Edit Global Config** for personal defaults. Reset a key to restore inheritance. Global changes affect every project that inherits that key on this machine.
- **Install Skills** previews the changes and asks before writing. Review and commit the installed files with `.gusta-lock.json`. **Check Skills** verifies the installation.
- **Open Terminal UI** opens GUSTA full-screen in the integrated terminal. Type a request or use Ctrl+O to browse projects and Tab for recent folders.

  ![GUSTA terminal home with shortcuts, task status and the message box](https://gusta.haeram.me/assets/img/gusta-terminal.png)

- **Open Chat** and **Start Session** open GUSTA Chat in the secondary sidebar, normally on the right. **Open Terminal Chat** starts the full-screen terminal conversation.

In a multi-root workspace, select a folder before editing or running a command. Config writes use the same SETTINGS files as the terminal. They do not commit changes. For project instruction changes, follow up with `gusta agent-block` or use `/gusta config` in a skill session.

## Chat with your team

Click the conversation icon next to Tasks or run **GUSTA: Open Chat**. If you moved the primary sidebar to the right, the secondary sidebar follows your VS Code layout.

Open **Coordinator**, pick Claude, Codex or Antigravity (agy) and choose a model. Model suggestions come from the project machine; agy lists `agy models` without their effort suffix. You can enter a model ID directly or keep the default. Changing the coordinator or model keeps your transcript and unsent draft. Switching providers resets the provider cache. On your next message, the new coordinator receives recent conversation context. Project and global settings stay unchanged. The chosen CLI must be installed and signed in on the project machine. For agy, install Antigravity CLI there and run `agy login`.

For every coordinator, review **Coordinator access** and select **Apply**. The suggested mode follows the project's `permission-mode` setting, which defaults to **Bypass**. In bypass mode the coordinator can run commands, change Git branches and edit files directly without individual approval. It can access files outside the project and the network. Use bypass only in a trusted, isolated environment. **Edit** limits execution to Claude's `acceptEdits`, Codex's `workspace-write` or agy's sandboxed `accept-edits`. **Read only** keeps the coordinator read-only. To change it, open the coordinator button below the input; its tooltip shows the current mode. Starting research, implementation or review agents needs **Bypass**; with **Edit** or **Read only** the coordinator tells you so. This choice does not change worker permissions.

Use **Enter** to send, **Shift+Enter** for a new line and the stop button to interrupt a response. You can keep sending while a response works. A message sent during a response goes to the working session at once when the tool takes input (Claude): it shows as **Passed on**, then as **Read**, and cannot be withdrawn. Otherwise it shows as **Waiting** until the response ends, and **Withdraw** takes it back. A message with images always waits, and **Withdraw** puts its text and images back into the message box. Commands cannot be sent during a response. While an earlier candidate run that was resumed still works after a response, the coordinator answers at once, with the run’s status above the message box. Sending while working, with or without images, needs the same support in GUSTA on the project machine. When the coordinator asks a question with a few answers, press a button to send that answer or type your own. Paste or drop up to four images into the message box, as in the agent CLIs: they go to the coordinator with that message, named `[Image 1]` and so on in the transcript. Images too large for one message are scaled down first. Sending images needs GUSTA 0.24.1 or later on the project machine.

Use **New chat** to start a separate conversation. In **Chat history**, type part of a title and press **Enter** to open a single match. Use **↓** and **↑** to move between the search box and results, then **Enter** to open the focused chat.

GUSTA saves successful conversations on the project machine. Commands, previews, shared reports and failed requests stay out of saved history. Your provider may keep its own history.

<details>
<summary>Where chats are saved</summary>

The terminal and VS Code share up to 40 recent chats per checkout in `$XDG_STATE_HOME/gusta/conversations` or `~/.local/state/gusta/conversations`. Each chat retains up to 80 exchanges or 192 KiB. A new coordinator receives up to six recent exchanges within a 48 KB limit on your next message. Choose **Actions → Clear conversation** to remove the current saved chat.

</details>

Ask for planning, research, implementation or review in plain words. The coordinator picks the GUSTA skill, states the scope and provider usage before it starts agents, and waits for your answer. To share a local result with your coordinator, choose **Ask the coordinator to summarize**. You can also use **Actions** to view agent availability, check usage or edit settings.

## Run work in the background

1. In a Git project with committed GUSTA tasks, ask the coordinator in chat to implement them. A plan gives the team a separate workspace and a shared review history. A plan that worked in a session's folder closes when that session ends.
2. Answer the coordinator's scope in chat. Check the tasks, routed agents, checks and publication settings first. Each assignment, review and retry counts toward the assignment limit. Costs depend on provider usage.
3. Open **Tasks** to see the remaining tasks. **Ready now** lists tasks whose prerequisites are all done. Waiting tasks show what they wait on, step by step in dependency order. Choose a current plan from the list to follow its progress.
4. Select a task in a plan to inspect its goal, acceptance criteria, reviews and committed changes. Claude and Codex workers receive a handoff from integrated direct dependencies.
5. When a worker needs a decision, click **GUSTA · Questions** in the status bar. Pick an option or enter a reply and approve it. Replies become part of the work record. A changed question requires a fresh approval.

Background work continues after chat closes. Open **Tasks** again to see progress and final verification. When only questions remain, a chat-launched runner waits up to two hours without model calls. If the runner has stopped, answer the question and ask the coordinator to run the plan again. Use **Stop run** to stop assignments. The chat stop button interrupts the current response.

## Support

<details>
<summary>Missing icon or command</summary>

Check that `@id:hetarho.gusta` is enabled in your current profile and run **Developer: Reload Window**. Remove the old `haeram.gusta` preview if present. In Restricted Mode the sidebar only offers Workspace Trust. Only trust folders you know.

</details>

<details>
<summary>Manual VSIX installation</summary>

Download [gusta.vsix](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix) and select it in **Extensions → … → Install from VSIX…**. Repeat to update. [SHA-256 checksum](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix.sha256) · [Build from source](https://github.com/hetarho/gusta/blob/main/CONTRIBUTING.md) (Korean)

</details>
