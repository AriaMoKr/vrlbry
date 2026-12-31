// The text view (public/js/ui/text-view.js, SPEC §5.8): a chunk's blocks as DOM nodes (each block
// type, the styles, pictures' alt, every kind of link, an empty part), the block at the top of
// the view and the reader's line within it (A+ and a link then ↩ Back bring it back to the top,
// over a layout of a tall block), the reading position's round trip: page → text view → page
// lands on the same block, ↩ Back's last step leaving the focus in the view, and its themes
// (common's shell, TEXT_VIEW_CSS) in the reader's colours.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fakeDocument, inner, markup } from './helpers/fake-dom.js';
import './helpers/vendor.js'; // text-view.js extends ../../vendor/common/text-view.js

/** Width ∝ characters × font px (as in client-reader.test.js), for the reader's layout. */
const width = (text, font) => text.length * parseFloat(/([\d.]+)px/.exec(font)[1]) * 0.5;
globalThis.OffscreenCanvas = class {
  getContext() {
    return { font: '', measureText(text) { return { width: width(text, this.font) }; } };
  }
};

const { firstWordBelow, renderBlocks, runsText, topBlock, TextView, wordStarts } = await import('../public/js/ui/text-view.js');
const { BookReader, THEMES } = await import('../public/js/reader/reader.js');
const { TEXT_VIEW_CSS } = await import('../public/vendor/common/text-view.js');

/** renderBlocks into a fresh container: its markup, and what the links and pictures asked for. */
function render(blocks, c = 0) {
  const doc = fakeDocument();
  const box = doc.createElement('div');
  const followed = [];
  const images = [];
  renderBlocks(doc, box, blocks, { c, onLink: (link) => followed.push(link), image: (img, src) => images.push(src) });
  return { box, html: inner(box), followed, images };
}

