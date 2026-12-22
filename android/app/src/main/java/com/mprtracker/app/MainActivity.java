package com.mprtracker.app;

import android.app.Activity;
import android.app.ActivityOptions;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.window.SplashScreen;

// The launcher door. Both home-screen icons start here: "CredenceHR"
// (.MainActivity — the same name as before, so icons already on a home
// screen stay) and "Credence Chat" (ChatLauncher). It never shows
// anything: it opens the app itself (AppActivity) saying which icon was
// tapped, then closes.
//
// Why a door: when the app is already open, Android only brings it back if
// the tapped icon is the one that first opened it — the app is never told,
// so it stayed on Chat after a CredenceHR tap (or the other way round). This
// door is in no task of its own (taskAffinity "", no history, not in Recent
// apps), so Android starts it on every tap.
//
// Anything else that names this class (an older notification, the push
// plugin's "open the app") is passed on to AppActivity as it came.
public class MainActivity extends Activity {

    static final String EXTRA_LAUNCH = "com.mprtracker.app.LAUNCH";
    static final String EXTRA_PUSH_ID = "google.message_id";
    private static final String ACTION_SWITCH = "com.mprtracker.app.SWITCH";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent src = getIntent();
        // A tapped Firebase notification comes as a launcher intent too, with
        // the chat / alert it is about in its extras: that one is passed on.
        boolean fromIcon = src != null && Intent.ACTION_MAIN.equals(src.getAction()) && src.hasCategory(Intent.CATEGORY_LAUNCHER)
            && !src.hasExtra(EXTRA_PUSH_ID);
        Intent open;
        Bundle options = null;
        if (fromIcon) {
            // A fresh launcher intent for the app, not a copy of this door's
            // (that one carries the door's own "not in Recent apps" state).
            String cls = src.getComponent() != null ? src.getComponent().getClassName() : "";
            boolean chat = cls.endsWith(".ChatLauncher");
            if (ChatAppPlugin.willSwitch(chat)) {
                // The app is open on the other one. For a launcher intent
                // Android first shows a saved picture of the screen the app
                // was left on; for any other it shows the plain orange
                // opening colour, which LaunchCover then carries on.
                open = new Intent(ACTION_SWITCH);
                open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            } else {
                open = new Intent(Intent.ACTION_MAIN);
                open.addCategory(Intent.CATEGORY_LAUNCHER);
                open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                // Opened from closed into Chat: Android's opening screen
                // without the CredenceHR logo (plain orange); LaunchCover
                // puts the Chat logo on it.
                if (chat && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    options = ActivityOptions.makeBasic()
                        .setSplashScreenStyle(SplashScreen.SPLASH_SCREEN_STYLE_SOLID_COLOR)
                        .toBundle();
                }
            }
            open.setClass(this, AppActivity.class);
            open.putExtra(EXTRA_LAUNCH, chat ? "chat" : "hr");
        } else {
            open = src != null ? new Intent(src) : new Intent();
            open.setClass(this, AppActivity.class);
            open.removeExtra(EXTRA_LAUNCH);
            open.setFlags((open.getFlags() & ~(Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS | Intent.FLAG_ACTIVITY_NO_HISTORY)) | Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            startActivity(open, options);
        } catch (Exception ignored) {
            // nothing more we can do; the app simply doesn't open
        }
        finish();
        overridePendingTransition(0, 0);
    }
}
