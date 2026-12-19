package com.mprtracker.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

// Accept on the incoming-call notification / call screen while the phone is
// locked. A notification button that opens an activity makes Android ask to
// unlock first, unless that activity may show over the lock screen. This
// one may (AndroidManifest: showWhenLocked), so it opens straight away and
// hands the call to the app (MainActivity.handleCallIntent), which then
// shows only the call over the lock screen, like WhatsApp. Nothing on screen.
public class CallAnswerActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent i = new Intent(getIntent());
        i.setClass(this, MainActivity.class);
        try {
            startActivity(i);
        } catch (Exception ignored) {
            // nothing to hand over to
        }
        finish();
        overridePendingTransition(0, 0);
    }
}
