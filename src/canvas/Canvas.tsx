import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { CSSProperties, MouseEvent as RMouseEvent, ReactNode, PointerEvent as RPointerEvent } from 'react';
import { labelFont } from '../model/labels';
import { hopOrder, DEVICE_NAME, deviceHead, type Dir, center, contains, intersects, isUnderlay, isTagged, labelPoint, nearestT, nodeAt, nodeRect, pathD, portPos, routeEdges, sidePoint, simplify, snap } from '../model/geometry';
import { type CreateKind, allIds, makeEdge, makeImage, makeNode } from '../model/presets';
import { SEQUENCE_SAMPLE, seqLayout, seqScale } from '../model/sequence';
import { STRONG } from '../model/signals';
import { type Gap, type Snap, equalGaps, held, spacingSnap } from '../model/spacing';
import { kindOf } from '../model/kinds';
import { type Placing, duplicateInPlace, storeImage, useStore } from '../model/store';
import { type Doc, type EdgeEnd, type Node, type Pt, type Rect, type TextAlign, type TextVAlign, hasText } from '../model/types';
import { isImageFile, readImageFile } from '../platform/storage';
import { openLink, shortcuts, tell } from '../platform/io';
import { EdgeView, HopCaps, INK, LabelChip, NodeView, SCREEN, TEXT, edgeLabelBox, edgeTags, frameTitleHeight, framesInOrder, textArea, textHeightFor, textSize, textWeight } from './render';
import { QuickBar } from '../ui/QuickBar';
import { ContextMenu } from './ContextMenu';
import { composing, isCatcher, isField, onControl, overBoard } from '../ui/keys';
import { type Corner, type Drag, type Ghost, type Plan, SIDES, ACCENT, GUIDE, canConnect, st } from './drag';
import { planConnect, planReconnect, planSpawn, ConnectGhost } from './connect';
import { SharedMarks, CommentPins, EdgeHandles, SpacingMarks, segmentHits, distToSegment, previewLine, arrowGlyph } from './overlays';

const MIN = { w: 40, h: 30 };

const SPAWN_GAP = 70;

const canResize = (n: Node): boolean => n.type !== 'junction';

/** Nodes that offer side dots to pull a line from. */
const hasHandles = (n: Node): boolean => canConnect(n) || n.type === 'junction';

/** World point at the centre of the visible canvas. */
/** Whether a pointer gesture (a drag, a resize, a line being pulled) is under way on the canvas. */
let gesture = false;

export const inGesture = (): boolean => gesture;

export function viewCenter(): Pt {
  const v = st().view;
  const el = document.getElementById('canvas');
  const { width, height } = el ? el.getBoundingClientRect() : { width: 800, height: 600 };
  return { x: (width / 2 - v.x) / v.k, y: (height / 2 - v.y) / v.k };
}

export function zoomBy(f: number): void {
  const s = st();
  const el = document.getElementById('canvas');
  if (!el) return;
  const { width, height } = el.getBoundingClientRect();
  const v = s.view;
  const k = Math.min(4, Math.max(0.1, v.k * f));
  s.setView({ k, x: width / 2 - ((width / 2 - v.x) * k) / v.k, y: height / 2 - ((height / 2 - v.y) * k) / v.k });
}

/** World point under a point of the window, if it is over the board. */
export function worldAt(clientX: number, clientY: number): Pt | null {
  const el = document.getElementById('canvas');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
  const v = st().view;
  return { x: (clientX - r.left - v.x) / v.k, y: (clientY - r.top - v.y) / v.k };
}

/** The tools that put a box on the board. */
export const placesBox = (tool: string): tool is CreateKind => tool !== 'select' && tool !== 'pan';

/** The size a new box of a kind comes in (none for a sequence diagram, which sizes itself). */
export function boxSize(kind: CreateKind): { w: number; h: number } | null {
  if (kind === 'sequence') return null;
  const n = makeNode(kind, 0, 0, new Set());
  return { w: n.w, h: n.h };
}

/**
 * Pointer handling for a toolbar or library button whose thing goes onto the board: dragged
 * there, it is put where it is let go; clicked, it waits (outlined under the pointer) to be put
 * where the board is clicked next — `click` overrides that (a tool button arms its tool).
 */
export function placeDrag(make: () => Placing, click?: () => void) {
  return (e: RPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (dragging || Math.hypot(ev.clientX - sx, ev.clientY - sy) <= 5) return;
      dragging = true;
      st().setPlacing(make());
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!dragging) return click ? click() : st().setPlacing(make());
      const at = worldAt(ev.clientX, ev.clientY);
      const placing = st().placing;
      st().setPlacing(null);
      if (at && placing) placing.place(at);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
}

/**
 * Add a node centred on `at` (default: a free spot near the view centre) and start typing into
 * it; with `rect` it takes that place and size (drawn out with the tool).
 */
export function insertNode(kind: CreateKind, at?: Pt, rect?: Rect): string {
  const s = st();
  const p = at ?? viewCenter();
  const n = makeNode(kind, snap(p.x), snap(p.y), allIds(s.doc), kind === 'sequence' ? SEQUENCE_SAMPLE : '');
  n.x = snap(n.x);
  n.y = snap(n.y);
  if (rect && kind !== 'sequence') Object.assign(n, { x: snap(rect.x), y: snap(rect.y), w: Math.max(MIN.w, snap(rect.w)), h: Math.max(MIN.h, snap(rect.h)) });
  if (!at && kind !== 'frame') {
    // Toolbar inserts step down until they no longer cover an existing node.
    const taken = s.doc.nodes.filter((m) => m.type !== 'frame').map(nodeRect);
    for (let i = 0; i < 30 && taken.some((r) => intersects(r, nodeRect(n))); i++) n.y += 40;
  }
  // Frames go to the back so they never cover what they contain.
  s.mutate((d) => ({ ...d, nodes: kind === 'frame' ? [n, ...d.nodes] : [...d.nodes, n] }));
  s.select([n.id]);
  s.setTool('select');
  if (kind !== 'sequence') {
    // Its first text goes into the same undo step as the box itself.
    fresh = n.id;
    s.setEditing(n.id);
  }
  return n.id;
}

/**
 * Text copied from elsewhere (a mail, a spreadsheet) and pasted on the board: a text box with it, in
 * the middle of the view, on a board that has text boxes.
 */
export function insertText(text: string): void {
  const s = st();
  if (!kindOf(s.doc).tools.includes('text')) return;
  const p = viewCenter();
  const n = makeNode('text', snap(p.x), snap(p.y), allIds(s.doc), text);
  n.h = Math.max(n.h, textHeightFor(n, text));
  // Like a toolbar insert, it steps down until it no longer covers what is drawn there (with room
  // for the tags beside ports and above boxes).
  const taken = s.doc.nodes.filter((m) => m.type !== 'frame' && !isUnderlay(m)).map((m) => {
    const r = nodeRect(m);
    return { x: r.x - 24, y: r.y - 24, w: r.w + 48, h: r.h + 48 };
  });
  for (let i = 0; i < 30 && taken.some((r) => intersects(r, nodeRect(n))); i++) n.y += 40;
  s.mutate((d) => ({ ...d, nodes: [...d.nodes, n] }));
  s.select([n.id]);
}

/** A box just put down and opened for its first text: that text belongs to the step that made it. */
let fresh: string | null = null;
/** A box a double-click dropped on the board, by the way: left with no text, it is called off. */
let casual: string | null = null;

/** Double-click on the board drops a box to type in, on a board whose tools have boxes. */
function dropBox(p: Pt): void {
  if (!kindOf(st().doc).tools.includes('rect')) return;
  casual = insertNode('rect', p);
}