describe('the text view: blocks as DOM', () => {
  it('shows headings below its own, paragraphs with their alignment, verse and indent', () => {
    const { html } = render([
      { t: 'h', l: 1, r: [['Chapter I', 0]] },
      { t: 'h', l: 6, r: [['Deep', 0]], a: 'c' },
      { t: 'p', r: [['A plain paragraph.', 0]] },
      { t: 'p', r: [['Centred', 0]], a: 'c' },
      { t: 'p', r: [['Roses are red,\nviolets are blue.', 0]], v: 1, q: 2 },
    ]);
    assert.equal(html, [
      '<h2 data-b="0" id="tv-0-0"><span>Chapter I</span></h2>',
      '<h3 data-b="1" id="tv-0-1" class="tv-ac"><span>Deep</span></h3>',
      '<p data-b="2" id="tv-0-2"><span>A plain paragraph.</span></p>',
      '<p data-b="3" id="tv-0-3" class="tv-ac"><span>Centred</span></p>',
      '<p data-b="4" id="tv-0-4" class="tv-verse" style="margin-inline-start: 3em"><span>Roses are red,<br>violets are blue.</span></p>',
    ].join(''));
  });

  it('starts a part\'s headings at h2 whatever their level, and leaves out the block to skip', () => {
    const doc = fakeDocument();
    const box = doc.createElement('div');
    const article = [{ t: 'h', l: 1, r: [['Chemistry', 0]] }, { t: 'h', l: 2, r: [['History', 0]] }, { t: 'h', l: 3, r: [['Antiquity', 0]] }, { t: 'p', r: [['Text', 0]] }];
    assert.equal(renderBlocks(doc, box, article, { c: 0, skip: 0 }), 3);
    assert.deepEqual(box.children.map((e) => e.tagName), ['H2', 'H3', 'P'], 'the article\'s title left out, its sections under the view\'s h1');
    assert.equal(box.children[0].getAttribute('data-b'), '1', 'the blocks keep their numbers');
    assert.equal(render([{ t: 'h', l: 3, r: [['Chapter I', 0]] }, { t: 'h', l: 4, r: [['Part', 0]] }]).html,
      '<h2 data-b="0" id="tv-0-0"><span>Chapter I</span></h2><h3 data-b="1" id="tv-0-1"><span>Part</span></h3>', 'a part starting at level 3');
    // A level the book leaves out is closed up (Moby Dick: h3, then h5), and the rest follow.
    const levels = (ls) => render(ls.map((l) => ({ t: 'h', l, r: [['H', 0]] }))).html.match(/<h\d/g).join(' ');
    assert.equal(levels([2, 3, 5, 3, 6, 2]), '<h2 <h3 <h4 <h3 <h4 <h2', 'never a level left out');
    assert.equal(levels([4, 2, 3]), '<h2 <h2 <h3', 'a part opening deeper than its highest level');
    const empty = doc.createElement('div');
    assert.equal(renderBlocks(doc, empty, [article[0]], { c: 0, skip: 0 }), 0);
    assert.equal(inner(empty), '<p>(Nothing to read in this part.)</p>');
  });

  it('shows each style bit as its element, nested', () => {
    const bits = [[1, 'em'], [2, 'strong'], [4, 'code'], [8, 'sup'], [16, 'sub'], [64, 'u'], [128, 'small']];
    for (const [bit, tag] of bits) {
      assert.equal(render([{ t: 'p', r: [['x', bit]] }]).html, `<p data-b="0" id="tv-0-0"><${tag}><span>x</span></${tag}></p>`, tag);
    }
    assert.equal(render([{ t: 'p', r: [['x', 32]] }]).html, '<p data-b="0" id="tv-0-0"><span class="tv-smallcaps"><span>x</span></span></p>');
    assert.equal(render([{ t: 'p', r: [['x', 1 | 2]] }]).html, '<p data-b="0" id="tv-0-0"><strong><em><span>x</span></em></strong></p>', 'bold italic');
  });

  it('builds lists by depth with their markers, and tables by group with header cells', () => {
    const { box } = render([
      { t: 'li', d: 1, m: '1.', r: [['One', 0]] },
      { t: 'li', d: 2, m: '•', r: [['Inner', 0]] },
      { t: 'li', d: 1, m: '2.', r: [['Two', 0]] },
      { t: 'tr', g: 1, hd: true, c: [[['Name', 0]], [['Year', 0]]] },
      { t: 'tr', g: 1, c: [[['Ada', 0]], [['1815', 0]]] },
      { t: 'tr', g: 2, c: [[['Another table', 0]]] },
    ]);
    const [ul, t1, t2] = box.children;
    assert.equal(ul.tagName, 'UL');
    assert.deepEqual(ul.children.map((li) => li.getAttribute('data-b')), ['0', '2'], 'two items at depth 1');
    assert.equal(markup(ul.children[0].children[2]), '<ul class="tv-list"><li data-b="1" id="tv-0-1"><span class="tv-marker">• </span><span>Inner</span></li></ul>', 'depth 2 inside the first item');
    assert.equal(ul.children[0].children[0].textContent, '1. ');
    assert.equal(inner(t1), '<thead><tr data-b="3" id="tv-0-3"><th scope="col"><span>Name</span></th><th scope="col"><span>Year</span></th></tr></thead><tbody><tr data-b="4" id="tv-0-4"><td><span>Ada</span></td><td><span>1815</span></td></tr></tbody>');
    assert.equal(t2.tagName, 'TABLE', 'a new group, a new table');
  });

  it('shows preformatted text, pictures with their alt, inline pictures and separators', () => {
    const { html, images } = render([
      { t: 'pre', x: 'let x = 1;\n  x++;' },
      { t: 'img', src: 'zim/lib/C/pic.png', w: 200, h: 100, alt: 'A map of the river' },
      { t: 'img', src: 'zim/lib/C/f.svg', em: 1, inv: 1 },
      { t: 'p', r: [['E = mc', 0], ['￼', 0, { src: 'zim/lib/C/sq.svg', w: 8, h: 12, alt: '²' }]] },
      { t: 'hr' },
    ]);
    assert.equal(html, [
      '<pre data-b="0" id="tv-0-0">let x = 1;\n  x++;</pre>',
      '<figure data-b="1" id="tv-0-1"><img alt="A map of the river" class="" width="200" height="100"></figure>',
      '<figure data-b="2" id="tv-0-2"><img alt="" class="tv-formula tv-inv"></figure>',
      '<p data-b="3" id="tv-0-3"><span>E = mc</span><img alt="²" class="tv-inline" width="8" height="12"></p>',
      '<hr data-b="4" id="tv-0-4">',
    ].join(''));
    assert.deepEqual(images, ['zim/lib/C/pic.png', 'zim/lib/C/f.svg', 'zim/lib/C/sq.svg'], 'every picture loaded as the reader loads it');
  });

  it('makes every kind of link a real link, one per link, which follows it', () => {
    const at = { at: [3, 12] };
    const href = { href: 'A/Chemistry#History' };
    const to = { to: { book: 'v7', c: 4 } };
    const { box, followed } = render([{ t: 'p', r: [['See ', 0], ['chapter ', 0, at], ['three', 2, at], [', ', 0], ['Chemistry', 0, href], [' and ', 0], ['￼', 0, { src: 'zim/x.png', w: 10, h: 10, alt: 'icon', ...to }], ['volume 7', 0, to]] }], 3);
    const links = box.findAll((e) => e.tagName === 'A');
    assert.deepEqual(links.map((a) => [a.getAttribute('href'), a.textContent]), [['#tv-3-12', 'chapter three'], ['#', 'Chemistry'], ['#', 'volume 7']]);
    assert.equal(links[2].children[0].tagName, 'IMG', 'a picture in a link is part of it');
    for (const a of links) assert.equal(a.click().defaultPrevented, true);
    assert.deepEqual(followed.map((l) => [l.at, l.href, l.to]), [[at.at, undefined, undefined], [undefined, href.href, undefined], [undefined, undefined, to.to]], 'each followed as the 3D reader follows it');
  });

  it('says so when a part is empty, and reads runs as text', () => {
    assert.equal(render([]).html, '<p>(Nothing to read in this part.)</p>');
    assert.equal(runsText([['  The\nTitle ', 0], ['￼', 0, { src: 'x' }], ['!', 1]]), 'The Title !');
  });
});

