package com.mprtracker.app;

import android.Manifest;
import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Rational;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.content.ContextCompat;
import org.webrtc.RendererCommon;
import org.webrtc.SurfaceViewRenderer;

// The call screen of a call answered by the phone's own call engine
// (NativeCallEngine): over the lock screen, without opening the app — name,
// Connecting… / the call's time, and Mute, Speaker, (video: Camera, Flip) and
// End. Leaving it (Home, Back, screen off) keeps the call going
// (NativeCallService): a video call in the phone's small picture-in-picture
// window; the notification brings the screen back. Closes by itself when
// the call ends. Built in code, in the colours of the incoming-call screen.
public class NativeCallActivity extends Activity implements NativeCallEngine.Listener {

    static final String EXTRA_CALL_ID = "callId";
    static final String EXTRA_PEER_ID = "fromId";
    static final String EXTRA_NAME = "fromName";
    static final String EXTRA_VIDEO = "video";

    private final Handler main = new Handler(Looper.getMainLooper());
    private NativeCallEngine engine;
    private TextView status;
    private ImageView muteBtn, speakerBtn, cameraBtn;
    private SurfaceViewRenderer remoteView, localView;
    private LinearLayout faceBox, bottomBox;
    private TextView avatarView, nameView, kindView;
    private PowerManager.WakeLock proximity;
    private boolean closing = false;

