package com.mprtracker.app;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;

// "Download" for a chat file inside the chat head / Android bubble
// (ChatHeadService, ChatBubbleActivity). Those are plain WebViews without the
// app's file plugins, and a web page's blob download does nothing there, so
// the page hands the file over (saveFile in their JavaScript bridge) and the
// phone's Save / Share sheet opens for it — the same as the app itself does.
final class ChatShare {
    private ChatShare() {}

    // A chat file is at most 50 MB; as text it is a third bigger again.
    static final int MAX_BYTES = 50 * 1024 * 1024;

    // Writes the file into the app's cache and returns an intent for the
    // phone's share sheet, or null. Call off the main thread.
    static Intent prepare(Context c, String name, String mime, String base64) {
        try {
            if (base64 == null || base64.length() > MAX_BYTES / 3 * 4 + 8) return null;
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            String safe = (name == null || name.trim().isEmpty() ? "attachment" : name.trim()).replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]+", "_");
            if (safe.length() > 120) safe = safe.substring(safe.length() - 120);
            File dir = new File(c.getCacheDir(), "chat_share");
            dir.mkdirs();
            // Old ones go; only the last few minutes' files are kept.
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 30 * 60 * 1000L) f.delete();
            File out = new File(dir, safe);
            try (FileOutputStream o = new FileOutputStream(out)) {
                o.write(bytes);
            }
            Uri uri = FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", out);
            String type = mime == null || mime.isEmpty() || !mime.matches("^[\\w.+-]+/[\\w.+-]+$") ? "application/octet-stream" : mime;
            Intent send = new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newRawUri(safe, uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Save or share " + safe);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return chooser;
        } catch (Throwable e) {
            Log.w("ChatShare", "save failed: " + e);
            return null;
        }
    }
}
