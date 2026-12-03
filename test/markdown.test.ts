import { describe, expect, it } from 'vitest';
import { fromYaml, toYaml } from '../src/model/dsl';
import { layoutText, linksIn, parseBlocks, parseInline, plainText } from '../src/model/markdown';
import { wrapText } from '../src/model/text';
import { blank } from './helpers';

const FONT = 'sans-serif';
/** The runs as [text, how it is set]. */
const runs = (src: string) => parseInline(src).map(({ text, ...st }) => [text, Object.keys(st).filter((k) => st[k as keyof typeof st]).join('+') || (st.link ?? '')]);

describe('emphasis, code and links in a line', () => {
  it('reads bold, italic, both, struck through and code', () => {
    expect(runs('a **b** *c* ***d*** ~~e~~ `f`')).toEqual([['a ', ''], ['b', 'bold'], [' ', ''], ['c', 'italic'], [' ', ''], ['d', 'bold+italic'], [' ', ''], ['e', 'strike'], [' ', ''], ['f', 'code']]);
    expect(runs('__太字__と_斜体_')).toEqual([['太字', 'bold'], ['と', ''], ['斜体', 'italic']]);
  });

  it('closes after Japanese punctuation, which strict Markdown would not', () => {
    expect(runs('これは**重要。**です')).toEqual([['これは', ''], ['重要。', 'bold'], ['です', '']]);
  });

  it('nests emphasis, closing each with a run of its own length', () => {
    expect(runs('*a **b** c*')).toEqual([['a ', 'italic'], ['b', 'bold+italic'], [' c', 'italic']]);
  });

  it('leaves alone what only looks like emphasis', () => {
    expect(runs('2 * 3 * 4')).toEqual([['2 * 3 * 4', '']]);
    expect(runs('0807_機材構成図案_v2')).toEqual([['0807_機材構成図案_v2', '']]);
    expect(runs('**閉じていない')).toEqual([['**閉じていない', '']]);
    expect(runs('~1~ ~~~3~~~')).toEqual([['~1~ ~~~3~~~', '']]);
    expect(runs('`閉じていない')).toEqual([['`閉じていない', '']]);
  });

  it('takes a backslash before a mark as the mark itself', () => {
    expect(runs('\\*予備\\* \\`x\\` C:\\Users')).toEqual([['*予備* `x` C:\\Users', '']]);
  });

  it('keeps marks inside code as they are', () => {
    expect(runs('`**x**` と `` a`b ``')).toEqual([['**x**', 'code'], [' と ', ''], ['a`b', 'code']]);
  });

  it('links web addresses, written as links or bare, and nothing else', () => {
    const link = (src: string) => parseInline(src).map((r) => [r.text, r.link ?? '']);
    expect(link('[仕様書](https://example.com/spec) を見る')).toEqual([['仕様書', 'https://example.com/spec'], [' を見る', '']]);
    expect(link('<https://example.com/a>')).toEqual([['https://example.com/a', 'https://example.com/a']]);
    expect(link('詳細は https://example.com/a_b_c。')).toEqual([['詳細は ', ''], ['https://example.com/a_b_c', 'https://example.com/a_b_c'], ['。', '']]);
    expect(link('（https://example.com）')).toEqual([['（', ''], ['https://example.com', 'https://example.com/'], ['）', '']]);
    expect(link('[押す](javascript:alert(1))')).toEqual([['[押す](javascript:alert(1))', '']]);
    expect(link('[押す](javascript:void)')).toEqual([['押す', '']]);
  });
});

describe('lines of the text', () => {
  const kinds = (src: string) => parseBlocks(src).map((b) => (b.kind === 'heading' ? `h${b.level}` : b.kind === 'item' ? `item${b.depth}:${'bullet' in b.mark ? '•' : 'number' in b.mark ? b.mark.number : b.mark.checked ? '☑' : '☐'}` : b.kind));

  it('reads headings, but not a number after a hash', () => {
    expect(kinds('# 大見出し\n## 中\n###### 小\n#1 プロジェクター\n####### 七つ')).toEqual(['h1', 'h2', 'h6', 'text', 'text']);
  });

  it('reads lists, nested by indentation of two or four spaces', () => {
    expect(kinds('- 映像\n  - プロジェクター\n    - レンズ\n- 音響\n1. 搬入\n2) 設置\n    - 4 字下げ')).toEqual(['item0:•', 'item1:•', 'item2:•', 'item0:•', 'item0:1.', 'item0:2)', 'item1:•']);
    expect(kinds('* 一\n+ 二\n- [ ] 未\n- [x] 済')).toEqual(['item0:•', 'item0:•', 'item0:☐', 'item0:☑']);
  });

  it('reads quotes and rules; a line between ends a list', () => {
    expect(kinds('> 引用\n---\n***\n- 一\n本文\n  - 新しいリスト')).toEqual(['quote', 'rule', 'rule', 'item0:•', 'text', 'item0:•']);
  });

  it('keeps a mark written with a backslash, and a dash with nothing after it', () => {
    expect(kinds('\\- 注意\n\\# 番号\n-\n*強調*')).toEqual(['text', 'text', 'text', 'text']);
    expect(plainText('\\- 注意\n\\# 番号')).toBe('- 注意\n# 番号');
  });

  it('tells the words, without their marks', () => {
    expect(plainText('# 見出し\n- [x] **済み**\n> [資料](https://example.com)\n---')).toBe('見出し\n済み\n資料\n');
  });
});

