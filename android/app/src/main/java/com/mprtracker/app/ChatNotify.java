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
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Shader;
import android.util.Log;
import android.util.LruCache;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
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
        ChatHeadService.stopAll(c);
        cancelAll(c);
        // The chats' bubble shortcuts and photos go with the sign-in.
        FACES.evictAll();
        File[] kept = new File(c.getCacheDir(), "chat_faces").listFiles();
        if (kept != null) for (File k : kept) k.delete();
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
        if (AppActivity.isOnScreen()) return;
        String messageId = nz(data.get("messageId"));
        boolean group = "1".equals(data.get("isGroup"));
        String roomTitle = nz(data.get("roomTitle"));
        String sender = nz(data.get("sender"));
        String text = data.get("text");
        if (text == null || text.isEmpty()) text = nz(data.get("body"));
        if (sender.isEmpty()) sender = nz(data.get("title"));

        // The chat's face: the group's photo, or the person's own profile photo
        // (one-to-one) — fetched with the app's sign-in, kept for a day.
        String senderId = nz(data.get("senderId"));
        Bitmap face = group ? fetchFace(c, "/api/chat/rooms/" + roomId + "/avatar", "room_" + roomId) : fetchFace(c, "/api/profile/photo/" + senderId, "user_" + senderId);
        if (face != null) keepRoomFace(c, roomId, face);
        Bitmap senderFace = group && !senderId.isEmpty() ? fetchFace(c, "/api/profile/photo/" + senderId, "user_" + senderId) : face;
        Person.Builder pb = new Person.Builder().setName(sender.isEmpty() ? "Someone" : sender).setKey("u" + senderId);
        if (senderFace != null) pb.setIcon(IconCompat.createWithBitmap(circle(senderFace)));
        Person who = pb.build();
        NotificationCompat.MessagingStyle style = existingStyle(c, roomId);
        if (style == null) style = new NotificationCompat.MessagingStyle(me());
        if (group) {
            style.setConversationTitle(roomTitle.isEmpty() ? "Group" : roomTitle);
            style.setGroupConversation(true);
        }
        style.addMessage(text, System.currentTimeMillis(), who);
        String chatName = roomTitle.isEmpty() ? sender : roomTitle;
        boolean wantsBubble = "1".equals(data.get("bubble"));
        // Our own Messenger-style chat heads where "Display over other apps" is
        // allowed (ChatHeadService); the phone's own bubble otherwise.
        boolean heads = wantsBubble && ChatHeadService.canShow(c);
        boolean bubble = wantsBubble && !heads && prepareBubble(c, roomId, chatName.isEmpty() ? "Chat" : chatName, group);
        // Reading that very chat in the chat head panel: the page shows it, so
        // no notification (no sound) — only the heads are told.
        if (!(heads && ChatHeadService.isReading(roomId))) post(c, roomId, messageId, style, chatName, false, bubble);
        if (heads) ChatHeadService.newMessage(c, roomId, chatName.isEmpty() ? "Chat" : chatName, sender, text, group);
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

        Intent open = new Intent(c, AppActivity.class)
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
            NotificationCompat.BubbleMetadata meta = new NotificationCompat.BubbleMetadata.Builder(bubblePi, faceIcon(c, roomId, title))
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
            Intent open = new Intent(c, AppActivity.class)
                .setAction(Intent.ACTION_VIEW)
                .putExtra(EXTRA_ROOM_ID, roomId);
            ShortcutInfoCompat.Builder sb = new ShortcutInfoCompat.Builder(c, shortcutId(roomId))
                .setShortLabel(name)
                .setLongLived(true)
                .setIcon(faceIcon(c, roomId, name))
                .setIntent(open)
                .setLocusId(new LocusIdCompat(shortcutId(roomId)))
                .setCategories(Collections.singleton("com.mprtracker.app.category.CHAT"));
            if (!group) {
                Person.Builder pb = new Person.Builder().setName(name).setKey("room" + roomId);
                Bitmap f = roomFace(c, roomId);
                if (f != null) pb.setIcon(IconCompat.createWithBitmap(circle(f)));
                sb.setPerson(pb.build());
            }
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

    // ---- The chat's face (photo) for the bubble / notification
    private static final LruCache<Long, Bitmap> FACES = new LruCache<>(40);
    private static final long FACE_FRESH_MS = 24L * 60 * 60 * 1000;
    // "No photo" is asked again after an hour, so a photo uploaded today shows today.
    private static final long NO_FACE_MS = 60L * 60 * 1000;
    private static final int FACE_PX = 256;

    // The photo, else null (no photo / offline / signed out). From this phone's
    // cache if under a day old, else from the server with the app's sign-in.
    // Runs on the push's own background thread.
    private static Bitmap fetchFace(Context c, String path, String key) {
        File dir = new File(c.getCacheDir(), "chat_faces");
        File f = new File(dir, key + ".png");
        File none = new File(dir, key + ".none");
        long now = System.currentTimeMillis();
        if (f.exists() && now - f.lastModified() < FACE_FRESH_MS) {
            Bitmap b = BitmapFactory.decodeFile(f.getAbsolutePath());
            if (b != null) return b;
        }
        if (none.exists() && now - none.lastModified() < NO_FACE_MS) return null;
        String base = baseUrl(c);
        String token = token(c);
        if (base == null || token == null) return null;
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(base.replaceAll("/+$", "") + small(path)).openConnection();
            con.setConnectTimeout(4000);
            con.setReadTimeout(5000);
            con.setRequestProperty("Authorization", "Bearer " + token);
            int code = con.getResponseCode();
            dir.mkdirs();
            if (code == 204 || code == 404) {
                // No photo: initials, and don't ask again for a day.
                new FileOutputStream(none).close();
                return null;
            }
            if (code != 200) {
                Log.w("ChatNotify", "face " + path + " -> HTTP " + code);
                return f.exists() ? BitmapFactory.decodeFile(f.getAbsolutePath()) : null;
            }
            byte[] bytes;
            try (InputStream in = con.getInputStream()) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[16384];
                for (int n; (n = in.read(chunk)) > 0; ) buf.write(chunk, 0, n);
                bytes = buf.toByteArray();
            }
            // A phone camera photo can be 4000 px: decoded at full size it can
            // run the push handler out of memory, so read it scaled down.
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            BitmapFactory.Options opts = new BitmapFactory.Options();
            int side = Math.min(bounds.outWidth, bounds.outHeight);
            opts.inSampleSize = 1;
            while (side / (opts.inSampleSize * 2) >= FACE_PX * 2) opts.inSampleSize *= 2;
            Bitmap raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
            if (raw == null) {
                Log.w("ChatNotify", "face " + path + " -> not an image (" + bounds.outMimeType + ")");
                return null;
            }
            Bitmap sq = squareCrop(raw, FACE_PX);
            // Written aside first: a call screen may be reading the kept one now.
            File tmp = File.createTempFile("face", ".tmp", dir);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                sq.compress(Bitmap.CompressFormat.PNG, 100, out);
            }
            if (!tmp.renameTo(f)) tmp.delete();
            none.delete();
            return sq;
        } catch (Throwable e) {
            // Offline / slow / too big: the last photo kept, else initials.
            Log.w("ChatNotify", "face " + path + " failed: " + e);
            return f.exists() ? BitmapFactory.decodeFile(f.getAbsolutePath()) : null;
        } finally {
            if (con != null) con.disconnect();
        }
    }

    // A person's photo: the server's small copy (a few KB), not the upload of up to 5 MB.
    private static String small(String path) {
        return path.startsWith("/api/profile/photo/") ? path + "?size=thumb" : path;
    }

    // ---- For the call screens (CallFace). Off the main thread.
    static Bitmap userFace(Context c, String userId) {
        return fetchFace(c, "/api/profile/photo/" + userId, "user_" + userId);
    }

    // The copy on this phone, however old, or null.
    static Bitmap keptUserFace(Context c, String userId) {
        File f = new File(new File(c.getCacheDir(), "chat_faces"), "user_" + userId + ".png");
        return f.exists() ? BitmapFactory.decodeFile(f.getAbsolutePath()) : null;
    }

    // The server said this person has no photo, less than an hour ago.
    static boolean userHasNoFace(Context c, String userId) {
        File none = new File(new File(c.getCacheDir(), "chat_faces"), "user_" + userId + ".none");
        return none.exists() && System.currentTimeMillis() - none.lastModified() < NO_FACE_MS;
    }

    private static Bitmap squareCrop(Bitmap src, int px) {
        int side = Math.min(src.getWidth(), src.getHeight());
        int x = (src.getWidth() - side) / 2;
        int y = (src.getHeight() - side) / 2;
        Bitmap out = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888);
        new Canvas(out).drawBitmap(src, new Rect(x, y, x + side, y + side), new Rect(0, 0, px, px), new Paint(Paint.FILTER_BITMAP_FLAG));
        return out;
    }

    static Bitmap circle(Bitmap sq) {
        int px = sq.getWidth();
        Bitmap out = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setShader(new BitmapShader(sq, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        new Canvas(out).drawCircle(px / 2f, px / 2f, px / 2f, p);
        return out;
    }

    // The chat's photo for its bubble / shortcut / chat head: kept in memory and
    // on disk, so it is still there after Android restarts the app's process
    // (before, only memory: a head or launcher shortcut made later showed initials).
    private static void keepRoomFace(Context c, long roomId, Bitmap face) {
        FACES.put(roomId, face);
        try {
            File dir = new File(c.getCacheDir(), "chat_faces");
            dir.mkdirs();
            try (FileOutputStream out = new FileOutputStream(new File(dir, "chat_" + roomId + ".png"))) {
                face.compress(Bitmap.CompressFormat.PNG, 100, out);
            }
        } catch (Throwable ignored) {
        }
    }

    private static Bitmap roomFace(Context c, long roomId) {
        Bitmap f = FACES.get(roomId);
        if (f != null || c == null) return f;
        File file = new File(new File(c.getCacheDir(), "chat_faces"), "chat_" + roomId + ".png");
        if (!file.exists()) return null;
        f = BitmapFactory.decodeFile(file.getAbsolutePath());
        if (f != null) FACES.put(roomId, f);
        return f;
    }

    // The bubble's head: the chat's photo, else its initials.
    private static IconCompat faceIcon(Context c, long roomId, String name) {
        Bitmap f = roomFace(c, roomId);
        if (f == null) return avatarIcon(name);
        // Adaptive: the launcher / bubble masks it to a circle; the photo is
        // drawn a little smaller so a face isn't cut at the edges.
        int size = 288;
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(out);
        cv.drawColor(0xFF7C3AED);
        int inset = size / 6;
        cv.drawBitmap(f, null, new Rect(inset, inset, size - inset, size - inset), new Paint(Paint.FILTER_BITMAP_FLAG));
        return IconCompat.createWithAdaptiveBitmap(out);
    }

    // For the chat heads (ChatHeadService): the chat's photo, if fetched.
    static Bitmap faceBitmap(Context c, long roomId) {
        return roomFace(c, roomId);
    }

    // For the chat heads: a chat opened from the list inside the head's page
    // may never have sent a push, so its photo isn't here yet. Fetches it (one
    // of our own two photo addresses only) and keeps it as the chat's face.
    // Call off the main thread. Returns the face, or null.
    static Bitmap loadRoomFace(Context c, long roomId, String path) {
        if (path == null || !path.matches("^/api/(profile/photo/\\d+|chat/rooms/\\d+/avatar)$")) return null;
        String key = path.startsWith("/api/profile/") ? "user_" + path.substring(path.lastIndexOf('/') + 1) : "room_" + roomId;
        Bitmap face = fetchFace(c, path, key);
        if (face != null) keepRoomFace(c, roomId, face);
        return face;
    }

    static Bitmap initialsBitmap(String name, int size) {
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bmp);
        cv.drawColor(0xFF7C3AED);
        Paint tp = new Paint(Paint.ANTI_ALIAS_FLAG);
        tp.setColor(0xFFFFFFFF);
        tp.setTextSize(size * 0.38f);
        tp.setFakeBoldText(true);
        tp.setTextAlign(Paint.Align.CENTER);
        float y = size / 2f - (tp.descent() + tp.ascent()) / 2f;
        cv.drawText(initials(name), size / 2f, y, tp);
        return bmp;
    }

    // Opens the phone's "Display over other apps" page for this app.
    static boolean openOverlaySettings(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:" + c.getPackageName()))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        c.startActivity(i);
        return true;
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
