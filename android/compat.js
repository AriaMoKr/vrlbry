// What the sites call that Chrome 83 (the RG353V's WebView, of 2020) lacks, as the standard has it, as
// far as they use it; and html.by-keys, which stands in for :focus-visible (pack.mjs's packStyle). The
// page's first script, before any module, and its workers' first import: written for Chrome 83 itself,
// as pack.mjs copies it as it is.
(function () {
  'use strict';
  /** @param {object} o @param {string} name @param {Function} f */
  function add(o, name, f) {
    if (o && !(name in o)) Object.defineProperty(o, name, { value: f, writable: true, configurable: true });
  }

  /** @this {ArrayLike<any>} @param {number} i */
  function at(i) {
    i = Math.trunc(i) || 0;
    return this[i < 0 ? i + this.length : i];
  }
  const Typed = Object.getPrototypeOf(Int8Array);
  [Array, Typed, String].forEach((C) => add(C.prototype, 'at', at));
  [Array, Typed].forEach((C) => {
    /** @this {any} @param {Function} f @param {any} [self] */
    function findLastIndex(f, self) {
      for (let i = this.length - 1; i >= 0; i--) if (f.call(self, this[i], i, this)) return i;
      return -1;
    }
    add(C.prototype, 'findLastIndex', findLastIndex);
    add(C.prototype, 'findLast', /** @this {any} */ function (/** @type {Function} */ f, /** @type {any} */ self) {
      return this[findLastIndex.call(this, f, self)];
    });
    add(C.prototype, 'toSorted', /** @this {any} */ function (/** @type {any} */ by) {
      return this.slice().sort(by);
    });
    add(C.prototype, 'toReversed', /** @this {any} */ function () {
      return this.slice().reverse();
    });
  });
  add(Array.prototype, 'toSpliced', /** @this {any[]} */ function () {
    const a = this.slice();
    a.splice.apply(a, /** @type {any} */ (arguments));
    return a;
  });
  add(String.prototype, 'replaceAll', /** @this {string} */ function (/** @type {any} */ what, /** @type {any} */ by) {
    if (what instanceof RegExp) {
      if (!what.global) throw new TypeError('replaceAll must be called with a global RegExp');
      return this.replace(what, by);
    }
    return this.replace(new RegExp(String(what).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), 'g'), by);
  });
  add(Object, 'hasOwn', (/** @type {any} */ o, /** @type {PropertyKey} */ k) => Object.prototype.hasOwnProperty.call(o, k));
  add(Promise, 'any', (/** @type {Iterable<any>} */ all) => new Promise((resolve, reject) => {
    const errors = /** @type {any[]} */ ([]), list = Array.from(all);
    let left = list.length;
    const failed = () => reject(Object.assign(new Error('All promises were rejected'), { name: 'AggregateError', errors }));
    if (!left) failed();
    list.forEach((p, i) => Promise.resolve(p).then(resolve, (e) => {
      errors[i] = e;
      if (!--left) failed();
    }));
  }));
  // Plain data, as the sites clone: objects, arrays, maps, sets, dates and buffers.
  add(globalThis, 'structuredClone', (/** @type {any} */ value) => {
    const seen = new Map();
    const copy = (/** @type {any} */ v) => {
      if (typeof v === 'function') throw new TypeError('a function could not be cloned');
      if (v === null || typeof v !== 'object') return v;
      if (seen.has(v)) return seen.get(v);
      if (v instanceof Date) return new Date(v.getTime());
      if (v instanceof ArrayBuffer) return v.slice(0);
      if (ArrayBuffer.isView(v)) return 'slice' in v ? /** @type {any} */ (v).slice() : new DataView(v.buffer.slice(0), v.byteOffset, v.byteLength);
      const to = /** @type {any} */ (Array.isArray(v) ? [] : v instanceof Map ? new Map() : v instanceof Set ? new Set() : {});
      seen.set(v, to);
      if (v instanceof Map) v.forEach((w, k) => to.set(copy(k), copy(w)));
      else if (v instanceof Set) v.forEach((w) => to.add(copy(w)));
      else Object.keys(v).forEach((k) => (to[k] = copy(v[k])));
      return to;
    };
    return copy(value);
  });
  if (globalThis.crypto) {
    add(Object.getPrototypeOf(crypto), 'randomUUID', () => {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 15) | 64;
      b[8] = (b[8] & 63) | 128;
      const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    });
  }

  // A canvas's rectangle with round corners: one radius, or up to four from the top left on, as numbers or { x, y }.
  /** @this {CanvasPath} @param {number} x @param {number} y @param {number} w @param {number} h @param {any} [radii] */
  function roundRect(x, y, w, h, radii) {
    const r = (Array.isArray(radii) ? radii : [radii || 0]).map((v) => (typeof v === 'object' ? [v.x || 0, v.y || 0] : [v, v]));
    const tl = r[0], tr = r[1] || tl, br = r[2] || tl, bl = r[3] || tr;
    const fit = (/** @type {number} */ side, /** @type {number} */ both) => (both > side ? side / both : 1); // corners that would meet, smaller
    const k = Math.min(fit(w, tl[0] + tr[0]), fit(h, tr[1] + br[1]), fit(w, br[0] + bl[0]), fit(h, bl[1] + tl[1]));
    this.moveTo(x, y + tl[1] * k); // or it would be joined to what the path has already
    [[x, y, 1, 1, tl], [x + w, y, -1, 1, tr], [x + w, y + h, -1, -1, br], [x, y + h, 1, -1, bl]].forEach((corner, i) => {
      const [cx, cy, right, down, radius] = /** @type {[number, number, number, number, number[]]} */ (corner), a = radius[0] * k, b = radius[1] * k;
      this.ellipse(cx + right * a, cy + down * b, a, b, 0, ((i + 2) * Math.PI) / 2, ((i + 3) * Math.PI) / 2);
    });
    this.closePath();
    this.moveTo(x, y);
  }
  [globalThis.CanvasRenderingContext2D, globalThis.OffscreenCanvasRenderingContext2D, globalThis.Path2D].forEach((C) => add(C && C.prototype, 'roundRect', roundRect));

  if (typeof document !== 'object') return; // a worker: the rest is the page's

  [Element, Document, DocumentFragment].forEach((C) => add(C.prototype, 'replaceChildren', /** @this {any} */ function () {
    while (this.lastChild) this.removeChild(this.lastChild);
    this.append.apply(this, arguments);
  }));
  add(Element.prototype, 'checkVisibility', /** @this {Element} */ function (/** @type {any} */ o) {
    if (!this.getClientRects().length) return false;
    return !(o && (o.visibilityProperty || o.checkVisibilityCSS)) || getComputedStyle(this).visibility === 'visible';
  });

  // Worked by keys (or a gamepad's, as keys), or by a finger: when the focus is to be seen.
  const root = document.documentElement;
  addEventListener('keydown', () => root.classList.add('by-keys'), true);
  addEventListener('pointerdown', () => root.classList.remove('by-keys'), true);
})();
