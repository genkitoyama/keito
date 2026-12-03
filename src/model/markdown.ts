// The text of shapes, stickies and free text is read as Markdown: headings, emphasis, lists, quotes,
// rules, code and links. Every line of the source is a line on the board (as typed, not joined into
// paragraphs), and a line with nothing to it is laid out exactly as before.
import { MONO_FONT, measure, wrapText } from './text';
import { safeUrl } from './url';

/** How a piece of text is set. `link`: the web address it goes to. */
export interface Style {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: string;
}
export interface Run extends Style {
  text: string;
}

/** One line of the source, as what it is. */
export type Block =
  | { kind: 'text'; runs: Run[] }
  | { kind: 'heading'; level: number; runs: Run[] }
  /** A list item: `mark` is a bullet ("•"), the number as typed ("1." / "1)"), or a checkbox. */
  | { kind: 'item'; depth: number; mark: { bullet: true } | { number: string } | { checked: boolean }; runs: Run[] }
  | { kind: 'quote'; runs: Run[] }
  | { kind: 'rule' };

/** Characters a backslash takes literally (as in Markdown: ASCII punctuation). */
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const ALNUM = /[A-Za-z0-9]/;

const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const TASK = /^([ \t]*)[-*+][ \t]+\[([ xX])\](?:[ \t]+(.*))?$/;
const BULLET = /^([ \t]*)[-*+][ \t]+(.*)$/;
const ORDERED = /^([ \t]*)(\d{1,9}[.)])[ \t]+(.*)$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;

/** Columns of indentation (a tab to the next multiple of four). */
const columns = (lead: string): number => [...lead].reduce((c, ch) => (ch === '\t' ? c + 4 - (c % 4) : c + 1), 0);

/** The source, line by line. Lists nest by indentation: deeper than the item before is one level in. */
export function parseBlocks(text: string): Block[] {
  const out: Block[] = [];
  // The indentation of each open level of the list being read.
  let levels: number[] = [];
  for (const line of text.split('\n')) {
    let m: RegExpExecArray | null;
    const item = (lead: string, mark: Extract<Block, { kind: 'item' }>['mark'], rest: string) => {
      const at = columns(lead);
      while (levels.length && at < levels[levels.length - 1]) levels.pop();
      if (!levels.length || at > levels[levels.length - 1]) levels.push(at);
      out.push({ kind: 'item', depth: Math.min(levels.length - 1, 5), mark, runs: parseInline(rest) });
    };
    if (RULE.test(line)) {
      levels = [];
      out.push({ kind: 'rule' });
    } else if ((m = TASK.exec(line))) item(m[1], { checked: m[2] !== ' ' }, m[3] ?? '');
    else if ((m = BULLET.exec(line))) item(m[1], { bullet: true }, m[2]);
    else if ((m = ORDERED.exec(line))) item(m[1], { number: m[2] }, m[3]);
    else {
      levels = [];
      if ((m = HEADING.exec(line))) out.push({ kind: 'heading', level: m[1].length, runs: parseInline(m[2] ?? '') });
      else if ((m = QUOTE.exec(line))) out.push({ kind: 'quote', runs: parseInline(m[1]) });
      else out.push({ kind: 'text', runs: parseInline(line) });
    }
  }
  return out;
}

/** The run of one character starting at `i`. */
const runOf = (s: string, i: number): number => {
  let j = i;
  while (s[j] === s[i]) j++;
  return j - i;
};

/** The end of a code span opened by the backticks at `i`, or -1 when it is never closed. */
function codeEnd(s: string, i: number): number {
  const n = runOf(s, i);
  for (let j = s.indexOf('`', i + n); j >= 0; j = s.indexOf('`', j + runOf(s, j))) if (runOf(s, j) === n) return j;
  return -1;
}

/**
 * Where the emphasis opened by the run of `n` × `ch` at `i` closes: a run of the same length, after
 * something that is not a space (and for `_`, not inside a word). Escapes and code are stepped over.
 */
