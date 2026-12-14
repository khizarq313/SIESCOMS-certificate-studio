'use client';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import {
  itemBox,
  pct,
  sampleValues,
  snapTargets,
  snapMove,
  snapResize,
  distancesFor,
  unionBox,
  itemBounds,
  marqueeHits,
  nextSelection,
  type Box,
  type Item,
} from '@siescoms/certificate';
import { EMPTY_SNAP, useApp } from '@/lib/store';
import { renderBackground, paperColorAround, textColorInBox, sampleCanvasColor, sampleBuiltInColorAt } from '@/lib/pdfBackground';
import { ocrRegion } from '@/lib/ocr';
import { CertView } from '../common';
import { ItemPopover } from './ItemPopover';
import { SnapGuides } from './SnapGuides';
import { SelectionBar } from './SelectionBar';
import { ContextMenu } from './ContextMenu';
import { ShortcutsHelp } from './ShortcutsHelp';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const NUDGE = 1;

/** Moves, resizes, nudges and keyboard shortcuts. */
function useEditorKeys() {
  const guideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      if (s.step !== 2) return;
      const t = e.target as HTMLElement | null;
      if (t && /INPUT|SELECT|TEXTAREA/.test(t.tagName)) return;

      const mod = e.metaKey || e.ctrlKey;
      const k = (e.key || '').toLowerCase();

      // Undo / Redo
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (mod && k === 'y') {
        e.preventDefault();
        s.redo();
        return;
      }

      // Select All (visible, unlocked items except campus illustration)
      if (mod && k === 'a') {
        e.preventDefault();
        const all = s.design.items
          .filter(
            (it) =>
              !it.locked &&
              !it.hidden &&
              !(it.kind === 'image' && (it as { campus?: boolean }).campus)
          )
          .map((it) => it.id);
        s.select(all);
        return;
      }

      // Clear selection / active tool
      if (e.key === 'Escape') {
        if (s.eyedropper) {
          s.set({ eyedropper: null });
          return;
        }
        if (s.toolMode !== 'idle' || s.namePick) {
          s.set({ toolMode: 'idle', namePick: null });
          return;
        }
        s.select([]);
        return;
      }

      // Layer ordering shortcuts
      if (mod && e.key === ']') {
        e.preventDefault();
        if (e.shiftKey) s.reorder('front');
        else s.reorder('forward');
        return;
      }
      if (mod && e.key === '[') {
        e.preventDefault();
        if (e.shiftKey) s.reorder('back');
        else s.reorder('backward');
        return;
      }

      // Delete / Backspace removes selected unlocked items
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (s.selIds.length > 0) {
          e.preventDefault();
          s.removeMany(s.selIds);
          return;
        }
      }

      // Clipboard & Duplicate shortcuts
      if (mod && k === 'c') {
        if (s.selIds.length > 0) {
          e.preventDefault();
          s.copy();
          return;
        }
      }
      if (mod && k === 'x') {
        if (s.selIds.length > 0) {
          e.preventDefault();
          s.cut();
          return;
        }
      }
      if (mod && k === 'v') {
        if (s.clipboard && s.clipboard.items.length > 0) {
          e.preventDefault();
          s.paste();
          return;
        }
      }
      if (mod && k === 'd') {
        if (s.selIds.length > 0) {
          e.preventDefault();
          s.duplicateSelection();
          return;
        }
      }

      // Help shortcuts
      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        s.setHelp(true);
        return;
      }

      // Arrow keys nudge all selected unlocked items
      const st = e.shiftKey ? 10 : NUDGE;
      const d = (
        {
          ArrowLeft: [-st, 0],
          ArrowRight: [st, 0],
          ArrowUp: [0, -st],
          ArrowDown: [0, st],
        } as Record<string, number[]>
      )[e.key];

      if (d) {
        if (s.selIds.length > 0) {
          e.preventDefault();
          s.nudgeSelection(d[0], d[1]);
          // Clean up helping lines after nudging stops
          if (guideTimerRef.current) clearTimeout(guideTimerRef.current);
          guideTimerRef.current = setTimeout(() => {
            useApp.getState().setSnap(EMPTY_SNAP);
          }, 1200);
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (guideTimerRef.current) clearTimeout(guideTimerRef.current);
    };
  }, []);
}

