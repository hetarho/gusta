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

// An explicit language choice is remembered, so the root page stops redirecting (lang.js).
for (const link of document.querySelectorAll('[data-lang]')) {
  link.addEventListener('click', () => store.set('gusta-lang', link.dataset.lang))
}

// The ceiling of the entrance hall: a few thousand still points of light over the photograph, in its perspective. Nothing twinkles: they move only when you do.
const hero = document.querySelector('.hero')
// The lettering sinks and fades as you walk past it.
const lettering = (share) => ({ light: clamp(1.15 - share * 2, 0, 1), down: share * 70 })
const ceiling = (() => {
  const canvas = hero?.querySelector('.sky')
  const plate = hero?.querySelector('.plate')
  const pen = canvas?.getContext('2d')
  if (!pen) return null

  // Measured in the photograph, 2172 pixels wide: eye level is 372 down and the wall begins at 163. The wall stands 20.6 m away, the ceiling 2.62 m above the eye.
  const photo = { width: 2172, eye: 372, wall: 163, lens: 1689, far: 20.6, high: 2.62 }
  const points = []
  let seed = 11
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let z = 2.4; z < photo.far; z += 0.3) {
    for (let x = -18; x < 18; x += 0.32) points.push([x + random() * 0.32, z + random() * 0.3, (0.25 + random() * 0.75) ** 1.6])
  }

  let ratio = 1
  let share = 0 // how much of the hall you have scrolled past
  let walked = 0 // metres into the hall
  let side = 0 // metres to the side, on its way to look
  let look = 0
  let frame = 0
  let lines = []

  // A point right beside the lettering would read as a stray full stop, so the ceiling stays dark around every line.
  const words = hero.querySelector('.wrap')
  const read = () => {
    const base = words.getBoundingClientRect()
    const range = document.createRange()
    lines = []
    for (const piece of words.children) {
      range.selectNodeContents(piece)
      for (const box of range.getClientRects()) lines.push([box.left, box.top - base.top + words.offsetTop, box.right, box.bottom - base.top + words.offsetTop].map((value) => value * ratio))
    }
  }

  const draw = () => {
    const scale = plate.offsetWidth / photo.width
    const lens = photo.lens * scale * ratio
    const middle = canvas.width / 2
    const eye = (plate.offsetTop + photo.eye * scale) * ratio
    const edge = 16 * ratio
    const sunk = lettering(share).down * ratio
    const shown = lettering(share).light
    pen.clearRect(0, 0, canvas.width, canvas.height)
    pen.fillStyle = 'rgb(255, 237, 204)'
    for (const [x, z, light] of points) {
      const away = z - walked
      if (away < 1.2) continue
      const left = middle + (lens * (x - side)) / away
      const top = eye - (lens * photo.high) / away
      if (left < 0 || left > canvas.width || top < 0 || top > canvas.height) continue
      let clear = 1
      for (const [from, above, to, below] of lines) {
        const across = Math.max(from - left, 0, left - to)
        const down = Math.max(above + sunk - top, 0, top - below - sunk)
        if (across < edge && down < edge) clear = Math.min(clear, Math.hypot(across, down) / edge)
      }
      const size = (lens * 0.0052) / away
      const dot = Math.max(size, 0.55)
      // Far points are smaller than a pixel, so they get fainter instead. The ones over the menu are held back.
      pen.globalAlpha = 0.85 * light * (size / dot) ** 2 * (0.45 + 0.55 * Math.min(1, top / (canvas.height * 0.2))) * (1 - (1 - clear) * shown)
      pen.beginPath()
      pen.arc(left, top, dot, 0, 6.283)
      pen.fill()
    }
    plate.style.transform = `translateX(-50%) translateX(${((-lens * side) / photo.far / ratio).toFixed(2)}px) scale(${(photo.far / (photo.far - walked)).toFixed(4)})`
  }
  const step = () => {
    side += (look - side) * 0.05
    draw()
    frame = Math.abs(look - side) > 0.0004 ? requestAnimationFrame(step) : 0
  }
  const ask = () => {
    frame ||= requestAnimationFrame(step)
  }
  const fit = () => {
    ratio = Math.min(devicePixelRatio || 1, 2)
    const height = Math.max(1, Math.ceil(plate.offsetTop + photo.wall * 1.06 * (plate.offsetWidth / photo.width)))
    canvas.width = Math.round(hero.clientWidth * ratio)
    canvas.height = Math.round(height * ratio)
    canvas.style.width = `${hero.clientWidth}px`
    canvas.style.height = `${height}px`
    read()
    draw()
  }
  if ('ResizeObserver' in window) new ResizeObserver(fit).observe(hero)
  else addEventListener('resize', fit)
  fit()
  document.fonts?.ready.then(fit)

  return {
    walk(now) {
      share = now
      walked = share * 3.4
      ask()
    },
    lean(now) {
      look = now * 0.34
      ask()
    },
  }
})()

