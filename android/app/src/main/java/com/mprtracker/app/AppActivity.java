package com.mprtracker.app;

import com.getcapacitor.JSObject;

import android.Manifest;
import androidx.core.graphics.Insets;
import android.view.ViewGroup;
import android.graphics.Color;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;

public class AppActivity extends BridgeActivity {

    // The exact server URL Capacitor was configured to load (see
    // capacitor.config.ts -> server.url). Kept here so the offline page's
    // "Try Again" button/auto-retry can navigate straight back to it instead
    // of guessing the URL.
    private String appServerUrl;
    private WebView webView;
    // The open keyboard's height in px (0 = closed), see reportKeyboardResize.
    private int openKeyboardPx = 0;

    // Microphone / camera for the page (chat calls in CallLayer.tsx, voice
    // messages on the web path). Capacitor's own BridgeWebChromeClient also
    // asks for MODIFY_AUDIO_SETTINGS, and treats it like a runtime
    // permission: on any build whose manifest lacks it the whole request is
    // denied even after the user allows the microphone. MODIFY_AUDIO_SETTINGS
    // is an install-time permission, so only the real runtime ones (camera,
    // microphone) are asked for here, and the page gets whatever was granted.
    private PermissionRequest pendingMediaRequest;

    // Whether the app is on screen — an incoming call then rings in the page
    // (CallLayer.tsx) rather than as the phone's call screen (IncomingCall).
    private static volatile boolean onScreen = false;
    static boolean isOnScreen() {
        return onScreen;
    }

    @Override
    public void onResume() {
        super.onResume();
        onScreen = true;
        ChatHeadService.appVisible(true);
        ScreenShareService.appVisible(true);
        // Opened (e.g. from the launcher) while the call screen rings: the
        // page shows and rings the call itself.
        if (IncomingCallService.current() != null) {
            IncomingCallService.stopFor(this, null);
            CallAudioPlugin.ringHandover();
        }
    }

    @Override
    public void onPause() {
        onScreen = false;
        ChatHeadService.appVisible(false);
        if (!ScreenSharePlugin.asking()) ScreenShareService.appVisible(false);
        super.onPause();
    }