describe('the text view: the reading position', () => {
  it('finds the block at the top of the view, one cut by the top edge counting', () => {
    const rects = [0, 1, 2, 3].map((b) => ({ b, top: b * 100, bottom: b * 100 + 90 }));
    assert.equal(topBlock(rects, 0), 0);
    assert.equal(topBlock(rects, 150), 1, 'block 1 cut by the edge');
    assert.equal(topBlock(rects, 195), 2, 'in the gap after block 1');
    assert.equal(topBlock(rects, 250), 2, 'block 2 cut by the edge');
    assert.equal(topBlock(rects, 999), 3, 'past the end: the last');
    assert.equal(topBlock([], 10), 0);
  });

  it('goes page → text view → page and lands on the same block', async () => {
    const p = (text) => ({ t: 'p', r: [[text, 0]] });
    const words = (n) => Array.from({ length: n }, (_, i) => `word${i % 9}`).join(' ');
    const blocks = [{ t: 'h', l: 1, r: [['Part', 0]] }, ...Array.from({ length: 60 }, (_, i) => p(words(30 + (i % 4) * 25)))];
    const meta = { id: 'tv', title: 'Round trip', chunks: [{ start: 0, chars: 99999, blocks: blocks.length }], totalChars: 99999, toc: [] };
    globalThis.fetch = async (url) => {
      const m = /\/books\/([^/]+)(?:\/chunks\/(\d+))?$/.exec(url);
      const body = m[2] === undefined ? meta : { index: 0, blocks: structuredClone(blocks) };
      return { ok: true, json: async () => structuredClone(body) };
    };
    const r = new BookReader({ libId: 'lib', book: { id: 'tv', title: 'Round trip' }, layoutStepMs: 0 });
    await r.load();
    const L = await r._layout(0);
    await L.complete();
    assert.ok(L.pages.length > 5, 'a part of many pages');
    // The page where a block starts, as the 3D book shows it.
    const pageOf = (b) => L.pages.findLastIndex((pg) => pg.firstBlock < b || (pg.firstBlock === b && pg.firstLine === 0));
    for (let page = 0; page < L.pages.length; page++) {
      // Opening the view: scrolled to the page's first block, which is then at its top.
      const a = r.anchorOf({ c: 0, p: page });
      const rects = blocks.map((_, b) => ({ b, top: b * 100 - a.b * 100, bottom: b * 100 - a.b * 100 + 90 }));
      const top = topBlock(rects, 0);
      assert.equal(top, a.b);
      // Closing it: the 3D book opens at that block.
      const back = await r.refForAnchor({ c: 0, b: top });
      assert.equal(back.p, pageOf(a.b), `page ${page}: back on the page where block ${a.b} starts`);
      assert.ok(back.p <= page && page - back.p <= 1, `page ${page}: the same page, or the one before when the block began there`);
    }
  });
});

