/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// jsPDF's doc.save() works by faking a click on an <a download> link — that's
// how every "Export PDF" button on the web build gets its file into Downloads.
// That trick doesn't exist inside a Capacitor Android WebView (there's no
// browser download manager to hand the blob to), so on the APK the button
// looked like it did nothing: no error, no file, no toast.
//
// Fix: detect native Capacitor at runtime. When native, write the PDF into the
// app's cache directory and hand it to the OS Share sheet instead — the user
// picks "Save to Downloads", Drive, WhatsApp, etc. On the ordinary web build
// (or in a plain browser tab hitting the same server URL) Capacitor's web shim
// reports isNativePlatform() === false, so this just falls through to the
// normal doc.save() download, unchanged.
//
// Requires @capacitor/core, @capacitor/filesystem, and @capacitor/share to be
// installed (npm install @capacitor/core @capacitor/filesystem @capacitor/share)
// before `npm run build` — they're already listed in package.json.

import type jsPDFType from "jspdf";

export async function isNativePlatform(): Promise<boolean> {
  try {
    const { Capacitor } = await import("@capacitor/core");
    return Capacitor.isNativePlatform();
  } catch {
    // @capacitor/core not installed/loadable (e.g. plain web-only checkout) —
    // treat as "not native" and let the caller fall back to doc.save().
    return false;
  }
}

/**
 * Saves a jsPDF document. On the Android APK this writes the PDF to cache and
 * opens the native Share sheet; everywhere else it's a normal browser download.
 */
export async function savePdfCrossPlatform(
  doc: jsPDFType,
  filename: string,
): Promise<void> {
  if (await isNativePlatform()) {
    try {
      const { Filesystem, Directory } = await import("@capacitor/filesystem");
      const { Share } = await import("@capacitor/share");

      // jsPDF hands back the PDF bytes as a data URI string — strip the
      // "data:application/pdf;filename=...;base64," prefix to get raw base64.
      const base64Data = doc.output("datauristring").split(",")[1];

      const written = await Filesystem.writeFile({
        path: filename,
        data: base64Data,
        directory: Directory.Cache,
      });

      await Share.share({
        title: filename,
        url: written.uri,
        dialogTitle: `Save or share ${filename}`,
      });
      return;
    } catch (err) {
      // Permission denial, no share target, etc. — don't leave the user with
      // a silent failure, fall back to the (likely also silent, but at least
      // unchanged/familiar) web download path below.
      console.error(
        "Native PDF save failed, falling back to browser download:",
        err,
      );
    }
  }

  doc.save(filename);
}

/**
 * Saves an Excel workbook (SheetJS). XLSX.writeFile() fakes an <a download>
 * click like jsPDF does, which the Android APK's WebView drops (and the
 * iPhone app's WKWebView too) — so on the apps the file goes to the cache
 * directory and the Share sheet ("Save to Files / Downloads", Drive,
 * WhatsApp…); in a browser (and an iPhone Home Screen web app) it is the
 * normal download.
 */
export async function saveWorkbookCrossPlatform(wb: any, filename: string): Promise<void> {
  const XLSX = await import("xlsx");
  if (await isNativePlatform()) {
    try {
      const { Filesystem, Directory } = await import("@capacitor/filesystem");
      const { Share } = await import("@capacitor/share");
      const data = XLSX.write(wb, { bookType: "xlsx", type: "base64" });
      const written = await Filesystem.writeFile({ path: filename, data, directory: Directory.Cache });
      await Share.share({ title: filename, url: written.uri, dialogTitle: `Save or share ${filename}` });
      return;
    } catch (err) {
      console.error("Native Excel save failed, falling back to browser download:", err);
    }
  }
  XLSX.writeFile(wb, filename);
}

/**
 * Saves any file the app fetched (an attachment). On the apps it goes to the
 * cache directory and the Share sheet (an <a download> click does nothing in
 * the Android WebView); in a browser it is the normal download.
 */
export async function saveBlobCrossPlatform(blob: Blob, filename: string): Promise<void> {
  const name = (filename || "attachment").replace(/[\\/:*?"<>|]+/g, "_");
  if (await isNativePlatform()) {
    try {
      const { Filesystem, Directory } = await import("@capacitor/filesystem");
      const { Share } = await import("@capacitor/share");
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1] || "");
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
      const written = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache });
      await Share.share({ title: name, url: written.uri, dialogTitle: `Save or share ${name}` });
      return;
    } catch (err) {
      console.error("Native file save failed, falling back to browser download:", err);
    }
  }
  // Inside the Android chat head / bubble (plain WebViews, no Capacitor): a
  // blob download does nothing there, so the file goes to the app, which opens
  // the phone's Save / Share sheet (ChatShare.java).
  const bridge = (window as unknown as { ChatHeadBridge?: { saveFile?: (n: string, m: string, b: string) => boolean } }).ChatHeadBridge;
  if (bridge?.saveFile) {
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1] || "");
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
      if (bridge.saveFile(name, blob.type || "application/octet-stream", data)) return;
    } catch (err) {
      console.error("Chat head file save failed:", err);
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
