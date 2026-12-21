# GUSTA for VS Code

[**Install GUSTA from the Marketplace**](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta) · VS Code 1.106+ · [Website](https://gusta.haeram.me/)

Install Git and Node.js 20+ with npm on the project machine. In a trusted window, run **GUSTA: Install or Update Global CLI** and confirm the npm command. Follow the questions to choose language, coordinator, workers and permissions. Reopen them with **GUSTA: Global Setup**.

Choose **Actions → New Project** to create a Git repository under the selected folder. In an empty window, select a parent folder first. After the name, complete `spec/ssot/VISION.md` first. Describe the audience and problem, expected outcome and essential value. Confirm your answers or keep a draft, then choose a stack. Git initialization and the initial commit are automatic. The new project opens with its initial plan in `spec/ideation/initial.md`. **GUSTA: Registered Projects** shows local projects and their update results. Review and merge the local `gusta-update-<version>` branches created on CLI upgrades.

Open a project and press **F1 → GUSTA: Open Chat**. Pick a tool you’re signed in to and ask your first question.

![GUSTA in VS Code with tasks and settings on the left and design choices on the right](https://gusta.haeram.me/assets/img/gusta-vscode.png)

Open **Tasks** to delegate implementation or **Choices** to compare results. **Actions** opens agent, progress and project controls without typing a command. The language menu at the top of chat switches between English (default) and 한국어. You can also use **F1 → GUSTA: Change Language**. VS Code remembers your preference across projects.

## Find improvements with Yammy

Click **Yammy** next to **Research** in Chat. If the project has no skills yet, use **Actions → Install skills**.

Your selected **Google · agy**, **Claude** or **Codex** model coordinates Yammy. Set **Config → agents** for subagents. GUSTA routes research, implementation and independent review using the project's tool order, availability and task recommendations. OpenRouter is disabled in the VS Code picker.

- With **Google · agy**, review the model, subagents and project permissions, then choose **Run with agy**. This opens a fresh agy session in your project without prior chat history. **Choices → Verify and apply** requires separate approval.
- With **Claude** or **Codex**, choose **Edit** or **Bypass** access.

Enter a time limit or focus, such as “Look for slow startup code for 30 minutes”, and press **Enter**. Send an empty request to use **Config → yammy-hours** and **yammy-level**. Click **Yammy** again to turn it off before sending. It switches off after one request.

Yammy uses a separate session, so include the full request and keep chat connected while the agents work. Project settings can allow agents to push separate candidate branches. Review the results in **Choices** and decide which to apply.

## Choose what to keep

Open **Choices** in a trusted project, even before picking a coordinator. The set to decide now asks one question, and **Waiting for you** lists every set still awaiting your decision. The badge counts them. Use **Refresh** to see work completed on another device.

- **Sketch** lets you inspect drafts and keep one or several ideas. Open a preview to see a wireframe. Previews open in VS Code's integrated browser, in remote windows too. Your default browser opens them when VS Code has no integrated browser or cannot forward the preview on the same port.
- **Showcase** lets you compare approaches and choose one. For new comparisons, select **ab-mode** in **Config**. Speed starts all options independently. Balanced shares selected context while starting them together. Tokens can also reuse a new file across the options that need it. **View prototypes** opens the running prototypes side by side and forwards their ports in a remote window. When they are not running on the project machine, **Start prototypes** asks the coordinator to start them.
- **Yammy** lets you review improvements and select several together. After saving your selection, **Prepare for review** creates an isolated worktree for verification. It leaves your current branch unchanged.

**Choose this** saves one option for the coordinator. To keep several Sketch or Yammy options, tick them and choose **Save selection**. An optional reason stays in the project’s local choice history. GUSTA asks before promoting a guessed reason to a confirmed preference. Use `gusta taste show` to review preferences and recent choices. When project sync is enabled, you can continue from another clone. After saving, **Apply and continue** asks the coordinator to carry a Sketch or Showcase selection into the next planning step, and **Verify and apply** asks it to verify and land a Yammy selection. The button checks for changes and sends the set’s ID and revision to the coordinator. It keeps your chat draft. **Archive** removes a set from the list and keeps the work.

When no option fits, type in **Ask in your own words** and choose **Ask the coordinator**. **Discard all and ask for new options** and **Discard all and end this planning** close the set after you confirm, on your other devices too when it is shared. The coordinator then makes new options or closes the planning. For Yammy, **Discard all and end this run** applies nothing and keeps the candidate branches. Each request checks the set first and sends only its ID and revision with your words.

## Remote SSH, WSL and Dev Containers

<details>
<summary>Connect chat to a remote project</summary>

Install GUSTA in **local VS Code**, then open the remote folder. Chat needs Node.js 20+, [terminal shell integration](https://code.visualstudio.com/docs/terminal/shell-integration) and a global GUSTA CLI on the remote host. Install Git and sign in to your provider tools there.

Run **GUSTA: Install or Update Global CLI** in the remote window or run `npm install -g @haeram/gusta@latest` there. Make sure the integrated terminal can find `gusta` on PATH. Each host has its own settings and project list. Reconnect chat after upgrading.

</details>

## Use the sidebar

Open the GUSTA icon in the Activity Bar in a trusted workspace. Local commands use the global npm installation. The extension offers to install it if it is missing.

- **Tasks** shows active tasks, dependencies and document issues. Select a task to open its Markdown file. Saving a task or STATE refreshes the board.
- **Config** shows effective values and sources. Select a key to change it for this project or use **Edit Global Config** for personal defaults. Reset a key to restore inheritance. Global changes affect every project that inherits that key on this machine.
- **Install Skills** previews the changes and asks before writing. Review and commit the installed files with `.gusta-lock.json`. **Check Skills** verifies the installation.
- **Open Terminal UI** opens GUSTA full-screen in the integrated terminal. Type a request or use Ctrl+O to browse projects and Tab for recent folders.
- **Open Chat** and **Start Session** open GUSTA Chat in the secondary sidebar, normally on the right. **Open Terminal Chat** starts the full-screen terminal conversation.

In a multi-root workspace, select a folder before editing or running a command. Config writes use the same SETTINGS files as the terminal. They do not commit changes. For project instruction changes, follow up with `gusta agent-block` or use `/gusta config` in a skill session.

## Chat with your team

Click the conversation icon next to Tasks or run **GUSTA: Open Chat**. If you moved the primary sidebar to the right, the secondary sidebar follows your VS Code layout.

Open **Coordinator**, pick Claude, Codex, Google or OpenRouter and choose a model. Claude and Codex suggestions come from the project machine. You can enter a model ID directly or keep the default. Changing the coordinator or model keeps your transcript and unsent draft. Switching providers resets the provider cache. On your next message, the new coordinator receives recent conversation context. Project and global settings stay unchanged. The chosen CLI must be installed and signed in on the project machine. OpenRouter uses `OPENROUTER_API_KEY` and either your chosen `owner/model` or `OPENROUTER_MODEL` there.

For Google, install Antigravity CLI on the project machine and run `agy login`. Select **Google · agy** and wait for the spinner to clear while `agy models` loads your choices. You can use **Default** or enter an ID immediately. If the lookup fails, choose **Retry**. Switching coordinators or models in the same chat reuses the list.

For Claude or Codex, review **Coordinator access** and select **Apply**. The suggested mode follows the project's `permission-mode` setting, which defaults to **Bypass**. In bypass mode the coordinator can run commands, change Git branches and edit files directly without individual approval. It can access files outside the project and the network. Use bypass only in a trusted, isolated environment. **Edit** limits execution to Claude's `acceptEdits` or Codex's `workspace-write`. **Read only** keeps the coordinator read-only. Click the current mode below the input to change it. This choice does not change worker or research permissions.

Use **Enter** to send, **Shift+Enter** for a new line and the stop button to interrupt a response. Use **New chat** to start a separate conversation and **Chat history** to reopen a previous one. GUSTA saves successful conversations on the project machine. Commands, previews, shared reports and failed requests stay out of saved history. Your provider may keep its own history.

<details>
<summary>Where chats are saved</summary>

The terminal and VS Code share up to 40 recent chats per checkout in `$XDG_STATE_HOME/gusta/conversations` or `~/.local/state/gusta/conversations`. Each chat retains up to 80 exchanges or 192 KiB. A new coordinator receives up to six recent exchanges within a 48 KB limit on your next message. Choose **Actions → Clear conversation** to remove the current saved chat.

</details>

Choose **Build** to assign implementation. Choose **Research** to compare read-only reports. Select each participant’s provider and model, write your question and review the request. **Retry failed agents** and **Cross-check reports** appear when available. To share a local result with your coordinator, choose **Ask the coordinator to summarize**. You can also use **Actions** to view agent availability, check usage or edit settings.

## Run work in the background

1. Open **Tasks** in a Git project with committed GUSTA tasks. Resume an implementation plan, choose **Start** beside a task, or select several tasks for a new one. A plan gives the team a separate workspace and a shared review history. Only current plans are listed. A plan that worked in a session's folder closes when that session ends.
2. Choose **Review plan** to include prerequisites and review the proposed scope. GUSTA suggests the team. Use **Choose agents and models** to assign workers and a reviewer before reviewing the plan. For manual setup, choose **Set a plan name and worker limit** or type instructions before selecting **Build**.
3. Approve workspace creation. If asked, choose a check and inspect the script and its pre- and post-scripts. Review agent permissions, checks and publication settings before approving the assignments separately. Each assignment, review and retry counts toward the assignment limit. Costs depend on provider usage.
4. Follow each task’s progress. Select a task to inspect its goal, acceptance criteria, reviews and committed changes. Claude and Codex workers receive a handoff from integrated direct dependencies.
5. When a worker needs a decision, click **GUSTA · Questions** in the status bar. Pick an option or enter a reply and approve it. Replies become part of the work record. A changed question requires a fresh approval.

Background work continues after chat closes. Open **Tasks** again to see progress and final verification. When only questions remain, a chat-launched runner waits up to two hours without model calls. If the runner has stopped, answer the question and review a new run. Use **Stop run** to stop assignments. The chat stop button interrupts the current response.

## Support

<details>
<summary>Missing icon or command</summary>

Check that `@id:hetarho.gusta` is enabled in your current profile and run **Developer: Reload Window**. Remove the old `haeram.gusta` preview if present. In Restricted Mode the sidebar only offers Workspace Trust. Only trust folders you know.

</details>

<details>
<summary>Manual VSIX installation</summary>

Download [gusta.vsix](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix) and select it in **Extensions → … → Install from VSIX…**. Repeat to update. [SHA-256 checksum](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix.sha256) · [Build from source](https://github.com/hetarho/gusta/blob/main/CONTRIBUTING.md)

</details>
