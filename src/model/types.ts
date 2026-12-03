export type SignalId = string;
export type PortSide = 'left' | 'right';
export type ShapeKind = 'rect' | 'round' | 'diamond' | 'ellipse' | 'cloud';
export type ColorKey = 'white' | 'gray' | 'blue' | 'green' | 'yellow' | 'orange' | 'red' | 'purple';
export type Arrow = 'none' | 'end' | 'both';
/** tint: pale fill + coloured border (default) / solid: full-strength fill / outline: white fill / none: see-through. */
export type FillStyle = 'tint' | 'solid' | 'outline' | 'none';
/** Where text sits across its box, and up and down it. Unset is the middle either way. */
export type TextAlign = 'left' | 'center' | 'right';
export type TextVAlign = 'top' | 'middle' | 'bottom';
/** The text of a shape, sticky or free text: Markdown (see markdown.ts), set where `align` / `valign` say. */
interface Aligned {
  align?: TextAlign;
  valign?: TextVAlign;
}

export interface Pt {
  x: number;
  y: number;
}
export interface Rect extends Pt {
  w: number;
  h: number;
}

export interface Port {
  id: string;
  name: string;
  side: PortSide;
  signal: SignalId;
}

interface Base extends Rect {
  id: string;
  text: string;
}
/**
 * Being the same thing as nodes on other boards of the project (see shared.ts): all nodes with
 * one `shared` key are one thing, and keep its name and particulars alike.
 */
interface Shareable {
  shared?: string;
  /** When the shared particulars were last changed here (ms), to tell which board has the newest. */
  sharedAt?: number;
}
export interface ShapeNode extends Base, Aligned {
  type: 'shape';
  shape: ShapeKind;
  color: ColorKey;
  /** Font size in px (default 14). */
  fontSize?: number;
  /** Bold text; unset = this kind of node's usual weight. */
  bold?: boolean;
  fill?: FillStyle;
  /** Dashed border. */
  dash?: boolean;
}
/** A comment on the board: listed in the comments panel, left out of exports unless asked for. */
/**
 * Where a comment is pinned: item `item` of sequence `seq`, which said `sig` (seqSig); the sticky
 * sits `dx`, `dy` from the item's row (the diagram's left edge, the row's centre line). `lost`:
 * the item was removed from the source, so the comment no longer has anything to follow.
 */
