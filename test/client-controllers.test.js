// The VR controllers' models (public/controllers/, SPEC §5.4): the site's own, so that entering VR
// asks no other host. Which model a controller gets is three's choice (motion-controllers), made
// here on the site's files as in the page.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { fetchProfile } from '../node_modules/three/examples/jsm/libs/motion-controllers.module.js';

const PUBLIC = new URL('../public/', import.meta.url);
const CONTROLS = new URL('js/xr/controls.js', PUBLIC);
/** The folder the page gives three, as its module resolves it. */
const given = /new XRControllerModelFactory\(\)\.setPath\(new URL\('([^']+)', import\.meta\.url\)\.href\)/.exec(fs.readFileSync(CONTROLS, 'utf8'))?.[1];
const FOLDER = given && new URL(given, CONTROLS).href;

describe('the VR controllers\' models', () => {
  const real = globalThis.fetch;
  before(() => {
    globalThis.fetch = async (url) => {
      const file = new URL(url);
      assert.equal(file.protocol, 'file:', `only the site's own files, not ${url}`);
      return fs.existsSync(file) ? { ok: true, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) } : { ok: false, statusText: 'Not Found' };
    };
  });
  after(() => { globalThis.fetch = real; });

  it('come from the site: the page gives three a folder of its own', () => {
    assert.equal(FOLDER, new URL('controllers', PUBLIC).href);
    const from = [];
    for (const f of fs.readdirSync(new URL('js/', PUBLIC), { recursive: true })) {
      if (!f.endsWith('.js')) continue;
      const code = fs.readFileSync(new URL(`js/${f.replaceAll('\\', '/')}`, PUBLIC), 'utf8');
      if (/new XRControllerModelFactory\((?!\)\.setPath\()/.test(code)) from.push(f);
    }
    assert.deepEqual(from, [], 'one without setPath reads three\'s default address, on jsDelivr');
  });

  // What each controller calls itself, the most exact name first, as the headsets' browsers give it.
  const GENERIC = 'generic-trigger-squeeze-thumbstick';
  for (const [whose, says, profile] of [
    ['a Quest 3\'s', ['meta-quest-touch-plus', 'oculus-touch-v3', 'oculus-touch', GENERIC], 'meta-quest-touch-plus'],
    ['a Quest 3\'s newer', ['meta-quest-touch-plus-v2', 'meta-quest-touch-plus', 'oculus-touch-v3', GENERIC], 'meta-quest-touch-plus'],
    ['a Quest 2\'s', ['oculus-touch-v3', 'oculus-touch-v2', 'oculus-touch', GENERIC], 'oculus-touch-v3'],
  ]) {
    it(`${whose} controllers have theirs, one for each hand`, async () => {
      const files = [];
      for (const handedness of ['left', 'right']) {
        const got = await fetchProfile({ profiles: says, handedness }, FOLDER, 'generic-trigger');
        assert.equal(got.profile.profileId, profile);
        const model = fs.readFileSync(new URL(got.assetPath));
        assert.equal(model.toString('latin1', 0, 4), 'glTF');
        assert.equal(model.readUInt32LE(8), model.length, 'whole');
        const json = JSON.parse(model.toString('utf8', 20, 20 + model.readUInt32LE(12)));
        assert.deepEqual([...json.buffers, ...json.images].filter((x) => x.uri), [], 'nothing it names is outside it');
        files.push(got.assetPath);
      }
      assert.notEqual(files[0], files[1]);
    });
  }

  it('another\'s has none, and keeps the simple one', async () => {
    await assert.rejects(fetchProfile({ profiles: ['valve-index', 'generic-trigger-squeeze-touchpad-thumbstick'], handedness: 'left' }, FOLDER, 'generic-trigger'), /No matching profile/);
  });

  it('have their licence beside them', () => {
    assert.match(fs.readFileSync(new URL('controllers/LICENSE.md', PUBLIC), 'utf8'), /MIT License[\s\S]+Amazon/);
  });
});
