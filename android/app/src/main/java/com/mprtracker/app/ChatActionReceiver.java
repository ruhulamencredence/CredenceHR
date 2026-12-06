package com.mprtracker.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import androidx.core.app.RemoteInput;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONObject;

// The buttons on a chat notification (ChatNotify):
//  - Reply: sends the typed line to the chat as a normal message
//    (POST /api/chat/rooms/:id/messages, with a client id so a retry is never a
//    second copy), marks the chat read up to the message replied to, and shows
//    the reply in the notification — or says it did not go.
//  - Mark read: POST /api/chat/rooms/:id/read up to that message; the
//    notification goes.
// Both use the account the app signed in with (ChatNotify.setSession); the
// server checks Chat access, membership and "only admins can send" as for any
// message. Runs off the main thread (goAsync), within Android's ~10 s window.
public class ChatActionReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        final Context c = context.getApplicationContext();
        final String action = intent.getAction();
        final long roomId = intent.getLongExtra(ChatNotify.EXTRA_ROOM_ID, -1);
        final String messageId = intent.getStringExtra(ChatNotify.EXTRA_MESSAGE_ID);
        if (roomId < 0) return;
        CharSequence typed = null;
        if (ChatNotify.ACTION_REPLY.equals(action)) {
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            if (results != null) typed = results.getCharSequence(ChatNotify.KEY_REPLY);
            if (typed == null || typed.toString().trim().isEmpty()) {
                // Nothing typed: just stop the spinner on the reply box.
                ChatNotify.repost(c, roomId, messageId);
                return;
            }
        } else if (ChatNotify.ACTION_READ.equals(action)) {
            // Gone at once; the server is told in the background.
            ChatNotify.clearRoom(c, roomId);
        } else {
            return;
        }
        final CharSequence text = typed;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                if (text != null) {
                    JSONObject body = new JSONObject();
                    body.put("content", text.toString().trim());
                    body.put("messageType", "text");
                    body.put("clientId", "n" + UUID.randomUUID().toString().replace("-", "").substring(0, 20));
                    boolean ok = post(c, "/api/chat/rooms/" + roomId + "/messages", body);
                    if (ok) markRead(c, roomId, messageId);
                    ChatNotify.addOwnReply(c, roomId, messageId, text.toString().trim(), !ok);
                } else {
                    markRead(c, roomId, messageId);
                }
            } catch (Exception e) {
                if (text != null) ChatNotify.addOwnReply(c, roomId, messageId, text.toString().trim(), true);
            } finally {
                pending.finish();
            }
        }, "chat-notify-action").start();
    }

    private static void markRead(Context c, long roomId, String messageId) throws Exception {
        long mid;
        try {
            mid = Long.parseLong(messageId);
        } catch (Exception e) {
            return;
        }
        JSONObject body = new JSONObject();
        body.put("messageId", mid);
        post(c, "/api/chat/rooms/" + roomId + "/read", body);
    }

    // true when the server took it (2xx). No sign-in kept: false.
    private static boolean post(Context c, String path, JSONObject body) {
        String token = ChatNotify.token(c);
        String base = ChatNotify.baseUrl(c);
        if (token == null || base == null) return false;
        HttpURLConnection conn = null;
        try {
            URL url = new URL(base.replaceAll("/+$", "") + path);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