// The music of the show. notes: [semitones above the base (or a chord), beats]. steps: the note each place on the wall sounds.
const musics = {
  serenade: { wave: 'sine', base: 220, beat: 0.36, ring: 2.4, notes: [[0, 1], [7, 1], [12, 1], [15, 1], [14, 1], [12, 1], [7, 2]], steps: [0, 7, 12, 15, 19] },
  waltz: {
    wave: 'triangle',
    base: 293.66,
    beat: 0.24,
    ring: 1.7,
    notes: [[0, 1], [[4, 7], 1], [[4, 7], 1], [-1, 1], [[2, 7], 1], [[2, 7], 1], [0, 1], [4, 1], [7, 1], [[0, 4, 12], 3]],
    steps: [0, 4, 7, 9, 12],
  },
  fanfare: { wave: 'sawtooth', base: 233.08, beat: 0.2, ring: 1.1, cut: 1500, notes: [[0, 1.5], [0, 0.5], [4, 1], [7, 1], [[0, 7, 12], 3]], steps: [0, 4, 7, 12, 16] },
}
const loudness = { sine: 0.2, triangle: 0.16, sawtooth: 0.07 }
const Synth = window.AudioContext || window.webkitAudioContext
let audio
let voice
let busy = 0
let soundOn = store.get('gusta-sound') !== 'off'

