import { matchDetectedName, type DetectedName, type TextLine } from '@siescoms/certificate';

interface OcrOptions {
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}

/**
 * Browser-side OCR fallback using Tesseract.js when server PDF text detection
 * finds nothing (images, flattened PDFs, or outlined fonts).
 */
export async function detectNameByOcr(
  canvas: HTMLCanvasElement,
  page: { w: number; h: number },
  opts: OcrOptions = {},
): Promise<DetectedName | null> {
  if (opts.signal?.aborted) return null;
  let worker: Awaited<ReturnType<(typeof import('tesseract.js'))['createWorker']>> | null = null;
  try {
    const { createWorker } = await import('tesseract.js');
    if (opts.signal?.aborted) return null;
    worker = await createWorker('eng', 1, {
      logger: (m) => {
        if (opts.signal?.aborted) return;
        if (m.status === 'recognizing text') {
          opts.onProgress?.(Math.max(5, Math.min(99, Math.round((m.progress || 0) * 100))));
        } else if (m.status === 'loading language traineddata' || m.status === 'initializing api') {
          opts.onProgress?.(Math.min(15, Math.round((m.progress || 0) * 15)));
        }
      },
    });
    if (opts.signal?.aborted) return null;
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    if (opts.signal?.aborted) return null;

    const k = canvas.width / page.w;
    const lines: TextLine[] = [];
    for (const block of data.blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const text = (line.text || '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          const x = line.bbox.x0 / k;
          const y = line.bbox.y0 / k;
          const w = (line.bbox.x1 - line.bbox.x0) / k;
          const h = (line.bbox.y1 - line.bbox.y0) / k;
          if (w <= 2 || h <= 2) continue;
          lines.push({ text, x, y, w, h, fontSize: h / 1.15 });
        }
      }
    }
    return matchDetectedName(lines, page);
  } catch {
    return null;
  } finally {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
  }
}

/** Runs OCR on a user-selected box to pre-fill the old name if possible. Fails quietly. */
export async function ocrRegion(
  canvas: HTMLCanvasElement,
  page: { w: number; h: number },
  box: { x: number; y: number; w: number; h: number },
): Promise<string> {
  let worker: Awaited<ReturnType<(typeof import('tesseract.js'))['createWorker']>> | null = null;
  try {
    const k = canvas.width / page.w;
    const pad = Math.round(4 * k);
    const sx = Math.max(0, Math.floor(box.x * k) - pad);
    const sy = Math.max(0, Math.floor(box.y * k) - pad);
    const sw = Math.max(4, Math.min(canvas.width - sx, Math.ceil(box.w * k) + pad * 2));
    const sh = Math.max(4, Math.min(canvas.height - sy, Math.ceil(box.h * k) + pad * 2));

    const scale = sh < 80 ? Math.min(3, Math.ceil(80 / sh)) : 1;
    const crop = document.createElement('canvas');
    crop.width = sw * scale;
    crop.height = sh * scale;
    const ctx = crop.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, crop.width, crop.height);

    const { createWorker } = await import('tesseract.js');
    worker = await createWorker('eng');
    const { data } = await worker.recognize(crop, {}, { text: true });
    return (data.text || '').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  } finally {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
  }
}
