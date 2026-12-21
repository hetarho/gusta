# Read this toolkit as the session that will implement it
You have one folder: a toolkit package. You know nothing else about where it came from. The package format is what `npx @haeram/gusta toolkit manifest` prints.

Read `toolkit.json`, then each task template in dependency order (`dep`; listing order when `serial`), with the files under `files/` it points to. For each task, be the session that receives only that task, in a project the kit was installed into with the answers of `verify.answers`: it sees the project as the earlier tasks left it, and their `result`. What the project had before the kit counts as given only where the package says so — its stated premise, an intake question, the sample project.

Report only what would stop or misdirect that session, each with the `file:line` of the package file as it is:
1. missing input — something the task reads, calls or needs that no earlier task, intake answer, file under `files/` or stated premise provides;
2. contradiction — two places of the package that cannot both be followed (name both);
3. cannot follow — an instruction or acceptance check that cannot be carried out or decided as written (no command, no threshold, nothing to observe), or a rule open to two readings on which a check or a later task depends.

Mark a finding that arises only under another answer or another shape of project as conditional, and say which.

If nothing blocks, say so in the first line. Then, separately and in at most ten lines with `file:line`, minor notes. Do not rewrite the package and do not judge its design.
