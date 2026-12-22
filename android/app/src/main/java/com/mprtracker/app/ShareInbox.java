package com.mprtracker.app;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Parcelable;
import android.provider.OpenableColumns;
import android.util.Log;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

// What another app shared into Credence Chat (ShareToChat), kept until the page
// has sent it or it is cancelled. The files are copied into the app's cache at
// once: the right to read them ends when the app's screen closes, and the
// person may still have to sign in. One share at a time — a new one replaces
// the old. A share left behind goes after a day.
final class ShareInbox {
    private ShareInbox() {}

    static final int MAX_FILES = 30; // MAX_ATTACH_FILES in ChatAttachPreview.tsx
    static final long MAX_BYTES = 50L * 1024 * 1024; // MAX_CHAT_ATTACHMENT_BYTES in ChatRoutes.ts
    private static final int MAX_TEXT = 4000;
    private static final long KEEP_MS = 24 * 60 * 60 * 1000L;

    static final String EXTRA_SHARE_ID = "com.mprtracker.app.SHARE_ID";
    static final String EXTRA_TEXT = "com.mprtracker.app.SHARE_TEXT";
    static final String EXTRA_TOTAL = "com.mprtracker.app.SHARE_TOTAL";

    private static final String DIR = "chat_inbox";
    private static final String STATE = "share.json";
    private static final String PREFS = "chat_inbox";

    // The share being shown: { id, ready, text, total, files: [{ name, mime, size, problem? }] }
    private static JSObject current = null;

    // ---- What was shared ----

