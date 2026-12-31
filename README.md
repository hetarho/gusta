# <img src="https://gusta.haeram.me/assets/img/gusta.png" width="36" height="36" alt="" align="center"> GUSTA

**English** · [한국어](README.ko.md)

**See it before you decide.** A kit for product engineers. AI makes the options, you choose one, and it gets built.

![Two ways to filter works by date. You choose a bar above the list over a calendar beside it, then use the bar to filter the list.](https://gusta.haeram.me/assets/img/choose-en.svg)

*A drawing of the flow, not a capture of the product.*

## Get started

Run these commands in your project's Git repository with Git and Node.js 20+ installed.

```sh
npm install -g @haeram/gusta@latest
gusta install
```

> **By default**, unattended sessions run commands without approval and GUSTA pushes finished work to separate remote branches. [Check the defaults before you run](#check-the-defaults-before-you-run).

Open a new chat in Claude Code and type `/gusta Let me filter the list by date`. In Codex, use `$gusta Let me filter the list by date`.

- [**GUSTA in your agent**](docs/install.md) works with Claude Code, Codex, Antigravity (`agy`) and other tools that read shared skills. You need Git and Node.js 20+.
- [**GUSTA on your VPS**](docs/vps-setup.md) runs on a Linux server with systemd so you can work from your phone.

In your editor, use [**GUSTA for VS Code**](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta).

## See it, then choose

When your request changes a screen, GUSTA shows you two wireframes automatically. For the date filter, you might keep the bar above the list so there's more room for each title. You can also combine ideas or discard both.

How fast does the list update? If you need working code to decide, GUSTA asks before building two to six prototypes. Try them side by side. The one you choose stays on a separate branch as a reference for implementation. [Compare options](docs/workflow.md)

## Two entry skills

**GUSTA** turns your request and your choices into a written spec and tasks. Once the plan is ready, run `/gusta` on its own (`$gusta` in Codex) to implement the remaining tasks and check the results.

**[Yammy](docs/self-improve.md)** is for when you feel like a surprise. Run `/gusta-yammy` (`$gusta-yammy` in Codex) and a planning agent will work with the coordinator on a proposal you can try. You decide whether to adopt it.

**Yammy Omakase** leaves the whole project to agents. Press it in the web lobby of your own server and choose 1, 3 or 7 days. Agents decide what to build, adopt their own proposals and deploy the result once to a public address. They ask you when it is live or when something stopped them.

## Check the defaults before you run

Open **Config** in VS Code or **Settings** in the terminal to see each value and its source. Project settings take precedence over global settings, then package defaults. [Settings and inheritance](docs/cli.md#설정-확인하기) (Korean)

| Setting | Default behavior | How to change it |
| --- | --- | --- |
| Permissions | With `permission-mode: bypass`, unattended coding sessions can run commands without approval or a sandbox, regardless of your chat settings. | Set `permission-mode` to `acceptEdits`. Codex reviewers and scouts run without a sandbox in either mode. Only their instructions restrict network access, pushes and writes outside the checkout. |
| Remote branches | Even with `push: false`, GUSTA pushes finished work and reviewed Yammy candidates saved by earlier runs to separate remote branches. This can trigger CI. | With `land-via: merge` and `push: false`, set `session-push` to `false` to stop these uploads. |

[Session records and specs still sync](docs/branching.md#브랜치-전략) (Korean) even when you turn off work branch uploads.

## Coordinate multiple tools from the terminal

Run `gusta` to open a project and choose a coordinator. Ask it to delegate work, then follow the agents and answer their questions in the [terminal](docs/terminal.md).

## Work from your phone

[Set up the server](docs/vps-setup.md) with `gusta vps` and pair your phone to answer questions and review branch previews. **Anyone with a public preview address can open it.**

## Philosophy

**We are curators.** A curator chooses the works in a show and the order in which people see them. We make the same decisions about what goes into a product and what people encounter first. **Our taste is the product.**

## The name

*Gusta* means “taste!” in Latin, and *me gusta* means “I like it” in Spanish. The initials of our motto spell GUSTA.

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.*
> Cultivate your taste continuously, and open yours to the world.

## Guides

[Install](docs/install.md) · [Workflow](docs/workflow.md) · [Choices](docs/choices.md) · [Yammy](docs/self-improve.md) · [VS Code](vscode/README.md) · [Usage measurement](docs/usage-measurement.md)

[Projects](docs/global-workflow.md) (Korean) · [Branches and verification](docs/branching.md) (Korean) · [Unattended runs](docs/autopilot.md) (Korean) · [Parallel work](docs/parallel-work.md) (Korean) · [CLI](docs/cli.md) (Korean) · [Toolkits](docs/cli.md#툴킷) (Korean) · [Prototype reuse benchmark](docs/history/variant-reuse/README.md) (Korean)

[Website](https://gusta.haeram.me/) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) (Korean) · [MIT license](LICENSE)
