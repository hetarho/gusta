// Which tool an automatic conversation runs on next (ARCH-52). Pure: the caller hands in the stored figures.

// Paces are in percent a day, the five-hour share in percent used.
export const ORCHESTRATOR_PACE = Object.freeze({ short: 7, enough: 10, times: 2, fiveHourFull: 90 })

// A missing share is never full.
const fiveHourFull = (share) => share !== null && share >= ORCHESTRATOR_PACE.fiveHourFull
const rank = ({ pace }) => pace ?? -Infinity
// The highest pace first, then those without one. Equal ones keep their order.
const byPace = (a, b) => Number(rank(b) > rank(a)) - Number(rank(a) > rank(b))

// The account a tool runs on, of { label, limited, past, pace, fiveHour } in the order of registration. null when a
// limit holds every one.
export function accountToUse(accounts) {
  return accounts.filter((account) => !account.limited)
    .sort((a, b) => Number(a.past) - Number(b.past) || Number(fiveHourFull(a.fiveHour)) - Number(fiveHourFull(b.fiveHour)) || byPace(a, b))[0] ?? null
}

// standing: 2 an account under the switch rule, 1 only accounts past it, 0 none can run. The figures are those of the
// account to use.
function stateOf({ tool, accounts }) {
  const account = accountToUse(accounts)
  const pace = account?.pace ?? null, fiveHour = account?.fiveHour ?? null
  return { tool, standing: !account ? 0 : account.past ? 1 : 2, pace, fiveHour, short: (pace !== null && pace < ORCHESTRATOR_PACE.short) || fiveHourFull(fiveHour) }
}

const enough = ({ pace, fiveHour }) => (pace === null || pace >= ORCHESTRATOR_PACE.enough) && !fiveHourFull(fiveHour)

// `tools` is [{ tool, accounts }] in the order of the policy, `base` among them; `current` is the tool the conversation
// moved to, or null. Returns a tool name.
export function orchestratorTool({ base, current = null, tools }) {
  const states = tools.map(stateOf)
  const top = Math.max(...states.map((state) => state.standing))
  const home = states.find((state) => state.tool === base)
  // A tool that another one stands above counts as not moved to.
  const moved = states.find((state) => state.tool === current && state !== home && state.standing === top)
  if (top === 0) return moved?.tool ?? base
  if (moved) {
    if (home.standing === top && enough(home)) return base
    if (!moved.short) return moved.tool
  }
  const best = states.filter((state) => state.standing === top)
  // A limit and the switch rule come before the pace.
  if (home.standing < top) return best.sort((a, b) => Number(a.short) - Number(b.short) || byPace(a, b))[0].tool
  if (!home.short || home.pace === null) return base
  const roomier = best.filter((state) => !state.short && state.pace !== null && state.pace >= ORCHESTRATOR_PACE.times * home.pace)
  return roomier.sort(byPace)[0]?.tool ?? base
}
