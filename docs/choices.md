# Choices

Open **Choices** from GUSTA’s home screen or the VS Code chat panel. You can compare work before choosing a chat provider. Switch projects to see that project’s choices. Use **Refresh** to pick up work from another computer.

- **Sketch** lists saved draft screens before the visualization stage closes. Planning without a draft screen is not listed. Select any number to keep for the next planning conversation.
- **Showcase** lists an active A/B comparison. Choose one approach. The planner checks the selection against the comparison before keeping the prototype as a task reference.
- **Yammy** lists the independently reviewed improvements that earlier runs saved, including the checks, changed files and commit behind each. Select one or more. **Prepare for review** applies only the selected changes in a separate local worktree. Your checkout stays on its current branch. Inspect the changes and finish verification before landing them.

Saving a selection records intent. It grants no permission to run commands, merge, push code or deploy. In VS Code, a saved set shows **Apply and continue** (Sketch and Showcase) or **Verify and apply** (Yammy). VS Code refreshes the set and sends the coordinator its ID and exact revision. If the selection changed, review it again. Your chat draft stays in place. **Archive** hides the current set and retains the work. A change to the alternatives requires a new decision.

A Sketch or Showcase that the planning has already decided is past and needs no selection. It appears only under `gusta choices list --archived`, with the draft screens or the approach the planning kept. A selection you saved yourself takes precedence.

In VS Code, **Choose this** saves a single option. If none fits, ask in your own words, or discard every option. **Discard all** records that you chose nothing and closes the set, on other machines too when it is shared. VS Code then asks the coordinator for new options or to end the planning. A closed Yammy run needs no follow-up. To reopen a discarded set, run `gusta choices clear` with the revision from `gusta choices list --archived`.

## How GUSTA remembers choices

You can give a short reason when saving. The latest 12 selections and reasons stay in the clone’s Git common directory under `gusta/v1/CHOICES.md`. Linked worktrees share the file. Sketch, prototype and Yammy sessions can use those examples. Run `gusta taste show` to inspect them or `gusta taste show --defaults` to see only the product purpose and confirmed principles.

A reusable principle can enter `spec/TASTE.md` with a short rationale. If you say “just because”, the agent can suggest a project-only hypothesis. When a later choice appears to fit, it asks whether the reason was the same. Only an explicit yes promotes the hypothesis. Run `gusta taste guide` for the agent workflow.

Explicit requests and SSOT guide each task. For open decisions, GUSTA applies project principles first, then machine-wide ones. Once a GUSTA landing includes a locally confirmed principle, only its key and general rule go into the global `TASTE.md` next to SETTINGS. To remove a principle, run `gusta taste forget <area/key>` in the project or add `--global` for the machine copy.

## Use another machine

Save sketches with `gusta vibe sketch save`, publish comparisons with `gusta vibe ab publish`, and close Yammy with `gusta vibe yammy close`. With a Git remote and work sharing enabled, open the same repository on the other machine. GUSTA reads reviewed candidate commits, saved planning documents and comparison records directly from Git. It shares only choice identifiers and fingerprints in `refs/gusta/choices/`. A stale view cannot overwrite a newer selection. An offline view is for reading cached work. With sharing disabled, selections stay in this clone.

Closing an earlier Yammy run opens a browser gallery when reviewed candidates are available. Copy `gallery.url` from the result, or run `gusta choices serve` to reopen it. The URL is private. On a remote host use VS Code’s port forwarding or SSH local forwarding. The gallery runs on loopback, uses the project’s saved data and stops after 30 minutes of inactivity. No preview site, server address, machine path or generated HTML is committed. Stop it early with `gusta choices stop`. You can always regenerate it on another machine.

## Command line

`gusta choices list --json` shows group IDs, revisions, available option IDs, saved selections and any prepared branch on this machine. Add `--archived` to include archived and discarded sets. Use the revision from the view you inspected. Select multiple options by repeating `--option`.

```sh
gusta choices select <group> --revision <revision> --option <id> [--why <reason>]
gusta choices prepare <group> --revision <new-revision>
gusta choices clear <group> --revision <revision>
gusta choices dismiss <group> --revision <revision>
gusta choices discard <group> --revision <revision>
```

The coordinator uses the selected IDs when you ask it to continue. During review, compare the prepared changes with the project’s verification policy. Only the standard integration gate can complete a landing. After a verified landing, the integration command cleans up the selected Yammy copies already on the destination when `prune-branches` is enabled. Retry with `gusta choices finish <group> --revision <revision>` after a delayed push. Cleanup cannot remove local worktrees on another machine. Unselected candidates, other people’s branches and modified worktrees are preserved.
