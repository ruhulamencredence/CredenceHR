package com.mprtracker.app;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.util.TypedValue;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.View;
import android.view.WindowManager;
import android.widget.Chronometer;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.util.ArrayList;
import java.util.Collections;
import org.webrtc.CapturerObserver;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpReceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoFrame;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

// This phone's screen, while it is shared in a chat call (ScreenSharePlugin).
//
// Android only lets a foreground service of type mediaProjection capture the
// screen; its notification says who sees it and has "Stop sharing". While
// another app is open a small "Sharing 02:14 · Stop" floats over it (needs
// "Display over other apps"; without it, the notification does the same).
//
// The picture goes to our own page only, over a WebRTC connection that never
// leaves the phone (no ICE servers); the page sends it on in the call.
public class ScreenShareService extends Service {

    interface Offer {
        void ready(String sdp);
        void failed(String why);
    }

    private static final String TAG = "ScreenShare";
    private static final String CHANNEL_ID = "screen_share";
    private static final int NOTIFICATION_ID = 0x43A13000;
    private static final String ACTION_STOP = "credence.screen.stop";
    // Text must stay readable, but a full 1440 x 3200 picture is too much for the call.
    private static final int LONG_SIDE = 1280;
    private static final long FRAME_NS = 1_000_000_000L / 15;
    // A still screen draws nothing: its last picture is sent again, so
    // someone who joins later or lost a packet sees it too.
    private static final long REPEAT_MS = 500;

    private static ScreenShareService current;
    private static Offer waiting;

    private final Handler main = new Handler(Looper.getMainLooper());
    private long startedAt;
    private boolean over = false;

    private MediaProjection projection;
    private VirtualDisplay display;
    private Surface surface;
    private EglBase egl;
    private SurfaceTextureHelper texture;
    private PeerConnectionFactory factory;
    private VideoSource source;
    private VideoTrack track;
    private PeerConnection pc;
    private int width;
    private int height;
    private long lastFrameNs = 0;
    private View pill;

    static boolean active() {
        return current != null;
    }

    static void start(Context c, int resultCode, Intent data, String with, Offer offer) {
        stop();
        waiting = offer;
        Intent i = new Intent(c, ScreenShareService.class).putExtra("code", resultCode).putExtra("data", data).putExtra("with", with);
        try {
            ContextCompat.startForegroundService(c, i);
        } catch (Exception e) {
            fail("Could not start screen sharing.");
        }
    }

    static void answer(String sdp) {
        ScreenShareService s = current;
        if (s == null || s.pc == null || sdp == null || sdp.isEmpty()) return;
        s.pc.setRemoteDescription(new Sdp() {}, new SessionDescription(SessionDescription.Type.ANSWER, sdp));
    }

    // From the page: it knows already, so no "stopped" event.
    static void stop() {
        ScreenShareService s = current;
        if (s == null) return;
        // At once when already on the main thread: a new start right after must not be stopped by the old one's end.
        if (Looper.myLooper() == Looper.getMainLooper()) s.finish(false);
        else s.main.post(() -> s.finish(false));
    }

    // AppActivity: the floating Stop is for other apps; the call screen has its own.
    static void appVisible(boolean on) {
        ScreenShareService s = current;
        if (s == null) return;
        if (on) s.hidePill();
        else s.showPill();
    }

