import type { ReactNode } from 'react';
import { CAPTION_SIZE, DEV, DEVICE_NAME, DEVICE_SUB, captionBox, crossingGaps, crossings, deviceHead, deviceHeadLines, deviceNameWidth, deviceSub, deviceSubWidth, hopOrder, isTagged, isUnderlay, labelPoint, nodeSize, pathD, portPos, routeEdges } from '../model/geometry';
import { edgeLabel, labelFont, labelSize, tagFont } from '../model/labels';
import { LEGEND, legendLayout } from '../model/legend';
import { lineColor, lineDashed, mix, signalColor } from '../model/lineColor';
import { cableIds, idShown, ipIssues, lengthShown, powerLoads } from '../model/lists';
import { BLOCK_WORD, SEQ, SEQ_TEXT, parseSequence, seqBands, seqBlocks, seqLayout, seqPlace, seqScale } from '../model/sequence';
import { IP_SIZE, LOAD_SIZE, ipBadgeWidth, loadBadgeText, tagsStacked } from '../model/badges';
import { PALETTE, PLAIN_DEVICE, STICKY, STRONG, deviceTint } from '../model/signals';
import { MONO_FONT, UI_FONT, measure, wrapName, wrapText } from '../model/text';
import { layoutText } from '../model/markdown';
import { safeUrl } from '../model/url';
import type { DeviceNode, Doc, Edge, Node, Pt, Rect, SequenceNode, ShapeNode, StickyNode, TextNode } from '../model/types';
import { assetUrl } from '../platform/storage';
import { linkClick } from '../platform/io';

/** How the board is drawn; the screen and every export share one look. */
export interface Theme {
  font: string;
}
export const SCREEN: Theme = {
  font: UI_FONT,
};

/** Text metrics shared by the renderer and the in-place editor so they line up exactly. */
export const TEXT = { shape: 14, sticky: 13.5, text: 14, lineHeight: 1.4 };
export const INK = '#27323f';

/**
 * Baseline offset that visually centres a line on y. Done by hand instead of
 * `dominant-baseline`, which Illustrator / Keynote / Figma ignore on import.
 */
export const mid = (y: number, size: number): number => y + size * 0.36;

/** Width available to the text of a node — the editor wraps to the same width. */
export function textWidth(n: Node): number {
  if (n.type === 'shape') return n.shape === 'diamond' ? n.w * 0.6 : n.shape === 'ellipse' ? n.w * 0.72 : n.shape === 'cloud' ? n.w * 0.66 : n.w - 20;
  if (n.type === 'sticky') return n.w - 24;
  return n.w;
}
/**
 * Height a shape, sticky or text box needs to hold `text` at its font size,
 * rounded up to the grid. Pointed and rounded shapes need more room than their
 * text block, since the text sits in the middle of them.
 */
/** Room along a sticky's top for its "COMMENT" label: its text is centred in what is left below. */
export const STICKY_HEAD = 12;

/** Room kept between a box's top or bottom and its text. */
const TEXT_PAD = 11;
/** How much taller than its text a shape must be: pointed and rounded shapes hold their text in the middle. */
const roomFor = (n: Node): number => (n.type !== 'shape' ? 1 : n.shape === 'diamond' ? 1.7 : n.shape === 'cloud' ? 1.5 : n.shape === 'ellipse' ? 1.3 : 1);

export function textHeightFor(n: Node, text: string): number {
  const { height } = layoutText(text, textWidth(n), textSize(n), textWeight(n), SCREEN.font);
  const need = (height + TEXT_PAD * 2 + (n.type === 'sticky' ? STICKY_HEAD : 0)) * roomFor(n);
  return Math.ceil(need / 10) * 10;
}

/**
 * The part of a box its text is set in: as wide as textWidth, as tall as textHeightFor leaves room
 * for (below a sticky's label), around the box's middle. The text stands at its top, middle or bottom.
 */
export function textArea(n: Node): { x: number; w: number; top: number; bottom: number } {
  const w = textWidth(n);
  const head = n.type === 'sticky' ? STICKY_HEAD : 0;
  const inner = Math.max(0, n.h / roomFor(n) - TEXT_PAD * 2 - head);
  const middle = n.y + n.h / 2 + head / 2;
  return { x: n.x + (n.w - w) / 2, w, top: middle - inner / 2, bottom: middle + inner / 2 };
}

export const textSize = (n: Node): number =>
  n.type === 'sticky' ? (n.fontSize ?? TEXT.sticky) : n.type === 'text' ? (n.fontSize ?? TEXT.text) : n.type === 'shape' ? (n.fontSize ?? TEXT.shape) : n.type === 'frame' ? (n.fontSize ?? 13) : TEXT.shape;
/** Large free text is a heading, so it is set bold. */
export function textWeight(n: Node): number {
  if (n.type !== 'text' && n.type !== 'shape' && n.type !== 'sticky' && n.type !== 'frame') return 400;
  // Unless chosen by hand: area titles and large free text (headings) are bold, everything else regular.
  const usual = n.type === 'frame' || (n.type === 'text' && (n.fontSize ?? 0) >= 20);
  return (n.bold ?? usual) ? 700 : 400;
}
/** Height of the strip along the top of an area frame that holds its title. */
export const frameTitleHeight = (n: Node): number => textSize(n) + 19;

interface TextProps {
  x: number;
  y: number;
  w: number;
  text: string;
  size: number;
  theme: Theme;
  weight?: number;
  fill?: string;
  anchor?: 'start' | 'middle' | 'end';
  underline?: boolean;
  /** Broken where a device's name reads best (wrapName), not wherever the line runs out. */
  name?: boolean;
}

/** Wrapped text block centred vertically on y. */
export function TextBlock({ x, y, w, text, size, theme, weight = 400, fill = INK, anchor = 'middle', underline, name }: TextProps) {
  const lines = (name ? wrapName : wrapText)(text, w, `${weight} ${size}px ${theme.font}`);
  const lh = size * TEXT.lineHeight;
  const y0 = y - ((lines.length - 1) * lh) / 2;
  return (
    <text fontFamily={theme.font} fontSize={size} fontWeight={weight} fill={fill} textAnchor={anchor} textDecoration={underline ? 'underline' : undefined}>
      {lines.map((l, i) => (
        <tspan key={i} x={x} y={mid(y0 + i * lh, size)}>
          {l}
        </tspan>
      ))}
    </text>
  );
}

/**
 * The text of a shape, sticky or free text, read as Markdown and set where the box's alignment puts
 * it. Plain lines come out as TextBlock sets them. Marks (bullets, checkboxes, a quote's bar, code's
 * ground) are drawn from the measured widths; the words are anchored as aligned, so they stay in
 * place in an editor that sets them in another face.
 */
