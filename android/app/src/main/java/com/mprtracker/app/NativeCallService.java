package com.mprtracker.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

// Keeps a call answered by the phone's own call engine (NativeCallEngine)
// running with the screen off or another app in front: a foreground service of
// type microphone (+ camera for video), its "On call with X" notification
// returns to the call screen (NativeCallActivity) and has Hang up.
public class NativeCallService extends Service {

    private static final int NOTIFICATION_ID = 0x43A14000;
    private static final String ACTION_HANGUP = "credence.nativecall.hangup";
    private PowerManager.WakeLock cpuLock;

    static void start(Context context) {
        try {
            ContextCompat.startForegroundService(context, new Intent(context, NativeCallService.class));
        } catch (Exception ignored) {
            // not allowed right now: the call screen keeps it going while it is open
        }
    }

    static void update(Context context) {
        NativeCallEngine e = NativeCallEngine.current();
        if (e == null || e.isOver()) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        try {
            if (nm != null) nm.notify(NOTIFICATION_ID, build(context, e));
        } catch (Exception ignored) {
            // notifications off
        }
    }

    static void stop(Context context) {
        try {
            context.stopService(new Intent(context, NativeCallService.class));
        } catch (Exception ignored) {
            // already gone
        }
    }

    private static Notification build(Context ctx, NativeCallEngine e) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null && nm.getNotificationChannel(CallService.CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CallService.CHANNEL_ID, "Ongoing calls", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while a chat call is on, so it keeps going outside the app");
            ch.setSound(null, null);
            ch.enableVibration(false);
            nm.createNotificationChannel(ch);
        }
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        Intent back = new Intent(ctx, NativeCallActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(ctx, NOTIFICATION_ID, back, piFlags);
        PendingIntent hangup = PendingIntent.getBroadcast(ctx, NOTIFICATION_ID + 1, new Intent(ctx, HangupReceiver.class).setAction(ACTION_HANGUP), piFlags);
        String s = e.state();
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CallService.CHANNEL_ID)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(e.peerName)
            .setContentText("active".equals(s) ? (e.video ? "Video call · tap to return" : "Audio call · tap to return") : e.stateText())
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Hang up", hangup);
        if (e.startedAt > 0) b.setUsesChronometer(true).setWhen(e.startedAt);
        return b.build();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NativeCallEngine e = NativeCallEngine.current();
        if (e == null || e.isOver()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        int type = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (granted(Manifest.permission.RECORD_AUDIO)) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            if (e.video && granted(Manifest.permission.CAMERA)) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
        }
        try {
            Notification n = build(this, e);
            if (type != 0) ServiceCompat.startForeground(this, NOTIFICATION_ID, n, type);
            else startForeground(NOTIFICATION_ID, n);
        } catch (Exception ex) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            if (cpuLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) cpuLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CredenceHR:nativeCall");
            }
            if (cpuLock != null && !cpuLock.isHeld()) cpuLock.acquire(4 * 60 * 60 * 1000L);
        } catch (Exception ignored) {
            // best effort
        }
        return START_NOT_STICKY;
    }

    private boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        try {
            if (cpuLock != null && cpuLock.isHeld()) cpuLock.release();
        } catch (Exception ignored) {
            // already released
        }
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFICATION_ID);
        super.onDestroy();
    }

    public static class HangupReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            NativeCallEngine e = NativeCallEngine.current();
            if (e != null) e.hangUp(null);
            else stop(context);
        }
    }
}
