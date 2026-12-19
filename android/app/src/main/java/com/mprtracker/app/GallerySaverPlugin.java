package com.mprtracker.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

// "Download" in the app's chat (Messenger's way, 19 Dec 2026): the file goes
// straight onto the phone instead of into the Save / Share sheet.
//   - a photo -> Gallery, Pictures/CredenceHR
//   - a video -> Gallery, Movies/CredenceHR
//   - anything else (PDF, Excel…) -> Download/CredenceHR
// The page first writes the file into the app's cache (Capacitor Filesystem,
// as before) and hands over its path; only files in the app's own cache are
// taken, and the cache copy is removed afterwards. Android 10 and later need
// no permission for this (MediaStore); Android 7-9 ask once for storage.
// The page keeps the Share sheet for "Share…" (src/lib/saveFile.ts).
@CapacitorPlugin(
    name = "GallerySaver",
    permissions = { @Permission(strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }, alias = "storage") }
)
public class GallerySaverPlugin extends Plugin {
    private static final String FOLDER = "CredenceHR";

    @PluginMethod
    public void save(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storageAnswered");
            return;
        }
        run(call);
    }

    @PermissionCallback
    private void storageAnswered(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) run(call);
        else call.reject("Storage permission was not given", "PERMISSION_DENIED");
    }

    private void run(PluginCall call) {
        new Thread(() -> {
            try {
                JSObject out = saveNow(getContext(), call.getString("path"), call.getString("name"), call.getString("mime"));
                call.resolve(out);
            } catch (Throwable e) {
                Log.w("GallerySaver", "save failed: " + e);
                call.reject(e.getMessage() == null ? "Could not save the file" : e.getMessage());
            }
        }).start();
    }

    // The place a file of this type goes.
    private static String kind(String mime) {
        if (mime.startsWith("image/")) return "image";
        if (mime.startsWith("video/")) return "video";
        return "file";
    }

    private static JSObject saveNow(Context c, String path, String name, String mime) throws Exception {
        if (path == null) throw new IllegalArgumentException("No file");
        File src = new File(Uri.parse(path).getPath() == null ? path : Uri.parse(path).getPath());
        // Only a file the page itself put in this app's cache.
        String cache = c.getCacheDir().getCanonicalPath() + File.separator;
        if (!src.getCanonicalPath().startsWith(cache) || !src.isFile()) throw new SecurityException("Not a file from the app's cache");
        String safe = (name == null || name.trim().isEmpty() ? src.getName() : name.trim()).replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]+", "_");
        if (safe.length() > 120) safe = safe.substring(safe.length() - 120);
        String type = mime == null || !mime.matches("^[\\w.+-]+/[\\w.+-]+$") ? "application/octet-stream" : mime.toLowerCase();
        String k = kind(type);
        Uri uri;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = c.getContentResolver();
            Uri table;
            String dir;
            if (k.equals("image")) { table = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY); dir = Environment.DIRECTORY_PICTURES; }
            else if (k.equals("video")) { table = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY); dir = Environment.DIRECTORY_MOVIES; }
            else { table = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY); dir = Environment.DIRECTORY_DOWNLOADS; }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
            v.put(MediaStore.MediaColumns.MIME_TYPE, type);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, dir + "/" + FOLDER);
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            uri = cr.insert(table, v);
            if (uri == null) throw new IllegalStateException("Could not save the file");
            try (InputStream in = new FileInputStream(src); OutputStream o = cr.openOutputStream(uri)) {
                if (o == null) throw new IllegalStateException("Could not save the file");
                copy(in, o);
            } catch (Exception e) {
                cr.delete(uri, null, null);
                throw e;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
        } else {
            String dir = k.equals("image") ? Environment.DIRECTORY_PICTURES : k.equals("video") ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS;
            File folder = new File(Environment.getExternalStoragePublicDirectory(dir), FOLDER);
            if (!folder.isDirectory() && !folder.mkdirs()) throw new IllegalStateException("Could not make the folder");
            File out = unique(folder, safe);
            try (InputStream in = new FileInputStream(src); OutputStream o = new FileOutputStream(out)) {
                copy(in, o);
            }
            MediaScannerConnection.scanFile(c, new String[] { out.getAbsolutePath() }, new String[] { type }, null);
            uri = FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", out);
        }
        //noinspection ResultOfMethodCallIgnored
        src.delete();
        JSObject res = new JSObject();
        res.put("uri", uri.toString());
        res.put("kind", k);
        res.put("mime", type);
        return res;
    }

    private static File unique(File folder, String name) {
        File f = new File(folder, name);
        if (!f.exists()) return f;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            f = new File(folder, base + " (" + i + ")" + ext);
            if (!f.exists()) return f;
        }
        return new File(folder, base + "-" + System.currentTimeMillis() + ext);
    }

    private static void copy(InputStream in, OutputStream o) throws Exception {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
    }

    // "View" on the "Saved" notice: opens the saved file in the phone's
    // Gallery / Files app. Only our own saved files (a content:// address).
    @PluginMethod
    public void open(PluginCall call) {
        String u = call.getString("uri");
        String mime = call.getString("mime", "*/*");
        if (u == null || !u.startsWith("content://")) {
            call.reject("No file");
            return;
        }
        try {
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(u), mime);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(view);
            call.resolve();
        } catch (Throwable e) {
            call.reject("No app can open this file");
        }
    }
}
