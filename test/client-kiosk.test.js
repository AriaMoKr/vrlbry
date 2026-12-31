// The kiosk's Kiwix tab (public/js/interaction.js) and a restored scene's Kiwix dialog
// (public/js/ui/overlay.js): Kiwix's catalogue is read only once a visitor asks for it (SPEC §2.6,
// §5.6). In Node, with common's Panel on a stub canvas and a catalogue that counts its lists.
// Also what a scene says of the page's menus when the help it is saved from is opened by keyboard.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import './helpers/vendor.js'; // the page's ../vendor/common/panel.js

globalThis.document ??= {
  createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => new Proxy({}, { get: () => () => ({ width: 0 }) }) }),
};
const { Panel } = await import('../public/vendor/common/panel.js');
const { Interaction } = await import('../public/js/interaction.js');
const { Overlay } = await import('../public/js/ui/overlay.js');

/** A catalogue as local/kiwix.js's, keeping which lists it was asked for. */
function catalogue() {
  const lists = [];
  const waiting = [];
  return {
    lists,
    get asked() { return lists.length > 0; },
    whenAsked(f) { waiting.push(f); },
    async view(kind, lang) {
      lists.push(`${kind} ${lang}`);
      for (const f of waiting.splice(0)) queueMicrotask(f);
      return { entries: [], languages: [{ code: 'eng', name: 'English', count: 1 }] };
    },
  };
}

/** The kiosk as a page has it once Kiwix's library is there (main.js setKiwix), nothing pressed. */
function kiosk() {
  const catalog = catalogue();
  const prefs = { kind: 'gutenberg', lang: 'eng' };
  const I = Object.assign(Object.create(Interaction.prototype), {
    kiosk: new Panel({ width: 1, height: 1, pxPerMeter: 1000 }),
    libraries: [], booksByLib: {}, settings: {}, controls: { presenting: false }, wayOut: { label: 'Hallway' }, staticSite: true,
    _kioskTab: 'shelves', _kioskTabPicked: false, _kiwixAsked: false,
    _search: { q: '', results: [], pending: false, token: 0, timer: 0 },
  });
  I.setKiwix({ catalog, prefs: () => prefs, setPrefs: (p) => Object.assign(prefs, p), isOpen: () => false }, () => {});
  return { I, catalog, shows: (id) => !!I.kiosk.get(id), press: (id) => I.kiosk.get(id).onClick() };
}
const settled = () => new Promise((r) => setTimeout(r, 0));

describe('the kiosk\'s Kiwix tab: read only once asked for', () => {
  it('opens on the tab with a button in the list\'s place, and reads nothing', async () => {
    const { I, catalog, shows } = kiosk();
    assert.equal(I._kioskTab, 'kiwix');
    I.updateLibraries([]); // drawn again as the libraries change
    await settled();
    assert.deepEqual(catalog.lists, []);
    assert.equal(shows('kiwix-show'), true);
    assert.equal(shows('kiwix-lang'), false);
  });

  it('reads nothing for a scene restored on the tab', async () => {
    const { I, catalog, shows, press } = kiosk();
    press('tab-search');
    await I.restoreUi({ kiosk: { tab: 'kiwix' } });
    await settled();
    assert.equal(I._kioskTab, 'kiwix');
    assert.deepEqual(catalog.lists, []);
    assert.equal(shows('kiwix-show'), true);
  });

  for (const [what, id, list] of [['its button', 'kiwix-show', 'gutenberg eng'], ['the tab', 'tab-kiwix', 'gutenberg eng'], ['a kind', 'kiwix-kind-wikipedia', 'wikipedia eng']]) {
    it(`reads the list once ${what} is pressed`, async () => {
      const { catalog, shows, press } = kiosk();
      press(id);
      await settled();
      assert.deepEqual(catalog.lists, [list]);
      assert.equal(shows('kiwix-show'), false);
      assert.equal(shows('kiwix-lang'), true);
    });
  }

  it('lists without a press once the card\'s dialog has asked, if it is on the tab', async () => {
    const on = kiosk();
    await on.catalog.view('gutenberg', 'eng'); // as the dialog
    await settled();
    assert.equal(on.shows('kiwix-lang'), true, 'the list in the button\'s place');
    const off = kiosk();
    off.press('tab-search');
    let drawn = 0;
    off.I._fillKiosk = () => { drawn++; };
    await off.catalog.view('gutenberg', 'eng');
    await settled();
    assert.equal(drawn, 0, 'another tab is left as it is');
  });
});

describe('a scene saved with Kiwix\'s dialog open', () => {
  it('opens it again only once this visit has asked, and keeps its kind and language', () => {
    for (const asked of [false, true]) {
      const did = [];
      let prefs = { kind: 'gutenberg', lang: 'eng' };
      const _kiwix = { _catalog: { asked }, _prefs: () => prefs, _setPrefs: (p) => { prefs = p; }, show: () => did.push('show'), hide: () => did.push('hide') };
      Overlay.prototype.restoreUi.call({ _kiwix }, { kiwix: { kind: 'wikipedia', lang: 'deu' } });
      assert.deepEqual(did, [asked ? 'show' : 'hide']);
      assert.deepEqual(prefs, { kind: 'wikipedia', lang: 'deu' });
    }
  });
});

describe('the page a scene or debug report describes (SPEC §5.6)', () => {
  const searching = { search: { q: 'ban', open: true } };
  const before = { search: { q: '', open: false } };
  /** What the help keeps of the page when a click with this `detail` opens it. */
  const kept = (detail, pressed) => {
    const on = {};
    const page = { $: (sel) => (on[sel] ??= {}), _uiBeforeClick: pressed, uiState: () => searching, _uiAtClick: Overlay.prototype._uiAtClick, showHelp: () => {} };
    bindHelp.call(page);
    on['.ov-help-btn'].onclick({ detail });
    return page._uiAtHelp;
  };
  // The page's own handler of "?", taken from the overlay's constructor (which needs a real page).
  const source = Overlay.toString().match(/this\.\$\('\.ov-help-btn'\)\.onclick = [\s\S]*?\n    \};/)[0];
  const bindHelp = new Function(source);

  it('is the page before a mouse\'s or finger\'s press, which closes the search\'s results', () => {
    assert.equal(kept(1, before), before);
    assert.equal(kept(2, before), before);
  });

  it('is the page as it is for the keyboard, whatever was pressed before', () => {
    assert.equal(kept(0, before), searching);
  });

  it('is the page as it is when nothing has been pressed', () => {
    assert.equal(kept(0, undefined), searching);
    assert.equal(kept(1, undefined), searching);
  });
});