/**
 * Part 1 of a book shown in the view (common's shell, the library's TextView) over interaction.js's
 * trail and font sizes as they are, laid out as a browser would: the view 800 px tall at the
 * window's top, its toolbar 50, the text from 100 px down; lines of as many 40-px words as 480 px
 * holds, each 24 px tall, at text size 1 (all of it scaled with the size), the letters 4 px inside
 * the line; 12 px between blocks. Block 5 is 600 words, 50 lines at size 1: 1,200 px. The 3D book
 * and its turns are stand-ins: page p begins block p.
 */
async function tallBlockView() {
  const { Interaction } = await import('../public/js/interaction.js');
  const sizes = [0, 40, 30, 50, 20, 600, 40, 30, 60, 30, 200, 200];
  const blocks = sizes.map((n, b) => (b === 0
    ? { t: 'h', l: 1, r: [['Chapter III', 0]] }
    : { t: 'p', r: [[Array.from({ length: n }, (_, i) => `w${b}.${i}`).join(' '), 0]] }));
  const doc = fakeDocument();
  const body = doc.createElement('div');
  renderBlocks(doc, body, blocks, { c: 1 });
  const els = body.children;
  const reader = {
    fontScale: 1,
    anchorOf: (ref) => ({ c: ref.c, b: ref.p }),
    blocksOn: (ref) => ({ first: ref.p, last: ref.p }),
    refForAnchor: async (at) => ({ c: at.c, p: at.b }),
    labelOf: (ref) => `${ref.p + 1} / 9`,
    setFontScale(s) { reader.fontScale = s; },
  };
  const I = Object.assign(Object.create(Interaction.prototype), {
    state: 'read', _turnBusy: false, _following: false, _trail: [], _trailBase: 0, backHistory: null,
    book: { libId: 'lib', id: 'book' }, reader, settings: { fontScale: 1 }, toolbar: { w: 1000, set() {} },
    reduced: true, // the view's scrolls instant
    _cur: { spread: { left: { c: 1, p: 4 }, right: { c: 1, p: 5 } } },
  });
  // A turn or jump of the 3D book (in place or not): its spread, and the view following it (_afterTurn).
  const turn = async (ref, side = null) => {
    I._cur = { spread: side === 'right' ? { left: { c: ref.c, p: ref.p - 1 }, right: ref } : { left: ref, right: { c: ref.c, p: ref.p + 1 } } };
    I.textView.follow();
  };
  I._jump = (ref, side) => {
    I._readAt = null; // turned to other pages
    return turn(ref, side);
  };
  I._jumpInPlace = async (ref) => {
    await turn(ref);
    I._savePlace(); // _afterTurn's
  };
  // Each block's box and each word's line, in the text's own coordinates, at the size now.
  const layout = () => {
    const s = I.settings.fontScale;
    const perLine = Math.floor(480 / (40 * s));
    const boxes = new Map();
    const lines = new Map(); // text node → (offset → its line's top)
    let y = 100;
    for (const el of els) {
      const words = wordStarts(el);
      const n = Math.max(1, Math.ceil(words.length / perLine));
      boxes.set(el, { top: y, bottom: y + n * 24 * s });
      words.forEach(([node, at], i) => {
        if (!lines.has(node)) lines.set(node, new Map());
        lines.get(node).set(at, y + Math.floor(i / perLine) * 24 * s);
      });
      y += n * 24 * s + 12 * s;
    }
    return { boxes, lines, height: y };
  };
  const el = {
    scrollTop: 0,
    style: { setProperty() {} },
    getBoundingClientRect: () => ({ top: 0, bottom: 800, height: 800 }),
    scrollTo({ top }) { el.scrollTop = Math.max(0, Math.min(top, layout().height - 800)); },
  };
  for (const e of els) {
    e.getBoundingClientRect = () => {
      const r = layout().boxes.get(e);
      return { top: r.top - el.scrollTop, bottom: r.bottom - el.scrollTop };
    };
  }
  body.querySelectorAll = () => els; // '[data-b]': the blocks, in order
  body.querySelector = (sel) => els.find((e) => sel === `[data-b="${e.getAttribute('data-b')}"]`) ?? null;
  doc.createRange = () => ({
    setStart(node, at) { Object.assign(this, { node, at }); },
    setEnd() {},
    getBoundingClientRect() { // the word's first letter
      const s = I.settings.fontScale;
      const top = layout().lines.get(this.node).get(this.at) - el.scrollTop;
      return { top: top + 4 * s, bottom: top + 20 * s };
    },
  });
  const bar = { offsetHeight: 50, classList: { contains: () => false, remove() {} }, getBoundingClientRect: () => ({ top: 0, bottom: 50, height: 50 }) };
  const view = Object.assign(Object.create(TextView.prototype), {
    I, doc, el, $: (sel) => (sel === '.tv-body' ? body : sel === '.tv-bar' ? bar : null), tv: false,
    _open: true, part: 1, _at: null, _moved: false, _laid: null, _quiet: 0, _turning: 0, _aim: null, _self: false,
    _selfTop: null, _lastY: null, _book: 'lib\nbook', _shared: null, _showing: Promise.resolve(), _style() {}, _header() {},
  });
  I.textView = view;
  return {
    I, view, els,
    /** Where a line of a block begins in the text, at the size now. */
    lineAt: (b, line) => layout().boxes.get(els[b]).top + line * 24 * I.settings.fontScale,
    /** Where word w of block b is drawn now, in the window. */
    wordTop: (b, w) => view._rangeRect(wordStarts(els[b])[w]).top,
  };
}