// Plays the whole phrase, or just the notes given, when sound is on.
function play(name, notes) {
  const music = musics[name]
  if (!music || !soundOn || !Synth) return
  const phrase = notes || music.notes
  const length = phrase.reduce((sum, [, beats]) => sum + beats, 0) * music.beat
  audio ||= new Synth()
  if (audio.state === 'suspended') audio.resume()
  const now = audio.currentTime
  if (notes) {
    // A single note never talks over the phrase.
    if (now < busy) return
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
}

const ping = (name, place) => musics[name] && play(name, [[musics[name].steps[place % musics[name].steps.length], 1.6]])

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
  const ease = 'cubic-bezier(0.22, 0.61, 0.24, 1)'
  const glide = 720
  const band = curate.querySelector('.band')
  const wall = curate.querySelector('.wall')
  const pile = wall.querySelector('.pile')
  const papers = curate.querySelector('.wallpapers')
  const tunes = curate.querySelector('.musics')
  const storage = curate.querySelector('.storage')
  const full = curate.querySelector('[data-full]')
  const route = curate.querySelector('.route')
  const gallery = document.querySelector('.gallery')
  const stage = gallery?.closest('.stage')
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
  let stood = ''
  let touched = null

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
    sliding = setTimeout(() => band.classList.remove('moving'), 760)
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
          { duration: glide, easing: ease },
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
      stage.style.setProperty('--n', hung.length)
      gallery.replaceChildren(
        ...hung.map((id, index) => {
          const item = picture(id, true)
          item.querySelector('.tag b').textContent = index + 1
          return item
        }),
      )
      // The same row again, for the dark floor in front of it.
      const mirror = document.createElement('div')
      mirror.className = 'mirror'
      mirror.setAttribute('aria-hidden', 'true')
      for (const id of hung) {
        const image = document.createElement('img')
        image.src = works.get(id).src
        image.alt = ''
        mirror.append(image)
      }
      stage.querySelector('.mirror')?.remove()
      gallery.after(mirror)
    }

    band.classList.toggle('done', now === 'done')
    const opened = now === 'done' && stood && stood !== 'done'
    stood = now
    if (opened) play(tune)
  }

  // The concept dresses the whole building. A new wall spreads from where it was chosen: the style sheet moves it, this says from where.
  const dress = () => {
    if (paper) root.dataset.wall = paper
    else delete root.dataset.wall
    if (tune) root.dataset.music = tune
    else delete root.dataset.music
    if (tint) tint.content = getComputedStyle(root).getPropertyValue('--base').trim()
  }
  // The pictures of a wall, fetched once. A new wall waits for them (a second at most), so it never flashes in.
  const walls = new Map()
  const fetchWall = (name) => {
    if (!walls.has(name)) {
      const hall = document.querySelector('link[rel="preload"][as="image"]').href
      const pictures = ['gallery', 'lit'].map((room) => {
        const image = new Image()
        image.src = hall.replace('hall.webp', `${room}-${name}.webp`)
        return image.decode?.().catch(() => {})
      })
      walls.set(name, Promise.all(pictures))
    }
    return walls.get(name)
  }
  // Only the old look is photographed; it opens like a curtain over the live page. A page that is itself part of the effect takes no clicks until it ends.
  let curtain
  const repaint = (change, from) => {
    if (calm || !document.startViewTransition) return change()
    root.style.setProperty('--from-x', `${from.x}px`)
    root.style.setProperty('--from-y', `${from.y}px`)
    root.style.viewTransitionName = 'root'
    curtain = document.startViewTransition(() => {
      change()
      root.style.viewTransitionName = 'none'
    })
    curtain.ready.catch(() => {})
  }
  // Whoever goes on before it is fully open sees the live page at once, never an answer hidden behind the old look.
  for (const move of ['pointerdown', 'wheel', 'keydown']) {
    addEventListener(move, () => curtain?.skipTransition(), { capture: true, passive: true })
  }
  const origin = (event) => {
    if (touched && event.timeStamp - touched.at < 1200) return touched
    const box = (event.target.nextElementSibling || event.target).getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  }
  curate.addEventListener('pointerdown', (event) => (touched = { x: event.clientX, y: event.clientY, at: event.timeStamp }), true)

  // I. Concept
  papers.addEventListener('change', async (event) => {
    const from = origin(event)
    const chosen = event.target.value
    await Promise.race([fetchWall(chosen), new Promise((late) => setTimeout(late, 1000))])
    if (!event.target.checked) return
    paper = chosen
    repaint(() => {
      dress()
      sync()
    }, from)
    if (tune) play(tune)
  })
  tunes.addEventListener('change', (event) => {
    tune = event.target.value
    dress()
    sync()
    play(tune)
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
    sync(new Map([[box.id, from]]))
    nudge()
  })

  // III. Order: take a work off the stack and carry it to its place. Hung works can be carried along the wall.
  const hang = (id, place) => {
    stacked = stacked.filter((other) => other !== id)
    hung = hung.filter((other) => other !== id)
    hung.splice(place, 0, id)
  }
  // The light on a newly hung work comes up slowly.
  const light = (item) => {
    item.classList.remove('arrive')
    void item.offsetWidth
    item.classList.add('arrive')
  }
  wall.addEventListener('animationend', (event) => event.target.classList.remove('arrive'))
  // A tap, or Enter, hangs the work at the end of the row.
  const pull = (id) => {
    hang(id, hung.length)
    sync()
    light(works.get(id).item)
    setTimeout(() => ping(tune, hung.indexOf(id)), calm ? 0 : glide)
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
      light(item)
      ping(tune, hung.indexOf(id))
    }
    if (calm) return land()
    const to = rest(item)
    ghost
      .animate({ translate: [getComputedStyle(ghost).translate, `calc(${to.x}px - 50%) calc(${to.y}px - 50%)`], scale: [1.06, 1] }, { duration: 380, easing: ease })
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
    // The stack spreads out when you reach the step that orders it. The other walls are fetched once the concept is near.
    const steps = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          band.classList.toggle('arranging', entry.target.id === 'order')
          // Ordering needs the wall, so a wall that started folded opens here.
          if (entry.target.id === 'order' && stacked.length && !asked) slide(true)
          for (const input of papers.querySelectorAll('input')) fetchWall(input.value)
        }
      },
      { rootMargin: '-45% 0px -50% 0px' },
    )
    for (const act of curate.querySelectorAll('.act')) steps.observe(act)
  }
}

