import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkbenchSession } from "./WorkbenchSession";
import { WorkbenchNotesApi } from "./workbench-notes-api";
import { publicNoteView, type PublicNoteView } from "./public-notes-model";
import { blockTextNodes, blockTextRange, findPublicSelectionRange, revealPublicSelection } from "./public-selection-range";
import { resolvePublicSelection, sourceIdentity, type PublicProjection, type PublicSelection, type PublicSource } from "./public-content-source";
import "./public-notes-marks.css";

const MARK_COLORS: Record<string, string> = {
  yellow: "#c99a00", green: "#2f7d5a", blue: "#3b6fd4", pink: "#c2588b", purple: "#7a5bb5", none: "#64748b",
};

function markColor(color: string | undefined): string {
  if (!color) return MARK_COLORS.yellow;
  if (color.startsWith("#")) return color;
  return MARK_COLORS[color] ?? MARK_COLORS.yellow;
}

function parseHex(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  if (value.length !== 6) return [100, 116, 139];
  return [Number.parseInt(value.slice(0, 2), 16), Number.parseInt(value.slice(2, 4), 16), Number.parseInt(value.slice(4, 6), 16)];
}

function opaqueWash(hex: string, _surface: [number, number, number], alpha = 0.22): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function surfaceColor(node: Element | null): [number, number, number] {
  let current: Element | null = node;
  while (current) {
    const raw = getComputedStyle(current).backgroundColor;
    const match = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (match && (match[4] === undefined || Number(match[4]) > 0.5)) {
      return [Number(match[1]), Number(match[2]), Number(match[3])];
    }
    current = current.parentElement;
  }
  return [255, 255, 255];
}

interface Rect { top: number; left: number; width: number; height: number }

interface MarkGroup {
  key: string;
  ids: string[];
  count: number;
  color: string;
  badge: { top: number; left: number };
  entries: { color: string; rects: Rect[] }[];
  label: string;
  reveal: PublicSelection;
}

interface PublicNotesMarksProps {
  source: PublicSource;
  blocks: PublicProjection;
  onOpenNotes?: (externalNoteIds: string[]) => void;
}

