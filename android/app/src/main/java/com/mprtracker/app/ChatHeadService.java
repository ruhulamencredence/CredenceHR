package com.mprtracker.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.ContextThemeWrapper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.util.ArrayList;
import java.util.List;

// Messenger-style chat heads over other apps ("Chat: bubbles" + the phone's
// "Display over other apps" for this app). Our own floating windows, so they
// look the same on every phone (Android's own bubbles are drawn by the phone
// maker — a small card with CLOSE / OPEN APP):
//   - a new message (ChatNotify.show, app not on screen): the chat's round photo
//     pops out at the screen edge with a red count and a short preview;
//   - drag it anywhere — let go and it snaps to the nearer side; drag it onto
//     the ✕ near the bottom and every head goes;
//   - tap it: the heads line up at the top and the chat opens full width
//     below (/chat?room=<id>&bubble=1 in a WebView of the app, same sign-in as
//     ChatBubbleActivity); tap another head for that chat; tap the open head,
//     outside, or Back to fold it up again.
// While the app itself is on screen the heads hide (the app has its own).
// A foreground service with a small "Chat heads are on" notification keeps
// them alive; started from the high-priority chat push.
public class ChatHeadService extends Service {

    private static final String ACTION_MESSAGE = "com.mprtracker.app.CHAT_HEAD_MESSAGE";
    private static final String ACTION_CLOSE = "com.mprtracker.app.CHAT_HEAD_CLOSE";
    private static final String ACTION_APP = "com.mprtracker.app.CHAT_HEAD_APP";
    private static final String CHANNEL = "chat_heads";
    private static final int NOTE_ID = 0x43480000 - 7;
    private static final int MAX_HEADS = 5;

    private static volatile ChatHeadService running;

