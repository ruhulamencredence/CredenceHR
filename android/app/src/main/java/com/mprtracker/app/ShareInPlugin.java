package com.mprtracker.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.RandomAccessFile;

// Share from the phone into Credence Chat, for the page (src/lib/shareIn.ts):
//  - setEnabled: "Credence Chat" in the phone's Share list (ShareToChat) on or
//    off — on only for an account with "Chat: share from phone".
//  - get + the "share" event: what was shared (ShareInbox), first with
//    ready:false while the files are being copied, then with ready:true.
//  - read: a piece of one of its files, as base64.
//  - clear: sent or cancelled — the copies go.
@CapacitorPlugin(name = "ShareIn")
public class ShareInPlugin extends Plugin {

    private static final int MAX_PIECE = 1536 * 1024;
    private static ShareInPlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    private static ComponentName door(Context c) {
        return new ComponentName(c.getPackageName(), ShareToChat.class.getName());
    }

    static boolean isEnabled(Context c) {
        return c.getPackageManager().getComponentEnabledSetting(door(c)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
    }

    static void changed() {
        ShareInPlugin p = instance;
        if (p != null) p.notifyListeners("share", new JSObject());
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        try {
            if (isEnabled(getContext()) != on) {
                getContext().getPackageManager().setComponentEnabledSetting(
                    door(getContext()),
                    on ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                    PackageManager.DONT_KILL_APP
                );
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not change the Share list", e);
        }
    }

    @PluginMethod
    public void get(PluginCall call) {
        JSObject r = new JSObject();
        JSObject s = ShareInbox.get(getContext());
        if (s != null) r.put("share", s);
        call.resolve(r);
    }

    @PluginMethod
    public void read(PluginCall call) {
        File f = ShareInbox.file(getContext(), call.getString("id"), call.getInt("index", -1));
        long offset = call.getLong("offset", 0L);
        if (f == null || offset < 0) {
            call.reject("That file is not here any more");
            return;
        }
        try (RandomAccessFile in = new RandomAccessFile(f, "r")) {
            int want = (int) Math.max(0, Math.min(MAX_PIECE, in.length() - offset));
            byte[] piece = new byte[want];
            in.seek(offset);
            in.readFully(piece);
            JSObject r = new JSObject();
            r.put("data", Base64.encodeToString(piece, Base64.NO_WRAP));
            r.put("bytes", want);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Could not read the file", e);
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        ShareInbox.clear(getContext(), call.getString("id"));
        call.resolve();
    }
}
