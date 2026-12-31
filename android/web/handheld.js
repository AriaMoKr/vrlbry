// The RG353V's buttons and sticks in the page (android/README.md). The app opens the TV's page
// (?tv=emulate, SPEC §5.9): the dot in the middle of the view, and the card worked by keys. This is
// the handheld's way round it: the sticks walk and look (a gamepad of its own, for the page's pad
// code), the D-pad is the remote's arrows, and the other buttons do what suits where the reader is:
// the room, the card, or a book's text, which turns a screenful at a time.
//
// The shell (Main.java) calls window.handheld: button(name, down) and sticks(lx, ly, rx, ry) as they
// come, letGo() when another window is in front, back() for the F button (true when there was a step
// back to take here, else the app is left), and cameBack() when a link has opened another app. It
// gives window.App: key(code) presses an Android key in the page, as a keyboard's would be.

/** Android's key codes for the card, which common's Remote works by a keyboard's keys. */
const KEYS = { up: 19, down: 20, left: 21, right: 22, a: 66 };
const ARROWS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const REPEAT = { first: 380, next: 110 }; // ms, a held D-pad's
const SCROLL = 620; // px a second, the text at full stick or with ↑ ↓ held
const QUARTER = Math.PI / 4; // L1 and R1 in the room, turned in TURN_S seconds
const TURN_S = 0.22;
const DEADZONE = 0.15; // common's gamepad.js, which takes it off the sticks again
const NEAR = 3; // degrees: how far from the dot a book may be for A to take it
const ASIDE = 0.4; // m: how much sooner than the page's own walking stops in front of a bookcase

const HINTS = {
  walk: 'A takes the book at the dot · Start: search',
  list: '↑ ↓ scroll the list · A chooses',
  hand: 'A opens it · B puts it back',
  read: 'A reads it as text · L1 R1 turn the pages · B puts it back',
  toc: '↑ ↓ scroll the contents · A goes there · B closes them',
  card: '↑ ↓ from one to the next · A presses · B: back to the room',
};
const HELP = [
  ['In the library', [
    ['Left stick, D-pad', 'Walk (the left stick pressed, or R2 held: faster)'],
    ['Right stick', 'Look around · L1 R1 turn'],
    ['A', 'Take the book at the dot, use the stand, open the door'],
    ['Start, X', 'The menu: your libraries and the search'],
  ]],
  ['A book in your hands', [
    ['A', 'Open it'],
    ['B', 'Put it back'],
  ]],
  ['Reading', [
    ['A, R1, →', 'The next screen'],
    ['L1, ←', 'The screen before'],
    ['↑ ↓, a stick', 'Scroll'],
    ['X', 'The contents'],
    ['Y', 'The colours: paper, sepia, night'],
    ['L2, R2', 'Smaller and larger text'],
    ['Select', 'The links on the screen: ↑ ↓, A follows one, B'],
    ['Start', 'The toolbar'],
    ['B', 'Back: along the links followed, then the book in 3D, then its shelf'],
  ]],
  ['Everywhere', [
    ['Select', 'This help'],
    ['F', 'One step back, then out of the app'],
  ]],
];
const READING = 'A or R1: the next screen · L1: back · X: contents · B: close';

/** The page's library, once it is ready (main.js). @type {any} */
let V = null;
const app = () => /** @type {any} */ (window).App;
const root = document.documentElement;
/** @type {Set<string>} the buttons down */
const down = new Set();
/** The sticks as they are: left x and y, right x and y. */
const sticks = [0, 0, 0, 0];

// The pad the page's own code reads (xr/controls.js _pollPad): the sticks while in the room, and the
// two buttons that act while held. The handheld's own pads, two of them, one a phantom, stay unread.
const pad = {
  id: 'RG353V', index: 0, connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
};
Object.defineProperty(navigator, 'getGamepads', { value: () => (tilt(), [pad]), configurable: true });

