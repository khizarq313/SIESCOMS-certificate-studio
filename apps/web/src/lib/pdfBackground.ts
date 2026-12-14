// Draws an uploaded certificate (PDF page or image) to a canvas in the browser,
// for the editor background and for picking cover-patch colours. The server
// still prints from the original vector file.
import type { Background, Design } from '@siescoms/certificate';
import { resolveApiUrl } from './api';

export interface RenderedBackground { url: string; canvas: HTMLCanvasElement }
const cache = new Map<string, Promise<RenderedBackground>>();

async function renderPdfPage(fileKey: string, pageIndex: number): Promise<HTMLCanvasElement> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const task = pdfjs.getDocument({ url: resolveApiUrl(`/api/files/${fileKey}`), withCredentials: true });
  const doc = await task.promise;
  const page = await doc.getPage(pageIndex + 1);
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(3, 2000 / Math.max(base.width, base.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  await page.render({ canvas, viewport: vp }).promise;
  await task.destroy();
  return canvas;
}

async function renderImage(fileKey: string): Promise<HTMLCanvasElement> {
  const img = new Image();
  img.src = resolveApiUrl(`/api/files/${fileKey}`);
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d')!.drawImage(img, 0, 0);
  return canvas;
}

export function renderBackground(bg: Background): Promise<RenderedBackground> {
  const key = `${bg.fileKey}#${bg.pageIndex}`;
  let p = cache.get(key);
  if (!p) {
    p = (bg.fileType === 'pdf' ? renderPdfPage(bg.fileKey, bg.pageIndex) : renderImage(bg.fileKey)).then(
      (canvas) => new Promise<RenderedBackground>((res, rej) => canvas.toBlob((b) => (b ? res({ url: URL.createObjectURL(b), canvas }) : rej(new Error('render failed'))), 'image/png')),
    );
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

/** The most common colour along the edge of a box (page points), to match paper colour under old text. */
export function paperColorAround(canvas: HTMLCanvasElement, page: { w: number; h: number }, box: { x: number; y: number; w: number; h: number }): string {
  const k = canvas.width / page.w;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '#FFFFFF';
  const counts = new Map<string, number>();
  const sample = (x: number, y: number) => {
    const px = Math.round(Math.max(0, Math.min(canvas.width - 1, x * k)));
    const py = Math.round(Math.max(0, Math.min(canvas.height - 1, y * k)));
    const [r, g, b] = ctx.getImageData(px, py, 1, 1).data;
    const hex = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    counts.set(hex, (counts.get(hex) || 0) + 1);
  };
  for (let i = 0; i <= 20; i++) {
    const x = box.x + (box.w * i) / 20, y = box.y + (box.h * i) / 20;
    sample(x, box.y - 2); sample(x, box.y + box.h + 2); sample(box.x - 2, y); sample(box.x + box.w + 2, y);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0].toUpperCase() || '#FFFFFF';
}

function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/** Reads a single point (page points) from the background canvas. */
export function sampleCanvasColor(canvas: HTMLCanvasElement, page: { w: number; h: number }, pxPt: number, pyPt: number): string {
  const k = canvas.width / page.w;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '#FFFFFF';
  const px = Math.round(Math.max(0, Math.min(canvas.width - 1, pxPt * k)));
  const py = Math.round(Math.max(0, Math.min(canvas.height - 1, pyPt * k)));
  const [r, g, b] = ctx.getImageData(px, py, 1, 1).data;
  return toHex(r, g, b);
}

/** Samples the dominant letter/ink colour inside a box, contrasting with the surrounding paper colour. */
export function textColorInBox(
  canvas: HTMLCanvasElement,
  page: { w: number; h: number },
  box: { x: number; y: number; w: number; h: number },
  paperHex?: string,
): string {
  const paper = paperHex || paperColorAround(canvas, page, box);
  const [pr, pg, pb] = parseHex(paper);
  const paperLum = 0.299 * pr + 0.587 * pg + 0.114 * pb;
  const fallback = paperLum < 110 ? '#FFFFFF' : '#1F1D1A';

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallback;
  const k = canvas.width / page.w;
  const x0 = Math.max(0, Math.floor(box.x * k));
  const y0 = Math.max(0, Math.floor(box.y * k));
  const bw = Math.max(1, Math.min(canvas.width - x0, Math.ceil(box.w * k)));
  const bh = Math.max(1, Math.min(canvas.height - y0, Math.ceil(box.h * k)));
  const data = ctx.getImageData(x0, y0, bw, bh).data;

  const stepX = Math.max(1, Math.floor(bw / 60));
  const stepY = Math.max(1, Math.floor(bh / 30));
  let maxDist = 0;
  const samples: Array<{ r: number; g: number; b: number; dist: number }> = [];

  for (let y = 0; y < bh; y += stepY) {
    for (let x = 0; x < bw; x += stepX) {
      const idx = (y * bw + x) * 4;
      if (data[idx + 3] < 40) continue;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2];
      const dist = Math.hypot(r - pr, g - pg, b - pb);
      if (dist > 30) {
        samples.push({ r, g, b, dist });
        if (dist > maxDist) maxDist = dist;
      }
    }
  }
  if (samples.length === 0) return fallback;

  const minDist = Math.max(30, maxDist * 0.45);
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  for (const s of samples) {
    if (s.dist < minDist) continue;
    const key = `${s.r >> 4},${s.g >> 4},${s.b >> 4}`;
    const entry = buckets.get(key);
    if (entry) {
      entry.count++;
      entry.r += s.r;
      entry.g += s.g;
      entry.b += s.b;
    } else {
      buckets.set(key, { count: 1, r: s.r, g: s.g, b: s.b });
    }
  }
  const best = [...buckets.values()].sort((a, b) => b.count - a.count)[0];
  if (!best) return fallback;
  return toHex(best.r / best.count, best.g / best.count, best.b / best.count);
}

const mainColorsCache = new WeakMap<HTMLCanvasElement, Array<{ r: number; g: number; b: number; hex: string }>>();

/** Extracts 6–8 main distinct colours from the rendered background canvas. */
export function extractMainColors(canvas: HTMLCanvasElement, maxColors = 8, excludeHex?: string): string[] {
  let palette = mainColorsCache.get(canvas);
  if (!palette) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return [];
    const w = canvas.width, h = canvas.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    const stepX = Math.max(1, Math.floor(w / 72));
    const stepY = Math.max(1, Math.floor(h / 52));
    const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();

    for (let y = 0; y < h; y += stepY) {
      for (let x = 0; x < w; x += stepX) {
        const idx = (y * w + x) * 4;
        if (data[idx + 3] < 128) continue;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        const key = `${r >> 4},${g >> 4},${b >> 4}`;
        const entry = buckets.get(key);
        if (entry) {
          entry.count++;
          entry.r += r;
          entry.g += g;
          entry.b += b;
        } else {
          buckets.set(key, { count: 1, r, g, b });
        }
      }
    }

    const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
    palette = [];
    for (const bucket of sorted) {
      const r = bucket.r / bucket.count, g = bucket.g / bucket.count, b = bucket.b / bucket.count;
      if (palette.every((p) => Math.hypot(p.r - r, p.g - g, p.b - b) >= 38)) {
        palette.push({ r, g, b, hex: toHex(r, g, b) });
        if (palette.length >= 10) break;
      }
    }
    mainColorsCache.set(canvas, palette);
  }

  if (!excludeHex) return palette.slice(0, maxColors).map((p) => p.hex);
  const [er, eg, eb] = parseHex(excludeHex);
  return palette
    .filter((p) => Math.hypot(p.r - er, p.g - eg, p.b - eb) >= 22)
    .slice(0, maxColors)
    .map((p) => p.hex);
}

function normHex(c: string | undefined): string | null {
  if (!c) return null;
  const s = c.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
  }
  return null;
}

