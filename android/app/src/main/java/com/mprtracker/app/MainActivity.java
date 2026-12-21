package com.mprtracker.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

// The launcher door. Both home-screen icons start here: "CredenceHR"
// (.MainActivity — the same name as before, so icons already on a home
// screen stay) and "Credence Chat" (the .ChatLauncher alias). It never shows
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

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent src = getIntent();
        Intent open = new Intent(src);
        open.setClass(this, AppActivity.class);
        boolean fromIcon = src != null && Intent.ACTION_MAIN.equals(src.getAction()) && src.hasCategory(Intent.CATEGORY_LAUNCHER);
        if (fromIcon) {
            String cls = src.getComponent() != null ? src.getComponent().getClassName() : "";
            open.putExtra(EXTRA_LAUNCH, cls.endsWith(".ChatLauncher") ? "chat" : "hr");
        } else {
            open.removeExtra(EXTRA_LAUNCH);
        }
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(open);
        } catch (Exception ignored) {
            // nothing more we can do; the app simply doesn't open
        }
        finish();
        overridePendingTransition(0, 0);
    }
}
