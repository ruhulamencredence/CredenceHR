package com.mprtracker.app;

import android.app.Activity;
import android.app.ActivityOptions;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.window.SplashScreen;
import java.util.List;
import java.util.UUID;

// "Credence Chat" in the phone's Share list (Gallery, File Manager, a browser…):
// photos, videos, any file, or a text / link, to send in a chat. A door like
// MainActivity: it shows nothing, hands what was shared to the app itself
// (AppActivity -> ShareInbox -> ShareInPlugin -> src/lib/shareIn.ts), opens
// Chat, and closes.
//
// Off until the page turns it on (ShareInPlugin.setEnabled) for an account with
// Module Access -> "Chat: share from phone"; while it is off Android does not
// list it, and nobody can start it.
public class ShareToChat extends Activity {

    private static final String ACTION_SHARE = "com.mprtracker.app.SHARE";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent src = getIntent();
        if (src != null && savedInstanceState == null) {
            try {
                open(src);
            } catch (Exception ignored) {
                // a broken Share from another app: nothing opens
            }
        }
        finish();
        overridePendingTransition(0, 0);
    }

    private void open(Intent src) {
        List<Uri> uris = ShareInbox.urisOf(this, src);
        String text = ShareInbox.textOf(src);
        if (uris.isEmpty() && text.isEmpty()) return;
        Intent open = new Intent(ACTION_SHARE);
        open.setClass(this, AppActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        open.putExtra(MainActivity.EXTRA_LAUNCH, "chat");
        open.putExtra(ShareInbox.EXTRA_SHARE_ID, UUID.randomUUID().toString());
        open.putExtra(ShareInbox.EXTRA_TEXT, text);
        open.putExtra(ShareInbox.EXTRA_TOTAL, uris.size());
        ClipData clip = null;
        for (int i = 0; i < uris.size() && i < ShareInbox.MAX_FILES; i++) {
            if (clip == null) clip = ClipData.newRawUri("", uris.get(i));
            else clip.addItem(new ClipData.Item(uris.get(i)));
        }
        if (clip != null) {
            // The right to read these files is passed on with them: this door
            // closes at once, and its own right ends with it.
            open.setClipData(clip);
            open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        Bundle options = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // As with the Chat icon: no CredenceHR logo on the opening screen.
            options = ActivityOptions.makeBasic().setSplashScreenStyle(SplashScreen.SPLASH_SCREEN_STYLE_SOLID_COLOR).toBundle();
        }
        try {
            startActivity(open, options);
        } catch (SecurityException e) {
            // An app that doesn't let its files be passed on. The app is still
            // opened, and says which files could not be read.
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(open, options);
        }
    }
}