// Room 2: the chosen sketch is painted into the finished work, in a painter's order: thin colours first, with the pencil still showing, then the paint itself, the moonlight last.
// N-strokes.webp holds the moment of every spot as a grey, dark first: the thin colours in its left half, the paint in its right half. The style sheet moves the sheets and the light.
const studio = document.querySelector('.studio')
if (studio) {
  const studies = studio.closest('.studies')
  const choices = [...studio.querySelectorAll('input')]
  const works = [...studio.querySelectorAll('label')].map((label) => ({ label, drawing: label.querySelector('.drawing'), painting: label.querySelector('.painting') }))
  let turn = 0 // a newer choice ends the painting of the one before

  // What a painting takes is fetched once, when the pointer first reaches its sketch.
  const fetchWork = (work) => {
    if (!work.pictures) {
      const strokes = new Image()
      strokes.src = work.drawing.src.replace('-drawing.', '-strokes.')
      work.label.classList.add('ready')
      const pictures = [work.drawing, work.painting, strokes]
      for (const picture of pictures) picture.loading = 'eager'
      work.pictures = Promise.all(pictures.map((picture) => picture.decode().then(() => picture)))
      work.pictures.catch(() => {})
    }
    return work.pictures
  }

  // A canvas as large as the sheet, and how it looks at any share of the time.
  const easel = ([drawing, painting, strokes]) => {
    const wide = Math.min(800, Math.round(drawing.clientWidth * Math.min(devicePixelRatio || 1, 2)))
    const tall = Math.round(wide * 1.5)
    const surface = (options) => {
      const canvas = document.createElement('canvas')
      canvas.width = wide
      canvas.height = tall
      return canvas.getContext('2d', options)
    }
    const lay = (pen, picture, strength = 1, mode = 'source-over') => {
      pen.globalAlpha = strength
      pen.globalCompositeOperation = mode
      pen.drawImage(picture, 0, 0, wide, tall)
    }
    const [pencil, thin, oil] = [surface(), surface(), surface()]
    lay(pencil, drawing)
    lay(oil, painting)
    lay(thin, painting)
    lay(thin, painting, 0.75, 'lighter')
    lay(thin, drawing, 1, 'multiply')
    lay(thin, drawing, 0.12)

    // Only the moments are read back, never a colour: a browser that guards its canvas shows no wrong ones.
    const coat = (half, colours, from, to) => {
      const map = surface({ willReadFrequently: true })
      const side = strokes.naturalWidth / 2
      map.drawImage(strokes, half * side, 0, side, strokes.naturalHeight, 0, 0, wide, tall)
      const greys = map.getImageData(0, 0, wide, tall).data
      const moments = new Uint8Array(wide * tall)
      for (let spot = 0; spot < moments.length; spot++) moments[spot] = greys[spot * 4]
      const pen = surface()
      return { pen, moments, colours, from, to, mask: pen.createImageData(wide, tall), dry: false }
    }
    const coats = [coat(0, thin, 0, 0.5), coat(1, oil, 0.26, 1)]
    const sheet = surface()
    const cover = new Uint8ClampedArray(256)
    const show = (share) => {
      lay(sheet, pencil.canvas)
      for (const layer of coats) {
        const { pen, moments, colours, from, to, mask } = layer
        const now = ((share - from) / (to - from)) * 1.06
        if (now <= 0) continue
        if (!layer.dry) {
          for (let grey = 0; grey < 256; grey++) cover[grey] = ((now - grey / 255) / 0.06) * 255
          const { data } = mask
          for (let spot = 0; spot < moments.length; spot++) data[spot * 4 + 3] = cover[moments[spot]]
          pen.putImageData(mask, 0, 0)
          lay(pen, colours.canvas, 1, 'source-in')
          layer.dry = now >= 1.06
        }
        lay(sheet, pen.canvas)
      }
    }
    return { canvas: sheet.canvas, show }
  }

  const wash = (work) => {
    const { canvas } = work
    work.label.classList.remove('painted')
    if (!canvas) return
    work.canvas = null
    canvas.style.opacity = 0
    setTimeout(() => canvas.remove(), 1000)
  }
  const paint = async (work) => {
    const mine = ++turn
    for (const other of works) if (other !== work) wash(other)
    studies.classList.add('busy')
    try {
      const pictures = fetchWork(work)
      if (!calm) {
        // The colours start when the sheet has arrived.
        const [{ canvas, show }] = await Promise.all([pictures.then(easel), new Promise((arrived) => setTimeout(arrived, 1000))])
        if (mine !== turn) return
        work.canvas = canvas
        show(0)
        work.drawing.parentElement.append(canvas)
        await new Promise((dry) => {
          const start = performance.now()
          const step = (now) => {
            const share = clamp((now - start) / 3800, 0, 1)
            if (mine === turn) show(share)
            if (mine === turn && share < 1) requestAnimationFrame(step)
            else dry()
          }
          requestAnimationFrame(step)
        })
        // The painting itself takes over from the canvas.
        setTimeout(() => canvas.remove(), 1000)
      } else await pictures
    } catch {
      // Without the strokes, or without a canvas, the colours come up all at once.
    }
    if (mine !== turn) return
    work.label.classList.add('painted')
    studies.classList.remove('busy')
  }

  for (const work of works) work.label.addEventListener('pointerenter', () => fetchWork(work))
  studio.addEventListener('change', (event) => {
    const place = choices.indexOf(event.target)
    event.target.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' })
    paint(works[place])
    ping(root.dataset.music, place)
  })
  // A choice the browser kept over a reload is already painted.
  const kept = () => {
    const work = works[choices.findIndex((choice) => choice.checked)]
    if (!work || studies.classList.contains('busy')) return
    fetchWork(work)
    work.label.classList.add('painted')
  }
  kept()
  addEventListener('pageshow', kept)
}

