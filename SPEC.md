# vrlbry — specification

A WebXR virtual library. A Node.js server scans a directory (default: the current working
directory) for `*.zim` files, exposes their books over a small HTTP API, and serves a Three.js
WebXR client that shows the books on bookshelves in a 3D library room. You can browse the shelves,
pull a book out, look at its cover, open it and read it page by page — in a VR headset (Quest
etc.), on a desktop (mouse + keyboard), or on a phone (touch).

This document is the contract between modules. Section numbers are referenced from code comments.
If you must deviate, keep the deviation minimal and report it.

---

## 1. Ground rules

- **Runtime:** Node.js ≥ 22.15 (uses built-in `zlib.zstdDecompress`). ES modules everywhere
  (`"type": "module"`). No build step, no bundler. Types are JSDoc, which tsc checks a file at a time
  (`tsconfig.json`: a file with `// @ts-check`; `npm test` runs it), never compiled.
- **Dependencies (already installed):** `three@0.186` (client), `htmlparser2@12` (server HTML
  parsing), `selfsigned@5` (server `--https`), dev: `iwer@2.5` (WebXR emulation for testing),
  `typescript@5.9` and `@types/three` (the type check).
  Do not add other runtime dependencies. Node built-ins only otherwise.
- **Client** is plain ES modules served from `public/`. Three.js is loaded through an import map:
  `"three": "/vendor/three/build/three.module.js"`, `"three/addons/": "/vendor/three/examples/jsm/"`.
  The app must work fully **offline**: nothing is fetched from a CDN (the controllers' GLB models
  ship with the site, §5.4), and what it reads from other hosts is optional and degrades gracefully.
- **Tests:** `npm test` = `node --test "test/*.test.js"` (built-in `node:test` + `node:assert/strict`). Test files are
  `test/*.test.js`. Tests that need the real ZIM in the repo root must `skip` when it is absent.
- **Style:** small focused modules, JSDoc on exported functions, 2-space indent, single quotes,
  semicolons. Comment *why*, not *what*.
- **Platform:** must work on Windows, macOS, Linux (use `path`, never hard-coded separators).

## 2. Data source: ZIM files

### 2.1 ZIM format essentials (openZIM spec, versions 5 and 6.x)

Header (little-endian, 80 bytes): `magic u32 = 0x044D495A`, `major u16`, `minor u16`,
`uuid 16B`, `entryCount u32`, `clusterCount u32`, `urlPtrPos u64`, `titlePtrPos u64`,
`clusterPtrPos u64`, `mimeListPos u64`, `mainPage u32` (0xFFFFFFFF = none), `layoutPage u32`,
`checksumPos u64`.

- MIME list at `mimeListPos`: NUL-terminated strings, ended by an empty string.
- URL pointer list: `entryCount × u64` file offsets of directory entries, **sorted by
  namespace char then URL, byte-wise on UTF-8**. Exact lookup = binary search.
- Directory entry: `mimetype u16`, `parameterLen u8`, `namespace char`, `revision u32`, then
  - redirect (`mimetype == 0xFFFF`): `redirectIndex u32`;
  - linktarget/deleted (`0xFFFE`/`0xFFFD`): nothing;
  - otherwise: `clusterNumber u32`, `blobNumber u32`;
  then `url\0`, `title\0` (empty title ⇒ title = url), then `parameterLen` bytes.
- Cluster pointer list: `clusterCount × u64`. A cluster runs from its offset to the next higher
  known offset (next cluster, or one of the section positions / file end). A section position
  can lie inside a cluster: libzim 7 (ZIM 6.1) stores the title pointer list as the blob of
  `X/listing/titleOrdered/v0`, uncompressed, and points `titlePtrPos` at it; so an uncompressed
  cluster that runs up to a section position takes its end from its last offset, bounded by the
  next cluster or the file end. Cluster byte 0:
  low nibble = compression (0 or 1 none, 2 zlib, 3 bzip2 (unsupported → error), 4 xz/LZMA2,
  5 zstd); bit `0x10` = extended (u64 blob offsets instead of u32). After that byte: offset table
  (first offset / offsetSize = number of offsets = blobCount + 1), then blob data; blob *n* =
  `data[off[n] .. off[n+1])` with offsets relative to the start of the (decompressed) offset table.
- **Namespaces.** New scheme (`minor ≥ 1` files written by libzim 7+): all content in `C`,
  metadata in `M`, `W/mainPage` redirect, `X` = indexes. Old scheme: articles `A`, images `I`,
  assets `-`, metadata `M`. Readers must handle both.

### 2.2 The Gutenberg ZIM layout (gutenberg2zim 3.x — the file in this repo; papers2zim below)

Reference file: `gutenberg_en_lcc-pe_2026-03.zim` (ZIM 6.3, 6926 entries, clusters
uncompressed or zstd, 258 books). Facts verified by inspection:

- Metadata `M/Title` = "Project Gutenberg Library", `M/Description` = "English language",
  `M/LongDescription`, `M/Language` = "eng", `M/Date`, `M/Creator`, `M/Publisher`, `M/Name`,
  `M/Scraper` = "gutenberg2zim-3.0.1", `M/Tags`, illustration `M/Illustration_48x48@1` (PNG).
- Book index: `C/full_by_popularity.js` (also `full_by_title.js`, per-author `auth_<id>_by_*.js`,
  per-shelf `lcc_shelf_<X>_by_*.js`), content
  `var json_data = [[title, author, formats, bookId, lccShelf], ...];` in popularity order
  (first = most popular). `formats` is a 3-char flag string: `[html, epub, pdf]`, e.g. `"110"` =
  HTML + EPUB, `"010"` = EPUB only (2 books in this file have no HTML).
  `C/authors.js`: `var authors_json_data = [[name, authorId], ...];`
  `C/lcc_shelves.js`: `var lcc_shelves_json_data = ["PE"];`
  `C/languages.js`: `var languages_json_data = [["English","en",258]];`
- Titles may contain MARC subfield markers: `"The slang dictionary : $b Etymological, historical…"`
  → main title `"The slang dictionary"`, subtitle `"Etymological, historical…"`.
