// The page reads without this file. Everything here adds the curating, the movement, the light and the sound.

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
const mouse = matchMedia('(hover: hover) and (pointer: fine)').matches
const root = document.documentElement
root.classList.add('js')
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const store = {
  get(key) {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value)
    } catch {}
  },
}

// Copy buttons stay hidden where the clipboard is unavailable.
for (const button of document.querySelectorAll('[data-copy]')) {
  if (!navigator.clipboard) continue
  const label = button.textContent
  button.hidden = false
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy)
    } catch {
      return
    }
    button.textContent = button.dataset.copied
    button.classList.add('stamped')
    setTimeout(() => {
      button.textContent = label
      button.classList.remove('stamped')
    }, 1600)
  })
}

// An explicit language choice is remembered, so the root page stops redirecting (lang.js).
for (const link of document.querySelectorAll('[data-lang]')) {
  link.addEventListener('click', () => store.set('gusta-lang', link.dataset.lang))
}

// Dust in the lamplight, and a burst of gold where something is chosen. The music sets how fast the dust drifts.
const air = (() => {
  const canvas = document.querySelector('.dust')
  const pen = canvas && !calm ? canvas.getContext('2d') : null
  if (!pen) return { burst() {}, tempo() {} }

  const motes = []
  const sparks = []
  let width = 0
  let height = 0
  let lookX = 0.5
  let lookY = 0.5
  let pace = 1
  let last = performance.now()
  let frame = 0

  const resize = () => {
    const ratio = Math.min(devicePixelRatio || 1, 2)
    width = innerWidth
    height = innerHeight
    canvas.width = width * ratio
    canvas.height = height * ratio
    pen.setTransform(ratio, 0, 0, ratio, 0, 0)
  }

  for (let i = Math.round(clamp(innerWidth / 20, 24, 72)); i > 0; i--) {
    motes.push({
      x: Math.random(),
      y: Math.random(),
      depth: 0.3 + Math.random() * 0.7,
      size: 0.5 + Math.random() * 1.2,
      driftX: (Math.random() - 0.5) * 0.000012,
      driftY: -(0.000004 + Math.random() * 0.000016),
      phase: Math.random() * 6.283,
    })
  }

  const draw = (now) => {
    const passed = Math.min(now - last, 50)
    last = now
    pen.clearRect(0, 0, width, height)
    for (const mote of motes) {
      mote.x = (mote.x + mote.driftX * passed * pace + 1) % 1
      mote.y = (mote.y + mote.driftY * passed * pace + 1) % 1
      mote.phase += passed * 0.0011 * pace
      const alpha = (0.1 + 0.22 * (0.5 + 0.5 * Math.sin(mote.phase))) * mote.depth
      pen.fillStyle = `rgb(255 233 184 / ${alpha})`
      pen.beginPath()
      pen.arc(mote.x * width - (lookX - 0.5) * 36 * mote.depth, mote.y * height - (lookY - 0.5) * 24 * mote.depth, mote.size * mote.depth, 0, 6.283)
      pen.fill()
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const spark = sparks[i]
      spark.life -= passed / 900
      if (spark.life <= 0) {
        sparks.splice(i, 1)
        continue
      }
      spark.x += spark.speedX * passed
      spark.y += spark.speedY * passed
      spark.speedY += 0.00035 * passed
      pen.fillStyle = `rgb(255 236 190 / ${spark.life})`
      pen.beginPath()
      pen.arc(spark.x, spark.y, spark.size * spark.life, 0, 6.283)
      pen.fill()
    }
    frame = requestAnimationFrame(draw)
  }

  addEventListener('resize', resize)
  addEventListener(
    'pointermove',
    (event) => {
      lookX = event.clientX / width
      lookY = event.clientY / height
    },
    { passive: true },
  )
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame)
    if (document.hidden) return
    last = performance.now()
    frame = requestAnimationFrame(draw)
  })
  resize()
  frame = requestAnimationFrame(draw)

  return {
    burst(x, y, count = 20) {
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * 6.283
        const speed = 0.05 + Math.random() * 0.2
        sparks.push({ x, y, speedX: Math.cos(angle) * speed, speedY: Math.sin(angle) * speed - 0.07, size: 1 + Math.random() * 1.8, life: 1 })
      }
    },
    tempo(value) {
      pace = value
    },
  }
})()