describe('the text view: the reader\'s line', () => {
  it('counts a block\'s words as it shows them, a list in an item left out, and finds the first in sight', () => {
    const { box } = render([
      { t: 'p', r: [['Two words ', 0], ['in italics', 1], [' and ', 0], ['a link', 0, { at: [0, 3] }]] },
      { t: 'li', d: 1, m: '1.', r: [['One item', 0]] },
      { t: 'li', d: 2, m: '•', r: [['Inner item here', 0]] },
    ]);
    const [p, ul] = box.children;
    const words = (el) => wordStarts(el).map(([node, at]) => node.data.slice(at).split(/\s/)[0]);
    assert.deepEqual(words(p), ['Two', 'words', 'in', 'italics', 'and', 'a', 'link']);
    const item = ul.children[0];
    assert.deepEqual(words(item), ['1.', 'One', 'item'], 'the item inside it is a block of its own');
    assert.deepEqual(words(item.children[2].children[0]), ['•', 'Inner', 'item', 'here']);
    // Ten words a line, lines 30 px: the first word whose line reaches below 95 begins the fourth line.
    const bottom = (i) => 30 * (Math.floor(i / 10) + 1);
    assert.equal(firstWordBelow(100, 95, bottom), 30);
    assert.equal(firstWordBelow(100, 0, bottom), 0);
    assert.equal(firstWordBelow(100, 5000, bottom), 99, 'past the end: the last');
    assert.equal(firstWordBelow(0, 10, bottom), 0);
  });

  it('brings the reader\'s line in a tall block back to the top after A+ and A−, not the block\'s top', async () => {
    const { I, view, els, lineAt, wordTop } = await tallBlockView();
    // The reader 600 px into block 5: the toolbar's foot 10 px into its line 25 (12 words a line).
    view.el.scrollTop = lineAt(5, 25) + 10 - 50;
    view._read(); // a scroll of the reader's: the shell takes the place at the top
    assert.deepEqual(view._at, { c: 1, b: 5, w: 300 }, 'the block, and the first word in sight');
    // A+, as its click: the 3D book to the reader's place first (synced), then the size.
    await view._sync();
    await view._size(1);
    await view._showing;
    assert.equal(I.settings.fontScale, 1.1);
    assert.ok(Math.abs(wordTop(5, 300) - 50) <= 1, `A+: the reader's line just below the toolbar (${wordTop(5, 300)})`);
    assert.ok(els[5].getBoundingClientRect().top < -700, 'the block\'s top far above it');
    await view._sync();
    await view._size(-1);
    await view._showing;
    assert.equal(I.settings.fontScale, 1);
    assert.ok(Math.abs(wordTop(5, 300) - 50) <= 1, `A−: the same line (${wordTop(5, 300)})`);
    assert.deepEqual(view._at, { c: 1, b: 5, w: 300 }, 'the place kept as it was: the view\'s own scrolls are not reading');
  });

  it('brings the reader\'s line back with ↩ Back from a link, and with the browser\'s Back', async () => {
    const { I, view, els, lineAt, wordTop } = await tallBlockView();
    view.el.scrollTop = lineAt(5, 33) + 6 - 50; // 800 px into block 5, at its line 33
    view._read();
    assert.deepEqual(view._at, { c: 1, b: 5, w: 396 });
    // A link clicked in the view (renderPart's onLink): the 3D book to the reader's place, then the link.
    const click = async () => {
      await view._sync();
      await view.followLink({ at: [1, 8] });
      await view._showing;
      assert.ok(Math.abs(els[8].getBoundingClientRect().top - 50) <= 1, 'the view at the link\'s block');
    };
    await click();
    assert.deepEqual(I._trail.at(-1).view, { c: 1, b: 5, w: 396 }, 'the trail keeps the reader\'s line');
    await view._sync(); // ↩ Back's click: synced, then Back
    await view.goBack();
    await view._showing;
    assert.ok(Math.abs(wordTop(5, 396) - 50) <= 1, `↩ Back: the reader's line at the top, not block 5's (${wordTop(5, 396)})`);
    await click();
    assert.equal(await I.backTo(0), true); // the browser's Back: the popstate back to the trail's depth 0
    await view._showing;
    assert.ok(Math.abs(wordTop(5, 396) - 50) <= 1, `the browser's Back: the reader's line (${wordTop(5, 396)})`);
    assert.equal(I._trail.length, 0);
  });
});