describe('the text laid out', () => {
  it('wraps plain text exactly as before, to the same height', () => {
    const text = 'プロジェクターとメディアサーバーの間は光ファイバーで接続する\n\n予備 2 台';
    const lay = layoutText(text, 120, 14, 400, FONT);
    const before = wrapText(text, 120, `400 14px ${FONT}`);
    expect(lay.lines.map((l) => l.pieces.map((p) => p.text).join(''))).toEqual(before);
    expect(lay.height).toBeCloseTo(before.length * 14 * 1.4);
  });

  it('sets a heading larger and bold, and makes room for it', () => {
    const lay = layoutText('# 見出し\n本文', 200, 14, 400, FONT);
    expect(lay.lines.map((l) => [l.size, l.pieces[0].font])).toEqual([
      [14 * 1.6, `700 ${14 * 1.6}px ${FONT}`],
      [14, `400 14px ${FONT}`],
    ]);
    expect(lay.height).toBeCloseTo(14 * 1.6 * 1.4 + 14 * 1.4);
    // The smallest headings keep the size of the text, but are bold all the same.
    expect(layoutText('#### 小見出し', 200, 14, 400, FONT).lines[0]).toMatchObject({ size: 14, heading: true, pieces: [{ font: `700 14px ${FONT}` }] });
  });

  it('indents a list item, marks its first line only, and wraps under its words', () => {
    const lay = layoutText('- とても長い項目の文がここで折り返される\n  - 下の段', 120, 14, 400, FONT);
    const [first, second] = lay.lines;
    const sub = lay.lines.find((l) => l.depth === 1)!;
    expect(first.mark).toMatchObject({ bullet: true });
    expect(second.mark).toBeUndefined();
    expect(second.lead).toBe(first.lead);
    expect(sub.mark).toMatchObject({ bullet: true });
    expect(sub.lead).toBeGreaterThan(first.lead);
    expect(Math.max(...lay.lines.map((l) => l.lead + l.width))).toBeLessThanOrEqual(120);
  });

  it('wraps styled words to the width, keeping each piece in its style', () => {
    const lay = layoutText('通常の文と**太字の長い文**と`コード`が混ざった行', 100, 14, 400, FONT);
    expect(lay.lines.length).toBeGreaterThan(1);
    for (const l of lay.lines) expect(l.width).toBeLessThanOrEqual(100);
    const text = lay.lines.flatMap((l) => l.pieces).map((p) => p.text).join('');
    expect(text).toBe('通常の文と太字の長い文とコードが混ざった行');
    expect(lay.lines.flatMap((l) => l.pieces).filter((p) => p.bold).map((p) => p.text).join('')).toBe('太字の長い文');
    // Each piece starts where the one before it ends.
    for (const l of lay.lines) l.pieces.forEach((p, i) => i && expect(p.x).toBeCloseTo(l.pieces[i - 1].x + l.pieces[i - 1].w));
  });

  it('fades a ticked item and marks a quote and a rule', () => {
    const lay = layoutText('- [x] 済み\n> 引用\n---', 200, 14, 400, FONT);
    expect(lay.lines.map((l) => [!!l.done, !!l.quote, !!l.rule])).toEqual([
      [true, false, false],
      [false, true, false],
      [false, false, true],
    ]);
  });
});

describe('alignment in YAML', () => {
  it('keeps how a shape, sticky and free text are aligned through a round trip', () => {
    const doc = fromYaml(
      `shapes:
  - { id: a, shape: rect, text: "# 見出し", align: left, valign: top, pos: [0, 0], size: [160, 80] }
  - { id: b, shape: sticky, text: メモ, align: right, valign: bottom, pos: [200, 0], size: [160, 80] }
  - { id: c, shape: text, text: 中央, align: center, valign: middle, pos: [400, 0], size: [160, 40] }
  - { id: d, shape: text, text: 変な値, align: justify, valign: up, pos: [600, 0], size: [160, 40] }
`,
      blank(),
    );
    const pick = (d: typeof doc) => d.nodes.map((n) => ('align' in n ? [n.id, n.align, n.valign] : []));
    // The middle is the unset value, and what is not an alignment is left out.
    expect(pick(doc)).toEqual([
      ['a', 'left', 'top'],
      ['b', 'right', 'bottom'],
      ['c', undefined, undefined],
      ['d', undefined, undefined],
    ]);
    expect(pick(fromYaml(toYaml(doc), doc))).toEqual(pick(doc));
    expect(toYaml(doc)).not.toMatch(/align: (center|middle)/);
  });
});

describe('the links of a text', () => {
  it('lists each address once, with the words of its first link', () => {
    expect(linksIn('[手順書](https://example.com/a) と https://example.com/a\n- [図面](https://example.com/b)\n`https://example.com/c`')).toEqual([
      { text: '手順書', url: 'https://example.com/a' },
      { text: '図面', url: 'https://example.com/b' },
    ]);
  });
});

describe('the words shown in lists', () => {
  it('finds and names a box by its words, without the marks', async () => {
    const { searchDoc } = await import('../src/model/search');
    const doc = { ...blank(), kind: 'free' as const, nodes: [{ id: 'n1', type: 'shape' as const, shape: 'rect' as const, color: 'white' as const, text: '# 搬入手順\n**12/5** 集合', x: 0, y: 0, w: 200, h: 80 }] };
    const hits = searchDoc(doc, '12/5 集合');
    expect(hits[0]).toMatchObject({ id: 'n1', name: '搬入手順 12/5 集合' });
  });
});