/** Embed pictures (PNG / JPEG / GIF / WebP / SVG), side by side around `at` or the view centre. */
export async function insertImages(files: File[], at?: Pt): Promise<void> {
  const p = at ?? viewCenter();
  const ids: string[] = [];
  let x = p.x;
  for (const file of files.filter(isImageFile)) {
    try {
      const img = await readImageFile(file);
      // On disk the picture goes into the board's folder; the node only keeps a reference.
      img.src = await storeImage(img.src);
      const s = st();
      const n = makeImage(allIds(s.doc), img, x, p.y);
      x += n.w + 20;
      s.mutate((d) => ({ ...d, nodes: [...d.nodes, n] }));
      ids.push(n.id);
    } catch (e) {
      void tell(`${file.name}: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (ids.length) {
    st().select(ids);
    st().setTool('select');
  }
}

/** Where a shape spawned from `side` of `src` lands: same width, one gap away, clear of other nodes. */
function spawnRect(doc: Doc, src: Node, side: Dir): Rect {
  const r = nodeRect(src);
  const horizontal = side === 'left' || side === 'right';
  const h = src.type === 'shape' ? Math.min(src.h, src.shape === 'diamond' ? 90 : src.shape === 'cloud' ? 100 : 70) : src.type === 'sticky' ? Math.min(src.h, 160) : src.h;
  const out: Rect = {
    x: side === 'right' ? r.x + r.w + SPAWN_GAP : side === 'left' ? r.x - r.w - SPAWN_GAP : r.x,
    // Centres stay aligned so the connector runs dead straight.
    y: side === 'bottom' ? r.y + r.h + SPAWN_GAP : side === 'top' ? r.y - h - SPAWN_GAP : r.y + r.h / 2 - h / 2,
    w: src.w,
    h,
  };
  const others = doc.nodes.filter((n) => n.type !== 'frame').map(nodeRect);
  // Occupied: branch sideways (below for horizontal spawns, to the right for vertical ones).
  for (let i = 0; i < 30 && others.some((o) => intersects(o, out)); i++) {
    if (horizontal) out.y += out.h + 30;
    else out.x += out.w + 30;
  }
  return out;
}

/** Create the next step of a flow next to `id`, connected, and start typing into it. */
export function spawnFrom(id: string, side: Dir): void {
  const s = st();
  const src = s.doc.nodes.find((n) => n.id === id);
  if (!src || !canConnect(src)) return;
  const taken = allIds(s.doc);
  const kind: CreateKind = src.type === 'shape' ? src.shape : src.type;
  // The next step inherits the look of the one it grows from.
  const look = src.type === 'shape' ? { fill: src.fill, dash: src.dash } : {};
  const n = { ...makeNode(kind, 0, 0, taken, '', src.type === 'text' ? undefined : src.color), ...look, ...spawnRect(s.doc, src, side) };
  const edge = makeEdge(taken, { node: src.id }, { node: n.id }, 'flow');
  s.mutate((d) => ({ ...d, nodes: [...d.nodes, n], edges: [...d.edges, edge] }));
  s.select([n.id]);
  // Its first text goes into the step that made it (and the line to it), as for a box put down.
  fresh = n.id;
  s.setEditing(n.id);
}

/** Height a node needs for its text, or null when the text fits. */
function neededHeight(n: Node, text: string): number | null {
  if (!canConnect(n)) return null;
  const need = textHeightFor(n, text);
  return need > n.h ? need : null;
}

export function Canvas() {
  const viewing = useStore((s) => !!s.viewing);
  const svgRef = useRef<SVGSVGElement>(null);
  const doc = useStore((s) => s.doc);
  const view = useStore((s) => s.view);
  const selection = useStore((s) => s.selection);
  const foundIds = useStore((s) => s.found);
  const tool = useStore((s) => s.tool);
  const editing = useStore((s) => s.editing);
  const placing = useStore((s) => s.placing);
  /** Where the pointer is on the board, while something waits to be placed (its outline follows). */
  const [pointer, setPointer] = useState<Pt | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [hoverSide, setHoverSide] = useState<Dir | null>(null);
  /** The box a line was just connected on: no dots on it until the pointer has left it. */
  const [hush, setHush] = useState<string | null>(null);
  const [ghost, setGhost] = useState<Ghost>(null);
  const [guides, setGuides] = useState<{ x?: number; y?: number; gaps?: Gap[] }>({});
  const [busy, setBusy] = useState(false);
  const [space, setSpace] = useState(false);
  const drag = useRef<Drag | null>(null);
  /** The plan last shown, kept while the target stays the same so its routes are not worked out again. */
  const lastPlan = useRef<Plan | null>(null);
  const keepPlan = (plan: Plan | null): Plan | null => {
    const was = lastPlan.current;
    if (plan && was && plan.key === was.key) return was;
    return (lastPlan.current = plan);
  };
  const lastClick = useRef({ id: '', t: 0 });

  const world = (e: { clientX: number; clientY: number }): Pt => {
    const r = svgRef.current!.getBoundingClientRect();
    const v = st().view;
    return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k };
  };
  const begin = (e: RPointerEvent, d: Drag) => {
    drag.current = d;
    gesture = true;
    setBusy(true);
    try {
      svgRef.current!.setPointerCapture(e.pointerId);
    } catch {
      // Pointer already gone (or synthetic) — the drag still works while over the canvas.
    }
  };
  /**
   * Whether this press is the second of a double-click on `id`. If it is, the press's own focusing
   * is called off: it comes after the press is handled, and would take the focus from the text
   * editor the double-click opens (an empty box just dropped would then be called off at once).
   */
  const doubleClick = (e: RPointerEvent, id: string): boolean => {
    const now = performance.now();
    const hit = lastClick.current.id === id && now - lastClick.current.t < 450;
    lastClick.current = { id: hit ? '' : id, t: now };
    if (hit) e.preventDefault();
    return hit;
  };

  useLayoutEffect(() => st().fit(), []);

  // Wheel: scroll pans, ctrl/⌘ + wheel (and trackpad pinch) zooms about the cursor.
  useEffect(() => {
    const el = svgRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = st().view;
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        // A pinch comes in small steps; a mouse wheel's notch is far larger (about 100px, and
        // more on Windows with more lines per notch): capped, a notch zooms about as far as ＋/−.
        const dy = Math.max(-25, Math.min(25, e.deltaY));
        const k = Math.min(4, Math.max(0.1, v.k * Math.exp(-dy * 0.01)));
        st().setView({ k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k });
      } else {
        st().setView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
      }
    };
    // A trackpad pinch: Chrome sends it as a wheel with Ctrl held (above); Safari and the macOS
    // app's webview send gesture events instead, with the scale since the pinch began.
    type Gesture = UIEvent & { scale: number; clientX: number; clientY: number };
    let start: { k: number; scale: number } | null = null;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      start = { k: st().view.k, scale: (e as Gesture).scale || 1 };
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (!start) return;
      const g = e as Gesture;
      const v = st().view;
      const r = el.getBoundingClientRect();
      const px = g.clientX - r.left;
      const py = g.clientY - r.top;
      const k = Math.min(4, Math.max(0.1, (start.k * g.scale) / start.scale));
      st().setView({ k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k });
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      start = null;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGestureStart);
    el.addEventListener('gesturechange', onGestureChange);
    el.addEventListener('gestureend', onGestureEnd);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('gestureend', onGestureEnd);
    };
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // ⌘/Ctrl+Space switches the input source or opens Spotlight; the OS then
      // swallows the key-up, which would leave the canvas stuck in pan mode.
      // A focused button takes Space to be pressed, and an IME converting takes it to convert.
      // (On the field that takes the IME's typing, a key the IME does not take is not converting,
      // whatever Chrome says: see the keys in App.)
      const composing = e.isComposing && !(isCatcher(e.target) && e.keyCode !== 229);
      if (e.code !== 'Space' || composing || isField(e.target) || onControl(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return setSpace(false);
      e.preventDefault();
      setSpace(true);
    };
    // Any key-up ends space-pan: the Space key-up itself can go missing when focus moves away.
    const up = () => setSpace(false);
    // Leaving the window mid-gesture must not leave a drag or pan half-finished.
    const reset = () => {
      drag.current = null;
      gesture = false;
      setSpace(false);
      setBusy(false);
      setGhost(null);
      setGuides({});
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', reset);
    };
  }, []);

  // An edit target that no longer exists (deleted, undone, replaced by another tab) must not block the UI.
  useEffect(() => {
    if (editing && !doc.nodes.some((n) => n.id === editing) && !doc.edges.some((e) => e.id === editing)) st().setEditing(null);
  }, [editing, doc]);

  // A press on the board takes the keys back from a field left focused (the library's search, a
  // panel's input): the next keys typed go to what is selected here, not into that field.
  const letGoOfFields = () => {
    const a = document.activeElement;
    if (a instanceof HTMLElement && a !== document.body && !a.closest('.text-editor-box')) a.blur();
  };

  // Right-click: what is under the pointer is selected (unless it already is, with others) and a menu opens there.
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  // Keys pass through the menu, so another board can open under it (⌘⇧], ⌘K): it closes then.
  useLayoutEffect(() => setMenuAt(null), [doc.id]);
  const onContextMenu = (e: RMouseEvent) => {
    e.preventDefault();
    if (inGesture() || st().editing) return;
    const s = st();
    const hit = nodeAt(s.doc, world(e));
    if (hit && !s.selection.includes(hit.id)) s.select([hit.id]);
    else if (!hit && !s.selection.some((id) => s.doc.edges.some((x) => x.id === id))) s.select([]);
    const r = svgRef.current!.getBoundingClientRect();
    setMenuAt({ x: e.clientX - r.left, y: e.clientY - r.top });
  };

  const onBackgroundDown = (e: RPointerEvent) => {
    if (e.button === 1 || tool === 'pan' || space) {
      const v = st().view;
      return begin(e, { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: v.x, vy: v.y });
    }
    if (e.button !== 0) return;
    const p = world(e);
    if (st().placing) {
      const what = st().placing!;
      st().setPlacing(null);
      return what.place(p);
    }
    // A box tool: a click puts one there, a drag draws it out to the size wanted.
    if (placesBox(tool) && !st().viewing) return begin(e, { kind: 'place', start: p });
    // Double-click on empty canvas drops a box and starts typing, like a whiteboard.
    if (doubleClick(e, 'canvas') && !st().viewing) return dropBox(p);
    const base = e.shiftKey ? st().selection : [];
    st().select(base);
    begin(e, { kind: 'marquee', start: p, base });
  };

  const onNodeDown = (e: RPointerEvent, n: Node) => {
    // While something waits to be placed, a click on a box goes through to the board (into an area, say).
    if (e.button !== 0 || tool !== 'select' || space || st().placing) return;
    e.stopPropagation();
    // ⌘-click on a link in a box's text follows it; a plain click takes the box, as anywhere on it.
    // (The board's text lets the pointer through to its box, so the link is found by where it is drawn.)
    const href = e.metaKey || e.ctrlKey ? [...svgRef.current!.querySelectorAll('a[href]')].find((a) => [...a.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom))?.getAttribute('href') : null;
    if (href) return openLink(href);
    const s = st();
    // On an old state, a click shows what it was (in the panel), and nothing moves.
    if (s.viewing) return s.select(e.shiftKey ? (s.selection.includes(n.id) ? s.selection.filter((id) => id !== n.id) : [...s.selection, n.id]) : [n.id]);
    if (doubleClick(e, n.id) && hasText(n)) {
      // Double-clicking the body of an area frame adds a box there; its title strip renames it.
      const p = world(e);
      if (n.type === 'frame' && p.y > n.y + frameTitleHeight(n)) return dropBox(p);
      s.select([n.id]);
      s.setEditing(n.id);
      return;
    }
    // Inside an area, a drag picks out what is there by a marquee, as on the bare board; the area
    // itself is taken by its title strip (or anywhere, once it is selected).
    if (n.type === 'frame' && !s.selection.includes(n.id)) {
      const p = world(e);
      if (p.y > n.y + frameTitleHeight(n)) {
        const base = e.shiftKey ? s.selection : [];
        s.select(base);
        return begin(e, { kind: 'marquee', start: p, base, area: { id: n.id, sx: e.clientX, sy: e.clientY } });
      }
    }
    let sel = s.selection;
    if (e.shiftKey) sel = sel.includes(n.id) ? sel.filter((id) => id !== n.id) : [...sel, n.id];
    else if (!sel.includes(n.id)) sel = [n.id];
    s.select(sel);
    const lead = n.id;
    // Alt-drag leaves the originals behind and drags fresh copies, made once the pointer moves: a
    // mere Alt-click copies nothing.
    const dup = e.altKey && sel.includes(n.id);
    const now = st().doc;
    const ids = new Set(sel);
    const orig = new Map<string, Pt>();
    for (const m of now.nodes) {
      if (!ids.has(m.id)) continue;
      orig.set(m.id, { x: m.x, y: m.y });
      // A frame carries along whatever sits inside it.
      if (m.type === 'frame') {
        for (const c of now.nodes) {
          // ... but never the floor plan laid under the drawing.
          if (c.id !== m.id && !isUnderlay(c) && contains(m, center(nodeRect(c)))) orig.set(c.id, { x: c.x, y: c.y });
        }
      }
    }
    // Hand-placed bends travel with a cable when both of its ends are being moved.
    const routes = new Map<string, Pt[]>();
    for (const edge of now.edges) if (edge.route && orig.has(edge.from.node) && orig.has(edge.to.node)) routes.set(edge.id, edge.route);
    if (orig.has(lead)) begin(e, { kind: 'move', start: world(e), orig, routes, lead, moved: false, dup });
  };

  const onEdgeDown = (e: RPointerEvent, id: string) => {
    if (e.button !== 0 || tool !== 'select' || space || st().placing) return;
    e.stopPropagation();
    const s = st();
    if (doubleClick(e, id) && !s.viewing) {
      s.select([id]);
      s.setEditing(id);
      return;
    }
    // Shift+click takes a line into the selection or out of it, as with shapes.
    s.select(e.shiftKey ? (s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id]) : [id]);
  };

  const onDoubleClick = (e: RMouseEvent) => {
    const s = st();
    if (s.editing || tool !== 'select' || s.viewing) return;
    const p = world(e);
    const n = nodeAt(s.doc, p);
    const tol = 8 / s.view.k;
    const edge = s.doc.edges.find((x) => {
      const pts = routeEdges(s.doc).get(x.id) ?? [];
      return pts.some((a, i) => i > 0 && distToSegment(p, pts[i - 1], a) < tol);
    });
    const id = n && hasText(n) && n.type !== 'frame' ? n.id : (edge?.id ?? (n?.type === 'frame' && p.y < n.y + frameTitleHeight(n) ? n.id : null));
    if (!id) return;
    s.select([id]);
    s.setEditing(id);
  };

  const onLabelDown = (e: RPointerEvent, id: string) => {
    if (e.button !== 0 || tool !== 'select' || space || st().placing) return;
    e.stopPropagation();
    const s = st();
    if (doubleClick(e, id) && !s.viewing) {
      s.select([id]);
      s.setEditing(id);
      return;
    }
    s.select(e.shiftKey ? (s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id]) : [id]);
    if (!s.viewing) begin(e, { kind: 'label', id, start: world(e), moved: false });
  };

  const onSegmentDown = (e: RPointerEvent, id: string, seg: number, horizontal: boolean, route: Pt[]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    begin(e, { kind: 'segment', id, seg, horizontal, start: world(e), route, moved: false });
  };

  const onEndDown = (e: RPointerEvent, id: string, end: 'from' | 'to', other: Pt) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    begin(e, { kind: 'reconnect', id, end, other });
  };

  const onHandleDown = (e: RPointerEvent, from: EdgeEnd, at: Pt, side?: Dir) => {
    if (e.button !== 0 || space) return;
    e.stopPropagation();
    begin(e, { kind: 'connect', from, at, side, sx: e.clientX, sy: e.clientY, trail: [at] });
  };

  /** A press on a port's target: the port nearest the pointer starts the line (targets of close ports overlap). */
  const takePort = (e: RPointerEvent, end: EdgeEnd, at: Pt) => {
    const w = world(e);
    let best = { end, at, d: Math.hypot(at.x - w.x, at.y - w.y) };
    const n = st().doc.nodes.find((x) => x.id === end.node);
    if (n?.type === 'device')
      for (const q of n.ports) {
        const p = portPos(n, q.id);
        const d = p ? Math.hypot(p.x - w.x, p.y - w.y) : Infinity;
        if (p && d < best.d) best = { end: { node: n.id, port: q.id }, at: p, d };
      }
    onHandleDown(e, best.end, best.at);
  };

  const onResizeDown = (e: RPointerEvent, n: Node, corner: Corner) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    // Pictures keep their proportions unless Shift is held.
    begin(e, { kind: 'resize', id: n.id, corner, start: world(e), orig: nodeRect(n), moved: false, lock: n.type === 'image' ? n.w / n.h : undefined });
  };

  /**
   * Snap the dragged node's edges / centre to those of its neighbours, or what is dragged to an even
   * spacing in its row or column; falls back to the grid. `locked`: the axis Shift holds still, where
   * nothing is snapped (not even to the grid).
   */
  const smartSnap = (d: Extract<Drag, { kind: 'move' }>, dx: number, dy: number, free: boolean, locked?: 'x' | 'y') => {
    const s = st();
    const lead = s.doc.nodes.find((n) => n.id === d.lead)!;
    const o = d.orig.get(d.lead)!;
    const { w, h } = nodeRect(lead);
    const tol = 6 / s.view.k;
    const others = s.doc.nodes.filter((n) => !d.orig.has(n.id) && n.type !== 'frame').map(nodeRect);
    const axis = (pos: number, size: number, targets: (r: Rect) => number[]): Snap => {
      let best: Snap | null = null;
      for (const r of others) {
        for (const target of targets(r)) {
          for (const offset of [0, size / 2, size]) {
            const diff = target - (pos + offset);
            if (Math.abs(diff) < tol && (!best || Math.abs(diff) < Math.abs(best.delta))) best = { delta: diff, guide: target };
          }
        }
      }
      return best ?? { delta: (free ? Math.round(pos) : snap(pos)) - pos };
    };
    // A cable to a node that stays put: bring the two ports level, so the cable runs dead straight.
    // Ports sit at odd offsets inside a device, so neither the grid nor edge alignment gets them there.
    let level: { delta: number; guide: number } | null = null;
    const byId = new Map(s.doc.nodes.map((n) => [n.id, n]));
    const levelOf = (n: Node, end: EdgeEnd, at: Pt): number => {
      const port = n.type === 'device' && end.port ? portPos({ ...n, ...at }, end.port) : null;
      return port ? port.y : at.y + nodeRect(n).h / 2;
    };
    for (const edge of s.doc.edges) {
      const fromMoves = d.orig.has(edge.from.node);
      if (fromMoves === d.orig.has(edge.to.node) || (!edge.from.port && !edge.to.port)) continue;
      const [mine, theirs] = fromMoves ? [edge.from, edge.to] : [edge.to, edge.from];
      const moving = byId.get(mine.node);
      const fixed = byId.get(theirs.node);
      if (!moving || !fixed) continue;
      const target = levelOf(fixed, theirs, fixed);
      const diff = target - (levelOf(moving, mine, d.orig.get(moving.id)!) + dy);
      if (Math.abs(diff) < tol && (!level || Math.abs(diff) < Math.abs(level.delta))) level = { delta: diff, guide: target };
    }
    const nearX = axis(o.x + dx, w, (r) => [r.x, r.x + r.w / 2, r.x + r.w]);
    const nearY = level ?? axis(o.y + dy, h, (r) => [r.y, r.y + r.h / 2, r.y + r.h]);
    const ax = locked === 'x' ? held(nearX) : nearX;
    const ay = locked === 'y' ? held(nearY) : nearY;
    // Spaced as a whole, like with like: an area among the other areas, anything else among the
    // things that are not areas. The floor plan under the drawing is no neighbour.
    const moved = s.doc.nodes.filter((n) => d.orig.has(n.id));
    const areas = moved.some((n) => n.type === 'frame');
    const rects = moved.filter((n) => !areas || n.type === 'frame').map((n) => ({ ...nodeRect(n), ...d.orig.get(n.id)! }));
    const left = Math.min(...rects.map((r) => r.x));
    const top = Math.min(...rects.map((r) => r.y));
    const whole = { x: left, y: top, w: Math.max(...rects.map((r) => r.x + r.w)) - left, h: Math.max(...rects.map((r) => r.y + r.h)) - top };
    const peers = s.doc.nodes.filter((n) => !d.orig.has(n.id) && !isUnderlay(n) && (n.type === 'frame') === areas).map(nodeRect);
    // The closer of the two wins; the grid is only what is left when neither is near.
    const even = (near: Snap, spaced: number | null) => (spaced !== null && (near.guide === undefined || Math.abs(spaced) < Math.abs(near.delta)) ? { delta: spaced } : near);
    const fx = locked === 'x' ? ax : even(ax, spacingSnap({ ...whole, x: left + dx, y: top + dy + ay.delta }, peers, 'x', tol));
    const fy = locked === 'y' || level ? ay : even(ay, spacingSnap({ ...whole, x: left + dx + ax.delta, y: top + dy }, peers, 'y', tol));
    const there = { ...whole, x: left + dx + fx.delta, y: top + dy + fy.delta };
    setGuides({ x: fx.guide, y: fy.guide, gaps: [...equalGaps(there, peers, 'x'), ...equalGaps(there, peers, 'y')] });
    return { sx: dx + fx.delta, sy: dy + fy.delta };
  };

  const onMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (st().placing || placesBox(st().tool)) setPointer(world(e));
    if (!d) return;
    const s = st();
    if (d.kind === 'pan') {
      s.setView({ ...s.view, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy });
      return;
    }
    const p = world(e);
    if (d.kind === 'marquee') {
      const rect = { x: Math.min(d.start.x, p.x), y: Math.min(d.start.y, p.y), w: Math.abs(p.x - d.start.x), h: Math.abs(p.y - d.start.y) };
      setGhost({ kind: 'marquee', rect });
      const hit = s.doc.nodes.filter((n) => {
        if (isUnderlay(n)) return false;
        const r = nodeRect(n);
        // Frames need to be fully enclosed, otherwise every marquee inside one would grab it.
        return n.type === 'frame' ? contains(rect, r) && contains(rect, { x: r.x + r.w, y: r.y + r.h }) : intersects(rect, r);
      });
      // Lines the frame passes over are taken too (to delete them, say); a line drawn as tags by its tags.
      const routes = routeEdges(s.doc);
      const lines = s.doc.edges.filter((x) =>
        isTagged(s.doc, x) ? edgeTags(s.doc, x, SCREEN).some((t) => intersects(rect, t)) : (routes.get(x.id) ?? []).some((q, i, pts) => i > 0 && segmentHits(pts[i - 1], q, rect)),
      );
      s.select([...new Set([...d.base, ...hit.map((n) => n.id), ...lines.map((x) => x.id)])]);
      return;
    }
    if (d.kind === 'place') {
      const rect = { x: Math.min(d.start.x, p.x), y: Math.min(d.start.y, p.y), w: Math.abs(p.x - d.start.x), h: Math.abs(p.y - d.start.y) };
      setGhost(tool !== 'sequence' && (rect.w > 8 / s.view.k || rect.h > 8 / s.view.k) ? { kind: 'size', rect } : null);
      return;
    }
    if (d.kind === 'connect') {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= 4) return;
      // The way the pointer goes is kept: a line traced around things is drawn that way.
      const last = d.trail[d.trail.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) * s.view.k >= 3) d.trail.push(p);
      // Nothing to land on: a box of the same kind will be made there (from a shape).
      setGhost({ kind: 'connect', a: d.at, b: p, plan: keepPlan(planConnect(s.doc, d, p, s.view.k) ?? planSpawn(s.doc, d, p)) });
      return;
    }
    if (d.kind === 'reconnect') {
      setGhost({ kind: 'connect', a: d.other, b: p, plan: keepPlan(planReconnect(s.doc, d, p, s.view.k)) });
      return;
    }
    if (d.kind === 'label') {
      if (!d.moved) {
        if (Math.hypot(p.x - d.start.x, p.y - d.start.y) * s.view.k < 3) return;
        d.moved = true;
        s.checkpoint();
      }
      const pts = routeEdges(s.doc).get(d.id);
      if (!pts) return;
      // The label slides along its line; near the middle it settles back on the default spot.
      const t = Math.min(0.96, Math.max(0.04, nearestT(pts, p)));
      s.updateEdge(d.id, { labelAt: Math.abs(t - 0.5) < 0.02 ? undefined : Math.round(t * 1000) / 1000 }, false);
      return;
    }
    if (d.kind === 'segment') {
      const delta = d.horizontal ? p.y - d.start.y : p.x - d.start.x;
      if (!d.moved) {
        if (Math.abs(delta) * s.view.k < 3) return;
        d.moved = true;
        s.checkpoint();
      }
      // Slide the segment sideways: both of its bend points move together. Close to the level of
      // the bend before or after, it clicks into line with it — that is how a detour is undone.
      const base = d.horizontal ? d.route[d.seg].y : d.route[d.seg].x;
      let v = e.altKey ? base + delta : snap(base + delta);
      let snapped = false;
      for (const near of [d.route[d.seg - 1], d.route[d.seg + 2]]) {
        const c = near && (d.horizontal ? near.y : near.x);
        if (c != null && Math.abs(base + delta - c) < 9 / s.view.k) {
          v = c;
          snapped = true;
        }
      }
      // The guide shows the moment the segment is back in line.
      setGuides(snapped ? (d.horizontal ? { y: v } : { x: v }) : {});
      const route = d.route.map((q, i) => (i !== d.seg && i !== d.seg + 1 ? q : d.horizontal ? { x: q.x, y: v } : { x: v, y: q.y }));
      s.updateEdge(d.id, { route, tidied: undefined }, false);
      return;
    }
    let dx = p.x - d.start.x;
    let dy = p.y - d.start.y;
    if (!d.moved) {
      if (Math.hypot(dx, dy) * s.view.k < 3) return;
      d.moved = true;
      s.checkpoint();
      if (d.kind === 'move' && d.dup) {
        // The copies take the originals' places in the drag (in the same undo step).
        const map = duplicateInPlace(s.selection.filter((id) => s.doc.nodes.some((n) => n.id === id)));
        d.orig = new Map([...d.orig].map(([id, q]) => [map.get(id) ?? id, q]));
        d.routes = new Map([...d.routes].map(([id, r]) => [map.get(id) ?? id, r]));
        d.lead = map.get(d.lead) ?? d.lead;
      }
    }
    const grid = (v: number): number => (e.altKey ? Math.round(v) : snap(v));
    if (d.kind === 'move') {
      // Shift constrains the drag to one axis.
      let locked: 'x' | 'y' | undefined;
      if (e.shiftKey) {
        locked = Math.abs(dx) > Math.abs(dy) ? 'y' : 'x';
        if (locked === 'y') dy = 0;
        else dx = 0;
      }
      const { sx, sy } = smartSnap(d, dx, dy, e.metaKey || e.ctrlKey, locked);
      s.mutate(
        (doc) => ({
          ...doc,
          nodes: doc.nodes.map((n) => {
            const o = d.orig.get(n.id);
            // Two decimals: exact enough to keep a snapped cable straight, without float noise in the file.
            return o ? { ...n, x: Math.round((o.x + sx) * 100) / 100, y: Math.round((o.y + sy) * 100) / 100 } : n;
          }),
          edges: d.routes.size ? doc.edges.map((edge) => (d.routes.has(edge.id) ? { ...edge, route: d.routes.get(edge.id)!.map((q) => ({ x: q.x + sx, y: q.y + sy })) } : edge)) : doc.edges,
        }),
        false,
      );
      return;
    }
    const o = d.orig;
    let { x, y, w, h } = o;
    // A sequence diagram stops at the smallest size it stays readable at; anything smaller would
    // move its corner without making it any smaller, so the diagram would slide away.
    const resized = s.doc.nodes.find((n) => n.id === d.id);
    const min = resized?.type === 'sequence' ? seqLayout(resized.text, 1, 1, seqScale(resized.fontSize)) : MIN;
    // The edge being dragged snaps like a moved node does: to the edges and centres of the other
    // nodes, and to the position that gives this node the same width or height as one of them.
    const tol = 6 / s.view.k;
    const free = e.metaKey || e.ctrlKey;
    const rects = free ? [] : s.doc.nodes.filter((n) => n.id !== d.id).map(nodeRect);
    const guide: { x?: number; y?: number } = {};
    const snapEdge = (raw: number, horizontal: boolean, anchor: number): number => {
      let best: number | null = null;
      let line: number | undefined;
      for (const r of rects) {
        const lines = horizontal ? [r.x, r.x + r.w / 2, r.x + r.w] : [r.y, r.y + r.h / 2, r.y + r.h];
        const same = anchor + Math.sign(raw - anchor) * (horizontal ? r.w : r.h);
        for (const [v, shown] of [...lines.map((v) => [v, v] as const), [same, undefined] as const]) {
          if (Math.abs(v - raw) < tol && (best === null || Math.abs(v - raw) < Math.abs(best - raw))) {
            best = v;
            line = shown;
          }
        }
      }
      if (best === null) return grid(raw);
      if (line !== undefined) guide[horizontal ? 'x' : 'y'] = line;
      return best;
    };
    if (d.corner.includes('e')) w = Math.max(min.w, snapEdge(o.x + o.w + dx, true, o.x) - o.x);
    if (d.corner.includes('w')) {
      x = Math.min(snapEdge(o.x + dx, true, o.x + o.w), o.x + o.w - min.w);
      w = o.x + o.w - x;
    }
    if (d.corner === 'se' || d.corner === 'sw') h = Math.max(min.h, snapEdge(o.y + o.h + dy, false, o.y) - o.y);
    if (d.corner === 'ne' || d.corner === 'nw') {
      y = Math.min(snapEdge(o.y + dy, false, o.y + o.h), o.y + o.h - min.h);
      h = o.y + o.h - y;
    }
    setGuides(guide);
    if (d.lock && !e.shiftKey) {
      h = Math.max(min.h, Math.round(w / d.lock));
      if (d.corner === 'ne' || d.corner === 'nw') y = o.y + o.h - h;
      // The height follows the width here, so only the horizontal guide means anything.
      setGuides({ x: guide.x });
    }
    s.updateNode(d.id, { x, y, w, h }, false);
  };

  /** A gesture the system called off (a touch taken over, the pointer lost): it ends where it is, making nothing. */
  const onCancel = () => {
    drag.current = null;
    gesture = false;
    lastPlan.current = null;
    setGhost(null);
    setGuides({});
    setBusy(false);
  };

  const onUp = (e: RPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    gesture = false;
    setGhost(null);
    lastPlan.current = null;
    // The pointer was held by the canvas, so the box it left from never heard it go: its dots
    // would stay lit. They come back as soon as the pointer moves onto a box again.
    if (d?.kind === 'connect' || d?.kind === 'reconnect') {
      setHoverSide(null);
      setHover(null);
      setHush(nodeAt(st().doc, world(e))?.id ?? null);
    }
    setGuides({});
    setBusy(false);
    if (d?.kind === 'place') {
      // Worked out from the pointer itself: a quick drag may end before its outline was ever drawn.
      const p = world(e);
      const rect = { x: Math.min(d.start.x, p.x), y: Math.min(d.start.y, p.y), w: Math.abs(p.x - d.start.x), h: Math.abs(p.y - d.start.y) };
      const sized = tool !== 'sequence' && (rect.w > 8 / st().view.k || rect.h > 8 / st().view.k);
      if (placesBox(tool)) insertNode(tool, sized ? center(rect) : d.start, sized ? rect : undefined);
      return;
    }
    if (d?.kind === 'marquee' && d.area && Math.hypot(e.clientX - d.area.sx, e.clientY - d.area.sy) <= 4) {
      const id = d.area.id;
      st().select(e.shiftKey ? (d.base.includes(id) ? d.base.filter((x) => x !== id) : [...d.base, id]) : [id]);
      return;
    }
    if (d?.kind === 'segment') {
      // Bends that ended up on a straight run are dropped; a route with none left is automatic again.
      const s = st();
      const pts = d.moved ? routeEdges(s.doc).get(d.id) : undefined;
      if (pts) {
        const route = simplify(pts).slice(1, -1);
        s.updateEdge(d.id, { route: route.length >= 2 ? route : undefined, tidied: undefined }, false);
      }
      return;
    }
    if (d?.kind === 'reconnect') {
      const s = st();
      const plan = planReconnect(s.doc, d, world(e), s.view.k);
      if (plan) s.setDoc(plan.doc);
      return;
    }
    if (d?.kind !== 'connect') return;
    const s = st();
    // A plain click on a side dot adds the next shape in that direction.
    if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= 4) {
      if (d.side) spawnFrom(d.from.node, d.side);
      return;
    }
    const p = world(e);
    const plan = planConnect(s.doc, d, p, s.view.k);
    const made = plan ? null : planSpawn(s.doc, d, p);
    if (plan) {
      s.setDoc(plan.doc);
      s.select([plan.edge]);
    } else if (made?.made) {
      // Dropping on empty canvas puts the next shape right there, ready to be named.
      s.setDoc(made.doc);
      s.select([made.made]);
      fresh = made.made;
      s.setEditing(made.made);
    }
  };

  const sel = new Set(selection);
  const found = foundIds && new Set(foundIds);
  const routes = routeEdges(doc);
  // An underlay (a floor plan) lies beneath everything and lets the pointer through.
  const underlays = doc.nodes.filter(isUnderlay);
  const frames = framesInOrder(doc);
  const others = doc.nodes.filter((n) => n.type !== 'frame' && !isUnderlay(n));
  const single = selection.length === 1 ? doc.nodes.find((n) => n.id === selection[0]) : undefined;
  const selectedEdge = selection.length === 1 ? doc.edges.find((e) => e.id === selection[0]) : undefined;
  const handleNode = doc.nodes.find((n) => n.id === hover && n.id !== hush && hasHandles(n)) ?? (single && hasHandles(single) ? single : undefined);
  const hs = 8 / view.k;
  // An old state from the history is only looked at: no handles, bar or dots to edit it with.
  const idle = tool === 'select' && !editing && !busy && !viewing;
  const cursor = space || tool === 'pan' ? 'grab' : tool === 'select' && !placing ? 'default' : 'crosshair';
  // What waits to be placed, outlined under the pointer: a library item, or the box an armed tool makes.
  const waiting = placing ? { label: placing.label, size: placing.size } : placesBox(tool) && boxSize(tool) && !busy ? { label: '', size: boxSize(tool)! } : null;
  const preview = idle && handleNode && canConnect(handleNode) && hoverSide ? spawnRect(doc, handleNode, hoverSide) : null;

  // While searching, what was not found fades (areas less, so the found keep their setting).
  const faded = (id: string, frame = false): number | undefined => (found && !found.has(id) ? (frame ? 0.5 : 0.22) : undefined);
  const nodeGroup = (n: Node) => (
    <g
      key={n.id}
      opacity={faded(n.id, n.type === 'frame')}
      onPointerDown={(e) => onNodeDown(e, n)}
      onPointerEnter={() => setHover(n.id)}
      onPointerLeave={() => {
        setHover((h) => (h === n.id ? null : h));
        setHush((h) => (h === n.id ? null : h));
      }}
      style={{ cursor: tool === 'select' && !space ? 'move' : undefined }}
    >
      <NodeView n={editing === n.id && canConnect(n) ? { ...n, text: '' } : n} theme={SCREEN} doc={doc} />
    </g>
  );
  const devicePorts = (render: (key: string, p: Pt, end: EdgeEnd, side: 'left' | 'right') => ReactNode) =>
    others.flatMap((n) => (n.type === 'device' ? n.ports.map((port) => render(`${n.id}/${port.id}`, portPos(n, port.id)!, { node: n.id, port: port.id }, port.side)) : []));

  return (
    <div
      id="canvas"
      className="canvas"
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void insertImages([...e.dataTransfer.files], world(e));
      }}
    >
      <svg ref={svgRef} width="100%" height="100%" style={{ cursor }} onPointerDownCapture={letGoOfFields} onPointerDown={onBackgroundDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onPointerLeave={() => setPointer(null)} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}>
        <defs>
          <pattern id="dots" width={20 * view.k} height={20 * view.k} patternUnits="userSpaceOnUse" x={view.x} y={view.y}>
            <circle cx={1} cy={1} r={1} fill="#cbd5e1" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="#f4f6f9" />
        {view.k > 0.4 && <rect width="100%" height="100%" fill="url(#dots)" />}
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {underlays.map((n) => (
            <NodeView key={n.id} n={n} theme={SCREEN} doc={doc} />
          ))}
          {frames.map(nodeGroup)}
          {(doc.hops ? hopOrder(doc) : doc.edges).map((e) => {
            const pts = routes.get(e.id);
            if (!pts) return null;
            if (isTagged(doc, e)) {
              // No line to grab: the two tags are the cable's handles.
              return (
                <g key={e.id} opacity={faded(e.id)} onPointerDown={(ev) => onEdgeDown(ev, e.id)} style={{ cursor: 'pointer' }}>
                  <EdgeView doc={doc} e={e} theme={SCREEN} />
                  {edgeTags(doc, e, SCREEN).map((t, i) => (
                    <rect key={i} x={t.x - 2} y={t.y - 2} width={t.w + 4} height={t.h + 4} rx={4} fill="transparent" stroke={sel.has(e.id) ? ACCENT : 'none'} strokeWidth={2 / view.k} />
                  ))}
                </g>
              );
            }
            const d = pathD(pts, 8);
            return (
              <g key={e.id} opacity={faded(e.id)} onPointerDown={(ev) => onEdgeDown(ev, e.id)} style={{ cursor: 'pointer' }}>
                {sel.has(e.id) && <path d={d} fill="none" stroke={ACCENT} strokeOpacity={0.28} strokeWidth={9} strokeLinecap="round" />}
                <EdgeView doc={doc} e={e} theme={SCREEN} hideLabel />
                <path d={d} fill="none" stroke="transparent" strokeWidth={14 / view.k} />
              </g>
            );
          })}
          <HopCaps doc={doc} theme={SCREEN} />
          {/* The labels after every line, so no line runs over another's label; each is a handle to slide it along its line. */}
          {doc.edges.map((e) => {
            if (editing === e.id || isTagged(doc, e)) return null;
            const labelBox = edgeLabelBox(doc, e, SCREEN);
            if (!labelBox) return null;
            return (
              <g key={`label-${e.id}`} opacity={faded(e.id)}>
                <LabelChip doc={doc} e={e} theme={SCREEN} />
                <rect x={labelBox.x} y={labelBox.y} width={labelBox.w} height={labelBox.h} fill="transparent" style={{ cursor: 'grab' }} onPointerDown={(ev) => onLabelDown(ev, e.id)} />
              </g>
            );
          })}
          {others.map(nodeGroup)}
          <SharedMarks doc={doc} />
          <CommentPins doc={doc} sel={sel} />

          {preview && handleNode && hoverSide && (
            <g pointerEvents="none" opacity={0.55}>
              <line {...previewLine(sidePoint(nodeRect(handleNode), hoverSide), preview)} stroke="#76869a" strokeWidth={2.4} strokeLinecap="round" />
              <rect x={preview.x} y={preview.y} width={preview.w} height={preview.h} rx={4} fill="#fff" stroke="#b4bfcc" strokeWidth={2} />
            </g>
          )}

          {doc.nodes
            .filter((n) => sel.has(n.id))
            .map((n) => {
              const r = nodeRect(n);
              return <rect key={n.id} x={r.x} y={r.y} width={r.w} height={r.h} rx={3} fill="none" stroke={ACCENT} strokeWidth={1.5 / view.k} pointerEvents="none" />;
            })}

          {single &&
            canResize(single) &&
            idle &&
            (() => {
              const r = nodeRect(single);
              const corners: [Corner, number, number, string][] =
                single.type === 'device' || single.type === 'legend'
                  ? [['e', r.x + r.w, r.y + r.h / 2, 'ew-resize']]
                  : [
                      ['nw', r.x, r.y, 'nwse-resize'],
                      ['ne', r.x + r.w, r.y, 'nesw-resize'],
                      ['sw', r.x, r.y + r.h, 'nesw-resize'],
                      ['se', r.x + r.w, r.y + r.h, 'nwse-resize'],
                    ];
              return corners.map(([c, x, y, cur]) => (
                <rect key={c} x={x - hs / 2} y={y - hs / 2} width={hs} height={hs} rx={1.5 / view.k} fill="#fff" stroke={ACCENT} strokeWidth={1.5 / view.k} style={{ cursor: cur }} onPointerDown={(e) => onResizeDown(e, single, c)} />
              ));
            })()}

          {handleNode &&
            idle &&
            SIDES.map((side) => {
              const at = sidePoint(nodeRect(handleNode), side);
              // A junction dot is smaller than its handles: stand them off so they don't pile up on it.
              const off = handleNode.type === 'junction' ? 10 / view.k : 0;
              const p = { x: at.x + (side === 'right' ? off : side === 'left' ? -off : 0), y: at.y + (side === 'bottom' ? off : side === 'top' ? -off : 0) };
              const on = hoverSide === side;
              return (
                <g
                  key={side}
                  onPointerEnter={() => {
                    setHover(handleNode.id);
                    setHoverSide(side);
                  }}
                  onPointerLeave={() => setHoverSide((v) => (v === side ? null : v))}
                  onPointerDown={(e) => onHandleDown(e, { node: handleNode.id }, p, side)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle cx={p.x} cy={p.y} r={12 / view.k} fill="transparent" />
                  <circle cx={p.x} cy={p.y} r={(on ? 9 : 4.5) / view.k} fill={ACCENT} />
                  {on && <path d={arrowGlyph(p, side, 4.5 / view.k)} fill="none" stroke="#fff" strokeWidth={1.6 / view.k} strokeLinecap="round" strokeLinejoin="round" />}
                </g>
              );
            })}

          {idle &&
            devicePorts((key, p, end, side) => {
              // Never smaller on screen than a fingertip of a pointer, however far out the view is
              // zoomed; set a little outside the box, so its edge still takes the box itself; and
              // where the targets of close ports overlap, the port nearest the pointer is the one taken.
              const out = side === 'left' ? -1 : 1;
              const r = Math.max(9, 7 / view.k);
              return <circle key={key} className="port-hit" cx={p.x + out * r * 0.35} cy={p.y} r={r} onPointerDown={(e) => takePort(e, end, p)} />;
            })}
          {idle && selectedEdge && !isTagged(doc, selectedEdge) && (
            <EdgeHandles pts={routes.get(selectedEdge.id) ?? []} k={view.k} manual={!!selectedEdge.route} onSegment={(ev, seg, h, route) => onSegmentDown(ev, selectedEdge.id, seg, h, route)} onEnd={(ev, end, other) => onEndDown(ev, selectedEdge.id, end, other)} />
          )}
          {/* While a cable is being dragged, the port under the cursor lights up as the drop target. */}
          {ghost?.kind === 'connect' &&
            devicePorts((key, p) =>
              Math.hypot(p.x - ghost.b.x, p.y - ghost.b.y) <= 10 ? <circle key={key} cx={p.x} cy={p.y} r={9} fill="rgba(37,99,235,0.2)" stroke={ACCENT} strokeWidth={2} pointerEvents="none" /> : null,
            )}

          {guides.x != null && <line x1={guides.x} y1={-1e5} x2={guides.x} y2={1e5} stroke={GUIDE} strokeWidth={1 / view.k} pointerEvents="none" />}
          {guides.y != null && <line x1={-1e5} y1={guides.y} x2={1e5} y2={guides.y} stroke={GUIDE} strokeWidth={1 / view.k} pointerEvents="none" />}
          {!!guides.gaps?.length && <SpacingMarks gaps={guides.gaps} k={view.k} />}
          {ghost?.kind === 'connect' && <ConnectGhost ghost={ghost} doc={doc} k={view.k} />}
          {waiting && pointer && !ghost && (
            <g pointerEvents="none">
              <rect x={pointer.x - waiting.size.w / 2} y={pointer.y - waiting.size.h / 2} width={waiting.size.w} height={waiting.size.h} rx={4 / view.k} fill="rgba(37,99,235,0.06)" stroke={ACCENT} strokeOpacity={0.7} strokeWidth={1.5 / view.k} strokeDasharray={`${5 / view.k} ${4 / view.k}`} />
              {waiting.label && (
                <text x={pointer.x} y={pointer.y - waiting.size.h / 2 - 6 / view.k} fontSize={11 / view.k} fill={ACCENT} textAnchor="middle" fontFamily={SCREEN.font}>
                  {waiting.label}
                </text>
              )}
            </g>
          )}
          {ghost?.kind === 'size' && <rect x={ghost.rect.x} y={ghost.rect.y} width={ghost.rect.w} height={ghost.rect.h} rx={4 / view.k} fill="rgba(37,99,235,0.06)" stroke={ACCENT} strokeWidth={1.5 / view.k} strokeDasharray={`${5 / view.k} ${4 / view.k}`} pointerEvents="none" />}
          {ghost?.kind === 'marquee' && <rect x={ghost.rect.x} y={ghost.rect.y} width={ghost.rect.w} height={ghost.rect.h} fill="rgba(37,99,235,0.08)" stroke={ACCENT} strokeWidth={1 / view.k} pointerEvents="none" />}
        </g>
      </svg>
      {editing && <TextEditor key={editing} id={editing} />}
      {CATCHES_IME && <ImeCatcher onSpace={() => setSpace(true)} />}
      {/* Keyed by the selection so an open menu never carries over to another object. */}
      {idle && selection.length > 0 && !menuAt && <QuickBar key={selection.join(',')} />}
      {menuAt && <ContextMenu at={menuAt} close={() => setMenuAt(null)} />}
      {doc.nodes.length === 0 && !viewing && !placing && <EmptyHint doc={doc} />}
      {(placing || placesBox(tool)) && !busy && (
        <div className="place-hint">
          {placing ? `「${placing.label}」: 置きたい所をクリック` : tool === 'sequence' ? '置きたい所をクリック' : '置きたい所をクリック、ドラッグで大きさを決めて置く'}
          <span>Esc でやめる</span>
        </div>
      )}
      <div className="zoom">
        <button onClick={() => zoomBy(1 / 1.25)} title="縮小">−</button>
        <button onClick={() => st().setView({ ...view, k: 1 })} title="100%">{Math.round(view.k * 100)}%</button>
        <button onClick={() => zoomBy(1.25)} title="拡大">＋</button>
        <button onClick={() => st().fit()} title={shortcuts('全体表示 (⇧1)')}>全体</button>
      </div>
    </div>
  );
}

/** What to do first on a board with nothing on it yet, in the middle of it. */
function EmptyHint({ doc }: { doc: Doc }) {
  const lib = kindOf(doc).library;
  return (
    <div className="empty-hint">
      {lib ? (
        <>
          <b>まず{lib.label}を置きましょう</b>
          <span>
            左の「{lib.label}」（L キー）から選んでクリックで置き、ポートの●どうしをドラッグで結ぶと線が引けます。
          </span>
        </>
      ) : (
        <b>左のツールで図形を選んで置くか、何もない所をダブルクリックして書き始めます</b>
      )}
      {lib?.set === 'equipment' && <span>エリア枠（F）で場所ごとに囲むと、機材リストの「設置場所」になります。</span>}
      {lib?.set === 'software' && <span>エリア枠（F）で動いている PC ごとに囲むと見やすくなります。</span>}
    </div>
  );
}

/**
 * Chrome on Windows tells the IME there is nothing to type into while no field has the focus, so
 * with the IME on, the first key typed on a selected shape went in as a bare letter ("aか" for
 * "aka"). There, a hidden field holds the focus while one thing that takes text is selected: the
 * IME converts in it, shown over the shape, and what it puts down opens the shape's editor.
 */
const CATCHES_IME = typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows');

function ImeCatcher({ onSpace }: { onSpace: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [converting, setConverting] = useState(false);
  // Shift+1 just pressed: its "！" is not the shape's.
  const bang = useRef(false);
  const only = useStore((s) => (s.selection.length === 1 && !s.editing && !s.viewing ? s.selection[0] : ''));
  const doc = useStore((s) => s.doc);
  const view = useStore((s) => s.view);
  const panel = useStore((s) => s.panel);
  const node = doc.nodes.find((n) => n.id === only);
  const edge = node ? undefined : doc.edges.find((e) => e.id === only);
  const takesText = node ? hasText(node) : !!edge;

  // The field takes the focus only from no one: a field in a panel, the search, a menu keep theirs.
  useEffect(() => {
    if (!takesText) return;
    // Where the press now held down began (null when none is).
    let pressFrom: Element | null = null;
    // `board`: a press on the board, whose text there is to keep is none (the focus put here
    // takes the page's selection along, as a press on the board would let go of it anyway).
    const hold = (board = false) => {
      const el = ref.current;
      const a = document.activeElement;
      if (!el || (a && a !== document.body)) return;
      // A window or the project menu over the board: typing there is not the shape's.
      if (overBoard()) return;
      // Text chosen elsewhere (a cell, a comment …) stays chosen, to be copied.
      const sel = window.getSelection();
      if (!board && sel && !sel.isCollapsed && !el.contains(sel.anchorNode)) return;
      el.focus({ preventScroll: true });
    };
    // A window or the project menu coming over the board (by a key, the focus still here) has the
    // field let go of the focus: the IME would convert in it unseen, the keys going to the menu.
    // Gone again, the focus comes back.
    const cover = () => {
      const el = ref.current;
      if (el && overBoard()) {
        if (document.activeElement === el) el.blur();
      } else hold();
    };
    cover();
    const covered = () => setTimeout(cover);
    const down = (e: PointerEvent) => {
      pressFrom = e.target instanceof Element ? e.target : null;
    };
    // Once let go, after the click it makes (a button clicked lets go of the focus then).
    const up = () => {
      const board = !!pressFrom?.closest('.canvas');
      pressFrom = null;
      setTimeout(() => hold(board));
    };
    // A field left (Escape, a button let go of …) leaves the focus to no one: it comes back here.
    // Not mid-press: what the press is for (choosing text …) is known once it is let go.
    const out = (e: FocusEvent) => {
      if (!e.relatedTarget && !pressFrom) setTimeout(() => hold());
    };
    const back = () => hold();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    document.addEventListener('focusout', out);
    window.addEventListener('focus', back);
    window.addEventListener('keito:overlay', covered);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      document.removeEventListener('focusout', out);
      window.removeEventListener('focus', back);
      window.removeEventListener('keito:overlay', covered);
    };
    // (A window opening or closing is a change of panel.)
  }, [only, takesText, panel]);

  if (!takesText) return null;
  const k = view.k;
  const at = node ? { x: node.x + node.w / 2, y: node.y + node.h / 2 } : labelPoint(routeEdges(doc).get(only) ?? [{ x: 0, y: 0 }], edge?.labelAt);
  return (
    <div
      ref={ref}
      className={`ime-catcher${converting ? ' converting' : ''}`}
      contentEditable
      suppressContentEditableWarning
      style={{ left: view.x + at.x * k, top: view.y + at.y * k, fontSize: 14 * k }}
      // Shift+1 shows the whole board, as with the IME off; the IME takes it for a "！" to convert.
      onKeyDown={(e) => {
        // A window or the project menu came over the board (by a key) with the focus still here:
        // it is let go of before the IME starts on the key.
        if (overBoard()) return e.currentTarget.blur();
        // A key the IME does not take (the IME off, an arrow …) changes nothing here: Chrome may
        // yet put down an earlier Shift+1's "！" on it, which is still to be dropped.
        if (e.keyCode !== 229) return;
        // Nothing being converted: the field is empty, or holds only an earlier Shift+1's "！" (the
        // IME lets go of it when the field is left, but Chrome may go on taking it as converting).
        const idle = /^[!！]?$/.test(e.currentTarget.textContent ?? '');
        bang.current = e.shiftKey && e.code === 'Digit1' && e.keyCode === 229 && idle;
        if (bang.current) st().fit();
      }}
      onCompositionStart={(e) => {
        if (overBoard()) e.currentTarget.blur();
      }}
      // Shown once there is something to convert: Space alone puts down a wide space at once.
      onCompositionUpdate={(e) => {
        // Under a window or the project menu, nothing is shown (and nothing is put down).
        if (overBoard()) return setConverting(false);
        // The "！" of Shift+1 is not shown, and leaving the field has the IME let go of it (the
        // focus then comes back here).
        if (bang.current && /^[!！]$/.test(e.data)) {
          setConverting(false);
          return e.currentTarget.blur();
        }
        bang.current = false;
        setConverting(e.data.trim() !== '');
      }}
      onCompositionEnd={(e) => {
        setConverting(false);
        const text = e.data;
        e.currentTarget.textContent = '';
        // (Also an IME that puts the "！" down at once, without converting.)
        const dropped = bang.current && /^[!！]$/.test(text);
        bang.current = false;
        if (dropped || !text || document.activeElement !== ref.current || overBoard()) return;
        // With the IME on, Space arrives as the IME's own key (no code to know it by) and puts down
        // a wide space: it is the hand for panning, as Space is with the IME off.
        if (text.trim() === '') return onSpace();
        // What the IME put down opens the editor and goes in there, in place of the text as it was
        // (as a letter typed on a selected shape does).
        flushSync(() => st().setEditing(only));
        document.execCommand('insertText', false, text);
      }}
      // Anything put down here without converting (a wide space) is not kept.
      onInput={(e) => {
        if (!(e.nativeEvent as InputEvent).isComposing) e.currentTarget.textContent = '';
      }}
    />
  );
}

function TextEditor({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const doc = useStore((s) => s.doc);
  const view = useStore((s) => s.view);
  const node = doc.nodes.find((n) => n.id === id);
  const edge = doc.edges.find((e) => e.id === id);
  const done = useRef(false);
  const grew = useRef(false);
  const startH = useRef(node?.h);

  // Layout effect: focus must land synchronously so a keystroke that opened the
  // editor (including the first IME key) is typed into it.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerText = node ? node.text : (edge?.label ?? '');
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!node && !edge) return null;
  const k = view.k;
  // Area names stay on one line. A device name or a line's label may run to several, but Enter
  // still finishes it (Shift+Enter breaks the line).
  const oneLine = node?.type === 'frame';
  const enterCommits = oneLine || !node || node.type === 'device';
  const read = (): string => {
    const text = (ref.current?.innerText ?? '').replace(/\n+$/, '');
    return oneLine ? text.replace(/\n/g, ' ') : text;
  };
  // The box follows the text while typing, so a long label never spills out of its shape.
  const grow = () => {
    if (!node) return;
    const h = neededHeight(node, read());
    if (h == null) return;
    if (!grew.current) {
      grew.current = true;
      if (fresh !== id) st().checkpoint();
    }
    st().updateNode(id, { h }, false);
  };
  const commit = () => {
    if (done.current) return;
    done.current = true;
    const s = st();
    const text = read();
    const first = fresh === id;
    const dropped = casual === id;
    fresh = null;
    casual = null;
    if (edge) {
      if (text !== edge.label) s.updateEdge(id, { label: text });
    } else if (node && !text && (node.type === 'text' || (dropped && first))) {
      // A text box left empty would be an invisible, unselectable leftover. Just put down, it is
      // called off altogether: no undo step brings back an empty box.
      s.setEditing(null);
      return first ? s.dropStep() : s.removeIds([id]);
    } else if (node && text !== node.text) {
      const h = neededHeight(node, text);
      // The growth steps (or the box's own making) already opened an undo entry; fold the text into it.
      s.updateNode(id, h == null ? { text } : { text, h }, !grew.current && !first);
    }
    s.setEditing(null);
  };
  // Escape calls the edit off: the text (and the box's height) as they were. A box just put down
  // keeps its first text all the same, as on a whiteboard, unless it is still empty.
  const cancel = () => {
    if (done.current) return;
    if (fresh === id) return commit();
    done.current = true;
    const s = st();
    if (grew.current) s.dropStep();
    else if (node && startH.current != null && node.h !== startH.current) s.updateNode(id, { h: startH.current }, false);
    s.setEditing(null);
  };

  const outline = { boxShadow: `0 0 0 1.5px ${ACCENT}`, borderRadius: 4 };
  let style: CSSProperties;
  if (!node) {
    const at = labelPoint(routeEdges(doc).get(id) ?? [{ x: 0, y: 0 }], edge?.labelAt);
    style = { left: view.x + at.x * k, top: view.y + at.y * k, transform: 'translate(-50%, -50%)', minWidth: 48 * k, fontSize: (edge ? labelFont(doc, edge) + 1.5 : 12) * k, background: '#fff', padding: `${2 * k}px ${6 * k}px`, ...outline };
  } else if (node.type === 'device') {
    style = { left: view.x + node.x * k, top: view.y + node.y * k, width: node.w * k, minHeight: deviceHead(node) * k, fontSize: DEVICE_NAME.size * k, fontWeight: 700, background: '#e8edf3', borderRadius: 6 * k };
  } else if (node.type === 'frame') {
    const size = textSize(node);
    style = { left: view.x + (node.x + 8) * k, top: view.y + (node.y + 5) * k, minWidth: 80 * k, height: (size + 13) * k, fontSize: size * k, fontWeight: textWeight(node), textAlign: 'left', background: '#fff', padding: `0 ${4 * k}px`, ...outline };
  } else {
    // Same width, size and line height as the SVG text, set where its alignment puts it, so plain
    // text does not jump on commit. (Markdown is typed as it is written, and drawn once done.)
    const area = textArea(node);
    const align: { align?: TextAlign; valign?: TextVAlign } = node.type === 'shape' || node.type === 'sticky' || node.type === 'text' ? node : {};
    style = {
      left: view.x + area.x * k,
      top: view.y + area.top * k,
      width: area.w * k,
      height: (area.bottom - area.top) * k,
      fontSize: textSize(node) * k,
      fontWeight: textWeight(node),
      textAlign: align.align ?? 'center',
      justifyContent: align.valign === 'top' ? 'flex-start' : align.valign === 'bottom' ? 'flex-end' : 'center',
    };
    if (node.type === 'shape' && node.fill === 'solid') style.color = STRONG[node.color].text;
  }
  return (
    // The box does the centring and the editable sits inside it as a plain block: an empty
    // editable that is itself a flex container puts its caret at the top instead of the middle.
    <div
      className="text-editor-box"
      style={{ color: INK, lineHeight: TEXT.lineHeight, ...style }}
      onPointerDown={(e) => {
        e.stopPropagation();
        // A click beside the text still belongs to the editor.
        if (e.target === e.currentTarget) {
          e.preventDefault();
          ref.current?.focus();
        }
      }}
    >
      <div
        ref={ref}
        className="text-editor"
        contentEditable
        suppressContentEditableWarning
        data-placeholder={edge ? 'ラベル' : 'テキストを入力'}
        onInput={grow}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          // While the IME is composing, Enter / Escape belong to the conversion, not to us.
          if (composing(e)) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          } else if (e.key === 'Enter' && ((enterCommits && !e.shiftKey) || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            commit();
          }
        }}
      />
    </div>
  );
}