    // Answer this call here instead of opening the app. False when it can't
    // (no sign-in saved, microphone not allowed, a group call, another call on):
    // the caller then goes the old way (the app opens and answers).
    static boolean answer(Context c, Bundle d) {
        if (d == null) return false;
        // A call people were added to is answered in the app (this engine knows only two-person calls).
        if ("1".equals(d.getString("group")) || "1".equals(d.getString("people"))) return false;
        String callId = d.getString("callId");
        if (callId == null || callId.isEmpty()) return false;
        if (ChatNotify.token(c) == null) return false;
        if (ContextCompat.checkSelfPermission(c, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return false;
        NativeCallEngine running = NativeCallEngine.current();
        if (running != null && !running.isOver() && !running.callId.equals(callId)) return false;
        String name = d.getString("fromName");
        boolean video = "video".equals(d.getString("kind"))
            && ContextCompat.checkSelfPermission(c, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
        Intent i = new Intent(c, NativeCallActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_CALL_ID, callId)
            .putExtra(EXTRA_NAME, name == null || name.isEmpty() ? "Someone" : name)
            .putExtra(EXTRA_PEER_ID, d.getString("fromId"))
            .putExtra(EXTRA_VIDEO, video);
        try {
            c.startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        showOverLockScreen();
        Intent in = getIntent();
        String callId = in.getStringExtra(EXTRA_CALL_ID);
        engine = NativeCallEngine.current();
        if (callId != null && (engine == null || engine.isOver())) {
            engine = NativeCallEngine.start(this, callId, in.getStringExtra(EXTRA_NAME), in.getBooleanExtra(EXTRA_VIDEO, false));
            // Started from this screen (on screen), so Android lets it use the microphone in the background too.
            if (engine != null) {
                if (engine.peerId == null) engine.peerId = in.getStringExtra(EXTRA_PEER_ID);
                NativeCallService.start(this);
            }
        }
        if (engine == null || engine.isOver()) {
            finish();
            return;
        }
        setContentView(build());
        engine.setListener(this);
        tellAutoFloat(engine.video);
        // Android 16 no longer calls onBackPressed.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::leave);
        }
        if (!engine.video) holdProximity();
        tick();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (engine != null) {
            engine.setListener(null);
            engine.attach(null, null);
        }
        releaseRenderers();
        try {
            if (proximity != null && proximity.isHeld()) proximity.release();
        } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        leave();
    }

    // The call goes on: a video call in the small window, an audio call behind
    // its notification.
    private void leave() {
        if (!floatCall()) moveTaskToBack(true);
    }

    // ---- the small window (picture-in-picture) ---------------------------------

    // The window of a video call, also for calls inside the app (AppActivity).
    // auto: Android 12+ opens it by itself when the screen is swiped away.
    @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
    static PictureInPictureParams pipParams(boolean auto) {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder().setAspectRatio(new Rational(9, 16));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setAutoEnterEnabled(auto);
        return b.build();
    }

    private void tellAutoFloat(boolean on) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return;
        try {
            setPictureInPictureParams(pipParams(on));
        } catch (Exception ignored) {
            // not supported on this phone
        }
    }

    private boolean floatCall() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || closing || engine == null || !engine.video || engine.isOver()) return false;
        android.app.KeyguardManager km = (android.app.KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        if (km != null && km.isKeyguardLocked()) return false;
        try {
            return enterPictureInPictureMode(pipParams(true));
        } catch (Exception ignored) {
            // turned off for the app, or not supported: the call goes on behind its notification
            return false;
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        floatCall();
    }

    // Small: only the other person (their video, or photo and name).
    @Override
    public void onPictureInPictureModeChanged(boolean small, Configuration newConfig) {
        super.onPictureInPictureModeChanged(small, newConfig);
        layoutFor(small);
    }

    private void layoutFor(boolean small) {
        if (bottomBox == null || engine == null) return;
        bottomBox.setVisibility(small ? View.GONE : View.VISIBLE);
        if (localView != null) localView.setVisibility(small ? View.GONE : engine.isCameraOn() ? View.VISIBLE : View.INVISIBLE);
        faceBox.setPadding(dp(small ? 8 : 24), dp(small ? 32 : 96), dp(small ? 8 : 24), 0);
        int side = dp(small ? 64 : 120);
        avatarView.setLayoutParams(new LinearLayout.LayoutParams(side, side));
        avatarView.setTextSize(TypedValue.COMPLEX_UNIT_SP, small ? 22 : 40);
        nameView.setTextSize(TypedValue.COMPLEX_UNIT_SP, small ? 12 : 28);
        nameView.setPadding(0, dp(small ? 8 : 24), 0, dp(6));
        kindView.setVisibility(small ? View.GONE : View.VISIBLE);
    }

    @SuppressWarnings("deprecation")
    private void showOverLockScreen() {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            w.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        w.setStatusBarColor(CallFace.DARK);
        w.setNavigationBarColor(CallFace.DARK);
    }

    // An audio call held to the ear turns the screen off (no cheek taps).
    private void holdProximity() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                proximity = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "CredenceHR:callProximity");
                proximity.acquire(4 * 60 * 60 * 1000L);
            }
        } catch (Exception ignored) {}
    }

    // ---- the engine's news ---------------------------------------------------

    @Override
    public void onState(String state, String text) {
        runOnUiThread(() -> {
            if ("ended".equals(state)) {
                if (status != null) status.setText(text);
                if (closing) return;
                closing = true;
                tellAutoFloat(false);
                if (engine != null) engine.attach(null, null);
                releaseRenderers();
                main.postDelayed(this::finishAndRemoveTask, 1200);
                return;
            }
            showStatus();
        });
    }

    @Override
    public void onRemoteVideo(boolean on) {
        runOnUiThread(() -> {
            if (remoteView == null) return;
            remoteView.setVisibility(on ? View.VISIBLE : View.GONE);
            if (faceBox != null) faceBox.setVisibility(on ? View.GONE : View.VISIBLE);
        });
    }

    private void tick() {
        showStatus();
        main.postDelayed(this::tick, 1000);
    }

    private void showStatus() {
        if (status == null || engine == null || closing) return;
        String s = engine.state();
        if ("active".equals(s) && engine.startedAt > 0) {
            long secs = (System.currentTimeMillis() - engine.startedAt) / 1000;
            status.setText(secs >= 3600
                ? String.format("%d:%02d:%02d", secs / 3600, (secs / 60) % 60, secs % 60)
                : String.format("%d:%02d", secs / 60, secs % 60));
        } else status.setText(engine.stateText());
    }

    // ---- the screen ----------------------------------------------------------

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private static String initials(String name) {
        StringBuilder b = new StringBuilder();
        for (String part : name.trim().split("\\s+")) {
            if (part.isEmpty()) continue;
            b.appendCodePoint(part.codePointAt(0));
            if (b.length() >= 2) break;
        }
        return b.length() == 0 ? "?" : b.toString().toUpperCase();
    }

    // A round labelled button (a system icon); "on" = the white (switched on) look.
    private ImageView control(LinearLayout row, String label, int icon, int bgColor) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        ImageView b = new ImageView(this);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(bgColor);
        b.setBackground(bg);
        b.setImageResource(icon);
        b.setColorFilter(Color.WHITE);
        b.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        b.setPadding(dp(16), dp(16), dp(16), dp(16));
        b.setContentDescription(label);
        col.addView(b, new LinearLayout.LayoutParams(dp(64), dp(64)));
        TextView l = text(label, 12, Color.parseColor("#E2E8F0"), true);
        l.setPadding(0, dp(8), 0, 0);
        col.addView(l);
        row.addView(col, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        b.setTag(l);
        return b;
    }

    private void paint(ImageView b, boolean on, String label) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(on ? Color.WHITE : Color.parseColor("#33FFFFFF"));
        b.setBackground(bg);
        b.setColorFilter(on ? CallFace.DARK : Color.WHITE);
        b.setContentDescription(label);
        if (b.getTag() instanceof TextView) ((TextView) b.getTag()).setText(label);
    }

    private View build() {
        FrameLayout root = new FrameLayout(this);
        CallFace.backdrop(root, engine.peerId);

        if (engine.video && engine.egl() != null) {
            remoteView = new SurfaceViewRenderer(this);
            remoteView.init(engine.egl().getEglBaseContext(), null);
            remoteView.setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FILL);
            remoteView.setVisibility(engine.hasRemoteVideo() ? View.VISIBLE : View.GONE);
            root.addView(remoteView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            localView = new SurfaceViewRenderer(this);
            localView.init(engine.egl().getEglBaseContext(), null);
            localView.setMirror(true);
            localView.setZOrderMediaOverlay(true);
            localView.setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FILL);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(dp(108), dp(156), Gravity.TOP | Gravity.END);
            lp.setMargins(0, dp(48), dp(16), 0);
            root.addView(localView, lp);
            engine.attach(localView, remoteView);
        }

        faceBox = new LinearLayout(this);
        faceBox.setOrientation(LinearLayout.VERTICAL);
        faceBox.setGravity(Gravity.CENTER_HORIZONTAL);
        faceBox.setPadding(dp(24), dp(96), dp(24), 0);
        TextView avatar = text(initials(engine.peerName), 40, Color.WHITE, true);
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(Color.parseColor("#33FFFFFF"));
        circle.setStroke(dp(4), Color.parseColor("#33FFFFFF"));
        avatar.setBackground(circle);
        CallFace.into(avatar, engine.peerId);
        avatarView = avatar;
        faceBox.addView(avatar, new LinearLayout.LayoutParams(dp(120), dp(120)));
        TextView who = text(engine.peerName, 28, Color.WHITE, true);
        who.setPadding(0, dp(24), 0, dp(6));
        faceBox.addView(who);
        nameView = who;
        kindView = text(engine.video ? "Video call · CredenceHR" : "Audio call · CredenceHR", 15, Color.parseColor("#DDD5CF"), false);
        faceBox.addView(kindView);
        if (engine.hasRemoteVideo()) faceBox.setVisibility(View.GONE);
        root.addView(faceBox, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP));

        LinearLayout bottom = new LinearLayout(this);
        bottomBox = bottom;
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setGravity(Gravity.CENTER_HORIZONTAL);
        bottom.setPadding(dp(16), 0, dp(16), dp(56));
        status = text(engine.stateText(), 16, Color.parseColor("#E2E8F0"), true);
        status.setPadding(0, 0, 0, dp(28));
        bottom.addView(status);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        muteBtn = control(row, "Mute", android.R.drawable.ic_btn_speak_now, Color.parseColor("#33FFFFFF"));
        paint(muteBtn, engine.isMuted(), engine.isMuted() ? "Unmute" : "Mute");
        muteBtn.setOnClickListener(v -> {
            engine.setMuted(!engine.isMuted());
            paint(muteBtn, engine.isMuted(), engine.isMuted() ? "Unmute" : "Mute");
        });
        speakerBtn = control(row, "Speaker", android.R.drawable.ic_lock_silent_mode_off, Color.parseColor("#33FFFFFF"));
        paint(speakerBtn, engine.isSpeaker(), "Speaker");
        speakerBtn.setOnClickListener(v -> {
            engine.setSpeaker(!engine.isSpeaker());
            paint(speakerBtn, engine.isSpeaker(), "Speaker");
        });
        if (engine.video) {
            cameraBtn = control(row, "Camera", android.R.drawable.ic_menu_camera, Color.parseColor("#33FFFFFF"));
            paint(cameraBtn, !engine.isCameraOn(), engine.isCameraOn() ? "Camera" : "Camera off");
            cameraBtn.setOnClickListener(v -> {
                engine.setCamera(!engine.isCameraOn());
                paint(cameraBtn, !engine.isCameraOn(), engine.isCameraOn() ? "Camera" : "Camera off");
                if (localView != null) localView.setVisibility(engine.isCameraOn() ? View.VISIBLE : View.INVISIBLE);
            });
            ImageView flip = control(row, "Flip", android.R.drawable.ic_menu_rotate, Color.parseColor("#33FFFFFF"));
            flip.setOnClickListener(v -> engine.flipCamera());
        }
        ImageView end = control(row, "End", android.R.drawable.ic_menu_close_clear_cancel, Color.parseColor("#EF4444"));
        end.setOnClickListener(v -> engine.hangUp(null));
        bottom.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        root.addView(bottom, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));
        return root;
    }

    private void releaseRenderers() {
        try { if (remoteView != null) remoteView.release(); } catch (Exception ignored) {}
        try { if (localView != null) localView.release(); } catch (Exception ignored) {}
        remoteView = null;
        localView = null;
    }
}
