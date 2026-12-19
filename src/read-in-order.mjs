// Bound open files and surface the first error in input order even when
// several reads fail. Never use this for installation writes.
export async function readInOrder(items, read, concurrency = 16) {
  const results = new Array(items.length)
  let next = 0, stop = items.length, failure
  async function worker() {
    while (next < stop) {
      const index = next++
      try {
        results[index] = await read(items[index], index)
      } catch (error) {
        // Earlier reads may still fail. Finish those, without starting new work.
        if (index < stop) { stop = index; failure = error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, worker))
  if (stop < items.length) throw failure
  return results
}
