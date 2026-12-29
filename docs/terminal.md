# GUSTA terminal

Install with `npm install -g @haeram/gusta@latest` and run `gusta` in any folder. Choose a language, coordinator, workers and permissions on first launch. Use `gusta setup` to change them later.

Select **New project** (`/new-project`) or run `gusta new` in a parent folder. After the folder name, fill in `spec/ssot/VISION.md` with the audience and problem, the product outcome and the value to protect. Confirm the answers or keep a draft, then choose a stack. Leave open questions blank. GUSTA initializes a separate Git repository and commits the project files automatically. Resume a draft with `/gusta vision` in your agent’s skill session. **Registered projects** (`/projects`) includes older projects beyond the recent list. Use `gusta projects list` to check the local update branches after upgrading.

Run `gusta` in your project, or press **Ctrl+O** to open a folder. Use **Tab** to see recent projects. The home screen works before you choose a chat provider.

## Chats

Open **New chat** with **Ctrl+N** or **Chat history** with **Ctrl+R**. A project has one conversation list across its built-in providers. **Ctrl+P** changes the coordinator for this session. The project default stays in **Settings**.

Switching providers keeps the transcript. The previous provider’s cache cannot transfer. When you next send a message, the coordinator receives recent conversation context. Open a new chat for a fresh start. Local task reports require explicit sharing.

GUSTA stores successful messages and replies on this device in `$XDG_STATE_HOME/gusta/conversations` or `~/.local/state/gusta/conversations`. Each checkout retains up to 40 recent chats and up to 80 exchanges or 192 KiB per chat. Up to six exchanges or 48 KB can accompany a new request. Commands, shared reports, errors and approval previews are transient. Chats appear in history after the first saved reply.

Ask for planning, research, implementation or review in plain words. Your coordinator picks the GUSTA skill, tells you the scope and provider usage before it starts agents, and waits for your answer.

In a chat, press **Tab** for actions including new chat, history, coordinator, model, usage and language. **Ctrl+G** opens the agent team: track plans, answer an agent's question, stop a run or use **Ask for a recommendation** to share the latest local result with your coordinator. A pending answer or stop has separate review, approve and cancel actions. Switching chats or providers discards it.

## Update GUSTA

When a new release is available, press **F2** on the home screen. Review the command, then choose **Update now** or **Later**. If your installation needs a manual update, run the command shown. Restart `gusta` after updating. Set `GUSTA_NO_UPDATE_CHECK=1` to skip the background check. The VS Code extension updates through the Marketplace.

## Choose what to keep

Open **Choices** on the home screen, or enter `/choices`. GUSTA checks for Sketch drafts, Showcase alternatives and Yammy candidates saved by earlier runs in the background. You can keep typing while it checks. After switching machines, open the same repository and refresh Choices. The project’s remote and session sharing settings determine what’s available on another machine.

1. Open a set of options. Use **↑↓** to compare summaries. Press **Enter** to read the details and **Esc** to return.
2. Press **Space** to mark or unmark options. Press **S** or choose **Save selection**, review the names and confirm. Saving records your preferences for the coordinator. It leaves the project files alone.
3. For saved Yammy improvements, **Prepare for review** creates a separate workspace. Inspect the result and finish verification before landing changes. **Clear selection** removes the saved marks. **Archive** closes the decision and preserves the work.

For a browser view, choose **Preview in browser** or run `gusta choices serve` in the project. Use port forwarding for a remote terminal. From chat, select **Choices** in the agent menu or enter `/gallery` to return to the interactive list. In chat, `/choices` shows a summary that you can share with your provider. See [Choices](choices.md) for syncing and cleanup.

## Delegate implementation

Ask your coordinator in chat to implement committed tasks. It includes prerequisites and tasks that must move together, routes agents from the project `agents` setting and task `run:`, and starts them after you confirm the scope. Starting agents needs **Bypass** coordinator access.

Press **Ctrl+G** and choose **Track work** to open a plan, inspect checks, answer a question or stop a run. **Task progress and review history** updates every five seconds. The task board on the home screen opens the original task descriptions.

## Language

The interface starts in English. Choose **Language** on the home screen or enter `/language` and select **English** or **한국어**. You can also run `gusta language en` or `gusta language ko` from your shell. GUSTA remembers this preference for your account on this machine, beside your global settings. Changing it leaves project files, agent responses and task descriptions intact.
