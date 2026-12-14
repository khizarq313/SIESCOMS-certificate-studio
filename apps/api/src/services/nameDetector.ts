// Finds the sample recipient name printed on an uploaded PDF certificate, so the
// editor can offer to cover it and put each person's name there instead.
import { matchDetectedName, mergeTextFragments, type DetectedName, type TextLine } from '@siescoms/certificate';

export type { DetectedName };

export async function detectName(bytes: Buffer, pageIndex = 0): Promise<DetectedName | null> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, disableFontFace: true, verbosity: 0 });
    const doc = await task.promise;
    const page = await doc.getPage(Math.min(pageIndex + 1, doc.numPages));
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const fragments: TextLine[] = [];
    for (const raw of content.items as Array<{ str?: string; transform?: number[]; width?: number }>) {
      const str = raw.str?.trim();
      if (!str || !raw.transform) continue;
      // Convert to top-left page coordinates (handles rotated pages via the viewport).
      const [x0, base] = vp.convertToViewportPoint(raw.transform[4], raw.transform[5]);
      const fontSize = Math.hypot(raw.transform[0], raw.transform[1]) || 12;
      const w = raw.width || fontSize * str.length * 0.55;
      fragments.push({
        text: str,
        x: x0,
        y: base - fontSize * 0.85,
        w,
        h: fontSize * 1.15,
        fontSize,
        baseline: base,
      });
    }
    await task.destroy();
    if (!fragments.length) return null;
    const lines = mergeTextFragments(fragments);
    return matchDetectedName(lines, { w: vp.width, h: vp.height });
  } catch (err) {
    console.warn('Name detection failed:', (err as Error).message);
    return null;
  }
}