describe('the text view: the place kept for the next time', () => {
  it('is the reader\'s line, and the view opens at it again, until the book is turned', async () => {
    const stored = new Map();
    globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: (k) => stored.delete(k) };
    try {
      const saved = () => {
        const { t, ...pos } = JSON.parse(stored.get('vrlbry:pos:lib:book'));
        assert.ok(t > 0);
        return pos;
      };
      const { I, view, lineAt } = await tallBlockView();
      // The reader's scrolling rests 600 px into block 5, which the pages shown (blocks 4 and 5) hold.
      view.el.scrollTop = lineAt(5, 25) + 10 - 50;
      view._read();
      await view._sync();
      assert.deepEqual(I._cur.spread.left, { c: 1, p: 4 }, 'the 3D book stays');
      assert.deepEqual(saved(), { c: 1, b: 5, w: 300, label: '6 / 9' }, 'the line, not the page\'s first block (4)');
      // On to another page's block: the 3D book goes there, the line kept all the same.
      view.el.scrollTop = lineAt(8, 0) - 50 + 30;
      view._read();
      await view._sync();
      assert.deepEqual(I._cur.spread.left, { c: 1, p: 8 });
      const place = saved();
      assert.deepEqual([place.c, place.b, place.w > 0], [1, 8, true]);

      // Another day: the book opened at that place (read), and the view with it.
      const next = await tallBlockView();
      Object.assign(next.view, { _open: false, _home: () => ({ focus() {} }), onOpen() {}, presenting: () => false });
      next.I._readAt = { c: place.c, b: place.b, w: place.w };
      next.I._cur = { spread: { left: { c: 1, p: 7 }, right: { c: 1, p: 8 } } }; // on the right page
      await next.view.open();
      assert.deepEqual(next.view._at, { c: 1, b: 8, w: place.w });
      assert.ok(Math.abs(next.wordTop(8, place.w) - 50) <= 1, 'the same line at the top');
      // The book turned: the place is the pages' own again.
      await next.I._jump({ c: 1, p: 2 });
      assert.deepEqual(next.I.placeRead(), { c: 1, b: 2 });
    } finally {
      delete globalThis.localStorage;
    }
  });
});