    // The files of a Share, those another app may hand over (see allowed).
    @SuppressWarnings("deprecation")
    static List<Uri> urisOf(Context c, Intent src) {
        List<Uri> found = new ArrayList<>();
        try {
            if (Intent.ACTION_SEND_MULTIPLE.equals(src.getAction())) {
                ArrayList<Parcelable> many = src.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (many != null) for (Parcelable p : many) if (p instanceof Uri) found.add((Uri) p);
            } else {
                Parcelable one = src.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one instanceof Uri) found.add((Uri) one);
            }
        } catch (RuntimeException ignored) {
            // not the kind of extra it says it is
        }
        ClipData clip = src.getClipData();
        if (found.isEmpty() && clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) found.add(u);
            }
        }
        List<Uri> out = new ArrayList<>();
        for (Uri u : found) if (allowed(c, u)) out.add(u);
        return out;
    }

    // Only content:// — a file:// path would be opened with this app's own
    // rights, so another app could name one of our private files. Of our own
    // files only the cache copies that "Share…" in the app itself hands out.
    private static boolean allowed(Context c, Uri u) {
        if (!ContentResolver.SCHEME_CONTENT.equals(u.getScheme()) || u.getAuthority() == null) return false;
        String host = u.getAuthority();
        // "10@media" is the same provider for another profile (work profile).
        host = host.substring(host.lastIndexOf('@') + 1);
        if (!host.equals(c.getPackageName()) && !host.startsWith(c.getPackageName() + ".")) return true;
        List<String> path = u.getPathSegments();
        return path.size() > 1 && path.get(0).equals("my_cache_images") && !path.contains("..") && !path.contains(DIR);
    }

    static String textOf(Intent src) {
        CharSequence t = null;
        try {
            t = src.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (t == null || t.toString().trim().isEmpty()) t = src.getStringExtra(Intent.EXTRA_SUBJECT);
        } catch (RuntimeException ignored) {
            // no text
        }
        String s = t == null ? "" : t.toString().trim();
        return s.length() > MAX_TEXT ? s.substring(0, MAX_TEXT) : s;
    }

    // ---- Taking it in ----

    // AppActivity, opened by ShareToChat.
    static void receive(Context context, Intent intent) {
        if (intent == null || !intent.hasExtra(EXTRA_SHARE_ID)) return;
        final Context c = context.getApplicationContext();
        final String id = intent.getStringExtra(EXTRA_SHARE_ID);
        intent.removeExtra(EXTRA_SHARE_ID);
        // The app opened again from Recent apps comes with the same intent:
        // that share has been dealt with.
        if (id == null || id.equals(c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("last", null))) return;
        // Switched off for this account (AppActivity can be started directly).
        if (!ShareInPlugin.isEnabled(c)) return;
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("last", id).apply();

        final List<Uri> uris = new ArrayList<>();
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount() && uris.size() < MAX_FILES; i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null && allowed(c, u)) uris.add(u);
            }
        }
        final String text = intent.getStringExtra(EXTRA_TEXT);
        final JSObject share = new JSObject();
        share.put("id", id);
        share.put("ready", uris.isEmpty());
        share.put("text", text == null ? "" : text);
        share.put("total", Math.max(uris.size(), intent.getIntExtra(EXTRA_TOTAL, 0)));
        share.put("files", new JSArray());
        synchronized (ShareInbox.class) {
            current = share;
        }
        ShareInPlugin.changed();
        new Thread(() -> copyAll(c, id, share, uris), "share-inbox").start();
    }

    private static void copyAll(Context c, String id, JSObject share, List<Uri> uris) {
        File dir = new File(c.getCacheDir(), DIR);
        wipe(dir);
        dir.mkdirs();
        JSArray files = new JSArray();
        for (int i = 0; i < uris.size(); i++) {
            if (!isCurrent(id)) { // cancelled, or another share came
                File[] mine = dir.listFiles((d, n) -> n.startsWith(id + "-"));
                if (mine != null) for (File f : mine) f.delete();
                return;
            }
            files.put(copyOne(c, uris.get(i), new File(dir, id + "-" + i)));
        }
        synchronized (ShareInbox.class) {
            if (!isCurrent(id)) return;
            JSObject done = new JSObject();
            done.put("id", id);
            done.put("ready", true);
            done.put("text", share.getString("text", ""));
            done.put("total", share.getInteger("total", uris.size()));
            done.put("files", files);
            done.put("at", System.currentTimeMillis());
            current = done;
            try (FileOutputStream o = new FileOutputStream(new File(dir, STATE))) {
                o.write(done.toString().getBytes(StandardCharsets.UTF_8));
            } catch (Exception e) {
                Log.w("ShareInbox", "could not note the share: " + e);
            }
        }
        ShareInPlugin.changed();
    }

    private static JSObject copyOne(Context c, Uri uri, File to) {
        JSObject f = new JSObject();
        String name = null;
        long size = -1;
        String mime = null;
        ContentResolver cr = c.getContentResolver();
        try {
            mime = cr.getType(uri);
        } catch (Exception ignored) {}
        try (Cursor q = cr.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (q != null && q.moveToFirst()) {
                int n = q.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int s = q.getColumnIndex(OpenableColumns.SIZE);
                if (n >= 0 && !q.isNull(n)) name = q.getString(n);
                if (s >= 0 && !q.isNull(s)) size = q.getLong(s);
            }
        } catch (Exception ignored) {}
        name = goodName(name == null ? uri.getLastPathSegment() : name, mime);
        if (mime == null || mime.isEmpty() || mime.contains("*") || mime.equals("application/octet-stream")) {
            String byName = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extOf(name));
            mime = byName != null ? byName : "application/octet-stream";
        }
        f.put("name", name);
        f.put("mime", mime);
        if (size > MAX_BYTES) {
            f.put("size", size);
            f.put("problem", "big");
            return f;
        }
        long got = 0;
        try (InputStream in = cr.openInputStream(uri); FileOutputStream out = new FileOutputStream(to)) {
            if (in == null) throw new Exception("nothing to read");
            byte[] buf = new byte[256 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                got += n;
                if (got > MAX_BYTES) break;
                out.write(buf, 0, n);
            }
        } catch (Throwable e) {
            Log.w("ShareInbox", "could not read a shared file: " + e);
            to.delete();
            f.put("size", Math.max(size, 0));
            f.put("problem", "unreadable");
            return f;
        }
        f.put("size", got);
        if (got > MAX_BYTES) f.put("problem", "big");
        else if (got == 0) f.put("problem", "unreadable");
        if (f.has("problem")) to.delete();
        return f;
    }

    private static String extOf(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT);
    }

    private static String goodName(String raw, String mime) {
        String n = raw == null ? "" : raw.substring(raw.lastIndexOf('/') + 1).replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]+", "_").trim();
        if (n.isEmpty()) n = "file";
        if (extOf(n).isEmpty() && mime != null) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            if (ext != null) n = n + "." + ext;
        }
        return n.length() > 150 ? n.substring(n.length() - 150) : n;
    }

    // ---- For the page (ShareInPlugin) ----

    private static synchronized boolean isCurrent(String id) {
        return current != null && id.equals(current.getString("id"));
    }

    // The waiting share, or null. After the app was closed it is read back
    // from the cache (it may be waiting for a sign-in).
    static synchronized JSObject get(Context c) {
        if (current != null) return current;
        File f = new File(new File(c.getCacheDir(), DIR), STATE);
        if (!f.exists()) return null;
        try {
            JSObject s = JSObject.fromJSONObject(new JSONObject(new String(readAll(f), StandardCharsets.UTF_8)));
            if (System.currentTimeMillis() - s.optLong("at", 0) < KEEP_MS) {
                current = s;
                return s;
            }
        } catch (Exception ignored) {
            // half-written: as if nothing was shared
        }
        wipe(new File(c.getCacheDir(), DIR));
        return null;
    }

    private static byte[] readAll(File f) throws Exception {
        try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    // The copy of one of the share's files, or null.
    static synchronized File file(Context c, String id, int index) {
        if (id == null || index < 0 || index >= MAX_FILES || !isCurrent(id)) return null;
        File f = new File(new File(c.getCacheDir(), DIR), id + "-" + index);
        return f.isFile() ? f : null;
    }

    static synchronized void clear(Context c, String id) {
        if (id != null && !isCurrent(id)) return; // a newer share is there
        current = null;
        wipe(new File(c.getCacheDir(), DIR));
    }

    private static void wipe(File dir) {
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
    }
}