- URL base of a book (from the ZIM's own `js/tools.js`):
  `base = title.replace("/", "-").substring(0, 230) + "." + bookId` (**first** `/` only — JS
  `String.replace` with a string pattern). Entries (namespace `C`):
  - `C/<base>` — book HTML (when formats[0] == '1');
  - `C/<base>.epub` — EPUB;
  - `C/<titlebase>_cover.<id>` — an HTML "cover page" (not needed);
  - `C/covers/<id>_cover_image.jpg` — cover image (present for all 258 books here);
  - images referenced by a book are siblings, e.g. `C/37134_logo.png`, referenced relatively
    (`src="37134_logo.png"`).
- Book HTML specifics: PG header/footer already removed; the scraper injects a nav
  `<div>` containing `span.zim_info`, `span.zim_epub`, `span.zim_up` → strip those. Page markers
  `a.pagenum` / `span.pagenum` (e.g. `<a class="pagenum" id="Page_3" title="3"> </a>`) → strip.
  Transcriber notes (`#tnote`), poems (`div.stanza` with `<br/>`s), tables (`table#toc`), `<pre>`,
  `<ins>`, `<small>`, `.small-caps` all occur.
- Sizes: median book HTML ≈ 106 KB; largest is **30.6 MB** (Webster's Unabridged), then 11 MB,
  7 MB … So book content is converted on the server and delivered in chunks.

Older gutenberg2zim (2.x) files use the old namespace scheme and `.html` suffixes. Support them
best-effort: look up the JSON index in namespaces `C`, `A`, `-`, `J` (also under a `js/` prefix);
resolve a book's HTML by trying `<base>`, `<base>.html` in `C` then `A`; cover by trying
`covers/<id>_cover_image.jpg`, `covers/<id>_cover.jpg` in `C` then `I`.

**Kiwix's newer files (papers2zim).** From November 2026 Kiwix makes its Gutenberg files with
papers2zim (openzim/papers, the gutenberg2zim repository renamed; `M/Scraper` =
"papers2zim-1.1.0"). The first was `gutenberg_af_all_2026-11.zim` (17 books, 41 MB, in
`zim/books/` on Kiwix's mirror; the others stayed in the old form in `zim/gutenberg/`). It has no
JSON script. Facts from that file:

- `C/config.json` names the source: `{ "source": { "slug": "gutenberg", "name": "Project
  Gutenberg", … }, "zimName", "bookLanguages", "features": { "hasPopularity", … }, … }`.
- `C/books.json` = `{ "totalCount": 17, "pageSize": 500, "totalPages": 1, … }`; the books are
  listed in `C/books-pages/<sort>/<n>.json` (sorts `popularity`, `title`, `author`) as
  `{ "books": [ { "id": "trekkerswee", "title": "Trekkerswee", "author": { "id": "totius",
  "displayName": "Totius", "sortName": "Totius" }, "languages": ["af"], "popularity": 974,
  "flames": 3, "coverPath": "covers/16543_cover_image.webp", "primaryCollection": "P",
  "availableFormats": ["epub", "html"], "description": "…" }, … ] }`. `id` is a slug; the
  Gutenberg number is only in `coverPath`. `primaryCollection` is the book's class: here `P`
  (books shelved PT, PQ, PZ in the older file), `G` and `CDEF` (papers2zim's History: C to F).
- `C/books/<n>.json` = `C/books/<slug>.json`: the book with its `subtitle` (not in its title: "Met
  tekeninge van J.H. Pierneef"), licence, author's years and portrait, and `formats`:
  `[{ "format": "epub", "path": "Trekkerswee.16543.epub", "available": true }, …]` (its own
  `availableFormats` is empty).
- A book's page is `C/<title>.<n>` (no `.html`), its EPUB `C/<title>.<n>.epub`, the name the
  scraper's Python gives (`title.strip().replace("/", "-")[:230]`). The title keeps the spaced
  colon where MARC's `$b` was ("Op die delwerye : Vyf sketse uit die lewe"). Pictures are WebP,
  `C/<n>/images/<name>.webp`, with width and height in the page; covers
  `C/covers/<n>_cover_image.webp`.
- The page starts with the scraper's controls, `<div id="html-reader-controls">` (book info,
  EPUB, back to the top: three icons) → strip it; it has no PG header or footer.
- The rest is no book: `authors.json` and `authors/`, `collections.json` and `collections/`, a
  reader app (`index.html`, `assets/`, `pdfjs/`), `index/` and `noscript/` pages.

Such a file (its `config.json` naming Gutenberg) is of the kind `gutenberg`: each entry of the
list by popularity (by title when there is none) is a book, ranked by its place; nothing else in
the file is. Its id is its Gutenberg number from `coverPath` (as in the older files, so a place
saved in one edition holds in the other; a book without a cover keeps its slug); its title and
subtitle are split at the spaced colon (`splitPapersTitle`, as `$b`); `author` = `displayName`,
`authorId` = the author's `id`, `language` = the first of `languages`, `shelf` =
`primaryCollection`. Its files are looked up by its title and number (the scraper's name, then the
two above), else as its own JSON's `formats` give them; only the formats its entry names are
looked for. A file whose `config.json` names another source stays generic. A file that says
papers2zim made it (`M/Scraper`) is not searched for the JSON script (8 lookups that would fail).

### 2.3 Non-Gutenberg ZIMs ("generic")

A ZIM that is no Gutenberg file (no JSON index, no `config.json` naming Gutenberg: §2.2) and not
Wikisource (§2.4) is a *generic* library: its books are its HTML article entries (mime
`text/html`, namespace `C` or `A`, excluding redirects), in URL-pointer order, capped at
`maxGenericBooks` (default 2000; log what was dropped). Book id =
`e<entryIndex>`, title = entry title, author = ZIM `Creator`/`Publisher` metadata, no cover, rank
= position, shelf = null. Wikipedia ZIMs (mwoffliner, `Source` = `*.wikipedia.org`) end up here
for now, which shows only their first 2,000 articles; proper support is in `TODO.md`.

### 2.4 Wikisource ZIMs (mwoffliner)

Detected by metadata: `M/Source` ends with `wikisource.org`, or `M/Tags` contains `wikisource`.
Reference: `wikisource_en_all_maxi_2026-09.zim` (8.6 GB, 1.08M entries, 706,865 HTML pages,
mwoffliner 2.0). Facts verified by inspection:

- A work is a top-level page in `C` (no `/`, not in a namespace such as `Author:`, `Portal:`,
  `Category:`, `Index:`, `Page:`; `Translation:` *is* a work namespace) with its text in subpages
  (`Teeftallow` → `Teeftallow/Chapter_1` …, or `Work/Volume_I/Chapter_IV`). **Books = multi-part
  works** (top-level pages with ≥ 1 subpage): 17,693 here. Single pages (poems, speeches) are not
  books. Huge compilations exist (Alumni Oxonienses 63k subpages, Britannica 1911 37k).
- The main page links its parts in reading order (a contents list, sometimes a `wst-auxtoc`
  box); mwoffliner removed the Wikisource header template, so **pages carry no author**.
  `Author:` pages (46,932) link to their works. Each page embeds its categories in
  `RLCONF = {… "wgCategories": [...] …}` (e.g. `"1926 works"`, `"Novels"`, `"American novels"`,
  plus many maintenance categories).
- Page structure: content in `#mw-content-text .mw-parser-output` (text in `.prp-pages-output`
  blocks with `span.pagenum.ws-pagenum` page markers); chrome to strip: `header` with
  `h1#firstHeading`, `#contentSub` (breadcrumb), `.ws-noexport`, `.licenseContainer` /
  `.licenseBanner` (licence notice with a `PD-icon.svg.png`), `#catlinks`, `.zim-footer`.
- Images are WebP files under `C/_assets_/<hash>/…`; a work's main page usually starts with its
  cover / title-page image.

### 2.5 Wikipedia ZIMs (mwoffliner)

Detected by metadata: `M/Source` ends with `wikipedia.org`, or `M/Tags` contains `wikipedia`.
References: `wikipedia_en_100_2026-08.zim` ("Wikipedia 100", mwoffliner 1.17) and
`wikipedia_en-simple_all_maxi_2026-09.zim` (Simple English, 2.9 GB, mwoffliner 2.0). The target
is the maxi flavour (with images). A Wikipedia is its own room of encyclopedia volumes:

- **Articles** are the non-redirect HTML entries of the article namespace (`C`, or `A` in the
  old scheme), except the main page and the pages below. Disambiguation and "List of …" pages
  are articles too.
- mwoffliner stores redirects to a *section* as tiny HTML pages (`<meta http-equiv="refresh">`,
  ~220 bytes), because ZIM redirects carry no fragment. They are redirects, not articles:
  Simple English has 285,214 articles plus 4,819 such pages, Wikipedia 100 has 101 plus 1,221.
- Newer mwoffliner (the full English Wikipedia of 2026-08) also stores pages of other Wikipedia
  namespaces: Category pages (~2.2 M of its 10.9 M HTML pages) and Portal pages (~90,000). Each
  of its pages names its namespace in the settings near its start (`"wgNamespaceNumber":14`; 0 =
  an article), which works in any language, unlike a title prefix ("Category:", "Kategorie:"):
  pages whose number is not 0 are left out. So are its own pages, whose URLs start with `_` (a
  category's list in parts, `_categories_partials_…`; no Wikipedia title starts with `_`), and
  its placeholders for pages it could not download ("Oops. Page not found", using
  `download_error_placeholder.css`). Older ZIMs have no namespace mark and no such pages.
- **Volumes** are runs of 1,000 consecutive articles (`VOLUME_SIZE`) in the app's title order
  (`titleKey` + a default `Intl.Collator`, as `util/books.js` sorts book titles), numbered
  1–N. Each article starts on a fresh page, as its own chunk.
- The index (`core/wikipedia.js`) reads no article text. It scans the directory (the candidates
  in typed arrays), then reads each candidate's HTML size, decompressing every cluster once in
  cluster order, from the cluster and blob the scan found (`archive.clusterBlobs`, no directory
  entry re-read), several clusters at once: each page's first 4 KB give away the redirect pages
  and the pages of other namespaces, and the sizes estimate article lengths (its progress counts
  clusters, one decompression each, not pages: redirect pages are tiny and stored together at
  the end). Then it sorts the titles and cuts the volumes. The size pass keeps its progress in a
  checkpoint in the store (§3; on the server `.cache/wikipedia-<uuid>.v<N>.part.json` /
  `.part.bin`: the sizes in cluster order, appended as they finish), so a stopped build resumes
  it after a new scan; the checkpoint fits only the same scan (count and a fingerprint) and is
  deleted once the index is saved. It is built in the background on first open and kept in the
  store as `.cache/wikipedia-<uuid>.v<INDEX_VERSION>.json`: JSON with each volume's first and last
  title, the entry indices in title order (`order`) and their HTML sizes (`sizes`). Since v5
  (`indexText` / `parseIndex`) both are compact, in base64: `order` as zigzag variable-length
  deltas (`encodeOrder`: 7 bits a byte, the high bit set when more follow; the title order is
  close to the directory's, so 89 % take one byte) and `sizes` as one byte each, the code of the
  nearest of 256 steps (`SIZE_STEPS`: exact to 56 bytes, then 8 % apart, to ~310 MB; within 4 %,
  enough for page estimates; `buildIndex` keeps them so, so an index read back is the one built).
  About 2.2 bytes an article before base64 where v4 (base64 `Uint32Array`s) took 8: the full
  English Wikipedia's 74 MB became 20 MB (11.5 MB as GitHub Pages sends it gzipped), read in about
  0.1 s on a PC. Where only a v4 index is kept (a store, or a site: `withPrebuilt` fetches it),
  `loadIndex` upgrades it and keeps it as v5 (`parseIndexV4`; `WIKIPEDIA_UPGRADABLE` in
  `core/index-versions.js`, whose `indexNamesFor` lists the names an index may be found under).
  Wikipedia 100 takes under a second, Simple English 56 s.

### 2.6 ZIM files opened in the browser (the local library)

Step 2 of the online version (TODO): ZIMs someone opens on their own device, read in the browser
by the same code as the server's (§3, `public/js/core/`), in a module worker
(`public/js/local/worker.js`) over `File.slice`, so even a file of many gigabytes is never read
whole. It works on GitHub Pages (no server) and beside a server's own libraries.

- **Opening:** "Open ZIM files…" under the library list (a file input, several at once) or a drop
  on the page (`ui/overlay.js` → `main.js` `openLocalFiles`); `__vrlbry.openZim(file)` does the
  same for scripted tests. The status box at the page's foot (below, with the index builds:
  one box for all the local library's work, not a toast beside it) reads "Opening <file>…",
  "(2 of 3)" for several, then "· 12 s · about 40 s left" (the seconds so far and, from the
  fraction done, about how long is left, "· estimating…" until there is enough to tell,
  `util/progress.js` `progressText`) and "· N to index", with a bar from the worker's progress
  (how much of the catalogue is built, Gutenberg books looked up or generic entries scanned,
  `ArchiveLibrary.open`'s `onProgress`), until every file is open, however long that takes;
  then the catalogue's "New library" toast or the file's error follows (no toast for the site's
  own ZIM files or the addresses reopened as the page starts: they are not new to the visitor,
  and the box showed them opening). With several files the
  box's head has a Stop: no more files are opened (`openFiles`' `stopped`; "Stopped: N files
  not opened."). The box's buttons are drawn as the card's (Stop as its Open, the rows' toggle
  as its ⟳, a row's × as a library's), never on the browser's own button grey (#6b6b6b in a
  dark color scheme, on which Stop's text was 4.3:1), each a 24 px target. Several files opened together go to the "Opened here" place (§5.6), one to its
  own room. Under the
  button, a line links an example to download
  (`EXAMPLE_ZIM` in `local/local.js`: Gutenberg LCC-P, 37 MB, from tools/demo-set.txt, which a
  test checks) and Kiwix's Gutenberg folder. In a headset, files are picked before entering VR;
  in VR the kiosk's footer says so ("Your own ZIM files: exit VR, then …"). Opened files last
  until the page is reloaded; a saved place naming a local library that is gone falls back as
  for a removed ZIM: to the Demo set when there is one, else the first library with books
  (`currentPlace`). Where the browser gives file handles (the File System Access API: desktop
  Chrome and Edge, Quest Browser; `local/handles.js`), the Open button picks through
  `showOpenFilePicker` and a drop asks `getAsFileSystemHandle`, the handles of the files that
  opened are kept in IndexedDB (`vrlbry-files`, by file name), and the card then offers "Last
  time: <names> · Reopen · Forget": Reopen asks each handle for permission (the browser
  prompts, once per file and load) and opens the files again; one that is refused or gone is
  reported and forgotten. Other browsers pick the file again.
- **What opens:** Gutenberg, generic, Wikipedia and Wikisource ZIMs. The last two need a full
  index pass (§2.4, §2.5): the worker runs the same build as the server (`ArchiveLibrary` with
  an `IndexQueue`) in the background, but one at a time whatever the size, the smallest first
  (`smallBytes: 0`: builds share the worker's one thread, so at once each only ended later),
  and while a batch of files opens it holds the queue (`hold` / `release` requests), so the
  smallest goes first rather than the first opened. Meanwhile the catalogue entry says so
  (`indexing`, `'queued'` while waiting, as for the server's) and has no books, and a room
  without books because of it says "Indexing…" (`World.build`'s `emptyText`). The builds show
  in the status box at the page's foot (`overlay.setStatus`), not a toast each (six covered
  the view): once no file is opening, its head line is the summary ("Indexing 6 files · 2 ready ·
  Chemistry: 4 s · about 3 s left · 3 waiting") with an overall bar, and behind a toggle
  (remembered) a row per file with its
  bar, its time ("waiting" while queued, the time counted from its start) and a × that stops
  the build and closes the file (`close`: the archive's reads then fail and the build ends
  silently; a closed library tells no more, `_setIndexing`), forgetting it for Reopen. The box
  is drawn again every second, in place (`drawInPlace`, `ui/keep-focus.js`): a row still listed
  keeps its elements, so its × keeps the keyboard's focus through the seconds and a screen reader
  is told nothing again; when its row goes, the focus goes to the × now in its place, else to the
  toggle or Stop, and once the box hides, near the card's libraries (`keepFocus`, §5.6). The head
  line is no live region: a hidden status of its own (`.ov-status-said`, `setStatus`'s `said`)
  tells a screen reader the same words without the seconds and the time left, when they change
  (opening, indexing, how many are ready), not every second. The index is
  kept in IndexedDB (`local/idb-store.js`: the store interface of `server/cache-store.js`, one
  object store, name → string or `Uint8Array`; `appendBytes` and `truncate` read and write
  back in one transaction), named by the ZIM's UUID like the server's, so a file is indexed
  once however it is called or picked; the checkpoint (§2.5) lets an interrupted build resume.
  Without IndexedDB (site data blocked) the index is kept in memory, for the page's life
  (`memoryStore`). Before building, the worker asks the site for the index, `indexes/<name>`
  beside the app (`local/prebuilt.js` `withPrebuilt`: a store whose `readText` fetches an index
  it lacks, once, and keeps it; only index names, never checkpoints): a site that ships a
  ZIM's index spares its visitors the build, minutes on a headset for a big Wikipedia (Simple
  English about 10 min with the page rendering, the top 1M about an hour). `tools/build-pages.mjs
  --indexes <folder>` builds the indexes of a folder's Wikipedia and Wikisource ZIMs into
  `indexes/` (the standalone workflow's "demo indexes" does it for the demo set), and their
  names in `indexes/list.json` (`{ "indexes": [names] }`, with any written before), by which
  Kiwix's library (below) knows which big Wikipedias open here.
- **Prebuilt indexes** (milestone 3 step 6, optional; `tools/build-indexes.mjs`): the big
  editions' indexes, for those opened from the web. `tools/indexes.txt` lists the ZIMs by file
  name without the date (`wikipedia_en_top1m_maxi`): the English Wikipedias and Wikisources over
  256 MB, 49 in October 2026, in the order they are built: every selection's maxi first, then the
  other flavours (the full English Wikipedia's nopic and mini, 67 GB to read, commented out). The
  tool finds each one's current edition in Kiwix's catalogue
  (`currentEditions`, through `parseEntries`), keeps an index already in `--out` (named by the
  edition's UUID, so a new edition gets a new one), and builds a missing one as the server
  does, from a copy in `--zims` (the same file name) or, with `--web`, read from Kiwix's mirror
  (64 KB blocks, compressed clusters in one read, 8 requests at once). A build works in
  `<out>/.work`, its store, so a Wikipedia stopped at `--hours` resumes its sizes pass from the
  checkpoint next time; `--hours` is a hard stop (no build starts after it, and one running
  stops, as "missing", not "failed"). An index of an older version that can be upgraded (v4) is
  upgraded in seconds instead of built (`upgradeIndex`), so the workflow's run turns the release's
  v4 files into v5 by itself. `--prune` deletes the indexes of editions no longer current, and
  older versions (not with `--only`); `--publish <dir>` copies them into a site's `indexes/`; both
  folders get `list.json` (`writeIndexList`, which `build-pages.mjs --indexes` uses too), and
  `--ship`, of the current versions only (`isCurrentIndexName`).
  `--ship <site> --budget-mb <n>` copies them into a built site while the whole site stays within
  the budget, the smallest first (`shipIndexes`; the main site: 950 MB, as Pages publishes at most
  1 GB). Each site's workflow (main's `pages.yml`, the cloud site's `pages-cloud.yml`, each with
  its own repo's cache and release) ships on every run what it has: the indexes kept in
  the Actions cache by earlier runs and the assets of the release "indexes" (built on a PC from
  local copies, then `gh release upload indexes .indexes/*.json --clobber`), less old editions;
  the missing ones are built from the mirror by a workflow of their own (main: `indexes.yml`, by
  hand, up to 5 h, the quickest first: `buildOrder`, Wikipedias by article count, Wikisources
  last), apart from the deploys so that a push is published at once; it saves the cache and,
  when it has new ones, starts a deploy. Measured: from local copies, Wikipedia 100 in 2 s, Simple English
  (3.1 GB) 28 s and a 2.9 MB index, Wikisource (8.6 GB) 119 s and 3.4 MB, the top 1M 396 s and
  10.7 MB (5.6 MB compressed), the full English Wikipedia (maxi, 7.2 M articles) 32 min and
  77 MB (39 MB compressed); over the web from here, Cricket (379 MB) read 0.20 GB in 232 s. On a
  Quest the full English Wikipedia opens from the web with its index in 24 s.
  The list without the three full English Wikipedias reads about 60 GB of the mirror once, then
  only new editions; those three about 110 GB more (each index about 75 MB), so they are best
  built from local copies. None of it is needed: without an index a big Wikipedia from the web
  is listed as needing one, and every ZIM still opens from a file.
- **From the web** (milestone 3): a ZIM's web address, typed or pasted into the card's field
  under the Open button, a link dropped on the page (`text/uri-list`), the example's "read it
  online" button, or `__vrlbry.openUrl(url)`. `local/zim-url.js` `zimUrl` makes the address one
  the page can read: `https://` added when no scheme is typed, Kiwix's download links
  (`download.kiwix.org`, `lb.download.kiwix.org`, and the catalogue's `.meta4` / `.torrent` /
  `.sha256` / `.md5` side files) turned into the same file on `mirror.download.kiwix.org`, the
  only Kiwix mirror that sends CORS headers; it refuses what is not a `.zim` address and, from an
  https page, an http one (mixed content; this machine's excepted). The worker opens it with an
  `HttpSource` (§3.1) as it opens a File, with what step 2 of the milestone measured best:
  `blockBytes` 8 KB, no whole uncompressed clusters, `wholeCompressedBytes` 4 MB,
  `checkImages: false`, `maxIndexBuildBytes` 256 MB and `bookLookups` 500 (§3.6); same ids, catalogue, indexing
  and status box. Its catalogue entry carries `url`, and the card shows "from <host>". A
  server's refusal is the open's error: "HTTP 404 (not found)", "the server does not serve parts
  of the file", or, unreachable, "cannot reach the server (…); if it is another site, it may not
  allow this page to read it (CORS)", to which an address on another Kiwix mirror adds the same
  file's address on Kiwix's own. An address already open is not opened twice. The addresses
  that opened are kept in localStorage (`zimUrls`: `[{ url, name }]`) and reopen as the page
  starts, in the background (no permission is needed, unlike files); the place saved last time
  comes back once its library is open, unless the person has gone elsewhere meanwhile (the
  first build fell back from it). Not for the site's own ZIM files: the three sites share their
  origin's settings, and a place saved on another (the same ZIM opened there has the same id)
  made the main site's first visit show Golf alone instead of its Demo set. One that does not reopen stays remembered (the network may be
  down): "Not reopened: …", and the card's "Last time" line offers it with the kept files
  (Reopen, Forget). Nothing else is required: no proxy, no block store, no prebuilt index for a
  Gutenberg ZIM or a small Wikipedia.
- **Kiwix's library** (milestone 3 step 5, optional; `local/kiwix.js`, `ui/kiwix-dialog.js`, the
  kiosk's Kiwix tab): the ZIMs this app reads well (Gutenberg, Wikipedia, Wikisource) as Kiwix's
  OPDS catalogue lists them (`opds.library.kiwix.org`, CORS `*`), to open from the web without
  typing an address, in VR too (no file picker or keyboard there). Read live, one feed per kind
  with every language (`/catalog/v2/entries?category=<kind>&count=-1`: 100 KB to 1.5 MB, about
  100 KB compressed, revalidated by its ETag), kept for the page's life, a language chosen
  without another request; the languages' own names from `/catalog/v2/languages`. Read only
  once a visitor asks for a list (since 2026-11-14): the card's dialog opened, or on the
  kiosk's Kiwix tab its "Show Kiwix's library", the tab or one of its kinds pressed (§5.6). The
  catalogue says whether it has been (`asked`: a feed or the languages asked for; the site's
  `indexes/list.json` and this browser's store are not Kiwix's) and tells who waits for it
  (`whenAsked`, once, after the asker's turn: the tab lists without a press once the dialog has
  read it). Until then a page asks nothing of Kiwix's catalogue: the kiosk opens on the Kiwix tab,
  and while it read the list as soon as it was drawn, Kiwix's server learnt of every visit. As it
  starts it asks other hosts than its own only for the web addresses opened before, which reopen
  (above, unchanged), for the Hallway's view out of the door (§5.3, from `ariamokr.github.io`:
  another host wherever else the page is served) and, with `?room=`, for the shared session
  (its relays, §5.6). Each visit asks anew; nothing of the asking is kept. A restored scene (§5.6)
  opens the dialog again only once the visit has asked. The feed is
  machine-written and read with patterns (`parseEntries`; no DOMParser in a worker or Node).
  Each entry: its UUID, name, kind, languages, flavour, size, date, article count, thumbnail
  and the ZIM's address (through `zimUrl`: Kiwix's mirror), its title as the app shows a
  library (`libraryTitle`, moved to `util/library-title.js` for the page), its summary unless
  the title says it (`about`).
  Listed by title, a topic's editions together (the fullest first), and those that open here
  first. Each Wikipedia or Wikisource has an index state (`indexState`), by its index name
  (`core/index-versions.js` `indexNamesFor`: kind, UUID and the current version, as the core
  names it, or an older version it upgrades) and labelled (`indexLabel`): "Indexed here" (in
  this browser's store, `local/idb-store.js` `names()`, read again each time the list is shown),
  "Index ready" (in the site's `indexes/list.json`), "Indexed on first open (under a minute /
  about N min)" (up to 256 MB, `URL_INDEX_BUILD_BYTES`: built in the browser; the time from its
  size, at about 70 % of the file read at 1 MB/s) or, over 256 MB and nowhere, "Needs an index":
  it cannot be opened from the list (43 of the 65 English Wikipedias once the site's indexes
  were published). Such a flavour is left out when another flavour of the same selection opens
  here (`listed`): the prebuilt indexes are made for one flavour of each big selection (the maxi),
  so the others would only say "Needs an index"; a selection none of whose flavours opens keeps
  them all, last. The language counts are of what is listed. The dialog shows the label as a badge after the size and date (its meaning
  on hover; for "needs an index" the reason, under it); the kiosk at the start of the row's
  second line ("needs an index" on the right). When the libraries change the list is read again
  quietly (the dialog's `refresh`, the kiosk's stale view), so an index finished shows. The card's "Browse Kiwix's library…" opens
  the dialog: kind tabs, a language menu (with counts), a filter, rows with thumbnail, title,
  summary, size, date and Open (closing the dialog; "Open ✓" for one already open). The kiosk's
  Kiwix tab is the same list: kind buttons, "Change language" (a list of languages, most
  entries first), rows that open their ZIM with a notice in the headset; in VR an error is a
  notice too. The kind and language are remembered (`settings.kiwix`, the browser's language
  at first). Unreachable, the dialog and the tab say so, with Retry; addresses and files still
  open. The dialog's state is in the debug report (`uiState().kiwix`).
- **The site's own ZIM files** (`tools/build-pages.mjs --zim-files <dir>`; the main site's demo
  set): copied to the site as `zims/<name>`, with their Wikipedia and Wikisource indexes under
  `indexes/`, and named in the static `api/libraries` answer (`"zims": [{ "path", "name",
  "size" }]`, paths relative to the site). The page (`main.js`, from `api.getCatalog().zims`)
  opens them with every visit, before the remembered addresses, all at once in one batch
  (`local.openFiles`' `concurrency`; other files open one after another), as web addresses on the site
  itself (range requests: GitHub Pages answers them), with `site: true` (`local.openFiles`'s
  `site`, the worker's `open({ site })`, the catalogue entry's `site`): they are in the Demo set
  (`isDemoLibrary` takes a `~` library only when it is the site's; a file the visitor opened is
  not, even with a demo ZIM's name), not in "Opened here" (`isLocalLibrary`), not remembered,
  "from this site" on the card (its × closes one until the next visit); Kiwix's list and the
  address field take the same ZIM as already open (by file name). Nothing of another site is
  used: each Pages site is self-contained.
- **Kept from the web** (milestone 3 step 4, optional; `local/block-cache.js`): what is read
  from a web address is kept in IndexedDB (`vrlbry-blocks`: the reads, their sizes and when they
  were written, and the total), so a library, book or search read once costs no network again,
  after a reload too. The worker wraps each web source (`blockCache().wrap(httpSource)`), and
  every read goes through it: a hit is the kept bytes; a miss reads from the source and is kept
  in the background (a copy: the caller may transfer its bytes). A read is kept under the file's
  edition (address, size and Last-Modified from the probe: a new edition at the same address
  never meets the old one's bytes; without Last-Modified the source is not wrapped) and its
  position and length: ZimArchive's reads repeat exactly on a second visit (aligned blocks,
  whole clusters, blob ranges). At most 256 MB (`BLOCK_CACHE_BYTES`), the oldest written going
  first (down to 90 %); reads over 8 MB are not kept. Read-through: no IndexedDB (no cache), a
  failed request (a miss), and after 5 failures in a row the cache stands aside; a database of
  that name without its stores gets them one version up. On a Quest a second visit to the top
  1M took 0.1 s for a search instead of 8.6, 0.0 s for a volume's titles instead of 2.1: the
  browser's HTTP cache serves the reads made one at a time (opens, binary searches) but only
  queues the ones made together (§3.1), which this serves. The probe still goes to the network
  (it says which edition is there). Clearing the site's data clears it.
- **Through an edge proxy** (milestone 3 step 7, optional; `tools/zim-proxy/`): a Cloudflare
  Worker (`worker.js`) that answers range reads of Kiwix's files from the mirror nearest the
  visitor, with the CORS headers only Kiwix's own mirror sends. `GET /zim/<folder>/<file>.zim`
  with `Range: bytes=<start>-<end>`: the mirrors are tried in an order per continent (Cloudflare's
  `request.cf.continent`: the Americas and Oceania the US mirrors first, Europe and Africa
  Kiwix's, Asia India's; Kiwix's, which holds everything, always among them); one without the
  file (404), failing, slower than 8 s to answer or sending the whole file is passed over for the
  next, and for that file for 10 minutes. Every mirror has the same size and Last-Modified for a
  file (rsync'd; checked on all seven), so the page's edition check holds whichever answers. It
  relays only that: no Range, an open range, more than 64 MB, another path or method is refused
  (no whole files, no other sites: it fetches from its seven mirrors only). Only the pages of the
  origins in `ALLOWED_ORIGINS` (`wrangler.toml`: `https://ariamokr.github.io`, which the three
  Pages sites share, and this machine's servers on any port; `allowOrigin`) may use it, so no
  other site spends its requests (Cloudflare's free plan: 100,000 a day; over them it answers an
  error and the page reads Kiwix's mirror directly); a request without an allowed `Origin` gets
  403, an allowed one its origin back (`Vary: Origin`). Preflights get `Range` allowed for a day. The page uses it
  only when the site names it: `<meta name="vrlbry-zim-proxy" content="<base>">` in the built
  page (`build-pages.mjs --zim-proxy <url>`; the cloud workflow passes the repository variable
  `ZIM_PROXY`), or, on a page served from this machine (`localhost`, `127.…`, `[::1]`),
  `?zimproxy=<base>` in its address, to try one; https only (http on this machine). Elsewhere the
  address names none (since 2026-12-31): anyone can write a link, and the host it named learnt
  which ZIMs the visitor keeps and what they read, and could change it, for good, as the block
  cache (shared by the sites on one origin) keeps what was read. `?zimproxy=off` (none) counts
  anywhere. `local/zim-url.js` `zimProxyOf` reads it and `proxiedUrl` maps an
  address on Kiwix's mirror to the proxy's (others are read directly); `open({ url, via })` reads
  through it (§3.1 `via`) while it works and from `url` for good once it fails, with one
  warning. The library stays the file's: its catalogue `url`, the remembered addresses and the
  block cache's edition all name Kiwix's mirror, so switching the proxy on or off loses
  nothing. `tools/zim-proxy/serve.mjs` runs it on this machine (port 8094) for trying. Deployed
  at `https://vrlbry-zim-proxy.vrlbry.workers.dev`. Measured from California through it (TODO,
  milestone 3 step 7): the top 1M opens in 0.9 s instead of 3.5-4.4 s and finds Albert Einstein
  in 4.4 s instead of 7.5 s.
- **Closing:** a local library's × in the card's list closes it (stopping its index build) and
  forgets it: its file handle, or its web address (so it does not reopen).
- **Ids:** `~` + `libraryIdFor(file name)` (then `-2`, `-3` … for the same name twice):
  `libraryIdFor` never makes a `~`, so they cannot clash with a server's; `~` is URL-safe.
- **Requests:** `local/local.js` (page) ↔ `local/local-handler.js` (worker) by `postMessage`:
  `open`, `catalog`, `books`, `articles` (a Wikipedia's article search, §2.5, as the server's
  route), `meta`, `chunk` (the chunk's JSON bytes, transferred), `image` (bytes and MIME type
  of a URL), `close`, `hold` and `release` (the index queue, around a batch of files). Before
  its answer an `open` or a `meta` may send
  `{ id, progress }` (a fraction, at most 10 a second), for the page's progress bars; and the
  worker sends of its own `{ indexing: { id, file, stage, progress } }` as a library's index
  build moves on (at most 4 a second per library; `{ id, file, done }` once ready, `error` with
  stage 'failed'; `local.onIndexing`: the status box above. The page keeps the last word per
  build, and once a batch is open makes a row only for builds not yet done: a small file's
  build can end while the next files open, and a row made from its open-time snapshot then
  stood at 0 % for good, issue #1) and `{ changed }` when a library's index finished
  (`local.onChange`: the page refreshes its catalogue at once rather than at the next 10 s
  poll; a refresh asked for while one is applied runs right after it, never dropped). `api.js`
  sends the requests of `~` libraries there;
  `getCatalog()` (and a rescan's answer) lists the local libraries after the server's, with
  generation `"<server>+<local>"` so the poll notices either changing. A local Wikipedia's
  article search (`api.searchArticles`) goes to the worker's `articles`, so the search box and
  the kiosk's Search tab list its articles like a server's; a link to resolve (`api.resolveLink`)
  to its `link`.
- **Images:** their URLs are the core's (`/zim/~id/…`, `/api/libraries/~id/books/<id>/res/…`),
  never fetched: `api.imageSource(url)` turns a local one into a blob URL, released once the
  image has loaded (the decoded image stays). The reader's page images, covers and the volume
  emblem load through it; the overlay renders a local `<img>` with `data-local-src` and fills it
  in afterwards.
- **The browser's platform** (`local/browser-platform.js`, made from the libraries the worker
  loads from `/vendor/`): fzstd for zstd (the input cut at the end of its frame, since the last
  cluster is read with whatever follows it), fflate for zlib and raw deflate, htmlparser2's
  Parser; truncated input rejects with `code: 'Z_BUF_ERROR'`, as on Node, so the reader's
  growing tail window works. No SHA-256 (xz SHA-256 checks are skipped).
- **Memory:** converted books share a 64 MB cache, each archive keeps 32 MB of clusters (a
  headset has far less memory than the PC).

## 3. Server and shared core

The code that reads ZIMs runs on the server and in a browser (§2.6): it lives in
`public/js/core/`, which imports nothing from `node:` and no bare specifiers (a module worker has
no import map). What differs goes through `core/platform.js`: `provide({...})` fills in the
codecs (`zstd`, `inflate`, `inflateRaw`, `crc32`, `sha256`), htmlparser2's `Parser`, byte
helpers (`alloc`, `copy`, `utf8`, `latin1`, `hex`, `encodeUtf8`, `fromBase64`, `toBase64`,
`indexOf`), `gzip` / `etag` (chunk bodies, server only) and `openFile`. On Node,
`server/platform-node.js` provides zlib, crypto, files and Buffers, so the server keeps Buffer's
speed and every caller still gets Buffers; core code itself uses only `Uint8Array` features,
`platform.*` and `core/util/bytes.js`. Node code using core modules directly (tests) imports
`server/platform-node.js` first.

```
public/js/core/       shared by the server and the browser's local library
  platform.js         what differs between them (above)
  zim/reader.js       ZimArchive: low-level ZIM reading from a byte source.
  zim/blob-source.js  A Blob or File as a byte source (File.slice).
  zim/xz.js           Pure-JS .xz (LZMA2) decoder.
  content/html.js     HTML → blocks, chunking, TOC, image size sniffing.
  content/epub.js     ZIP + EPUB parsing (for EPUB-only books).
  library.js          ArchiveLibrary: catalog building, content conversion + caching.
  wikisource.js       Wikisource works index (build, store), genres, work assembly (§2.4, §3.8).
  wikipedia.js        Wikipedia article index (build, store, search) (§2.5).
  util/lru.js         Byte-budgeted LRU cache.
  util/index-queue.js Index builds one at a time, the smallest archive first (§4).
  util/bytes.js       Little-endian integers and byte comparisons on Uint8Arrays.
public/js/local/      the local library (§2.6): worker.js, local-handler.js, local.js,
                      browser-platform.js
server/
  index.js            CLI entry (shebang). Parses args, scans dir, starts HTTP(S), prints URLs.
  http.js             createApp(library, opts) → request handler + routes + static + /vendor/.
  library.js          Library: a folder's archives (scan, rescans, watch, the index queue);
                      ArchiveLibrary opened from files, its indexes kept in .cache/; re-exports
                      the core's helpers.
  platform-node.js    The core's platform on Node.
  cache-store.js      Where derived indexes are kept: .cache/ (fileStore).
  vendor.js           The /vendor/ packages; bare imports made relative for module workers.
```

Derived indexes (Wikisource works, Wikipedia articles and its checkpoint) go through a **store**
(`readText`, `writeText` (atomic), `readBytes`, `writeBytes`, `appendBytes`, `truncate`,
`remove`, by name; a missing name reads as `null`): the core's `ArchiveLibrary.open` takes
`store`, the server's turns `cacheDir` into `fileStore(cacheDir)`, which keeps the file names
the server has always used. With no store an index is built on every open and kept in memory
(`_built`).

### 3.1 `core/zim/reader.js`

`ZimArchive.open(input)` takes a file path (opened by `platform.openFile`: Node only), an
http(s) URL (`HttpSource`, below), a `Blob` or `File` (`BlobSource`), or any byte source
`{ name, size, read(position, length), close() }` whose `read` resolves with `length` bytes,
fewer only at the end. `filePath` is the path or the file's name, for messages.

**HTTP sources** (`core/zim/http-source.js`, milestone 3: ZIMs read straight from Kiwix's
mirror, never downloaded whole): every read is a GET with a `Range` header and nothing else
(Kiwix's mirror, the only one that allows CORS, allows no other request header, not
`If-Range`). Opening reads bytes 0–79: a server answering 200 (no ranges) or 404 is refused
with an `HttpSourceError` (`status`) saying so; the size comes from `Content-Range`, or a
HEAD's `Content-Length` when a page may not read the former. Every later answer must be a 206
starting at the position asked for, with the same total size and `Last-Modified` as the first:
otherwise the file changed on the server (a new edition at the same URL) and the read fails
("open it again"), never mixing two editions. At most `maxInFlight` requests at once (6, a
browser's limit per host over HTTP/1.1); network errors, timeouts (`timeoutMs`, 30 s) and
408/425/429/5xx are tried again (`retries`, 3, waiting 0.5, 1, 2 s); a CORS refusal looks
like a network error to a page, so the final message says it may be one. `close()` aborts the
requests and rejects the queued reads. A browser keeps range answers in its HTTP cache (the
mirror sends Last-Modified and no Cache-Control), but once it holds a URL it serializes range
requests on it: 8 at once took 1.3 s instead of 0.17 s. So a request made while others of the
source run asks for `cache: 'no-store'`, and one on its own uses the cache: a second visit
opens from it (the top 1M in 1.2 s on a Quest) while searches keep their reads at once. The
cache may answer for an edition before, though (GitHub Pages keeps answers fresh for 10 minutes
and re-uploads the site's identical ZIMs with each deploy, with new dates and tags): Chrome
completes a range it holds part of with `If-Range` and the old tag, so the server sends the
whole new file (200), or it answers a 206 shorter than it says. So the probe, which decides the
edition, always asks past the cache, and a cached answer that is whole, short, or of another
size or date is asked again past it (`uncached` in `stats`): only an answer from the server
itself is "no range requests" or "the file changed" (the site's files failed to open with the
first, just after a deploy). `stats` counts reads, bytes and retries (`viaReads` of them through
a proxy). With `via` (the
same file through an edge proxy, §2.6) the probe and the reads go there first, the probe once
and a read twice; on a failure that is not a changed file (unreachable, an error status, no
ranges, no size, a wrong range) the source drops it for good (`via` null, `viaError` the
reason, `onFallback(err)` called once) and reads `url`. A changed file (`HttpSourceError`
`edition: true`) is thrown as ever: the proxy is not to blame. `url`, `name`, `size` and
`lastModified` stay the file's. Pass options
as `ZimArchive.open(url, { http: { … } })`. A URL needs nothing else: no proxy, no cached
index, no block store (those are optional speed-ups, TODO milestone 3).

Every read under `blockBytes` (64 KB by default; dirents and URL pointers for lookups, a
binary search reading one dirent per step; cluster heads and offset tables; small blobs) comes
from a cache of aligned blocks of that size (`blockCacheBytes`, 8 MB by default; the local
library gives each file 16 MB, §2.6), each block read once while cached. Over a network a read
costs a round trip whatever its size, so a remote archive may want bigger blocks. On a `File` in a browser a read costs about the same
however small (on a Quest 3 ~65 ms alone, ~11 ms each when 8 or more run at once, a 4 MB read
87 ms), so the number of reads is what counts: opening a 4.5 GB Gutenberg ZIM made 3,200
dirent reads over 1.7 MB of directory. Scans (`entries()`) read in batches and bypass it; so
do big reads. A scan's first batch is 512 entries and each next one twice as big, up to 8,192:
one that stops early (a redirect search) reads little, and a whole directory's few batches cost
a few round trips each (over the network the Chemistry mini's 58,000 entries took 38 s in
batches of 512, 15 s growing). With `wholeClusterBytes` (0 by default; the local library sets 4 MB) an
uncompressed cluster up to that big is read whole into the cluster cache once a second blob of
it is wanted (a book's pictures usually share a few clusters; the first blob is read on its
own, so a book with one picture per cluster reads no more than before), never for a size alone
(`getBlobSize`). With `wholeCompressedBytes` (0 by default; the local library sets 4 MB) a
cluster up to that big that is expected to be compressed (the entry's MIME type is one libzim
compresses: `text/*`, `+xml`, `+json`, JavaScript, JSON; or `clusterBlobs(…, { compressed:
true })`, the Wikipedia index's pass over HTML) is read in one read, head and all, instead of
its head first and then the rest (a round trip over the network, a ~65 ms read of a File on a
Quest); one wrongly expected is kept whole in the cluster cache. Only a cluster whose end is
exactly known (not the last before a section). The two are apart because over the network
bytes cost time: a compressed cluster is read whole anyway, but reading a 4 MB cluster of
pictures for two of them takes seconds.

`getEntriesByIndex(indices)` reads several entries at once (a Wikipedia volume's 1,000
articles): their pointers together, then the dirents lying near each other with one read
(within 256 KB, no gap wider than a block), the groups at once, as `entries()` does.

Opening reads the header, the MIME list, the cluster pointers and the directory's last 64
entries (`TAIL_ENTRIES`: their pointers and dirents, one or two reads). Metadata (`M`), the
main page link (`W`) and the search indexes (`X`) lie there in every libzim file (the metadata
13 to 17 entries from the end), so a binary search for a key after the first of them searches
only these (`_lowerBoundKey`): `getMetadata()` and the illustration and main page lookups cost
no directory reads. The namespace scheme comes from the version as in libzim (6.1 and later:
new); only older files are checked with a search for `C`. Over the network this took the top
1M Wikipedia's open from 61 reads (39 s) to 8 (10 s). `ArchiveLibrary` likewise looks for a
Gutenberg index only when the metadata does not say Wikipedia or Wikisource.

```js
export class ZimError extends Error {}
export class ZimArchive {
  /** Opens and validates a ZIM file. Reads header, MIME list, pointer lists (lazily or eagerly). */
  static async open(input, { clusterCacheBytes = 256 * 1024 * 1024, direntCacheEntries = 50000, blockCacheBytes = 8 * 1024 * 1024, blockBytes = 65536, wholeClusterBytes = 0, wholeCompressedBytes = 0, http = {} } = {}): Promise<ZimArchive>
  async close()
  filePath: string
  header: { major, minor, uuid /* 32-char hex */, entryCount, clusterCount, mainPage /* index|null */,
            urlPtrPos, titlePtrPos, clusterPtrPos, mimeListPos, checksumPos }
  mimeTypes: string[]
  newNamespaceScheme: boolean       // true when content lives in namespace 'C'
  entryCount: number
  async getEntryByIndex(index): Promise<Entry>
  async getEntriesByIndex(indices): Promise<Entry[]>   // several at once, neighbours with one read
  async findEntry(ns, url): Promise<Entry|null>          // exact match, binary search
  async findPath(path): Promise<Entry|null>              // 'C/foo/bar' → ns 'C', url 'foo/bar'
  async findContentPath(url, namespaces = ['C','A','I','-']): Promise<Entry|null> // first hit
  async resolveRedirect(entry, maxHops = 16): Promise<Entry>   // follows redirect chains; throws on loop
  async getContent(entryOrPath): Promise<{ entry, mime, data: Buffer } | null> // follows redirects
  async getContentHead(entryOrPath, length): Promise<{ entry, mime, data, size } | null>
       // the first `length` bytes and the whole size: an uncompressed blob read only that far
       // (unless its cluster is cached or read whole: wholeClusterBytes), a compressed one from
       // its cluster. Pictures are sized from their first 16 KB (all of it when that does not say).
  async getBlobSize(entry, { cheapOnly = false } = {}): Promise<number|null>
       // uncompressed cluster: reads 2 offsets only. Compressed: decompresses (or returns
       // null when cheapOnly and the cluster is not already cached).
  async getMetadata(): Promise<Record<string,string>>  // all M/ entries with text/* mime, as UTF-8
  async getMainEntry(): Promise<Entry|null>           // header.mainPage, redirects resolved
  async *entries(start = 0, end = entryCount): AsyncGenerator<Entry> // index order, batched reads
  async lowerBound(ns, urlPrefix): Promise<number>    // first index with (ns,url) >= (ns,prefix)
}
/** Entry */
{ index, ns, url, path /* `${ns}/${url}` */, title /* falls back to url */, mimeIndex,
  mime /* string, or null for redirect/special */, isRedirect, redirectIndex /* or null */,
  cluster /* or null */, blob /* or null */ }
```

Requirements:
- Positional reads via `fs.promises` `FileHandle.read` (never load whole files). Works with files
  > 4 GB (offsets as Numbers from `readBigUInt64LE`).
- **Uncompressed clusters are never read whole**: read the needed offset-table entries and the blob
  byte range only (images/EPUBs can be tens of MB).
- Compressed clusters: decompress with `zlib.zstdDecompress` (promisified, async), `zlib.inflate`
  for type 2, `xzDecompress` for type 4. Cache decompressed clusters in a byte-budgeted LRU.
  Concurrent requests for the same cluster share one in-flight decompression.
- If `zlib.zstdDecompress` is missing (old Node), throw a clear `ZimError` mentioning Node ≥ 22.15.
- Directory entries: cache parsed entries in an LRU (count-based, e.g. 50k) — binary searches touch
  ~log2(n) entries.
- Bad magic / truncated file / out-of-range index → `ZimError` with a clear message.

### 3.2 `core/zim/xz.js`

```js
export function xzDecompress(input: Uint8Array): Buffer   // throws Error on corrupt data
```
Complete .xz container support as produced by `xz`/liblzma (and libzim): stream header/footer,
multiple blocks, multiple concatenated streams + stream padding, block header with optional
compressed/uncompressed sizes, filter chain **LZMA2 only** (others → clear error), check types
none / CRC32 / CRC64 / SHA-256 (skip check bytes; verifying CRC32 is a bonus), index skipped or
validated. LZMA2 chunk types: uncompressed (with/without dict reset), LZMA with
state/props/dict resets. Correct LZMA range decoder, literal coder with lc/lp/pb, match/rep
decoding, distances incl. align bits. Must be fast enough for multi-MB clusters (typed arrays,
no per-byte allocations; pre-size output when the block header gives the uncompressed size,
otherwise grow geometrically).

### 3.3 `core/content/html.js`

```js
/** Converts one HTML (or XHTML) document into reader blocks (§3.5); ids: the block each element id is in. */
export function htmlToBlocks(html: string, { docPath }: { docPath: string }): { title: string|null, blocks: Block[], ids: Map<string, Block> }
/** Groups blocks into chunks; builds TOC from headings; places the links linkDocs tied to blocks. */
export function chunkBlocks(blocks: Block[], { targetChars = 40000, maxBlocks = 3000 } = {}):
    { chunks: Array<{ start, chars, blocks: Block[] }>, toc: TocEntry[], totalChars, where: Map<Block, [c, b]> }
/** Where a link goes: '#id', '<archive path>' or '<archive path>#id'; null when nowhere (external, empty, the document itself). */
export function linkTarget(href: string, docPath: string): string | null
/** Ties the links of a book's documents to the blocks they lead to; keeps (`keep`) or drops the others. */
export function linkDocs(docs: Array<{ path, blocks, ids, top? }>, { keep?: boolean | (path) => boolean }): void
/** Turns tied links into `at` with where(block) → [c, b] (undefined: the block was dropped, so is the link). */
export function placeLinks(blocks: Block[], where): void
/** Character weight of a block for chunking/progress (text length; img = 600; hr = 50). */
export function blockChars(block): number
/** Image dimensions from file header bytes: PNG, JPEG (scan SOFn markers), GIF, WebP (VP8/VP8L/VP8X), BMP, SVG (width/height or viewBox). */
export function imageSize(buf: Uint8Array): { w: number, h: number } | null
/** Resolves a (possibly percent-encoded, relative) link against a document path. Returns a
 *  normalized archive path ('C/37134_logo.png'), or null for external (scheme:) / empty links.
 *  data: URIs are returned unchanged. Strips ?query and #fragment. Handles ./ ../ and leading /. */
export function resolveHref(href: string, docPath: string): string | null
```
`docPath` is the full archive path of the document including namespace for ZIM content
(`'C/The Elements of Style.37134'`), or the path inside the zip for EPUB documents
(`'OEBPS/chapter1.xhtml'`). Image `src` in output blocks is the **resolved archive path**
(the library layer rewrites it to a URL, §3.4).

Conversion rules:
- Parse with `htmlparser2` (`Parser`, `decodeEntities: true`, `recognizeSelfClosing: true`,
  `lowerCaseTags: true`). Must be robust to malformed HTML and fast on 30 MB input
  (linear time; no DOM building for the whole document is required — a streaming state machine
  is preferred; if you do build a tree, mind memory).
- Skip entirely: `head`, `script`, `style`, `noscript`, `template`, `svg`, `math` (keep alt text
  if any), `iframe`, `object`, `button`, `select`, `input`, `form` controls, elements with
  `hidden` attribute or inline `display:none`, `span.zim_info|zim_epub|zim_up` (and any element
  whose class starts with `zim_`), elements with class `pagenum`/`pageno`/`pagenumber`, links with
  class `pagenum`, `#pg-header`, `.pg-boilerplate` header (keep the PG license footer if present).
- Block-level elements create block boundaries: `p div h1–h6 blockquote pre ul ol li dl dt dd table
  thead tbody tfoot tr td th caption figure figcaption section article header footer aside nav main
  center address hr br(inside inline context → line break) img(standalone)`.
- Text: collapse whitespace runs to a single space outside `pre`; trim block edges; drop empty
  blocks. Convert `­` (soft hyphen) to nothing; keep ` `.
- `<br>` → a hard line break inside the current block (`"\n"` inside run text).
- Inline styles → run style bits (§3.5): `i em cite var dfn` italic; `b strong` bold;
  `code tt kbd samp` mono; `sup` sup; `sub` sub; class contains `smcap`/`small-caps`/`smallcaps`
  or `font-variant: small-caps` → smallcaps; `u ins` underline; `small` → smaller (bit); `big`
  and class `xhtml_big` → larger (bit). Nesting accumulates.
- Alignment: `center` element, `class` containing `center`/`centered`/`c` (exact token), or inline
  `text-align:center` → `a:'c'`; right similarly → `a:'r'`.
- Indentation: `blockquote` (and classes `blockquot`, `blockquote`, `quote`) increase `q` (quote
  depth) for contained blocks; poetry: lines inside `div.poem`/`div.stanza`/`.verse` get `v:1`
  (verse: no justification, no first-line indent); `span.i1`…`span.i9` / classes `indent1`…
  at line start add leading non-breaking spaces (2 per level).
- Lists: `li` → block `t:'li'` with `d` (nesting depth, 1-based) and `m` marker (`'•'` for `ul`,
  `'1.'`, `'2.'`… for `ol`, honoring `start`; `'a.'`/`'i.'` for `type`).
- Tables: each `tr` → block `t:'tr'` with `c: Run[][]` (one runs array per cell, colspan ignored),
  `g` = table group number (incrementing per `table` in the document), `hd: true` if all cells are
  `th`. Nested tables: flatten inner table text into the cell.
- `dt` → paragraph with bold; `dd` → paragraph with `q+1`.
- Headings `h1–h6` → `t:'h'`, `l` = level. Heading text containing only whitespace → dropped.
- Images: `img` → `t:'img'` block (`src` resolved via `resolveHref`, `alt`, `w`/`h` from numeric
  `width`/`height` attributes if present). A large `img` inside running text becomes its own
  block (splitting the paragraph). Inline images stay in the text as image runs (§3.5):
  MediaWiki formulas (`img.mwe-math-fallback-image-inline`, sized from the `width` / `height` /
  `vertical-align` in ex of their style, at 8 px per ex) and images with a numeric size at most
  32 px tall (icons, flags). A block that would hold nothing but image runs becomes image blocks
  (a formula on its own line). `mw-invert` / `skin-invert` images get `inv: 1`. Skip images whose
  src resolves to null, except emit the alt text as an italic paragraph when non-empty.
- MediaWiki: `navbox`, `sidebar`, `ambox`, `side-box`, `sistersitebox`, `portalbox` and the other
  chrome classes in `MW_CHROME_CLASSES` are dropped. A top-level `table.infobox` is moved: its
  first image (with a one-cell caption row right after it, centred and smaller) stays where the
  infobox was, and the rest goes under a "Quick facts" heading (`h` level 2) before the next
  heading of level ≤ 2, or at the end. `figcaption` / `.caption` text following an image →
  paragraph `a:'c'` with smaller style.
- `hr` → `t:'hr'`. `pre` → `t:'pre'` with `x` = raw text (preserve whitespace/newlines; strip one
  leading newline; drop if blank).
- Links: an `a[href]` puts its text (and its inline images) in link runs (§3.5) when it leads to
  something in the archive: `linkTarget(href, docPath)` gives `'#<id>'` (a place in the same
  document), `'<archive path>'` or `'<archive path>#<id>'` (the fragment percent-decoded, as ids
  are written); external links (`scheme:` or `//`, which includes `Author:X`: a colon in the
  first segment reads as a scheme, RFC 3986), empty and `data:` links, and a link to the document
  itself without a place, are no links. The runs of one link share one link object; collapsed
  spaces at its edges stay outside it.
- Every element id is recorded with the block it lands in (`htmlToBlocks`' `ids`: an id inside a
  paragraph belongs to it, one between blocks to the next; a table's ids go to its first row
  block, as rows are buffered). Parsoid's element ids in mwoffliner pages (`mwATE`, `/^mw[\w-]{2,5}$/`)
  are ignored: nothing links to them, and a section's wrapper would otherwise give its heading
  that id instead of the section's ("History").
- Element `id`s (and `a[name]`) inside a block → that block gets `id` = first such id (used for
  internal link targets; optional).
- `title`: `<title>` text if present.

### 3.4 `core/content/epub.js`

```js
/** Minimal ZIP reader (central directory; methods 0 store and 8 deflate via zlib.inflateRawSync; ZIP64 not required). */
export function readZip(buf: Buffer): { names: string[], has(name): boolean, get(name): Buffer | null }
/** Parses an EPUB 2/3: META-INF/container.xml → OPF → metadata (dc:title, dc:creator, dc:language) + manifest + spine. */
export function parseEpub(buf: Buffer): {
  title: string|null, author: string|null, language: string|null,
  docs: Array<{ path: string, html: string }>,    // spine order, XHTML documents only, UTF-8 decoded
  getFile(path: string): Buffer | null,
  mimeOf(path: string): string                  // from manifest media-type, else by extension
}
```
Paths are zip-root-relative and normalized (resolve OPF-relative hrefs, percent-decode).
Skip the Project Gutenberg "wrap" cover-only/ boilerplate docs only if trivially detectable
(optional). Never throw on a missing optional piece (no title, no creator); throw a clear Error
on a non-zip or missing OPF.

### 3.5 Blocks (the reader content model, shared by server and client)

A book is an array of blocks. Each block is a JSON object with a type tag `t`:

| t     | fields | meaning |
|-------|--------|---------|
| `'h'`   | `l` 1–6, `r` Run[], `a`?, `id`? | heading |
| `'p'`   | `r` Run[], `a`? `'c'|'r'`, `q`? int, `v`? 1, `id`? | paragraph (justified by default unless `v` or `a`) |
| `'li'`  | `r` Run[], `d` int ≥1, `m` string, `q`? | list item |
| `'tr'`  | `c` Run[][], `g` int, `hd`? bool, `q`? | table row |
| `'pre'` | `x` string, `q`? | preformatted text |
| `'img'` | `src` string, `w`? `h`? numbers (natural px), `alt`? string, `inv`? 1, `em`? 1, `q`? | image (`inv`: black on transparent, inverted on dark paper; `em`: a formula standing alone, sized with the text like image runs) |
| `'hr'`  | — | separator |

`Run` = `[text, styleBits]` tuple (compact on the wire), `styleBits` integer:
`1` italic, `2` bold, `4` mono, `8` sup, `16` sub, `32` smallcaps, `64` underline, `128` smaller,
`256` larger. Adjacent runs with equal bits are merged. Text may contain `"\n"` (hard break).
An **image run** `["￼", styleBits, { src, w, h, va?, alt?, inv? }]` is an image inside the
text: `w` × `h` CSS px at a 16 px font (the reader scales them with the text), `va` its
vertical-align in px (negative = below the baseline), `inv` as for image blocks. It counts as one
character, is never merged with text runs, and is part of the word it touches (no break before a
following comma). The reader grows a line to fit a tall one, shrinks one wider than the line,
and caps them at the line height in table cells; contents titles leave them out.
A **link run** `[text, styleBits, link]` is text that leads somewhere; an image run in a link
carries the link's fields beside its own. `link` holds one of:
- `at: [c, b]`: a place in the same book (chunk c, block b): resolved when the book is converted
  (`linkDocs`, then `placeLinks` in `chunkBlocks`; a Wikipedia article is its own chunk): a
  reference, a section, Gutenberg's contents and footnotes, a Wikisource work's other parts;
- `href: '<archive path>[#<id>]'`: elsewhere in the archive, resolved when followed (the library's
  `resolveLink`, the link route of §4): a Wikipedia's links to other articles (a lookup each, too
  many to do for every link of an article as it is converted), a Wikisource work's links to other
  works;
- `to: { book, c, b?, f? }`: elsewhere, already resolved (a static build resolves every `href`,
  since its site has no server to ask): book id, chunk, block (0 when absent), and `f` the id of
  the place in that chunk (the reader looks for the block with that `id`, or a heading whose text
  is the id with spaces for "_").
Links that lead nowhere are dropped and their text merged with the plain runs around it.
Gutenberg, EPUB and generic books keep only links within the book.
Optional fields are omitted when default (`a` absent = justified/left, `q` absent = 0).

`TocEntry` = `{ title: string, level: 1–6, c: chunkIndex, b: blockIndexWithinChunk }`.
TOC = headings with level ≤ 3 (if there are none, use level ≤ 4); cap at 2000 entries (log/flag
truncation with `tocTruncated: true` in meta). Title text = heading runs joined, `\n`→space,
trimmed, max 120 chars.

Chunking: walk blocks accumulating `blockChars`; close a chunk when it reaches `targetChars`
**and** the next block is a heading level ≤ 2, or at `1.5 × targetChars` at any block boundary, or
at `maxBlocks` blocks. Never split a block. `start` = cumulative chars before the chunk.
An empty book yields one chunk with one paragraph block `"(This book has no readable text.)"`.

### 3.6 `core/library.js` (and `server/library.js`)

`Library` is the server's (`server/library.js`); `ArchiveLibrary` is the core's, whose
`open(input, { store, … })` takes a path, a `Blob`/`File` (§3.1) or an open `ZimArchive` (taken
over: the local library opens the file once, for the metadata that decides whether to go on),
and a store (§3; none: the browser). The server's `ArchiveLibrary` subclass takes `cacheDir`
instead (default `<project>/.cache`, as `fileStore`). With `estimateSizes` (the local library)
books' sizes, which only set their thickness on the shelf (logarithmic), are not read but
estimated from the cluster pointers: a cluster's bytes (`ZimArchive.clusterBytes`) shared
among the books whose size entry lies in it; on a Quest the reads cost 8 s of a 4.5 GB
Gutenberg ZIM's open. With `checkImages: false` (for remote archives) a Wikipedia's or
Wikisource's image whose size the HTML gives, and every inline image, is not looked up in the
archive when an article is converted: each lookup is a binary search, ~6 round trips over the
network (Albert Einstein's 38 images: 39 s of the top 1M's article), and mwoffliner's images are
all there. A missing one then shows as the reader's placeholder instead of its alt text.
Gutenberg books (whose image paths may need their fallback) and EPUBs are checked as before,
each picture sized from its first 16 KB (`getContentHead`; all of it only when they do not
say): over the network a whole picture cost its every byte (Pride and Prejudice's 164: 25.7 MB,
now 3.1 MB).
With `maxIndexBuildBytes` (the local library's web addresses: 256 MB) a Wikipedia or Wikisource
whose index is found nowhere (the store, the site's `indexes/`) is indexed only up to that size:
over the network a build reads most of the file (12.7 GB for the top 1M). A bigger one gets
`indexing: { stage: 'failed', error }` at once, saying why (no index, its size, download it
instead), once, and has no books. With `bookLookups` (the local library's web addresses: 500) a
Gutenberg ZIM listing more books than that makes them from its list alone: each book's
files are not looked up as it opens (a binary search each, three per book: the largest,
`gutenberg_mul_all` with 75,962 books, had not opened after 10 minutes), its formats are its
list's flags, its cover the usual name (`C/covers/<id>_cover_image.jpg`, old scheme
`I/covers/<id>_cover.jpg`; not looked up: one that is missing loads as nothing and the page
keeps the made cover) and its size unknown (a thickness from its id). In a papers2zim file
(§2.2) its formats are its entry's `availableFormats` and its cover its `coverPath`. A book's
files are looked up when it is first opened (`_resolveBook`: its HTML and EPUB, once however
many ask, a papers2zim book's as in §2.2; `formats`, `readable` and `epub` then say what was
found, a missing one is unreadable as before). `gutenberg_mul_all` then opens from the web in
about 10 s. Chunks keep their JSON as bytes (`Uint8Array`, a Buffer on Node), with `gzip()` and
`etag` from the platform (the server's).

```js
export class Library {
  static async scan(dir, { maxGenericBooks = 2000, log = console.log, warn = log,
                           contentCacheBytes, archiveOptions, cacheDir = '<project>/.cache' } = {}): Promise<Library>
  dir: string
  generation: number    // +1 whenever the set of libraries or a catalogue changes (clients poll it)
  list(): ArchiveLibrary[]
  get(libId): ArchiveLibrary | undefined
  async rescan(): Promise<{ generation, added: id[], removed: id[], reopened: id[], failed: name[] }>
  watch({ debounceMs = 2500, intervalMs = 60000 } = {}): () => void   // automatic rescans
  unwatch()
  async close()
}
export class ArchiveLibrary {
  id: string            // URL-safe slug from the filename without .zim: lowercase is NOT applied;
                        // characters outside [A-Za-z0-9._-] → '-'; de-duplicate with -2, -3…
  file: string          // basename
  archive: ZimArchive
  kind: 'gutenberg' | 'wikisource' | 'wikipedia' | 'generic'
  async info(): Promise<LibraryInfo>                     // §4 shape, cached (indexing progress live)
  async books(): Promise<Book[]>                         // §4 shape, cached
  async book(bookId): Promise<Book | undefined>
  async content(bookId): Promise<{ meta, chunks }>       // converted + cached (byte LRU ~300 MB total)
  async chunk(bookId, n): Promise<Chunk | null | undefined> // one chunk; Wikipedia articles on demand
  async resource(bookId, path): Promise<{ data, mime } | null>  // EPUB-internal files
  async resolveLink(bookId, href): Promise<{ book, c, b?, f? } | null> // where a link's href leads
}
```
- `scan` lists `*.zim` (case-insensitive, non-recursive), opens each; a file that fails to open is
  logged and skipped (never crash the server). Split archives (`.zimaa`…) are logged as unsupported.
- `rescan` re-reads the directory: opens new files, closes removed ones, and reopens a file whose
  size or mtime changed under the same library id. Concurrent calls share one scan (a call during
  a scan triggers one more pass). A file that failed to open (e.g. still downloading) is retried
  only after its size/mtime changes. `watch` = debounced `fs.watch` on the directory (a finished
  browser download is a rename to `*.zim`) + a periodic pass; `generation` increments when
  anything was added/removed/reopened, and when a library's catalogue changes on its own (a
  Wikisource index finished, §3.8).
- `content(bookId)`: gets the HTML (or, if the book has no HTML but has an EPUB, parses the EPUB
  and concatenates the spine documents' blocks), runs `htmlToBlocks`, fills missing image `w`/`h`
  by sniffing image bytes with `imageSize` (from the ZIM / EPUB; for large uncompressed images
  read only the first 64 KB is OK if you add a range read, else read whole), rewrites image `src`
  to client URLs (`/zim/<libId>/<archive path, each segment encodeURIComponent'd>` for ZIM paths;
  `/api/libraries/<libId>/books/<bookId>/res/<encoded path>` for EPUB-internal files; `data:` kept;
  missing images (not found in archive) → replaced by their alt text paragraph or dropped),
  then `chunkBlocks`. Concurrent calls for the same book share one conversion (in-flight map).
  Conversion of a 30 MB book must not block the event loop for more than a few hundred ms at a
  time is NOT required — but it must complete (< ~5 s) and be cached.
- Wikipedia volumes (§2.5): `content()` returns only the reading metadata. It has one chunk
  per article, with sizes estimated from the HTML size (`CHARS_PER_HTML_BYTE`), the article
  titles as `toc`, and `lazy: true`. `chunk(bookId, n)` converts article n when first asked for:
  its title as an `h` level 1 block (the page's own `h1#firstHeading` is chrome), then the
  article, with images fixed as above. It is cached in the same LRU under the book's key plus
  `#n`, and concurrent requests share one conversion. The HTTP chunk route always goes through
  `chunk()`.
- Images whose width and height the page already gives are only checked for existence, not
  read (`_zimImage(path, { size: false })`).
- Links (§3.5): each document's links are tied to their blocks (`linkDocs`) before images are
  fixed (a missing image becomes a paragraph in place, so links to it still find it), and become
  `at` in `chunkBlocks`. A Wikisource work's parts are its documents (a link to a part leads to
  its heading), and `content()` keeps `parts` (path → [c, b]) for links from other works. A
  Wikipedia article's own places become `at` when it is converted.
- `resolveLink(bookId, href)`: a Wikipedia follows ZIM redirects and mwoffliner's redirects to a
  section (a tiny page whose `<meta http-equiv="refresh">` names `Article#Section`, up to 4 hops)
  to an article of the index (`positionOf`: a binary search of the title order, as the article
  search's) → `{ book: 'v<N>', c: n, f? }`; a Wikisource, the work the page is (or the nearest
  page above it that is a work: parts are subpages) → `{ book, c, b }`, at the part's heading;
  null otherwise (a page that is not an article, a main page, a file, another library).
- Book `size`: `getBlobSize(epubEntry ?? htmlEntry, { cheapOnly: true })` (null if unknown).
  Never decompress whole archives at startup; `books()` must be fast (< 1 s for this file).

### 3.7 `server/http.js` and `server/index.js`

`export function createApp(library, { publicDir, vendorDirs, log, kiwix })` → `(req, res) => void` handler.
`index.js` CLI:

```
node server/index.js [--dir <path>] [--port 8080] [--host 0.0.0.0] [--https] [--https-port 8443]
                     [--no-http] [--cert <file> --key <file>] [--max-generic 2000] [--no-watch]
                     [--kiwix-serve <url>] [--quiet]
```
- `--kiwix-serve <url>` (optional): full-text search through Kiwix's own server, kiwix-serve
  (`server/kiwix-serve.js`), which searches the Xapian indexes inside ZIM files. A library whose
  file it serves too (the same UUID, from its catalogue, asked again after a minute) gets
  `"fulltext": true` in `GET /api/libraries` and the `text` and `find` routes (§4). Without it, or
  while kiwix-serve cannot be reached, search is as before.
- `--dir` defaults to `process.cwd()`. **Conventional ports: HTTP 8080 (`--port`), HTTPS 8443
  (`--https-port`).** `--https` (also implied by `--https-port`, `--cert`/`--key`) adds the HTTPS
  listener next to plain HTTP: one process, one shared `Library`, two servers; `--no-http` keeps
  HTTPS only. Each listener tries the next 10 ports when its port is busy. `main()` returns
  `{ server, servers, library, port, httpPort, httpsPort, urls, close }`.
- The directory is watched (`Library.watch`) unless `--no-watch`: ZIM files added, replaced or
  removed while the server runs are picked up, and clients re-shelve by themselves.
- `--https`: use `--cert/--key` if given, else generate a self-signed certificate with `selfsigned`
  (SAN: localhost, 127.0.0.1, all local IPv4 addresses) and cache it in `<project>/.cert/`
  (regenerate when expired or when the address set changes). WebXR needs a secure context:
  `localhost` is fine over HTTP; a headset on the LAN needs HTTPS.
- On start print: the libraries found (file, title, book count), and URLs for every listener
  (`http(s)://localhost:port` plus each LAN IPv4) with a hint about HTTPS for headsets. Graceful shutdown on SIGINT/SIGTERM.
- Never crash on a bad request: catch everything, respond 500 JSON, log.

### 3.8 `core/wikisource.js`

```js
export function isWikisource(meta): boolean
export function genreOf(categories): string        // first matching GENRES rule, else 'Other works'
export function yearOf(categories): number | null  // from "1926 works"
export function cleanCategories(categories)        // drops maintenance/licensing categories
export async function buildIndex(archive, { onProgress(stage, fraction), log }): Promise<Index>
export function indexName(archive)                 // wikisource-<uuid>.v<N>.json, a name in a store (§3)
export async function loadIndex(store, name, archive) // null when absent / stale / other archive
export async function saveIndex(store, name, index)   // store.writeText: atomic on disk
export async function collectWork(archive, rootUrl, { maxParts = 1200, maxBytes = 36e6, expectedParts })
    : Promise<{ parts: [{ url, path, html, depth }], truncated, total }>
// Index = { version, uuid, works: [[url, title, entryIndex, parts, coverPath|null, year|null, categories[], author|null]] }
```
- **Index build** (~110 s for the reference ZIM, run in the background by `ArchiveLibrary` on first
  open, then cached): (1) structure scan of all entries → works + subpage counts + `Author:`
  pages; (2) each work's main page, in cluster order (each cluster decompressed once):
  categories, year, cover = first image ≥ 120 px wide that is not page furniture (licence
  banner, `*.svg.png` icons, logos, ornaments), title-page text; (3) `Author:` pages → links to
  works (a link to a subpage credits its work). A work with several credits (author, translator,
  editor) gets the one whose surname appears on its title page, else the first.
- While the index is built the library's `books()` is empty and `info().indexing` =
  `{ stage: 'queued'|'scan'|'works'|'authors', progress: 0..1 }` (`stage: 'failed', error` on failure);
  when it is ready the catalogue is rebuilt and `onChange` → `Library.generation++`.
- **Books**: id `w<entryIndex>`, `genre` (also `shelf`), `year`, `parts`, `rank: null`,
  `size = (parts + 1) × 30000` (shelf thickness follows length), `cover` (or null), `author`
  (or null).
- **Reading** (`content()`): `collectWork` = main page, then subpages depth-first in the order
  their parent links them; the main page may link any descendant, other pages only their own
  descendants (so in-text links to sibling chapters cannot reorder the book); if links cover less
  than half of the known subpages, unlinked ones are appended in natural order (`Chapter_2` <
  `Chapter_10`). Each part goes under its own heading (main page h1, depth 1 h2, deeper h3) and
  through `htmlToBlocks`, whose skip rules drop MediaWiki chrome (`.ws-noexport`, `.noprint`,
  `.mw-editsection`, `.navbox`, `.catlinks`, `.printfooter`, `.zim-footer`, `.licenseContainer`,
  `.licenseBanner`, `.pr_quality`, …; ids `firstHeading`, `contentSub`, `catlinks`, `footer`, …).
  Capped works end with a note "This edition includes the first N of M parts".

## 4. HTTP API

(A static build for GitHub Pages, `tools/build-pages.mjs`, answers with plain files. `api/libraries`
and `api/version` carry `"static": true`; with it, the client hides the Rescan buttons and asks for
a library's files by their static names (`api.js`): a path cannot be both a file and a folder, so
they are under `api/library/<id>/`: `books.json`, `books/<book>/index.json`,
`books/<book>/chunks/<n>.json`. Without `--zims` the catalogue is empty and the client says the
online version has no books. With `--zims` the server's answers are saved with every URL made
relative (`/zim/…` → `zim/…`, `/api/libraries/…` → `api/library/…`), the images at their decoded
paths (each name as `fileName` in `util/file-names.js` makes it: names Windows cannot store, such
as Wikipedia images with quotes, get `" < > : | ? * \ /`, control characters, `%`, a final dot or
space and device names percent-escaped, and the URL names the escaped file, encoded once more;
an image name longer than 200 bytes is shortened to its start, `~`, a hash and its extension;
library and book ids are named the same way, and `api.js` asks for them so), and a Wikipedia gets
`titles.json`, `{ volumeSize, titles }` in the app's title order, which the client searches
itself in place of `/articles` (same result shape, no redirect aliases). All
client URLs are relative, so the site works under a path. Pages sends `max-age=600`: the client
fetches `api/libraries` and `api/version` with `cache: 'no-cache'`, and the build gives every module
URL a version tag (`?v=<hash>`), so a reload after a deploy never mixes old and new modules.)

All JSON responses: `Content-Type: application/json; charset=utf-8`. Errors: `{ "error": "..." }`
with 400/404/500. Unknown `/api/*` → 404 JSON.

**`GET /api/libraries`** →
```json
{ "generation": 1, "libraries": [ {
  "id": "gutenberg_en_lcc-pe_2026-03", "file": "gutenberg_en_lcc-pe_2026-03.zim",
  "kind": "gutenberg", "title": "Gutenberg · English language (PE)",
  "zimTitle": "Project Gutenberg Library", "description": "English language",
  "longDescription": "English language studies, …", "language": "eng", "date": "2026-03-05",
  "creator": "gutenberg.org", "publisher": "openZIM", "name": "gutenberg_en_lcc-pe", "flavour": null,
  "bookCount": 258, "illustration": "/zim/gutenberg_en_lcc-pe_2026-03/M/Illustration_48x48%401",
  "shelves": ["PE"] } ] }
```
(`illustration` null when absent; missing metadata fields are `null`.) `title` is what a library is
shown by (`libraryTitle`), `zimTitle` the ZIM's own: they differ for Kiwix's Gutenberg ZIMs of one
Library of Congress class (name `gutenberg_<lang>_lcc-<code>`, all titled "Project Gutenberg
Library"), named "Gutenberg · <description> (<CODE>)" (without the "Project Gutenberg books: " that
papers2zim's descriptions begin with), for Kiwix's whole Gutenberg collections
(`gutenberg_<lang>_all`), "Gutenberg · every book (<LANG>)" and, for `gutenberg_mul_all`,
"Gutenberg · every book in every language", and for Wikipedia editions of one topic,
told apart by `flavour` (the ZIM's Flavour): "<title> (introductions)" for mini, "(no pictures)" for
nopic, the plain title for maxi. Signs and the library card leave out a description the title
already says (`descriptionBeside`). `generation` changes when
libraries are added/removed/replaced or a catalogue finishes building: clients poll it and
re-fetch. Wikisource libraries (`"kind": "wikisource"`) add `"genres": [{ "name": "Novels",
"count": 1644 }, …]` (largest first; `shelves` = genre names) and `"indexing": null | { "stage",
"progress" }` (live; `bookCount` is 0 until the index is ready; `"stage": "queued"` while it
waits for its turn, see below).

A folder's index builds (Wikisource, Wikipedia) go through one `IndexQueue`
(`core/util/index-queue.js`): archives over 1 GB are indexed one at a time, the smallest
first, and smaller ones at once. Builds share the main thread and libuv's four threads, so
together they only slow each other down: 8 Wikipedias re-indexed at once took 52 min, Simple
English 20 min instead of about 1. A folder scan holds the queue until it has opened every new
archive, so the order does not depend on the file names. `ArchiveLibrary.open` without a queue
builds at once. A queued job is the whole build: its index kept and its checkpoint removed
included, so the next starts after them. When its turn comes, a build first looks in the store
again: an index made meanwhile under the same name (a copy of the ZIM, which has the same UUID,
or the same file opened twice) is taken, not built again ("index found (made meanwhile for a
copy of this file)"). Copies once shared a checkpoint: one's removal ran while the other built.

**`POST /api/rescan`** → rescans the ZIM folder now: `{ "generation", "added": [ids],
"removed": [ids], "reopened": [ids], "failed": [file names], "libraries": [ … ] }`. `GET` → 405.

**`GET /api/version`** → when the website last changed: `{ "changed": ISO-8601 | null, "file":
"js/interaction.js" | null }`, the newest modification time among the client files (`public/`,
dotfiles skipped), walked on every request since the files may change while the server runs.
`Cache-Control: no-store`.

**`GET /api/libraries/:lib/books`** →
```json
{ "library": "<libId>", "books": [ {
  "id": "37134", "title": "The Elements of Style", "subtitle": null,
  "fullTitle": "The Elements of Style", "author": "William Strunk", "authorId": "…" ,
  "rank": 3, "shelf": "PE", "language": "en",
  "formats": { "html": true, "epub": true, "pdf": false }, "readable": true,
  "cover": "/zim/<libId>/C/covers/37134_cover_image.jpg",
  "epub": "/zim/<libId>/C/The%20Elements%20of%20Style.37134.epub", "size": 123456 } ] }
```
`rank` = 1-based popularity position. `readable` = has HTML or EPUB that exists in the archive.
`cover`/`epub` null when absent (verify existence with `findPath`). Ids are strings.
`authorId`/`language`/`shelf` null when unknown (in Kiwix's newer Gutenberg files, §2.2,
`authorId` is the author's slug, `"totius"`, and `shelf` a class such as `"P"` or `"CDEF"`, with
covers `….webp`). Wikisource books (§3.8) have `rank: null` and add
`"genre": "Novels", "year": 1926, "parts": 44` (`year` may be null); the full list is returned
(17,693 works ≈ 0.8 MB gzipped) and filtered into rooms by the client (§5.6). Wikipedia volumes
(§2.5) have `id: "v<N>"`, `title` = the range ("Aachen – Abbey", or one title),
`subtitle: "Volume N of M"`, `rank: N`, `size: null`, and add `"volume": N, "volumes": M,
"range": [first, last], "articles": 1000, "emblem": "<the archive's illustration URL>"`; the
library info of a Wikipedia adds `"articles"` (the total) and, like Wikisource, `"indexing"`.

**`GET /api/libraries/:lib/books/:id`** → reading metadata (triggers conversion):
```json
{ "library": "<libId>", "id": "37134", "title": "…", "subtitle": null, "author": "…",
  "cover": "…|null", "source": "html" | "epub", "totalChars": 123456,
  "chunks": [ { "start": 0, "chars": 40210, "blocks": 312 } ],
  "toc": [ { "title": "CONTENTS", "level": 2, "c": 0, "b": 14 } ], "tocTruncated": false }
```
A Wikipedia volume's metadata adds `"lazy": true`: its chunk sizes are estimates, and the reader
replaces each with the real character count when the chunk arrives (§5.2).

**`GET /api/libraries/:lib/books/:id/chunks/:n`** → `{ "index": n, "blocks": [ … ] }`
(400 for non-integer `n`, 404 out of range). Responses may be gzip-compressed when the request
accepts it (recommended: large chunks compress ~4×).

**`GET /api/libraries/:lib/books/:id/res/<path>`** → raw EPUB-internal file with its mime.

**`GET /api/libraries/:lib/books/:id/link?to=<href>`** → `{ "library": lib, "to": { "book", "c",
"b"?, "f"? } }`: where a link run's `href` (§3.5) leads (`resolveLink`); 404 when it leads to
nothing in the library. A static build has no such route: it resolves every `href` of the chunks
it saves into `to` (`resolveLinks` in `tools/build-pages.mjs`) and drops the links that lead
nowhere.

**`GET /api/libraries/:lib/articles?q=<prefix>&limit=<n>`** (Wikipedia libraries only, 404
otherwise) → `{ "library": lib, "articles": [ { "title", "book": "v<N>", "n", "from"? } ] }`:
articles whose title starts with `q` in title order (matched by `titleKey`, so case, accents, a
leading "The" and punctuation are ignored), the one titled exactly `q` first; `book` is the volume
and `n` the article's chunk in it. A binary search over the sorted index, started within the
volume that the volumes' first and last titles (in memory) point to, reads ~10 directory
entries (a few ms on 1 M articles; each a round trip over the network); the results are read
together (`getEntriesByIndex`). Articles are also found by their other names, the ZIM's
redirects ("NYC" → "New York City", `from` = the redirect's title): a prefix search over the
URL index (Wikipedia URLs are titles with "_" for spaces; URLs are case-sensitive, so `q` is tried
as typed, with a capital first letter, in capitals and in title case; at most 400 entries per
spelling), each redirect resolved to its article's position in the index (`searchRedirects` in
`wikipedia.js`; the spellings searched at once, a spelling's redirects resolved 8 at a time). Title matches come first, except that another name typed in full leads; an
article appears once. `limit` defaults to 12, at most 50. Empty while indexing.

**`GET /api/libraries/:lib/text?q=<words>&start=<n>&limit=<n>`** (libraries with `"fulltext":
true`, 404 otherwise, 502 when kiwix-serve fails) → `{ "library": lib, "total", "results": [ {
"title", "author"?, "snippet": [[text, hit]], "find": { "words", "hits", "terms" }, "words",
"path", "to": { "book", "c", "b" } } ], "unplaced" }`: kiwix-serve's full-text hits in its order
of relevance (`limit` defaults to 10, at most 50), each placed in the library (`placeOf`): the
book (a Gutenberg book by the number in its page's name, titled and authored as the library
lists it; a Wikipedia article's volume and chunk; a Wikisource page's work, its part placed by
`find`). `snippet` is kiwix-serve's excerpt with its hit words marked (1); `find` is what to look
for in the book (`snippetTarget`, `core/content/find.js`): up to 6 words in a row around the
first hit, the hit words, the query's words. Hits that are no book (an image, a page outside the
works) are dropped and counted in `unplaced`.

**`GET /api/libraries/:lib/books/:id/find?t=<query words>&w=<words in a row>&h=<hit words>&path=<archive path>&c=<n>`**
→ `{ "library": lib, "at": { "c", "b", "exact" } | null, "beyond"? }`: where a full-text hit is
in the book (`findText`): the block, from the page `path` names (a Wikisource part, placed
exactly now) or chunk `c`, holding most of the query's words (10 points each, other endings
allowed: "harpoon" finds "harpoons"), then the snippet's words in a row (5, `exact`), then the hit
words (1 each); the first among equals. A Wikipedia volume's article is one chunk and a
Wikisource part is read for 8 chunks; a Gutenberg book is read whole. `beyond: true` (and no
`at`) when the page belongs to this work but lies past what it holds (a work is cut at 1,200
parts or 36 MB, §3.8).

**`GET /zim/:lib/<archivePath>`** → raw entry content. `<archivePath>` is `ns/url` with each
segment percent-encoded (decode each segment, join with `/`). Follows ZIM redirects internally.
Headers: `Content-Type` from the entry mime (append `; charset=utf-8` for `text/*` without
charset), `Content-Length`, `ETag` (`"<uuid>-<entryIndex>"`), `Cache-Control: public,
max-age=86400`; honor `If-None-Match` (304) and single `Range: bytes=` requests (206) for audio.
HTML entries are served as-is (debug aid; the client never navigates to them).

**Static:** `/` → `public/index.html`; other paths → files under `public/`;
`/vendor/three/*` → `node_modules/three/*`; `/vendor/iwer/*` → `node_modules/iwer/build/*`; the
other packages of `server/vendor.js` (the local library's worker libraries; `common` → its `src`,
the Hallway's door contract; and the shared session's: `layersharedsession` → its `public/js`,
`trystero-nostr`, `trystero-core`,
`noble-secp256k1`), their bare imports made relative (`trystero`, `@trystero-p2p/core`,
`@noble/secp256k1`), since the page names them by relative URL, not through the import map.
Correct MIME types (`.js` → `text/javascript`, `.mjs`, `.css`, `.html`, `.json`, `.png`, `.jpg`,
`.svg`, `.woff2`, `.wasm`, `.glb`, `.hdr`, `.ico`…). Reject path traversal (`..`) with 400/404.
`Cache-Control: no-cache` for `public/` files (so edits show up), long cache for `/vendor/`.

## 5. Client

```
public/
  index.html             Landing overlay + canvas host, import map, Enter VR button.
  css/style.css
  reader-test.html       2D harness: pick a library/book, render pages on a <canvas>, arrows to flip.
  js/
    api.js               (exists) fetch wrappers for §4.
    config.js            (exists) shared constants.
    util/books.js        (exists) sorting (keys cached per book, sorted lists cached per array and
                         mode: never mutate a library's array), letters, bookDims, hashing.
    util/storage.js      safe localStorage get/set JSON (try/catch; namespaced STORAGE_PREFIX).
    reader/layout.js     text layout engine: blocks → positioned lines/items (pure, canvas measure).
    reader/reader.js     BookReader: chunk loading, pagination, page rendering to canvas.
    world/textures.js    procedural canvas art (wood, paper edges, spines, covers, signs); no three.js.
    world/canvas-texture.js  three.js textures from canvases / ImageBitmaps (canvasTexture, disposeTexture).
    world/atlas.js       spine atlas layout + painter (no three.js, shared with the worker).
    world/atlas-worker.js  module worker painting atlases on an OffscreenCanvas.
    world/room.js        the library room (floor, walls, ceiling, windows, lights, decor).
    world/shelves.js     bookcases + books (merged geometry, spine atlases), picking, locate.
    world/book3d.js      a single free-standing book: closed/open, cover, pages, page turn anim.
    world/world.js       World facade: builds room + shelves from libraries, layout, collisions.
    xr/controls.js       input: XR controllers/hands, desktop mouse+keyboard, touch; locomotion.
    ui/text-view.js      the text view (§5.8): the library's book in AriaMoKr/common's TextView.
    ui/overlay.js        DOM overlay: library info, search, help (non-VR); setReading(bool) fades it while a book is open.
    interaction.js       app state machine: browse → inspect → opening → read; wires everything.
    rooms.js             which books are shelved: the current place (one library, or one room of a huge one).
    audio.js             tiny WebAudio synth: page turn, book slide/thud, UI click.
    perf.js              ?perf recorder (frame timing, events, segments), a no-op unless started (§5.7).
    debug-info.js        "Copy debug info": the page's last 20 errors (startErrorLog) and a report (debugReport); "Save screenshot" (screenshot).
    reset.js             "Reset stored data": the parts of what the site keeps in the browser (RESET_PARTS), cleared by resetStoredData.
    scene.js             scenes: sceneOf / restoreScene / saveScene / savedScene / parseScene (one saved in the browser).
    perf-scenarios.js    built-in performance scenarios, loaded only by perf.run().
    main.js              bootstrap: renderer, scene, camera rig, XR session, loop, IWER dev flag.
```

### 5.1 Shared conventions
- Units metres, +Y up, the player starts at `world.spawn` facing `-Z` rotated by `spawn.yaw`.
- `renderer.outputColorSpace = SRGBColorSpace`; textures created from canvases set
  `colorSpace = SRGBColorSpace`, `anisotropy = renderer.capabilities.getMaxAnisotropy()` (cap 8)
  for text textures, mipmaps on.
- **Quest performance budget:** ≤ ~150 draw calls, ≤ ~500k triangles visible, no real-time shadows
  (fake with baked/gradient textures, AO-ish darkening), ≤ ~400 MB GPU textures. 72 fps target.
  Prefer `MeshLambertMaterial`/`MeshBasicMaterial`/`MeshStandardMaterial` sparingly.
- A *book descriptor* is the §4 book object plus `libId` (the client adds `book.libId`).
- Persisted settings (via `util/storage.js`): `settings` = `{ sort, fontScale, theme, snapTurn,
  smoothMove, sound, handedness }`, reading position `pos:<libId>:<bookId>` =
  `{ c, b, w?, t, label }` (the reader's place, §5.8: a block and, from the text view, the word w
  on its line; when; the page's label), `recent` = array of `{ libId, id, t }` (max 20).

### 5.2 Reader (`reader/layout.js`, `reader/reader.js`)

```js
export class BookReader {
  constructor({ libId, book, width = PAGE_PX.w, height = PAGE_PX.h, fontScale = 1, theme = 'paper', layoutStepMs = 4 })
  async load(): Promise<meta>                    // §4 reading metadata (via api.getBookMeta)
  meta
  firstRef(): PageRef                           // { c: 0, p: 0 }
  async next(ref): Promise<PageRef|null>        // null at end of book
  async prev(ref): Promise<PageRef|null>        // null at start
  async render(ref, canvas, { side }?): Promise<void> // draws the whole page; side 'left'|'right' adds the gutter shadow
  async renderBlank(canvas, { side }?)          // paper background only (e.g. left of page 1)
  pageNumber(ref): { n, estimated }; totalPages(): { n, estimated }
  anchorOf(ref): { c, b }                       // first block (chunk-local index) starting on/at the page
  async refForAnchor({ c, b }): Promise<PageRef>
  async refForToc(entry): Promise<PageRef>
  async refForProgress(fraction 0..1): Promise<PageRef>
  progressOf(ref): number                       // 0..1 by characters
  labelOf(ref): string                          // e.g. "12 / ≈340"
  fontScale; setFontScale(s)                    // clears layouts; callers re-resolve refs via anchors
  theme; setTheme('paper'|'sepia'|'night')
  linkAt(ref, x, y): { link, rects } | null     // the link at page pixel (x, y) of a page shown; rects: its words, one per line
  async blockOfId(c, id): Promise<number|null>  // the block of chunk c with that id (or a heading named so)
  dispose()
}
// PageRef = { c: chunkIndex, p: pageIndexWithinChunk }
```
- Each chunk is paginated independently (a chunk starts on a fresh page). Layout of a chunk is
  computed on first need and cached; neighbours are prefetched.
- A chunk is laid out in steps of ~`layoutStepMs` (`ChunkLayout.step` in layout.js), with a
  `setTimeout(0)` between steps so frames keep rendering. Each page is final as soon as it is
  decided, and the result is identical to a one-shot `layoutChunk`. Callers wait only for what
  they need: `render` and `next` for that page, `refForAnchor` / `refForProgress` until the
  target page, `prev` into the previous chunk for that whole chunk. A Wikipedia article can be
  240,000 characters (six normal chunks); laid out in one go it blocked a Quest 3 for 370 ms.
  `dispose` and `setFontScale` stop layouts in progress. Each finished layout is a `layout`
  perf event (wall time, work time, steps, pages).
- Page look: paper background (subtle vignette/grain baked once), margins ~8%, running header
  (book title, small caps, light) and footer (page label). Body serif font stack
  `"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif`, base size
  ≈ 30px × fontScale at 1024 px width, line height 1.45. Justified paragraphs with first-line
  indent (except after headings / when `a`/`v` set), headings centered bold larger with space
  before, verse lines unjustified, lists with hanging markers, `pre` in monospace (shrink font to
  fit the longest line down to a minimum, then wrap), tables laid out with column widths from
  content (shrink font if needed; fall back to stacked cells), images scaled to fit the text box
  (keep aspect; never upscale beyond 2×; an image taller than the remaining space moves to the
  next page; images taller than a full page are scaled down to fit), `hr` as a short centered
  rule. Styles: italic/bold/mono/smallcaps (render uppercase at 0.8 size)/sup/sub/underline/
  smaller/larger. Hyphenation not required; break long words that do not fit a line.
- Lines must never be split across pages; a heading must not be the last thing on a page
  (keep-with-next). Widows/orphans: best-effort.
- Links (§3.5): a link's text is drawn in the theme's `link` colour (an ink blue; light blue on
  night paper), apart from plain text, and its draw items carry the link (`ln`) and their advance
  (`w`). `linkAt` takes the nearest link within 0.35 em of the point (a laser is not exact): its
  link object and the rectangles of its words on that page, joined along each line.
- Images are loaded with `new Image()` (`decoding = 'async'`) and decoded (`img.decode()`, off the
  main thread) before use, cached; `render` awaits images on
  that page (timeout 8 s → draw a placeholder box with alt text). Missing `w/h` → use the loaded
  image's natural size at layout time (layout may await image loads for that chunk).
- `reader-test.html` demonstrates the reader with a library/book picker, two-page spread view,
  arrow keys / buttons, font scale, theme, TOC dropdown, progress slider.

### 5.3 World (`world/*.js`)

```js
export class World {
  constructor({ renderer, scene })
  group: THREE.Group                         // added to scene by constructor
  async build(collections: Array<{ library, books }>, { sort = 'title' } = {}): Promise<void>
       // (re)builds shelves for all libraries; can be called again with another sort.
  shelves: Bookshelves
  teleportTargets: THREE.Object3D[]          // meshes a teleport ray may land on (floor)
  spawn: { position: THREE.Vector3, yaw: number }
  kiosk: { position: THREE.Vector3, yaw: number }   // where the catalog panel stands (facing yaw)
  constrain(from: Vector3, to: Vector3, radius = PLAYER.radius): Vector3   // walkable + collisions (XZ)
  isWalkable(x, z): boolean
  setDoor({ title, subtitle, sign, color, view }) // before the first build: the door back (hallway.js doorOf)
  door: Door | null                          // made on the first build after setDoor
  update(dt, camera)                         // per frame: lazy spine textures/LOD, ambient anims, the door's glow
  dispose()
}
```

**The door** (`world/door.js`; its portal is AriaMoKr/common's `portal.js`): a doorway like the Hallway's own
(https://ariamokr.github.io/hallway/), leading where the way out leads (§5.6). It stands against the
wall behind the spawn point, the way one came in: in the rotunda at the far side of the circle
(`{ x: 0, z: R − 0.1, yaw: π }`; the wall curves forward to its sides, so it stands a little off
it), in the hall in the middle of the wall behind the kiosk; the rotunda's windows keep 2.3 m
clear of it (`windowAnglesBesideDoor`). A wooden frame 1.1 × 2.25 m and 0.16 m deep (one draw call,
the room's wood), its opening a portal (the Hallway's shader: one picture as the far wall of a
room behind, its edges stretched back as floor, walls and ceiling, with parallax per eye; a veil
and a rim glow in the door's colour, brighter when pointed at, a little when stood within
1.7 m), a plaque on the wall to its right and a sign over it in the Hallway's green enamel and
gold. Through it: the Hallway's own view out of this library's door there, which the Hallway
renders and publishes (its README, "The view from your door": `views/views.json` beside its
page, the entry named by the way back's `?from=`, else this door's id: common's `hallwayViews`, a 2:1 picture and how to hang it: `depth`,
`pictureHeight`, `eye`, `horizon`, `aspect`, checked by `viewParams`; `Door.loadView`, common's `setView`),
loaded after the room is built; until then, offline, or without one, a painted view down the
Hallway (its lamps, its marble floor, this library's door glowing gold, dusk in the end window).
A door to another place (`?back=` not on the Hallway) shows that place's glow and name. 4 draw calls in
all. Pure helpers for Node: `doorPlace(room)`, `doorLocal` / `doorWorld` (its frame: origin at
the sill's middle at the portal, +z into the room, +x to the right of someone facing it),
`doorCrossed` (a head 0.06 m past its front, between the jambs), `doorCorridor` (`constrain`
lets a walk go straight into it, the centre kept 0.2 m from the jambs and short of the portal),
`rayDoor` (its front: the opening, or the frame, which stops the laser).

```js

export class Bookshelves {
  group: THREE.Group
  raycast(raycaster): { book, point, distance } | null     // nearest visible book hit
  getBookTransform(book): { position: Vector3, quaternion: Quaternion, dims: {w,h,d} } // world space, of the book in its slot
  hideBook(book); showBook(book)              // remove from / restore to its shelf (merged geometry)
  setHighlight(book | null)                   // hover highlight (e.g. slight pull-out + emissive tint)
  locate(book): { position: Vector3, yaw: number }   // a standing spot ~1.3 m in front of its bookcase, facing it
  books(): book[]                              // in shelf order
  makeSpineCanvas(book): HTMLCanvasElement     // same artwork as on the shelf (for Book3D)
}

export class Book3D {
  constructor({ book, dims, spineCanvas, renderer })
  group: THREE.Group                // origin at the book's centre; closed book: spine on -X, front cover faces +Z
  async loadCover(): Promise<void>  // uses book.cover URL or a generated cover; never rejects
  state: 'closed' | 'opening' | 'open' | 'closing'
  open(): Promise<void>; close(): Promise<void>     // animated (~0.6 s); when open the spread faces +Z
  setPages(leftCanvas | null, rightCanvas | null)   // uploads canvases to the open pages (CanvasTexture.needsUpdate)
  turn(direction: 1 | -1, { left, right }): Promise<void>  // animated page turn ending on the new spread
  pageSize: { w, h }                 // metres of one open page, unscaled (≈ dims.d × dims.h)
  readingScale: number               // group scale that makes one page READ.pageWidth wide
  centerWhenOpen: boolean            // true (default): content slides so the open spread is centred on
                                     // the origin; false: the spine stays at x = −d/2 while opening
  hitTestPages(raycaster): { side: 'left'|'right', uv: Vector2 } | null
  update(dt)
  dispose()
}
```
- **Layout:** one or more *sections* (one per library, in the order given), each a run of
  bookcases holding that library's books in the chosen sort order, left-to-right, top shelf to
  bottom. Books sit upright, spines facing out, packed with small random gaps; a shelf row is
  filled until the next book does not fit; occasional book leaning/lying stacks are optional decor.
  The top of each bookcase carries a small label with its range (e.g. `"Ab – Ch"` for title/author
  sort, `"#1 – #160"` for popularity); the first bookcase of a section has a larger section sign
  with the library title: a thin brass board with the text on its front and plain brass (no text)
  on its back and edges, so it is visible from behind too. It is one mesh with one material (the
  back and edges are UV-mapped to the canvas's plain margin), so one draw call: a material per box
  face cost six.
- **Room:** an inviting library hall sized to the content. ≤ ~24 bookcases: a rotunda (bookcases
  on a circle, facing inward, around a central area with the kiosk and a reading table/armchair
  decor); more: a rectangular hall with parallel aisles of double-sided bookcases. Every frame the
  shelves hide the books of bookcases the viewer stands behind (their back faces the viewer), and
  in a hall those behind a nearer row: a row is as tall as a bookcase, so from below its top a
  bookcase whose front, projected from the eye onto the row's middle plane, falls within the row's
  solid stretch (`hallRows`, `behindRow` in `shelves.js`; 10 cm margin) cannot be seen. At the
  hall's entrance that leaves ~10 of the 100 bookcases facing the viewer (52 instead of 182 draw
  calls per eye); a check by ray sampling from 92 places never found a hidden one in view. Warm lighting
  (hemisphere + a few point lights; no shadows), wooden floor, walls, tall windows or arches,
  ceiling. Procedural canvas textures only (no external image files required). The windows' glass
  (one merged mesh) and the rotunda's oculus show the late afternoon outside the Hallway's doors:
  AriaMoKr/common's `sky.js` (`skyTexture`, painted once and shared, 45-68 ms on a Quest 3 behind
  the first room's loading; `skyMaterial`, the panorama by the direction from the eye, at
  infinity), turned per room by its `uYaw`: in a rotunda the low sun stands a little to one side
  of the window most to the left of the spawn point (`rotundaSkyYaw`), a hall is laid out as the
  garden is (0). The candles light the rooms as before.
- **Spines:** canvas-rendered into atlases (e.g. 2048² per bookcase): base colour per book
  (palette of cloth/leather colours by hash), gilt bands, title (vertical, auto-fit, wrapping to
  2 lines for wide spines), author short name near the bottom. Must be legible at ~1.5 m in VR.
  **Quest 3 is the performance target** (development PCs are far faster: anything that stutters
  there is unusable on the headset). Atlases have three levels: *low* (1/8 scale, coloured bands
  and the label plate, requested for every bookcase by `build()`), *mid* (1/4 scale, small titles, ~1 MB, painted for every
  bookcase, nearest first) and *high* (full scale, legible titles, ~16 MB) only for at most 6
  bookcases within 4.5 m (horizontal), because spine titles are only legible that close on a
  Quest. A sharp atlas is dropped beyond 4.5 + 1.5 m, or displaced only by a bookcase at least
  1.5 m nearer (hysteresis: no repainting while standing or swaying). A room with at most 6
  bookcases (e.g. the 258-book Gutenberg room) fits the budget: all its bookcases get sharp
  atlases regardless of distance and keep them, and the mid level is skipped. A room of more than
  64 bookcases (only the all-libraries place) keeps mid atlases for the 64 nearest only, dropping
  one once it is more than 80th nearest. While the viewer walks (smoothed horizontal speed above
  0.4 m/s, until it falls below 0.15 m/s; a teleport is not walking), no sharp atlas is started
  and, in a room of more than 64 bookcases, at most one mid atlas per second; standing still,
  they catch up at once. On a Quest 3 nearly every finished atlas (343 of 406 in one run) had a
  dropped frame in the three frames before it arrived. Every frame, the books of bookcases the viewer stands
  behind (behind the bookcase's mid-plane, where its back and side panels hide every book) are
  not drawn: about half of a hall. Atlases are painted in a module worker on an OffscreenCanvas
  (`atlas-worker.js`), and the main thread only uploads them, at once and timed (`initTexture`,
  an `upload` perf event). The worker's canvas is a software one (`willReadFrequently`): a
  GPU-backed canvas is rasterized in the GPU process when its bitmap is taken, which the
  headset's frames also need (`?atlas=gpu` restores it, for comparison). The worker returns an `ImageBitmap`
  in exactly the layout three.js uploads: `imageOrientation: 'flipY'` (WebGL ignores `flipY` for
  bitmaps), `premultiplyAlpha: 'none'` and `colorSpaceConversion: 'none'`. With the defaults, the
  browser converted each bitmap on the main thread at `texImage2D`, and on a Quest 3 half of the
  uploads, small ones too, dropped a frame (3–4 % with matching options). Main-thread
  painting, even time-sliced, caused 15–80 ms frame spikes on a fast PC, because the browser
  defers canvas rasterization until the upload. The worker loads only relative modules
  (`atlas.js`, `textures.js`, `util/books.js`, `config.js`): module workers have no import map,
  so none of them may import three. Where module workers or OffscreenCanvas are missing, or the
  worker fails, painting falls back to the main thread, ~3 ms per frame
  (`atlasPainter().step()`), and low atlases are painted during `build()`. With the worker,
  `build()` posts every bookcase's low atlas at once; until one arrives the bookcase shows a
  shared plain placeholder texture, so the material always has a map and the swap needs no shader
  recompile. `shelves.ready()` resolves when all low atlases are in, and `World.build` waits for
  it (at most 3 s) while the room is still hidden behind the fade or the loading screen. Mid and
  high are painted one at a time after the lows (the worker works in order). Late results for a
  room that was rebuilt meanwhile are closed and dropped. Changing level is a texture
  swap (low and mid textures are kept). Spine text uses an offset dark copy, never `shadowBlur`
  (it blurs every glyph on the CPU).
- **Book3D:** cover image texture on the front (cover loaded from `book.cover`; fallback generated
  cover with title/author), spine artwork, page-edge texture, back cover. Opening rotates the front
  cover; when open, the two page planes show reader canvases, slightly curved/tilted is a bonus.
  Page turn: an animated page leaf flipping over (simple bend is enough).

### 5.4 Input (`xr/controls.js`)

```js
export class Controls extends EventTarget {
  constructor({ renderer, camera, rig /* THREE.Group containing camera */, scene, world, domElement })
  pointers: Pointer[]          // active pointers this frame
  update(dt)                   // per frame: poll gamepads, move rig (if locomotion enabled), update rays
  locomotionEnabled: boolean   // false while reading (sticks are then reported but do not move)
  teleportTo(position: Vector3, yaw?: number)   // moves the rig so the *viewer* stands there
  setRayVisible(visible)
  // events (CustomEvent detail):
  //   'select'      { pointer }      trigger / pinch / mouse click / tap
  //   'selectstart' { pointer }   'selectend' { pointer }
  //   'squeezestart'/'squeezeend' { pointer }     grip
  //   'axis'        { hand: 'left'|'right', x, y }      thumbstick, every frame when |v| > deadzone
  //   'flick'       { hand, dir: 'left'|'right'|'up'|'down' }   stick crosses threshold (edge-triggered)
  //   'button'      { hand, name: 'a'|'b'|'x'|'y'|'menu', pressed }
  //   'key'         { code, pressed }   desktop keyboard (only when not typing in a DOM input)
  //   'wheel'       { deltaY }
}
// Pointer = { id, kind: 'xr-controller'|'xr-hand'|'mouse'|'touch', hand: 'left'|'right'|null,
//             raycaster: THREE.Raycaster (world space), object3D?: THREE.Object3D (controller grip/ray) }
```
- **XR:** controllers via `renderer.xr.getController(i)`/`getControllerGrip(i)`; visible ray line +
  cursor dot (cursor placed by interaction at hit distance via `pointer.setHitDistance(d)` if you
  add it); controller models via `XRControllerModelFactory` (the site's own; on failure show a
  simple procedural controller); hands via `XRHandModelFactory` with the procedural `'spheres'` or
  `'boxes'` profile (offline-safe). The ray stops where it meets something: a panel, a book, a
  bookcase (`shelves.raycast`: bookcases are solid except for their open front, so a ray reaches
  books only through it and never passes through a back, side, top or shelf board into the next
  bookcase; this applies in every state, while books are pickable only when browsing), or the
  room (`world.raycastSolid` → `room.raycast`: the wall, the dome or ceiling, the floor, and the
  furniture as upright cylinders from its walking circles with heights).
  The controllers' models are the site's own (`public/controllers/`, since 2026-12-31): three reads
  them from `cdn.jsdelivr.net` by default, which so learnt of every visit in VR. They are Quest 3's
  (`meta-quest-touch-plus`, which its newer controllers' `-v2` falls back to) and Quest 2's
  (`oculus-touch-v3`) from `@webxr-input-profiles/assets` 1.0.20, as published (MIT: `LICENSE.md`
  beside them), each a `profile.json`, `left.glb` and `right.glb`, and a `profilesList.json` naming
  the two: 1.8 MB, of which a Quest 3 loads 0.4. Another controller keeps the simple one. The npm
  package (100 MB) is no dependency, and the RG353V's app leaves the folder out.
  Locomotion when enabled, as the visitor chose (`setNav`; nav.js, common's: the Hallway's `hallway.nav`
  = `{ move: 'smooth' | 'teleport', turn: 'snap' | 'smooth' }`): **right stick forward → teleport
  arc** (release to teleport onto `world.teleportTargets`, validated by `world.isWalkable`; the
  left stick aims one too when `move` is `'teleport'`, one arc at a time); while aiming, that
  controller's ray and cursor are hidden and `pointer.teleporting` keeps it from hovering or
  selecting; right stick left/right → snap turn (`PLAYER.snapTurn`), or with `turn: 'smooth'`
  turning while held sideways (1.6 rad/s at full tilt, the Hallway's); left stick → smooth move
  (`move: 'smooth'`, the default) constrained by `world.constrain`. When locomotion is disabled,
  sticks only emit events. Comfort (common's `access.js`, `controls.setAccess`): a `Vignette` on
  the camera closes in while the stick walks or turns smoothly in VR (`_speed`, `_turnRate` per
  frame; teleports and snap turns need none), unless it is turned off; seated, the rig stands
  `eyeLift` (0.45 m) higher in VR only, set every frame from `presenting`.
- **Desktop:** drag (any mouse button) to look, turning the way the mouse goes (drag right: look
  right; up: look up); a press that does not move more than a few pixels
  is a click = select at the mouse position. No pointer lock: it fights the DOM overlay and is
  refused in embedded browsers. WASD/arrows move (constrained), Q/E or ←/→ turn, Shift runs
  (except while the kiosk's search field has the keyboard, see the Search tab).
  **Touch:** drag to look (grabbing the scene: the opposite of the mouse), tap = select at touch
  point, two-finger drag = move, pinch = `wheel`,
  horizontal swipe = `swipe` `{ dir }`. One finger is also a pointer with `selectstart` /
  `selectend` (and the active pointer while it touches), like the mouse's left button and XR
  select. Pointers also have `setHovering(bool)`; extra events
  `teleport` and `turn` report locomotion.
  **Gamepad** (`xr/gamepad.js`, W3C standard mapping, desktop and phone only; not polled in XR; its
  dead zone, stick scaling, held buttons and pad choice are AriaMoKr/common's `gamepad.js`, as in
  the Hallway and outside, its `readPad` with each button's presses and releases vrlbry's own):
  the pad becomes active when used and inactive when the mouse moves, and emits
  `gamepad { active }`, which the overlay uses for its hint and help. Of several connected it is
  the one in use, one with the standard mapping before one without (common's `firstPad`; a device
  can list a pad nobody holds, as the RG353V does its touchscreen). While it is active, a
  pointer `gamepad` through the screen centre (crosshair `.pad-crosshair`) replaces the mouse
  pointer. The left stick walks (2 m/s; clicking it runs), and the right stick looks (2.4 / 1.6
  rad/s, radial dead zone 0.18). Buttons send the existing events, so `interaction.js` is
  unchanged:
  - A: `select` plus `button a`; B and Back: `button b`;
  - LB / RB and D-pad ← / →: `key` ArrowLeft / ArrowRight; D-pad ↑ / ↓: `key` `+` / `-`;
  - X: `key c` (contents); Y: `key n` (theme); right stick press: `key f` (the book in front, as
    a headset's thumbstick press);
  - the triggers: a repeating `wheel` (100 · (RT − LT) every 0.12 s).
- XR controller gamepads follow xr-standard: buttons 0 trigger, 1 squeeze, 3 thumbstick press,
  4 A/X, 5 B/Y; axes 2/3 thumbstick.

### 5.5 Panels (AriaMoKr/common's `panel.js`)

The 3D panels are common's (`../vendor/common/panel.js`, v0.8.6; its README, "panel.js", has
the whole interface), shared with the Hallway's other sites. What interaction.js uses:

```js
import { Panel, Label, UI } from '../vendor/common/panel.js';
class Panel {
  constructor({ width, height /* metres */, pxPerMeter = 1200, ring = 0 /* vrlbry's lists: no outline */ })
  mesh: THREE.Mesh          // PlaneGeometry; mesh.userData.panel = this
  canvas, ctx, w, h         // the canvas's pixels, which the elements' boxes are in
  clear(); add(element); remove(id); get(id); set(id, fields)   // set: drawn again only on a change
  // element = { id, type: 'button'|'text'|'image'|'list'|'slider'|'rect'|'custom', x, y, w, h (px),
  //             label, text, value, items, scroll, onClick, disabled, active, hidden, size, … }
  update(); markDirty()     // drawn again on the next update() (each frame) after a change, never else
  pointerMove(u, v) / pointerLeave(); click(u, v): boolean   // u, v from the ray's hit (0..1, from
  //   the bottom left; panelUv in interaction.js, the same object each time: nothing allocated per
  //   ray); leaving clears what was lit, a slider's mark (hoverValue) too
  pressAt(u, v): boolean; dragTo(u, v); release(); dragging   // a list's scroll bar: press the thumb
  //   (or the track beside it: a page towards the press) and drag; interaction.js calls them on
  //   selectstart / every frame (the ray on the panel's plane, so off the panel too) / selectend,
  //   holds looking around meanwhile, and swallows the release's click
  visible
}
class Label { constructor({ width, height }); setText(title, sub); visible; panel; mesh }   // tooltip, notice
```

### 5.6 Interaction (`interaction.js`) — the state machine

States: `browse` → `inspect` → `opening` → `read` (and back), plus `busy` during animations.
- **browse:** pointers raycast shelves + panels. Hover a book → `shelves.setHighlight`, tooltip
  panel near the book with title / author. Select → book leaves its slot (`hideBook`, a `Book3D`
  at its slot transform) and flies (~0.5 s ease) to ~0.45 m in front of the viewer at chest height,
  turning to show the cover → **inspect**. **Room first** (`world/room-ahead.js` `makeRoom`): the
  book and its info panel (and, when it opens, the spread and its toolbar) must come before
  whatever stands ahead: rays from the eyes to their corners, against the room's walls and
  furniture (`world.raycastSolid`) and the bookcases taken as closed boxes, open fronts included
  (`shelves.boxDistance`: through the open front a book ended inside the bookcase, hidden by its
  boards, with the buttons that would put it back). Where something is nearer than they would be
  (+5 cm), the viewer steps back first, just far enough, to a spot they can stand on without
  crossing a wall (a 0.3 s glide; a quick fade in a headset); what still does not fit comes
  nearer as a whole, the holder scaled with it so it looks the same (down to 0.12 m on a flat
  screen, 0.25 m in a headset).
  **The book in front of me** (F, a thumbstick press while a book is out, the help dialog's
  button): the book and its panels come in front of the eyes again, room made as above.
  **Reset view** (Home, the help dialog): a book that is out goes back on its shelf, the viewer
  stands at the spawn point looking into the room, level, and the reading distance and size are
  as they first were.
- **inspect:** info panel beside the book: title, subtitle, author, library, "Read" /
  "Continue (p. N)" / "Put back" buttons. In XR the book can be grabbed with squeeze and turned
  in the hand (bonus). Select on the book or "Read" → **opening** → **read**. "Put back"/B/Esc →
  flies back to the slot, `showBook`, → **browse**.
- **opening:** while the book's metadata loads (`BookReader.load`: the server's or the worker's
  conversion; a big book from a ZIM file opened on a Quest took half a minute), the info panel
  stays and shows "Opening…" with "Preparing its pages · 12 s · about 40 s left" (the seconds so
  far, once a second, and, for a local book, about how long is left, from the fraction done,
  "· estimating…" until there is enough to tell: `util/progress.js` `progressText`, shared with
  the toast above; a book from the server reports no progress, so its line has the seconds
  alone), for a local book a progress
  bar (the worker's conversion reports how far it is, `content()`'s `onProgress`: a tenth for
  the text, the rest per image looked up; repainted at most 5× a second), and only "Put back"
  (also B/Esc), which cancels and puts the book back. Only that panel takes input. On failure →
  **inspect**, with the error on the panel (and a toast).
- **read:** book moves to the reading pose (§`config.READ`), opens, shows the saved or first spread.
  Toolbar panel under the book: ◀ ▶, progress bar (click to jump), Contents, A− A+, "1 page" /
  "2 pages", theme, Close.
  **One page or two** (`reader/spreads.js`): a spread is `{ left, right }`, each a PageRef, `'ex'`
  (the ex-libris before the first page), `'blank'` or null. Two pages pair by page number (odd on
  the right) and turn two at a time. A theme draws the spread shown again as it is (`_redraw`), not
  paired again: before the part read the numbers are estimates until its layout is in, and pairing
  again stood the book a page back. The single-page view shows only the right-hand page: the
  book's left half (the cover and its pages) is hidden once the cover has swung past edge-on
  (`Book3D.single`, `setSingle`), no left canvas is drawn (the spread's left, `'ex'` before the
  first page or `'blank'`, is not shown), the page lies flat (a spread's halves rise toward the
  reader; a lone page looked slanted), and the book slides half a page left so the page is in
  front (`_bookX`). A turn lifts the page toward the left and it goes as it passes edge-on (the
  leaf's back is not drawn), uncovering the next; turning back, the previous page comes in from
  there. The left part of the page (30 %) turns back, as the left page does. `settings.pageView`: `'auto'` (default: one page on a flat screen
  taller than wide, `singlePage`), `'single'` or `'spread'`; the toolbar's button (or P) switches
  at the page being read and keeps the choice, as `'auto'` when that is what auto gives there. An
  open book follows a resize (a phone turned) while the setting is `'auto'`. On a flat screen the
  single-page view's page is as large as the screen's width and height allow with the toolbar
  under it (`fitOnePage`), and the book faces the screen square on; the toolbar is scaled down to the screen's
  width where it would not fit, and the contents go over the page where they would be off the
  screen beside the book.
  Contents opens a scrollable TOC panel at the entry being read (highlighted). A list of more
  than 30 entries in title order (`inTitleOrder`: a Wikipedia volume's articles) gets a thumb
  index beside it: 9 evenly spaced stops, each labelled with the shortest start of its title
  that differs from the stop before (`thumbIndex` in `util/books.js`: "Kad", "Kae", "Kal"). Page turn: right-stick flick left/right, trigger on the
  right/left page, toolbar buttons, keyboard ←/→/PageUp/PageDown/Space, swipe on touch. Right stick
  up/down = move book nearer/farther, left stick up/down = scale (READ.minScale..maxScale), grip
  drag = reposition (bonus). Next spread is pre-rendered for instant turns. Saves position on every
  turn. Close/Esc → closes, flies back, → **browse**; B/Y/Backspace → back along the links followed,
  then closes. C: the contents; T (on a screen): the text view (§5.8). Locomotion disabled while
  inspecting/reading.
  **Links** (§3.5): the trigger (a click, a tap) on a link follows it instead of turning the page;
  the link under a pointer gets a translucent band per line (meshes in front of the page, which
  is not drawn again). `at` jumps within the book (a turn); `href` is asked of the library first
  (`api.resolveLink`, the toolbar saying "Following…"); `to` and a resolved `href` lead to a
  place in the book or in another of the library's books, which is swapped in: this one is put
  back and that one taken out and opened there (a Wikipedia volume, a Wikisource work), at the
  block with the link's `f` when that chunk has one. A link that leads nowhere says so in a
  notice. Where the reader was goes on a trail (up to 100: the book, the spread's page and side,
  the font size, and for a link followed in the text view its place, `view`: §5.8), kept while
  links swap books and dropped when the book is closed; the toolbar's
  "↩ Back" (beside the progress bar while there is a trail), B/Y and Backspace go back along it,
  to the same spread while the font size is the same. So does the browser's Back (its button, a
  phone's back gesture, a mouse's back button, Quest Browser's: AriaMoKr/common's
  `back-history.js` since v0.5.0, vrlbry's own copy before, with `prefix: 'vrlbry'` so the
  entries keep the names that copy gave them), and past the links it puts the book away:
  - A book leaving its shelf (`pick`) adds a history entry at the same address (`pushState`, its
    state `{ vrlbryBook: 1, vrlbryTrail: 0, vrlbryLoad: performance.timeOrigin }` beside what was
    there), and each link followed adds one (`vrlbryTrail`: links deep). A book a link swaps in
    keeps the entries there are.
  - Their popstate goes back to that depth (`interaction.backTo`, after a link or turn in
    progress; several at once when the browser goes back several). Past the book's own entry it
    puts the book away (`interaction.putAway`: after what is under way; an opening is cancelled).
  - The toolbar's Back goes through the links' entries (`history.back()`).
  - A book put away otherwise (Put back, Esc, B, Reset view) takes its entries out
    (`history.go(-n)`), so Back then leaves as before. A book taken out before that is done gets
    its entry once it is.
  - Forward neither follows the links again nor takes the book out. Entries an earlier load of the
    page left (a reload) are passed over, and the one it was loaded on becomes the page's own.
  - Chrome's Back button skips entries a page added before any user gesture; a book comes out
    after a click, a tap, a key or a trigger.
- **Leaving VR**: an "Exit VR" button in the kiosk header (only while presenting), or holding
  B/Y for 1 s while browsing (a short press still means "back" when a book is out): a head-locked
  ring below the line of sight fills up (shown after 0.15 s, so taps do not flash it); releasing
  early cancels. Both end the XRSession (`interaction.onExitVR`).
- **Kiosk panel** (at `world.kiosk`, always available in browse; 1.0 × 1.0 m): "⟳ Rescan folder"
  button (`POST /api/rescan`; "⟳ Rescan" beside Exit VR, for room), "↻ Reload page"
  (`interaction.onReload` → `location.reload()`; in VR the browser's own controls are out of
  reach, and a reload ends the session), and the way out, "← Hallway" (below); at its foot,
  small and right-aligned, "Updated <date, time>" from `GET /api/version`, fetched once at load,
  so it tells which version the page is running. Tabs: *Shelves & settings*, *Rooms* (when there
  is more than one library or the current one is browsed by rooms), *Search* and *Kiwix* (§2.6,
  Kiwix's library). The page opens on *Kiwix*: more to read is what a new visitor most likely
  wants (a tab chosen before Kiwix's library is ready, or restored with a scene, stays):
  - *Kiwix* (§2.6): its list is read only once asked for. Until then the tab shows its kinds, a
    line saying where the list comes from (library.kiwix.org) and "Show Kiwix's library" in its
    place; that button, the tab or a kind pressed asks (`interaction._kiwixAsked`), and so does
    the card's dialog opened, after which the tab lists without a press. A scene restored on the
    tab does not ask.
  - *Shelves & settings*: library summary, sort toggle Title/Author/Popularity (rebuilds shelves),
    A–Z letter grid over the shelved books (teleports to the first book with that letter via
    `shelves.locate` and highlights it for 4 s), "Surprise me" (random book), "Recently read"
    list (opens directly into read), settings toggles (sound; "Stick walking" / "Teleport only"
    and "Snap turning" / "Smooth turning": the Hallway's movement choice, nav.js (AriaMoKr/common's
    `loadNav` / `saveNav`, with vrlbry's `navDefaults(settings)`), kept in its
    `hallway.nav` so it is one choice across the sites on this origin; read at start, on Back
    from the Hallway and when another tab changes it; before the Hallway has stored one,
    `settings.smoothMove` decides `move`, and it follows the choice), and under them the comfort
    settings, every site's too (AriaMoKr/common's `access.js`, `hallway.access` = `{ motion:
    'system' | 'reduce' | 'full', vignette, seated }`; `comfort.js` names them): "Motion: as the
    system" / "Less motion" / "Full motion" (lit while motion is reduced), "Vignette when moving" /
    "No vignette", "Standing" / "Seated". The help dialog offers the same (its Comfort group).
    With less motion (`reduceMotion`: the system's `prefers-reduced-motion` for 'system',
    followed as it changes, `watchMotion`) the view's and the book's eased moves cut
    (`interaction._ease`: taking a book out, putting it back, the step back, the reading slide),
    the fades blink (`_fadeTo`) and the door's shimmer is held (`world.reducedMotion`); the cover
    and the page turns still move. Read at start, on Back and when another tab changes them;
    "Reset stored data" leaves them (the Hallway's key).
  - *Rooms*: one button per library (with its book count, its indexing progress or "waiting to index"), and for a
    library browsed by rooms the current room ("Now: Poetry, titles starting with A · 39 works")
    with a "✕ Clear filters" button, genre buttons and a title-letter grid. Genre and letter are
    independent toggles: tapping one sets or swaps that filter, tapping the active one removes
    it, and the other filter is kept. Counts show what the room would hold with that choice
    (a genre's count respects the current letter and vice versa); choices that would give an
    empty room are disabled.
  - *Search* (search in VR): the query field, an on-screen keyboard (digits, QWERTY, ' - .
    ,; Space, ⌫, Clear) and the results 250 ms after the last key. On a desktop the field also
    takes the physical keyboard while it has focus (a caret shows): from opening the tab, clicking
    the field or an on-screen key, until Escape or a click anywhere but the kiosk. Meanwhile
    `controls.textEntry` makes characters, Backspace, Enter and Escape text (`key` events with
    `text: true`, repeating while held) instead of walking or turning (arrows still move); Enter
    takes the first result. Results: up to 12 books, then up to 6
    books and 6 articles per Wikipedia. A book result goes to the book and takes it out
    (`searchPick(book, { take: true })`); an article result opens its volume at the article
    (`openArticle`). Matching is `search.js`, shared with the overlay: book index per catalogue
    (built once), every word must match title/subtitle/author, case and accents folded; the exact
    title first, then titles starting with the query as a whole word, then starting with it, then
    containing it; more popular first among equals.
  - Rebuilding from the kiosk (library, filters, sort) never moves the viewer: they keep their
    pose relative to the kiosk (`controls.followFrame`), which itself moves only when the room
    changes shape (rotunda ↔ hall, or a different rotunda radius). Only if that spot is no longer
    walkable do they go to the spawn point.
- **Rooms** (`rooms.js`): the hall shows one *place* at a time — each library is its own room
  (`settings.place`, default the first library with books); `collectionsFor()` returns that single
  collection. A Wikipedia library is shelved whole as its volumes, in their own order
  (`ordered`: never re-sorted, bookcase plates from the first and last article). It is never
  split by filters, and its sign reads "N volumes · M articles". With more than one library
  there is one more place, `ALL_PLACE`
  (`settings.place = '*'`), that shelves every library in one hall, with no filters (not when every
  library is the demo set's, as on the GitHub Pages site, where it would be the Demo set again: a
  saved `'*'` opens the Demo set). Wikipedia
  volumes keep their own order and sign there too. `LOCAL_PLACE` (`settings.place = 'local'`,
  "Opened here") shelves the libraries opened in this browser (ids starting with `~`, §2.6)
  together once there are two or more; opening several files at once goes there, and `'*'` is
  not offered when every library was opened here (a saved `'*'` opens this place). Likewise `DEMO_PLACE` (`settings.place =
  'demo'`, "Demo set") shelves the demo set's libraries together whenever at least one is present:
  those whose id is an entry of `DEMO_LIBRARIES` (`gutenberg_en_lcc-p_`,
  `wikipedia_en_mathematics_mini_`, `wikipedia_en_physics_mini_`, `wikipedia_en_chemistry_mini_`,
  `wikipedia_en_100_`, `wikipedia_en_medicine_mini_`, `wikipedia_en_golf_maxi_`) followed by a
  date (`YYYY-MM`), so a newer
  edition still counts but another flavour (`wikipedia_en_100_mini_…`) does not. Both are *group
  places* (`groupPlaces`), listed first on the kiosk's Rooms tab. That tab lists all places in one
  scrolling list (`places`; ▲/▼, the mouse wheel over it), scrolled to the place shown and kept
  where it was scrolled while the place stays the same; a large library's filters follow it (the
  list is 4 rows then), else it takes the panel. A grid of buttons ran off the kiosk with 28
  libraries, hiding the demo set, all libraries and the filters.
  - The address names the place and room shown (`place-url.js`): `?place=<library id>` (or
    `demo`, `local`, `*`) and a large library's room, `&genre=`, `&letter=`, `&page=` (from 2;
    none for the whole library), set with `history.replaceState` (no history entry per room) after
    every rebuild (`interaction.onShelved(place, room)`) and at the start, and on the entry the
    browser's Back or Forward lands on (a book's or a link's entry made before the room changed);
    the page's other parameters stay. Opened with them, the page starts there (`placeFromSearch`): a library by
    its id, else by its name without the edition's date (the newest edition here), a group or a
    browser's library (`~…`) as it is (the latter, the site's own files included, put back once
    they open); one not here is ignored.
  - No room has more than `MAX_BOOKCASES` = 200 bookcases (`world.js`); in practice only this
    hall reaches the limit.
  - Libraries share the limit fairly (`shareBookcases`, max-min fair): each gets an equal share,
    and a library that needs less is shelved whole and leaves the rest to the others.
  - A library over its share shows the longest prefix of its sorted books that fits
    (`prefixForBookcases`), and its sign says "first N of M books".
  - With 79,000 books the hall would have needed 658 bookcases. On a Quest 3 that froze entry for
    5 s, cost ~400 draw calls per eye and ran at 56 fps; ~180 bookcases worked.
  - `packBookcases` aims each row at the remaining width over the remaining rows, so it uses
    exactly `bookcasesNeeded()` bookcases.
- A library is further browsed by rooms when `kind === 'wikisource'` or it has more
  than 3,000 books. It then shelves one room at a time, `{ genre, letter }` (each a string or
  null): the works of that genre whose title starts with that letter, either filter alone, or —
  both null — all works. A room is sorted by the current sort and capped at `ROOM_CAP` = 10,000
  books (3,000 until 2026-10-10; measured on a Quest in VR, TODO milestone 3; `?roomcap=<n>`
  for measuring): a Gutenberg ZIM's room shelves its 10,000 most read (by `rank`, its
  popularity, from the cached popularity order) in the current sort (the section sign and the
  kiosk say "(the 10,000 most read)": `capNote`); other libraries' rank is no popularity, so
  theirs shelves the first 10,000 in the sort ("(first 10,000)"). A room holding more is
  shelved a page at a time (`room.page`, kept only past the first; the kiosk's "◀ Previous /
  Next ▶" and "Page 2 of 7"; a Gutenberg ZIM's pages by popularity: "(most read
  10,001–20,000)"); changing a filter goes back to the first page. The default room is Novels if present (Wikisource),
  else all works: a big Gutenberg ZIM opened on its largest genre under the cap, class A
  (encyclopedias, periodicals). Gutenberg's genres are Library of Congress classes, shown by
  name (`genreLabel`, `LCC_NAMES` in `rooms.js`: Kiwix's names for its ZIM of each class, E and F
  told apart, C and PZ in plainer words), kept by code in rooms and settings. The kiosk's Rooms
  tab lists every genre (a scrolling list, largest first: 40 for English Gutenberg, which its
  former grid of 18 buttons could neither show nor name). The current room per library is saved in `settings.rooms`; rooms
  saved in the earlier `{ type: 'genre' | 'letter', value }` shape are converted (`normRoom`).
  Ordinary libraries are shelved whole. Search results and "Recently read" entries that are not
  on the shelves first switch to the book's place and room (`placeFor` / `roomFor`: its genre,
  narrowed to its title letter when the genre is over the cap); every loaded book carries its
  `libId` for this.
- DOM overlay (non-VR): see `ui/overlay.js` — the help dialog and the loading error screen have
  "Copy debug info" (`debug-info.js`): browser, GPU (WebGL version, renderer, antialiasing, buffer
  and canvas sizes, and `pixels`: three pixels of a frame drawn for the report, so a view drawn but
  not shown reads as the room's colours; or `contextLost`), the site's version and the page's last 20 errors, plus the *scene* (`scene.js` `sceneOf`), as JSON, copied (or selected for copying by
  hand) and shown, for bug reports from other people's computers; no reading history. The help
  stays available (dimmed, in the corner) while a book is open. A lost WebGL context (the browser
  took the graphics memory back: the view goes black) shows an error toast until three gets it
  back, then "The 3D view is back". For a browser whose view stays blank, `?aa=0` turns
  antialiasing off and `?dpr=<n>` caps the pixel ratio (2 by default). Beside it, "Save
  screenshot" saves the 3D view as a PNG (`vrlbry-<date>-<time>.png`): a frame drawn for it,
  without the page's menus, so it shows what the GPU drew even where the screen stays blank.
- "Reset stored data" (`reset.js`; the help dialog, and the kiosk's Shelves & settings tab as
  "Reset…", which turns the tab into the same choice): four parts, each cleared or kept —
  settings, reading positions, recently read and the saved scene (every other `vrlbry:` key);
  the ZIM files and web addresses opened here (`zimUrls`, IndexedDB `vrlbry-files`); the indexes
  (`vrlbry-local`, kept unless chosen: slow to rebuild); the parts of web ZIMs kept for faster
  reading (`vrlbry-blocks`). "Clear and reload" stops all saving (`freezeStorage`) and the local
  library's worker, clears the parts chosen (databases deleted: every store lets go on
  `versionchange`; one another tab keeps open is reported and cleared when that tab closes it)
  and reloads the page, so nothing held in memory is written back. All the app's flavours on the
  origin share this storage, so their data goes too.
- Scenes (`scene.js`): `view` (state, place, room, sort, bookcases, and the viewpoint from
  `controls.viewpoint()`: x, z, eye height, yaw, pitch), `book` (library, id, title, page label,
  block anchor `{ c, b }`, the side of the spread it is on, and `pages`: 1 or 2 at a time as shown),
  `settings` (fontScale, theme, readScale, readDistance, pageView) and `ui`: `page` (the overlay's `reportUi()`: library card, search box
  and whether its results are open, Kiwix's dialog (its kind and language), update banner,
  loading/error screen, toasts; as they were before the press that opened the help, since a press
  closes the search results; opened with the keyboard or the TV's remote, whose clicks have no
  press (`detail` 0), as they are: `_uiAtClick`) and the 3D panels
  (`interaction.uiState()`: the kiosk's tab, search and list scrolling; inspect panel, toolbar,
  contents and its scrolling; the book under the pointer). `restoreScene` puts the book back,
  applies place/room/sort/reading settings (saved), rebuilds, sets the viewpoint, takes the book
  out and opens it at the anchor on the same side, one page or two as it was (`read({ at, side,
  pages })`: page pairing depends on how a page was reached), then restores the dialogs (Kiwix's
  only once the visit has asked for Kiwix's catalogue, §2.6: it reads it as it opens; its kind
  and language always). One scene is kept in localStorage (`scene`,
  with `at` and a `label`): Save / Restore scene in the help dialog and on the kiosk's Shelves &
  settings tab. The help dialog also restores pasted text: a saved scene or a whole debug report
  (`parseScene`). `__vrlbry.reproduce(report)` is `restoreScene` for the console.
- Site updates: besides the catalogue, the client polls `GET api/version` every 10 s. When
  `changed` differs from the page's own, its code is out of date: it stops applying catalogue
  changes (new data may need the new code) and asks for a reload: a banner (`showUpdate`), the
  kiosk's highlighted ↻ Reload page with a note at its foot (`setOutdated`), a notice in VR.
  The banner has no timeout; × hides it for the page, "Don't show again" sets
  `settings.updateNotices = false` (no banner, no VR notice; the kiosk's note stays), and the help
  dialog's "Tell me when this site has been updated" checkbox turns it back on.
- **The way out** (`hallway.js`, always shown: the card's header and the kiosk's): "← Hallway" leads
  to the Hallway (https://ariamokr.github.io/hallway/, a WebXR corridor whose doors lead to other
  places) with `?from=` this library's door id (`config.DOOR_ID`, `vrlbry`: common's
  `hallwayUrl`), so the visitor arrives at this library's door. The rules are the Hallway's door
  contract in AriaMoKr/common (`door.js` `wayBack(search, DOOR_ID)`, its README "Linking back"; the
  way is `{ url, label, title, name, host, hallway }`). A place that has this library behind one of
  its doors names itself in the link that brings visitors here, and the way out leads there
  instead: `?back=<its address>&backname=<its name>` (URL-encoded; http(s) only, else the Hallway;
  the button shows the name, else the host, at most 24 characters; the tooltip the name and host,
  or the address). The Hallway's own doors send no name: `?from=hallway` with a `back` on the
  Hallway's own page (its origin and path, any query: this site shares its origin) is the
  Hallway, "← Hallway", its link kept as given (its `from`, which names the door view, and a
  shared session's `room`). The `<noscript>` link in index.html names the same door (a test checks). A plain navigation, so leaving in VR can keep the visitor in VR there when it is
  on this page's origin (§5.7). The door back in the room (§5.3) leads there too: walking (or
  leaning) through it, clicking or tapping its opening, or pointing at it and pulling the trigger.
  The door and the kiosk's button go by `interaction.leave()`: the view fades to black (0.3 s in
  VR, 0.4 s else), then `onHallway` (main.js) goes; still there 12 s later, or brought back from
  the browser's cache by Back (`pageshow` with `persisted`), `cameBack()` puts the viewer 1.1 m in
  front of the door, facing the room, and fades back in.
- **Together** (`together.js`, `together-space.js`): the Hallway's shared session (its README,
  "Going in" and "Together"; AriaMoKr/layersharedsession v0.3.0, peer to peer over WebRTC with
  Trystero through public Nostr relays, the same app id), run by the layer's controller
  (`../vendor/layersharedsession/together.js`, `createTogether`; vrlbry's `Together` wraps it
  with what is the library's own). A valid `?room=` in the address (`roomFromUrl`: the
  Hallway's door, or an invitation) joins it as page `DOOR_ID`; the session's modules (~270 kB
  with Trystero) load only then (the controller's `import('./session.js')`). Each visitor shares
  where in the library they are (`spaceOf(place, room)`: place, genre, letter and page, which
  decide the room's layout) as the shared value `<DOOR_ID>.space.<memberId>`: written on the
  controller's `session` event, again on the session's `self` event (a member id replaced) and
  by `setSpace` from `showPlace` (main.js); a `shared` change to such a key redraws. The
  controller's `isHere(peer, avatar)` is whether the peer stands in the same room (its space key
  kept on the avatar, made again when the member id changes, so a frame allocates nothing): it
  decides who is drawn by the layer's avatars (a head with a visor, a hand per tracked
  controller, a ring on the floor, their name) and whom `company()` counts as `here`; the rest of
  this page is `nearby`, "elsewhere in the library". Joins, arrivals, departures and waves are
  toasts (and `notice` in VR), worded by `noticeText`; with less motion a wave doesn't bob the
  avatar (`reduceMotion`). The card's line under its header and the kiosk's (*Shelves &
  settings*, above "Recently read") say who else is in it ("With you: 1 here, 1 elsewhere in the
  library, 2 in another place") with a Leave, which leaves and takes `room` out of the address. The way out carries `room` on, and once the visitor has left the session no room
  at all, though the Hallway's link had one (common's `leaveUrl`, the card's link and `onHallway`);
  going out by `leave()` leaves the session first (`onLeaving`, so the others see it at once),
  `cameBack()` and Back to a cached page join again (`onCameBack`, `pageshow`), and `pagehide`
  leaves. Starting a session here, names and waves are the Hallway's (not here yet).
- DOM overlay (non-VR): see `ui/overlay.js` — title with the same "Updated …" stamp, library
  cards (with indexing progress or "waiting to index"), a ⟳ rescan button, the way out, under the cards
  "Browse Kiwix's library…" first, on a line of its own (what a new visitor most likely wants),
  then "Open ZIM files…" on the next, and the web-address field, and a drop target over the page (local library, §2.6), search box (filters by title / author across *all* books of all libraries;
  picking a result = switch room if needed, teleport to it and select it; for Wikipedia
  libraries it also asks the server for articles by title, 150 ms after typing stops, listed
  after up to 6 books; picking an article takes its volume off the shelf and opens it at that
  article, `interaction.openArticle` / `read({ at })`; for the libraries with `fulltext` (§4,
  `text`) it asks for full-text hits too, 300 ms after typing stops, three letters or more, up
  to 4 per library, listed last under "In the text" with their snippets; picking a hit opens its
  book where the hit is, `interaction.openText`), Enter VR button
  (only when `immersive-vr` is supported), control help, loading progress, error toasts. The
  search box is a combobox (`aria-controls` its listbox, `aria-expanded` while the list shows,
  `aria-activedescendant` the highlighted option, which has `aria-selected`; `_showList`), and a
  polite status says how many results there are ("12 results", "No results") once typing pauses.
  When the articles or the full-text hits arrive and the list is made again, the highlighted
  result (moved with ↑ ↓) stays that result, not its place: a book after the 6th keeps every
  book listed (`listResults`). A new query starts at the first again, the list scrolled to its
  top. While articles or full-text hits are still to come and nothing else matches (articles: a
  Wikipedia among the libraries and two letters or more, `asksArticles`; hits: a library with
  `fulltext` and three letters or more, `asksText`), the list and the status say "Searching…"
  and the list is `aria-busy`, for 10 s at most (`RESULTS_WAIT`, for a stalled request; what
  comes later is still listed); "No results" waits until then. A search that fails counts as
  none found. When the libraries or their books change while the list shows (the site's own ZIM
  files open as the page starts, §2.6; a library closed by its ×; an index ready; not their
  details alone, such as an index build's progress), the list is made again for them
  (`_relist`): the books matched again, the articles and the hits asked again of the libraries
  now there, those of a library gone left out at once. It is not a new query: the highlighted
  result stays that result, found by what it is, since every entry is made anew (`resultKey`:
  its kind, library and book, article and the name it was found by, or page), the list keeps its
  scroll, and it waits ("Searching…") only when nothing is left to list.
  The card stays within the screen and scrolls inside it; on a short screen (a phone held
  sideways, height ≤ 500 px) it stops above the buttons at the foot, its library list does not
  scroll on its own, and the hint goes; between 641 and 780 px wide the search box takes the space
  beside the card. Elsewhere the library list scrolls in a box of its own (40 % of the screen's
  height; a TV's is in the card's one scroll, §5.9), and while it does it is a region named
  "Libraries" that takes the focus (Tab) and whose keys are its own (`data-own-keys`: ↑ ↓ scroll
  it rather than walk; `_fitLibs`, run as it is filled and as it is resized): until a file of
  this device is open nothing in it takes the focus (axe's scrollable-region-focusable).
  The list is drawn again with every catalogue (`setLibraries`), in place (`ui/keep-focus.js`
  `drawInPlace`: a library still there keeps its elements, its picture too), so a library's ×
  keeps the keyboard's focus. When the library of a × with the keyboard's focus goes (closed by
  it, or from elsewhere), the focus goes to the × now in its place (the next, else the last), and
  with none left near (`_nearLibraries`): the list itself while it scrolls, else the first button
  under it that shows ("Browse Kiwix's library…", "Open ZIM files…"), else the card's –; so too
  when the list has the focus and stops scrolling (`_fitLibs` takes its `tabindex` away). Only a
  focus that shows (`:focus-visible`) is kept so (`keepFocus`): after a click on a × the focus is
  let go, as a pointer's is. A screen reader hears of a move only when the × it was on has gone.

### 5.7 Bootstrap (`main.js`)

- `WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })`, `xr.enabled = true`,
  `setPixelRatio(min(devicePixelRatio, 2))`, `xr.setFramebufferScaleFactor(1.0)` (no
  supersampling on the Quest), `xr.setFoveation(0.5)`, reference space `local-floor`. On session
  start, `session.updateTargetFrameRate()` asks for `XR_FRAME_RATE` = 72 Hz (or `?hz=`), the
  nearest supported rate: Quest Browser starts at 90 Hz, where the Quest 3 dropped 3–8 % of
  frames even in ordinary rooms. Point lights cost per-pixel shading on the headset: every room
  has exactly two, and a hall at most two chandeliers, each with its own light (a third, without
  one, looked unlit).
- Camera rig: `rig = new Group()` (moved by locomotion) containing `camera`; desktop eye height
  `PLAYER.eyeHeight` applied as camera y when not presenting (XR provides real head height).
- Session: `navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor',
  'bounded-floor', 'hand-tracking', 'layers'] })` from the Enter VR button; `renderer.xr.setSession`.
  Also without a click when the browser grants one (`sessiongranted` on `navigator.xr`: Quest
  Browser, after a navigation from another page's immersive session, such as the Hallway's door):
  an inline script in `index.html` notes a grant made while the library loads
  (`window.vrlbryXrGranted`), and `main.js` takes it, or a later one, once the frame loop runs, as
  the Enter VR button would (never while a session is running: `enterVR` would end it). Measured
  on a Quest 3 (Quest Browser 152, 2026-10-18; `node tools/quest-perf.mjs handover`): a grant comes only after a
  navigation within one origin (`localhost:8082` to itself: granted; to `127.0.0.1:8082`, or to
  the Hallway online: none), ~0.1 s after the page starts, and it lasts about 5 s: a request at
  4.7 s started a session, at 5.2 s it was refused ("requires user activation"). This page asks
  after its catalogue and room, at 1.6 s from a local server with many libraries; the online
  version is up in 0.4–1.8 s. Online, 3 of 3 stayed in VR each way: out to the Hallway (it takes
  the session at 0.2–0.35 s) and into this library (at 0.4 s). Through the door (`leave`, its fade
  included) to the Hallway online, 5 of 6: once, on a cold load (its page loaded in 0.9 s), the
  Hallway got the grant at 0.22 s and never asked for a session (on the Hallway's side; not seen
  again). Whatever is added before the frame loop starts must keep it well
  within those 5 s, or a visitor walking in lands on the 2D page.
- Dev flag: `?xr=emulate` (or `?emulate=quest3`) dynamically imports `/vendor/iwer/iwer.module.js`
  and installs `new XRDevice(metaQuest3).installRuntime({ forceInstall: true })` **before**
  anything queries `navigator.xr` (Chromium has a native `navigator.xr` even without a headset);
  expose `window.__vrlbry = { renderer, scene, camera, rig, world, controls, interaction,
  overlay, xrDevice, settings, enterVR(), tick(dt, n) }` for automated testing in all modes.
  `tick` advances n frames manually (requestAnimationFrame does not run in a page that is not
  painted).
- Loading: fetch libraries → books (all libraries in parallel) → `world.build(collectionsFor(…))`
  → spawn → loop. Show progress in the overlay; on fatal errors show a readable message.
- Rebuilds (room switch, sort, rescan) fade to black (0.15 s), rebuild, wait a few frames and fade
  back (0.3 s): the first render of a new room uploads its geometry and textures at once (tens of
  ms even on a fast PC) and must happen in the dark in a headset. The fade and exit-ring shaders
  are compiled at startup (`renderer.compile`) so their first appearance does not stall. Room
  shells share materials and textures across rebuilds (tiling via UVs, no clones), and every room
  shape has exactly two point lights so switching never recompiles shaders. A room's windows are
  merged into three meshes (glass, frame wood, sill wood), not four per window.
- Catalogue updates: every 10 s (while the page is visible or in XR) poll `GET /api/libraries`;
  when `generation` changed, fetch the book lists of new or changed libraries, toast what was
  added/removed, update the overlay and call `interaction.setCatalog()`, which rebuilds the
  shelves now in browse or after the open book is put back. Info-only changes (indexing progress)
  just refresh texts.
- `renderer.setAnimationLoop(tick)`: `dt` clamped to 0.1 s; update order: controls → interaction →
  world → render.
- `?perf` (`perf.js`): a recorder, a no-op unless started, exposed as `__vrlbry.perf`.
  - Per frame (ring buffer, 20 min at 72 Hz): start time, interval between frame timestamps (XR
    or rAF time), main-thread cost of the callback, draw calls, triangles (both eyes in VR).
  - Events with durations: `rebuild` (fade-out, synchronous build, waiting for the low atlases),
    `lows`, `atlas` (per level, worker or main thread), `turn`, `layout` (one chunk), `render`
    (one page: drawing time, image count and image drawing time), `json` (parsing one API
    response).
  - Segments (scenarios), long tasks and JS heap samples.
  - `summary()` gives frame statistics per segment (fps, interval percentiles, dropped frames
    against the session's frame rate, JS cost, draw calls) and each rebuild's worst frame gap;
    `dump()` returns everything as JSON.
  - `perf.run(only)` loads `perf-scenarios.js`: small-idle, room-walk, filters, all-enter,
    all-idle, all-walk, read (small-idle and read use the smallest library that is not a
    Wikipedia), and, when a Wikipedia is present, wiki-walk and wiki-read in the largest one
    (wiki-read opens the middle volume, then jumps to its longest article). The viewer glides
    along the aisles at 1.2 m/s, and the settings are restored afterwards. A notice in front of the
    viewer (`interaction.notice`, visible in the headset) says "Performance test starting" for
    3 s before the first scenario (outside every segment) and "Performance test finished" at the
    end.
  - `tools/quest-perf.mjs` (Node, adb) forwards the Quest Browser's DevTools socket, runs or reads
    the recorder over CDP, adds the VrApi per-second log, `dumpsys meminfo` / `battery` snapshots
    (one at the end of each scenario) and device info, and writes `perf/quest-<time>.json`.
    `--desktop` measures on the PC instead, without adb: a Chrome window of its own on
    `http://localhost:<port>/?perf` (common's `tools/chrome.mjs` `launchChrome({ headless: false,
    url })`, on a new profile whose Local State says the Windows password is not blank, so no
    failed logon), its DevTools endpoint where the headset's forwarded one goes, closed at the
    end; the scenarios run in 2D. `handover` instead enters VR, takes the way out (`interaction.onHallway`, to `--to` or the page
    itself) and reads what a probe (`Page.addScriptToEvaluateOnNewDocument`, on every document in
    the tab) noted on the next page: load, `sessiongranted`, `requestSession` (held back
    `--delay` ms), the session's start, refusal or end (§5.7).
  - The dump's `atlasStalls` (printed too) gives, per scenario, the spine atlas jobs and how many
    had a dropped frame in the 3 frames before the atlas was applied (the worker handing over its
    bitmap) or in its upload frame or the next, against chance.
  - During `run` it also traces garbage collection over CDP (`Tracing`, categories `v8`,
    `disabled-by-default-v8.gc`, `blink.user_timing`; `--no-gc` turns it off). A
    `performance.mark` ties trace time to the page's `performance.now()`. The page's main-thread GC
    events become pauses (nested events merged), stored as `dump.gc.pauses`, and `dump.gc.summary`
    gives per scenario: pauses (major ones), incremental-marking steps, GC time and its share,
    the longest pause, and how many of the dropped frames had a GC pause inside the gap.

### 5.8 Text view (`ui/text-view.js`)

On a screen, the open book's part can be read as a page of text over the 3D view, for screen
readers, the keyboard, zoom and phones. The module is shared with the sites made from this one
(music): it gets what it uses from `main.js` (the interaction, `getChunk`, `imageSource`, the
overlay's `announce`).

The view itself, its toolbar, keys, place and CSS, is AriaMoKr/common's `TextView`
(`../vendor/common/text-view.js`, v0.8.6; its README, "text-view.js"), which outside's and
music's views extend too. `ui/text-view.js` keeps the pure part (`renderBlocks`, `topBlock`,
`runsText` and the rest), and its `TextView` extends common's with the library's book, all through
the interaction: a part is a chunk (`renderPart`: `getChunk`, then `renderBlocks`), a place is a
block anchor `{ c, b }` (with `f` for an element a link leads to: `placeAimed` shows the 3D page's
place for it), the contents are `reader.meta.toc`, and the toolbar's actions are the 3D book's
(`turnPage` is its turn; common's `turn(side)` brings the book to the reader's place first). What
the view says as a book comes out, opens and closes (`bookInHand`, `openOnRead`, `bookOpened`,
`bookClosing`) stays the library's.

- **Opening and closing.** While a book is open on a screen (not in a headset):
  - Ways in: T, the overlay's "Text view" button (shown only while reading), or the help
    dialog's "Open books as text" (`settings.textView`), which opens each book in it at once.
    T with a book in hand (`inspect`) reads it and opens the view (`openOnRead`).
  - A book taken out and left in hand (picked from the search, or clicked) is said politely
    (`bookInHand`, `overlay.announce`, a `role="status"` region): "<title>, in your hands. Enter
    reads it, T as text, Esc puts it back." One opened at once (an article found, a link, a
    recent book) is not: `pick` says it only if the state is still `inspect` a moment later.
  - Opening a book says its title politely: "<title> is open.", plus " Text view: T." while the
    view is not on. A Wikipedia volume says the article's title.
  - The view takes focus at its heading (an `h1` with `tabindex="-1"`).
  - T or Esc closes it (Esc closes the contents first). Focus goes back to the "Text view" button,
    or to the search box when the book was put back.
  - Entering VR closes it, and T does nothing while presenting.
- **The page.** An `<article class="tv-view" aria-labelledby="tv-title" data-own-keys>` covers the
  view (fixed, with its own scroll).
  - The controls leave keys pressed in it alone (`isTyping` honours `[data-own-keys]`), so the
    arrows, Space and PageUp / PageDown scroll it.
  - ← / → outside a field turn the 3D book's page from the view's place, and the view follows.
- **`renderBlocks(doc, container, blocks, { c, skip, onLink, image })`** builds a part's blocks
  (§3.5) as DOM nodes. Text goes in as text nodes, never as HTML.
  - `h`: h2–h6 under the view's h1, the part's highest level as h2, and never a level left out:
    each at most one below the heading before (a book's h3 then h5 is h3 then h4).
  - `p`: paragraphs, with their alignment, verse and indent.
  - `li`: nested `ul.tv-list` by depth, the marker as text.
  - `tr`: a `<table>` per group `g`; header rows go in `<thead>` with `th scope="col"`.
  - `pre`, and `hr`.
  - `img`: `<figure><img alt>`; `em` formulas are sized with the text, and `inv` pictures are
    inverted at night. Image runs become inline `<img>`s.
  - Style bits: em, strong, code, sup, sub, small caps, u, small, larger.
  - Each block's element has `data-b` and the id `tv-<c>-<b>`.
  - A link (consecutive runs with one destination, image runs included) is an `<a>`: `href` is
    `#tv-c-b` for `at`, else `#`. Its click is the 3D reader's `followLink`.
  - `skip`: a block left out, a Wikipedia article's own title heading, which the view's h1 says.
  - Pictures load through `api.imageSource` and are released with their part.
- **Titles.** The h1 is the book's title. In a Wikipedia volume it is the article's (its contents
  entry), with "Volume: <volume's title>" under it and "Article n of N" above (elsewhere
  "Part n of N").
- **The toolbar** is a sticky header. In order:
  - ← Previous part, Close, and Contents;
  - A− / A+ (`changeFont`), named "A− smaller text" and "A+ larger text" (the names start with
    what the buttons show);
  - the theme: paper, sepia or night (`setTheme`), in the reader's `THEMES` colours (a test keeps
    them the same), each with its `color-scheme` (night's `dark`);
  - the page label, and a slider (`aria-valuetext` "Page x of y", `jumpToProgress`);
  - ↩ Back (while there is a trail), Put back, and Next part →. Back's last step, which hides it,
    leaves the focus on the view's home (the title; on a TV the view), not on the page.

  In a Wikipedia volume the parts are called articles. The part buttons are repeated at the
  part's end.
  - Contents is a panel under the toolbar, over the text, so the reader's place stays. It is
    filled when first opened, with focus on the entry at or before the part shown. Choosing one
    is `jumpToToc` (`useContents`), its block put just below the toolbar.
  - At ≤ 640 px wide the toolbar drops words, to fit two rows at 320 px: arrows for the parts,
    "Close", no "Theme" and no page label. The accessible names stay whole.
  - On a short screen (≤ 420 px tall: a phone held sideways, 400 % zoom) the toolbar slides away
    while the reader scrolls down. It comes back on a scroll up, or when focus reaches it; the
    text the browser scrolled towards it is put back. The view's own smooth scrolls (to the place
    after a size, a turn or Back) leave it in sight (common v0.8.3; before, a click on A+ slid it
    away).
- **One place.** The view and the 3D book share the reader's place, a block anchor `{ c, b }`.
  The view's own is finer, the line within the block: `{ c, b, w }`, w the first word on the line
  at its top (`wordStarts`: the block's words as shown, a list inside an item left out; omitted
  when 0, the block's top). A block can be screens tall (Jespersen's chapter III, block 27: 2,538
  px at 375 × 812), and wherever the view puts the reader back (a size, Back, a turned phone,
  opened again) it is at their line, not at the block's top. The 3D book's place stays the block:
  `jumpTo` takes it to the block's page.
  - Opening: the view opens at the reader's place (`interaction.placeRead`), or at its own last one
    while the 3D book still shows it; a frame on, once drawn, it is put there again unless the
    reader has scrolled. The reader's place is the line the view had at its top when last scrolled,
    or the block the book was opened at (the saved position, a search's hit), while the pages shown
    hold that block; once the book is turned, `anchorOf` the page read.
  - A turn, jump, link, Back or contents entry in the 3D book: the view shows that part and
    scrolls to the block (`follow`, called from `_afterTurn`). A place aimed at (`aim`: a link's
    or an entry's block, a part's start) wins over the spread's left page, which may end the
    part before. The 3D book's pages shown again with the view's place still on them (1 page or
    2, a phone turned) leave the view at it (common v0.8.2); a turn of the view's own (← →) goes
    to the new pages' first block.
  - A link followed in the view keeps the view's place on the trail as well (`view`, with its w:
    the place the shell brought the 3D book to just before, which `jumpTo` in place hands the
    library's `TextView`; the page may begin blocks before it). Back with the view open (↩ Back
    clicked or by Enter, the browser's Back: `_goTo`) aims the view at that line, not at the
    page's first block, and at another font size takes the 3D book to that block's page. With the
    view closed, Back goes to the page, as from a link of the 3D book's own.
  - The reader's own scrolling: once it rests (250 ms), the place at the view's top becomes the
    place (`placeAt`, measured below the sticky toolbar): the block there (`topBlock`), and when it
    began above the top, the first word whose line is in sight (`firstWordBelow`, each word's
    first letter measured with a `Range`). A table row is its top: its cells' words are not in
    order down the page. So it does at once before anything that starts from the place: a size,
    Back, a link, a turn, closing. The view puts a place back with the top of its word's line
    just below the toolbar, else its block's top (`placeTop`).
    - The 3D book goes there in place, without a turn (`jumpToAnchor(anchor, { inPlace: true })`),
      unless the spread shown holds that block already (`_showsBlock`, `reader.blocksOn`).
    - Asked for again while the book is on its way there (a slow device takes a while), it goes on to
      the place asked for last, and every call ends there (`_placing`, `_place`): a link, Back or a
      size pressed meanwhile waits for the book, where it would find it busy and do nothing.
    - So the page label, the saved position and the trail follow the text view. The saved position
      is its line (w), written each time the scrolling rests, though the 3D book may stay where it
      is: a page is several screens of text on a phone, and a book opened again after a reload
      would otherwise begin at the page's first block.
    - The view's own scrolls are not the reader's: near a part's end, the block aimed at cannot
      reach the top.
  - Closing leaves the 3D book at that place.
  - A change of width (a phone turned, a window resized, the browser's zoom) reflows the text or
    wraps the toolbar under the scroll: the view goes back to the reader's place, taken as they
    scrolled, before the text moved, and the 3D book stays where it is. A change of height alone
    moves nothing.
  - Smooth scrolling only with full motion (`interaction.reduced`).
- **Layout.**
  - A 70ch column on a desktop, the full width on a phone. The text size is
    `1.125rem × fontScale`.
  - Links are underlined, and focus outlines take the link colour.
  - The browser's zoom reflows it, with no sideways scroll at 320 px (checked at 320 × 568 and
    320 × 200).
  - What Tab or a jump scrolls to stops below the toolbar (`scroll-margin-top: var(--tv-bar-h)`,
    set from the toolbar's height before each jump, as its observer saw it hidden while the view
    was closed, and the toolbar shown for the jump; a scroll-padding
    would count the toolbar's own buttons as hidden).
- **Tests.** `test/client-text-view.test.js` covers blocks to DOM (with `test/helpers/fake-dom.js`),
  links, heading levels, the top block, the round trip from a page to the view and back to the
  same block, the focus after ↩ Back's last step, Back to the block a link was followed from
  (interaction.js's trail itself, with common's shell, a stand-in reader and 3D turn: Back, the
  browser's Back, another font size, the view closed), the reader's line in a tall block (a
  block's words, the first in sight; over a layout of it, A+ and A−, and a link then ↩ Back and
  the browser's Back, each bringing the same word's line back to the top; saved, and the book
  opened at it another day), and the themes'
  colours and color-schemes in common's `TEXT_VIEW_CSS` (style.css sets none of them).

### 5.9 TV remote (`ui/remote.js`, `back-step.js`)

In the Hallway's Android TV app (AriaMoKr/HallwayApp: a full-screen WebView whose user agent ends
with ` HallwayTV/<version>`), the library is walked and read with the TV's remote: the arrows, OK,
Back and Menu. AriaMoKr/common's `tv.js` (v0.8.6; its README, "The TV app") does the remote's
part every site shares; this section is the library's. `?tv=emulate` shows the TV's page in any
browser (common's `tvMode`), where `hallwayTV.menu()` and `hallwayTV.back()` stand in for Menu
and Back. The remote's parts live in the files music shares (interaction.js, ui/overlay.js,
ui/text-view.js, ui/remote.js); main.js only wires them.

- **TV mode** (`main.js`): `html.tv` (what HallwayApp's `tv-check.mjs` looks for), the overlay's
  `setTV`, and no VR (no Enter VR, no granted session). The 3D view's pixel ratio is 2 at most,
  as on any screen and as the Hallway's (`?dpr=` sets another cap).
- **Walking.** The 3D view holds the focus. The arrows walk and turn (controls.js reads every key
  through common's `keyOf`, since the remote's OK and keys sent with `adb shell input keyevent`
  have no `code`). OK is the gamepad's A at the middle of the view (`interaction.useMiddle`):
  the aim dot is shown without a pad (`controls.aimMiddle`; hidden while the card has the focus,
  in the text view, and while reading unless the contents are open: `controls.aimShown`). A book
  in hand is read; an open one turns a page (the middle of a spread is its gutter), unless its
  contents are open, whose entry at the dot it opens.
- **A key held is one press** (common v0.8.5). Android repeats a held key, and its WebView passes
  each repeat on as a new press, `KeyboardEvent.repeat` false; common's `Remote` marks them before
  any other listener. So OK held takes a book off the shelf and no more, presses a button or ticks
  a box once, brings up a text box's keyboard without the box's own Enter, and goes to a link
  without following it, and ← → held turn one page of the 3D book. What is to go on goes on:
  walking and turning, ↑ ↓ from control to control, down a list and through the text view, and
  ← → in the text view, which turn page after page (common's shell).
- **Lists on the stand.** ↑ ↓ scroll the list the dot is on (`interaction.scrollUnderDot`, through
  `controls.scrollKey`), when it has more rows than it shows (`panel.scrolls`) and is within
  `TV_REACH` (2.2 m) while walking, or is the contents of the book being read (on a TV they lie
  over the page, where the dot is). A fresh press decides between the list and walking; its
  repeats follow it. The hint says which (`overlay.setRemote({ list })`).
- **The card** (Menu: common's `Remote`, made the library's by `LibraryRemote`).
  - Its root is the open dialog (`overlay.dialog()`: Kiwix's library, the help), else the text
    view's (`textView.layer()`: its contents, or the whole view) while it is open, else
    `#overlay`. What holds the focus while walking is the text view while it is open, else the
    canvas.
  - Menu goes to where the card was left, else to common's `first()` (`overlay.remoteStart`):
    the book's buttons while one is out (also when the card was left elsewhere), else the
    Controls help, never a text box (common's own first stop would be "← Hallway"); in the text
    view, to its toolbar (`textView.cardStart`).
  - Back in the card closes the open dialog (the focus back on its button: `overlay.closeDialog`)
    or the text view's contents, else walks again (an open search list closes first: on a TV
    Esc there does not leave the box; a result with the focus goes back to the box).
  - Walking again (`onMode(false)`) closes the dialogs, the search's results and the text view's
    contents. The mode also follows the focus moved by the page (the text view opening, a result
    chosen).
  - **Text boxes and the TV's keyboard.** A text box the remote steps onto keeps the keyboard
    down (`inputmode="none"`) until OK on it (common v0.6.1), and so does one the page moves the
    focus onto from another control: Kiwix's filter as its dialog opens, the search's box back
    from its results (`LibraryRemote._hold`, from a `focusin` with a `relatedTarget`). A click on
    such a box (TalkBack's OK, which keeps the remote's) brings the keyboard up.
  - **The search on a TV.** On the box OK is the keyboard's, and the TV's keyboard takes OK while
    it is up, so the results take the real focus: ↓ from the box goes to the first
    (`tabindex="-1"` options, `overlay._resultKey`), ↑ ↓ from one to the next (staying at the
    last), ↑ from the first back to the box, OK opens the one with the focus, Back closes them
    onto the box. `LibraryRemote` leaves a combobox's focused option its ↑ ↓ OK and Escape (and
    turns TalkBack's channel keys into its arrows). ↑ from the box, or ↓ with no result to go
    to and none on the way, closes the list and goes on as from any control. While the articles
    or the full-text hits are still to come and nothing else matched (the list "Searching…" and
    `aria-busy`, 10 s at most: §5.6), ↓ is the box's: it waits there, and the focus goes to the
    first result once any come (`overlay._downWaits`); when none come, or not within those
    10 s, it stays in the box, from which ↓ then goes on. Any other key gives a waiting ↓ up,
    also one common's Remote takes itself, which the box never sees (← → at the caret's ends,
    TalkBack's rewind and fast-forward: `overlay.remoteKey`), and so do typing, Back, the list
    closing or the focus moved elsewhere. The highlight follows the focus, so no result looks
    chosen while the box has it. A focused result keeps the focus when the article results or
    the text hits arrive, or the libraries change, and the list is made again: the same result,
    not its place (a book after the 6th keeps every book listed, §5.6); closing the list drops the searches still to
    come (on a desktop too, where it reopened the list after Escape).
  - The focus falling to nowhere (a control that hid itself: ↩ Back after the last link, Put
    back) is walking again (common's), except in an open dialog, where it goes to the dialog's
    first control (`LibraryRemote.walk`); the help's reset Cancel gives it back to "Reset stored
    data…". The card's lists never let it fall: OK on a library's × or a build's × leaves the
    focus on the × now in its place, else near (§5.6, §2.6), the remote still in the card, and ↓
    goes on from there. TalkBack's OK comes as a click: whether the focus stays then waits with
    the TV's other checks (TODO).
  - **The book's buttons** stand in for the letter keys (`.ov-book`, shown in TV mode): in hand
    Read, Read as text (T), In front of me (F), Put back; open Contents (C, `aria-pressed`),
    A− / A+ (named as the text view's), Theme (N), 1 page / 2 pages (P), In front of me, ↩ Back
    (while there is a trail), Put back, and Text view. Each presses its key (`overlay.onBookKey`
    → `interaction.pressKey`); the open book's follow its toolbar (`setBookButtons`). Contents
    chosen there returns to walking, the dot on them.
  - Enter or Space on a button or link presses it and is not the view's key too (controls.js
    `pressesControl`).
  - Nothing opens a file of this device (the Open button, Reopen, the download link); a web
    address and Kiwix's library stay.
  - A shared session's invite shows as text to type on a phone or a computer
    (`overlay.setSession(text, invite)`, `together.inviteLink`).
- **Back is one step back** (`interaction.step`, chosen by `backStep` in `back-step.js`, pure):
  the text view's contents closed; back along the links (`goBack`); the text view closed; the
  3D book's contents closed; the book put away; while typing in the kiosk's search, out of it.
  A step that has a history entry (BackHistory: the book's, and a link's) is left to the app
  (`step()` returns false), which goes back a page, so the browser's popstate takes that one
  step and Back never takes two. A book taken out before any key press or click (a gamepad
  alone) has no entry Chromium will come back to (its history intervention), so its steps are
  the page's (`_bookEntry`, from `navigator.userActivation.hasBeenActive`). Outside the library
  (`step()` false at the start), the app's Back goes back to the Hallway's door.
- **The text view on a TV** holds the focus itself (`_home()` is the view, not its title): ↑ ↓
  scroll it by 40 % of its height, ← → turn the 3D book's pages. OK goes to the first link on
  the screen (`textView.linkHere`), from which ↑ ↓ go from link to link and OK follows one.
  In the card, ↓ from the toolbar's last control goes to the first stop on the screen (a link,
  or the part's end), not the part's first, which the view would jump back to, and the focus
  stays when none is on the screen; ↑ from the text to a stop above the screen goes to the
  toolbar instead (`LibraryRemote._textStep`, `textView.inBar` / `onScreen`). Closing it gives
  the focus back to the 3D view.
- **The ten-foot view** (style.css, `html.tv`): 18 px text, a focus ring of 4 px `#ffd98a` with a
  dark halo (on the text view's paper too), margins inside a TV's overscan (`--tv-edge-x`,
  `--tv-edge-y`), a larger aim dot, the card's library list in the card's one scroll. The hint
  above the foot says what the remote does now (`TV_HINTS`: walking, a list, a book in hand,
  reading, the contents, the card). While a book is out the card and the search are hidden
  (`visibility`, so the remote passes them by); while reading, the book's buttons show only
  while the card has the focus. On a TV the 3D contents lie over the page. The help's comfort
  row keeps only Motion (the vignette and seated are VR's). The walking hint's second line is
  the hallway's (and outside's) for TalkBack, which keeps the arrows: "With TalkBack: channel up
  and down walk, rewind and fast-forward turn" (`white-space: pre-line`); the help has a row for
  it, and one for the search.
- **Tests.** `test/client-back-step.test.js` covers the order of Back's steps. Checked in a
  browser with `?tv=emulate` and real key presses (2026-10-25):
  - Every control of the card reached and used, and of the help (its reset fieldset, select and
    checkboxes; Save scene, then Restore) and Kiwix's library; Back closes a dialog onto its
    button.
  - The search combobox (↑ ↓ kept by its open list), a result chosen; the kiosk's lists
    scrolled with ↓ under the dot, OK on its tabs and on a genre.
  - A book read: OK reads, ← → turn, the contents scrolled with ↓ and an entry opened, the open
    book's buttons; as text: ↓ scrolls, OK to a link, followed, its ↩ Back; put back from the
    hand's buttons, the open book's and the text view's toolbar.
  - Back step by step, the book's step the app's (in a browser, `history.back()` by hand when
    `hallwayTV.back()` returns false, as the app does).
  - axe with nothing found walking, with the search list, a book in hand, reading, in the text
    view (Moby-Dick too, whose headings left a level out before), and with the help or Kiwix's
    library open.

  And again (2026-10-26, common v0.6.1):
  - Menu lands on the Controls help, with a book out on its first button; the search's box and
    the ZIM address box are held (`inputmode="none"`) when ↑ steps onto them and get their own
    back on leaving; OK on the box brings the keyboard (its inputmode back); Kiwix's filter is
    held as its dialog opens; a click on a held box gives the keyboard.
  - ↓ from the search's box goes through the results with the real focus, ↑ from the first back
    to the box (held again), Back closes them onto the box, OK opens the focused one; the list
    made again keeps the focus; passing over the box leaves no list open; TalkBack's channel
    keys (dispatched as the WebView sends them) go through the results.
  - In a text view scrolled down, ↓ past the toolbar lands on the first link on the screen, the
    view still; ↑ from it back to the toolbar, still; ↓ from link to link as before; with no
    link on the screen the focus stays on the toolbar.
  - The walking hint's TalkBack line, the help's rows; the desktop's search as before (its
    highlight, Escape, the list staying closed); axe with nothing found walking, on the Controls
    help, in the search's box and on a result, a book in hand, the text view on a link, and with
    the help or Kiwix's library open.

  And again (2026-11-03), ↓ in the search's box before its results have come, with the
  checkout's Gutenberg, Wikipedia (top 1M) and Wikisource, and with the article answers held
  back 1.5 s (CDP):
  - ↓ right after typing a word only articles match ("photosynthesis") waits in the box
    ("Searching…", `aria-busy`) and goes to the first article once they come, where OK opens
    it; the same with TalkBack's channel down, and on the box focused again with its query.
  - With nothing at all ("xqzv") the box keeps the focus and says "No matching books" and "No
    results"; ↓ then goes on. More letters, ↑, Back or the focus moved elsewhere give a waiting
    ↓ up. Books shown at once go as before; on a desktop ↓ is as before (the first result
    highlighted when they come).
  - axe with nothing found while the list waits and once the results show, on a desktop and on
    a TV.
  - With the answers held back 12 s the list and the status say "Searching…" for 10 s, then "No
    matching books" and "No results", the ↓ given up and the focus kept in the box; the
    articles are listed when they come, and ↓ then goes to the first. Before: still waiting at
    10 s, and the articles took the focus 13 s after the ↓.
  - → at the end of the box's text and TalkBack's fast-forward (common's Remote takes them: the
    box never sees them) give a waiting ↓ up. Before: the articles took the focus.
  - An answer the search cannot read (`{}`) is none found at once, a warning logged, and ↓ then
    goes on. Before: "Searching…" for good, ↓ doing nothing. Nothing is said once the list has
    closed (`_showList` drops a status still to be said).

  And again (2026-11-05), the articles arriving while a result has the focus or the highlight,
  with the same three libraries and the article answers held back 2.5 s (CDP); "moby" lists 11
  books at once, then 8 articles:
  - On a TV, the focus taken down to the 8th book stays on it when the articles come, every
    book still listed, and ↓ then goes to the 9th. Before: the books were cut to 6 and the focus
    was on the 2nd article. A focused 3rd book stays focused, as before.
  - On a desktop, the 3rd or the 9th book highlighted with ↓ stays highlighted and in view, and
    Enter takes that book out. Before: the highlight went back to the first (out of view when
    the list had scrolled), and Enter took out the first. Left on the first, it stays there.
  - A new query starts at the first again, the list scrolled back to its top. Before: a list
    scrolled down stayed so, its first result highlighted out of view.
  - The checks above (2026-11-03) again: the same results.

  And with kiwix-serve's full text for the same three libraries (§4, `text`; 2026-11-04, again
  2026-11-06), the full-text answers held back or broken (CDP):
  - ↓ right after typing words only the full text finds ("queequeg harpoon razor") waits in the
    box and goes to the first hit once they come, where OK opens its book; so with the hits held
    back 1.5 s and ↓ while they are on the way. Before: "No matching books" once the empty
    articles came, and ↓ then closed the list.
  - With the hits held back 12 s: "Searching…" for 10 s, then "No results", the ↓ given up; the
    hits are listed when they come, and ↓ then goes to the first. → at the end of the box's text
    gives a waiting ↓ up. A hit answer the search cannot read (`{}`) is none found, a warning
    logged (before: an uncaught TypeError). Articles still come before the hits; on a desktop
    the list waits too and Enter opens the first hit. axe while the list waits and with the hits
    shown, on a desktop and on a TV. The checks above, again with the hits coming too.
  - Articles that come after the hits (held back) leave the focus on the hit that had it, and a
    desktop's highlight on its hit (`listResults`). Before (2026-11-04): the focus was kept by
    its place in the list, so it moved onto an article. Where the articles are slow, stalled or
    broken, a waiting ↓ goes to the first hit, which keeps the focus as they come before it.
  - "moby" lists the 6 books, the 8 articles, then "In the text" and 12 hits (4 a library), on a
    desktop and on a TV. A hit opens its book at the block with its words ("queequeg harpoon
    razor": Moby-Dick at the paragraph where Queequeg shaves with his harpoon, on the spread
    shown); a Wikisource hit past where its work was cut ("white whales in confinement": Popular
    Science Monthly, 8,952 parts) gives the notice, and the book goes back. axe at a book, an
    article, a hit and the last result: nothing. Without `--kiwix-serve` no library has
    `fulltext`, `text` answers 404 with why, and the checks above give main's results.

  And again (2026-11-06), while the main site opens the three ZIM files it ships (golf,
  mathematics and physics Wikipedias), held back (CDP, `*/zims/*`) so that the status box shows
  "Opening 3 ZIM files…" with its Stop: this checkout's page over the live site's files (through
  a local proxy that gives each file the first date it saw: TODO, "The site's ZIM files carry two
  dates"), and before it the live site:
  - axe at 1280×800, at 375×812 and on a TV (`?tv=emulate`), while they open and once they are
    open: nothing. Before: Stop's text 4.31:1 on the browser's grey (color-contrast, serious; now
    8.96:1), and on the desktop and the phone the library list, 479 px scrolling in 320 and 325
    with nothing in it to focus (scrollable-region-focusable, serious; a TV's list is in the
    card's one scroll).
  - The list scrolling in its own box is a region "Libraries" that Tab reaches, outlined, and ↓
    scrolls it 40 px, the view standing still. Before: Tab reached it (Chrome's own), but ↓
    walked the view back 0.8 m and scrolled nothing.
  - "language" typed while they open lists 11 results (Gutenberg's 6 books, WikiMed's 5
    articles); once they are open, 14, 8 of them articles, as when typed after, and never
    "Searching…" in between. A book or an article highlighted (desktop) or focused (TV) is the
    same result after. Before: the 11 for good.
  - Golf closed by its × while "golf" lists 18 results, 14 of them its own: they go at once, the
    other 4 kept. Before: all 18 stayed.
  - A Wikisource file of this device opened once they are open, its index built from the file
    (the site's prebuilt one answered 404): the rows' toggle 7.22:1 (13 px on the desktop, 16 px
    on a TV) and a row's × 7.22:1 (14.17:1 under the pointer), 24 px square. Before: both
    4.31:1, the × 22 px high on the desktop. The card's Leave, Reopen and Forget 8.99:1 (before:
    4.31:1, 2.19:1 and 2.19:1). axe: nothing.

  And again (2026-11-11), the card's lists drawn again with the keyboard's focus on a ×
  (`ui/keep-focus.js`; `test/client-keep-focus.test.js` over `test/helpers/focus-dom.js`): this
  checkout's page over the live site's files as above, and before it the live site:
  - Tab to a library's ×: the catalogue drawn again with nothing changed leaves the focus on the
    same element. Enter closes its library, and the focus is on the × now in its place, shown
    (the next; after the last, the one before it, still the element Tab first reached); with the
    last closed, on the list ("Libraries": it still scrolls, with the site's pre-rendered
    libraries), and Tab goes on to "Browse Kiwix's library…". Before: the focus fell to `<body>`
    at the first redraw.
  - A click on a ×: the focus is let go (`<body>`); no other × takes it.
  - The list with the focus, the window made 2,600 px tall: it no longer scrolls, and the focus is
    on "Browse Kiwix's library…", shown.
  - On a TV (`?tv=emulate`): ↑ from the Controls help to the last ×, then OK on each in turn: the
    focus on the × now in its place, the remote still in the card; after the last, on "Browse
    Kiwix's library…", and ↓ goes on to the address box, the view standing still. Before: OK
    sent the focus to the 3D view, walking.
  - While the site's files open (held back), the line shown changed 6 times in 6 s and what a
    screen reader is told not once ("Opening 3 ZIM files…"); with a Wikisource file of this
    device indexing (its prebuilt index answered 404), 6 and 0 ("Indexing Wikisource"). Before:
    the line shown was the live region, changed every second.
  - Tab (↓ on a TV) to that build's ×: the same element keeps the focus, shown, through 6 s of
    the box drawn again; Enter (OK) stops the build and closes the file, and the focus goes near
    (the list; on a TV "Browse Kiwix's library…", still in the card). Before: the focus fell to
    `<body>` within the second, and on a TV to the 3D view, where OK went to the aim dot and the
    build went on.
  - Three rows put in with `setStatus`, the middle one's × with the focus: kept through the
    redraws, then on the next × when its row went, on the one left, and on the list once the box
    hid.
  - axe with the focus on a library's × and on a build's ×, at 1280×800 and on a TV: nothing.

  And again (2026-11-12), Kiwix's newer Gutenberg file (papers2zim, §2.2:
  `gutenberg_af_all_2026-11`, 17 books) and the old form: this checkout's page over the live
  site's files as above, and before it the live site:
  - Kiwix's dialog, Gutenberg, Afrikaans (2 files), "Gutenberg · every book (AF)", Open: a
    library of kind gutenberg, 17 books, each with its author (Totius, Leipoldt, …), language af,
    its Gutenberg number as its id and its WebP cover; its classes P (10 books), G (5) and CDEF (2,
    "History, biography, archaeology"), in one room (17 books: no rooms by class). The same from
    its address in the card's field (Kiwix's download link, read from its mirror). Open in 6–11 s
    over three runs. Before: kind generic, 86 "books" (each book three times, its page and two
    about it, with the file's index, author and class pages), every author "gutenberg.org", open
    in 5 s.
  - Trekkerswee (Totius) found by the search, its cover in the list (1600×2400) and on the book
    in hand, then read: the 3D book opens on its title page (Totius, Trekkerswee, "Met tekeninge
    van J.H. Pierneef", Tafelberg, Pierneef's woodcut), the text view the same, its 4 pictures
    loaded. Before: each book began with the three icons of papers2zim's controls (info, EPUB,
    back to the top).
  - The demo set's old-form file (`gutenberg_en_lcc-p_2026-03`) pre-rendered by this checkout:
    its 214 answers (books.json, each book's index and chunks) byte for byte the live site's.
    Opened from the web by its address: its library, its 19 books field by field and four books'
    first parts the same as the live site gives.
  - axe in the dialog, on the card with the new library open and in Trekkerswee's text view, at
    1280×800 and on a TV (`?tv=emulate`: the remote's ↓ and OK from the search to the book, the
    card's Read): nothing.

  And again (2026-12-31), keys held as Android's WebView passes them on (CDP: a press, after 0.4 s
  one more every 50 ms without `repeat`, one keyup), on the built site with 12 novels at 960×540,
  with common v0.8.5 and, before it, v0.8.3:
  - OK held 1 s: the Controls help opens (before: its × then closed it), a tick of the help changes
    once (before: 13 times), the search's box gets its keyboard (before: its first result came out
    as well), a link of the text view has the focus (before: it was followed). OK 1.4 s on a book on
    its shelf: in hand (before: read at once). OK or → 3 s in the open 3D book: one turn (before: 6
    or 7).
  - As before: ↑ 1 s walks 2 m, ← 1 s turns 104°, ↓ 1 s passes 7 of the help's controls or 13 rows
    of the contents under the dot, → goes through the theme's choices, and → 3 s in the text view
    turns 6 or 7 times.
  - ↑ ↓ held in the text view went faster than before, 6 screens a second for 1.7: a marked repeat
    scrolled 40 % at once. Since common v0.8.6 (the same day) each starts the smooth scroll again
    (`scrollStep`): 1.5 screens a second. With less motion, where a step is a jump, one comes every
    0.4 s: 0.7 screens a second (6 with v0.8.5). A press is as before, 168 px.
  - Two gamepads listed, neither with the standard mapping, the idle one first: the other walks
    (before: nothing did). One with the standard mapping walks and opens a book as before.
  - The page packed for the RG353V (`android/`), by its buttons: the search, a book, its text,
    contents and links, step for step as before.

  The TV itself is another session's (TODO).
