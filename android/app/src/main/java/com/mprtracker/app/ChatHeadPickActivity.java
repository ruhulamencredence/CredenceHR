package com.mprtracker.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebChromeClient;

// Picks a photo / file for a chat open in a chat head (ChatHeadService): a
// service can't wait for a picker's answer itself, so this see-through screen
// opens the phone's picker and hands the choice back.
public class ChatHeadPickActivity extends Activity {

    interface Result {
        void done(Uri[] uris);
    }

    private static Intent pending;
    private static Result result;
    private static final int REQ = 7;

    static void pick(Context c, Intent picker, Result r) {
        pending = picker;
        result = r;
        try {
            c.startActivity(new Intent(c, ChatHeadPickActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            finishWith(null);
        }
    }

    private static void finishWith(Uri[] uris) {
        Result r = result;
        result = null;
        pending = null;
        if (r != null) r.done(uris);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (pending == null) {
            finishWith(null);
            finish();
            return;
        }
        try {
            startActivityForResult(pending, REQ);
        } catch (Exception e) {
            finishWith(null);
            finish();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        finishWith(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
        finish();
    }
}
