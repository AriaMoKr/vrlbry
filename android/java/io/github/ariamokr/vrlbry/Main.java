package io.github.ariamokr.vrlbry;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * The library as an app, full screen: the site's own page with books of its own, packed for the
 * handheld's old WebView (android/pack.mjs), at the site's address but out of the app, so that it
 * needs no network. What isn't the library's, as the Hallway through its door, opens outside: in
 * the Hallway's own app, else the browser. The handheld's buttons and sticks go to the page
 * (android/web/handheld.js) as they come. AriaMoKr/instruments' shell, with this library's address
 * and its files' types.
 */
public final class Main extends Activity {
    private static final String HOST = "ariamokr.github.io", ROOT = "/vrlbry/", HOME = "https://" + HOST + ROOT;
    /** The TV's page (SPEC 5.9), worked by a dot in the middle of the view and by keys. */
    private static final String START = HOME + "?tv=emulate";
    /** The Hallway's own app, which its door here leads back to where it is installed, and its site's address. */
    private static final String HALLWAY_APP = "io.github.ariamokr.hallway", HALLWAY = "/hallway/";

    /** The page; none after its process ended while another app was in front, until this one is again. */
    private WebView web;
    private boolean inFront;
    /** Each button's name that is down: a press comes from two of the RG353V's input devices, and counts once. */
    private final Set<String> down = new HashSet<>();
    private String sticks = "";

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        open();
    }

    private void open() {
        web = new WebView(this);
        web.setBackgroundColor(0xFF17120D);
        web.setDefaultFocusHighlightEnabled(false); // or a green frame round the whole screen
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // the settings, and where each book was left
        settings.setMediaPlaybackRequiresUserGesture(false); // a button's press is no gesture to the page
        settings.setUseWideViewPort(true);
        settings.setTextZoom(100);
        web.setWebViewClient(new Client());
        web.addJavascriptInterface(this, "App");
        setContentView(web);
        web.requestFocus();
        web.loadUrl(START);
    }

    private final class Client extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String path = url.getPath();
            if (!HOST.equals(url.getHost()) || path == null || !path.startsWith(ROOT)) return null; // the network's
            path = path.substring(ROOT.length());
            if (path.isEmpty()) path = "index.html";
            try {
                InputStream file = new BufferedInputStream(getAssets().open(path));
                return new WebResourceResponse(type(path, file), "utf-8", file);
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
            }
        }

        /** Out through the door, or a link: another place, opened outside, and the visitor in front of the door again. */
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (url.toString().startsWith(HOME)) return false;
            boolean hallway = HOST.equals(url.getHost()) && String.valueOf(url.getPath()).startsWith(HALLWAY);
            Intent app = hallway ? getPackageManager().getLaunchIntentForPackage(HALLWAY_APP) : null;
            try {
                startActivity(app != null ? app : new Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (ActivityNotFoundException e) {
                Toast.makeText(Main.this, "Nothing here opens " + url.getHost(), Toast.LENGTH_LONG).show();
            }
            tell("cameBack()");
            return true;
        }

        /** The page's process ended, for want of memory say: the library again, but not while a game has the memory now. */
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            ((ViewGroup) view.getParent()).removeView(view);
            view.destroy();
            web = null;
            if (inFront) open();
            return true;
        }
    }

    /** A file's type by its name, else (the catalogue's answers and some pictures have no ending) by how it begins. */
    private static String type(String path, InputStream file) throws IOException {
        String name = path.substring(path.lastIndexOf('/') + 1);
        switch (name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT)) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "jpg": case "jpeg": return "image/jpeg";
            case "png": return "image/png";
            case "gif": return "image/gif";
            case "webp": return "image/webp";
            case "svg": return "image/svg+xml";
            case "wasm": return "application/wasm";
        }
        file.mark(16);
        int first = file.read(), second = file.read();
        file.reset();
        if (first == '{' || first == '[') return "application/json";
        if (first == 0x89 && second == 'P') return "image/png";
        if (first == 0xFF && second == 0xD8) return "image/jpeg";
        if (first == 'G' && second == 'I') return "image/gif";
        if (first == 'R' && second == 'I') return "image/webp";
        return "application/octet-stream";
    }

    // ── The buttons and the sticks ───────────────────────────────────────────

    private static String button(int key) {
        switch (key) {
            case KeyEvent.KEYCODE_BUTTON_A: return "a";
            case KeyEvent.KEYCODE_BUTTON_B: return "b";
            case KeyEvent.KEYCODE_BUTTON_X: return "x";
            case KeyEvent.KEYCODE_BUTTON_Y: return "y";
            case KeyEvent.KEYCODE_BUTTON_L1: return "l1";
            case KeyEvent.KEYCODE_BUTTON_R1: return "r1";
            case KeyEvent.KEYCODE_BUTTON_L2: return "l2";
            case KeyEvent.KEYCODE_BUTTON_R2: return "r2";
            case KeyEvent.KEYCODE_BUTTON_THUMBL: return "l3";
            case KeyEvent.KEYCODE_BUTTON_THUMBR: return "r3";
            case KeyEvent.KEYCODE_BUTTON_SELECT: return "select";
            case KeyEvent.KEYCODE_BUTTON_START: return "start";
            case KeyEvent.KEYCODE_DPAD_UP: return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "right";
            default: return null;
        }
    }

    private void tell(String what) {
        if (web != null) web.evaluateJavascript("window.handheld&&handheld." + what, null);
    }

    private void press(String name, boolean on) {
        if (on ? down.add(name) : down.remove(name)) tell("button('" + name + "'," + on + ")");
    }

    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        String name = button(e.getKeyCode());
        if (name == null) return super.dispatchKeyEvent(e);
        if (e.getRepeatCount() == 0) press(name, e.getAction() == KeyEvent.ACTION_DOWN);
        return true;
    }

    @Override public boolean dispatchGenericMotionEvent(MotionEvent e) {
        if (!e.isFromSource(InputDevice.SOURCE_JOYSTICK)) return super.dispatchGenericMotionEvent(e);
        float x = e.getAxisValue(MotionEvent.AXIS_HAT_X), y = e.getAxisValue(MotionEvent.AXIS_HAT_Y);
        press("left", x < -0.5f);
        press("right", x > 0.5f);
        press("up", y < -0.5f);
        press("down", y > 0.5f);
        String now = String.format(Locale.ROOT, "%.2f,%.2f,%.2f,%.2f", e.getAxisValue(MotionEvent.AXIS_X), e.getAxisValue(MotionEvent.AXIS_Y),
            e.getAxisValue(MotionEvent.AXIS_Z), e.getAxisValue(MotionEvent.AXIS_RZ));
        if (!now.equals(sticks)) tell("sticks(" + (sticks = now) + ")");
        return true;
    }

    /** Everything let go: another window is in front, which has the buttons now. */
    private void letGo() {
        down.clear();
        sticks = "";
        tell("letGo()");
    }

    /** Back (the RG353V's F button): the page's own step back, else out of the app. */
    @Override public void onBackPressed() {
        if (web == null) moveTaskToBack(true);
        else web.evaluateJavascript("!!window.handheld&&handheld.back()", (took) -> {
            if (!"true".equals(took)) moveTaskToBack(true);
        });
    }

    /** The page's: a key pressed and let go in it, as a keyboard's would be (the D-pad and A in the card). */
    @JavascriptInterface public void key(int code) {
        runOnUiThread(() -> {
            if (web == null) return;
            long now = SystemClock.uptimeMillis();
            for (int action : new int[] { KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP })
                web.dispatchKeyEvent(new KeyEvent(now, now, action, code, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD));
        });
    }

    // ── In front, or not ─────────────────────────────────────────────────────

    @SuppressWarnings("deprecation")
    @Override public void onWindowFocusChanged(boolean on) {
        super.onWindowFocusChanged(on);
        if (!on) letGo();
        else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    // Hidden, nothing of the page runs until it is back.
    @Override protected void onPause() {
        inFront = false;
        if (web != null) {
            web.onPause();
            web.pauseTimers();
        }
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        inFront = true;
        if (web == null) open();
        web.onResume();
        web.resumeTimers();
    }

    @Override protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
