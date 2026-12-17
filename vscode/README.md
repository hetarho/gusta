# GUSTA for VS Code

[**Install GUSTA from the Marketplace**](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta) · VS Code 1.106+

Open a project and press **F1 → GUSTA: Open Chat**. Pick a tool you’re signed in to and ask your first question.

![GUSTA in VS Code with tasks and settings on the left and chat on the right](https://raw.githubusercontent.com/hetarho/gusta/main/site/assets/img/gusta-vscode.png)

Open **작업** in chat to manage work. Click the dots and star in the Activity Bar for Tasks and Config.

## Remote SSH, WSL and Dev Containers

<details>
<summary>Connect chat to a remote project</summary>

Install the extension on your desktop and open the remote folder. In the remote terminal, run `npm install -g @haeram/gusta@latest` if the CLI is missing or older than 0.23.5. Chat uses [terminal shell integration](https://code.visualstudio.com/docs/terminal/shell-integration) and the tools signed in on that host.

</details>

## Use the sidebar

Open the GUSTA icon in the Activity Bar in a trusted workspace. Local projects use the bundled JavaScript CLI and skills. Install Git and Node.js 20+ for local commands.

- **Tasks** shows active tasks, dependencies and document issues. Select a task to open its Markdown file. Saving a task or STATE refreshes the board.
- **Config** shows effective values and sources. Select a key to change it for this project or use **Edit Global Config** for personal defaults. Reset a key to restore inheritance. Global changes affect every project that inherits that key on this machine.
- **Install Skills** previews the changes and asks before writing. Review and commit the installed files with `.gusta-lock.json`. **Check Skills** verifies the installation.
- **Open Terminal UI** opens GUSTA full-screen in the integrated terminal. Type a request or use Ctrl+O to browse projects and Tab for recent folders.
- **Open Chat** and **Start Session** open GUSTA Chat in the secondary sidebar, normally on the right. **Open Terminal Chat** starts the full-screen terminal conversation.

In a multi-root workspace, select a folder before editing or running a command. Config writes use the same SETTINGS files as the terminal. They do not commit changes. For project instruction changes, follow up with `gusta agent-block` or use `/gusta config` in a skill session.

## Chat with your team

Click the conversation icon next to Tasks or run **GUSTA: Open Chat**. If you moved the primary sidebar to the right, the secondary sidebar follows your VS Code layout.

Select Claude, Codex, Google or OpenRouter for the conversation. This leaves your project and global settings unchanged. The chosen CLI must be installed and signed in on the machine with the project. OpenRouter uses `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` there. Use **Enter** to send, **Shift+Enter** for a new line and the stop button to interrupt a response. The extension keeps the conversation in memory while the view is hidden. A new conversation clears the current proposal. The provider may have its own session history.

Use `/agents` to check availability. Choose **협업** or try `/scout claude,codex Review the current changes` to propose a parallel read-only investigation. Read the preview and approve or cancel it. Use `/retry` for failed participants or `/crosscheck` to send each participant excerpts of the others’ reports for review. Use `/share Compare the findings` to send the latest local result to the coordinator. These transfers are optional.

## Run work in the background

1. In a Git project with committed GUSTA tasks, select **작업**. Choose a group or enter a new name, choose the maximum number of workers and select tasks. The board includes prerequisites and the other tasks in the same lane. Review the proposed scope before creating the worktree.
2. If a unit check is missing, choose an available script and inspect its contents, including any pre- and post-scripts. That approval registers the check. Running the group requires separate approval.
3. Choose workers, a reviewer and a dispatch limit. Each assignment, review and retry counts toward this limit. Review tool permissions, checks and publication settings before approving. A dispatch limit does not cap billing.
4. Select a task to inspect its goal, acceptance criteria, reviews and committed changes. Claude and Codex workers receive a brief handoff from integrated direct dependencies. Other independent tasks can proceed while a worker waits for a decision.
5. While chat is connected, click **GUSTA · 질문** in the status bar to open the group with the oldest question. Pick an option or enter a reply and approve it. Replies become part of the work record. A changed question requires a fresh approval.

Background work continues after chat closes. Open **작업** again or run `gusta work monitor` in a terminal. When only questions remain, a chat-launched runner waits up to two hours without model calls. If the runner has stopped, answer the question and review a new run. Use **실행 중단 요청** to stop a group. The chat stop button interrupts the current response. Check the separate final verification status before treating a completed queue as ready to land.

## Support

<details>
<summary>Missing icon or command</summary>

Check that `@id:hetarho.gusta` is enabled in your current profile and run **Developer: Reload Window**. Remove the old `haeram.gusta` preview if present. In Restricted Mode the sidebar only offers Workspace Trust. Only trust folders you know.

</details>

<details>
<summary>Manual VSIX installation</summary>

Download [gusta.vsix](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix) and select it in **Extensions → … → Install from VSIX…**. Repeat to update. [SHA-256 checksum](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix.sha256) · [Build from source](https://github.com/hetarho/gusta/blob/main/CONTRIBUTING.md)

</details>