// The music of the show. notes: [semitones above the base (or a chord), beats]. steps: the note each place on the wall sounds.
const musics = {
  serenade: { wave: 'sine', base: 220, beat: 0.36, ring: 2.4, drift: 0.6, notes: [[0, 1], [7, 1], [12, 1], [15, 1], [14, 1], [12, 1], [7, 2]], steps: [0, 7, 12, 15, 19] },
  waltz: {
    wave: 'triangle',
    base: 293.66,
    beat: 0.24,
    ring: 1.7,
    drift: 1.4,
    notes: [[0, 1], [[4, 7], 1], [[4, 7], 1], [-1, 1], [[2, 7], 1], [[2, 7], 1], [0, 1], [4, 1], [7, 1], [[0, 4, 12], 3]],
    steps: [0, 4, 7, 9, 12],
  },
  fanfare: { wave: 'sawtooth', base: 233.08, beat: 0.2, ring: 1.1, cut: 1500, drift: 2.6, notes: [[0, 1.5], [0, 0.5], [4, 1], [7, 1], [[0, 7, 12], 3]], steps: [0, 4, 7, 12, 16] },
}
const loudness = { sine: 0.2, triangle: 0.16, sawtooth: 0.07 }
const Synth = window.AudioContext || window.webkitAudioContext
let audio
let voice
let busy = 0
let soundOn = store.get('gusta-sound') !== 'off'

// Plays the whole phrase, or just the notes given, when sound is on. Returns the length in seconds.
function play(name, notes) {
  const music = musics[name]
  if (!music) return 0
  const phrase = notes || music.notes
  const length = phrase.reduce((sum, [, beats]) => sum + beats, 0) * music.beat
  if (!soundOn || !Synth) return length
  audio ||= new Synth()
  if (audio.state === 'suspended') audio.resume()
  const now = audio.currentTime
  if (notes) {
    // A single note never talks over the phrase.
    if (now < busy) return length
  } else {
    if (voice) voice.gain.setTargetAtTime(0, now, 0.04)
    busy = now + length
  }

  const out = audio.createGain()
  const tone = audio.createBiquadFilter()
  const echo = audio.createDelay(1)
  const feedback = audio.createGain()
  out.gain.value = loudness[music.wave]
  tone.type = 'lowpass'
  tone.frequency.value = music.cut || 3200
  echo.delayTime.value = 0.27
  feedback.gain.value = 0.3
  out.connect(tone)
  tone.connect(audio.destination)
  tone.connect(echo)
  echo.connect(feedback)
  feedback.connect(echo)
  echo.connect(audio.destination)

  let at = now + 0.04
  for (const [pitch, beats] of phrase) {
    const span = beats * music.beat
    const pitches = [].concat(pitch)
    for (const semitones of pitches) {
      const wave = audio.createOscillator()
      const shape = audio.createGain()
      const end = at + span * music.ring
      wave.type = music.wave
      wave.frequency.value = music.base * 2 ** (semitones / 12)
      shape.gain.setValueAtTime(0.0001, at)
      shape.gain.exponentialRampToValueAtTime(1 / pitches.length, at + 0.02)
      shape.gain.exponentialRampToValueAtTime(0.0001, end)
      wave.connect(shape)
      shape.connect(out)
      wave.start(at)
      wave.stop(end + 0.05)
    }
    at += span
  }
  if (!notes) voice = out
  setTimeout(() => {
    tone.disconnect()
    echo.disconnect()
    feedback.disconnect()
  }, (length + 5) * 1000)
  return length
}

const ping = (name, place) => (musics[name] ? play(name, [[musics[name].steps[place % musics[name].steps.length], 1.6]]) : 0)