/**
 * The sticks as the page's pad code is to read them, once a frame: none outside the room. The right
 * one, which looks around, is finer near its middle, and slower with a book at the dot: a spine is a
 * few pixels wide here.
 */
function tilt() {
  const on = V !== null && where() === 'room';
  for (let i = 0; i < 4; i++) pad.axes[i] = on ? sticks[i] : 0;
  const m = Math.min(1, Math.hypot(sticks[2], sticks[3]));
  if (!on || m <= DEADZONE) return;
  const fine = ((m - DEADZONE) / (1 - DEADZONE)) ** 1.6 * (V.interaction._hoveredBook ? 0.5 : 1);
  const k = (DEADZONE + (1 - DEADZONE) * fine) / m;
  pad.axes[2] *= k;
  pad.axes[3] *= k;
}

const text = () => V.interaction.textView;
/** Where the buttons go: the card (the menu, a dialog, a link in the text), a book's text, or the room. */
const where = () => (V.overlay.dialog() || V.interaction.inCard ? 'card' : text().isOpen ? 'text' : 'room');

/** A key in the page, for its own listeners. @param {'keydown' | 'keyup'} type @param {string} key */
function send(type, key, code = key, repeat = false) {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key, code, repeat, bubbles: true, cancelable: true }));
}
/** A key pressed and let go. @param {string} key @param {string} [code] */
function tap(key, code) {
  send('keydown', key, code);
  send('keyup', key, code);
}

// ── What moves while held: a frame loop, only while something does ───────────

let running = false, last = 0, rest = 0, turning = 0;

function run() {
  if (running) return;
  running = true;
  last = performance.now();
  requestAnimationFrame(frame);
}

function frame(/** @type {number} */ now) {
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  const at = where();
  const inRoom = at === 'room';
  let busy = false;
  if (inRoom && turning) {
    const step = Math.sign(turning) * Math.min(Math.abs(turning), (QUARTER / TURN_S) * dt);
    V.controls.yaw += step;
    turning -= step;
    busy = turning !== 0;
  } else turning = 0;
  if (!inRoom) {
    // The text, or what the card scrolls, by either stick; the text by ↑ ↓ too.
    const tilt = Math.abs(sticks[1]) > Math.abs(sticks[3]) ? sticks[1] : sticks[3];
    let v = Math.abs(tilt) > 0.18 ? tilt : 0;
    if (at === 'text') v += (down.has('down') ? 1 : 0) - (down.has('up') ? 1 : 0);
    const el = at === 'text' ? text().el : scroller(document.activeElement);
    if (v && el) {
      rest += v * SCROLL * dt;
      const px = Math.trunc(rest);
      rest -= px;
      if (px) el.scrollTop += px;
      busy = true;
    }
  }
  if (busy) requestAnimationFrame(frame);
  else {
    running = false;
    rest = 0;
  }
}