export interface CommentPin {
  seq: string;
  item: number;
  sig: string;
  dx: number;
  dy: number;
  lost?: boolean;
}
export interface StickyNode extends Base, Aligned {
  type: 'sticky';
  color: ColorKey;
  /** Settled: drawn faded, and listed apart from the open ones. */
  done?: boolean;
  /** When it was put on the board (ms). */
  at?: number;
  /** Pinned to an item of a sequence diagram (see comments.ts): it follows that item when the source changes or the diagram moves. */
  on?: CommentPin;
  /** Font size in px (default 13.5). */
  fontSize?: number;
  /** Bold text; unset = this kind of node's usual weight. */
  bold?: boolean;
}
export interface TextNode extends Base, Aligned {
  type: 'text';
  /** Font size in px (default 14); 20 and up is bold unless `bold` says otherwise. */
  fontSize?: number;
  /** Bold text; unset = this kind of node's usual weight. */
  bold?: boolean;
}
/** Area / location group. Devices whose centre is inside it report it as their location. */
export interface FrameNode extends Base {
  type: 'frame';
  /** Tint of the frame's outline, wash and title; unset or gray is the neutral look. */
  color?: ColorKey;
  /** Title font size in px (default 13). */
  fontSize?: number;
  /** Title weight; unset = bold. */
  bold?: boolean;
}
/** `text` is the device name. Height is derived from the port count. */
export interface DeviceNode extends Base, Shareable {
  type: 'device';
  /** A piece of software: the shared key of the device it runs on, whose host name and IP it takes. */
  runsOn?: string;
  maker: string;
  model: string;
  category: string;
  note: string;
  ports: Port[];
  /** Power draw in watts. */
  watts?: number;
  /** Power this device can supply (UPS, power strip) in watts. */
  capacity?: number;
  /** Web page for this model (product page, manual …), as typed. */
  url?: string;
  /** Tint for colour-coding devices (who supplies it, which system it belongs to …). */
  color?: ColorKey;
  /** How many units this box stands for; unset reads a trailing "x2" in the name, else one. */
  qty?: number;
  /** Price of one unit, in yen; the equipment list multiplies it by the quantity. */
  price?: number;
  /** Who supplies or looks after it; shown as the device's group in the equipment list. */
  vendor?: string;
  /** Part of the venue (its outlets, its house projector …): drawn and wired, but not brought, so left off the equipment list. */
  venue?: boolean;
  /** Network settings, listed in the network table. */
  ip?: string;
  host?: string;
  /** Read from boards saved before `Doc.listOrder`: the device's place in the equipment list. */
  listOrder?: number;
}
/** `text` is the sequence source. Size is derived from the parsed diagram. */
export interface SequenceNode extends Base {
  type: 'sequence';
  /** Size of the message text in px (default 11); the whole diagram scales with it. */
  fontSize?: number;
}
/** Embedded picture (raster or SVG) as a data URL. `text` is its name. */
export interface ImageNode extends Base {
  type: 'image';
  src: string;
  /** An underlay (a floor plan): drawn beneath everything, faded, and passed through by the pointer. */
  under?: boolean;
  /** Opacity of an underlay, 0–1 (default 0.55). */
  opacity?: number;
  /** Text set just outside the picture, as wide as it. */
  caption?: string;
  /** Which side of the picture the caption goes on (default below). */
  captionAt?: 'top' | 'bottom';
  /** Caption size in px (default 13). */
  fontSize?: number;
}
/** A dot where lines meet: a line splits here into several, or several join into one. */
export interface JunctionNode extends Base {
  type: 'junction';
}
/**
 * Key to the line colours in use, kept up to date by itself. `text` is its title; the height
 * follows the number of rows.
 */
export interface LegendNode extends Base {
  type: 'legend';
  /** Names given to rows by hand, keyed by line colour (lower-case hex). */
  names?: Record<string, string>;
  /** Line colours left out of the legend. */
  hidden?: string[];
  /** Also lists the device colours and the venue's equipment; legends from before it was offered leave it out. */
  devices?: boolean;
}
export type Node = ShapeNode | StickyNode | TextNode | FrameNode | DeviceNode | SequenceNode | ImageNode | JunctionNode | LegendNode;
/** Nodes whose `text` is edited in place on the canvas. */
export const hasText = (n: Node): boolean => n.type !== 'sequence' && n.type !== 'image' && n.type !== 'junction' && n.type !== 'legend';
export type NodeType = Node['type'];

export interface EdgeEnd {
  node: string;
  port?: string;
  /** A port-less end held to one side of its box (lines merging there keep together); else the side facing the other end. */
  side?: 'left' | 'right' | 'top' | 'bottom';
  /** Where along that side, 0–1 from its left or top end; unset is the middle. */
  at?: number;
}
export interface Edge {
  id: string;
  from: EdgeEnd;
  to: EdgeEnd;
  signal: SignalId;
  label: string;
  /** Cable length in metres. */
  length: number | null;
  arrow: Arrow;
  note: string;
  /** Dashed line on the board (e.g. optional / future connections). */
  dash?: boolean;
  /** Cable ID typed by hand; unset = numbered automatically (HDMI-01 …). */
  cableId?: string;
  /** Whether the cable ID is part of the line's label; unset = the board's setting. */
  showId?: boolean;
  /** Whether the length is part of the label; unset = the board's setting. */
  showLength?: boolean;
  /** Label items (ID, spec, text, length) each on a line of their own; unset = the board's setting. */
  stacked?: boolean;
  /** Whether a protocol line's type and port ("HTTP 443/tcp") are part of its label; unset = the board's setting. */
  showProtocol?: boolean;
  /** What the cable is: product name or standard ("光 HDMI AOC", "Cat6A STP"). Shown in its label. */
  spec?: string;
  maker?: string;
  model?: string;
  /** Web page for the cable (product page …), as typed. */
  url?: string;
  /** Colour of this line alone (hex); unset = the colour of its signal type. */
  color?: string;
  /** Size of this line's label in px; unset = the board's (see labels.ts). */
  fontSize?: number;
  /** Where the label sits along the line, 0–1 from the start (default: the middle). */
  labelAt?: number;
  /** Hand-placed bend points between the two ends; absent = routed automatically. */
  route?: Pt[];
  /** The bends were laid by tidying, not by hand: the next tidy lays the line afresh. */
  tidied?: boolean;
  /** Draw as a pair of labelled tags instead of a line. Unset: power cables follow the board setting. */
  tag?: boolean;
}

