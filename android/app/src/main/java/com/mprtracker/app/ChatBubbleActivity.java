package com.mprtracker.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.content.ContextCompat;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.List;

// What a chat bubble shows when tapped (Android 11+, "Chat: bubbles" —
// ChatNotify.bubble): the chat page of the same server the app opens
// (/chat?room=<id>&bubble=1, ChatStandalone.tsx), floating over whatever app is
// on screen, like Messenger. It is a plain WebView of the same app, so it shares
// the app's sign-in (the page's own storage); nothing is passed to it but the
// chat's number. Links to other sites open in the phone's browser.
public class ChatBubbleActivity extends Activity {

    static final String EXTRA_ROOM = "bubbleRoomId";
    private static final int REQ_FILE = 41;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String host;
    private final AtomicBoolean pageIsOurs = new AtomicBoolean(false);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String base = ChatNotify.baseUrl(this);
        long roomId = getIntent().getLongExtra(EXTRA_ROOM, -1);
        if (base == null || base.isEmpty()) {
            // Signed out since the bubble was made: open the app instead.
            startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            finish();
            return;
        }
        host = Uri.parse(base).getHost();
        // The notification is left alone: the bubble lives on it (Android hides
        // it from the shade itself while the bubble is open).

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        // Download of a chat file: the page hands it over and the phone's
        // Save / Share sheet opens (ChatShare) — a web download does nothing in
        // this WebView. Only our own server's page is honoured.
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public boolean saveFile(String name, String mime, String base64) {
                if (!pageIsOurs.get()) return false;
                Intent share = ChatShare.prepare(ChatBubbleActivity.this, name, mime, base64);
                if (share == null) return false;
                runOnUiThread(() -> {
                    try {
                        startActivity(share);
                    } catch (ActivityNotFoundException ignored) {
                        // nothing can take it
                    }
                });
                return true;
            }
        }, "ChatHeadBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                pageIsOurs.set(host != null && url != null && host.equalsIgnoreCase(Uri.parse(url).getHost()));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (host != null && host.equalsIgnoreCase(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (ActivityNotFoundException ignored) {
                    // nothing can open it
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            // Voice messages: the microphone the app already has permission for.
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                List<String> ok = new ArrayList<>();
                for (String r : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && granted(Manifest.permission.RECORD_AUDIO)) ok.add(r);
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && granted(Manifest.permission.CAMERA)) ok.add(r);
                }
                if (ok.isEmpty()) request.deny();
                else request.grant(ok.toArray(new String[0]));
            }

            // Attach a photo / file.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), REQ_FILE);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        setContentView(web);
        String url = base.replaceAll("/+$", "") + "/chat?bubble=1" + (roomId >= 0 ? "&room=" + roomId : "");
        web.loadUrl(url);
    }

    private boolean granted(String p) {
        return ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE || fileCallback == null) return;
        fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
        fileCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
