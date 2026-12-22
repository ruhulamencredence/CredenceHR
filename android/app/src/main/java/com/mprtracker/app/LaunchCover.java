package com.mprtracker.app;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Outline;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;

// The orange screen with the tapped icon's own logo, over the page while it
// changes between the full app and Chat only. Android puts the app back on
// screen as it was left, and the page needs a moment to change: without the
// cover the previous screen showed for about half a second (22 Dec).
// The page says when the new screen is drawn (ChatAppPlugin.coverDone); after
// maxMs the cover leaves by itself, so it can never stay on.
// Main thread only.
final class LaunchCover {
    // Same orange and tile size as the opening screen (styles.xml, splash_logo.xml).
    private static final int ORANGE = Color.parseColor("#F47920");
    private static final long FADE_MS = 140;

    private final Activity activity;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private FrameLayout view;
    private String mode;
    // Goes up with every show / hide, so a late answer for an older cover is ignored.
    private int turn = 0;

    LaunchCover(Activity activity) {
        this.activity = activity;
    }

    boolean showing() {
        return view != null;
    }

    void show(String newMode, long maxMs) {
        remove();
        android.util.Log.i("CoverT", "show "+newMode);
        mode = newMode;
        final boolean chat = "chat".equals(newMode);
        float density = activity.getResources().getDisplayMetrics().density;
        float widthDp = activity.getResources().getConfiguration().screenWidthDp;
        int size = Math.round(Math.max(95f, Math.min(140f, widthDp * 0.31f)) * density);

        FrameLayout cover = new FrameLayout(activity);
        cover.setBackgroundColor(ORANGE);
        cover.setClickable(true); // no taps through to the page under it
        cover.setElevation(100 * density);
        cover.setOutlineProvider(null);

        ImageView logo = new ImageView(activity);
        logo.setImageResource(chat ? R.drawable.splash_chat_tile : R.drawable.splash_logo_tile);
        logo.setContentDescription(activity.getString(chat ? R.string.chat_app_name : R.string.title_activity_main));
        if (chat) {
            // An orange tile on orange: a soft shadow lifts it off.
            logo.setElevation(8 * density);
            logo.setOutlineProvider(new ViewOutlineProvider() {
                @Override
                public void getOutline(View v, Outline o) {
                    o.setRoundRect(0, 0, v.getWidth(), v.getHeight(), v.getWidth() * 0.23f);
                }
            });
        }
        cover.addView(logo, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        ((ViewGroup) activity.getWindow().getDecorView()).addView(cover, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        view = cover;
        final int mine = turn;
        handler.postDelayed(() -> { if (mine == turn) fade(); }, maxMs);
    }

    // The page has the screen for this icon ready: once the WebView has really
    // drawn it, the cover goes. An answer for the other icon (a quick second
    // tap) is not for this cover.
    void done(String doneMode, WebView web) {
        android.util.Log.i("CoverT", "done "+doneMode+" showing="+(view!=null));
        if (view == null || !mode.equals(doneMode)) return;
        final int mine = turn;
        if (web == null) {
            fade();
            return;
        }
        web.postVisualStateCallback(mine, new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long requestId) {
                if (mine == turn) fade();
            }
        });
    }

    private void fade() {
        final FrameLayout v = view;
        if (v == null) return;
        android.util.Log.i("CoverT", "fade");
        view = null;
        turn++;
        v.animate().alpha(0f).setDuration(FADE_MS).withEndAction(() -> detach(v)).start();
    }

    // Away at once (a call or a chat notification opened the app, the offline page).
    void remove() {
        turn++;
        final FrameLayout v = view;
        view = null;
        if (v != null) { android.util.Log.i("CoverT", "removed"); detach(v); }
    }

    private static void detach(View v) {
        ViewGroup p = (ViewGroup) v.getParent();
        if (p != null) p.removeView(v);
    }
}
