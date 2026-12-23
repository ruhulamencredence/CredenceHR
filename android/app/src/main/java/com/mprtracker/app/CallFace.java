package com.mprtracker.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.os.Handler;
import android.os.Looper;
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
