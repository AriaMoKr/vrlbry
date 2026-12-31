// The RG353V app's packer (android/pack.mjs): what the handheld's Chrome 83 can't read, put in what
// it can; and its books, chosen out of ZIM files (android/books.mjs). The app itself is built by
// android/build.sh and tried on the handheld.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openChosen, parseList, renderList } from '../android/books.mjs';
import { packPage, packScript, packStyle, resolveImport, unlist } from '../android/pack.mjs';
import { startRangeServer } from './helpers/range-server.js';
import { writeGutenbergZim, writePapersGutenbergZim } from './helpers/zim-fixtures.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('imports: the import map\'s paths, with the built site\'s version tags', () => {
  const imports = { three: './vendor/three/build/three.module.js?v=1', 'three/addons/': './vendor/three/examples/jsm/' };
  assert.equal(resolveImport('three', 'js/world/room.js', imports), '../../vendor/three/build/three.module.js?v=1');
  assert.equal(resolveImport('three/addons/utils/A.js', 'js/main.js', imports), '../vendor/three/examples/jsm/utils/A.js');
  assert.equal(resolveImport('./api.js?v=2', 'js/main.js', imports), './api.js?v=2');
  assert.throws(() => resolveImport('trystero', 'js/main.js', imports), /not in the import map/);
});