    // ---- Called from elsewhere in the app
    // Whether heads can be drawn: Android 8+ and "Display over other apps" allowed.
    static boolean canShow(Context c) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && Settings.canDrawOverlays(c);
    }

    static void newMessage(Context c, long roomId, String chatName, String sender, String text, boolean group) {
        Intent i = new Intent(c, ChatHeadService.class).setAction(ACTION_MESSAGE)
            .putExtra("roomId", roomId).putExtra("name", chatName).putExtra("sender", sender)
            .putExtra("text", text).putExtra("group", group);
        try {
            ContextCompat.startForegroundService(c, i);
        } catch (Exception ignored) {
            // Not allowed to start now — the notification is there anyway.
        }
    }

    // The app came on screen / left it.
    static void appVisible(boolean visible) {
        ChatHeadService s = running;
        if (s != null) s.main.post(() -> s.setAppVisible(visible));
    }

    // The chat open in the panel and on its page right now (-1: none), so a
    // message there doesn't also ring a notification — the page shows it.
    private static volatile long visibleRoom = -1;

    static boolean isReading(long roomId) {
        return roomId > 0 && visibleRoom == roomId;
    }

    // Signed out: every head goes.
    static void stopAll(Context c) {
        ChatHeadService s = running;
        if (s != null) s.main.post(s::closeAll);
    }

    // ---- State
    private static final class Head {
        long roomId;
        String name;
        int unread;
        View view; // its tile in the expanded row
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<Head> heads = new ArrayList<>();
    private WindowManager wm;
    private float dp;
    private boolean appOnScreen;

    // Folded up: one head (the latest chat), its preview, the ✕ while dragging.
    private FrameLayout headWin;
    private WindowManager.LayoutParams headLp;
    private ImageView headImg;
    private TextView headBadge;
    private TextView previewWin;
    private WindowManager.LayoutParams previewLp;
    private View binWin;
    private View binCircle;
    private boolean onRight = true;
    private final Runnable hidePreview = this::removePreview;

    // Opened: the row of heads + the chat.
    private FrameLayout openWin;
    private LinearLayout row;
    private WebView web;
    private long openRoom = -1;
    // The chat the page itself shows (-1: its chat list). Differs from
    // openRoom after ← in the page.
    private long pageRoom = -1;
    // Where the folded head was left (-1: not moved yet).
    private int headX = -1, headY = -1;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        dp = getResources().getDisplayMetrics().density;
        appOnScreen = MainActivity.isOnScreen();
        // Home, Recents or the screen going off fold the open chat away, as
        // Messenger does (before: the panel stayed over the home screen).
        android.content.IntentFilter f = new android.content.IntentFilter();
        f.addAction(Intent.ACTION_CLOSE_SYSTEM_DIALOGS);
        f.addAction(Intent.ACTION_SCREEN_OFF);
        ContextCompat.registerReceiver(this, systemReceiver, f, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    private final android.content.BroadcastReceiver systemReceiver = new android.content.BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            String reason = i.getStringExtra("reason");
            boolean fold = Intent.ACTION_SCREEN_OFF.equals(i.getAction()) || "homekey".equals(reason) || "recentapps".equals(reason);
            // Not while the phone's file picker is up for this chat.
            if (fold && openWin != null && fileCallback == null) foldUp();
        }
    };

    // Keeps visibleRoom in step with what is on screen.
    private void updateVisible() {
        visibleRoom = openWin != null && !folding && pageRoom == openRoom ? openRoom : -1;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!goForeground()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String action = intent == null ? null : intent.getAction();
        if (ACTION_CLOSE.equals(action)) {
            closeAll();
            return START_NOT_STICKY;
        }
        if (ACTION_MESSAGE.equals(action) && canShow(this)) {
            onMessage(intent.getLongExtra("roomId", -1), intent.getStringExtra("name"), intent.getStringExtra("sender"), intent.getStringExtra("text"));
        }
        if (heads.isEmpty()) closeAll();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        try {
            unregisterReceiver(systemReceiver);
        } catch (Exception ignored) {
            // not registered
        }
        visibleRoom = -1;
        removeAllWindows();
        if (web != null) {
            web.destroy();
            web = null;
        }
        running = null;
        super.onDestroy();
    }

    private boolean goForeground() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Chat heads", NotificationManager.IMPORTANCE_MIN);
            ch.setDescription("Shown while chat heads float over other apps");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        int imm = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent close = PendingIntent.getService(this, 1, new Intent(this, ChatHeadService.class).setAction(ACTION_CLOSE), PendingIntent.FLAG_UPDATE_CURRENT | imm);
        Notification n = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Chat heads are on")
            .setContentText("Tap Close to put them away")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .addAction(0, "Close", close)
            .build();
        try {
            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0;
            ServiceCompat.startForeground(this, NOTE_ID, n, type);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    // ---- A new message
    private void onMessage(long roomId, String name, String sender, String text) {
        if (roomId < 0) return;
        Head h = find(roomId);
        if (h == null) {
            h = new Head();
            h.roomId = roomId;
            heads.add(0, h);
            trimHeads();
        } else {
            heads.remove(h);
            heads.add(0, h);
        }
        h.name = name == null || name.isEmpty() ? "Chat" : name;
        // Only when the page shows that chat (not its list after ←).
        if (openWin != null && openRoom == roomId && pageRoom == roomId) {
            // Reading this chat right now: the page shows the message.
            buildRow();
            return;
        }
        h.unread++;
        if (openWin != null) {
            buildRow();
            return;
        }
        if (appOnScreen) return;
        showHead();
        String who = sender == null || sender.isEmpty() ? h.name : sender;
        showPreview(who.equals(h.name) ? who : who + " · " + h.name, text == null ? "" : text);
    }

    // At most MAX_HEADS: the oldest goes — never the chat open in the panel
    // (before: a sixth chat could drop it, leaving the panel without its head).
    private void trimHeads() {
        for (int i = heads.size() - 1; i >= 0 && heads.size() > MAX_HEADS; i--) {
            if (openWin != null && heads.get(i).roomId == openRoom) continue;
            heads.remove(i);
        }
    }

    private Head find(long roomId) {
        for (Head h : heads) if (h.roomId == roomId) return h;
        return null;
    }

    private int totalUnread() {
        int n = 0;
        for (Head h : heads) n += h.unread;
        return n;
    }

    // Every window of ours carries FLAG_HARDWARE_ACCELERATED: windows a
    // Service adds are drawn by the CPU otherwise, and the chat's WebView then
    // scrolls and animates in stutters.
    private static int overlayType() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
    }

    private int px(float v) {
        return Math.round(v * dp);
    }

    // ---- The folded head
    @SuppressLint("ClickableViewAccessibility")
    private void showHead() {
        Head top = heads.get(0);
        if (headWin == null) {
            int size = px(60);
            headWin = new FrameLayout(this);
            headImg = new ImageView(this);
            headImg.setElevation(px(6));
            headWin.addView(headImg, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
            headBadge = new TextView(this);
            headBadge.setTextColor(Color.WHITE);
            headBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            headBadge.setGravity(Gravity.CENTER);
            headBadge.setPadding(px(5), 0, px(5), 0);
            headBadge.setMinWidth(px(20));
            headBadge.setElevation(px(8));
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xFFEF4444);
            bg.setCornerRadius(px(10));
            bg.setStroke(px(2), Color.WHITE);
            headBadge.setBackground(bg);
            headWin.addView(headBadge, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, px(20), Gravity.TOP | Gravity.END));
            headWin.setPadding(px(4), px(4), px(4), px(4));
            headLp = new WindowManager.LayoutParams(size + px(8), size + px(8), overlayType(),
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT);
            headLp.gravity = Gravity.TOP | Gravity.START;
            int sw = getResources().getDisplayMetrics().widthPixels;
            // Back where the person left it (before: always the right side,
            // a third of the way down, after every open / fold).
            headLp.x = headX >= 0 ? headX : sw - headLp.width - px(4);
            headLp.y = headY >= 0 ? headY : getResources().getDisplayMetrics().heightPixels / 3;
            headWin.setOnTouchListener(new DragTouch());
            headWin.setContentDescription("Chat head — tap to open, drag to ✕ to close");
            // The ✕ goes in first (hidden), so it is under the head without
            // re-adding the head mid-drag — that cut the drag short.
            addBin();
            try {
                wm.addView(headWin, headLp);
            } catch (Exception e) {
                headWin = null;
                return;
            }
            headWin.setScaleX(0.6f);
            headWin.setScaleY(0.6f);
            headWin.animate().scaleX(1f).scaleY(1f).setDuration(200).start();
        }
        headImg.setImageBitmap(face(top.roomId, top.name, px(60)));
        int n = totalUnread();
        headBadge.setVisibility(n > 0 ? View.VISIBLE : View.GONE);
        headBadge.setText(n > 99 ? "99+" : String.valueOf(n));
    }

    private void showPreview(String who, String text) {
        removePreview();
        if (headWin == null) return;
        previewWin = new TextView(this);
        previewWin.setText(who + "\n" + text);
        previewWin.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        previewWin.setTextColor(0xFF1F2937);
        previewWin.setMaxLines(3);
        previewWin.setMaxWidth(px(240));
        previewWin.setPadding(px(14), px(10), px(14), px(10));
        previewWin.setElevation(px(6));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.WHITE);
        bg.setCornerRadius(px(18));
        previewWin.setBackground(bg);
        previewWin.setOnClickListener(v -> openChats(heads.isEmpty() ? -1 : heads.get(0).roomId));
        previewLp = new WindowManager.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, overlayType(),
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        previewLp.gravity = Gravity.TOP | (onRight ? Gravity.END : Gravity.START);
        previewLp.x = headLp.width + px(10);
        previewLp.y = headLp.y + px(6);
        try {
            wm.addView(previewWin, previewLp);
        } catch (Exception e) {
            previewWin = null;
            return;
        }
        main.removeCallbacks(hidePreview);
        main.postDelayed(hidePreview, 5000);
    }

    private void removePreview() {
        main.removeCallbacks(hidePreview);
        if (previewWin != null) {
            try {
                wm.removeView(previewWin);
            } catch (Exception ignored) {
                // already gone
            }
            previewWin = null;
        }
    }

    private void removeHead() {
        removePreview();
        dropBin();
        if (headWin != null) {
            try {
                wm.removeView(headWin);
            } catch (Exception ignored) {
                // already gone
            }
            headWin = null;
        }
    }

    // Drag / tap on the folded head.
    private final class DragTouch implements View.OnTouchListener {
        private float sx, sy;
        private int x0, y0;
        private boolean moved;

        @SuppressLint("ClickableViewAccessibility")
        @Override
        public boolean onTouch(View v, MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    if (snapAnim != null) snapAnim.cancel();
                    sx = e.getRawX();
                    sy = e.getRawY();
                    x0 = headLp.x;
                    y0 = headLp.y;
                    moved = false;
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float dx = e.getRawX() - sx, dy = e.getRawY() - sy;
                    if (!moved && Math.hypot(dx, dy) > px(8)) {
                        moved = true;
                        removePreview();
                        showBin();
                    }
                    if (moved) {
                        headLp.x = Math.round(x0 + dx);
                        headLp.y = Math.round(y0 + dy);
                        try {
                            wm.updateViewLayout(headWin, headLp);
                        } catch (Exception ignored) {
                            // gone
                        }
                        setBinHot(overBin());
                    }
                    return true;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    if (!moved) {
                        if (e.getActionMasked() == MotionEvent.ACTION_UP) openChats(heads.isEmpty() ? -1 : heads.get(0).roomId);
                        return true;
                    }
                    boolean drop = overBin();
                    removeBin();
                    if (drop) {
                        closeAll();
                        return true;
                    }
                    snap();
                    return true;
            }
            return false;
        }
    }

    // Glides to the nearer side (before: jumped there).
    private android.animation.ValueAnimator snapAnim;

    private void snap() {
        if (headWin == null || headLp == null) return;
        int sw = getResources().getDisplayMetrics().widthPixels;
        int sh = getResources().getDisplayMetrics().heightPixels;
        onRight = headLp.x + headLp.width / 2 > sw / 2;
        final int x0 = headLp.x, y0 = headLp.y;
        final int x1 = onRight ? sw - headLp.width - px(4) : px(4);
        final int y1 = Math.max(px(40), Math.min(sh - headLp.height - px(120), headLp.y));
        headX = x1;
        headY = y1;
        if (snapAnim != null) snapAnim.cancel();
        snapAnim = android.animation.ValueAnimator.ofFloat(0f, 1f);
        snapAnim.setDuration(220);
        snapAnim.setInterpolator(new android.view.animation.OvershootInterpolator(1.1f));
        final FrameLayout win = headWin;
        snapAnim.addUpdateListener(a -> {
            if (headWin != win || headLp == null) return;
            float t = (float) a.getAnimatedValue();
            headLp.x = Math.round(x0 + (x1 - x0) * t);
            headLp.y = Math.round(y0 + (y1 - y0) * t);
            try {
                wm.updateViewLayout(win, headLp);
            } catch (Exception ignored) {
                // gone
            }
        });
        snapAnim.start();
    }

    // Turned sideways / back: keep the head on the screen.
    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        main.post(() -> {
            headX = -1;
            headY = -1;
            snap();
        });
    }

    private void addBin() {
        if (binWin != null) return;
        FrameLayout f = new FrameLayout(this);
        GradientDrawable shade = new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, new int[] {0x99000000, 0x00000000});
        f.setBackground(shade);
        TextView x = new TextView(this);
        x.setText("✕");
        x.setTextColor(Color.WHITE);
        x.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        x.setGravity(Gravity.CENTER);
        GradientDrawable c = new GradientDrawable();
        c.setShape(GradientDrawable.OVAL);
        c.setColor(0x40FFFFFF);
        c.setStroke(px(2), Color.WHITE);
        x.setBackground(c);
        FrameLayout.LayoutParams xl = new FrameLayout.LayoutParams(px(64), px(64), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        xl.bottomMargin = px(64);
        f.addView(x, xl);
        f.setVisibility(View.GONE);
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, px(260), overlayType(),
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.BOTTOM;
        try {
            wm.addView(f, lp);
            binWin = f;
            binCircle = x;
        } catch (Exception ignored) {
            // no ✕ this time
        }
    }

    private void showBin() {
        if (binWin == null) return;
        setBinHot(false);
        binWin.setAlpha(0f);
        binWin.setVisibility(View.VISIBLE);
        binWin.animate().alpha(1f).setDuration(150).start();
    }

    private void setBinHot(boolean hot) {
        if (binCircle == null) return;
        GradientDrawable c = (GradientDrawable) binCircle.getBackground();
        c.setColor(hot ? 0xD9EF4444 : 0x40FFFFFF);
        binCircle.setScaleX(hot ? 1.2f : 1f);
        binCircle.setScaleY(hot ? 1.2f : 1f);
    }

    private void removeBin() {
        if (binWin != null) binWin.setVisibility(View.GONE);
    }

    private void dropBin() {
        if (binWin != null) {
            try {
                wm.removeView(binWin);
            } catch (Exception ignored) {
                // gone
            }
            binWin = null;
            binCircle = null;
        }
    }

    private boolean overBin() {
        int sw = getResources().getDisplayMetrics().widthPixels;
        int sh = getResources().getDisplayMetrics().heightPixels;
        float cx = headLp.x + headLp.width / 2f, cy = headLp.y + headLp.height / 2f;
        float bx = sw / 2f, by = sh - px(64) - px(32);
        return Math.hypot(cx - bx, cy - by) < px(80);
    }

    // ---- Opened: the row of heads and the chat
    // Smooth, like a phone's own bubble: the chat page is kept loaded between
    // opens (no reload, no white flash), the panel slides up and fades back
    // down, and the keyboard only shrinks the page inside the white panel — the
    // panel itself never jumps, so nothing behind it shows while the keyboard
    // slides in.
    private static final long KEEP_PAGE_MS = 10 * 60 * 1000L;
    private FrameLayout panelView;
    private View dimView;
    private FrameLayout.LayoutParams webLp;
    private boolean folding;
    private long foldedAt;

    @SuppressLint({"SetJavaScriptEnabled", "ClickableViewAccessibility"})
    private void openChats(long roomId) {
        if (heads.isEmpty() || appOnScreen) return;
        removeHead();
        // Tapped again while it was folding away: finish that first.
        if (folding && openWin != null) closeOpenWindow();
        if (openWin == null) {
            openWin = new FrameLayout(this) {
                @Override
                public boolean dispatchKeyEvent(KeyEvent event) {
                    if (event.getKeyCode() == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_UP) {
                        foldUp();
                        return true;
                    }
                    return super.dispatchKeyEvent(event);
                }
            };
            dimView = new View(this);
            dimView.setBackgroundColor(0x99000000);
            dimView.setOnClickListener(v -> foldUp());
            openWin.addView(dimView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            int top = statusBar() + px(8);
            row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.END);
            FrameLayout.LayoutParams rl = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, px(76), Gravity.TOP);
            rl.topMargin = top;
            rl.rightMargin = px(8);
            openWin.addView(row, rl);
            panelView = new FrameLayout(this);
            GradientDrawable pb = new GradientDrawable();
            pb.setColor(Color.WHITE);
            pb.setCornerRadii(new float[] {px(22), px(22), px(22), px(22), 0, 0, 0, 0});
            panelView.setBackground(pb);
            panelView.setClipToOutline(true);
            FrameLayout.LayoutParams pl = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            pl.topMargin = top + px(76);
            openWin.addView(panelView, pl);
            // A page kept from the last open is reused; one folded away for a
            // long time is dropped to give its memory back.
            if (web != null && System.currentTimeMillis() - foldedAt > KEEP_PAGE_MS) {
                web.destroy();
                web = null;
                openRoom = -1;
            }
            if (web == null) {
                web = makeWebView();
                openRoom = -1;
            } else {
                web.onResume();
                setPageHidden(false);
            }
            webLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            panelView.addView(web, webLp);
            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, overlayType(),
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
            // The keyboard must not cover the message box. On Android 11+ an
            // overlay window is not resized for the keyboard (adjustResize does
            // nothing there), so the page's bottom margin follows the keyboard's
            // height from the window insets; the white panel stays where it is.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING;
                openWin.setOnApplyWindowInsetsListener((v, insets) -> {
                    int kb = insets.getInsets(android.view.WindowInsets.Type.ime()).bottom;
                    if (web != null && webLp != null && webLp.bottomMargin != kb) {
                        webLp.bottomMargin = kb;
                        web.setLayoutParams(webLp);
                    }
                    return insets;
                });
            } else {
                lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
            }
            try {
                wm.addView(openWin, lp);
            } catch (Exception e) {
                if (web != null && web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
                openWin = null;
                return;
            }
            openWin.setFocusableInTouchMode(true);
            openWin.requestFocus();
            // Slide in.
            int sh = getResources().getDisplayMetrics().heightPixels;
            dimView.setAlpha(0f);
            dimView.animate().alpha(1f).setDuration(180).start();
            row.setAlpha(0f);
            row.setTranslationY(-px(12));
            row.animate().alpha(1f).translationY(0f).setDuration(200).start();
            panelView.setTranslationY(sh * 0.35f);
            panelView.setAlpha(0f);
            panelView.animate().translationY(0f).alpha(1f).setDuration(240)
                .setInterpolator(new android.view.animation.DecelerateInterpolator(2f)).start();
        }
        folding = false;
        selectRoom(roomId < 0 ? heads.get(0).roomId : roomId);
        updateVisible();
    }

    private void selectRoom(long roomId) {
        Head h = find(roomId);
        if (h == null) return;
        h.unread = 0;
        ChatNotify.clearRoom(this, roomId);
        // Also when the page went ← to its list: the head means that chat.
        if (openRoom != roomId || pageRoom != roomId) {
            openRoom = roomId;
            pageRoom = roomId;
            String base = ChatNotify.baseUrl(this);
            if (base != null) web.loadUrl(base.replaceAll("/+$", "") + "/chat?bubble=1&room=" + roomId);
        }
        updateVisible();
        buildRow();
    }

    // Tells the kept page whether anyone can see it. While folded it must not
    // mark new messages as read (the other person would see blue ticks for a
    // message nobody read); ChatPanel.tsx waits until it is shown again.
    private void setPageHidden(boolean hidden) {
        if (web == null) return;
        try {
            web.evaluateJavascript("window.__chatHeadHidden=" + hidden + ";window.dispatchEvent(new Event('chathead-visibility'));", null);
        } catch (Exception ignored) {
            // page gone
        }
    }

    private void buildRow() {
        if (row == null) return;
        row.removeAllViews();
        // Oldest on the left, the newest on the right — like Messenger.
        for (int i = heads.size() - 1; i >= 0; i--) {
            Head h = heads.get(i);
            LinearLayout col = new LinearLayout(this);
            col.setOrientation(LinearLayout.VERTICAL);
            col.setGravity(Gravity.CENTER_HORIZONTAL);
            FrameLayout tile = new FrameLayout(this);
            ImageView img = new ImageView(this);
            img.setImageBitmap(face(h.roomId, h.name, px(54)));
            img.setElevation(px(4));
            tile.addView(img, new FrameLayout.LayoutParams(px(54), px(54), Gravity.CENTER));
            if (h.unread > 0) {
                TextView b = new TextView(this);
                b.setText(h.unread > 99 ? "99+" : String.valueOf(h.unread));
                b.setTextColor(Color.WHITE);
                b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
                b.setGravity(Gravity.CENTER);
                b.setMinWidth(px(18));
                b.setPadding(px(4), 0, px(4), 0);
                b.setElevation(px(6));
                GradientDrawable bg = new GradientDrawable();
                bg.setColor(0xFFEF4444);
                bg.setCornerRadius(px(9));
                bg.setStroke(px(2), Color.WHITE);
                b.setBackground(bg);
                tile.addView(b, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, px(18), Gravity.TOP | Gravity.END));
            }
            col.addView(tile, new LinearLayout.LayoutParams(px(60), px(60)));
            // The pointer under the open chat's head: a white diamond whose
            // centre sits exactly on the panel's top edge (row is 76dp, the
            // tile 60dp, so 60 + 8 + 16/2 = 76). Its lower half is under the
            // panel, so what shows is a small triangle growing out of the panel
            // toward the head — joined to it, not floating in the dark.
            View tip = new View(this);
            tip.setBackgroundColor(Color.WHITE);
            tip.setRotation(45);
            tip.setVisibility(h.roomId == openRoom ? View.VISIBLE : View.INVISIBLE);
            LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(px(16), px(16));
            tl.topMargin = px(8);
            col.addView(tip, tl);
            col.setContentDescription(h.name);
            final long id = h.roomId;
            col.setOnClickListener(v -> {
                if (id == openRoom) foldUp();
                else selectRoom(id);
            });
            LinearLayout.LayoutParams cl = new LinearLayout.LayoutParams(px(64), ViewGroup.LayoutParams.MATCH_PARENT);
            row.addView(col, cl);
            h.view = col;
        }
    }

    private void foldUp() {
        if (openWin == null) {
            afterFold();
            return;
        }
        if (folding) return;
        folding = true;
        updateVisible();
        final FrameLayout win = openWin;
        int sh = getResources().getDisplayMetrics().heightPixels;
        Runnable done = () -> {
            if (openWin != win) return;
            closeOpenWindow();
            afterFold();
        };
        if (dimView != null) dimView.animate().alpha(0f).setDuration(160).start();
        if (row != null) row.animate().alpha(0f).setDuration(140).start();
        if (panelView != null) {
            panelView.animate().translationY(sh * 0.35f).alpha(0f).setDuration(170)
                .setInterpolator(new android.view.animation.AccelerateInterpolator(1.5f))
                .withEndAction(done).start();
        } else {
            done.run();
        }
    }

    // Takes the chat window off the screen at once; the page is kept for the
    // next open (paused meanwhile).
    private void closeOpenWindow() {
        if (web != null) {
            setPageHidden(true);
            if (web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
            web.onPause();
            foldedAt = System.currentTimeMillis();
        }
        if (openWin != null) {
            try {
                wm.removeView(openWin);
            } catch (Exception ignored) {
                // gone
            }
        }
        openWin = null;
        row = null;
        panelView = null;
        dimView = null;
        webLp = null;
        folding = false;
        updateVisible();
    }

    private void afterFold() {
        if (heads.isEmpty()) {
            closeAll();
            return;
        }
        if (!appOnScreen) showHead();
    }

    private void setAppVisible(boolean visible) {
        appOnScreen = visible;
        if (visible) {
            // The app has its own chat head; ours steps aside.
            if (openWin != null) closeOpenWindow();
            removeBin();
            removeHead();
        } else if (!heads.isEmpty() && openWin == null) {
            showHead();
        }
    }

    private void closeAll() {
        heads.clear();
        removeAllWindows();
        if (web != null) {
            web.destroy();
            web = null;
        }
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void removeAllWindows() {
        removeBin();
        removeHead();
        if (openWin != null) closeOpenWindow();
    }

    private int statusBar() {
        int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : px(24);
    }

    // The chat's round photo (ChatNotify's cache), else its initials.
    private Bitmap face(long roomId, String name, int size) {
        Bitmap src = ChatNotify.faceBitmap(this, roomId);
        if (src == null) src = ChatNotify.initialsBitmap(name, size);
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(out);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        Bitmap scaled = Bitmap.createScaledBitmap(src, size, size, true);
        p.setShader(new BitmapShader(scaled, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        cv.drawCircle(size / 2f, size / 2f, size / 2f - px(1), p);
        Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
        ring.setStyle(Paint.Style.STROKE);
        ring.setStrokeWidth(px(2));
        ring.setColor(Color.WHITE);
        cv.drawCircle(size / 2f, size / 2f, size / 2f - px(1), ring);
        return out;
    }

    // Called by the chat page (any thread). Only our own server's page is
    // ever loaded here (other links open outside), and it can only say
    // "this chat is open": a head is added / switched, nothing else.
    private final class Bridge {
        @JavascriptInterface
        public void roomOpened(String id, String name, String facePath) {
            final long roomId;
            try {
                roomId = Long.parseLong(id);
            } catch (Exception e) {
                return;
            }
            if (roomId <= 0) return;
            final String n = name == null || name.trim().isEmpty() ? "Chat" : (name.length() > 80 ? name.substring(0, 80) : name);
            main.post(() -> onRoomShown(roomId, n, facePath));
        }

        // The page went ← back to its chat list.
        @JavascriptInterface
        public void roomClosed() {
            main.post(() -> {
                pageRoom = -1;
                updateVisible();
            });
        }

        // Download of a chat file: the phone's Save / Share sheet (ChatShare).
        // The panel steps aside first — the sheet would open under it.
        @JavascriptInterface
        public boolean saveFile(String name, String mime, String base64) {
            if (!pageIsOurs.get()) return false;
            Intent share = ChatShare.prepare(ChatHeadService.this, name, mime, base64);
            if (share == null) return false;
            main.post(() -> {
                foldUp();
                try {
                    startActivity(share);
                } catch (Exception ignored) {
                    // nothing can take it
                }
            });
            return true;
        }
    }

    // Whether the panel shows our own server's page (kept up to date on the
    // main thread; the bridge's calls arrive on another one).
    private final java.util.concurrent.atomic.AtomicBoolean pageIsOurs = new java.util.concurrent.atomic.AtomicBoolean(false);

    private void onRoomShown(long roomId, String name, String facePath) {
        if (openWin == null || web == null) return;
        String base = ChatNotify.baseUrl(this);
        String url = web.getUrl();
        if (base == null || url == null || !Uri.parse(base).getHost().equalsIgnoreCase(Uri.parse(url).getHost())) return;
        Head h = find(roomId);
        if (h == null) {
            h = new Head();
            h.roomId = roomId;
            heads.add(0, h);
            openRoom = roomId;
            trimHeads();
        } else if (openRoom != roomId) {
            // Switched to it from the page's list: it becomes the newest, so
            // it is also the one head left when the panel folds. (A head
            // tapped in the row is already openRoom here and stays put.)
            heads.remove(h);
            heads.add(0, h);
        }
        h.name = name;
        h.unread = 0;
        openRoom = roomId;
        pageRoom = roomId;
        ChatNotify.clearRoom(this, roomId);
        updateVisible();
        buildRow();
        // Its photo, if this phone doesn't have it yet.
        if (ChatNotify.faceBitmap(this, roomId) == null && facePath != null && !facePath.isEmpty()) {
            new Thread(() -> {
                if (ChatNotify.loadRoomFace(ChatHeadService.this, roomId, facePath) != null) main.post(this::buildRow);
            }, "chat-head-face").start();
        }
    }

    // ---- The chat page
    @SuppressLint("SetJavaScriptEnabled")
    private WebView makeWebView() {
        WebView w = new WebView(new ContextThemeWrapper(this, android.R.style.Theme_Material_Light_NoActionBar));
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        final String host = ChatNotify.baseUrl(this) == null ? null : Uri.parse(ChatNotify.baseUrl(this)).getHost();
        // The page says which chat it shows (ChatPanel.tsx), so the heads
        // follow a chat opened from its own list.
        w.addJavascriptInterface(new Bridge(), "ChatHeadBridge");
        w.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                pageIsOurs.set(host != null && url != null && host.equalsIgnoreCase(Uri.parse(url).getHost()));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (host != null && host.equalsIgnoreCase(u.getHost())) return false;
                foldUp();
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) {
                    // nothing can open it
                }
                return true;
            }
        });
        w.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                List<String> ok = new ArrayList<>();
                for (String r : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && granted(Manifest.permission.RECORD_AUDIO)) ok.add(r);
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && granted(Manifest.permission.CAMERA)) ok.add(r);
                }
                if (ok.isEmpty()) request.deny();
                else request.grant(ok.toArray(new String[0]));
            }

            // Attach: the chat steps aside while the phone's picker is open
            // (it would sit under our window), then comes back.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                // Hidden is not enough: the full-screen window would still sit
                // over the picker and take its touches, so it lets them through.
                setPanelTouchable(false);
                ChatHeadPickActivity.pick(ChatHeadService.this, params.createIntent(), uris -> main.post(() -> {
                    if (fileCallback != null) fileCallback.onReceiveValue(uris);
                    fileCallback = null;
                    setPanelTouchable(true);
                }));
                return true;
            }
        });
        return w;
    }

    private void setPanelTouchable(boolean on) {
        if (openWin == null) return;
        openWin.setVisibility(on ? View.VISIBLE : View.GONE);
        try {
            WindowManager.LayoutParams lp = (WindowManager.LayoutParams) openWin.getLayoutParams();
            int off = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
            lp.flags = on ? (lp.flags & ~off) : (lp.flags | off);
            wm.updateViewLayout(openWin, lp);
        } catch (Exception ignored) {
            // gone
        }
    }

    private boolean granted(String p) {
        return ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED;
    }
}