function closing(s: string, i: number, ch: string, n: number): number {
  for (let j = i + n; j < s.length; ) {
    if (s[j] === '\\' && ESCAPABLE.test(s[j + 1] ?? '')) j += 2;
    else if (s[j] === '`') {
      const end = codeEnd(s, j);
      j = end < 0 ? j + runOf(s, j) : end + runOf(s, end);
    } else if (s[j] === ch) {
      const len = runOf(s, j);
      if (len === n && j > i + n && !/\s/.test(s[j - 1]) && !(ch === '_' && ALNUM.test(s[j + n] ?? ''))) return j;
      j += len;
    } else j++;
  }
  return -1;
}

/** The `]` that closes the bracket at `i` (brackets nest; escapes and code are stepped over). */
function bracketEnd(s: string, i: number): number {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '`') {
      const end = codeEnd(s, j);
      if (end >= 0) j = end + runOf(s, end) - 1;
    } else if (s[j] === '[') depth++;
    else if (s[j] === ']' && --depth === 0) return j;
  }
  return -1;
}

/** A web address written out, up to a space or a bracket; trailing punctuation is the sentence's. */
const BARE_URL = /^https?:\/\/[^\s<>()（）「」『』【】、。，]+/;

/**
 * The emphasis, code and links of one line. Emphasis closes with a run of the same length as the one
 * that opened it, opens before something that is not a space and closes after one, so Japanese
 * ("**重要。**です") reads as meant; `_` does not work inside a word (file_name_v2).
 */
