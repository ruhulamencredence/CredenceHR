package com.mprtracker.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.TextView;
import androidx.core.graphics.drawable.RoundedBitmapDrawable;
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory;

// The caller's profile photo on the phone's own call screens
// (IncomingCallActivity, NativeCallActivity) and the ringing notification.
// The copy kept on this phone (ChatNotify's chat_faces) shows at once, even an
// old one; a fresh one comes in behind it. A phone woken by the call may not
// have its network yet, so a failed download is tried again while it rings.
final class CallFace {

    interface Got {
        void face(Bitmap square);   // on the main thread; may come twice (kept copy, then fresh)
    }

    private static final long[] WAIT_MS = { 0, 1500, 3000, 6000 };
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private CallFace() {}

    static void load(Context context, String userId, Got got) {
        if (userId == null || !userId.matches("\\d+")) return;
        final Context c = context.getApplicationContext();
        new Thread(() -> {
            Bitmap kept = ChatNotify.keptUserFace(c, userId);
            if (kept != null) MAIN.post(() -> got.face(kept));
            for (long wait : WAIT_MS) {
                try {
                    if (wait > 0) Thread.sleep(wait);
                } catch (InterruptedException e) {
                    return;
                }
                if (ChatNotify.userHasNoFace(c, userId)) return;
                Bitmap fresh = ChatNotify.userFace(c, userId);
                if (fresh != null) {
                    MAIN.post(() -> got.face(fresh));
                    return;
                }
            }
        }, "call-face").start();
    }

    // ---- The background, the same as the app's own call screen (.call-bg and
    // CallBackdrop): warm charcoal with a soft orange light at the top, and the
    // person's photo, blurred and darkened, once it is here.
    static final int DARK = 0xFF1B1512;

    static void backdrop(View root, String userId) {
        GradientDrawable plain = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[] { 0xFF58311B, 0xFF2A1D15, DARK, DARK });
        root.setBackground(plain);
        load(root.getContext(), userId, bmp -> {
            int w = root.getWidth() > 0 ? root.getWidth() : root.getResources().getDisplayMetrics().widthPixels;
            int h = root.getHeight() > 0 ? root.getHeight() : root.getResources().getDisplayMetrics().heightPixels;
            Drawable photo = new BitmapDrawable(root.getResources(), blurred(bmp, w, h));
            Drawable shade = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[] { 0x8C17120F, 0x9917120F, 0xD917120F });
            root.setBackground(new LayerDrawable(new Drawable[] { photo, shade }));
        });
    }

    // A tiny copy averaged a few times, then stretched to the screen's shape:
    // a soft blur on every Android version, in a few milliseconds.
    private static Bitmap blurred(Bitmap src, int w, int h) {
        final int n = 48;
        final int r = 5;
        int[] a = new int[n * n];
        Bitmap.createScaledBitmap(src, n, n, true).getPixels(a, 0, n, 0, 0, n, n);
        for (int pass = 0; pass < 6; pass++) {
            int[] b = new int[n * n];
            boolean across = pass % 2 == 0;
            for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) {
                int red = 0, green = 0, blue = 0;
                for (int k = -r; k <= r; k++) {
                    int at = Math.max(0, Math.min(n - 1, (across ? x : y) + k));
                    int p = across ? a[y * n + at] : a[at * n + x];
                    red += Color.red(p);
                    green += Color.green(p);
                    blue += Color.blue(p);
                }
                int c = 2 * r + 1;
                b[y * n + x] = Color.rgb(red / c, green / c, blue / c);
            }
            a = b;
        }
        Bitmap small = Bitmap.createBitmap(a, n, n, Bitmap.Config.ARGB_8888);
        int outW = 240;
        int outH = Math.max(1, Math.min(960, outW * h / Math.max(1, w)));
        Bitmap out = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888);
        int cut = Math.max(1, Math.min(n, n * outW / outH));
        int left = (n - cut) / 2;
        new Canvas(out).drawBitmap(small, new Rect(left, 0, left + cut, n), new Rect(0, 0, outW, outH), new Paint(Paint.FILTER_BITMAP_FLAG));
        return out;
    }

    // The initials circle of a call screen becomes the photo once it is here.
    static void into(TextView circle, String userId) {
        load(circle.getContext(), userId, bmp -> {
            int ring = Math.round(4 * circle.getResources().getDisplayMetrics().density);
            GradientDrawable edge = new GradientDrawable();
            edge.setShape(GradientDrawable.OVAL);
            edge.setColor(Color.parseColor("#33FFFFFF"));
            RoundedBitmapDrawable photo = RoundedBitmapDrawableFactory.create(circle.getResources(), bmp);
            photo.setCircular(true);
            LayerDrawable both = new LayerDrawable(new Drawable[] { edge, photo });
            both.setLayerInset(1, ring, ring, ring, ring);
            circle.setText("");
            circle.setBackground(both);
        });
    }
}
