// A PDF's first page as a small JPEG (about 480 px wide, under 300 KB) and its
// page count — drawn on the sender's device right after a PDF is sent in Chat,
// so the bubble can show the page like WhatsApp (ChatRoutes.ts /thumb).
import { loadPdfjs } from './pdfjs';

export async function makePdfThumb(file: Blob, width = 480): Promise<{ jpeg: Blob; pages: number } | null> {
  try {
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const page = await doc.getPage(1);
    const v1 = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / v1.width });
    const c = document.createElement('canvas');
    c.width = Math.round(viewport.width);
    c.height = Math.round(viewport.height);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: g, viewport, canvas: c } as any).promise;
    const pages = doc.numPages;
    void (doc as any).cleanup?.();
    for (const q of [0.8, 0.6, 0.45]) {
      const jpeg: Blob | null = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', q));
      if (jpeg && jpeg.size <= 290 * 1024) return { jpeg, pages };
    }
    return null;
  } catch {
    return null;
  }
}
