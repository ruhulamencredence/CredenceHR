package com.mprtracker.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// The page's handle on ChatNotify (src/lib/chatNotify.ts):
//  - setSession / clearSession: the sign-in the Reply / Mark read buttons use.
//  - clearRoom: the chat was opened in the app — its notification goes.
//  - openSoundSettings / soundInfo / resetSound: a sound of its own for one chat.
//  - takePendingRoom + the "chatOpen" event: a chat notification was tapped.
@CapacitorPlugin(name = "ChatNotify")
public class ChatNotifyPlugin extends Plugin {

    private static ChatNotifyPlugin instance;
    private static long pendingRoom = -1;

    @Override
    public void load() {
        instance = this;
    }

    // MainActivity, when it was opened from a chat notification.
    static void setPendingRoom(long roomId) {
        ChatNotifyPlugin p = instance;
        if (p != null && p.bridge != null && p.hasListeners("chatOpen")) {
            JSObject d = new JSObject();
            d.put("roomId", roomId);
            p.notifyListeners("chatOpen", d);
            pendingRoom = -1;
        } else {
            pendingRoom = roomId;
        }
    }

    @PluginMethod
    public void takePendingRoom(PluginCall call) {
        JSObject r = new JSObject();
        if (pendingRoom >= 0) r.put("roomId", pendingRoom);
        pendingRoom = -1;
        call.resolve(r);
    }

    @PluginMethod
    public void setSession(PluginCall call) {
        String token = call.getString("token");
        String baseUrl = call.getString("baseUrl");
        if (token == null || baseUrl == null) {
            call.reject("token and baseUrl are required");
            return;
        }
        ChatNotify.setSession(getContext(), token, baseUrl);
        ChatNotify.ensureDefaultChannel(getContext());
        call.resolve();
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        ChatNotify.clearSession(getContext());
        call.resolve();
    }

    @PluginMethod
    public void clearRoom(PluginCall call) {
        Long roomId = call.getLong("roomId");
        if (roomId != null) ChatNotify.clearRoom(getContext(), roomId);
        call.resolve();
    }

    @PluginMethod
    public void soundInfo(PluginCall call) {
        Long roomId = call.getLong("roomId");
        JSObject r = new JSObject();
        r.put("supported", android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O);
        r.put("custom", roomId != null && ChatNotify.hasOwnSound(getContext(), roomId));
        call.resolve(r);
    }

    @PluginMethod
    public void openSoundSettings(PluginCall call) {
        Long roomId = call.getLong("roomId");
        if (roomId == null) {
            call.reject("roomId is required");
            return;
        }
        boolean ok;
        try {
            ok = ChatNotify.openSoundSettings(getContext(), roomId, call.getString("title"));
        } catch (Exception e) {
            ok = false;
        }
        JSObject r = new JSObject();
        r.put("opened", ok);
        call.resolve(r);
    }

    @PluginMethod
    public void resetSound(PluginCall call) {
        Long roomId = call.getLong("roomId");
        if (roomId != null) ChatNotify.resetSound(getContext(), roomId);
        call.resolve();
    }

    // "Chat: bubbles": whether this phone lets the app show bubbles (Android 11+).
    @PluginMethod
    public void bubbleInfo(PluginCall call) {
        JSObject r = new JSObject();
        int pref = ChatNotify.bubblePreference(getContext());
        r.put("supported", pref >= 0);
        r.put("preference", pref);
        // Our own chat heads over other apps (ChatHeadService): Android 8+,
        // with "Display over other apps" allowed for this app.
        r.put("overlaySupported", android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O);
        r.put("overlayAllowed", ChatHeadService.canShow(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        boolean ok;
        try {
            ok = ChatNotify.openOverlaySettings(getContext());
        } catch (Exception e) {
            ok = false;
        }
        JSObject r = new JSObject();
        r.put("opened", ok);
        call.resolve(r);
    }

    @PluginMethod
    public void openBubbleSettings(PluginCall call) {
        boolean ok;
        try {
            ok = ChatNotify.openBubbleSettings(getContext());
        } catch (Exception e) {
            ok = false;
        }
        JSObject r = new JSObject();
        r.put("opened", ok);
        call.resolve(r);
    }
}