export interface DocMeta {
  title: string;
  project: string;
}


/** A device the user saved to reuse: everything about it except where it sits. */
export interface UserPreset {
  id: string;
  /** Saved from a software board: a piece of software, offered in the parts library only (else gear). */
  software?: boolean;
  name: string;
  category: string;
  maker: string;
  model: string;
  note: string;
  w: number;
  ports: Port[];
  watts?: number;
  capacity?: number;
  url?: string;
  color?: ColorKey;
}

/** A signal type defined on one board, beside the built-in ones (HDBaseT …). */
export interface CustomSignal {
  id: SignalId;
  label: string;
  /** Cable ID prefix, e.g. HDB-01. */
  prefix: string;
  color: string;
}

/** One state in a board's history. The drawing as it stood is kept beside the board, under `id`. */
export interface Revision {
  id: string;
  /** When it was taken (ISO time). */
  at?: string;
  /** A name given by hand ("先方提出 10/15"): such a state is kept for good, others thin out as they age. */
  name?: string;
  /** What changed since the state before, in a few words ("機材 +2・ケーブル 3 本変更"). */
  summary?: string;
  /** Who took it: on its own while the board was worked on, the command line before writing, or going back to an older state. */
  source?: 'auto' | 'cli' | 'restore';
  /** Fingerprint of the drawing (see history.ts), to tell the same state twice. */
  hash?: string;
  /** From boards recorded before history was automatic: the revision mark (A, B …), its date and note. */
  rev?: string;
  date?: string;
  note?: string;
}

export interface Doc {
  version: 1;
  id: string;
  /** What the board is (system, software, sequence, free; see kinds.ts); unset is a system board. */
  kind?: 'system' | 'software' | 'sequence' | 'free';
  meta: DocMeta;
  nodes: Node[];
  edges: Edge[];
  /** Cable IDs in line labels (default on); a line's own `showId` wins. */
  cableIdLabels?: boolean;
  /** Cable lengths in line labels (default on); a line's own `showLength` wins. */
  lengthLabels?: boolean;
  /** Label items one per line instead of side by side (default off); a line's own `stacked` wins. */
  stackedLabels?: boolean;
  /** Protocol lines' type and port in their labels (default on); a line's own `showProtocol` wins. */
  protocolLabels?: boolean;
  /** Size of the lines' labels in px (default 10.5; see labels.ts). */
  labelSize?: number;
  /** Draw a small hop where one line crosses another on screen (default off; drawings always hop). */
  hops?: boolean;
  /**
   * Lists put in order by hand: for each (equipment, cables, summary, network), the ids of the
   * devices or cables in that order. Anything not named follows in the list's own order.
   */
  listOrder?: Record<string, string[]>;
  /** Count of writes to the board's file, kept by whoever writes it; a write on an older count is refused. */
  serial?: number;
  /** Signal types added on this board. */
  signals?: CustomSignal[];
  /** The board's history, oldest first (see history.ts). */
  revisions?: Revision[];
  /**
   * Set only on a part of a board cut out for export (never saved): the whole board, from which
   * cable numbers, power loads and locations are read so the part matches the full drawing.
   */
  whole?: Doc;
  /** Colours chosen on this board for signal types, by signal id (hex). */
  signalColors?: Record<string, string>;
  /** Show power cables as tags at both ends rather than lines (default on). */
  powerTags?: boolean;
}

export const emptyMeta = (title = '無題のボード'): DocMeta => ({
  title,
  project: '',
});