    private static void fail(String why) {
        Offer o = waiting;
        waiting = null;
        if (o != null) o.failed(why);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(intent.getAction())) {
            finish(true);
            return START_NOT_STICKY;
        }
        startedAt = System.currentTimeMillis();
        try {
            Notification n = notification(intent.getStringExtra("with"));
            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID, n, type);
            current = this;
            begin(intent.getIntExtra("code", Activity.RESULT_CANCELED), data(intent));
        } catch (Exception e) {
            Log.w(TAG, "start failed", e);
            fail("Could not start screen sharing.");
            finish(false);
        }
        return START_NOT_STICKY;
    }

    @SuppressWarnings("deprecation")
    private static Intent data(Intent i) {
        return Build.VERSION.SDK_INT >= 33 ? i.getParcelableExtra("data", Intent.class) : (Intent) i.getParcelableExtra("data");
    }

    private Notification notification(String with) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Screen sharing", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while your screen is shared in a chat call");
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }
        int pf = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent back = new Intent(this, AppActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, NOTIFICATION_ID, back, pf);
        PendingIntent stop = PendingIntent.getService(this, NOTIFICATION_ID + 1, new Intent(this, ScreenShareService.class).setAction(ACTION_STOP), pf);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_slideshow)
            .setColor(0xFFF47920)
            .setContentTitle("Sharing your screen")
            .setContentText((with == null || with.isEmpty() ? "Everyone in the call" : with) + " can see this phone")
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setUsesChronometer(true)
            .setWhen(startedAt)
            .setContentIntent(open)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop sharing", stop)
            .addAction(android.R.drawable.ic_menu_revert, "Back to call", open)
            .build();
    }

    // ---- the capture ----------------------------------------------------------

    private final MediaProjection.Callback projectionCallback = new MediaProjection.Callback() {
        @Override
        public void onStop() {
            // Stopped by Android itself (its status-bar chip, the screen locked).
            finish(true);
        }

        @Override
        public void onCapturedContentResize(int w, int h) {
            // Android 14+: turned, or only one app is shared.
            resize(w, h);
        }
    };

    private final DisplayManager.DisplayListener turned = new DisplayManager.DisplayListener() {
        @Override
        public void onDisplayAdded(int id) {}

        @Override
        public void onDisplayRemoved(int id) {}

        @Override
        public void onDisplayChanged(int id) {
            if (id != Display.DEFAULT_DISPLAY || over) return;
            Point p = screen();
            resize(p.x, p.y);
        }
    };

    @SuppressWarnings("deprecation")
    private Point screen() {
        Point p = new Point();
        ((DisplayManager) getSystemService(Context.DISPLAY_SERVICE)).getDisplay(Display.DEFAULT_DISPLAY).getRealSize(p);
        return p;
    }

    private void fit(int w, int h) {
        float k = Math.min(1f, (float) LONG_SIDE / Math.max(1, Math.max(w, h)));
        width = Math.max(2, Math.round(w * k)) & ~1;
        height = Math.max(2, Math.round(h * k)) & ~1;
    }

    private void resize(int w, int h) {
        if (over || display == null || texture == null || w <= 0 || h <= 0) return;
        int ow = width;
        int oh = height;
        fit(w, h);
        if (ow == width && oh == height) return;
        texture.setTextureSize(width, height);
        display.resize(width, height, getResources().getDisplayMetrics().densityDpi);
    }

    private void begin(int code, Intent data) {
        MediaProjectionManager m = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        projection = data == null ? null : m.getMediaProjection(code, data);
        if (projection == null) throw new IllegalStateException("no projection");
        projection.registerCallback(projectionCallback, main);

        egl = EglBase.create();
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(getApplicationContext()).createInitializationOptions());
        PeerConnectionFactory.Options options = new PeerConnectionFactory.Options();
        options.networkIgnoreMask = 0; // the phone's own loopback address too
        factory = PeerConnectionFactory.builder()
            .setOptions(options)
            .setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, true))
            .setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext()))
            .createPeerConnectionFactory();
        source = factory.createVideoSource(true);
        track = factory.createVideoTrack("credence-screen", source);

        Point p = screen();
        fit(p.x, p.y);
        texture = SurfaceTextureHelper.create("credence-screen", egl.getEglBaseContext());
        texture.setTextureSize(width, height);
        CapturerObserver out = source.getCapturerObserver();
        out.onCapturerStarted(true);
        texture.startListening((VideoFrame f) -> {
            long now = System.nanoTime();
            // At most 15 a second; one left out here is sent by the repeat.
            if (now - lastFrameNs < FRAME_NS * 9 / 10) return;
            lastFrameNs = now;
            // Its own time: a repeated picture has the old one, and would be thrown away.
            out.onFrameCaptured(new VideoFrame(f.getBuffer(), f.getRotation(), now));
        });
        surface = new Surface(texture.getSurfaceTexture());
        display = projection.createVirtualDisplay("CredenceScreenShare", width, height, getResources().getDisplayMetrics().densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, main);
        if (Build.VERSION.SDK_INT < 34) ((DisplayManager) getSystemService(Context.DISPLAY_SERVICE)).registerDisplayListener(turned, main);
        main.postDelayed(repeat, REPEAT_MS);
        connect();
    }

    private final Runnable repeat = new Runnable() {
        @Override
        public void run() {
            if (over || texture == null) return;
            if (System.nanoTime() - lastFrameNs > REPEAT_MS * 900_000L) texture.forceFrame();
            main.postDelayed(this, REPEAT_MS);
        }
    };

    // ---- to the page ----------------------------------------------------------

    private abstract static class Sdp implements SdpObserver {
        @Override
        public void onCreateSuccess(SessionDescription d) {}

        @Override
        public void onSetSuccess() {}

        @Override
        public void onCreateFailure(String e) {
            Log.w(TAG, "sdp: " + e);
        }

        @Override
        public void onSetFailure(String e) {
            Log.w(TAG, "sdp: " + e);
        }
    }

    private void connect() {
        PeerConnection.RTCConfiguration conf = new PeerConnection.RTCConfiguration(new ArrayList<>());
        conf.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        pc = factory.createPeerConnection(conf, new PeerConnection.Observer() {
            @Override
            public void onIceGatheringChange(PeerConnection.IceGatheringState s) {
                if (s == PeerConnection.IceGatheringState.COMPLETE) main.post(ScreenShareService.this::offerReady);
            }

            @Override
            public void onConnectionChange(PeerConnection.PeerConnectionState s) {
                // The page is gone (or never answered).
                if (s == PeerConnection.PeerConnectionState.FAILED) main.post(() -> finish(true));
            }

            @Override
            public void onSignalingChange(PeerConnection.SignalingState s) {}

            @Override
            public void onIceConnectionChange(PeerConnection.IceConnectionState s) {}

            @Override
            public void onIceConnectionReceivingChange(boolean b) {}

            @Override
            public void onIceCandidate(IceCandidate c) {}

            @Override
            public void onIceCandidatesRemoved(IceCandidate[] c) {}

            @Override
            public void onAddStream(MediaStream s) {}

            @Override
            public void onRemoveStream(MediaStream s) {}

            @Override
            public void onDataChannel(DataChannel d) {}

            @Override
            public void onRenegotiationNeeded() {}

            @Override
            public void onAddTrack(RtpReceiver r, MediaStream[] s) {}
        });
        if (pc == null) throw new IllegalStateException("no connection");
        pc.addTrack(track, Collections.singletonList("credence-screen"));
        // Inside the phone there is room for a sharp picture from the start.
        pc.setBitrate(1_000_000, 4_000_000, 8_000_000);
        pc.createOffer(new Sdp() {
            @Override
            public void onCreateSuccess(SessionDescription d) {
                if (!over) pc.setLocalDescription(new Sdp() {}, d);
            }
        }, new MediaConstraints());
        // The addresses are normally there at once; don't wait for a slow one.
        main.postDelayed(this::offerReady, 1500);
    }

    private void offerReady() {
        if (over || waiting == null) return;
        SessionDescription d = pc.getLocalDescription();
        if (d == null) {
            fail("Could not start screen sharing.");
            finish(false);
            return;
        }
        Offer o = waiting;
        waiting = null;
        o.ready(d.description);
        if (!AppActivity.isOnScreen()) showPill();
    }

    // ---- the floating Stop ----------------------------------------------------

    private int px(int dp) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, dp, getResources().getDisplayMetrics()));
    }

    private GradientDrawable round(int color) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(px(40));
        return g;
    }

    private void showPill() {
        if (over || pill != null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !IncomingCallService.canDrawOverlays(this)) return;
        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(px(14), px(6), px(6), px(6));
        row.setBackground(round(0xF217120F));
        row.setElevation(px(6));
        View dot = new View(this);
        dot.setBackground(round(0xFFF47920));
        row.addView(dot, new LinearLayout.LayoutParams(px(8), px(8)));
        Chronometer time = new Chronometer(this);
        time.setBase(SystemClock.elapsedRealtime() - (System.currentTimeMillis() - startedAt));
        time.setFormat("Sharing %s");
        time.setTextColor(Color.WHITE);
        time.setTextSize(13);
        time.setPadding(px(9), 0, px(11), 0);
        time.start();
        row.addView(time);
        TextView stop = new TextView(this);
        stop.setText("Stop");
        stop.setTextColor(Color.WHITE);
        stop.setTextSize(13);
        stop.setGravity(Gravity.CENTER);
        stop.setPadding(px(16), px(9), px(16), px(9));
        stop.setBackground(round(0xFFE11D48));
        stop.setOnClickListener(v -> finish(true));
        row.addView(stop);

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.BOTTOM | Gravity.END;
        lp.x = px(12);
        lp.y = px(150);
        // Dragged out of the way; a tap opens the call.
        row.setOnTouchListener(new View.OnTouchListener() {
            private float downX, downY;
            private int fromX, fromY;
            private boolean moved;

            @Override
            public boolean onTouch(View v, MotionEvent e) {
                if (e.getAction() == MotionEvent.ACTION_DOWN) {
                    downX = e.getRawX();
                    downY = e.getRawY();
                    fromX = lp.x;
                    fromY = lp.y;
                    moved = false;
                } else if (e.getAction() == MotionEvent.ACTION_MOVE) {
                    float dx = e.getRawX() - downX;
                    float dy = e.getRawY() - downY;
                    if (Math.abs(dx) + Math.abs(dy) > px(8)) moved = true;
                    if (!moved) return true;
                    lp.x = Math.max(0, fromX - Math.round(dx));
                    lp.y = Math.max(0, fromY - Math.round(dy));
                    if (pill != null) wm.updateViewLayout(row, lp);
                } else if (e.getAction() == MotionEvent.ACTION_UP && !moved) {
                    startActivity(new Intent(ScreenShareService.this, AppActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
                }
                return true;
            }
        });
        try {
            wm.addView(row, lp);
            pill = row;
        } catch (Exception ignored) {
            // the notification still stops it
        }
    }

    private void hidePill() {
        if (pill == null) return;
        try {
            ((WindowManager) getSystemService(Context.WINDOW_SERVICE)).removeView(pill);
        } catch (Exception ignored) {
            // already gone
        }
        pill = null;
    }

    // ---- the end --------------------------------------------------------------

    private void finish(boolean tellPage) {
        if (over) return;
        over = true;
        if (current == this) current = null;
        main.removeCallbacksAndMessages(null);
        hidePill();
        fail("Screen sharing stopped.");
        if (tellPage) ScreenSharePlugin.stopped();
        try {
            ((DisplayManager) getSystemService(Context.DISPLAY_SERVICE)).unregisterDisplayListener(turned);
        } catch (Exception ignored) {
            // was not listening
        }
        quietly(() -> { if (display != null) display.release(); });
        quietly(() -> {
            if (projection != null) {
                projection.unregisterCallback(projectionCallback);
                projection.stop();
            }
        });
        quietly(() -> { if (texture != null) texture.stopListening(); });
        quietly(() -> { if (pc != null) pc.dispose(); });
        quietly(() -> { if (track != null) track.dispose(); });
        quietly(() -> { if (source != null) source.dispose(); });
        quietly(() -> { if (surface != null) surface.release(); });
        quietly(() -> { if (texture != null) texture.dispose(); });
        quietly(() -> { if (factory != null) factory.dispose(); });
        quietly(() -> { if (egl != null) egl.release(); });
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private static void quietly(Runnable r) {
        try {
            r.run();
        } catch (Exception e) {
            Log.w(TAG, "stop", e);
        }
    }

    // Swiped away from Recent apps: the call is gone, so is this.
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        finish(false);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        finish(true);
        super.onDestroy();
    }
}