describe('the text view: ↩ Back', () => {
  it('leaves the focus on the view\'s home, not the page, once Back takes the trail\'s last step', () => {
    const doc = { activeElement: null };
    // Whatever the header sets, each element takes; focus() makes it the active one.
    const element = () => ({ hidden: false, textContent: '', value: '', setAttribute() {}, querySelector: () => element(), focus() { doc.activeElement = this; } });
    const els = new Map();
    const $ = (sel) => els.get(sel) ?? els.set(sel, element()).get(sel);
    const I = { _trail: [{ c: 0, b: 0 }] };
    const view = Object.assign(Object.create(TextView.prototype), {
      doc, $, I, tv: false, part: 0, el: { ...element(), querySelectorAll: () => [] },
      label: () => '4 / 9', progress: () => 0.4, partCount: () => 1, partWord: () => 'part',
    });
    view._header();
    assert.equal($('.tv-back').hidden, false, 'a trail: Back shown');
    $('.tv-back').focus();
    I._trail.pop(); // Back taken, within the part shown: the shell only redraws the header
    view._header();
    assert.equal($('.tv-back').hidden, true);
    assert.equal(doc.activeElement, $('.tv-title'), 'on the title, as after a Back into another part');
    // Back hidden with the focus elsewhere: it stays there.
    I._trail.push({ c: 0, b: 3 });
    view._header();
    $('.tv-toc-btn').focus();
    I._trail.pop();
    view._header();
    assert.equal(doc.activeElement, $('.tv-toc-btn'));
    // A TV's remote: the view's home is the view itself.
    view.tv = true;
    I._trail.push({ c: 0, b: 5 });
    view._header();
    $('.tv-back').focus();
    I._trail.pop();
    view._header();
    assert.equal(doc.activeElement, view.el);
  });

  it('brings the view back to the block a link was followed from (Back, the browser\'s Back), the 3D book alone to its page', async () => {
    const { Interaction } = await import('../public/js/interaction.js');
    // interaction.js's trail and jumps as they are; the reader and the 3D book's turn stand-ins: a page
    // p of a part holds its blocks 10p to 10p + 9.
    const reader = {
      fontScale: 1,
      anchorOf: (ref) => ({ c: ref.c, b: ref.p * 10 }),
      blocksOn: (ref) => ({ first: ref.p * 10, last: ref.p * 10 + 9 }),
      refForAnchor: async (at) => ({ c: at.c, p: Math.floor(at.b / 10) }),
      labelOf: (ref) => `${ref.p + 1}`,
    };
    const I = Object.assign(Object.create(Interaction.prototype), {
      state: 'read', _turnBusy: false, _following: false, _trail: [], _trailBase: 0, backHistory: null,
      book: { libId: 'lib', id: 'book' }, reader, settings: { fontScale: 1 }, toolbar: { w: 1000, set() {} },
      _cur: { spread: { left: { c: 1, p: 0 }, right: { c: 1, p: 1 } } },
    });
    const jumps = [];
    I._jump = async (ref, side) => { // the spread with that page on its side; the view follows it (_afterTurn)
      jumps.push({ ref, side });
      I._cur = { spread: side === 'right' ? { left: { c: ref.c, p: ref.p - 1 }, right: ref } : { left: ref, right: { c: ref.c, p: ref.p + 1 } } };
      I.textView.follow();
    };
    // The view (common's shell, the library's TextView) open on part 1, the reader 13 blocks down: block
    // 13 at its top, as the shell has it, on the spread's right page (blocks 10 to 19).
    const shown = [];
    const view = Object.assign(Object.create(TextView.prototype), {
      I, tv: false, _open: true, part: 1, _at: { c: 1, b: 13 }, _moved: false, _laid: null, _quiet: 0, _turning: 0,
      _aim: null, _book: 'lib\nbook', _shared: null, _style() {}, _header() {},
      _show(place) { shown.push(place); view._at = place; }, // as _showNow puts it at the place
    });
    I.textView = view;
    // A link clicked in the view (renderPart's onLink): the 3D book brought to the reader's place (shown
    // there already), then the link followed.
    const click = async () => {
      await view._sync();
      await view.followLink({ at: [17, 649] });
      assert.deepEqual(shown.at(-1), { c: 17, b: 649 }, 'the view at the link\'s block');
    };
    await click();
    assert.deepEqual(I._trail.at(-1).view, { c: 1, b: 13 }, 'the trail keeps the view\'s place');
    await I.goBack();
    assert.deepEqual(shown.at(-1), { c: 1, b: 13 }, 'Back: the block it left, not its page\'s first (block 0)');
    assert.deepEqual(jumps.at(-1), { ref: { c: 1, p: 0 }, side: 'left' }, 'the 3D book on the spread it showed');
    // The browser's Back (back-history.js): the popstate back to the trail's depth 0.
    await click();
    assert.equal(await I.backTo(0), true);
    assert.deepEqual(shown.at(-1), { c: 1, b: 13 }, 'the browser\'s Back: the block it left');
    // At another font size the 3D book goes to the view's place too, not to where its page began.
    await click();
    I.settings.fontScale = 1.25;
    await I.goBack();
    assert.deepEqual(shown.at(-1), { c: 1, b: 13 });
    assert.deepEqual(jumps.at(-1), { ref: { c: 1, p: 1 }, side: null }, 'the page of block 13');
    I.settings.fontScale = 1;
    // The view closed before Back: the 3D book alone goes to its page, as from a link of its own.
    I._cur = { spread: { left: { c: 1, p: 0 }, right: { c: 1, p: 1 } } };
    await click();
    view._open = false;
    const n = shown.length;
    await I.goBack();
    assert.deepEqual(jumps.at(-1), { ref: { c: 1, p: 0 }, side: 'left' });
    assert.equal(shown.length, n, 'nothing shown in the closed view');
    await I.followLink({ at: [17, 649] });
    assert.equal(I._trail.at(-1).view, undefined, 'a link of the 3D page: no view place');
    await I.goBack();
    assert.deepEqual(jumps.at(-1), { ref: { c: 1, p: 0 }, side: 'left' });
  });

  it('follows a link pressed while the 3D book is still on its way to where the reader scrolled', async () => {
    const { Interaction } = await import('../public/js/interaction.js');
    const reader = { refForAnchor: async (at) => ({ c: at.c, p: Math.floor(at.b / 10) }), blocksOn: (ref) => ({ first: ref.p * 10, last: ref.p * 10 + 9 }) };
    const I = Object.assign(Object.create(Interaction.prototype), {
      state: 'read', _turnBusy: false, _cur: { spread: { left: { c: 1, p: 0 }, right: { c: 1, p: 1 } } }, reader,
    });
    const drawn = [];
    let release = [];
    I._jumpInPlace = async (ref) => { // a slow device's: under way until let go
      I._turnBusy = true;
      drawn.push(ref.p);
      await new Promise((r) => release.push(r));
      I._cur = { spread: { left: ref, right: { c: ref.c, p: ref.p + 1 } } };
      I._turnBusy = false;
    };
    const step = async () => { await new Promise((r) => setImmediate(r)); release.splice(0).forEach((r) => r()); await new Promise((r) => setImmediate(r)); };
    const done = [];
    const ask = (b) => I.jumpToAnchor({ c: 1, b }, { inPlace: true }).then((moved) => done.push([b, moved, I._turnBusy, I._cur.spread.left.p]));
    // The reader's scrolling rested at block 40, then at 60 and at 85, where they press a link.
    ask(40);
    await new Promise((r) => setImmediate(r));
    ask(60);
    ask(85);
    assert.deepEqual(done, [], 'all of them wait for the book');
    await step();
    await step();
    assert.deepEqual(drawn, [4, 8], 'on to the last place asked for, the one between left out');
    assert.deepEqual(done.sort((a, b) => a[0] - b[0]), [[40, true, false, 8], [60, true, false, 8], [85, true, false, 8]], 'each ends with the book there, and free');
    assert.equal(I._placing, null);
    // Asked for again on the way to the same place: once is enough.
    drawn.length = done.length = 0;
    ask(13);
    await new Promise((r) => setImmediate(r));
    ask(15);
    await step();
    await step();
    assert.deepEqual([drawn, done.length], [[1], 2]);
    // While a page turns (its turn, not a place's), as before: passed over, so a held key's turns don't pile up.
    I._turnBusy = true;
    assert.equal(await I.jumpToAnchor({ c: 1, b: 99 }, { inPlace: true }), false);
  });
});