/** One wash per note plus a single marker at the end of each annotated paragraph. */
export default function PublicNotesMarks({ source, blocks, onOpenNotes }: PublicNotesMarksProps) {
  const identity = sourceIdentity(source);
  const state = useWorkbenchSession();
  const api = useMemo(() => state ? new WorkbenchNotesApi(state.api) : null, [state?.api]);
  const layer = useRef<HTMLDivElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [views, setViews] = useState<PublicNoteView[]>([]);
  const [marks, setMarks] = useState<MarkGroup[]>([]);
  const hasSession = Boolean(state?.session);

  useEffect(() => {
    const parent = layer.current?.parentElement;
    if (parent) setContainer(parent);
  }, []);

  const load = useCallback(async () => {
    if (!api || !hasSession) { setViews([]); return; }
    try {
      const items = (await api.listItems({ sourceApp: "workbench-web", limit: 100 })).items;
      setViews(items.map(publicNoteView).filter((view): view is PublicNoteView => view !== null && view.dailyReportId === identity));
    } catch {
      setViews([]);
    }
  }, [api, hasSession, identity]);

  useEffect(() => {
    void load();
    const refresh = () => { void load(); };
    window.addEventListener("public-notes-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("public-notes-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  const compute = useCallback(() => {
    if (!container || views.length === 0) { setMarks([]); return; }
    const base = container.getBoundingClientRect();
    const surface = surfaceColor(container);
    type BucketEntry = { view: PublicNoteView; resolved: PublicSelection; start: number; end: number; span: number };
    const grouped = new Map<string, { block: HTMLElement; entries: BucketEntry[] }>();
    views.forEach((view) => {
      let resolved: PublicSelection;
      try {
        resolved = resolvePublicSelection(source, blocks, { dailyReportId: view.dailyReportId, anchor: view.anchor }, view.highlightText);
      } catch {
        return;
      }
      const found = findPublicSelectionRange(container, resolved, blocks);
      if (!found) return;
      const key = found.block.getAttribute("data-report-pointer") ?? `block-${grouped.size}`;
      const entry: BucketEntry = { view, resolved, start: resolved.start, end: resolved.end, span: resolved.end - resolved.start };
      const bucket = grouped.get(key);
      if (bucket) bucket.entries.push(entry);
      else grouped.set(key, { block: found.block, entries: [entry] });
    });
    const next: MarkGroup[] = [];
    grouped.forEach((bucket, key) => {
      const { block, entries } = bucket;
      if (entries.length === 0) return;
      const ordered = [...entries].sort((a, b) => b.span - a.span);
      const text = blockTextNodes(block).map((node) => node.data).join("");
      const length = Array.from(text).length;
      const owner = new Int32Array(length).fill(-1);
      ordered.forEach((entry, index) => {
        for (let i = Math.max(0, entry.start); i < Math.min(entry.end, length); i += 1) owner[i] = index;
      });
      const paints: { color: string; rects: Rect[] }[] = [];
      let badge: { top: number; left: number } | null = null;
      ordered.forEach((entry, index) => {
        if ((entry.view.color ?? "yellow") === "none") return;
        let runStart = -1;
        const flush = (runEnd: number) => {
          if (runStart < 0) return;
          const range = blockTextRange(block, runStart, runEnd);
          runStart = -1;
          if (!range) return;
          const rects = Array.from(range.getClientRects())
            .filter((rect) => rect.width > 0 && rect.height > 0)
            .map((rect) => ({ top: rect.top - base.top, left: rect.left - base.left, width: rect.width, height: rect.height }));
          if (rects.length === 0) return;
          paints.push({ color: opaqueWash(markColor(entry.view.color), surface, 0.34), rects });
          const last = rects[rects.length - 1];
          if (!badge || last.top > badge.top) {
            badge = { top: last.top + Math.max(0, last.height - 20), left: Math.min(last.left + last.width + 4, base.width - 24) };
          }
        };
        for (let i = entry.start; i <= entry.end; i += 1) {
          const inside = i < entry.end && i < length && owner[i] === index;
          if (inside && runStart < 0) runStart = i;
          if (!inside) flush(i);
        }
      });
      const fallback = block.getBoundingClientRect();
      next.push({
        key,
        ids: entries.map((entry) => entry.view.externalNoteId),
        count: entries.length,
        color: markColor(ordered[0].view.color),
        badge: badge ?? { top: fallback.bottom - base.top - 16, left: fallback.right - base.left + 4 },
        entries: paints,
        label: entries[0].view.highlightText.replace(/\s+/g, " ").slice(0, 40),
        reveal: entries[0].resolved,
      });
    });
    setMarks(next);
  }, [container, views, source, blocks]);

  useEffect(() => {
    compute();
    const onResize = () => compute();
    window.addEventListener("resize", onResize);
    document.addEventListener("toggle", onResize, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    if (container) observer?.observe(container);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("toggle", onResize, true);
      observer?.disconnect();
    };
  }, [compute, container]);

  function open(mark: MarkGroup) {
    if (container) {
      try { revealPublicSelection(container, mark.reveal, blocks); } catch { /* the marker stays useful even if the DOM changed */ }
    }
    onOpenNotes?.(mark.ids);
  }

  return <>
    <div className="public-notes-marks" ref={layer} data-selection-ignore="true" aria-hidden="true">
      {marks.map(mark => mark.entries.map((entry, entryIndex) => entry.rects.map((rect, index) => <span
        key={`${mark.key}-${entryIndex}-${index}`}
        className="public-notes-highlight"
        style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height, backgroundColor: entry.color }} />)))}
    </div>
    <div className="public-notes-badges" data-selection-ignore="true">
      {marks.map(mark => <button key={mark.key} type="button"
        className={`public-notes-mark${mark.count > 1 ? " public-notes-mark--stacked" : ""}`}
        title={`打开该段落的 ${mark.count} 条笔记`}
        aria-label={`打开该段落的 ${mark.count} 条笔记`}
        style={{ top: mark.badge.top, left: mark.badge.left, backgroundColor: mark.color }}
        onClick={() => open(mark)}>{mark.count > 1 ? mark.count : "✎"}</button>)}
    </div>
  </>;
}