/** Page colour followed by unique colours used across a built-in design's items. */
export function builtInDesignColors(design: Pick<Design, 'bg' | 'items'>): string[] {
  const seen = new Set<string>();
  const add = (c: string | undefined) => {
    const h = normHex(c);
    if (h) seen.add(h);
  };
  add(design.bg);
  for (const it of design.items) {
    if (it.kind === 'field') {
      add(it.style.color);
      add(it.style.bgColor);
    } else if (it.kind === 'shape') {
      add(it.fill);
      add(it.stroke);
    } else if (it.kind === 'line') {
      add(it.color);
    } else if (it.kind === 'patch') {
      add(it.fill);
    }
  }
  return [...seen];
}

/** Samples a point (in page points) on a built-in design without an uploaded background canvas. */
export function sampleBuiltInColorAt(design: Pick<Design, 'bg' | 'items'>, px: number, py: number): string {
  for (let i = design.items.length - 1; i >= 0; i--) {
    const it = design.items[i];
    if (it.hidden) continue;
    if (px < it.x || px > it.x + it.w || py < it.y || py > it.y + it.h) continue;
    if (it.kind === 'patch') {
      const h = normHex(it.fill);
      if (h) return h;
    } else if (it.kind === 'field' && it.style.bgColor) {
      const h = normHex(it.style.bgColor);
      if (h) return h;
    } else if (it.kind === 'shape') {
      const pad = Math.max(4, it.sw + 2);
      const onEdge =
        px - it.x <= pad || it.x + it.w - px <= pad || py - it.y <= pad || it.y + it.h - py <= pad;
      if (onEdge && it.stroke) {
        const h = normHex(it.stroke);
        if (h) return h;
      }
      if (it.fill) {
        const h = normHex(it.fill);
        if (h) return h;
      }
    } else if (it.kind === 'line') {
      const h = normHex(it.color);
      if (h) return h;
    }
  }
  return normHex(design.bg) || '#FFFFFF';
}
