import type { DetectedName } from './model';

export interface TextLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
  /** Optional baseline y-coordinate (used when merging PDF fragments). */
  baseline?: number;
}

const ANCHOR = /(presented to|certify that|certifies that|awarded to|in recognition of|conferred upon|appreciation to|given to|name of participant|participant name|student name|recipient name|certificate awarded to|honors to)/i;
const PLACEHOLDER = /(participant|recipient|candidate|john doe|jane doe|jane sample|student name|full name|your name|name here|first last|\[name\]|<name>|\{\{name\}\})/i;
const FOLLOW_UP = /^(for|in|on|with|during|dated|date|has|have|is|was|of|the)\b/i;
const TITLE_WORD = /certificate|achievement|appreciation|excellence|participation/i;

/**
 * Merges text fragments that lie on the same baseline and are horizontally adjacent
 * into complete lines before name matching.
 */
export function mergeTextFragments(fragments: TextLine[]): TextLine[] {
  const clean = fragments
    .map((f) => ({ ...f, text: f.text.trim(), baseline: f.baseline ?? f.y + f.h * 0.74 }))
    .filter((f) => f.text.length > 0);
  if (clean.length === 0) return [];

  // Group into baseline rows.
  const rows: Array<{ baseline: number; fontSize: number; items: typeof clean }> = [];
  for (const item of clean) {
    const row = rows.find(
      (r) => Math.abs(r.baseline - item.baseline) <= Math.max(2.5, Math.min(r.fontSize, item.fontSize) * 0.35),
    );
    if (row) {
      row.items.push(item);
      row.fontSize = Math.max(row.fontSize, item.fontSize);
    } else {
      rows.push({ baseline: item.baseline, fontSize: item.fontSize, items: [item] });
    }
  }

  const lines: TextLine[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let cur = { ...row.items[0] };
    for (let i = 1; i < row.items.length; i++) {
      const next = row.items[i];
      const curRight = cur.x + cur.w;
      const gap = next.x - curRight;
      const maxGap = Math.max(cur.fontSize, next.fontSize) * 2.5 + 12;
      if (gap <= maxGap) {
        const sep = gap > Math.min(cur.fontSize, next.fontSize) * 0.15 ? ' ' : '';
        const x1 = Math.min(cur.x, next.x);
        const x2 = Math.max(curRight, next.x + next.w);
        const y1 = Math.min(cur.y, next.y);
        const y2 = Math.max(cur.y + cur.h, next.y + next.h);
        cur = {
          text: `${cur.text}${sep}${next.text}`,
          x: x1,
          y: y1,
          w: x2 - x1,
          h: y2 - y1,
          fontSize: Math.max(cur.fontSize, next.fontSize),
          baseline: cur.baseline,
        };
      } else {
        lines.push(cur);
        cur = { ...next };
      }
    }
    lines.push(cur);
  }
  return lines;
}

/**
 * Shared matching rules for locating a sample recipient name from extracted lines
 * (used by both the server-side PDF detector and browser OCR fallback).
 */
export function matchDetectedName(lines: TextLine[], page: { w: number; h: number }): DetectedName | null {
  const sorted = lines
    .map((l) => ({ ...l, text: l.text.trim() }))
    .filter((l) => l.text.length > 0)
    .sort((a, b) => a.y - b.y);
  if (!sorted.length) return null;

  const box = (it: TextLine): DetectedName => ({
    text: it.text,
    x: Math.round(it.x - 6),
    y: Math.round(it.y - 3),
    w: Math.round(it.w + 12),
    h: Math.round(it.h + 6),
    fontSize: Math.round(it.fontSize * 10) / 10,
  });

  // 1. The line after "presented to", "certify that", ...
  for (let i = 0; i < sorted.length; i++) {
    if (!ANCHOR.test(sorted[i].text)) continue;
    const next = sorted
      .slice(i + 1)
      .find(
        (c) =>
          c.y - sorted[i].y > 6 &&
          c.y - sorted[i].y < 150 &&
          c.text.length > 1 &&
          !FOLLOW_UP.test(c.text) &&
          !ANCHOR.test(c.text),
      );
    if (next) return box(next);
  }

  // 2. Obvious placeholder text.
  const ph = sorted.find((it) => PLACEHOLDER.test(it.text));
  if (ph) return box(ph);

  // 3. The largest text in the middle of the page that isn't the title.
  const mid = sorted.filter(
    (it) =>
      it.y > page.h * 0.25 &&
      it.y < page.h * 0.65 &&
      it.text.length > 2 &&
      !TITLE_WORD.test(it.text),
  );
  if (mid.length) return box(mid.sort((a, b) => b.fontSize - a.fontSize)[0]);

  return null;
}
