// CLI views for the starting conversation. Leave the host's status and execution plan untouched.
export function compactStatus(status) {
  const { remaining, runnable, implementation, counts, ...rest } = status
  if (!remaining || !implementation || !runnable) return status
  // A broken or duplicate row belongs in the original repair diagnostics. Collapsing
  // eligibility by ID could otherwise mark two different rows as runnable.
  const columns = ['id', 'title', 'dep', 'st']
  if (remaining.some(task => columns.some(key => typeof task[key] !== 'string')) ||
      new Set(remaining.map(task => task.id)).size !== remaining.length) return status
  const ready = new Set(runnable)
  const hasRun = remaining.some(task => task.run !== undefined)
  const rows = remaining.map(({ id, title, dep, st, run }) => [id, title, dep, st, ready.has(id), ...(hasRun ? [run ?? null] : [])])
  const { todo, ...other } = implementation
  return { ...rest, counts: { ...counts, runnable: runnable.length, todo: todo.length },
    remaining: { columns: [...columns, 'runnable', ...(hasRun ? ['run'] : [])], rows }, implementation: other }
}

export function compactPlan(plan) {
  if (!plan.routing) return plan
  const routing = []
  let previous
  for (const { task, ...route } of plan.routing) {
    // Include recommendations, skipped options and their reasons. Only consecutive
    // identical routes can share a list without changing the order of tasks.
    const key = JSON.stringify(route)
    if (key === previous) routing.at(-1).tasks.push(task)
    else routing.push({ tasks: [task], ...route })
    previous = key
  }
  // These host paths are all below directory. Keep notification delivery facts and
  // the exact launch command; the default preview still lists each file.
  const { stopFile, manifest, notification, ...rest } = plan
  const { directory, terminalEvent, ...delivery } = notification
  return { ...rest, notification: delivery, routing }
}