export function parseInline(src: string, style: Style = {}): Run[] {
  const out: Run[] = [];
  let buf = '';
  const add = (text: string, st: Style) => {
    if (!text) return;
    const last = out[out.length - 1];
    const same = last && last.bold === st.bold && last.italic === st.italic && last.strike === st.strike && last.code === st.code && last.link === st.link;
    if (same) last.text += text;
    else out.push({ text, ...st });
  };
  const flush = () => {
    add(buf, style);
    buf = '';
  };
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === '\\' && ESCAPABLE.test(src[i + 1] ?? '')) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      const n = runOf(src, i);
      const end = codeEnd(src, i);
      if (end < 0) {
        buf += src.slice(i, i + n);
        i += n;
        continue;
      }
      flush();
      let code = src.slice(i + n, end);
      // One space just inside each end is there to let a backtick touch the edge: it is not shown.
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
      add(code, { ...style, code: true });
      i = end + n;
      continue;
    }
    if (c === '[') {
      const close = bracketEnd(src, i);
      const link = close > i && src[close + 1] === '(' ? /^\(\s*([^\s()]+)\s*\)/.exec(src.slice(close + 1)) : null;
      if (link) {
        flush();
        const url = safeUrl(link[1]);
        // An address that is no web address (javascript: …) leaves the words, without the link.
        for (const r of parseInline(src.slice(i + 1, close), url ? { ...style, link: url } : style)) add(r.text, r);
        i = close + 1 + link[0].length;
        continue;
      }
    }
    if (c === '<') {
      const auto = /^<(https?:\/\/[^\s<>]+)>/.exec(src.slice(i));
      const url = auto && safeUrl(auto[1]);
      if (auto && url) {
        flush();
        add(auto[1], { ...style, link: url });
        i += auto[0].length;
        continue;
      }
    }
    if (c === 'h' && !style.link && !ALNUM.test(src[i - 1] ?? '')) {
      const bare = BARE_URL.exec(src.slice(i));
      const text = bare?.[0].replace(/[.,;:!?'"*_~]+$/, '');
      const url = text && safeUrl(text);
      if (text && url) {
        flush();
        add(text, { ...style, link: url });
        i += text.length;
        continue;
      }
    }
    if (c === '*' || c === '_' || c === '~') {
      const n = runOf(src, i);
      const fits = c === '~' ? n === 2 : n <= 3;
      const opens = fits && !/\s/.test(src[i + n] ?? ' ') && !(c === '_' && ALNUM.test(src[i - 1] ?? ''));
      const end = opens ? closing(src, i, c, n) : -1;
      if (end >= 0) {
        flush();
        const inner: Style = c === '~' ? { ...style, strike: true } : { ...style, bold: style.bold || n >= 2 || undefined, italic: style.italic || n !== 2 || undefined };
        for (const r of parseInline(src.slice(i + n, end), inner)) add(r.text, r);
        i = end + n;
        continue;
      }
      buf += src.slice(i, i + n);
      i += n;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** The text without its Markdown: what a reader sees, for lists and searching. */
export const plainText = (text: string): string =>
  parseBlocks(text)
    .map((b) => (b.kind === 'rule' ? '' : b.runs.map((r) => r.text).join('')))
    .join('\n');

/** The links in the text, each address once, with the words of its first link. */
export function linksIn(text: string): { text: string; url: string }[] {
  const out = new Map<string, string>();
  for (const b of parseBlocks(text)) if (b.kind !== 'rule') for (const r of b.runs) if (r.link) out.set(r.link, (out.get(r.link) ?? '') || r.text);
  return [...out].map(([url, words]) => ({ text: words, url }));
}

/** Line height as a multiple of the type size, as everywhere on the board. */
export const LINE = 1.4;
/** Headings, by level: how much larger than the box's text. */
const HEADING_SCALE = [1.6, 1.35, 1.15, 1, 1, 1];

/** A piece of a laid-out line, in one style: `x` from where the line's words begin. */
export interface Piece extends Style {
  text: string;
  x: number;
  w: number;
  font: string;
}

/** One line as set in the box. */
export interface Line {
  /** The line's top, from the top of the text. */
  y: number;
  h: number;
  /** Type size of the line (a heading's is larger). */
  size: number;
  pieces: Piece[];
  /** Width of the words. */
  width: number;
  /**
   * Room the line takes before its words when set flush left: the list's indent and its mark, or
   * the quote's bar. Centred and right-set lines keep only `mark`'s part of it, just before the words.
   */
  lead: number;
  /** The bullet, number or checkbox drawn in the `mark.w` before the words (an item's first line only). */
  mark?: { w: number } & Extract<Block, { kind: 'item' }>['mark'];
  /** Depth in a list, for the bullet's look. */
  depth?: number;
  /** A heading's line: set bold, whatever its size. */
  heading?: boolean;
  quote?: boolean;
  rule?: boolean;
  /** A ticked item: its words are faded. */
  done?: boolean;
}

export interface TextLayout {
  lines: Line[];
  height: number;
}

/** CSS font shorthand for a style of the text. */
const fontOf = (st: Style, size: number, weight: number, family: string): string =>
  st.code ? `${st.bold ? 700 : weight} ${size * 0.9}px ${MONO_FONT}` : `${st.italic ? 'italic ' : ''}${st.bold ? 700 : weight} ${size}px ${family}`;

/** Characters that must not start a line (as in wrapText). */
const NO_START = /^[、。，．,.！？!?）)」』】〉》｝\]ー…‥・：；:;ゃゅょっぁぃぅぇぉャュョッァィゥェォ々〜]/;

/**
 * Runs wrapped to the width, the way wrapText wraps plain text: latin words whole, CJK per
 * character, no line begun with closing punctuation.
 */
function wrapRuns(runs: Run[], maxWidth: number, size: number, weight: number, family: string): Piece[][] {
  type Seg = { text: string; style: Run };
  const width = (line: Seg[]): number => line.reduce((w, s) => w + measure(s.text, fontOf(s.style, size, weight, family)), 0);
  const chars = (line: Seg[]): number => line.reduce((n, s) => n + s.text.length, 0);
  const push = (line: Seg[], tok: Seg) => {
    const last = line[line.length - 1];
    if (last && last.style === tok.style) last.text += tok.text;
    else line.push({ ...tok });
  };
  const trimEnd = (line: Seg[]): Seg[] => {
    const out = line.map((s) => ({ ...s }));
    while (out.length && !(out[out.length - 1].text = out[out.length - 1].text.trimEnd())) out.pop();
    return out;
  };
  const lines: Seg[][] = [];
  let line: Seg[] = [];
  for (const run of runs) {
    for (const text of run.text.match(/[\x21-\x7e]+|\s+|[^\x20-\x7e]/g) ?? []) {
      const tok = { text, style: run };
      const overflow = line.length > 0 && width([...line, tok]) > maxWidth;
      if (overflow && NO_START.test(text) && chars(line) > 1) {
        // Punctuation may not start a line: the character before it goes down with it.
        const last = line[line.length - 1];
        const carried = { text: last.text.slice(-1), style: last.style };
        last.text = last.text.slice(0, -1);
        lines.push(trimEnd(line));
        line = [carried];
        push(line, tok);
      } else if (overflow) {
        lines.push(trimEnd(line));
        line = text.trim() ? [{ ...tok }] : [];
      } else push(line, tok);
      // A single word wider than the box is split per character.
      while (width(line) > maxWidth && chars(line) > 1) {
        const rest: Seg[] = [];
        while (width(line) > maxWidth && chars(line) > 1) {
          const last = line[line.length - 1];
          rest.unshift({ text: last.text.slice(-1), style: last.style });
          last.text = last.text.slice(0, -1);
          if (!last.text) line.pop();
        }
        lines.push(line);
        line = [];
        for (const s of rest) push(line, s);
      }
    }
  }
  lines.push(trimEnd(line));
  return lines.map((segs) => {
    let x = 0;
    return segs.map((s) => {
      const font = fontOf(s.style, size, weight, family);
      const w = measure(s.text, font);
      const { text: _t, ...st } = s.style;
      const piece = { ...st, text: s.text, x, w, font };
      x += w;
      return piece;
    });
  });
}

const cache = new Map<string, TextLayout>();

/**
 * The text laid out to `width`: its lines, each placed from the top, and the height of the whole.
 * A line of plain words wraps exactly as wrapText would, so text without Markdown looks as it did.
 */
export function layoutText(text: string, width: number, size: number, weight: number, family: string): TextLayout {
  const key = `${width}|${size}|${weight}|${family}|${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const lines: Line[] = [];
  let y = 0;
  const add = (l: Omit<Line, 'y'>) => {
    lines.push({ ...l, y });
    y += l.h;
  };
  const piecesWidth = (p: Piece[]): number => p.reduce((w, q) => Math.max(w, q.x + q.w), 0);
  const set = (runs: Run[], avail: number, sz: number, wt: number, extra: Partial<Line> & { lead: number }, first?: Partial<Line>) => {
    const plain = runs.length <= 1 && !runs[0]?.bold && !runs[0]?.italic && !runs[0]?.strike && !runs[0]?.code && !runs[0]?.link;
    const font = fontOf({}, sz, wt, family);
    const wrapped = plain ? wrapText(runs[0]?.text ?? '', avail, font).map((t) => (t ? [{ text: t, x: 0, w: measure(t, font), font }] : [])) : wrapRuns(runs, avail, sz, wt, family);
    wrapped.forEach((pieces, i) => add({ h: sz * LINE, size: sz, pieces, width: piecesWidth(pieces), ...extra, ...(i === 0 ? first : {}) }));
  };
  for (const b of parseBlocks(text)) {
    if (b.kind === 'rule') add({ h: size * LINE, size, pieces: [], width: 0, lead: 0, rule: true });
    else if (b.kind === 'heading') set(b.runs, width, size * HEADING_SCALE[b.level - 1], 700, { lead: 0, heading: true });
    else if (b.kind === 'quote') {
      const bar = size * 0.85;
      set(b.runs, Math.max(1, width - bar), size, weight, { lead: bar, quote: true });
    } else if (b.kind === 'item') {
      const indent = b.depth * size * 1.25;
      const markW = 'number' in b.mark ? Math.max(size * 1.4, measure(b.mark.number, fontOf({}, size, weight, family)) + size * 0.4) : 'checked' in b.mark ? size * 1.45 : size * 1.15;
      const lead = indent + markW;
      set(b.runs, Math.max(1, width - lead), size, weight, { lead, depth: b.depth, done: 'checked' in b.mark && b.mark.checked }, { mark: { ...b.mark, w: markW } });
    } else set(b.runs, width, size, weight, { lead: 0 });
  }
  const out = { lines, height: y };
  if (cache.size > 2000) cache.clear();
  cache.set(key, out);
  return out;
}
