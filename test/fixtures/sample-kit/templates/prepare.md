# Prepare {{kit.name}} inputs

## goal
Create `out/input.json` holding the label `{{intake.label}}` and the mode `{{intake.mode}}`, following `{{kit.files}}/guide.md`.

## acceptance
- [ ] `out/input.json` holds the label and the mode. Method: deterministic check at the task stage.

## impl notes
- The metered service key is the environment variable `{{secret.api.env}}`: read it there, never print or store its value.

## result
