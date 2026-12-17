// This preference belongs to the person using VS Code, even over SSH.
function displayLanguage(storage) {
  const key = 'gusta.displayLanguage'
  let value = storage?.get(key) === 'ko' ? 'ko' : 'en'
  return {
    get value() { return value },
    t: (english, korean) => value === 'ko' ? korean : english,
    async set(next) {
      if (!['en', 'ko'].includes(next) || value === next) return false
      await storage?.update(key, next)
      value = next
      return true
    },
  }
}

module.exports = { displayLanguage }