/** What scrolls around an element, else null. @param {Element | null} el @returns {Element | null} */
function scroller(el) {
  for (; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

// ── A book's text ────────────────────────────────────────────────────────────

/** The line of text at a height of the screen: its top and bottom, or null (a picture, a gap). @param {number} y */
function lineAt(y) {
  const col = text().$('.tv-col').getBoundingClientRect();
  const r = document.caretRangeFromPoint(col.left + col.width / 3, y);
  const box = r && text().el.contains(r.startContainer) ? r.getClientRects()[0] : null;
  return box && box.height > 0 && box.top <= y && box.bottom >= y ? box : null;
}

/**
 * A screenful on (1) or back (-1), no line cut in two at the top; at the part's end the next part,
 * at its start the end of the one before.
 * @param {number} dir
 */
function page(dir) {
  const view = text(), el = view.el;
  if (document.activeElement !== el) el.focus({ preventScroll: true });
  const top = el.getBoundingClientRect().top, bottom = top + el.clientHeight;
  if (dir > 0 ? el.scrollTop >= el.scrollHeight - el.clientHeight - 2 : el.scrollTop <= 1) {
    part(dir);
    return;
  }
  if (dir > 0) {
    const cut = lineAt(bottom - 3); // the last line, whole or not, is the next screen's first
    el.scrollTop += Math.floor((cut ? cut.top : bottom - 24) - top - 6);
  } else {
    el.scrollTop -= el.clientHeight - 40;
    const cut = lineAt(top + 2);
    if (cut && cut.top < top) el.scrollTop += Math.ceil(cut.bottom - top);
  }
}

/** The next part from its start, or the one before from its end. @param {number} dir */
async function part(dir) {
  const view = text(), was = view.part;
  const button = view.$(dir > 0 ? '.tv-next' : '.tv-prev');
  if (button.disabled) return;
  button.click();
  if (dir > 0) return;
  for (let i = 0; i < 180 && view.isOpen && view.part === was; i++) await new Promise((r) => requestAnimationFrame(r));
  if (view.isOpen && view.part === was - 1) view.el.scrollTop = view.el.scrollHeight;
}

/** The next of the text's colours. */
function theme() {
  const s = text().$('.tv-theme-sel');
  s.selectedIndex = (s.selectedIndex + 1) % s.options.length;
  s.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The first link on the screen gets the focus: ↑ ↓ then go from one to the next, and A follows it. */
function links() {
  const link = text().linkHere();
  if (link) link.focus({ preventScroll: true });
  else V.overlay.showToast('No links on this screen', 'info', 1800);
}

/** The contents, the focus on where the reader is; closed, back to the text. */
function contents() {
  const view = text();
  if (view.tocOpen) {
    view.closeToc();
    view.el.focus({ preventScroll: true }); // its button, which takes the focus, is hidden with the toolbar
  } else view.$('.tv-toc-btn').click();
}

// ── The buttons ──────────────────────────────────────────────────────────────

let helped = false; // the help opened by Select, which closes to where the reader was
/** What the buttons do in a book's text, said as it opens; gone at the first one pressed. @type {{ close(): void } | null} */
let told = null;

/** One step back; false when there is none here. */
function back() {
  const tv = /** @type {any} */ (window).hallwayTV;
  if (helped && V.overlay.dialog()) {
    tv.menu(); // out of the card, and the help closed
    return true;
  }
  if (text().tocOpen) {
    contents();
    return true;
  }
  if (tv.back()) return true;
  if (V.interaction.state === 'browse') return false;
  history.back(); // the book's own entry (common's back-history.js): the TV's app would go back through it
  return true;
}

function menu() {
  // The text's toolbar is out of the way until asked for (handheld.css), and shown before it is given the focus.
  if (text().isOpen && !V.interaction.inCard) root.classList.add('hh-bar');
  /** @type {any} */ (window).hallwayTV.menu();
}

function help() {
  if (V.overlay.dialog()) return menu();
  helped = true;
  V.overlay.showHelp(true);
}

/** The search's box, in the card. */
function search() {
  /** @type {any} */ (window).hallwayTV.menu();
  V.overlay.$('.ov-search input').focus();
}

/** The book nearest the dot, when there is nothing at it: a press that just misses a spine takes it. */
function nearDot() {
  const I = V.interaction, { camera } = V, dot = V.controls.aimPointer;
  if ((I._hitTest(dot)?.kind ?? 'solid') !== 'solid') return null;
  const raycaster = new dot.raycaster.constructor();
  raycaster.far = dot.raycaster.far;
  const degree = Math.tan(Math.PI / 180) / Math.tan((camera.fov * Math.PI) / 360); // of half the screen's height
  for (let r = 1; r <= NEAR; r++) {
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      raycaster.setFromCamera({ x: (Math.cos(a) * r * degree) / camera.aspect, y: Math.sin(a) * r * degree }, camera);
      const hit = I._hitTest({ raycaster });
      if (hit?.kind === 'book') return hit.book;
    }
  }
  return null;
}

/** A button pressed in the room. @param {string} name */
function inRoom(name) {
  const I = V.interaction, state = I.state;
  if (name === 'a') {
    const near = state === 'browse' ? nearDot() : null;
    if (near) I.pick(near);
    else if (state === 'read' && !I.tocPanel.visible) text().open();
    else tap('Enter'); // the TV remote's OK: the book, the stand or the door at the dot; a book in hand is opened
  } else if (name === 'x') {
    if (state === 'browse') search();
    else if (state === 'read') tap('c', 'KeyC');
  } else if (name === 'y') {
    if (state === 'read') tap('n', 'KeyN');
  } else if (name === 'l1' || name === 'r1') {
    if (state === 'read') tap(name === 'r1' ? 'ArrowRight' : 'ArrowLeft');
    else if (state === 'browse') {
      turning = name === 'r1' ? -QUARTER : QUARTER;
      run();
    }
  } else if (name === 'r3') tap('f', 'KeyF');
}

/** A button pressed while reading. @param {string} name */
function inText(name) {
  if (name === 'a' || name === 'r1' || name === 'right') page(1);
  else if (name === 'l1' || name === 'left') page(-1);
  else if (name === 'x') contents();
  else if (name === 'y') theme();
  else if (name === 'l2') text().$('.tv-smaller').click();
  else if (name === 'r2') text().$('.tv-bigger').click();
  else if (name === 'select') links();
}

/** A button pressed in the card, a dialog, or on a link in the text. @param {string} name */
function inCard(name) {
  if (name in KEYS) app()?.key(KEYS[/** @type {keyof typeof KEYS} */ (name)]);
  else if (name === 'l1' || name === 'r1') {
    if (text().isOpen && !text().tocOpen && !V.overlay.dialog()) page(name === 'r1' ? 1 : -1);
    else for (let i = 0; i < 8; i++) app()?.key(name === 'r1' ? KEYS.down : KEYS.up); // a long list, faster
  } else if (name === 'x' && text().tocOpen) contents();
}

/** @type {Record<string, ReturnType<typeof setTimeout>>} the held D-pad's repeats */
const repeats = {};

/** The D-pad: held, it repeats; in the room it is the arrows, held as they are. @param {string} name */
function arrow(name) {
  const at = where();
  const key = ARROWS[/** @type {keyof typeof ARROWS} */ (name)];
  if (at === 'room') send('keydown', key);
  else if (at === 'card') inCard(name);
  else if (name === 'left' || name === 'right') inText(name);
  else run(); // ↑ ↓ scroll while held
  const again = () => {
    if (!down.has(name)) return;
    const now = where();
    if (now === 'room') send('keydown', key, key, true);
    else if (now === 'card') inCard(name);
    repeats[name] = setTimeout(again, REPEAT.next);
  };
  clearTimeout(repeats[name]);
  repeats[name] = setTimeout(again, REPEAT.first);
}

/** @param {string} name @param {boolean} on */
function button(name, on) {
  if (on) down.add(name);
  else down.delete(name);
  const held = (/** @type {number} */ i, /** @type {boolean} */ is) => { pad.buttons[i].pressed = is; pad.buttons[i].value = is ? 1 : 0; };
  held(10, down.has('l3') || down.has('r2')); // walking faster
  if (!V) return;
  if (on && told) {
    told.close();
    told = null;
  }
  if (name in ARROWS) {
    if (on) arrow(name);
    else {
      clearTimeout(repeats[name]);
      send('keyup', ARROWS[/** @type {keyof typeof ARROWS} */ (name)]);
    }
    return;
  }
  if (!on) return;
  root.classList.add('by-keys'); // the focus is to be seen (compat.js)
  if (name === 'b') back();
  else if (name === 'start') menu();
  else if (name === 'select' && where() !== 'text') help();
  else ({ room: inRoom, text: inText, card: inCard })[where()](name);
}

/** @type {any} */ (window).handheld = {
  button,
  /** @param {number[]} now */
  sticks(...now) {
    for (let i = 0; i < 4; i++) sticks[i] = now[i] || 0;
    if (V && where() !== 'room') run();
  },
  letGo() {
    for (const name of [...down]) button(name, false);
    sticks.fill(0);
    pad.axes.fill(0);
  },
  back: () => !!V && back(),
  cameBack() {
    V?.interaction.cameBack();
    V?.together.resume();
  },
};

// ── Once the library is open ─────────────────────────────────────────────────

/** @param {string} s */
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function begin() {
  const { overlay, interaction: I, settings, camera, world } = V;
  camera.fov = 58; // narrower than the page's 70°: the shelves and what is written on them larger, on a small screen
  camera.updateProjectionMatrix();
  // Walking stops where a bookcase's shelves are still in sight: at the page's own 28 cm it is all wood here.
  const { shelves } = world, prints = shelves.footprints.bind(shelves);
  shelves.footprints = () => prints().map((/** @type {any} */ f) => ({ ...f, halfD: f.halfD + ASIDE }));
  world._footprints = shelves.footprints();
  // Books open as text, which is what can be read on this screen; the help's choice is kept.
  if (settings.textView === undefined) {
    settings.textView = true;
    overlay.$('.ov-textview-pref input').checked = true;
  }
  // The hint and the help say what the handheld's buttons do.
  overlay._renderHint = () => {
    const cls = overlay.root.classList;
    const kind = overlay._tvCard ? 'card' : cls.contains('ov-reading') ? (overlay._tvList ? 'toc' : 'read') : cls.contains('ov-bookout') ? 'hand' : overlay._tvList ? 'list' : 'walk';
    const hint = overlay.$('.ov-hint');
    if (hint.textContent === HINTS[kind]) return;
    hint.textContent = HINTS[kind];
    hint.style.animation = 'none'; // shown again, then out of the way (handheld.css)
    void hint.offsetWidth;
    hint.style.animation = '';
  };
  overlay._renderHelp = () => {
    overlay.$('.ov-help-body').innerHTML = HELP.map(([title, rows]) => `<h3>${esc(String(title))}</h3><dl>${
      /** @type {string[][]} */ (rows).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`).join('');
  };
  overlay._renderHint();
  overlay._renderHelp();
  // VR's own choices in the help (style.css hides them with a :has() that this WebView can't read).
  for (const c of ['.ov-comfort-vignette', '.ov-comfort-seated']) overlay.$(c).closest('label').style.display = 'none';
  const setRemote = overlay.setRemote.bind(overlay);
  overlay.setRemote = (/** @type {{ card?: boolean, list?: boolean }} */ o = {}) => {
    if (o.card === false) {
      root.classList.remove('hh-bar');
      helped = false;
    }
    setRemote(o);
  };
  // What the buttons do in a book's text, the first times it opens.
  const view = I.textView, opened = view.onOpen;
  // Nothing of the room is drawn while a book's text covers it: the battery's gain, and the scrolling's.
  const { renderer } = V, draw = renderer.render.bind(renderer);
  renderer.render = (/** @type {any} */ scene, /** @type {any} */ eye) => { if (!view.isOpen) draw(scene, eye); };
  // The book's name over each later part of it again: a line there, where the page has it as large as on the first.
  const render = view.renderPart.bind(view);
  view.renderPart = async (/** @type {any} */ box, /** @type {number} */ c, /** @type {any} */ o) => {
    const shown = await render(box, c, o);
    view.$('.tv-title').classList.toggle('hh-again', c > 0 && shown.title === I.book?.title);
    return shown;
  };
  view.onOpen = () => {
    opened();
    let times = 0;
    try { times = Number(localStorage.getItem('handheld.reading')) || 0; } catch { /* no storage */ }
    if (times >= 3) return;
    try { localStorage.setItem('handheld.reading', String(times + 1)); } catch { /* no storage */ }
    told = overlay.showToast(READING, 'info', 6000);
  };
}

(function wait() {
  V = /** @type {any} */ (window).__vrlbry ?? null;
  if (V) begin();
  else setTimeout(wait, 60);
})();
