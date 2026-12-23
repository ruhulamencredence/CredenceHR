package com.mprtracker.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;

// The number / dot the phone puts on the app's icon counts chat only.
// The "CredenceHR" and "Credence Chat" icons are two doors of one app, and
// Android counts per app, so both always show the same number: everything
// that is not a chat message (HR alerts, notices, tracking, a call that is
// on, screen sharing) uses a channel that is left out of it. Those
// notifications still come, with their sound, as before.
//
// Android never lets an app change the badge of a channel it already made,
// so such channels have a new id here; the old one is removed.
final class IconCount {

    // The server names this channel in a push that is not a chat (PushNotificationService.ts pushChannel).
    static final String HR_CHANNEL = "hr_alerts";
    // Where Firebase put those pushes before (its own channel, "Miscellaneous").
    private static final String FCM_FALLBACK = "fcm_fallback_notification_channel";

    private IconCount() {}

    // Before any push is shown: at app start and when Firebase starts the
    // messaging service (so it also works after an update, app not opened yet).
    static void ensureChannels(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        ChatNotify.ensureDefaultChannel(c);
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(HR_CHANNEL) != null) return;
        NotificationChannel before = nm.getNotificationChannel(FCM_FALLBACK);
        NotificationChannel ch = new NotificationChannel(HR_CHANNEL, "HR alerts and notices",
            before != null ? before.getImportance() : NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription("Leave, attendance, approvals, notices");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    // The channel of a notification that stays while something runs. Turned
    // off by the person on the old channel = still off on the new one.
    static void ongoingChannel(Context c, String id, String oldId, String name, String description) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel old = nm.getNotificationChannel(oldId);
        if (nm.getNotificationChannel(id) == null) {
            NotificationChannel ch = new NotificationChannel(id, name, old != null ? old.getImportance() : NotificationManager.IMPORTANCE_LOW);
            ch.setDescription(description);
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        if (old != null) {
            try {
                nm.deleteNotificationChannel(oldId);
            } catch (RuntimeException ignored) {
                // still in use by a running service: removed next time
            }
        }
    }
}