function NodeText({ n, theme, fill = INK }: { n: ShapeNode | StickyNode | TextNode; theme: Theme; fill?: string }) {
  const size = textSize(n);
  const weight = textWeight(n);
  const lay = layoutText(n.text, textWidth(n), size, weight, theme.font);
  const area = textArea(n);
  const align = n.align ?? 'center';
  const top = n.valign === 'top' ? area.top : n.valign === 'bottom' ? area.bottom - lay.height : (area.top + area.bottom - lay.height) / 2;
  const link = fill === INK ? '#2563eb' : fill;
  const marks: ReactNode[] = [];
  const lines = lay.lines.map((l, i) => {
    const cy = top + l.y + l.h / 2;
    if (l.rule) {
      marks.push(<line key={`r${i}`} x1={area.x} y1={cy} x2={area.x + area.w} y2={cy} stroke={fill} strokeOpacity={0.35} strokeWidth={1} />);
      return null;
    }
    // What stands just before the words, whatever the alignment: the item's mark, the quote's bar.
    const pre = (l.mark?.w ?? 0) + (l.quote ? l.lead : 0);
    const words = align === 'left' ? area.x + l.lead : align === 'right' ? area.x + area.w - l.width : area.x + (area.w - pre - l.width) / 2 + pre;
    const at = words - pre;
    if (l.quote) marks.push(<rect key={`q${i}`} x={at} y={top + l.y} width={3} height={l.h} rx={1} fill={fill} fillOpacity={0.25} />);
    const m = l.mark;
    if (m && 'bullet' in m) {
      const r = size * 0.16;
      const bx = at + size * 0.45;
      marks.push(
        l.depth === 1 ? <circle key={`m${i}`} cx={bx} cy={cy} r={r} fill="none" stroke={fill} strokeWidth={1.2} /> : (l.depth ?? 0) >= 2 ? <rect key={`m${i}`} x={bx - r} y={cy - r} width={r * 2} height={r * 2} fill={fill} /> : <circle key={`m${i}`} cx={bx} cy={cy} r={r} fill={fill} />,
      );
    } else if (m && 'number' in m) {
      marks.push(
        <text key={`m${i}`} x={at + m.w - size * 0.35} y={mid(cy, size)} textAnchor="end" fontFamily={theme.font} fontSize={size} fontWeight={weight} fill={fill}>
          {m.number}
        </text>,
      );
    } else if (m && 'checked' in m) {
      const b = size * 0.8;
      const bx = at + size * 0.1;
      marks.push(
        <g key={`m${i}`} fill="none" stroke={fill} strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round">
          <rect x={bx} y={cy - b / 2} width={b} height={b} rx={2.5} />
          {m.checked && <path d={`M${bx + b * 0.22},${cy + b * 0.02} L${bx + b * 0.43},${cy + b * 0.22} L${bx + b * 0.8},${cy - b * 0.24}`} strokeWidth={1.6} />}
        </g>,
      );
    }
    for (const [j, p] of l.pieces.entries()) {
      if (p.code) marks.push(<rect key={`c${i}-${j}`} x={words + p.x - 2} y={cy - l.size * 0.62} width={p.w + 4} height={l.size * 1.24} rx={3} fill={fill} fillOpacity={0.09} />);
    }
    if (!l.pieces.length) return null;
    const x = align === 'left' ? words : align === 'right' ? words + l.width : words + l.width / 2;
    return (
      <tspan key={i} x={x} y={mid(cy, l.size)} fontSize={l.size !== size ? l.size : undefined} fontWeight={l.heading ? 700 : undefined} fillOpacity={l.done ? 0.5 : l.quote ? 0.72 : undefined}>
        {l.pieces.map((p, j) => {
          const deco = [p.link && 'underline', p.strike && 'line-through'].filter(Boolean).join(' ') || undefined;
          const span = (
            <tspan key={j} fontWeight={p.bold ? 700 : undefined} fontStyle={p.italic ? 'italic' : undefined} fontFamily={p.code ? MONO_FONT : undefined} fontSize={p.code ? l.size * 0.9 : undefined} textDecoration={deco} fill={p.link ? link : undefined}>
              {p.text}
            </tspan>
          );
          return p.link ? (
            <a key={j} href={p.link} target="_blank" rel="noopener noreferrer" onClick={linkClick(p.link)}>
              {span}
            </a>
          ) : (
            span
          );
        })}
      </tspan>
    );
  });
  return (
    <g>
      {marks}
      <text fontFamily={theme.font} fontSize={size} fontWeight={weight} fill={fill} textAnchor={align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle'}>
        {lines}
      </text>
    </g>
  );
}

/** A line is drawn in its colour; the signal type and theme are kept in the call for when looks differ. */
const signalStroke = (_signal: string, _theme: Theme, color: string): { stroke: string } => ({ stroke: color });

/** The outline and mark of a device the venue has. */
const VENUE_LINE = '#64748b';

function Device({ n, theme, doc }: { n: DeviceNode; theme: Theme; doc?: Doc }) {
  const { w, h } = nodeSize(n);
  const { x, y } = n;
  const r = 7;
  // Colour-coded devices take the tint on their header and outline; gray is the plain look.
  const tint = n.color && n.color !== 'gray' ? PALETTE[n.color] : null;
  const line = tint?.stroke ?? PLAIN_DEVICE.stroke;
  const sw = 1.5;
  const sub = deviceSub(n);
  const link = safeUrl(n.url);
  const top = deviceHead(n);
  // A name that runs to several lines pushes the maker / model line and the ports down; a maker /
  // model line that runs to several pushes the ports down.
  const extra = (deviceHeadLines(n).name - 1) * DEVICE_NAME.line;
  const subExtra = top - DEV.head - extra;
  const head = `M${x},${y + top} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + top} Z`;
  // What the venue already has reads apart from what is brought in: a dashed outline and a striped
  // header, as drawings mark work by others, and a small "会場" in the corner. It keeps its colour.
  // Ids unique to the board too: several boards may be drawn in one page (the project's PDF).
  const venue = n.venue ? `venue-${doc?.id ?? ''}-${n.id}` : null;
  const edge = venue ? (tint?.stroke ?? VENUE_LINE) : line;
  const ground = tint?.fill ?? '#f1f5f9';
  const stripe = tint ? mix(tint.stroke, '#ffffff', 0.65) : '#cbd5e1';
  return (
    <g>
      {venue && (
        <defs>
          <pattern id={venue} width={7} height={7} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width={7} height={7} fill={ground} />
            <line x1={0} y1={0} x2={0} y2={7} stroke={stripe} strokeWidth={3} />
          </pattern>
        </defs>
      )}
      <rect x={x} y={y} width={w} height={h} rx={r} fill="#fff" stroke={edge} strokeWidth={sw} strokeDasharray={venue ? '6 4' : undefined} />
      <path d={head} fill={venue ? `url(#${venue})` : (tint?.fill ?? PLAIN_DEVICE.fill)} stroke={edge} strokeWidth={sw} strokeDasharray={venue ? '6 4' : undefined} />
      {venue && (
        <text x={x + 7} y={y + 12} fontFamily={theme.font} fontSize={9} fontWeight={700} fill={edge}>
          会場
        </text>
      )}
      <TextBlock x={x + w / 2} y={y + (sub ? 16 : DEV.head / 2) + extra / 2} w={deviceNameWidth(n)} text={n.text} size={DEVICE_NAME.size} weight={700} theme={theme} name />
      {sub &&
        (link ? (
          // A real link in exported SVG / PDF. On the board, text never takes clicks, so the device still selects.
          <a href={link} target="_blank" rel="noopener noreferrer" onClick={linkClick(link)}>
            <TextBlock x={x + w / 2} y={y + 33 + extra + subExtra / 2} w={deviceSubWidth(n)} text={sub} size={DEVICE_SUB.size} fill="#2563eb" underline theme={theme} name />
          </a>
        ) : (
          <TextBlock x={x + w / 2} y={y + 33 + extra + subExtra / 2} w={deviceSubWidth(n)} text={sub} size={DEVICE_SUB.size} fill="#64748b" theme={theme} name />
        ))}
      {doc && <LoadBadge doc={doc} n={n} theme={theme} />}
      <IpBadge n={n} doc={doc} />
      {n.ports.map((p) => {
        const pos = portPos(n, p.id)!;
        const left = p.side === 'left';
        const { stroke } = signalStroke(p.signal, theme, signalColor(doc, p.signal));
        return (
          <g key={p.id}>
            {(
              <circle cx={pos.x} cy={pos.y} r={4.5} fill={stroke} stroke="#fff" strokeWidth={1.5} />
            )}
            <text x={left ? pos.x + 9 : pos.x - 9} y={mid(pos.y, 10.5)} fontFamily={theme.font} fontSize={10.5} fill={'#334155'} textAnchor={left ? 'start' : 'end'}>
              {p.name}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/**
 * The device's address on a tag above its top-left corner, in the device's own colour, so the
 * network reads straight off the drawing: the IP in bold, the host name after it. An address
 * given to two devices, or one that cannot be an IPv4 address, shows as a red outline instead, so
 * it never passes for a device that is simply coloured red.
 */
function IpBadge({ n, doc }: { n: DeviceNode; doc?: Doc }) {
  const ip = n.ip?.trim();
  const host = n.host?.trim();
  if (!ip && !host) return null;
  const issue = doc ? ipIssues(doc).get(n.id) : undefined;
  const gap = ip && host ? IP_SIZE * 0.8 : 0;
  const bw = ipBadgeWidth(n);
  // Clear of the power tag: when both do not fit side by side, this one takes the row above.
  const by = n.y - 20 - (doc && tagsStacked(doc, n) ? 18 : 0);
  const solid = issue ? { fill: '#ffffff', text: '#dc2626' } : STRONG[n.color ?? 'gray'];
  return (
    <g>
      {issue && <title>{issue === 'dup' ? 'この IP アドレスはほかの機材と重複しています' : 'IPv4 アドレスとして読めません'}</title>}
      <rect x={n.x} y={by} width={bw} height={16} rx={4} fill={solid.fill} stroke={issue ? '#dc2626' : 'none'} strokeWidth={1.2} strokeDasharray={issue ? '3 2' : undefined} />
      <text x={n.x + 6} y={mid(by + 8, IP_SIZE)} fontFamily={MONO_FONT} fontSize={IP_SIZE} fill={solid.text}>
        {ip && <tspan fontWeight={700}>{ip}</tspan>}
        {/* SVG folds runs of spaces, so the gap before the host name is an offset. */}
        {host && (
          <tspan dx={gap || undefined} opacity={ip ? 0.8 : 1}>
            {host}
          </tspan>
        )}
      </text>
    </g>
  );
}

function LoadBadge({ doc, n, theme }: { doc: Doc; n: DeviceNode; theme: Theme }) {
  const load = powerLoads(doc).get(n.id);
  if (!load) return null;
  const text = loadBadgeText(doc, n);
  const size = LOAD_SIZE;
  const bw = measure(text, `600 ${size}px ${theme.font}`) + 12;
  const bx = tagsStacked(doc, n) ? n.x : n.x + n.w - bw;
  const by = n.y - 20;
  const color = load.over ? '#dc2626' : '#b45309';
  return (
    <g>
      <rect x={bx} y={by} width={bw} height={16} rx={8} fill={load.over ? '#fee2e2' : '#fef3c7'} stroke={color} strokeWidth={0.8} />
      <text x={bx + bw / 2} y={mid(by + 8, size)} fontFamily={theme.font} fontSize={size} fontWeight={600} fill={color} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

function arrowHead(tip: Pt, from: Pt, size: number, spread = 0.42): string {
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  const p = (da: number): string => `${tip.x - size * Math.cos(a + da)},${tip.y - size * Math.sin(a + da)}`;
  return `${tip.x},${tip.y} ${p(spread)} ${p(-spread)}`;
}

function Sequence({ n, theme, doc }: { n: SequenceNode; theme: Theme; doc?: Doc }) {
  const d = parseSequence(n.text);
  // Everything scales with the text size, so a bigger text never outgrows its boxes.
  const k = seqScale(n.fontSize);
  const { col, w: dw, h: dh } = seqLayout(n.text, n.w, n.h, k);
  // Narrow columns take narrower boxes so neighbours never touch.
  const boxW = Math.min(SEQ.boxW * k, col - 12);
  const boxH = SEQ.boxH * k;
  const text = SEQ_TEXT * k;
  const line = '#334155';
  const sw = 1.3;
  const top = n.y + (SEQ.padTop + (d.title ? SEQ.titleH : 0)) * k;
  const cx = (i: number): number => n.x + SEQ.padX * k + i * col + col / 2;
  const lifeTop = top + boxH;
  const out: ReactNode[] = [
    <rect key="bg" x={n.x} y={n.y} width={dw} height={dh} rx={8} fill="#fff" stroke={'#cbd5e1'} strokeWidth={1} />,
  ];
  // Rows an open comment is pinned to are washed in the comments' yellow, under the drawing.
  if (doc) {
    const pinned = new Set(doc.nodes.flatMap((m) => (m.type === 'sticky' && !m.done && m.on?.seq === n.id && !m.on.lost ? [m.on.item] : [])));
    const bands = pinned.size ? seqBands(n) : [];
    pinned.forEach((i) => {
      const b = bands[i];
      if (b) out.push(<rect key={`pin${i}`} x={n.x + 4} y={b.y - b.h / 2} width={dw - 8} height={b.h} rx={4} fill="#fef3c7" fillOpacity={0.7} />);
    });
  }
  if (d.title) out.push(<TextBlock key="t" x={n.x + dw / 2} y={n.y + (SEQ.padTop + 8) * k} w={dw - 20} text={d.title} size={13 * k} weight={700} theme={theme} />);
  d.participants.forEach((p, i) => {
    out.push(
      <g key={`p${i}`}>
        <line x1={cx(i)} y1={lifeTop} x2={cx(i)} y2={n.y + dh - 12 * k} stroke={line} strokeWidth={sw * 0.75} strokeDasharray="4 4" />
        <rect x={cx(i) - boxW / 2} y={top} width={boxW} height={boxH} rx={5} fill={'#e8edf3'} stroke={line} strokeWidth={sw} />
        <TextBlock x={cx(i)} y={top + boxH / 2} w={boxW - 8} text={p.label} size={11.5 * k} weight={600} theme={theme} />
      </g>,
    );
  });
  // Where each item runs and how its text wraps, worked out once for the drawing and its highlights.
  const placed = seqPlace(n).items;
  const rowY = (i: number): number => placed[i].y;
  // Blocks (loop, alt, opt …) are framed round their rows, nested ones inside; drawn first, under the messages.
  for (const b of seqBlocks(d)) {
    // Well inside the diagram's own border, and each nested block a step further in.
    const inset = (SEQ.padX + b.depth * 8) * k;
    const x0 = n.x + inset;
    const x1 = n.x + dw - inset;
    const y0 = rowY(b.start) - 11 * k;
    // Closed just below the last thing inside it (its `end` line takes a row of its own, left as air below).
    const last = b.end - 1 > b.start ? placed[b.end - 1].bottom + 8 * k : rowY(b.start) + 12 * k;
    const y1 = b.end < d.items.length ? Math.min(rowY(b.end), last) : n.y + dh - SEQ.padX * k;
    const tab = measure(b.kind, `700 ${text}px ${theme.font}`) + 14 * k;
    const tabH = 17 * k;
    out.push(
      <g key={`b${b.start}`}>
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={3} fill={'#f8fafc'} fillOpacity={0.55} stroke={'#64748b'} strokeWidth={1} />
        {/* The block's name on a tab in the corner, its condition beside it. */}
        <path d={`M${x0},${y0} H${x0 + tab} V${y0 + tabH - 5 * k} L${x0 + tab - 5 * k},${y0 + tabH} H${x0} Z`} fill={'#e2e8f0'} stroke={'#64748b'} strokeWidth={1} />
        <text x={x0 + 6 * k} y={mid(y0 + tabH / 2, text)} fontFamily={theme.font} fontSize={text} fontWeight={700} fill={'#334155'}>
          {b.kind}
        </text>
        {b.label && (
          <text x={x0 + tab + 6 * k} y={mid(y0 + tabH / 2, text)} fontFamily={theme.font} fontSize={text} fontWeight={600} fill={'#475569'}>
            [{b.label}]
          </text>
        )}
        {b.splits.map((sp) => {
          const y = rowY(sp.at);
          return (
            <g key={sp.at}>
              <line x1={x0} y1={y - 6 * k} x2={x1} y2={y - 6 * k} stroke={'#64748b'} strokeWidth={1} strokeDasharray="5 3" />
              {sp.label && (
                <text x={x0 + 6 * k} y={mid(y + 4 * k, text)} fontFamily={theme.font} fontSize={text} fontWeight={600} fill={'#475569'}>
                  [{sp.label}]
                </text>
              )}
            </g>
          );
        })}
      </g>,
    );
  }
  d.items.forEach((it, i) => {
    const y = rowY(i);
    if (it.kind === 'section') {
      // Blocks are drawn above as frames; what is left is a plain divider (== 区切り ==, ... 待ち ...).
      if (it.end || BLOCK_WORD.test(it.text)) return;
      const x0 = n.x + 8 * k;
      const x1 = n.x + dw - 8 * k;
      const tw = it.text ? measure(it.text, `600 ${text}px ${theme.font}`) + 12 * k : 0;
      out.push(
        <g key={`i${i}`}>
          <line x1={x0} y1={y} x2={x1} y2={y} stroke={'#94a3b8'} strokeWidth={1} strokeDasharray="6 3" />
          {it.text && (
            <>
              <rect x={(x0 + x1) / 2 - tw / 2} y={y - 9 * k} width={tw} height={18 * k} rx={3} fill={'#f1f5f9'} stroke={'#94a3b8'} strokeWidth={0.8} />
              <text x={(x0 + x1) / 2} y={mid(y, text)} textAnchor="middle" fontFamily={theme.font} fontSize={text} fontWeight={600} fill={'#475569'}>
                {it.text}
              </text>
            </>
          )}
        </g>,
      );
      return;
    }
    if (it.kind === 'note') {
      // A note over two participants spans them both.
      const a = cx(it.over);
      const b = cx(it.to ?? it.over);
      const span = Math.abs(b - a);
      const lines = placed[i].lines.length;
      const w = Math.max(Math.min(col - 12, measure(it.text, `${text}px ${theme.font}`) + 18 * k), span + col * 0.6 - 12);
      const h = Math.max(26 * k, lines * text * 1.4 + 10 * k);
      out.push(
        <g key={`i${i}`}>
          <rect x={(a + b) / 2 - w / 2} y={y - h / 2} width={w} height={h} fill={'#fef3c7'} stroke={'#eab308'} strokeWidth={1} />
          <TextBlock x={(a + b) / 2} y={y} w={w - 8} text={it.text} size={text} theme={theme} />
        </g>,
      );
      return;
    }
    const dash = it.dashed ? '5 3' : undefined;
    if (it.from === it.to) {
      const x = cx(it.from);
      const loop = 36 * k;
      const rise = 8 * k;
      out.push(
        <g key={`i${i}`}>
          <path d={`M${x},${y - rise} H${x + loop} V${y + rise} H${x}`} fill="none" stroke={line} strokeWidth={sw} strokeDasharray={dash} />
          <polygon points={arrowHead({ x, y: y + rise }, { x: x + loop, y: y + rise }, 8)} fill={line} />
          <text x={x + loop + 6 * k} y={mid(y, text)} fontFamily={theme.font} fontSize={text} fill={INK}>
            {it.text}
          </text>
        </g>,
      );
      return;
    }
    const a = { x: cx(it.from), y };
    const b = { x: cx(it.to), y };
    // A lost message ("-x") ends in a cross instead of an arrowhead.
    const c = 5 * k;
    const tip = b.x - Math.sign(b.x - a.x) * c;
    out.push(
      <g key={`i${i}`}>
        <line x1={a.x} y1={y} x2={b.x} y2={y} stroke={line} strokeWidth={sw} strokeDasharray={dash} />
        {it.cross ? <path d={`M${tip - c},${y - c} L${tip + c},${y + c} M${tip - c},${y + c} L${tip + c},${y - c}`} stroke={line} strokeWidth={sw * 1.2} /> : <polygon points={arrowHead(b, a, 8)} fill={line} />}
        {/* Text that wraps stacks up above the arrow: its rows were given the room. */}
        <TextBlock x={(a.x + b.x) / 2} y={placed[i].textY} w={Math.abs(b.x - a.x) - 12} text={it.text} size={text} theme={theme} />
      </g>,
    );
  });
  return <g>{out}</g>;
}

/**
 * Scalloped cloud outline filling the box: evenly spaced points on an inset
 * ellipse joined by outward arcs, with a bump centred on each side midpoint so
 * connectors meet the outline.
 */
function cloudPath(x: number, y: number, w: number, h: number): string {
  const perimeter = Math.PI * (w + h) * 0.5;
  const n = Math.max(8, Math.round(perimeter / 34 / 4) * 4);
  const chord = perimeter / n;
  const R = 0.62; // arc radius relative to the chord
  const inset = chord * (R - Math.sqrt(R * R - 0.25));
  const rx = Math.max(4, w / 2 - inset);
  const ry = Math.max(4, h / 2 - inset);
  // Walk the ellipse finely so the bumps are spaced by arc length, not by angle.
  const STEPS = 720;
  const fine: { x: number; y: number; len: number }[] = [];
  let len = 0;
  for (let i = 0; i <= STEPS; i++) {
    const a = (i / STEPS) * Math.PI * 2;
    const p = { x: x + w / 2 + rx * Math.cos(a), y: y + h / 2 + ry * Math.sin(a) };
    if (i) len += Math.hypot(p.x - fine[i - 1].x, p.y - fine[i - 1].y);
    fine.push({ ...p, len });
  }
  const pts: Pt[] = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const target = ((i + 0.5) / n) * len;
    while (fine[j].len < target) j++;
    pts.push(fine[j]);
  }
  const f = (v: number): string => v.toFixed(1);
  let d = `M${f(pts[0].x)},${f(pts[0].y)}`;
  for (let i = 1; i <= n; i++) {
    const a = pts[i - 1];
    const b = pts[i % n];
    const r = Math.hypot(b.x - a.x, b.y - a.y) * R;
    d += ` A${f(r)},${f(r)} 0 0 1 ${f(b.x)},${f(b.y)}`;
  }
  return `${d} Z`;
}

export function NodeView({ n, theme, doc }: { n: Node; theme: Theme; doc?: Doc }) {
  const { x, y } = n;
  const { w, h } = nodeSize(n);
  const cx = x + w / 2;
  const cy = y + h / 2;
  switch (n.type) {
    case 'device':
      return <Device n={n} theme={theme} doc={doc} />;
    case 'sequence':
      return <Sequence n={n} theme={theme} doc={doc} />;
    case 'frame': {
      // A coloured area takes the tint as a light wash, with the outline and title in the full colour.
      const tint = n.color && n.color !== 'gray' ? { wash: PALETTE[n.color].fill, line: n.color === 'white' ? PALETTE.white.stroke : STRONG[n.color].fill } : null;
      // Within another coloured area its wash is laid on thick, so the two tints do not mix into a third
      // (a blue subnet in a purple network would read lilac).
      const within = !!tint && !!doc?.nodes.some((o) => o.type === 'frame' && o.id !== n.id && o.color && o.color !== 'gray' && o.color !== 'white' && o.x <= n.x && o.y <= n.y && o.x + o.w >= n.x + w && o.y + o.h >= n.y + h);
      return (
        <g>
          <rect
            x={x}
            y={y}
            width={w}
            height={h}
            rx={10}
            fill={(tint?.wash ?? 'rgba(100,116,139,0.06)')}
            fillOpacity={tint ? (within ? 0.8 : 0.45) : undefined}
            stroke={(tint?.line ?? '#94a3b8')}
            strokeWidth={tint ? 1.5 : 1.2}
            strokeDasharray={'6 5'}
          />
          <TextBlock x={x + 12} y={y + 11.5 + textSize(n) / 2} w={w - 24} text={n.text} size={textSize(n)} weight={textWeight(n)} fill={tint && n.color !== 'white' ? tint.line : '#475569'} anchor="start" theme={theme} />
        </g>
      );
    }
    case 'legend': {
      // A drawing sheet carries its own legend, by line type rather than colour.
      if (!doc) return null;
      const lay = legendLayout(doc, n);
      const anyLines = doc.edges.some((e) => e.signal !== 'flow');
      const empty = !lay.lines.rows.length && !lay.devices.rows.length;
      const stripes = `legend-venue-${doc.id}-${n.id}`;
      const heading = (bx: number, by: number, bw: number, text: string) => <TextBlock x={x + bx} y={y + by + LEGEND.section / 2 - 2} w={bw} text={text} size={10.5} weight={700} fill="#64748b" anchor="start" theme={theme} />;
      const rowsTop = (part: { y: number; heading: boolean }) => y + part.y + (part.heading ? LEGEND.section : 0);
      // Stacked parts are set apart by a rule; side by side, the gap between the columns does it.
      const rule = lay.lines.rows.length > 0 && lay.devices.rows.length > 0 && lay.devices.x === lay.lines.x;
      return (
        <g>
          <rect x={x} y={y} width={w} height={h} rx={8} fill="#fff" stroke="#cbd5e1" strokeWidth={1.2} />
          {n.text.trim() && <TextBlock x={x + LEGEND.pad} y={y + LEGEND.pad + 8} w={w - LEGEND.pad * 2} text={n.text} size={12.5} weight={700} fill="#334155" anchor="start" theme={theme} />}
          {lay.lines.heading && heading(lay.lines.x, lay.lines.y, lay.lines.w, '線')}
          {lay.lines.rows.map((row, i) => {
            const cy = rowsTop(lay.lines) + i * LEGEND.row + LEGEND.row / 2;
            const lx = x + lay.lines.x;
            return (
              <g key={row.color}>
                {/* Each sample as its lines are drawn: dashed, or the tag beside a port for lines drawn as tags. */}
                {row.tagged ? (
                  <>
                    <line x1={lx} y1={cy} x2={lx + 8} y2={cy} stroke={row.color} strokeWidth={1.4} />
                    <rect x={lx + 8} y={cy - 7} width={LEGEND.sample - 8} height={14} rx={3} fill={mix(row.color, '#ffffff', 0.84)} stroke={row.color} strokeWidth={1} />
                    <text x={lx + 8 + (LEGEND.sample - 8) / 2} y={mid(cy, 9)} fontFamily={theme.font} fontSize={9} fill={mix(row.color, '#0f172a', 0.5)} textAnchor="middle">
                      ⚡
                    </text>
                  </>
                ) : (
                  <line x1={lx} y1={cy} x2={lx + LEGEND.sample} y2={cy} stroke={row.color} strokeWidth={2.4} strokeDasharray={row.dashed ? '7 4' : undefined} strokeLinecap={row.dashed ? undefined : 'round'} />
                )}
                <TextBlock x={lx + LEGEND.sample + 10} y={cy} w={lay.lines.w - LEGEND.sample - 10} text={row.name} size={12} fill={INK} anchor="start" theme={theme} />
              </g>
            );
          })}
          {rule && <line x1={x + LEGEND.pad} y1={y + lay.devices.y - LEGEND.pad / 4} x2={x + w - LEGEND.pad} y2={y + lay.devices.y - LEGEND.pad / 4} stroke="#e2e8f0" strokeWidth={1} />}
          {lay.devices.heading && heading(lay.devices.x, lay.devices.y, lay.devices.w, '機材')}
          {lay.devices.rows.some((r) => r.color === 'venue') && (
            <defs>
              <pattern id={stripes} width={5} height={5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width={5} height={5} fill="#f1f5f9" />
                <line x1={0} y1={0} x2={0} y2={5} stroke="#b6c2d1" strokeWidth={2.2} />
              </pattern>
            </defs>
          )}
          {lay.devices.rows.map((row, i) => {
            const cy = rowsTop(lay.devices) + i * LEGEND.row + LEGEND.row / 2;
            const lx = x + lay.devices.x;
            // A small device: its colour on the header and outline, or the venue's dashes and stripes.
            const tint = row.color === 'venue' ? null : deviceTint(row.color);
            return (
              <g key={row.key}>
                <rect x={lx + 4} y={cy - 8} width={LEGEND.sample - 8} height={16} rx={3} fill={tint ? tint.fill : `url(#${stripes})`} stroke={tint ? tint.stroke : VENUE_LINE} strokeWidth={1.3} strokeDasharray={tint ? undefined : '4 2.5'} />
                <TextBlock x={lx + LEGEND.sample + 10} y={cy} w={lay.devices.w - LEGEND.sample - 10} text={row.name} size={12} fill={INK} anchor="start" theme={theme} />
              </g>
            );
          })}
          {empty && <TextBlock x={x + LEGEND.pad} y={rowsTop(lay.lines) + LEGEND.row / 2} w={w - LEGEND.pad * 2} text={anyLines ? 'すべての行を隠しています' : '線を引くと、ここに色が並びます'} size={11} fill="#94a3b8" anchor="start" theme={theme} />}
        </g>
      );
    }
    case 'junction': {
      // The dot takes the colour of the lines it joins.
      const line = doc?.edges.find((e) => e.from.node === n.id || e.to.node === n.id);
      const ink = line && doc ? signalStroke(line.signal, theme, lineColor(doc, line)).stroke : '#64748b';
      return (
        <g>
          <rect x={x} y={y} width={w} height={h} fill="none" pointerEvents="all" />
          <circle cx={cx} cy={cy} r={4.5} fill={ink} />
        </g>
      );
    }
    case 'image': {
      const caption = captionBox(n);
      return (
        <g opacity={n.under ? (n.opacity ?? 0.55) : undefined} pointerEvents={n.under ? 'none' : undefined}>
          <image href={assetUrl(doc?.id, n.src)} x={x} y={y} width={w} height={h} preserveAspectRatio="xMidYMid meet" />
          {caption && <TextBlock x={cx} y={caption.y + caption.h / 2} w={w} text={n.caption!} size={n.fontSize ?? CAPTION_SIZE} theme={theme} />}
        </g>
      );
    }
    case 'text':
      return (
        <g>
          {/* Invisible body so bare text can still be grabbed and dragged. */}
          <rect x={x} y={y} width={w} height={h} fill="none" pointerEvents="all" />
          <NodeText n={n} theme={theme} />
        </g>
      );
    case 'sticky': {
      const c = STICKY[n.color];
      // Paper square with the bottom-right corner curling up off the board.
      const f = Math.min(22, w / 4, h / 4);
      const paper = `M${x},${y} H${x + w} V${y + h - f} L${x + w - f},${y + h} H${x} Z`;
      const curl = `M${x + w - f},${y + h} L${x + w - f * 0.82},${y + h - f * 0.82} L${x + w},${y + h - f} Z`;
      // A settled comment fades back, ticked.
      return (
        <g opacity={n.done ? 0.38 : undefined}>
          {(
            <>
              <path d={`M${x + 3},${y + 8} H${x + w - 1} V${y + h - f + 5} L${x + w - f + 2},${y + h + 6} H${x + 5} Z`} fill="rgba(15,23,42,0.07)" />
              <path d={`M${x + 2},${y + 5} H${x + w} V${y + h - f + 3} L${x + w - f + 1},${y + h + 3} H${x + 3} Z`} fill="rgba(15,23,42,0.1)" />
              <path d={paper} fill={c.fill} />
              {/* The glued strip along the top edge reads slightly darker. */}
              <rect x={x} y={y} width={w} height={Math.min(12, h / 6)} fill="rgba(0,0,0,0.018)" />
              <path d={curl} fill={c.stroke} />
              <path d={`M${x + w - f},${y + h} L${x + w},${y + h - f}`} stroke="rgba(0,0,0,0.12)" strokeWidth={0.8} />
            </>
          )}
          {/* Says what a sticky is for: a comment on the drawing. */}
          <text x={x + 9} y={y + 13} fontFamily={theme.font} fontSize={7} fontWeight={700} letterSpacing="0.1em" fill={mix(c.stroke, '#0f172a', 0.45)}>
            COMMENT
            {n.on?.lost && <tspan fill="#b91c1c">{'  対象の処理なし'}</tspan>}
          </text>
          <NodeText n={n} theme={theme} />
          {n.done && (
            <g transform={`translate(${x + w - 12},${y + 12})`}>
              <circle r={8} fill="#16a34a" />
              <path d="M-3.6,0.2 L-1,2.8 L3.8,-2.4" fill="none" stroke="#fff" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
            </g>
          )}
        </g>
      );
    }
    case 'shape': {
      const style = n.fill ?? 'tint';
      const strong = STRONG[n.color];
      const c =
        style === 'tint'
          ? PALETTE[n.color]
          : style === 'solid'
            ? { fill: strong.fill, stroke: strong.fill }
            : { fill: style === 'none' ? 'none' : '#fff', stroke: strong.fill };
      const ink = style === 'solid' ? strong.text : INK;
      const sw = 2;
      // A see-through shape must still be grabbable anywhere inside its outline.
      const paint = { fill: c.fill, stroke: c.stroke, strokeWidth: sw, strokeDasharray: n.dash ? '7 5' : undefined, pointerEvents: c.fill === 'none' ? ('all' as const) : undefined };
      let body: ReactNode;
      if (n.shape === 'diamond') {
        body = <polygon points={`${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`} {...paint} strokeLinejoin="round" />;
      } else if (n.shape === 'cloud') {
        body = <path d={cloudPath(x, y, w, h)} {...paint} strokeLinejoin="round" />;
      } else if (n.shape === 'ellipse') {
        body = <ellipse cx={cx} cy={cy} rx={w / 2} ry={h / 2} {...paint} />;
      } else {
        const rx = n.shape === 'round' ? h / 2 : 4;
        body = <rect x={x} y={y} width={w} height={h} rx={rx} {...paint} />;
      }
      return (
        <g>
          {body}
          <NodeText n={n} theme={theme} fill={ink} />
        </g>
      );
    }
  }
}

/** Box the label of a line occupies on the board — what you grab to slide it along the line. */
export function edgeLabelBox(doc: Doc, e: Edge, theme: Theme): Rect | null {
  const pts = routeEdges(doc).get(e.id);
  const label = edgeLabel(doc, e);
  if (!pts || pts.length < 2 || !label || isTagged(doc, e)) return null;
  const size = labelFont(doc, e);
  const { w, h } = labelSize(label, size, theme.font);
  const at = labelPoint(pts, e.labelAt);
  return { x: at.x - w / 2, y: at.y - h / 2, w, h };
}

/** Nearest point along the route that differs from pts[i] — hand-placed bends can coincide. */
function distinct(pts: Pt[], i: number, step: 1 | -1): Pt {
  for (let j = i + step; j >= 0 && j < pts.length; j += step) {
    if (Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y) > 0.5) return pts[j];
  }
  return { x: pts[i].x - step, y: pts[i].y };
}

/** The crossings on one run that get a hop: those clear of the rounded corners at both ends. */
const hopsOn = (xs: number[] | undefined, a: Pt, b: Pt, radius: number, r: number): number[] =>
  (xs ?? []).filter((x) => Math.abs(x - a.x) > radius + r && Math.abs(x - b.x) > radius + r);

/** Rounded-corner path, like `pathD`, with a small hop wherever another line crosses underneath. */
function hopRound(pts: Pt[], hops: Map<number, number[]> | undefined, radius: number, r: number): string {
  if (!hops?.size || pts.length < 2) return pathD(pts, radius);
  let d = `M${pts[0].x},${pts[0].y}`;
  let from = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const p = pts[i];
    const b = pts[i + 1];
    // Where this run stops: at the start of the rounded corner, or at the very end of the line.
    const la = Math.hypot(p.x - a.x, p.y - a.y);
    const lb = b ? Math.hypot(b.x - p.x, b.y - p.y) : 0;
    const cut = b ? Math.min(radius, la / 2, lb / 2) : 0;
    const to = cut >= 1 ? { x: p.x + ((a.x - p.x) / la) * cut, y: p.y + ((a.y - p.y) / la) * cut } : p;
    const dir = to.x > from.x ? 1 : -1;
    for (const x of hopsOn(hops.get(i - 1), a, p, radius, r).sort((u, v) => (u - v) * dir)) {
      d += ` L${x - dir * r},${a.y} A${r},${r} 0 0 ${dir > 0 ? 1 : 0} ${x + dir * r},${a.y}`;
    }
    d += ` L${to.x},${to.y}`;
    from = to;
    if (cut >= 1) {
      from = { x: p.x + ((b.x - p.x) / lb) * cut, y: p.y + ((b.y - p.y) / lb) * cut };
      d += ` Q${p.x},${p.y} ${from.x},${from.y}`;
    }
  }
  return d;
}

export interface EdgeTag extends Rect {
  text: string;
  /** Short lead from the port to the tag. */
  from: Pt;
  to: Pt;
}

/**
 * Tag (net label) boxes for an edge drawn without a line: one at each end
 * naming what is on the other side. Keeps a UPS feeding a dozen devices from
 * burying the diagram under power cables.
 */
export function edgeTags(doc: Doc, e: Edge, theme: Theme): EdgeTag[] {
  const pts = routeEdges(doc).get(e.id);
  if (!pts || pts.length < 2) return [];
  const name = (id: string): string => doc.nodes.find((n) => n.id === id)?.text.replace(/\s*\n\s*/g, ' ') || id;
  const id = idShown(doc, e) ? cableIds(doc).get(e.id) : undefined;
  const length = e.length != null && lengthShown(doc, e) ? ` ${e.length}m` : '';
  const power = e.signal === 'power';
  const size = tagFont(doc, e);
  const make = (at: Pt, toward: Pt, text: string): EdgeTag => {
    const horizontal = Math.abs(toward.x - at.x) >= Math.abs(toward.y - at.y);
    const s = horizontal ? (toward.x >= at.x ? 1 : -1) : toward.y >= at.y ? 1 : -1;
    const w = measure(text, `${size}px ${theme.font}`) + 10;
    const h = size * 1.5;
    const lead = 9;
    if (horizontal) return { text, from: at, to: { x: at.x + s * lead, y: at.y }, x: s > 0 ? at.x + lead : at.x - lead - w, y: at.y - h / 2, w, h };
    return { text, from: at, to: { x: at.x, y: at.y + s * lead }, x: at.x - w / 2, y: s > 0 ? at.y + lead : at.y - lead - h, w, h };
  };
  const first = pts.find((p) => Math.hypot(p.x - pts[0].x, p.y - pts[0].y) > 1) ?? { x: pts[0].x + 1, y: pts[0].y };
  const end = pts[pts.length - 1];
  const before = [...pts].reverse().find((p) => Math.hypot(p.x - end.x, p.y - end.y) > 1) ?? { x: end.x - 1, y: end.y };
  return [
    make(pts[0], first, `${id ? `${id} ` : ''}→ ${name(e.to.node)}${length}`),
    make(end, before, `${power ? '⚡' : '←'} ${name(e.from.node)}${e.label.trim() ? ` · ${e.label.trim().replace(/\n/g, ' ')}` : ''}`),
  ];
}

function TaggedEdge({ doc, e, theme }: { doc: Doc; e: Edge; theme: Theme }) {
  const { stroke } = signalStroke(e.signal, theme, lineColor(doc, e));
  const ink = stroke;
  const width = 1.5;
  return (
    <g>
      {edgeTags(doc, e, theme).map((t, i) => (
        <g key={i}>
          <line x1={t.from.x} y1={t.from.y} x2={t.to.x} y2={t.to.y} stroke={ink} strokeWidth={width} />
          <rect x={t.x} y={t.y} width={t.w} height={t.h} rx={3} fill={mix(stroke, '#ffffff', 0.84)} stroke={ink} strokeWidth={1} />
          <text x={t.x + t.w / 2} y={mid(t.y + t.h / 2, tagFont(doc, e))} fontFamily={theme.font} fontSize={tagFont(doc, e)} fill={mix(stroke, '#0f172a', 0.5)} textAnchor="middle">
            {t.text}
          </text>
        </g>
      ))}
    </g>
  );
}

/**
 * A line's label: a chip in a wash of the line's colour, with darker lettering, so it reads as part
 * of that line and stays legible where coloured text on white did not. Drawn on its own (see
 * EdgeLabels) it sits above every line, not under the lines painted after its own.
 */
export function LabelChip({ doc, e, theme }: { doc: Doc; e: Edge; theme: Theme }) {
  const pts = routeEdges(doc).get(e.id);
  const label = edgeLabel(doc, e);
  if (!pts || pts.length < 2 || !label || isTagged(doc, e)) return null;
  const stroke = signalStroke(e.signal, theme, lineColor(doc, e)).stroke;
  const at = labelPoint(pts, e.labelAt);
  const size = labelFont(doc, e);
  const box = labelSize(label, size, theme.font);
  return (
    <g>
      <rect x={at.x - box.w / 2} y={at.y - box.h / 2} width={box.w} height={box.h} rx={4} fill={mix(stroke, '#ffffff', 0.84)} stroke={mix(stroke, '#ffffff', 0.45)} strokeWidth={0.8} />
      <text fontFamily={theme.font} fontSize={size} fill={mix(stroke, '#0f172a', 0.5)} textAnchor="middle">
        {box.lines.map((l, i) => (
          <tspan key={i} x={at.x} y={mid(at.y + (i - (box.lines.length - 1) / 2) * size * 1.35, size)}>
            {l}
          </tspan>
        ))}
      </text>
    </g>
  );
}

/** Every line's label, painted after all the lines: no line runs over another's label. */
export function EdgeLabels({ doc, theme }: { doc: Doc; theme: Theme }) {
  return (
    <g pointerEvents="none">
      {doc.edges.map((e) => (
        <LabelChip key={e.id} doc={doc} e={e} theme={theme} />
      ))}
    </g>
  );
}

/** Half the break in a line down where a line across crosses it, drawn without hops. */
const GAP_HALF = 6;

export function EdgeView({ doc, e, theme, hideLabel }: { doc: Doc; e: Edge; theme: Theme; hideLabel?: boolean }) {
  const pts = routeEdges(doc).get(e.id);
  if (!pts || pts.length < 2) return null;
  if (isTagged(doc, e)) return <TaggedEdge doc={doc} e={e} theme={theme} />;
  const flow = e.signal === 'flow';
  // A line running into a junction carries on from there: no arrowhead at the dot.
  const intoJunction = doc.nodes.find((n) => n.id === e.to.node)?.type === 'junction';
  const signal = signalStroke(e.signal, theme, lineColor(doc, e));
  const stroke = signal.stroke;
  const dash = lineDashed(e) ? '7 6' : undefined;
  const label = hideLabel ? '' : edgeLabel(doc, e);
  const n = pts.length;
  const width = flow ? 2.4 : 1.8;
  const d = doc.hops ? hopRound(pts, crossings(doc).get(e.id), 8, 5) : pathD(pts, 8);
  const head = flow ? 11 : 9;
  // At a device port the arrowhead stops at the port marker instead of hiding underneath it.
  const tip = (i: number, step: 1 | -1, atPort: boolean): Pt => {
    const back = atPort ? (6) : 0;
    const q = distinct(pts, i, step);
    const len = Math.hypot(q.x - pts[i].x, q.y - pts[i].y);
    return back && len > back + head ? { x: pts[i].x + ((q.x - pts[i].x) / len) * back, y: pts[i].y + ((q.y - pts[i].y) / len) * back } : pts[i];
  };
  // Where no hop is drawn, a line down breaks for a moment where a line across crosses it.
  const gaps = crossingGaps(doc).get(e.id);
  const mask = gaps && `gap-${doc.id}-${e.id}`;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return (
    <g>
      {mask && (
        <mask id={mask} maskUnits="userSpaceOnUse" x={Math.min(...xs) - 20} y={Math.min(...ys) - 20} width={Math.max(...xs) - Math.min(...xs) + 40} height={Math.max(...ys) - Math.min(...ys) + 40}>
          <rect x={Math.min(...xs) - 20} y={Math.min(...ys) - 20} width={Math.max(...xs) - Math.min(...xs) + 40} height={Math.max(...ys) - Math.min(...ys) + 40} fill="#fff" />
          {gaps.map((g, i) => (
            <rect key={i} x={g.x - 6} y={g.y - GAP_HALF} width={12} height={GAP_HALF * 2} fill="#000" />
          ))}
        </mask>
      )}
      <path d={d} fill="none" stroke={stroke} strokeWidth={width} strokeDasharray={dash} strokeLinejoin="round" strokeLinecap={flow ? 'round' : undefined} mask={mask && `url(#${mask})`} />
      {e.arrow !== 'none' && !intoJunction && <polygon points={arrowHead(tip(n - 1, -1, !!e.to.port), distinct(pts, n - 1, -1), head)} fill={stroke} />}
      {e.arrow === 'both' && <polygon points={arrowHead(tip(0, 1, !!e.from.port), distinct(pts, 0, 1), head)} fill={stroke} />}
      {label && <LabelChip doc={doc} e={e} theme={theme} />}
    </g>
  );
}

/** The whole board: frames, then cables, then everything else. */
/**
 * The hops alone, painted after every line: wherever a line hops over another its little arch
 * ends up in front, even when two lines hop over each other and no painting order could do it.
 */
export function HopCaps({ doc, theme }: { doc: Doc; theme: Theme }) {
  if (!doc.hops) return null;
  const routes = routeEdges(doc);
  return (
    <g pointerEvents="none">
      {doc.edges.map((e) => {
        const hops = crossings(doc).get(e.id);
        const pts = routes.get(e.id);
        if (!hops || !pts || isTagged(doc, e)) return null;
        const r = 5;
        const d = [...hops].flatMap(([i, xs]) => hopsOn(xs, pts[i], pts[i + 1], 8, r).map((x) => `M${x - r},${pts[i].y} A${r},${r} 0 0 1 ${x + r},${pts[i].y}`)).join(' ');
        const flow = e.signal === 'flow';
        return d && <path key={e.id} d={d} fill="none" stroke={signalStroke(e.signal, theme, lineColor(doc, e)).stroke} strokeWidth={flow ? 2.4 : 1.8} strokeLinecap="round" />;
      })}
    </g>
  );
}

/** Area frames in the order to draw them: an area within another after it, so its own tint lies on top; otherwise as on the board. */
export function framesInOrder(doc: Doc): Node[] {
  const frames = doc.nodes.filter((n) => n.type === 'frame');
  const holds = (o: Node, f: Node) => o !== f && o.x <= f.x && o.y <= f.y && o.x + o.w >= f.x + f.w && o.y + o.h >= f.y + f.h;
  const depth = new Map(frames.map((f) => [f.id, frames.filter((o) => holds(o, f)).length]));
  return frames.map((f, i) => ({ f, i })).sort((p, q) => depth.get(p.f.id)! - depth.get(q.f.id)! || p.i - q.i).map(({ f }) => f);
}

export function DocView({ doc, theme }: { doc: Doc; theme: Theme }) {
  return (
    <g>
      {doc.nodes.filter(isUnderlay).map((n) => <NodeView key={n.id} n={n} theme={theme} doc={doc} />)}
      {framesInOrder(doc).map((n) => <NodeView key={n.id} n={n} theme={theme} doc={doc} />)}
      {(doc.hops ? hopOrder(doc) : doc.edges).map((e) => <EdgeView key={e.id} doc={doc} e={e} theme={theme} hideLabel />)}
      <HopCaps doc={doc} theme={theme} />
      <EdgeLabels doc={doc} theme={theme} />
      {doc.nodes
        .filter((n) => n.type !== 'frame' && !isUnderlay(n))
        .map((n) => (
          <NodeView key={n.id} n={n} theme={theme} doc={doc} />
        ))}
    </g>
  );
}
