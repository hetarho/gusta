# Build the report

## goal
Write `out/report.txt` from the input {{task.prepare}} prepared.

## acceptance
- [ ] `out/report.txt` exists and starts with the label. Method: deterministic check at the task stage.

## impl notes
- Kit {{kit.name}}@{{kit.version}}; rows come from `{{kit.files}}/data/table.json`.

## result
