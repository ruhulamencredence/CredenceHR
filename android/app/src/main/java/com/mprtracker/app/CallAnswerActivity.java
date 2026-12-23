package com.mprtracker.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

// Accept on the incoming-call notification / call screen while the phone is
// locked. A notification button that opens an activity makes Android ask to
// unlock first, unless that activity may show over the lock screen. This
// one may (AndroidManifest: showWhenLocked), so it opens straight away and
// hands the call to the app (AppActivity.handleCallIntent), which then
// shows only the call over the lock screen, like WhatsApp. Nothing on screen.
public class CallAnswerActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Accept on a one-to-one call: the phone's own call engine answers it,
        // without opening the app (NativeCallActivity). Else the app answers.
        Intent in = getIntent();
        if ("accept".equals(in.getStringExtra(IncomingCall.EXTRA_CALL_ACTION)) && !in.getBooleanExtra(IncomingCall.EXTRA_GROUP, false)) {
            String callId = in.getStringExtra(IncomingCall.EXTRA_CALL_ID);
            Bundle d = IncomingCallService.current();
            if (d == null || callId == null || !callId.equals(d.getString("callId"))) {
                d = new Bundle();
                d.putString("callId", callId);
                d.putString("fromId", in.getStringExtra("fromId"));
                d.putString("fromName", in.getStringExtra("fromName"));
                d.putString("kind", in.getStringExtra("kind"));
                d.putString("people", in.getStringExtra("people"));
            }
            if (NativeCallActivity.answer(this, d)) {
                IncomingCall.cancel(this, callId);
                finish();
                overridePendingTransition(0, 0);
                return;
            }
        }
        Intent i = new Intent(getIntent());
        i.setClass(this, AppActivity.class);
        try {
            startActivity(i);
        } catch (Exception ignored) {
            // nothing to hand over to
        }
        finish();
        overridePendingTransition(0, 0);
    }
}
