package com.mprtracker.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

// Sharing this phone's screen in a chat call (src/lib/phoneScreen.ts). The
// WebView has no screen capture of its own (getDisplayMedia), so
// ScreenShareService captures it and hands it to the page over a connection
// inside the phone; the page then sends it in the call as it does the camera.
//
//   start { with }   Android asks first, every time -> { sdp } (an offer)
//   answer { sdp }   the page's answer
//   stop             and the "stopped" event when it ended on the phone's side
@CapacitorPlugin(name = "ScreenShare")
public class ScreenSharePlugin extends Plugin {

    private static ScreenSharePlugin instance;
    // Android's question is on screen: leaving the app for it is not "Home".
    private static volatile boolean asking = false;

    static boolean asking() {
        return asking;
    }

    static boolean busy() {
        return asking || ScreenShareService.active();
    }

    @Override
    public void load() {
        instance = this;
        // The page started again (reload): whatever it was sharing is over.
        ScreenShareService.stop();
    }

    @PluginMethod
    public void start(PluginCall call) {
        MediaProjectionManager m = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (m == null) {
            call.reject("Screen sharing is not available on this phone.");
            return;
        }
        asking = true;
        AppActivity.refreshFloat();
        try {
            startActivityForResult(call, m.createScreenCaptureIntent(), "picked");
        } catch (Exception e) {
            asking = false;
            AppActivity.refreshFloat();
            call.reject("Screen sharing is not available on this phone.");
        }
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        asking = false;
        AppActivity.refreshFloat();
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            call.reject("Cancelled", "CANCELLED");
            return;
        }
        ScreenShareService.start(getContext(), result.getResultCode(), data, call.getString("with", ""), new ScreenShareService.Offer() {
            @Override
            public void ready(String sdp) {
                JSObject r = new JSObject();
                r.put("sdp", sdp);
                call.resolve(r);
            }

            @Override
            public void failed(String why) {
                call.reject(why);
            }
        });
    }

    @PluginMethod
    public void answer(PluginCall call) {
        ScreenShareService.answer(call.getString("sdp", ""));
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        ScreenShareService.stop();
        call.resolve();
    }

    static void stopped() {
        ScreenSharePlugin p = instance;
        if (p != null) p.notifyListeners("stopped", new JSObject());
    }
}
