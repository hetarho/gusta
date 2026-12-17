# GUSTA for VS Code

## Install on your computer

The Marketplace extension ID is `hetarho.gusta`. Search for `@id:hetarho.gusta` in Extensions or install a release file below. If you previously installed the preview `haeram.gusta`, uninstall that preview first to avoid duplicate commands.

1. To install manually, download [gusta.vsix](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix) from [GitHub Releases](https://github.com/hetarho/gusta/releases).
2. Open a local VS Code window, choose **Extensions → … → Install from VSIX…** and select the downloaded file. You can also run `code --install-extension ./gusta.vsix` in the download directory on your computer.
3. Open a project folder. With a manual installation, download the new file and repeat the installation to update.

## Find GUSTA

Press **Ctrl+Shift+P** (macOS **Cmd+Shift+P**) and run **GUSTA: Show Sidebar**. The Activity Bar icon is a G with a leaf. If the command is missing, check that `@id:hetarho.gusta` is enabled in your current profile and run **Developer: Reload Window**. In Restricted Mode the sidebar only shows a link to Workspace Trust. Only trust folders whose contents you know.

## Remote SSH, WSL and Dev Containers

With version 0.1.3 or newer, install the extension in the local desktop window. Reconnect and open the repository root. The sidebar reads tasks and edits project settings through VS Code. It does not need a second extension installation on the remote host.

For chat, skill commands and global settings, run `gusta --version` in the remote integrated terminal. If needed, install the CLI there with `npm install -g @haeram/gusta@latest` (Git and Node.js 20+ required). **Edit Global Config** opens the remote terminal settings. Inherited values are marked in the sidebar because the remote shell resolves personal defaults.

To check the download on Linux, save [gusta.vsix.sha256](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix.sha256) beside the file and run `sha256sum -c gusta.vsix.sha256`. For a specific version, use the two files attached to the same `vscode-vX.Y.Z` release.

## Use the sidebar

Open the GUSTA icon in the Activity Bar in a trusted workspace. Local projects use the bundled JavaScript CLI and skills. Install Git and Node.js 20+ for local commands.

- **Tasks** shows active tasks, dependencies and document issues. Select a task to open its Markdown file. Saving a task or STATE refreshes the board.
- **Config** shows effective values and sources. Select a key to change it for this project or use **Edit Global Config** for personal defaults. Reset a key to restore inheritance. Global changes affect every project that inherits that key on this machine.
- **Install Skills** previews the changes and asks before writing. Review and commit the installed files with `.gusta-lock.json`. **Check Skills** verifies the installation.
- **Open Terminal UI** opens GUSTA full-screen in the integrated terminal. Type a request or use Ctrl+O to browse projects and Tab for recent folders.
- **Start Session** opens the GUSTA chat prompt. Claude, Codex, Google and OpenRouter stay in the terminal UI. Use `/help` for agent coordination and `/agents` to check availability.

In a multi-root workspace, select a folder before editing or running a command. Config writes use the same SETTINGS files as the terminal. They do not commit changes. For project instruction changes, follow up with `gusta agent-block` or use `/gusta config` in a skill session.

## Install from source

From the GUSTA repository root, run `npm run package:vscode` with Node.js 22+ and npm. The first build fetches the VSIX packaging tool. In VS Code, run **Extensions: Install from VSIX...** and select `dist/gusta.vsix`. Reload the window after installation.
