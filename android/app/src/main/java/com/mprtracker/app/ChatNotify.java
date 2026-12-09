package com.mprtracker.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.app.RemoteInput;
import androidx.core.content.LocusIdCompat;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import java.util.Collections;
import java.util.Map;

// Chat notifications the app draws itself, like WhatsApp: one notification per
// chat (new messages are added to it as a conversation), all chats grouped under
// one summary, a Reply box and a Mark read button (ChatActionReceiver), and a
// sound of its own per chat (an Android notification channel per chat, chosen in
// the phone's own settings — openSoundSettings).
//
// Only for a phone that registered with native:true (src/lib/pushNotifications.ts)
// and an account with "Chat: notification options" switched on; the server then
// sends a data-only "chat_message" push (PushNotificationService.ts). Everyone
// else keeps the plain notification Android shows by itself.
//
// Bubbles (Android 11+): an account with "Chat: bubbles" gets bubble:"1" in the
// push; the chat's notification then carries a bubble (a conversation shortcut +
// BubbleMetadata), so it can float as a round head over other apps, like
// Messenger. Tapping it opens ChatBubbleActivity on that chat; dragging it to ✕
// closes it. The phone decides whether bubbles are allowed (its notification
// settings — openBubbleSettings).
final class ChatNotify {

    static final String CHANNEL_DEFAULT = "chat_messages";
    static final String GROUP_KEY = "credence_chat";
    static final String KEY_REPLY = "chat_reply";
    static final String EXTRA_ROOM_ID = "chatRoomId";
    static final String EXTRA_MESSAGE_ID = "chatMessageId";
    static final String ACTION_REPLY = "com.mprtracker.app.CHAT_REPLY";
    static final String ACTION_READ = "com.mprtracker.app.CHAT_READ";

    // Notification ids: one per chat, and the group summary. Far from the call
    // notifications' ids (IncomingCall / CallService).
    private static final int ID_BASE = 0x43480000;
    static final int SUMMARY_ID = ID_BASE - 1;

    private static final String PREFS = "credence_chat";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_BASE = "base_url";

    private ChatNotify() {}

    static int idFor(long roomId) {
        return ID_BASE + (int) (roomId & 0xFFFFF);
    }

    static String roomChannelId(long roomId) {
        return "chat_room_" + roomId;
    }

    // ---- The sign-in the buttons use (kept apart from tracking's, which is
    // cleared when tracking stops). Set at sign-in / app start, cleared at
    // sign-out (ChatNotifyPlugin).
    static void setSession(Context c, String token, String baseUrl) {
        prefs(c).edit().putString(KEY_TOKEN, token).putString(KEY_BASE, baseUrl).apply();
    }

    static void clearSession(Context c) {
        prefs(c).edit().clear().apply();
        cancelAll(c);
        // The chats' bubble shortcuts go with the sign-in.
        try {
            ShortcutManagerCompat.removeAllDynamicShortcuts(c);
        } catch (Exception ignored) {
            // none to remove
        }
    }

    static String token(Context c) {
        return prefs(c).getString(KEY_TOKEN, null);
    }

