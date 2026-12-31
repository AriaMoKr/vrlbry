# The library on the RG353V

`android/` packs the library into an app, `io.github.ariamokr.vrlbry`, for the Anbernic RG353V: a
handheld with Android 11, a 3.5-inch touch screen of 640 × 480, buttons and two sticks, and a WebView
of 2020 (Chrome 83). The page is the site's own, with some books pre-rendered into the app, so it
needs no network.

## Building and installing it

```sh
npm install
export ANDROID_HOME=/path/to/android-sdk     # with build-tools and a platform
sh android/build.sh <books>                  # makes android/build/vrlbry.apk
adb install -r android/build/vrlbry.apk
```

It needs a JDK 17 or later and Node, no Gradle. `<books>` is one of two things:

- a folder of ZIM files: every book of each is pre-rendered into the app, as for GitHub Pages
  (`tools/build-pages.mjs --zims`), each file as a library of its own;
- a list of chosen books, as `books.txt` is: on each line a ZIM file, by its path or its address on
  Kiwix's mirror, and the Project Gutenberg numbers of the books to take from it. Of a file on the
  mirror only its list and those books are read, so a book can come out of a file of many GB. The first
  build takes a while: `books.txt` is some 900 small reads, 38 MB in all, which took 25 minutes on a day
  when the mirror was slow. What was read is kept in `build/read`, so a build that was cut off goes on
  from there, and the next one takes less than a minute.

Without books the last build's page is used again with `web/` as it is now, which is quicker while
working on the app's own part. `--debug` lets Chrome's DevTools look into the page over adb
(`chrome://inspect`).

It is signed with this computer's Android debug key (or the one `VRLBRY_KEYSTORE` names): an app signed
with another key does not go over it, and uninstalling it loses the settings and the reading places.

## The buttons

| Button | In the library | Reading |
|---|---|---|
| Left stick, D-pad | walk (R2 held, or the stick pressed: faster) | ↑ ↓ and either stick scroll, ← → a screen back or on |
| Right stick | look around | scrolls |
| A | takes the book at the dot (or just beside it), then opens it; the stand, the door | the next screen |
| B | puts the book back | closes the text, then puts the book back |
| L1, R1 | turn | the screen before, the next screen |
| L2, R2 | – | smaller, larger text |
| X | the search | the contents |
| Y | – | paper, sepia or night |
| Start | the menu: libraries, search | the toolbar |
| Select | the help | the links on the screen |
| F | one step back, then out of the app | the same |

Books open as text, which is what can be read on this screen; the help's "Open books as text" turns
that off. The door leads to the Hallway's own app (`io.github.ariamokr.hallway`) where it is
installed, else to its site in the browser.

## What is in here

- `books.mjs` pre-renders a list's books, `books.txt` is the list to begin with.
- `pack.mjs` makes the site one that Chrome 83 can read, file by file: the JavaScript as ES2020, imports
  without an import map, CSS without `:is()`, `inset` or a flex box's `gap`. `compat.js` stands in for the
  functions it lacks, in the page and in its workers. Both are AriaMoKr/instruments', with what the built
  site needs added; `pack.mjs` says what it can't put right.
- `web/handheld.js` and `web/handheld.css` are the app's part of the page: the buttons, and the layout for
  the screen. The app opens the TV's page (`?tv=emulate`, SPEC §5.9), whose dot, card and keys they build on.
- `java/` is the shell: a full-screen WebView that takes the site out of the app at the site's own address
  (workers do not start from a `file:` page), and hands the buttons to `window.handheld`.