describe('the text view: its themes', () => {
  it('has the reader\'s paper, ink and link colours in each theme of common\'s shell, each its color-scheme', () => {
    const block = (sel) => {
      const i = TEXT_VIEW_CSS.indexOf(`${sel} {`);
      assert.ok(i >= 0, sel);
      return TEXT_VIEW_CSS.slice(i, TEXT_VIEW_CSS.indexOf('}', i));
    };
    const vars = (text) => Object.fromEntries([...text.matchAll(/--tv-(paper|ink|link): (#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
    const css = { paper: block('.tv-view'), sepia: block('.tv-view[data-theme="sepia"]'), night: block('.tv-view[data-theme="night"]') };
    for (const name of Object.keys(THEMES)) {
      assert.deepEqual(vars(css[name]), { paper: THEMES[name].paper, ink: THEMES[name].ink, link: THEMES[name].link }, name);
    }
    // The select, slider and scroll bar drawn for the paper: light on paper (and sepia, which keeps it), dark at night.
    assert.match(css.paper, /color-scheme: light/);
    assert.doesNotMatch(css.sepia, /color-scheme/);
    assert.match(css.night, /color-scheme: dark/);
  });

  it('leaves the themes to the shell: style.css sets none of their colours', () => {
    const css = fs.readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /--tv-(paper|ink|link|rule):/, 'a theme of its own would override common\'s');
  });
});
