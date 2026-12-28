export class SkillPackageError extends Error {
  constructor(message, details = []) {
    super(message)
    this.name = 'SkillPackageError'
    this.details = details
  }
}

// `check` is the answer the entry (bin/gusta.mjs) got on who may run project code here: {refused: null}, or {refused: why}.
// A command that runs a project's code, or Git in its folder, asks for it before it reads anything (ARCH-18, ARCH-43).
export function permitted(check) {
  if (check?.refused !== null) throw new SkillPackageError(check?.refused || 'Nobody asked who may run project code on this machine, so nothing runs.')
}
