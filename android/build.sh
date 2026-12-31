#!/bin/sh
# Builds android/build/vrlbry.apk with the SDK's own tools, no Gradle: the static site with its books
# pre-rendered, packed for the handheld's old WebView (pack.mjs), what the app adds to the page (web/),
# and its shell (java/). Needs ANDROID_HOME (build-tools, a platform), a JDK 17 or later and Node,
# after `npm install`.
#   sh android/build.sh <books> [--debug]
# The books are a folder of ZIM files, every book of each (tools/build-pages.mjs --zims, as GitHub Pages
# has them), or a list of chosen ones (books.mjs). --debug lets Chrome's DevTools look into the page over
# adb. Without books the last build's page is used again, with web/ as it is now: quicker, for work on
# the app's own part.
set -eu
BOOKS='' DEBUG=''
for a in "$@"; do case "$a" in --debug) DEBUG=--debug-mode ;; *) BOOKS=$(cd "$(dirname "$a")" && pwd)/$(basename "$a") ;; esac; done
[ -z "$BOOKS" ] || [ -e "$BOOKS" ] || { echo "no such books: $BOOKS" >&2; exit 2; }
cd "$(dirname "$0")"
: "${ANDROID_HOME:?set it to the Android SDK}"
[ -n "$BOOKS" ] || [ -d build/page ] || { echo 'the first build needs books: a folder of ZIM files, or a list' >&2; exit 2; }
last() { ls -d "$@" | sort -V | tail -1; }
BT=$(last "$ANDROID_HOME"/build-tools/*) JAR=$(last "$ANDROID_HOME"/platforms/android-*)/android.jar
case "$(uname -s)" in MINGW* | MSYS* | CYGWIN*) X=.exe ;; *) X='' ;; esac
command -v jar > /dev/null || { # beside the java there is
  J=${JAVA_HOME:-$(java -XshowSettings:properties -version 2>&1 | sed -n 's/.*java\.home = //p' | tr -d '\r')}
  command -v cygpath > /dev/null && J=$(cygpath -u "$J")
  PATH="$PATH:$J/bin"
}
O=build/apk
rm -rf "$O"
mkdir -p "$O/classes" "$O/dex" "$O/pack"

# What doesn't wait for anything else, side by side: the page, the shell, and the resources.
page() {
  if [ -n "$BOOKS" ]; then
    if [ -d "$BOOKS" ]; then (cd .. && node tools/build-pages.mjs --out android/build/site --zims "$BOOKS")
    else (cd .. && node tools/build-pages.mjs --out android/build/site) && node books.mjs "$BOOKS" build/site; fi
    node pack.mjs build/site build/page --leave vendor/iwer --leave social.jpg --leave controllers \
      --worker js/world/atlas-worker.js --worker js/local/worker.js \
      --head '<link rel="stylesheet" href="handheld.css">' --body '<script type="module" src="handheld.js"></script>'
  fi
  cp compat.js web/* build/page/
}
shell() {
  javac --release 11 -Xlint:-options -Xlint:deprecation -cp "$JAR" -d "$O/classes" $(find java -name '*.java')
  java -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 26 --lib "$JAR" --output "$O/dex" $(find "$O/classes" -name '*.class')
}
resources() {
  VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' ../package.json | head -1)
  COMMIT=$(git rev-parse --short HEAD)
  [ -z "$(git status --porcelain -- . ../public ../package.json)" ] || COMMIT=$COMMIT+
  "$BT/aapt2$X" compile --dir res -o "$O/res.zip"
  "$BT/aapt2$X" link $DEBUG -o "$O/base.apk" -I "$JAR" --manifest AndroidManifest.xml \
    --version-code "$(git rev-list --count HEAD)" --version-name "$VERSION-$COMMIT" "$O/res.zip"
}
page & PAGE=$!
shell & SHELL_=$!
resources
wait $PAGE
wait $SHELL_
mv "$O/dex/classes.dex" "$O/pack/"
# The rest by jar, whose names have slashes everywhere: aapt2 on Windows gives assets backslashes.
mv build/page "$O/pack/assets"
(cd "$O/pack" && jar --update --file ../base.apk classes.dex assets) || { mv "$O/pack/assets" build/page; exit 1; }
mv "$O/pack/assets" build/page
"$BT/zipalign$X" -f 4 "$O/base.apk" "$O/aligned.apk"
KEY=${VRLBRY_KEYSTORE:-$HOME/.android/debug.keystore}
[ -f "$KEY" ] || KEY="${USERPROFILE:-}/.android/debug.keystore"
[ -f "$KEY" ] || {
  KEY=build/debug.keystore
  [ -f "$KEY" ] || keytool -genkeypair -keystore "$KEY" -storepass android -keypass android -alias androiddebugkey -keyalg RSA -validity 10000 -dname "CN=Android Debug"
}
java --enable-native-access=ALL-UNNAMED -jar "$BT/lib/apksigner.jar" sign --ks "$KEY" --ks-pass pass:android --ks-key-alias androiddebugkey --out "$O/vrlbry.apk" "$O/aligned.apk"
java --enable-native-access=ALL-UNNAMED -jar "$BT/lib/apksigner.jar" verify "$O/vrlbry.apk"
mv "$O/vrlbry.apk" build/vrlbry.apk
ls -l build/vrlbry.apk