    // Leaving the app (Home / Recents / Back) during a video call: keep the
    // call in the phone's picture-in-picture window, like WhatsApp. The page
    // then shows only the video (CallLayer.tsx, "pictureInPicture").
    // Not over the lock screen, and not while sharing the screen: the window
    // would cover what is being shown.
    private boolean canFloatCall() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && CallAudioPlugin.videoCallOn() && !ScreenSharePlugin.busy() && !keyguardLocked();
    }

    // False: turned off for the app in the phone's settings, or not
    // supported; the call goes on in the background (CallService).
    private boolean floatCall() {
        if (!canFloatCall()) return false;
        try {
            return enterPictureInPictureMode(NativeCallActivity.pipParams(true));
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        floatCall();
    }

    // Android 12+ makes the small window itself when the app is swiped away,
    // if it was told beforehand: told whenever a video call or screen sharing
    // starts or ends.
    static void refreshFloat() {
        AppActivity a = opened.get();
        if (a == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return;
        a.runOnUiThread(() -> {
            try {
                a.setPictureInPictureParams(NativeCallActivity.pipParams(CallAudioPlugin.videoCallOn() && !ScreenSharePlugin.busy()));
            } catch (Exception ignored) {
                // not supported on this phone
            }
        });
    }

    // Back during a call: the app is put away and the call goes on, a video
    // call in the small window (CallAudioPlugin.leaveApp).
    static void leaveInCall() {
        AppActivity a = opened.get();
        if (a == null) return;
        a.runOnUiThread(() -> {
            if (!a.floatCall()) a.moveTaskToBack(true);
        });
    }

    private static java.lang.ref.WeakReference<AppActivity> opened = new java.lang.ref.WeakReference<>(null);

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, Configuration newConfig) {
        super.onPictureInPictureModeChanged(inPip, newConfig);
        CallAudioPlugin.pictureInPictureChanged(inPip);
    }

    // Opened from the incoming-call notification (Accept / tap): hand the
    // call to the page (CallAudioPlugin.takePendingCall / "callAction"),
    // stop the ringing, and show over the lock screen.
    // Opened from a chat notification (ChatNotify): the page opens that chat
    // (ChatNotifyPlugin "chatOpen" / takePendingRoom), and its notification goes.
    private void handleChatIntent(Intent intent) {
        if (intent == null || !intent.hasExtra(ChatNotify.EXTRA_ROOM_ID)) return;
        long roomId = intent.getLongExtra(ChatNotify.EXTRA_ROOM_ID, -1);
        intent.removeExtra(ChatNotify.EXTRA_ROOM_ID);
        cover.remove();
        if (roomId < 0) return;
        coverColdChat();
        ChatNotify.clearRoom(this, roomId);
        ChatNotifyPlugin.setPendingRoom(roomId);
    }

    // Shown over the lock screen for a call (the phone stays locked): only the
    // call may be used, and the lock screen comes back when it is over
    // (callOver) — or after a minute if the call never reached the page.
    private static java.lang.ref.WeakReference<AppActivity> current = new java.lang.ref.WeakReference<>(null);
    private boolean overLock = false;
    private final Handler lockHandler = new Handler(Looper.getMainLooper());

    private boolean keyguardLocked() {
        android.app.KeyguardManager km = (android.app.KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        return km != null && km.isKeyguardLocked();
    }

    static boolean lockedForCall() {
        AppActivity a = current.get();
        return a != null && a.overLock && a.keyguardLocked();
    }

    static void callOver() {
        AppActivity a = current.get();
        if (a == null) return;
        // A moment for "Call ended" to show.
        a.lockHandler.postDelayed(a::leaveLockScreen, 1200);
    }

    @SuppressWarnings("deprecation")
    private void leaveLockScreen() {
        if (!overLock) return;
        overLock = false;
        lockHandler.removeCallbacksAndMessages(null);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(false);
            setTurnScreenOn(false);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        // Still locked: back to the lock screen (the app goes behind it).
        if (keyguardLocked()) moveTaskToBack(true);
    }

    private void handleCallIntent(Intent intent) {
        if (intent == null) return;
        String callId = intent.getStringExtra(IncomingCall.EXTRA_CALL_ID);
        if (callId == null) return;
        cover.remove();
        String action = intent.getStringExtra(IncomingCall.EXTRA_CALL_ACTION);
        IncomingCall.cancel(this, callId);
        current = new java.lang.ref.WeakReference<>(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        if (keyguardLocked()) {
            overLock = true;
            lockHandler.removeCallbacksAndMessages(null);
            // The call never got going here (it stopped ringing first): lock again.
            lockHandler.postDelayed(() -> {
                if (!CallAudioPlugin.inCall()) leaveLockScreen();
            }, 60_000);
        }
        JSObject group = null;
        if (intent.getBooleanExtra(IncomingCall.EXTRA_GROUP, false)) {
            group = new JSObject();
            group.put("roomId", intent.getStringExtra("roomId"));
            group.put("title", intent.getStringExtra("title"));
            group.put("kind", intent.getStringExtra("kind"));
            group.put("fromName", intent.getStringExtra("fromName"));
        }
        CallAudioPlugin.setPendingCall(callId, action == null ? "open" : action, group);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleCallIntent(intent);
        handleChatIntent(intent);
        handleLaunch(intent);
        ShareInbox.receive(this, intent);
    }

    // Opened from a home-screen icon: "Credence Chat" opens Chat only,
    // "CredenceHR" the full app (ChatAppPlugin -> src/lib/chatApp.ts). Both
    // icons go through MainActivity (the launcher door), which runs on every
    // tap and says which icon it was in EXTRA_LAUNCH — Android doesn't tell
    // an already-open app when the icon that first opened it is tapped again.
    // While the page changes to the other one, LaunchCover hides the screen it
    // was left on; the same icon again changes nothing, so no cover.
    private final LaunchCover cover = new LaunchCover(this);
    // The page normally answers well within a second; this is for a slow phone
    // (leaving too early would show the previous screen after all).
    private static final long COVER_MAX_MS = 4000;
    // onCreate is over. Capacitor's own onCreate already calls onNewIntent with
    // the opening intent, so that alone doesn't mean the app was open before.
    private boolean started = false;
    // Opened from closed with the Chat icon: until Chat is there (the page
    // still has to load), instead of a moment of the HR loading screen.
    private static final long COVER_COLD_MAX_MS = 6000;

    void coverDone(String mode) {
        cover.done(mode, webView);
    }

    // Opened from closed by a chat notification: the Chat logo until the chat
    // is there, as with the Chat icon (App.tsx onChatTap says when).
    private void coverColdChat() {
        if (!started && !cover.showing() && IncomingCallService.current() == null) cover.show("chat", COVER_COLD_MAX_MS);
    }

    private void handleLaunch(Intent intent) {
        // A chat message shown by Firebase itself (PushNotifications plugin
        // hands it to the page).
        if (intent != null && intent.hasExtra(MainActivity.EXTRA_PUSH_ID) && intent.hasExtra("roomId")) coverColdChat();
        if (intent == null || !intent.hasExtra(MainActivity.EXTRA_LAUNCH)) return;
        String mode = intent.getStringExtra(MainActivity.EXTRA_LAUNCH);
        intent.removeExtra(MainActivity.EXTRA_LAUNCH);
        boolean chat = "chat".equals(mode);
        if (IncomingCallService.current() == null) {
            if (!started) {
                if (chat) cover.show("chat", COVER_COLD_MAX_MS);
            } else if (ChatAppPlugin.willSwitch(chat)) {
                cover.show(chat ? "chat" : "hr", COVER_MAX_MS);
            }
        }
        ChatAppPlugin.setLaunch(chat ? "chat" : "hr");
    }
    private ActivityResultLauncher<String[]> mediaPermissionLauncher;

    // The opening screen (orange + the app's logo, set in styles.xml) stays up
    // until the web page has drawn its own first frame (the same logo, see
    // index.html #mpr-boot-spinner), or at most this long on a very slow
    // connection. Without the wait the splash left as soon as the window was
    // ready and a white WebView showed until the page arrived.
    private static final long SPLASH_MAX_MS = 4000;
    private volatile boolean pageShown = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Must come before super.onCreate: installs the opening screen and
        // holds it until the page is visible (pageShown), then removes it at
        // once (no fade over the page, whose first frame is the same picture).
        final long startedAt = SystemClock.uptimeMillis();
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        splash.setKeepOnScreenCondition(() -> !cover.showing() && !pageShown && SystemClock.uptimeMillis() - startedAt < SPLASH_MAX_MS);
        splash.setOnExitAnimationListener(provider -> provider.remove());
        // App's own plugins have to be registered before the bridge starts.
        registerPlugin(LocationAccessPlugin.class);
        registerPlugin(CallAudioPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(ChatNotifyPlugin.class);
        registerPlugin(GallerySaverPlugin.class);
        registerPlugin(ChatAppPlugin.class);
        registerPlugin(ShareInPlugin.class);
        registerPlugin(ScreenSharePlugin.class);
        opened = new java.lang.ref.WeakReference<>(this);
        super.onCreate(savedInstanceState);
        IconCount.ensureChannels(getApplicationContext());
        // Over the lock screen for a call: Back leaves to the lock screen (the
        // call goes on) instead of going back into the rest of the app.
        // Added after the bridge's own, so it is asked first.
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (overLock && keyguardLocked()) {
                    moveTaskToBack(true);
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
        handleCallIntent(getIntent());
        handleChatIntent(getIntent());
        handleLaunch(getIntent());
        // Something shared into Credence Chat from another app (ShareToChat).
        ShareInbox.receive(this, getIntent());
        started = true;

        // Set up edge-to-edge natively, synchronously, right here -- rather
        // than solely relying on App.tsx's StatusBar.setOverlaysWebView({
        // overlay: true }), which only runs later (async, from JS, after the
        // bundle has loaded). On some devices/timings the window's real
        // insets were still being computed with decorFitsSystemWindows still
        // true when our own insets listener below first fired, so it
        // captured a stale/zero value that never got corrected -- these two
        // calls guarantee the window is already in its final edge-to-edge
        // state before the very first insets dispatch, on top of what the
        // theme's windowLayoutInDisplayCutoutMode="shortEdges" already sets.
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = getWindow().getAttributes();
            attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(attrs);
        }

        webView = this.bridge.getWebView();
        appServerUrl = this.bridge.getServerUrl();
        setUpNavBarStrip();

        // Android's Autofill (saved passwords / "save data" suggestions)
        // popped up on every letter typed in the sign-in fields and closed
        // the keyboard each time. The app has its own fingerprint sign-in,
        // so autofill is switched off for the whole WebView.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }

        mediaPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestMultiplePermissions(),
            result -> answerMediaRequest()
        );
        webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> handleMediaRequest(request));
            }
        });

        // Wrap Capacitor's own WebViewClient so its bridge/plugin handling
        // (shouldOverrideUrlLoading, shouldInterceptRequest, etc.) keeps
        // working exactly as before -- we only add error handling on top.
        webView.setWebViewClient(new BridgeWebViewClient(this.bridge) {
            // The page has drawn its first frame: the opening screen can go.
            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                pageShown = true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    pageShown = true;
                    showOfflinePage(view);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                // Also catch a main-frame request that reached the server but
                // came back as a server-side failure (502/503/504 etc.) --
                // same broken experience for the user as a timeout.
                if (request.isForMainFrame() && errorResponse.getStatusCode() >= 500) {
                    showOfflinePage(view);
                }
            }

            // Legacy overload -- kept for WebView builds that still call it;
            // the WebResourceRequest/WebResourceError version above covers
            // every supported device (minSdkVersion 24, Android 7.0).
            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                super.onReceivedError(view, errorCode, description, failingUrl);
                showOfflinePage(view);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pageShown = true;
                // The very first window-insets dispatch (below) can land
                // before the page has actually loaded, so document.documentElement
                // isn't there yet and that evaluateJavascript call silently
                // no-ops -- re-trigger the listener now that the page is
                // definitely ready, so the CSS variable it sets always ends
                // up applied at least once per load.
                ViewCompat.requestApplyInsets(webView);
                // Belt-and-braces: on a few OEM skins the FIRST insets
                // dispatch after a fresh page load still lands before the
                // window has fully settled into its edge-to-edge layout,
                // carrying a stale (often 0) value that never gets
                // corrected because nothing changes again afterward. One
                // more request half a second later re-reads whatever the
                // window's real insets are by then and re-injects them --
                // a no-op (same value written twice) everywhere else.
                new Handler(Looper.getMainLooper()).postDelayed(
                    () -> ViewCompat.requestApplyInsets(webView), 500
                );
            }
        });

        // A link the page opens that turns out to be a download (the app's
        // own APK from the "Update available" popup, AppUpdatePrompt.tsx)
        // goes to the phone's browser, which downloads it and offers to
        // install it. A WebView with no DownloadListener just drops it.
        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (ActivityNotFoundException e) {
                // no browser on the phone: nothing to hand it to
            }
        });

        // App.tsx's StatusBar.setOverlaysWebView({ overlay: true }) makes the
        // WebView draw under the status bar/notch, and Navbar.tsx/GlobalSidebar.tsx/
        // index.css reserve space for it via CSS `env(safe-area-inset-top)`.
        // That works on most devices, but on some tall/high-density panels
        // with a display cutout (observed on a 1260x2800 20:9 punch-hole
        // display) the WebView's own env(safe-area-inset-*) comes back 0 or
        // short of the real cutout height regardless of
        // windowLayoutInDisplayCutoutMode, so the header ends up drawn too
        // high and the status bar clock/icons overlap it. Bypass that by
        // reading the REAL system bar + cutout insets straight from
        // Android's own WindowInsetsCompat and pushing them into the page as
        // a CSS custom property the page can prefer over env() — see
        // `var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px))`
        // in index.css/Navbar.tsx/GlobalSidebar.tsx/App.tsx. No-ops (falls
        // through to the env() fallback, i.e. today's behavior) on any
        // device where this technique isn't needed.
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, insets) -> {
            int topPx = insets.getInsets(
                WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.displayCutout()
            ).top;
            // The phone's own navigation bar (3 buttons or the gesture
            // line): the page is no longer drawn behind it. The WebView ends
            // just above it (a margin), so no popup, sheet, button or the
            // last line of any page can sit under it, whatever its CSS does;
            // the strip behind the bar is plain white (setUpNavBarStrip).
            Insets nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
            ViewGroup.LayoutParams lp = view.getLayoutParams();
            if (lp instanceof ViewGroup.MarginLayoutParams) {
                ViewGroup.MarginLayoutParams m = (ViewGroup.MarginLayoutParams) lp;
                if (m.bottomMargin != nav.bottom || m.leftMargin != nav.left || m.rightMargin != nav.right) {
                    m.bottomMargin = nav.bottom;
                    m.leftMargin = nav.left;
                    m.rightMargin = nav.right;
                    view.setLayoutParams(m);
                }
            }
            // What is still under something at the bottom inside the WebView
            // (a cutout there, rare): the page keeps its own room for that.
            int bottomPx = Math.max(0, insets.getInsets(WindowInsetsCompat.Type.displayCutout()).bottom - nav.bottom);
            // Some heavily-customized OEM skins report a wrong (often 0)
            // status bar inset through the modern WindowInsetsCompat API for
            // their own non-standard status bar implementation, even with
            // decorFitsSystemWindows/windowLayoutInDisplayCutoutMode both set
            // correctly above. android:dimen/status_bar_height is a much
            // older, internal-but-stable resource that's still present (and
            // still accurate) on virtually every Android build, including
            // those, since too much legacy platform/OEM code still depends
            // on it directly -- used here only as a floor, never lowering
            // whatever the modern API already got right.
            int legacyStatusBarResId = getResources().getIdentifier("status_bar_height", "dimen", "android");
            if (legacyStatusBarResId > 0) {
                topPx = Math.max(topPx, getResources().getDimensionPixelSize(legacyStatusBarResId));
            }
            float density = getResources().getDisplayMetrics().density;
            float topCssPx = density > 0 ? topPx / density : topPx;
            float bottomCssPx = density > 0 ? bottomPx / density : bottomPx;
            String js = "document.documentElement.style.setProperty('--native-safe-area-inset-top','"
                + topCssPx + "px');"
                + "document.documentElement.style.setProperty('--native-safe-area-inset-bottom','"
                + bottomCssPx + "px');";
            webView.evaluateJavascript(js, null);
            reportKeyboardResize(insets, density);
            return insets;
        });
        ViewCompat.requestApplyInsets(webView);
    }

    // The Keyboard plugin tells the page when the keyboard opens and closes, but
    // not when an open one changes height (letters to emoji, the suggestion
    // strip): Android runs no animation for that. The message box then stayed
    // behind the taller keyboard. The page listens in src/lib/keyboardResize.ts.
    private void reportKeyboardResize(WindowInsetsCompat insets, float density) {
        boolean open = insets.isVisible(WindowInsetsCompat.Type.ime());
        int px = open ? insets.getInsets(WindowInsetsCompat.Type.ime()).bottom : 0;
        int before = openKeyboardPx;
        openKeyboardPx = px;
        if (before == 0 || px == 0 || px == before || density <= 0) return;
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('credence-keyboard-resize',{detail:" + Math.round(px / density) + "}));",
            null
        );
    }

    // Behind the phone's navigation bar (the page now ends above it): white,
    // with dark buttons / gesture line on it.
    private void setUpNavBarStrip() {
        try {
            View parent = (View) webView.getParent();
            if (parent != null) parent.setBackgroundColor(Color.WHITE);
            getWindow().getDecorView().setBackgroundColor(Color.WHITE);
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView()).setAppearanceLightNavigationBars(true);
        } catch (Exception ignored) {
            // cosmetic only
        }
    }

    private String permissionFor(String resource) {
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
        return null;
    }

    private void handleMediaRequest(PermissionRequest request) {
        if (pendingMediaRequest != null) pendingMediaRequest.deny();
        pendingMediaRequest = request;
        java.util.List<String> missing = new java.util.ArrayList<>();
        for (String resource : request.getResources()) {
            String perm = permissionFor(resource);
            if (perm != null && ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                missing.add(perm);
            }
        }
        if (missing.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            answerMediaRequest();
        } else {
            mediaPermissionLauncher.launch(missing.toArray(new String[0]));
        }
    }

    // Grants the page the resources whose Android permission is now held;
    // denies the request only when none of them are.
    private void answerMediaRequest() {
        PermissionRequest request = pendingMediaRequest;
        pendingMediaRequest = null;
        if (request == null) return;
        java.util.List<String> granted = new java.util.ArrayList<>();
        for (String resource : request.getResources()) {
            String perm = permissionFor(resource);
            if (perm == null || ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED) {
                granted.add(resource);
            }
        }
        if (granted.isEmpty()) request.deny();
        else request.grant(granted.toArray(new String[0]));
    }

    private void showOfflinePage(WebView view) {
        cover.remove();
        String url = "file:///android_asset/offline.html";
        if (appServerUrl != null) {
            url += "?url=" + Uri.encode(appServerUrl);
        }
        view.loadUrl(url);
    }
}