for (const button of document.querySelectorAll('.sound')) {
  if (!Synth) continue
  const show = () => {
    button.setAttribute('aria-pressed', String(soundOn))
    button.textContent = soundOn ? button.dataset.on : button.dataset.off
  }
  button.hidden = false
  show()
  button.addEventListener('click', () => {
    soundOn = !soundOn
    store.set('gusta-sound', soundOn ? 'on' : 'off')
    if (!soundOn && voice) voice.gain.setTargetAtTime(0, audio.currentTime, 0.04)
    show()
  })
}

// Curating a show: the concept (wallpaper and music), the content (which works), then the order (where each hangs).
const curate = document.querySelector('.curate')
if (curate) {
  const most = 5
  const ease = 'cubic-bezier(0.2, 0.7, 0.2, 1)'
  const band = curate.querySelector('.band')
  const wall = curate.querySelector('.wall')
  const pile = wall.querySelector('.pile')
  const papers = curate.querySelector('.wallpapers')
  const tunes = curate.querySelector('.musics')
  const storage = curate.querySelector('.storage')
  const full = curate.querySelector('[data-full]')
  const route = curate.querySelector('.route')
  const gallery = document.querySelector('.gallery')
  const tint = document.querySelector('meta[name="theme-color"]')
  const works = new Map()
  for (const box of storage.querySelectorAll('input')) {
    const label = box.nextElementSibling
    works.set(box.id, { box, label, title: box.dataset.title, wide: box.dataset.ratio === 'wide', src: label.querySelector('img').src.replace(/t\.webp$/, '.webp'), item: null })
  }

  let paper = null
  let tune = null
  let stacked = [] // chosen, not hung yet (bottom of the stack first)
  let hung = [] // on the wall, in viewing order
  let drag = null
  let stage = ''
  let touched = null
  let ringing = 0

  // The wall is a drawer under the status line. Only the visitor folds it; it starts folded where the window is too short for both it and the page.
  const handle = band.querySelector('.pull')
  let folded = false
  let asked = false // the visitor has used the pull: from then on the wall never opens by itself
  let sliding = 0
  const slide = (open, quick) => {
    if (open !== folded) return
    folded = !open
    band.classList.toggle('closed', folded)
    handle.setAttribute('aria-expanded', String(open))
    handle.textContent = open ? handle.dataset.fold : handle.dataset.open
    clearTimeout(sliding)
    if (calm || quick) return
    band.classList.add('moving')
    sliding = setTimeout(() => band.classList.remove('moving'), 480)
  }
  const nudge = () => {
    if (!folded || calm) return
    handle.classList.remove('nudge')
    void handle.offsetWidth
    handle.classList.add('nudge')
  }
  handle.hidden = false
  handle.addEventListener('click', () => {
    asked = true
    slide(folded)
  })
  band.addEventListener('click', (event) => {
    if (!folded || event.target.closest('a, button')) return
    asked = true
    slide(true)
  })
  if (innerHeight < 520) slide(false, true)

  // A framed work: one to carry about, or a still one for the finished show.
  const picture = (id, still) => {
    const work = works.get(id)
    const item = document.createElement('div')
    const figure = document.createElement('figure')
    const canvas = document.createElement('div')
    const image = document.createElement('img')
    const tag = document.createElement('p')
    item.className = `work ${work.wide ? 'wide' : 'square'}`
    figure.className = 'frame'
    canvas.className = 'canvas'
    image.src = work.src
    image.alt = still ? work.title : ''
    image.width = work.wide ? 1040 : 780
    image.height = 780
    image.draggable = false
    tag.className = 'tag'
    tag.append(document.createElement('b'), document.createElement('span'))
    tag.lastChild.textContent = work.title
    canvas.append(image)
    figure.append(canvas)
    item.append(figure, tag)
    if (still) {
      item.setAttribute('role', 'listitem')
    } else {
      item.dataset.id = id
      item.tabIndex = 0
      item.setAttribute('role', 'button')
    }
    return item
  }

  // Where something is on screen right now, and where a hung work rests in the layout whatever is animating.
  const seen = (element) => {
    const box = (element.querySelector('.frame') || element).getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, h: (element.querySelector('.frame') || element).offsetHeight || box.height }
  }
  const rest = (item) => {
    const base = wall.getBoundingClientRect()
    const figure = item.querySelector('.frame')
    return { x: base.left + item.offsetLeft + item.offsetWidth / 2, y: base.top + item.offsetTop + figure.offsetHeight / 2, h: figure.offsetHeight }
  }

  const where = () => {
    if (!paper) return 'wallpaper'
    if (!tune) return 'music'
    if (!(stacked.length + hung.length)) return 'content'
    return stacked.length || drag?.pulled ? 'order' : 'done'
  }

  const fill = (element, key, values) => {
    element.textContent = element.dataset[key].replace(/\{(\w)\}/g, (_, name) => values[name])
  }
  const write = (selector, text) => {
    for (const element of document.querySelectorAll(selector)) element.textContent = text
  }

  const celebrate = () => {
    for (const id of folded ? [] : hung) {
      const at = seen(works.get(id).item)
      air.burst(at.x, at.y - at.h / 2, 16)
    }
    ring(play(tune))
  }

  const ring = (length) => {
    tunes.classList.add('playing')
    clearTimeout(ringing)
    ringing = setTimeout(() => tunes.classList.remove('playing'), (length + 1) * 1000)
  }

  // Puts the page in step with the state. Works glide from where they were (from: where a newly chosen one comes from).
  const sync = (from) => {
    const before = new Map()
    const focused = document.activeElement?.closest?.('.wall .work')
    for (const [id, work] of works) {
      if (work.item) before.set(id, { ...seen(work.item), tilt: getComputedStyle(work.item).rotate })
    }

    for (const [id, work] of works) {
      if (!work.item || stacked.includes(id) || hung.includes(id)) continue
      work.item.remove()
      work.item = null
    }
    stacked.forEach((id, index) => {
      const work = works.get(id)
      work.item ||= picture(id)
      if (pile.children[index] !== work.item) pile.insertBefore(work.item, pile.children[index] || null)
      work.item.setAttribute('aria-label', `${work.title}. ${wall.dataset.stacked}`)
    })
    hung.forEach((id, index) => {
      const work = works.get(id)
      work.item ||= picture(id)
      const next = wall.children[index + 1]
      if (next !== work.item) wall.insertBefore(work.item, next || null)
      work.item.querySelector('.tag b').textContent = index + 1
      work.item.setAttribute('aria-label', `${index + 1}. ${work.title}. ${wall.dataset.hung}`)
    })
    if (focused?.isConnected) focused.focus({ preventScroll: true })

    if (!calm && !folded) {
      for (const [id, work] of works) {
        if (!work.item || work.item.classList.contains('slot')) continue
        const was = before.get(id) || from?.get(id)
        if (!was) continue
        for (const running of work.item.getAnimations()) running.cancel()
        const now = seen(work.item)
        const tilt = getComputedStyle(work.item).rotate
        const moveX = was.x - now.x
        const moveY = was.y - now.y
        const size = was.h / now.h
        if (Math.abs(moveX) < 1 && Math.abs(moveY) < 1 && Math.abs(size - 1) < 0.02 && (was.tilt || tilt) === tilt) continue
        work.item.animate(
          [
            { transform: `translate(${moveX}px, ${moveY}px) scale(${size})`, rotate: was.tilt || tilt },
            { transform: 'none', rotate: tilt },
          ],
          { duration: 520, easing: ease },
        )
      }
    }

    const total = stacked.length + hung.length
    const ready = Boolean(paper && tune)
    for (const [id, work] of works) {
      const chosen = stacked.includes(id) || hung.includes(id)
      const place = hung.indexOf(id)
      work.box.checked = chosen
      work.box.disabled = !ready || (!chosen && total >= most)
      if (place >= 0) work.label.dataset.n = place + 1
      else delete work.label.dataset.n
    }
    full.hidden = total < most

    const wallName = papers.querySelector('input:checked')?.dataset.title || ''
    const title = ready ? `${wallName} ${tunes.querySelector('input:checked').dataset.title}` : ''
    const titles = hung.map((id) => works.get(id).title)
    write('[data-wall-name]', wallName)
    write('[data-title]', title)
    write('[data-count]', hung.length)
    write('[data-left]', stacked.length)
    write('[data-route]', titles.join(' → '))
    route.replaceChildren(
      ...titles.map((text) => {
        const stop = document.createElement('li')
        stop.textContent = text
        return stop
      }),
    )
    route.hidden = !titles.length

    const now = where()
    for (const piece of document.querySelectorAll('[data-when]')) piece.hidden = !piece.dataset.when.split(' ').includes(now)
    const ordered = total > 0 && now === 'done'
    for (const [name, ok] of [['concept', ready], ['content', total > 0], ['order', ordered]]) document.querySelector(`[data-check="${name}"]`)?.classList.toggle('ok', ok)
    for (const line of document.querySelectorAll('[data-concept]')) line.textContent = ready ? title : line.dataset.none
    for (const line of document.querySelectorAll('[data-content]')) total ? fill(line, 'some', { n: total }) : (line.textContent = line.dataset.none)
    for (const line of document.querySelectorAll('[data-order]')) hung.length ? fill(line, 'some', { n: total, k: hung.length }) : (line.textContent = line.dataset.none)
    if (gallery && now === 'done') {
      gallery.replaceChildren(
        ...hung.map((id, index) => {
          const item = picture(id, true)
          item.querySelector('.tag b').textContent = index + 1
          return item
        }),
      )
    }

    band.classList.toggle('done', now === 'done')
    const opened = now === 'done' && stage && stage !== 'done'
    stage = now
    if (opened) celebrate()
  }

  // The concept dresses the whole museum. A new wallpaper spreads from where it was chosen.
  const dress = () => {
    if (paper) root.dataset.wall = paper
    else delete root.dataset.wall
    if (tune) root.dataset.music = tune
    else delete root.dataset.music
    if (tint) tint.content = getComputedStyle(root).getPropertyValue('--wall-deep').trim()
    air.tempo(tune ? musics[tune].drift : 1)
  }
  const repaint = (change, from) => {
    if (calm || !document.startViewTransition) return change()
    const sweep = document.startViewTransition(change)
    sweep.ready.then(
      () => {
        const reach = Math.hypot(Math.max(from.x, innerWidth - from.x), Math.max(from.y, innerHeight - from.y))
        root.animate(
          { clipPath: [`circle(0px at ${from.x}px ${from.y}px)`, `circle(${reach}px at ${from.x}px ${from.y}px)`] },
          { duration: 950, easing: ease, pseudoElement: '::view-transition-new(root)' },
        )
      },
      () => {},
    )
  }
  const origin = (event) => {
    if (touched && event.timeStamp - touched.at < 1200) return touched
    const box = (event.target.nextElementSibling || event.target).getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  }
  curate.addEventListener('pointerdown', (event) => (touched = { x: event.clientX, y: event.clientY, at: event.timeStamp }), true)

  // I. Concept
  papers.addEventListener('change', (event) => {
    const from = origin(event)
    paper = event.target.value
    repaint(() => {
      dress()
      sync()
    }, from)
    air.burst(from.x, from.y, 34)
    if (tune) ring(play(tune))
  })
  tunes.addEventListener('change', (event) => {
    tune = event.target.value
    dress()
    sync()
    ring(play(tune))
  })

  // II. Content: a chosen work flies from storage onto the stack.
  storage.addEventListener('change', (event) => {
    const box = event.target
    if (!box.checked) {
      stacked = stacked.filter((id) => id !== box.id)
      hung = hung.filter((id) => id !== box.id)
      sync()
      return
    }
    if (!paper || !tune || stacked.length + hung.length >= most) {
      box.checked = false
      return
    }
    const from = seen(box.nextElementSibling)
    stacked.push(box.id)
    air.burst(from.x, from.y)
    sync(new Map([[box.id, from]]))
    nudge()
  })

  // III. Order: take a work off the stack and carry it to its place. Hung works can be carried along the wall.
  const hang = (id, place) => {
    stacked = stacked.filter((other) => other !== id)
    hung = hung.filter((other) => other !== id)
    hung.splice(place, 0, id)
  }
  const settle = (item) => {
    if (!item.isConnected) return
    const at = seen(item)
    item.classList.remove('swing')
    void item.offsetWidth
    if (!calm) item.classList.add('swing')
    air.burst(at.x, at.y - at.h / 2, 14)
    ping(tune, hung.indexOf(item.dataset.id))
  }
  // A tap, or Enter, hangs the work at the end of the row.
  const pull = (id) => {
    hang(id, hung.length)
    sync()
    const item = works.get(id).item
    setTimeout(() => settle(item), calm ? 0 : 520)
  }
  // The place a carried work would take: in the row nearest the pointer, after every work to its left.
  const spot = (x, y) => {
    const others = hung.filter((id) => id !== drag.id).map((id) => rest(works.get(id).item))
    if (!others.length) return 0
    let row = others[0]
    for (const other of others) {
      if (Math.abs(other.y - y) < Math.abs(row.y - y)) row = other
    }
    let place = -1
    others.forEach((other, index) => {
      if (Math.abs(other.y - row.y) > other.h / 2) return
      if (place < 0) place = index
      if (other.x < x) place = index + 1
    })
    return place
  }
  const carry = (event) => {
    drag.ghost.style.setProperty('--x', `${event.clientX - drag.hold.x}px`)
    drag.ghost.style.setProperty('--y', `${event.clientY - drag.hold.y}px`)
    const place = spot(event.clientX, event.clientY)
    if (hung.indexOf(drag.id) === place) return
    hang(drag.id, place)
    sync()
  }
  const lift = (event) => {
    const { item, id } = drag
    const from = seen(item)
    const ghost = document.createElement('div')
    ghost.className = 'ghost'
    ghost.append(item.querySelector('.frame').cloneNode(true))
    ghost.style.setProperty('--r', getComputedStyle(item).rotate.replace('none', '0deg'))
    document.body.append(ghost)
    Object.assign(drag, { ghost, live: true, pulled: stacked.includes(id), hold: { x: drag.x - from.x, y: drag.y - from.y } })
    root.classList.add('carrying')
    item.classList.add('slot')
    carry(event)
    requestAnimationFrame(() => ghost.style.setProperty('--r', '0deg'))
  }

  wall.addEventListener('pointerdown', (event) => {
    const item = event.target.closest('.work')
    if (!item || drag || event.button > 0) return
    drag = { item, id: item.dataset.id, pointer: event.pointerId, x: event.clientX, y: event.clientY, live: false, pulled: false }
    wall.setPointerCapture(event.pointerId)
  })
  wall.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointer) return
    if (drag.live) carry(event)
    else if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 6) lift(event)
  })
  const release = (event) => {
    if (!drag || event.pointerId !== drag.pointer) return
    const { item, id, ghost, live } = drag
    if (!live) {
      drag = null
      if (event.type === 'pointerup' && stacked.includes(id)) pull(id)
      return
    }
    drag.pointer = null
    root.classList.remove('carrying')
    const land = () => {
      ghost.remove()
      item.classList.remove('slot')
      drag = null
      sync()
      settle(item)
    }
    if (calm) return land()
    const to = rest(item)
    ghost
      .animate({ translate: [getComputedStyle(ghost).translate, `calc(${to.x}px - 50%) calc(${to.y}px - 50%)`], scale: [1.07, 1] }, { duration: 240, easing: ease })
      .finished.then(land, land)
  }
  wall.addEventListener('pointerup', release)
  wall.addEventListener('pointercancel', release)
  wall.addEventListener('contextmenu', (event) => {
    if (event.pointerType !== 'mouse') event.preventDefault()
  })
  wall.addEventListener('keydown', (event) => {
    const item = event.target.closest('.work')
    if (!item || drag) return
    const id = item.dataset.id
    if (stacked.includes(id)) {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      pull(id)
      return
    }
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
    const place = hung.indexOf(id) + (step || 0)
    if (!step || place < 0 || place >= hung.length) return
    event.preventDefault()
    hang(id, place)
    sync()
    ping(tune, place)
  })

  document.querySelector('[data-again]')?.addEventListener('click', (event) => {
    const box = event.target.getBoundingClientRect()
    for (const input of curate.querySelectorAll('input')) input.checked = false
    paper = null
    tune = null
    stacked = []
    hung = []
    repaint(() => {
      dress()
      sync()
    }, { x: box.left + box.width / 2, y: box.top + box.height / 2 })
    document.getElementById('concept')?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth' })
  })

  // Whatever a reload restored in the form: the concept, and the chosen works back on the stack.
  paper = papers.querySelector('input:checked')?.value || null
  tune = tunes.querySelector('input:checked')?.value || null
  if (paper && tune) stacked = [...works.keys()].filter((id) => works.get(id).box.checked).slice(0, most)
  dress()
  sync()

  if ('IntersectionObserver' in window) {
    // The stack spreads out when you reach the step that orders it. The other halls are fetched once the concept is near.
    let fetched = false
    const steps = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          band.classList.toggle('arranging', entry.target.id === 'order')
          // Ordering needs the wall, so a wall that started folded opens here.
          if (entry.target.id === 'order' && stacked.length && !asked) slide(true)
          const first = document.querySelector('link[rel="preload"][as="image"]')
          if (fetched || !first) continue
          fetched = true
          for (const name of ['midnight', 'forest', 'ebony']) new Image().src = first.href.replace('hero.webp', `hero-${name}.webp`)
        }
      },
      { rootMargin: '-45% 0px -50% 0px' },
    )
    for (const act of curate.querySelectorAll('.act')) steps.observe(act)
  }
}

