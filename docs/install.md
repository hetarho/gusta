# Install GUSTA

[한국어](install.ko.md)

GUSTA is a kit for product engineers. Say what you want, and it shows you options, builds the one you choose and keeps the decision for the next conversation.

## What you need

- Git and Node.js 20 or later
- One agent tool, installed and signed in. Claude Code and Codex are supported, as are Antigravity (`agy`) and other tools that read shared skills.

## Install

Run these commands at the root of your Git repository. You don't need a `package.json`.

```sh
npm install -g @haeram/gusta@latest
gusta install
gusta check
```

For a one-time install without a global CLI, run `npx @haeram/gusta@latest install`.

In GUSTA for VS Code, use **GUSTA: Install or Update Global CLI** from the Command Palette for the first step.

## Your first request

Open a new chat in the project. Describe what you want to do.

- Claude Code: `/gusta Let me filter the list by date`
- Codex: `$gusta Let me filter the list by date`
- Antigravity (`agy`): the same as Claude Code. In other tools, ask in words: “Use the gusta skill to let me filter the list by date.”

With `agent-block: true`, `gusta agent-block` adds instructions to `CLAUDE.md` or `AGENTS.md` to call GUSTA automatically for change requests and answer questions directly.
To require an explicit request, run `gusta config set auto-call false`, then `gusta agent-block`.

## Files to commit

Review and commit `.gusta-lock.json` and the GUSTA files in these folders together so new clones and worktrees have the same skills.

- Claude Code uses `.claude/skills/`.
- Shared tools, including Codex, use `.agents/skills/` and `.agents/gusta/`.
- A Codex-only install uses `.codex/skills/` and `.codex/gusta/`.

If you enabled the managed instructions, review and commit those changes too.

## Install for one tool

A fresh install includes Claude Code and shared skills. To limit it, choose one command instead of `gusta install`.

```sh
gusta install --agent claude
gusta install --agent codex
```

Use `gusta install --agent shared` for Codex, Antigravity (`agy`), Copilot, Gemini, OpenCode and Cursor.

## Update

Run these commands in the project. By default, the installer updates the tools recorded in the lock file.

```sh
npm install -g @haeram/gusta@latest
gusta install
gusta check
```

To update an existing project's documents and review its rules, use `/gusta update` in chat (`$gusta update` in Codex).

## Before the first run

**Command access.** By default, unattended coding sessions run commands without approval or a sandbox and can access the network (`permission-mode: bypass`).
Run `gusta config set permission-mode acceptEdits` to limit access. Sessions can still edit files without asking. Codex writers use a workspace sandbox in this mode.

In either mode, Codex reviewers and scouts run without a sandbox. Only the prompt tells them not to write.
The Yammy planning agent runs in a read-only sandbox when it uses Codex.

**Remote branches.** By default, GUSTA pushes finished work to separate remote branches even with `push: false`.
To stop these uploads, run `gusta config set session-push false`. They stay on if `push: true` or `land-via: pr`.

The CLI guide (Korean) covers [checking settings](cli.md#설정-확인하기), [pinning a development dependency](cli.md#개발-의존성으로-버전-고정하기), [the lock file](cli.md#잠금-파일) and [line endings](cli.md#새-작업-폴더에서-모든-스킬이-바뀌었다고-나올-때).
