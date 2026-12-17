'use strict'

// Capture only the static page. Project content and model replies remain
// untouched, and changing language never disposes the live conversation.
const t = (english, korean) => document.documentElement.lang === 'ko' ? korean : english
const labels = []
for (const [property, attribute] of [['textContent', 'data-ko'], ['title', 'data-ko-title'], ['ariaLabel', 'data-ko-label']]) {
  for (const node of document.querySelectorAll('[' + attribute + ']')) {
    labels.push({ node, property, english: node[property], korean: node.getAttribute(attribute) })
  }
}

function localize(language) {
  document.documentElement.lang = language === 'ko' ? 'ko' : 'en'
  document.querySelector('#language').value = document.documentElement.lang
  for (const { node, property, english, korean } of labels) node[property] = t(english, korean)
}
