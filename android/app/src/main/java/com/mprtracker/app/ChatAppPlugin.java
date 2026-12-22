package com.mprtracker.app;

import android.app.ActivityManager;
import android.app.Activity;
import android.content.ComponentName;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// The "Credence Chat" home-screen icon (AndroidManifest .ChatLauncher), for
// the page (src/lib/chatApp.ts):
//  - setIcon: show / hide that icon — on only for an account that may use Chat.
//  - takeLaunch + the "launch" event: which icon opened the app ("chat" or
//    "hr"), so the page opens Chat only, or goes back to the full app.
//  - coverDone: the screen for the tapped icon is drawn — LaunchCover may go.
//  - setTaskLook: the name and icon Recent apps shows for the app — "Credence
//    Chat" and the Chat icon while only Chat is open, "CredenceHR" otherwise.
@CapacitorPlugin(name = "ChatApp")
public class ChatAppPlugin extends Plugin {

    private static ChatAppPlugin instance;
    private static String pendingLaunch = null;
    // Chat only is open in the page (it says so in setTaskLook).
    private static volatile boolean chatOnly = false;

    @Override
    public void load() {
        instance = this;
        chatOnly = false;
    }

    // The app's screen is gone (the process may live on): no page to switch.
    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    static ComponentName chatIcon(android.content.Context c) {
        return new ComponentName(c.getPackageName(), AppActivity.class.getPackage().getName() + ".ChatLauncher");
    }

    // Whether this icon makes the running page change screen. Not when nobody
    // is signed in (the page isn't listening): the sign-in page stays.
    static boolean willSwitch(boolean chat) {
        ChatAppPlugin p = instance;
        return p != null && p.hasListeners("launch") && chat != chatOnly;
    }

    // AppActivity, when a home-screen icon opened it.
    static void setLaunch(String mode) {
        ChatAppPlugin p = instance;
        if (p != null && p.bridge != null && p.hasListeners("launch")) {
            JSObject d = new JSObject();
            d.put("mode", mode);
            p.notifyListeners("launch", d);
            pendingLaunch = null;
        } else {
            pendingLaunch = mode;
        }
    }

    @PluginMethod
    public void takeLaunch(PluginCall call) {
        JSObject r = new JSObject();
        if (pendingLaunch != null) r.put("mode", pendingLaunch);
        pendingLaunch = null;
        call.resolve(r);
    }

    @PluginMethod
    public void coverDone(PluginCall call) {
        final String mode = "chat".equals(call.getString("mode")) ? "chat" : "hr";
        final Activity a = getActivity();
        if (a instanceof AppActivity) a.runOnUiThread(() -> ((AppActivity) a).coverDone(mode));
        call.resolve();
    }

    @PluginMethod
    public void setTaskLook(PluginCall call) {
        final boolean chat = Boolean.TRUE.equals(call.getBoolean("chat", false));
        chatOnly = chat;
        final Activity a = getActivity();
        if (a == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) { call.resolve(); return; }
        a.runOnUiThread(() -> {
            try {
                String label = a.getString(chat ? R.string.chat_app_name : R.string.title_activity_main);
                Bitmap icon = null;
                // Adaptive (XML) launcher icons can't be decoded as a bitmap: draw it.
                Drawable d = a.getResources().getDrawable(chat ? R.mipmap.ic_launcher_chat : R.mipmap.ic_launcher, a.getTheme());
                if (d != null) {
                    int size = Math.round(48 * a.getResources().getDisplayMetrics().density);
                    icon = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
                    Canvas cv = new Canvas(icon);
                    d.setBounds(0, 0, size, size);
                    d.draw(cv);
                }
                a.setTaskDescription(new ActivityManager.TaskDescription(label, icon));
            } catch (Exception ignored) {}
            call.resolve();
        });
    }

    @PluginMethod
    public void setIcon(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        PackageManager pm = getContext().getPackageManager();
        ComponentName c = chatIcon(getContext());
        int want = on ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
        JSObject r = new JSObject();
        try {
            if (pm.getComponentEnabledSetting(c) != want) {
                pm.setComponentEnabledSetting(c, want, PackageManager.DONT_KILL_APP);
                r.put("changed", true);
            } else {
                r.put("changed", false);
            }
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Could not change the Chat icon", e);
        }
    }
}