// With a mouse, the hall shifts a little as you look around.
if (mouse && !calm) {
  hero?.addEventListener('pointermove', (event) => ceiling?.lean(event.clientX / innerWidth - 0.5), { passive: true })
}

// Scrolling: you walk into the hall, the top bar settles, and a thin line shows how far you have read.
const bar = document.querySelector('.top')
const words = hero?.querySelector('.wrap')
let queued = false
const measure = () => {
  queued = false
  const depth = root.scrollHeight - innerHeight
  bar.classList.toggle('scrolled', scrollY > 24)
  bar.style.setProperty('--read', depth > 0 ? clamp(scrollY / depth, 0, 1).toFixed(4) : '0')
  if (calm || !hero || scrollY > hero.offsetHeight) return
  const share = scrollY / hero.offsetHeight
  ceiling?.walk(share)
  words.style.opacity = lettering(share).light.toFixed(3)
  words.style.transform = `translateY(${lettering(share).down.toFixed(1)}px)`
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
  // What is still below the fold waits in the dark and the light comes up when you reach it.
  if (!calm) {
    const arrive = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          // The lights of room 2 wait until a good part of the wall is in front of you, so you see them come up.
          if (!entry.isIntersecting || (entry.target === studio && entry.intersectionRatio < 0.35)) continue
          entry.target.classList.remove('pre')
          arrive.unobserve(entry.target)
        }
      },
      { rootMargin: '0px 0px -10% 0px', threshold: [0, 0.35] },
    )
    for (const piece of document.querySelectorAll('[data-reveal]')) {
      if (piece.getBoundingClientRect().top < innerHeight * 0.9) continue
      piece.classList.add('pre')
      arrive.observe(piece)
    }
  }

  // The capture of a place that is not shown is fetched when the start room is near, so the place opens with its picture.
  const room = document.getElementById('start')
  const near = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      near.disconnect()
      for (const image of room.querySelectorAll('img')) image.loading = 'eager'
    },
    { rootMargin: '100% 0px' },
  )
  if (room) near.observe(room)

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
    const section = document.getElementById(id)
    if (section) here.observe(section)
  }
}

// A link to a place opens its tab and shows the start room. It runs again on load, after the browser's own jump.
const places = new Map([
  ['#agent', 'place-agent'],
  ['#vps', 'place-vps'],
])
const showPlace = () => {
  if (!places.has(location.hash)) return
  openPlace(location.hash)
  document.getElementById('start').scrollIntoView()
}

// Once the tabs have scrolled away, their numbers float under the bar, so another place opens from the middle of the text.
// They are buttons, not labels: a label hands the focus to its radio, and the browser would scroll back up to it.
const quick = document.querySelector('.places-quick')
const radioOf = (place) => document.getElementById(places.get(place))
const mark = () => {
  for (const button of quick.children) button.setAttribute('aria-pressed', radioOf(button.dataset.place).checked)
}
const openPlace = (place) => {
  radioOf(place).checked = true
  mark()
}
quick.hidden = false
quick.addEventListener('click', (event) => {
  const { place } = event.target.dataset
  if (!place) return
  openPlace(place)
  // The page stays where it is, unless the next place's picture or title is already behind the numbers. Then that place begins there:
  // one that hangs no picture is a screen shorter, so its text lies further up.
  const behind = [...document.querySelectorAll(`${place} .frame, ${place} h3`)].filter((part) => part.getBoundingClientRect().top < quick.getBoundingClientRect().bottom)
  behind.pop()?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth' })
})
document.querySelector('.places').addEventListener('change', mark)
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([tabs]) => quick.classList.toggle('shown', !tabs.isIntersecting && tabs.boundingClientRect.top < 0), { rootMargin: '-60px 0px 0px' }).observe(document.querySelector('.places-tabs'))
}

addEventListener('hashchange', showPlace)
addEventListener('load', showPlace, { once: true })
addEventListener('pageshow', mark) // a reload can restore another choice
showPlace()
mark()