test('scripts: ES2020, no emulator, and the functions Chrome 83 lacks named', () => {
  const { code, newer } = packScript(`
    import * as THREE from 'three';
    if (params.get('xr') === 'emulate') { await import('./iwer.js'); }
    class A { #n = 1; static { A.x = 1; } get n() { return this.#n; } }
    a ??= b; c ||= d;
    const w = new Worker(new URL('./worker.js?v=1', import.meta.url), { type: 'module' });
    console.log(list.at(-1), Object.hasOwn(a, 'b'));
    const NOTE_CSS = \`.a { inset: 0; }\`;`, 'js/main.js', { three: './vendor/three.js' });
  assert.doesNotMatch(code, /\?\?=|\|\|=|#n|static \{|emulate|await|inset/);
  assert.match(code, /from '\.\.\/vendor\/three\.js'/);
  assert.match(code, /new URL\('\.\/worker\.js\?v=1', import\.meta\.url\)/);
  assert.match(code, /top: 0; right: 0; bottom: 0; left: 0/);
  assert.deepEqual(newer.sort(), ['at', 'hasOwn']);
  assert.throws(() => packScript('await x;', 'a.js'), /top level/);
});

test('selectors: :is() and :not() without their lists', () => {
  assert.deepEqual(unlist('html.tv :is(.a, .b c) d'), ['html.tv .a d', 'html.tv .b c d']);
  assert.deepEqual(unlist(':focus:not(canvas, .tv-view)'), [':focus:not(canvas):not(.tv-view)']);
  assert.deepEqual(unlist('.a:is(.b:not(.c, .d), .e):hover'), ['.a.b:not(.c):not(.d):hover', '.a.e:hover']);
  assert.deepEqual(unlist('.a:not(.b)'), ['.a:not(.b)']);
  assert.throws(() => unlist('.a:is(b, .c)'), /can't follow/);
});

test('styles: a flex box\'s gap as margins, :focus-visible by keys, and what is passed over told', () => {
  const missed = [];
  const css = packStyle(`
    .row { display: flex; gap: 6px; }
    .wrap { display: flex; flex-wrap: wrap; gap: 4px 8px; }
    button:focus-visible { outline: 0; }
    :where(#o) > * { color: red; }
    @media (max-width: 9px) { .x:is(.a, .b) { inset: 1px 2px; height: 50dvh; } }`, (rule) => missed.push(rule));
  assert.match(css, /\.row > \* \+ \* \{ margin-left: 6px; \}/);
  assert.match(css, /\.wrap > \* \{ margin-right: 8px; margin-bottom: 4px; \}/);
  assert.match(css, /html\.by-keys button:focus \{ outline: 0; \}/);
  assert.match(css, /\.x\.a, \.x\.b \{ top: 1px; right: 2px; bottom: 1px; left: 2px; height: 50vh; \}/);
  assert.deepEqual(missed, [':where(#o) > *']);
});

test('the site\'s own page and stylesheet pack', () => {
  const css = packStyle(read('public/css/style.css'));
  assert.doesNotMatch(css, /:is\(|:where\(|:has\(|inset:|focus-visible|dvh/);
  const html = packPage(read('public/index.html'), { head: '<link rel="stylesheet" href="handheld.css">', body: '<script type="module" src="handheld.js"></script>' });
  assert.doesNotMatch(html, /importmap/);
  assert.ok(html.indexOf('compat.js') < html.indexOf('style.css') && html.indexOf('style.css') < html.indexOf('handheld.css'));
  assert.ok(html.indexOf('js/main.js') < html.indexOf('handheld.js'));
});

test('books: a list of ZIM files and numbers', () => {
  assert.deepEqual(parseList('# mine\n\nC:/my files/a.zim 11 35  11 # two\r\nhttps://x.org/zim/b.zim 5\n'), [
    { zim: 'C:/my files/a.zim', books: ['11', '35'] }, { zim: 'https://x.org/zim/b.zim', books: ['5'] }]);
  assert.throws(() => parseList('a.zim'), /not a ZIM file and the numbers/);
  assert.throws(() => parseList('a.zim Alice'), /not a ZIM file and the numbers/);
});

test('books: only the chosen ones are pre-rendered, in the list\'s order, with their pictures', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vrlbry-android-'));
  try {
    const old = path.join(tmp, 'old.zim'), papers = path.join(tmp, 'papers.zim'), site = path.join(tmp, 'site');
    writeGutenbergZim(old);
    writePapersGutenbergZim(papers);
    const all = async (/** @type {string} */ zim) => {
      const lib = await openChosen(zim, []);
      await lib.close();
      return lib;
    };
    assert.deepEqual(await (await all(old)).books(), []);
    await assert.rejects(openChosen(papers, ['301', '999999']), /has no book 999999/);
    const stats = await renderList([{ zim: papers, books: ['303', '301'] }], site, { log() {} });
    assert.equal(stats.libraries, 1);
    assert.equal(stats.books, 2);
    const read = (/** @type {string} */ f) => JSON.parse(readFileSync(path.join(site, 'api', f), 'utf8'));
    const { libraries, static: still } = read('libraries');
    assert.equal(still, true);
    assert.equal(libraries[0].bookCount, 2);
    const { books } = read('library/papers/books.json');
    assert.deepEqual(books.map((/** @type {any} */ b) => b.id), ['303', '301']);
    for (const b of books) {
      assert.ok(read(`library/papers/books/${b.id}/index.json`).chunks.length > 0);
      if (b.cover) assert.ok(readFileSync(path.join(site, ...b.cover.split('/').map(decodeURIComponent))).length > 0, b.cover);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('books: a file on the web is read in parts, and what was read is not asked for again', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vrlbry-android-'));
  const web = await startRangeServer();
  try {
    const file = path.join(tmp, 'papers.zim'), kept = path.join(tmp, 'read');
    writePapersGutenbergZim(file);
    const { url, route } = web.serve(file);
    const open = async () => {
      const before = web.requests.length;
      const lib = await openChosen(url, ['303', '301'], { kept });
      const got = { id: lib.id, titles: (await lib.books()).map((b) => b.title), first: await lib.chunk('303', 0), asked: 0 };
      await lib.close();
      return { ...got, asked: web.requests.length - before };
    };
    const once = await open();
    assert.equal(once.id, 'papers');
    assert.equal(once.titles.length, 2);
    assert.ok(once.asked > 1);
    assert.ok(web.requests.every((r) => r.range), 'never the whole file');
    assert.deepEqual(await open(), { ...once, asked: 1 }); // which edition is there now
    route.lastModified = 'Sun, 11 Oct 2026 00:00:00 GMT'; // a new one: nothing of the old is used
    assert.deepEqual(await open(), once);
  } finally {
    await web.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the page still has what the handheld\'s script and styles reach into', () => {
  const script = read('android/web/handheld.js');
  const styles = read('android/web/handheld.css');
  const reached = {
    'public/js/main.js': ['renderer', 'camera', 'world', 'controls', 'interaction', 'overlay', 'settings', 'together'],
    'public/js/interaction.js': ['_hitTest', '_hoveredBook', 'pick', 'state', 'inCard', 'tocPanel', 'textView', 'book', 'cameBack'],
    'public/js/ui/overlay.js': ['dialog', 'showToast', 'showHelp', 'setRemote', '_renderHint', '_renderHelp', '_tvCard', '_tvList',
      'ov-hint', 'ov-help-body', 'ov-search', 'ov-textview-pref', 'ov-comfort-vignette', 'ov-comfort-seated', 'ov-reading', 'ov-bookout'],
    'public/js/ui/text-view.js': ['renderPart'],
    'node_modules/common/src/text-view.js': ['isOpen', 'onOpen', 'linkHere', 'tocOpen', 'closeToc', 'tv-col', 'tv-title', 'tv-prev', 'tv-next', 'tv-smaller', 'tv-bigger', 'tv-theme-sel', 'tv-toc-btn'],
    'node_modules/common/src/tv.js': ['hallwayTV', 'menu', 'back'],
    'public/js/xr/controls.js': ['aimPointer', 'yaw'],
    'public/js/world/world.js': ['_footprints', 'shelves'],
    'public/js/world/shelves.js': ['footprints', 'halfD'],
    'public/js/together.js': ['resume'],
  };
  const has = (text, name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text);
  for (const [file, names] of Object.entries(reached)) {
    const text = read(file);
    for (const name of names) {
      assert.ok(has(script, name), `handheld.js no longer uses ${name}: take it off this list`);
      assert.ok(has(text, name), `${file} has no ${name}, which handheld.js uses`);
    }
  }
  // Every class of the page's that the two name is one the page still has.
  const page = ['public/js/ui/overlay.js', 'public/js/ui/text-view.js', 'public/js/ui/kiwix-dialog.js', 'public/css/style.css', 'public/index.html', 'node_modules/common/src/text-view.js'].map(read).join('\n');
  const classes = new Set([...`${script}\n${styles}`.matchAll(/(?<![\w-])((?:ov|tv)-[a-z][a-z-]*)(?![\w-])/g)].map((m) => m[1]));
  assert.ok(classes.size > 20, `only ${classes.size} classes found`);
  for (const name of classes) assert.ok(has(page, name), `the page has no ${name}`);
});
