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
 * opens the native Share sheet; in a browser it opens in a new tab with a
 * Download button (a plain download when the tab is blocked).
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

  // In a browser: open the PDF in a new tab (the browser's PDF viewer with a
  // Download button — showPdfInTab) so the user looks at it first and saves it
  // only if they want. The click that started the export still counts for a
  // few seconds, so the tab opens even after the report was fetched / built;
  // if the browser blocks it anyway (or the export took too long), the PDF is
  // downloaded as before.
  const tab = openPdfTabNow();
  if (tab) {
    try {
      showPdfInTab(tab, doc, filename);
      return;
    } catch (err) {
      console.error("Opening the PDF in a tab failed, downloading instead:", err);
      try {
        tab.close();
      } catch {
        /* already gone */
      }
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

const blobBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

const safeName = (filename: string) => (filename || "attachment").replace(/[\\/:*?"<>|]+/g, "_");

// The app's own Android plugin (GallerySaverPlugin.java): a file in the app's
// cache -> the phone's Gallery (photos, videos) or Download folder (others).
// Only in an Android app new enough to have it; an older app / iPhone keep the
// Share sheet.
type GallerySaver = {
  save(o: { path: string; name: string; mime: string }): Promise<{ uri: string; kind: "image" | "video" | "file"; mime: string }>;
  open(o: { uri: string; mime: string }): Promise<void>;
};
// Kept inside an object: a Capacitor plugin answers *every* property, `then`
// included, so an async function returning the plugin itself is taken for a
// promise and its `await` never ends (the first build's Download did nothing).
let gallerySaver: { plugin: GallerySaver } | null | undefined;
async function getGallerySaver(): Promise<{ plugin: GallerySaver } | null> {
  if (gallerySaver !== undefined) return gallerySaver;
  try {
    const { Capacitor, registerPlugin } = await import("@capacitor/core");
    gallerySaver = Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("GallerySaver") ? { plugin: registerPlugin<GallerySaver>("GallerySaver") } : null;
  } catch {
    gallerySaver = null;
  }
  return gallerySaver;
}

// A short notice at the bottom ("Saved to Gallery · View"), liquid-glass, gone after 4 s.
function showSavedNotice(text: string, onView?: () => void) {
  document.getElementById("saved-notice")?.remove();
  const wrap = document.createElement("div");
  wrap.id = "saved-notice";
  wrap.setAttribute("role", "status");
  wrap.style.cssText =
    "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(96px + var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px)));z-index:2147483000;max-width:calc(100vw - 32px)";
  const card = document.createElement("div");
  card.className = "liquid-glass liquid-glass-in rounded-full flex items-center gap-2 pl-2 pr-4 py-2 text-sm font-semibold text-slate-900";
  const tick = document.createElement("span");
  tick.className = "w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs shrink-0";
  tick.textContent = "✓";
  const label = document.createElement("span");
  label.textContent = text;
  card.append(tick, label);
  if (onView) {
    const view = document.createElement("button");
    view.type = "button";
    view.className = "ml-1 text-violet-700 font-semibold";
    view.textContent = "View";
    view.onclick = () => {
      wrap.remove();
      onView();
    };
    card.append(view);
  }
  wrap.append(card);
  document.body.append(wrap);
  window.setTimeout(() => wrap.remove(), 4000);
}

/**
 * Saves any file the app fetched (an attachment). In the Android app it goes
 * straight onto the phone — a photo / video into the Gallery (CredenceHR
 * album), anything else into Download/CredenceHR — with a "Saved" notice
 * (Messenger's way, 19 Dec 2026). An older Android app and the iPhone app use
 * the Share sheet (an <a download> click does nothing in the app's WebView);
 * in a browser it is the normal download. "Share…" is shareBlobCrossPlatform.
 */
export async function saveBlobCrossPlatform(blob: Blob, filename: string): Promise<void> {
  const name = safeName(filename);
  if (await isNativePlatform()) {
    try {
      const { Filesystem, Directory } = await import("@capacitor/filesystem");
      const data = await blobBase64(blob);
      const written = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache });
      const saver = (await getGallerySaver())?.plugin;
      if (saver) {
        try {
          const saved = await saver.save({ path: written.uri, name, mime: blob.type || "application/octet-stream" });
          showSavedNotice(saved.kind === "file" ? "Saved to Downloads" : "Saved to Gallery", () => void saver.open({ uri: saved.uri, mime: saved.mime }).catch(() => {}));
          return;
        } catch (err) {
          // Storage not allowed (Android 7-9) or the phone refused: the Share sheet still works.
          console.warn("Saving onto the phone failed, opening the Share sheet:", err);
        }
      }
      const { Share } = await import("@capacitor/share");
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

/** True in an Android app that can save straight into the Gallery (GallerySaverPlugin). */
export async function canSaveToGallery(): Promise<boolean> {
  return (await isNativePlatform()) && !!(await getGallerySaver());
}

/**
 * "Share…": the phone's Share sheet (WhatsApp, Drive, Gmail…) for a file the
 * app fetched — what Download did before it saved straight onto the phone.
 * Outside the apps it is the normal download.
 */
export async function shareBlobCrossPlatform(blob: Blob, filename: string): Promise<void> {
  const name = safeName(filename);
  if (await isNativePlatform()) {
    try {
      const { Filesystem, Directory } = await import("@capacitor/filesystem");
      const { Share } = await import("@capacitor/share");
      const written = await Filesystem.writeFile({ path: name, data: await blobBase64(blob), directory: Directory.Cache });
      await Share.share({ title: name, url: written.uri, dialogTitle: `Share ${name}` });
      return;
    } catch (err) {
      console.warn("Share sheet failed:", err);
      return;
    }
  }
  await saveBlobCrossPlatform(blob, name);
}

/**
 * Opens a PDF in a new browser tab with its own Download button.
 *
 * Browsers block a tab opened after an `await`, so the tab is opened at the
 * click (openPdfTabNow, before any fetch) and the PDF is put into it once it
 * is built (showPdfInTab). The tab shows the PDF in the browser's viewer and
 * a Download button that saves it under its real file name (a plain blob tab
 * would save it as a random id). The PDF only lives in this browser's memory;
 * nothing is uploaded, and it is gone when the tab is closed. In the Android / iPhone app there are no tabs, so
 * openPdfTabNow returns null and the caller keeps the Share sheet
 * (savePdfCrossPlatform); a blocked pop-up also returns null.
 */
export function openPdfTabNow(waitText = "Preparing the PDF…"): Window | null {
  if ((window as any).Capacitor?.isNativePlatform?.()) return null;
  const w = window.open("", "_blank");
  if (!w) return null;
  try {
    w.document.title = waitText;
    w.document.body.style.cssText = "margin:0;font:15px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;color:#475569;background:#f1f5f9";
    w.document.body.textContent = waitText;
  } catch {
    /* the tab is still usable */
  }
  return w;
}

export function showPdfInTab(w: Window, doc: jsPDFType, filename: string): void {
  // Made inside the new tab, so the PDF stays there even if this page is
  // reloaded or closed.
  const W = w as any;
  const bytes = doc.output("arraybuffer") as ArrayBuffer;
  const url: string = W.URL.createObjectURL(new W.Blob([bytes], { type: "application/pdf" }));
  const d = w.document;
  d.open();
  d.write(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title></title>
<style>html,body{margin:0;height:100%;font:14px system-ui,sans-serif;background:#e2e8f0}
header{position:fixed;inset:0 0 auto 0;height:52px;display:flex;align-items:center;gap:12px;padding:0 16px;background:#0f172a;color:#fff;box-sizing:border-box}
header span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
a{display:inline-flex;align-items:center;gap:6px;padding:8px 16px;border-radius:999px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600;white-space:nowrap}
iframe{position:fixed;top:52px;left:0;width:100%;height:calc(100% - 52px);border:0;background:#fff}</style></head>
<body><header><span id="n"></span><a id="dl" href="#">Download PDF</a></header><iframe id="f" title="PDF"></iframe></body></html>`);
  d.close();
  d.title = filename;
  (d.getElementById("n") as HTMLElement).textContent = filename;
  const a = d.getElementById("dl") as HTMLAnchorElement;
  a.href = url;
  a.download = filename;
  const frame = d.getElementById("f") as HTMLIFrameElement;
  if ((w.navigator as any).pdfViewerEnabled === false) {
    // Phone browsers (Android Chrome) can't show a PDF inside a page — say
    // so, instead of a blank page; the Download button still works.
    const note = d.createElement("p");
    note.style.cssText = "margin:120px 16px 0;text-align:center;color:#334155";
    note.textContent = "This browser can't show the PDF here. Tap Download PDF to save or open it.";
    frame.replaceWith(note);
  } else {
    frame.src = url;
  }
}