// With a mouse: the entrance lamp follows the pointer and the gold leaf catches the light.
if (mouse && !calm) {
  const hero = document.querySelector('.hero')
  hero?.addEventListener('pointermove', (event) => {
    const box = hero.getBoundingClientRect()
    hero.classList.add('hand')
    hero.style.setProperty('--mx', `${(((event.clientX - box.left) / box.width) * 100).toFixed(1)}%`)
    hero.style.setProperty('--my', `${(((event.clientY - box.top) / box.height) * 100).toFixed(1)}%`)
  })

  addEventListener(
    'pointermove',
    (event) => root.style.setProperty('--sheen', `${(100 - (event.clientX / innerWidth) * 100).toFixed(1)}%`),
    { passive: true },
  )
}

// Scrolling: the top bar settles, and a gold line shows how far you have read.
const bar = document.querySelector('.top')
let queued = false
const measure = () => {
  queued = false
  const depth = root.scrollHeight - innerHeight
  bar.classList.toggle('scrolled', scrollY > 24)
  bar.style.setProperty('--read', depth > 0 ? clamp(scrollY / depth, 0, 1).toFixed(4) : '0')
}
const schedule = () => {
  if (queued) return
  queued = true
  requestAnimationFrame(measure)
}
addEventListener('scroll', schedule, { passive: true })
addEventListener('resize', schedule)
measure()

if ('IntersectionObserver' in window) {
  // What is still below the fold waits out of sight and arrives when you reach it.
  if (!calm) {
    const arrive = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          entry.target.classList.remove('pre')
          arrive.unobserve(entry.target)
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    )
    for (const piece of document.querySelectorAll('[data-reveal]')) {
      if (piece.getBoundingClientRect().top < innerHeight * 0.9) continue
      piece.classList.add('pre')
      arrive.observe(piece)
    }
  }

  // The menu marks the room you are in.
  const links = new Map()
  for (const link of document.querySelectorAll('.nav .sections a')) links.set(link.hash.slice(1), link)
  const here = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        for (const [id, link] of links) {
          if (id === entry.target.id) link.setAttribute('aria-current', 'true')
          else link.removeAttribute('aria-current')
        }
      }
    },
    { rootMargin: '-45% 0px -50% 0px' },
  )
  for (const id of links.keys()) {
    const room = document.getElementById(id)
    if (room) here.observe(room)
  }
}