export function EditorStage() {
  const design = useApp((s) => s.design);
  const selIds = useApp((s) => s.selIds);
  const sel = useApp((s) => s.sel);
  const multiMode = useApp((s) => s.multiMode);
  const clean = useApp((s) => s.clean);
  const longName = useApp((s) => s.longName);
  const toolMode = useApp((s) => s.toolMode);
  const namePick = useApp((s) => s.namePick);
  const eyedropper = useApp((s) => s.eyedropper);
  const pastN = useApp((s) => s.past.length);
  const futureN = useApp((s) => s.future.length);
  const notice = useApp((s) => s.notice);
  const { set, select, undo, redo, go } = useApp.getState();
  const ref = useRef<HTMLDivElement>(null);
  const [, force] = useState(0);

  // Marquee / tool drag box state
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [toolBox, setToolBox] = useState<Box | null>(null);

  useEditorKeys();

  const page = design.page;
  const items = design.items;
  const hasName = items.some((i) => i.kind === 'field' && i.type === 'recipient_name');
  const selItem = selIds.length === 1 ? items.find((i) => i.id === selIds[0]) || null : null;
  const sample = items.find((i) => i.kind === 'field' && i.sample);
  const hiBox = namePick
    ? namePick.box
    : !hasName && !clean
      ? sample
        ? { x: sample.x, y: sample.y, w: sample.w, h: sample.h }
        : design.detected
      : null;

  // Context menu trigger
  const handleContextMenu = (e: React.MouseEvent, itemId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const k = page.w / rect.width;
    const px = (e.clientX - rect.left) * k;
    const py = (e.clientY - rect.top) * k;
    const s = useApp.getState();
    if (itemId) {
      if (!s.selIds.includes(itemId)) {
        s.select([itemId]);
      }
      s.openCtx({ x: e.clientX, y: e.clientY, target: 'item', px, py });
    } else {
      s.openCtx({ x: e.clientX, y: e.clientY, target: 'canvas', px, py });
    }
  };

  // Item interaction handler (Move or Resize)
  const down = (id: string, mode: 'move' | 'size') => (e: React.PointerEvent) => {
    const s = useApp.getState();
    if (s.clean) return;
    const it = s.design.items.find((i) => i.id === id);
    if (!it || it.hidden || !ref.current) return;

    e.stopPropagation();
    e.preventDefault();

    const isAdditive = e.shiftKey || e.ctrlKey || e.metaKey || s.multiMode;

    // Locked items can be selected, but cannot be dragged or resized
    if (it.locked) {
      if (isAdditive) {
        s.select(nextSelection(s.selIds, id, true));
      } else {
        s.select([id]);
      }
      return;
    }

    if (mode === 'move' && isAdditive) {
      // Toggle item in selection and do not start drag
      s.select(nextSelection(s.selIds, id, true));
      return;
    }

    let activeSelIds = s.selIds;
    if (!s.selIds.includes(id)) {
      activeSelIds = [id];
      s.select([id]);
    }

    const isMultiMove = activeSelIds.length > 1;
    const movingItems = s.design.items.filter(
      (item) => activeSelIds.includes(item.id) && !item.locked && !item.hidden
    );
    const initialPositions = new Map(
      movingItems.map((item) => [item.id, { x: item.x, y: item.y }])
    );
    const initialUnion = unionBox(movingItems.map(itemBounds));

    // Compute snap targets ONCE when gesture starts
    const targets = snapTargets(items, new Set(activeSelIds), page);

    const k = page.w / ref.current.getBoundingClientRect().width;
    const sx = e.clientX,
      sy = e.clientY;
    let moved = false;

    const mv = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) * k,
        dy = (ev.clientY - sy) * k;
      if (!moved) {
        if (Math.abs(dx) + Math.abs(dy) < 2) return;
        moved = true;
        s.record();
      }

      const thresholdPt = 6 * k;

      if (mode === 'move') {
        const noSnap = ev.ctrlKey || ev.metaKey;
        const showDist = ev.altKey;

        const rawUnionBox: Box = {
          x: initialUnion.x + dx,
          y: initialUnion.y + dy,
          w: initialUnion.w,
          h: initialUnion.h,
        };

        let shiftX = dx;
        let shiftY = dy;
        let guides: typeof s.snap.guides = [];
        let gaps: typeof s.snap.gaps = [];

        if (noSnap) {
          if (showDist) {
            gaps = distancesFor(rawUnionBox, targets, page);
          }
        } else {
          const snapRes = snapMove(rawUnionBox, targets, page, {
            threshold: thresholdPt,
            margin: 36,
          });
          shiftX = dx + snapRes.dx;
          shiftY = dy + snapRes.dy;
          guides = snapRes.guides;
          gaps = snapRes.gaps;
          if (showDist) {
            const extraGaps = distancesFor(
              {
                x: rawUnionBox.x + snapRes.dx,
                y: rawUnionBox.y + snapRes.dy,
                w: rawUnionBox.w,
                h: rawUnionBox.h,
              },
              targets,
              page
            );
            gaps = [...gaps, ...extraGaps];
          }
        }

        s.edit(
          (d) => ({
            ...d,
            items: d.items.map((item) => {
              const init = initialPositions.get(item.id);
              if (!init) return item;
              return {
                ...item,
                x: Math.round((init.x + shiftX) * 100) / 100,
                y: Math.round((init.y + shiftY) * 100) / 100,
              };
            }),
          }),
          false
        );

        s.setSnap({ guides, gaps, badge: null });
      } else {
        // 'size' mode (single item only)
        const rawW = clamp(it.w + dx, 8, 2400);
        const rawH = clamp(it.h + dy, 4, 2400);
        const keepAspect = ev.shiftKey || it.kind === 'lockup';

        const snapRes = snapResize(
          { x: it.x, y: it.y, w: rawW, h: rawH },
          targets,
          page,
          { threshold: thresholdPt, margin: 36, keepAspect }
        );

        const w = Math.round((rawW + snapRes.dw) * 100) / 100;
        let h = it.kind === 'line' ? it.h : Math.round((rawH + snapRes.dh) * 100) / 100;
        if (it.kind === 'lockup') {
          h = Math.round(w * 0.52 * 100) / 100;
        }

        const badge = {
          x: it.x + w,
          y: it.y + h,
          text: `${((w * 25.4) / 72).toFixed(1)} x ${((h * 25.4) / 72).toFixed(1)} mm`,
        };

        const p: Partial<Item> =
          it.kind === 'lockup' ? { w, h } : it.kind === 'line' ? { w } : { w, h };

        s.updItem(id, p, false);
        s.setSnap({ guides: snapRes.guides, gaps: [], badge });
      }
    };

    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      s.setSnap(EMPTY_SNAP);
      if (!moved && isMultiMove) {
        // Release without move collapses selection to just that item
        s.select([id]);
      }
      force((n) => n + 1);
    };

    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // Canvas Marquee / Background PointerDown
  const onCanvasDown = (e: React.PointerEvent) => {
    const s = useApp.getState();
    if (s.clean || !ref.current) return;

    if (s.eyedropper) {
      e.preventDefault();
      e.stopPropagation();
      const pick = s.eyedropper;
      const rect = ref.current.getBoundingClientRect();
      const k = page.w / rect.width;
      const px = clamp((e.clientX - rect.left) * k, 0, page.w);
      const py = clamp((e.clientY - rect.top) * k, 0, page.h);

      const applyPicked = (hex: string) => {
        const cur = useApp.getState();
        if (pick.target === 'bgColor') {
          cur.updStyle(pick.itemId, { bgColor: hex });
        } else {
          cur.updItem(pick.itemId, { fill: hex });
        }
        cur.set({ eyedropper: null });
        cur.select([pick.itemId]);
      };

      if (s.design.background) {
        renderBackground(s.design.background)
          .then((r) => applyPicked(sampleCanvasColor(r.canvas, page, px, py)))
          .catch(() => useApp.getState().set({ eyedropper: null }));
      } else {
        applyPicked(sampleBuiltInColorAt(s.design, px, py));
      }
      return;
    }

    if (s.toolMode === 'select-name' || s.toolMode === 'erase') {
      const mode = s.toolMode;
      e.preventDefault();
      const rect = ref.current.getBoundingClientRect();
      const k = page.w / rect.width;
      const sx = clamp((e.clientX - rect.left) * k, 0, page.w);
      const sy = clamp((e.clientY - rect.top) * k, 0, page.h);
      let latestBox: Box = { x: sx, y: sy, w: 0, h: 0 };

      const onToolMv = (ev: PointerEvent) => {
        const curX = clamp((ev.clientX - rect.left) * k, 0, page.w);
        const curY = clamp((ev.clientY - rect.top) * k, 0, page.h);
        latestBox = {
          x: Math.min(sx, curX),
          y: Math.min(sy, curY),
          w: Math.abs(curX - sx),
          h: Math.abs(curY - sy),
        };
        setToolBox(latestBox);
      };

      const onToolUp = async () => {
        window.removeEventListener('pointermove', onToolMv);
        window.removeEventListener('pointerup', onToolUp);
        window.removeEventListener('pointercancel', onToolUp);
        setToolBox(null);
        const minW = mode === 'erase' ? 4 : 8;
        const minH = mode === 'erase' ? 4 : 6;
        if (latestBox.w < minW || latestBox.h < minH) return;

        const box = {
          x: Math.round(latestBox.x),
          y: Math.round(latestBox.y),
          w: Math.round(latestBox.w),
          h: Math.round(latestBox.h),
        };
        const bg = s.design.background;

        if (mode === 'erase') {
          let paperColor = '#FFFFFF';
          if (bg) {
            try {
              const r = await renderBackground(bg);
              paperColor = paperColorAround(r.canvas, page, box);
            } catch { /* fall back to white */ }
          }
          useApp.getState().addPatch(box, paperColor);
          return;
        }

        s.set({
          toolMode: 'idle',
          namePick: {
            box,
            text: '',
            textDirty: false,
            ocrBusy: !!bg,
            paperColor: '#FFFFFF',
            textColor: '#1F1D1A',
          },
        });
        if (!bg) return;
        renderBackground(bg)
          .then(async (r) => {
            const paperColor = paperColorAround(r.canvas, page, box);
            const textColor = textColorInBox(r.canvas, page, box, paperColor);
            useApp.setState((cur) =>
              cur.namePick && cur.namePick.box === box
                ? { namePick: { ...cur.namePick, paperColor, textColor } }
                : {},
            );
            const text = await ocrRegion(r.canvas, page, box);
            useApp.setState((cur) =>
              cur.namePick && cur.namePick.box === box
                ? {
                    namePick: {
                      ...cur.namePick,
                      text: cur.namePick.textDirty ? cur.namePick.text : text || cur.namePick.text,
                      ocrBusy: false,
                    },
                  }
                : {},
            );
          })
          .catch(() => {
            useApp.setState((cur) =>
              cur.namePick && cur.namePick.box === box
                ? { namePick: { ...cur.namePick, ocrBusy: false } }
                : {},
            );
          });
      };

      window.addEventListener('pointermove', onToolMv);
      window.addEventListener('pointerup', onToolUp);
      window.addEventListener('pointercancel', onToolUp);
      return;
    }

    // Touch devices scroll instead of marquee
    if (e.pointerType === 'touch') {
      if (s.selIds.length > 0 && !s.multiMode) {
        s.select([]);
      }
      return;
    }

    const rect = ref.current.getBoundingClientRect();
    const k = page.w / rect.width;
    const sx = (e.clientX - rect.left) * k;
    const sy = (e.clientY - rect.top) * k;
    const clientStartX = e.clientX;
    const clientStartY = e.clientY;
    const isAdditive = e.shiftKey || s.multiMode;
    const initialSel = isAdditive ? s.selIds : [];

    let activeMarquee = false;

    const onMv = (ev: PointerEvent) => {
      const curX = (ev.clientX - rect.left) * k;
      const curY = (ev.clientY - rect.top) * k;
      const distPx = Math.hypot(ev.clientX - clientStartX, ev.clientY - clientStartY);

      if (!activeMarquee) {
        if (distPx < 4) return;
        activeMarquee = true;
      }

      const mBox: Box = {
        x: Math.min(sx, curX),
        y: Math.min(sy, curY),
        w: Math.abs(curX - sx),
        h: Math.abs(curY - sy),
      };

      setMarquee(mBox);

      const entries = s.design.items.map((item) => ({
        id: item.id,
        box: itemBounds(item),
        locked: item.locked,
        hidden: item.hidden,
      }));

      const hits = marqueeHits(entries, mBox, page);
      const next = isAdditive ? Array.from(new Set([...initialSel, ...hits])) : hits;
      s.select(next);
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMv);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setMarquee(null);

      const distPx = Math.hypot(ev.clientX - clientStartX, ev.clientY - clientStartY);
      if (distPx < 4 && !isAdditive) {
        s.select([]);
      }
    };

    window.addEventListener('pointermove', onMv);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Clicking on empty space of the stage background outside certificate deselects
  const onStageDown = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target?.closest('.editor') ||
      target?.closest('.stage-bar') ||
      target?.closest('.selection-bar-slot') ||
      target?.closest('.selection-bar') ||
      target?.closest('.stage-hint')
    ) {
      return;
    }
    const sx = e.clientX;
    const sy = e.clientY;

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const dist = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (dist < 5) {
        const s = useApp.getState();
        if (s.eyedropper) {
          s.set({ eyedropper: null });
          return;
        }
        if (s.selIds.length > 0 && !s.multiMode) {
          s.select([]);
        }
      }
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <section className="stage" onPointerDown={onStageDown}>
      <div className="stage-bar">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="toggle-chip"
            style={{ height: 34 }}
            disabled={!pastN}
            onClick={undo}
            title="Undo (Ctrl+Z)"
          >
            ↶ Undo
          </button>
          <button
            type="button"
            className="toggle-chip"
            style={{ height: 34 }}
            disabled={!futureN}
            onClick={redo}
            title="Redo (Ctrl+Y)"
          >
            Redo ↷
          </button>
          <button
            type="button"
            className={`toggle-chip${clean ? ' on' : ''}`}
            style={{ height: 34 }}
            onClick={() => set({ clean: !clean, sel: null, selIds: [] })}
          >
            {clean ? 'Back to editing' : 'Preview'}
          </button>
          <button
            type="button"
            className={`toggle-chip${multiMode ? ' on' : ''}`}
            style={{ height: 34 }}
            onClick={() => set({ multiMode: !multiMode })}
            title="Toggle multi-select for touch"
          >
            Select several
          </button>
          {design.templateId === 'upload' && !clean ? (
            <button
              type="button"
              className={`toggle-chip${toolMode === 'erase' ? ' on' : ''}`}
              style={{ height: 34 }}
              onClick={() =>
                set({
                  toolMode: toolMode === 'erase' ? 'idle' : 'erase',
                  namePick: null,
                  sel: null,
                  selIds: [],
                  clean: false,
                })
              }
              title="Drag a box over old text to cover it"
            >
              {toolMode === 'erase' ? 'Cancel erase' : 'Erase area'}
            </button>
          ) : null}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" className="btn btn-ghost btn-top" onClick={() => go(1)}>
            ← Back
          </button>
          <button
            type="button"
            className="btn btn-primary btn-top"
            disabled={!hasName}
            onClick={() => go(3)}
          >
            Continue to recipients →
          </button>
        </div>
      </div>

      {/* Selection Toolbar Bar */}
      <SelectionBar />

      <div
        className="editor"
        ref={ref}
        style={{ cursor: toolMode !== 'idle' || eyedropper ? 'crosshair' : undefined }}
        onPointerDown={onCanvasDown}
        onContextMenu={(e) => handleContextMenu(e, null)}
      >
        <CertView design={design} values={sampleValues(design, longName)}>
          {!clean && toolMode === 'idle' && !eyedropper
            ? items.map((it) => {
                if (it.hidden) return null;

                const isSel = selIds.includes(it.id);

                if (it.locked) {
                  return (
                    <div
                      key={it.id}
                      className={`hit locked${isSel ? ' sel' : ''}`}
                      style={itemBox(it, page)}
                      onPointerDown={down(it.id, 'move')}
                      onContextMenu={(e) => handleContextMenu(e, it.id)}
                    >
                      {isSel && (
                        <div className="locked-badge" title="Locked element (unlock via toolbar)">
                          <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
                            <path d="M8 1a4 4 0 00-4 4v2H3v8h10V7h-1V5a4 4 0 00-4-4zm-2 4a2 2 0 114 0v2H6V5zm2 5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z" />
                          </svg>
                        </div>
                      )}
                    </div>
                  );
                }

                const frame =
                  it.kind === 'shape' && !it.fill && !it.grad && !!it.stroke;
                const cls = [
                  'hit',
                  frame && 'frame',
                  isSel && 'sel',
                  it.kind === 'field' && it.isDynamic && 'dyn',
                  it.kind === 'patch' && 'patch',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <div
                    key={it.id}
                    className={cls}
                    style={itemBox(it, page)}
                    onPointerDown={frame ? undefined : down(it.id, 'move')}
                    onContextMenu={(e) => handleContextMenu(e, it.id)}
                  >
                    {frame
                      ? (['t', 'b', 'l', 'r'] as const).map((s) => (
                          <div
                            key={s}
                            className={`edge ${s}`}
                            onPointerDown={down(it.id, 'move')}
                            onContextMenu={(e) => handleContextMenu(e, it.id)}
                          />
                        ))
                      : null}
                    {isSel && selIds.length === 1 ? (
                      <div className="handle" onPointerDown={down(it.id, 'size')} />
                    ) : null}
                  </div>
                );
              })
            : null}

          {/* Group Bounding Box when 2+ items selected */}
          {!clean &&
            selIds.length >= 2 &&
            (() => {
              const selectedItems = items.filter(
                (it) => selIds.includes(it.id) && !it.hidden
              );
              if (selectedItems.length < 2) return null;
              const groupBox = unionBox(selectedItems.map(itemBounds));
              return (
                <div
                  className="group-bounding-box"
                  style={{
                    position: 'absolute',
                    left: pct(groupBox.x, page.w),
                    top: pct(groupBox.y, page.h),
                    width: pct(groupBox.w, page.w),
                    height: pct(groupBox.h, page.h),
                    border: '1.5px dashed #2563eb',
                    pointerEvents: 'none',
                    zIndex: 8,
                  }}
                />
              );
            })()}

          {/* Marquee / Tool Selection Rectangle */}
          {(marquee || toolBox) && (() => {
            const box = (toolBox || marquee)!;
            return (
              <div
                className="marquee-box"
                style={{
                  position: 'absolute',
                  left: pct(box.x, page.w),
                  top: pct(box.y, page.h),
                  width: pct(box.w, page.w),
                  height: pct(box.h, page.h),
                  border: '1.5px dashed #2563eb',
                  background: 'rgba(37, 99, 235, 0.1)',
                  pointerEvents: 'none',
                  zIndex: 10,
                }}
              />
            );
          })()}

          {hiBox ? (
            <div
              className="hilite"
              style={{
                left: pct(hiBox.x - 6, page.w),
                top: pct(hiBox.y - 3, page.h),
                width: pct(hiBox.w + 12, page.w),
                height: pct(hiBox.h + 6, page.h),
              }}
            />
          ) : null}

          <SnapGuides page={page} />

          <AnimatePresence>
            {selItem && !clean && toolMode === 'idle' && !eyedropper && !selItem.locked && selIds.length === 1 ? (
              <ItemPopover key={selItem.id} item={selItem} />
            ) : null}
          </AnimatePresence>
        </CertView>
      </div>
      <div className="stage-hint">
        <span>
          {clean
            ? 'Preview: this is how the printed certificate will look.'
            : eyedropper
              ? 'Click anywhere on the certificate to pick a colour · Press Esc to cancel'
              : toolMode === 'select-name'
                ? 'Drag a box over the old name on the certificate · Press Esc to cancel'
                : toolMode === 'erase'
                  ? 'Drag a box over any old text to cover it · Press Esc to cancel'
                  : 'Arrow keys nudge · Hold Ctrl to move without snapping · Hold Alt to see distances · Ctrl+Z undoes'}
        </span>
        {!clean && (
          <button
            type="button"
            className="stage-hint-link"
            onClick={() => useApp.getState().setHelp(true)}
          >
            Keyboard Shortcuts (?)
          </button>
        )}
      </div>

      <ContextMenu />
      <ShortcutsHelp />

      {notice && <div className="editor-notice">{notice}</div>}
    </section>
  );
}
