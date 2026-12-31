// Chosen books of ZIM files, as large as these come, pre-rendered into a built site: the app needs only
// the books it has, and Kiwix's files of novels are 12 GB and more each. A file on Kiwix's mirror is
// read where it is, the list of its books and the chosen ones only; its files stay as Kiwix has them.
//   node android/books.mjs <list> <site>     (build.sh does it when it is given a list, not a folder)
// A line of the list is a ZIM file, by its path or its address, and the books to take from it by their
// Project Gutenberg numbers; # begins a remark. Each file is a library of its own in the app.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../server/platform-node.js';
import { ArchiveLibrary } from '../public/js/core/library.js';
import { HttpSource } from '../public/js/core/zim/http-source.js';
import { each, prerender } from '../tools/build-pages.mjs';

/** A file read over the network: in small blocks, and the books' own files not looked up all at once (CLAUDE.md, "Remote ZIMs"). */
const REMOTE = { bookLookups: 500, archiveOptions: { blockBytes: 8 * 1024, wholeClusterBytes: 0, wholeCompressedBytes: 4 * 1024 * 1024 } };

/** @param {string} text a list @returns {{ zim: string, books: string[] }[]} */
export function parseList(text) {
  return text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '').trim()).filter(Boolean).map((line) => {
    const m = /^(.+\.zim)((?:\s+\d+)+)$/i.exec(line);
    if (!m) throw new Error(`not a ZIM file and the numbers of its books: ${line}`);
    return { zim: m[1], books: [...new Set(m[2].trim().split(/\s+/))] };
  });
}

/** Where what is read over the network is kept: a build done again, or one cut off, asks only for the rest. */
const KEPT = fileURLToPath(new URL('build/read', import.meta.url));

/** A file on the web, each part read of it kept in `dir` under the file's edition (the reads repeat exactly). @param {string} url @param {string} dir */
async function keptSource(url, dir) {
  const source = await HttpSource.open(url, { timeoutMs: 120_000, retries: 5 }); // the edition there now; the mirror is slow at times
  if (!source.lastModified) return source;
  const folder = path.join(dir, `${source.name}-${source.size}-${Date.parse(source.lastModified)}`);
  mkdirSync(folder, { recursive: true });
  return {
    name: source.name,
    size: source.size,
    async read(/** @type {number} */ position, /** @type {number} */ length) {
      const file = path.join(folder, `${position}-${length}`);
      if (existsSync(file)) return readFileSync(file);
      const bytes = await source.read(position, length);
      writeFileSync(`${file}.part`, bytes);
      renameSync(`${file}.part`, file); // whole, or not there
      return bytes;
    },
    close: () => source.close(),
  };
}

/** The library of a ZIM file with only the books of these numbers, in this order. @param {string} zim @param {string[]} ids @param {{ kept?: string }} [o] */
export async function openChosen(zim, ids, { kept = KEPT } = {}) {
  const web = /^https?:/.test(zim);
  const lib = await ArchiveLibrary.open(web ? await keptSource(zim, kept) : zim, { log() {}, warn: console.warn, ...(web ? REMOTE : {}) });
  const all = new Map((await lib.books()).map((b) => [String(b.id), b]));
  const none = ids.filter((id) => !all.has(id));
  if (none.length) {
    await lib.close();
    throw new Error(`${zim} has no book ${none.join(', ')}`);
  }
  await each(ids, 6, (id) => lib.content(id)); // a long list's say what files they have only once opened
  const chosen = ids.map((id) => /** @type {any} */ (all.get(id)));
  lib.books = async () => chosen;
  return lib;
}

/** Pre-renders a list's books into the site in `out`. @param {ReturnType<typeof parseList>} list @param {string} out @param {{ log?: (s: string) => void }} [o] */
export async function renderList(list, out, { log = console.log } = {}) {
  const libs = [];
  for (const { zim, books } of list) {
    log(`Reading ${books.length} books of ${zim}…`);
    libs.push(await openChosen(zim, books));
  }
  const library = {
    generation: 0,
    list: () => libs,
    get: (/** @type {string} */ id) => libs.find((l) => l.id === id),
    close: () => Promise.all(libs.map((l) => l.close())),
  };
  return prerender(null, out, { log, library });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [list, site] = process.argv.slice(2);
  if (!list || !site) throw new Error('node android/books.mjs <list> <site>');
  const st = await renderList(parseList(readFileSync(list, 'utf8')), path.resolve(site));
  console.log(`  ${st.libraries} libraries, ${st.books} books, ${st.chunks} chunks, ${st.images} images`);
}