    static String baseUrl(Context c) {
        return prefs(c).getString(KEY_BASE, null);
    }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ---- Channels
    static void ensureDefaultChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(CHANNEL_DEFAULT) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_DEFAULT, "Chat messages", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("New messages in Chat");
        nm.createNotificationChannel(ch);
    }

    // A chat with its own sound uses its own channel; every other chat the default one.
    static String channelFor(Context c, long roomId) {
        ensureDefaultChannel(c);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null && nm.getNotificationChannel(roomChannelId(roomId)) != null) return roomChannelId(roomId);
        }
        return CHANNEL_DEFAULT;
    }

    // Makes this chat's own channel (named after the chat) and opens its page in
    // the phone's settings, where the person picks the sound / vibration.
    // Returns false where Android has no channels (Android 7).
    static boolean openSoundSettings(Context c, long roomId, String title) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return false;
        String id = roomChannelId(roomId);
        String name = "Chat: " + (title == null || title.trim().isEmpty() ? "chat " + roomId : title.trim());
        NotificationChannel ch = nm.getNotificationChannel(id);
        if (ch == null) {
            ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Messages in this chat");
            nm.createNotificationChannel(ch);
        } else if (!name.contentEquals(ch.getName())) {
            ch.setName(name);
            nm.createNotificationChannel(ch); // renames; keeps the sound the person chose
        }
        Intent i = new Intent(android.provider.Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, c.getPackageName())
            .putExtra(android.provider.Settings.EXTRA_CHANNEL_ID, id)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        c.startActivity(i);
        return true;
    }

    static boolean hasOwnSound(Context c, long roomId) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        return nm != null && nm.getNotificationChannel(roomChannelId(roomId)) != null;
    }

    // Back to the default chat sound: the chat's own channel goes.
    static void resetSound(Context c, long roomId) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm != null) nm.deleteNotificationChannel(roomChannelId(roomId));
    }

    // ---- Showing a message
    static void show(Context c, Map<String, String> data) {
        long roomId;
        try {
            roomId = Long.parseLong(data.get("roomId"));
        } catch (Exception e) {
            return;
        }
        // On screen: the page shows the message itself (Socket.IO), as before.
        if (MainActivity.isOnScreen()) return;
        String messageId = nz(data.get("messageId"));
        boolean group = "1".equals(data.get("isGroup"));
        String roomTitle = nz(data.get("roomTitle"));
        String sender = nz(data.get("sender"));
        String text = data.get("text");
        if (text == null || text.isEmpty()) text = nz(data.get("body"));
        if (sender.isEmpty()) sender = nz(data.get("title"));

        Person who = new Person.Builder().setName(sender.isEmpty() ? "Someone" : sender).setKey("u" + nz(data.get("senderId"))).build();
        NotificationCompat.MessagingStyle style = existingStyle(c, roomId);
        if (style == null) style = new NotificationCompat.MessagingStyle(me());
        if (group) {
            style.setConversationTitle(roomTitle.isEmpty() ? "Group" : roomTitle);
            style.setGroupConversation(true);
        }
        style.addMessage(text, System.currentTimeMillis(), who);
        String chatName = roomTitle.isEmpty() ? sender : roomTitle;
        boolean bubble = "1".equals(data.get("bubble")) && prepareBubble(c, roomId, chatName.isEmpty() ? "Chat" : chatName, group);
        post(c, roomId, messageId, style, chatName, false, bubble);
    }

    // After Reply: the person's own line is added to the conversation, quietly.
    // failed: it did not go — said so in the same place.
    static void addOwnReply(Context c, long roomId, String messageId, CharSequence text, boolean failed) {
        NotificationCompat.MessagingStyle style = existingStyle(c, roomId);
        if (style == null) style = new NotificationCompat.MessagingStyle(me());
        CharSequence line = failed ? "Not sent — open the app to try again: " + text : text;
        style.addMessage(line, System.currentTimeMillis(), (Person) null);
        CharSequence title = style.getConversationTitle();
        post(c, roomId, messageId, style, title == null ? "Chat" : title.toString(), true, hadBubble(c, roomId));
    }

    // The same conversation again, quietly (the reply box was sent empty).
    static void repost(Context c, long roomId, String messageId) {
        NotificationCompat.MessagingStyle style = existingStyle(c, roomId);
        if (style == null) return;
        CharSequence title = style.getConversationTitle();
        post(c, roomId, messageId, style, title == null ? "Chat" : title.toString(), true, hadBubble(c, roomId));
    }

    private static Person me() {
        return new Person.Builder().setName("You").setKey("me").build();
    }

    private static void post(Context c, long roomId, String messageId, NotificationCompat.MessagingStyle style, String title, boolean quiet, boolean bubble) {
        NotificationManagerCompat nmc = NotificationManagerCompat.from(c);
        if (!nmc.areNotificationsEnabled()) return;
        int id = idFor(roomId);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        // RemoteInput fills the reply into the intent, so this one must be mutable (Android 12+).
        int mutable = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);

        Intent open = new Intent(c, MainActivity.class)
            .setAction("com.mprtracker.app.CHAT_OPEN_" + roomId)
            .putExtra(EXTRA_ROOM_ID, roomId)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(c, id, open, flags);

        Intent reply = new Intent(c, ChatActionReceiver.class)
            .setAction(ACTION_REPLY)
            .putExtra(EXTRA_ROOM_ID, roomId)
            .putExtra(EXTRA_MESSAGE_ID, messageId);
        PendingIntent replyPi = PendingIntent.getBroadcast(c, id, reply, mutable);
        RemoteInput input = new RemoteInput.Builder(KEY_REPLY).setLabel("Reply").build();
        NotificationCompat.Action replyAction = new NotificationCompat.Action.Builder(android.R.drawable.ic_menu_send, "Reply", replyPi)
            .addRemoteInput(input)
            .setAllowGeneratedReplies(true)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .build();

        Intent read = new Intent(c, ChatActionReceiver.class)
            .setAction(ACTION_READ)
            .putExtra(EXTRA_ROOM_ID, roomId)
            .putExtra(EXTRA_MESSAGE_ID, messageId);
        PendingIntent readPi = PendingIntent.getBroadcast(c, id + 0x100000, read, flags);
        NotificationCompat.Action readAction = new NotificationCompat.Action.Builder(android.R.drawable.ic_menu_view, "Mark read", readPi)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
            .setShowsUserInterface(false)
            .build();

        String channel = channelFor(c, roomId);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, channel)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(title)
            .setStyle(style)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setGroup(GROUP_KEY)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setOnlyAlertOnce(quiet)
            .setSilent(quiet)
            .addAction(replyAction)
            .addAction(readAction);
        if (bubble) {
            // The bubble: a conversation (its shortcut) and what tapping the head opens.
            Intent bi = new Intent(c, ChatBubbleActivity.class)
                .setAction("com.mprtracker.app.CHAT_BUBBLE_" + roomId)
                .putExtra(ChatBubbleActivity.EXTRA_ROOM, roomId);
            int bubbleFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent bubblePi = PendingIntent.getActivity(c, id + 0x200000, bi, bubbleFlags);
            NotificationCompat.BubbleMetadata meta = new NotificationCompat.BubbleMetadata.Builder(bubblePi, avatarIcon(title))
                .setDesiredHeight(640)
                .setAutoExpandBubble(false)
                .setSuppressNotification(false)
                .build();
            b.setShortcutId(shortcutId(roomId))
                .setLocusId(new LocusIdCompat(shortcutId(roomId)))
                .setBubbleMetadata(meta);
        }
        Notification n = b.build();
        try {
            nmc.notify(id, n);
            postSummary(c, channel);
        } catch (SecurityException ignored) {
            // Notification permission taken away (Android 13+) — nothing to show.
        }
    }

    // ---- Bubbles
    static String shortcutId(long roomId) {
        return "chat_" + roomId;
    }

    // The long-lived conversation shortcut a bubble needs (Android 11+). Returns
    // false where bubbles can't be shown (older Android), so the plain
    // notification goes out as before.
    private static boolean prepareBubble(Context c, long roomId, String name, boolean group) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false;
        try {
            Intent open = new Intent(c, MainActivity.class)
                .setAction(Intent.ACTION_VIEW)
                .putExtra(EXTRA_ROOM_ID, roomId);
            ShortcutInfoCompat.Builder sb = new ShortcutInfoCompat.Builder(c, shortcutId(roomId))
                .setShortLabel(name)
                .setLongLived(true)
                .setIcon(avatarIcon(name))
                .setIntent(open)
                .setLocusId(new LocusIdCompat(shortcutId(roomId)))
                .setCategories(Collections.singleton("com.mprtracker.app.category.CHAT"));
            if (!group) sb.setPerson(new Person.Builder().setName(name).setKey("room" + roomId).build());
            ShortcutManagerCompat.pushDynamicShortcut(c, sb.build());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    // Was this chat's notification a bubble (a reply keeps it one)?
    private static boolean hadBubble(Context c, long roomId) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false;
        StatusBarNotification sbn = active(c, idFor(roomId));
        return sbn != null && sbn.getNotification().getBubbleMetadata() != null;
    }

    // The round head: the chat's initials on the app's purple.
    private static IconCompat avatarIcon(String name) {
        int size = 192;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bmp);
        Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
        bg.setColor(0xFF7C3AED);
        cv.drawCircle(size / 2f, size / 2f, size / 2f, bg);
        Paint tp = new Paint(Paint.ANTI_ALIAS_FLAG);
        tp.setColor(0xFFFFFFFF);
        tp.setTextSize(size * 0.38f);
        tp.setFakeBoldText(true);
        tp.setTextAlign(Paint.Align.CENTER);
        String ini = initials(name);
        float y = size / 2f - (tp.descent() + tp.ascent()) / 2f;
        cv.drawText(ini, size / 2f, y, tp);
        return IconCompat.createWithAdaptiveBitmap(bmp);
    }

    private static String initials(String name) {
        StringBuilder sb = new StringBuilder();
        for (String w : (name == null ? "" : name.trim()).split("\\s+")) {
            if (!w.isEmpty() && sb.length() < 2) sb.appendCodePoint(Character.toUpperCase(w.codePointAt(0)));
        }
        return sb.length() == 0 ? "C" : sb.toString();
    }

    // The phone's page where bubbles are allowed for this app (Android 11+).
    static boolean openBubbleSettings(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false;
        Intent i = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, c.getPackageName())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        c.startActivity(i);
        return true;
    }

    // Whether this app may show bubbles: 0 none, 1 all, 2 selected chats (Android 12+), -1 not on this Android.
    static int bubblePreference(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return -1;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return -1;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return nm.getBubblePreference();
        return nm.areBubblesAllowed() ? 1 : 0;
    }

    // The group header that holds every chat's notification together.
    private static void postSummary(Context c, String channel) {
        Notification s = new NotificationCompat.Builder(c, channel)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Chat")
            .setStyle(new NotificationCompat.InboxStyle().setSummaryText("New messages"))
            .setGroup(GROUP_KEY)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .setSilent(true)
            .build();
        try {
            NotificationManagerCompat.from(c).notify(SUMMARY_ID, s);
        } catch (SecurityException ignored) {
            // see above
        }
    }

    // The conversation already on screen for this chat, so a new message is added to it.
    private static NotificationCompat.MessagingStyle existingStyle(Context c, long roomId) {
        StatusBarNotification sbn = active(c, idFor(roomId));
        if (sbn == null) return null;
        return NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(sbn.getNotification());
    }

    private static StatusBarNotification active(Context c, int id) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return null;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return null;
        try {
            for (StatusBarNotification s : nm.getActiveNotifications()) if (s.getId() == id) return s;
        } catch (Exception ignored) {
            // not available — the message starts a fresh conversation
        }
        return null;
    }

    // The chat was opened or marked read: its notification goes, and the
    // summary with it once no chat is left.
    static void clearRoom(Context c, long roomId) {
        NotificationManagerCompat.from(c).cancel(idFor(roomId));
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        try {
            boolean any = false;
            for (StatusBarNotification s : nm.getActiveNotifications()) {
                if (s.getId() != SUMMARY_ID && s.getId() != idFor(roomId) && GROUP_KEY.equals(s.getNotification().getGroup())) any = true;
            }
            if (!any) nm.cancel(SUMMARY_ID);
        } catch (Exception ignored) {
            // leave the summary; tapping it opens the app
        }
    }

    static void cancelAll(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        try {
            for (StatusBarNotification s : nm.getActiveNotifications()) {
                if (GROUP_KEY.equals(s.getNotification().getGroup())) nm.cancel(s.getId());
            }
        } catch (Exception ignored) {
            // nothing to clear
        }
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }
}
