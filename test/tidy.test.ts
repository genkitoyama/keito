import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deviceTagRects } from '../src/model/badges';
import { crossings, frameOf, frameTitles, isTagged, labelPoint, nodeRect, routeEdges, tagChips } from '../src/model/geometry';
import { fromYaml, toYaml } from '../src/model/dsl';
import { sampleBoards } from '../src/model/sample';
import { tangle, tidy } from '../src/model/tidy';
import type { Doc, Rect } from '../src/model/types';
import { blank } from './helpers';

const system = () => sampleBoards()[0];

/** The board with every device nudged up or down a little, as boxes end up after dragging by hand. */
function nudged(doc: Doc, seed: number): Doc {
  let s = seed;
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return { ...doc, nodes: doc.nodes.map((n) => (n.type === 'device' ? { ...n, y: n.y + Math.round((rand() - 0.5) * 60) } : n)), edges: doc.edges.map(({ route: _, ...e }) => e) };
}

const inside = (r: Rect, f: Rect) => r.x >= f.x && r.y >= f.y && r.x + r.w <= f.x + f.w && r.y + r.h <= f.y + f.h;

describe('tidy', () => {
  it('keeps the bends drawn by hand on lines whose ends stay put', () => {
    const doc = system();
    const drawn = doc.edges.filter((e) => e.route);
    expect(drawn.length).toBeGreaterThan(0);
    const after = tidy(doc);
    const at = (d: Doc, id: string) => {
      const { x, y } = d.nodes.find((n) => n.id === id)!;
      return { x, y };
    };
    const turns = (d: Doc, id: string) => {
      const pts = routeEdges(d).get(id)!;
      return pts.slice(1).map((p, i) => [Math.sign(p.x - pts[i].x), Math.sign(p.y - pts[i].y)]);
    };
    for (const e of drawn) {
      const still = [e.from.node, e.to.node].every((id) => JSON.stringify(at(after, id)) === JSON.stringify(at(doc, id)));
      if (still) expect(after.edges.find((x) => x.id === e.id)!.route).toEqual(e.route);
      // Where making room moved an end, the line goes with it, turning as it was drawn to.
      expect(turns(after, e.id)).toEqual(turns(doc, e.id));
    }
  });

  it('never leaves the wiring more tangled than it found it', () => {
    for (const doc of sampleBoards().filter((d) => d.edges.length)) {
      expect(tangle(tidy(doc))).toBeLessThanOrEqual(tangle(doc));
      for (const seed of [3, 11, 29]) {
        const messy = nudged(doc, seed);
        expect(tangle(tidy(messy))).toBeLessThanOrEqual(tangle(messy));
      }
    }
  });

  it('routes lines knocked off line by hand round the others', () => {
    const doc = system();
    const bends = (d: Doc) => [...routeEdges(d).values()].reduce((sum, pts) => sum + Math.max(0, pts.length - 2), 0);
    const crossed = (d: Doc) => [...crossings(d).values()].reduce((sum, m) => sum + [...m.values()].reduce((s, v) => s + v.length, 0), 0);
    for (const seed of [3, 11, 29]) {
      const knocked = nudged(doc, seed);
      const after = tidy(knocked);
      // No more crossings than the board drawn by hand, and a good share of the bends knocking it gave taken out again.
      expect(crossed(after)).toBeLessThanOrEqual(crossed(doc));
      expect(bends(after) - bends(doc)).toBeLessThanOrEqual(((bends(knocked) - bends(doc)) * 2) / 3);
    }
  });

  it('lines up the labels of lines running side by side', () => {
    const after = tidy(system());
    const routes = routeEdges(after);
    // The switch's lines out to the room run side by side: their labels line up.
    const xs = after.edges.filter((e) => e.from.node === 'sw1' && !isTagged(after, e)).map((e) => Math.round(labelPoint(routes.get(e.id)!, e.labelAt ?? 0.5).x));
    const column = Math.max(...xs.map((x) => xs.filter((v) => v === x).length));
    expect(column).toBeGreaterThanOrEqual(2);
  });

  it('fits the areas round the tags hanging off what they hold', () => {
    const after = tidy(system());
    const chips = tagChips(after);
    for (const n of after.nodes) {
      if (n.type !== 'device') continue;
      const frame = frameOf(after, n);
      if (!frame) continue;
      const box = nodeRect(n);
      const near = { x: box.x - 4, y: box.y - 4, w: box.w + 8, h: box.h + 8 };
      const hung = [...deviceTagRects(after, n), ...chips.filter((c) => c.x < near.x + near.w && near.x < c.x + c.w && c.y < near.y + near.h && near.y < c.y + c.h)];
      for (const r of hung) expect(inside(r, nodeRect(frame)), `${n.id} tag sticks out of ${frame.id}`).toBe(true);
    }
  });
});

describe('a floor plan laid under the drawing', () => {
  const plan = { id: 'plan', type: 'image' as const, x: -200, y: -200, w: 3000, h: 2000, text: '平面図', src: 'data:image/png;base64,', under: true };

  it('is not in the way of lines', () => {
    const doc = system();
    const under = { ...doc, nodes: [plan, ...doc.nodes] };
    expect(tangle(under)).toBe(tangle(doc));
    const r1 = routeEdges(doc);
    const r2 = routeEdges(under);
    for (const e of doc.edges) expect(r2.get(e.id)).toEqual(r1.get(e.id));
  });

  it('stays where it is, and out of every area, when the board is tidied', () => {
    const doc = system();
    const under = { ...doc, nodes: [plan, ...doc.nodes] };
    const after = tidy(under);
    expect(after.nodes.find((n) => n.id === 'plan')).toEqual(plan);
    const plain = tidy(doc);
    for (const n of plain.nodes) expect(after.nodes.find((m) => m.id === n.id)).toEqual(n);
  });
});

describe('areas within areas', () => {
  // A web system as drawn by hand: subnets inside a network, inside nothing else.
  const nested = () => fromYaml(fs.readFileSync(new URL('./fixtures/web-nested.yaml', import.meta.url), 'utf8'), blank('nested'));
  const frames = (doc: Doc) => doc.nodes.filter((n) => n.type === 'frame');

  it('fits the outer area round the areas within it, with room for its title', () => {
    const after = tidy(nested());
    const vpc = frames(after).find((f) => f.text.startsWith('AWS'))!;
    const subnets = frames(after).filter((f) => f.text.includes('サブネット'));
    expect(subnets).toHaveLength(3);
    for (const s of subnets) expect(inside({ x: s.x - 20, y: s.y - 40, w: s.w + 40, h: s.h + 60 }, nodeRect(vpc))).toBe(true);
    // Snug: no more than a margin's worth of room past the subnets on any side.
    const right = Math.max(...subnets.map((s) => s.x + s.w));
    const bottom = Math.max(...subnets.map((s) => s.y + s.h));
    expect(vpc.x + vpc.w - right).toBeLessThanOrEqual(60);
    expect(vpc.y + vpc.h - bottom).toBeLessThanOrEqual(60);
  });

  it('keeps lines off the titles of the areas', () => {
    for (const doc of [nested(), tidy(nested())]) {
      const routes = routeEdges(doc);
      for (const t of frameTitles(doc))
        for (const e of doc.edges) {
          if (isTagged(doc, e)) continue;
          const pts = routes.get(e.id)!;
          for (let i = 1; i < pts.length; i++) {
            const [a, b] = [pts[i - 1], pts[i]];
            const seg = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
            const through = seg.x < t.x + t.w && t.x < seg.x + seg.w && seg.y < t.y + t.h && t.y < seg.y + seg.h;
            expect(through, `${e.id} through a title`).toBe(false);
          }
        }
    }
  });
});

describe('ports in the order of what they lead to', () => {
  // A server whose first port leads to the lower of two services, its second to the upper: the two
  // lines cross between them.
  const crossed = (kind: string) =>
    fromYaml(
      `kind: ${kind}
devices:
  - { id: api, name: API, out: [A:http, B:http], pos: [0, 100] }
  - { id: up, name: 上, in: [IN:http], pos: [400, 0] }
  - { id: down, name: 下, in: [IN:http], pos: [400, 300] }
cables:
  - { from: api.A, to: down.IN, type: http }
  - { from: api.B, to: up.IN, type: http }
`,
      blank(kind),
    );
  const names = (doc: Doc) => (doc.nodes.find((n) => n.id === 'api') as { ports: { name: string }[] }).ports.map((p) => p.name);

  it('puts them so the lines no longer cross, on a software board', () => {
    const doc = crossed('software');
    const after = tidy(doc);
    expect(names(after)).toEqual(['B', 'A']);
    expect(tangle(after)).toBeLessThan(tangle(doc));
  });

  it('leaves them as they are on the back of the device, on a system board', () => {
    expect(names(tidy(crossed('system')))).toEqual(['A', 'B']);
  });
});

describe('lines on top of each other', () => {
  // The CDN's second output and the WAF's second input stand at one height, between them a narrow
  // gap; one line goes on from the first far down, the other comes up into the second.
  const board = () =>
    fromYaml(
      `kind: software
protocolLabels: false
devices:
  - { id: cdn, name: CDN, in: [IN:http], out: [動的:http, 静的:http], pos: [300, 0] }
  - { id: waf, name: WAF, in: [HTTPS:http, 管理:http], out: [OUT:http], pos: [560, 0] }
  - { id: admin, name: 管理画面, out: [HTTPS:http], pos: [0, 300] }
  - { id: s3, name: ストレージ, in: [HTTPS:http], pos: [1100, 600] }
cables:
  - { from: cdn.動的, to: waf.HTTPS, type: http }
  - { from: cdn.静的, to: s3.HTTPS, type: http }
  - { from: admin.HTTPS, to: waf.管理, type: http }
`,
      blank('top'),
    );
  /** Stretches where two lines without an end in common run within a pixel or two of each other. */
  const onTop = (doc: Doc): number => {
    const routes = routeEdges(doc);
    const ends = (id: string) => [routes.get(id)![0], routes.get(id)!.at(-1)!].map((p) => `${Math.round(p.x)},${Math.round(p.y)}`);
    const runs = doc.edges.flatMap((e) =>
      routes.get(e.id)!.slice(1).map((b, i) => ({ id: e.id, a: routes.get(e.id)![i], b })),
    );
    let n = 0;
    for (const [i, p] of runs.entries())
      for (const q of runs.slice(i + 1)) {
        if (p.id === q.id || ends(p.id).some((k) => ends(q.id).includes(k))) continue;
        const flat = (r: typeof p) => Math.abs(r.a.y - r.b.y) < 0.5;
        if (!flat(p) || !flat(q) || Math.abs(p.a.y - q.a.y) > 2) continue;
        const shared = Math.min(Math.max(p.a.x, p.b.x), Math.max(q.a.x, q.b.x)) - Math.max(Math.min(p.a.x, p.b.x), Math.min(q.a.x, q.b.x));
        if (shared > 4) n++;
      }
    return n;
  };

  it('are laid apart, a crossing being clearer than one line hiding another', () => {
    expect(onTop(tidy(board()))).toBe(0);
  });
});

describe('a line crossing another', () => {
  // A line from below merges into one across; a websocket line from beside crosses its way up.
  const board = () =>
    fromYaml(
      `kind: software
protocolLabels: false
devices:
  - { id: browser, name: ブラウザ, out: [HTTPS:http, WSS:websocket], pos: [0, 0] }
  - { id: app, name: アプリ, out: [HTTPS:http], pos: [0, 160] }
  - { id: cdn, name: CDN, in: [HTTPS:http], pos: [330, 0] }
  - { id: lb, name: LB, in: [WSS:websocket], pos: [700, 0] }
cables:
  - { id: page, from: browser.HTTPS, to: cdn.HTTPS, type: http }
  - { id: api, from: app.HTTPS, to: cdn.HTTPS, type: http }
  - { id: ws, from: browser.WSS, to: lb.WSS, type: websocket }
`,
      blank('detour'),
    );
  const length = (pts: { x: number; y: number }[]) => pts.slice(1).reduce((sum, p, i) => sum + Math.abs(p.x - pts[i].x) + Math.abs(p.y - pts[i].y), 0);

  it('keeps crossing it rather than go far out of its way round the boxes', () => {
    const before = length(routeEdges(board()).get('api')!);
    expect(length(routeEdges(tidy(board())).get('api')!)).toBeLessThanOrEqual(before + 80);
  });
});

describe('an area round a network and more', () => {
  // The cloud holds the edge and a network; the network's middle falls inside one of its own subnets.
  const board = () =>
    fromYaml(
      `kind: software
areas:
  - { name: クラウド, rect: [0, 0, 1000, 640] }
  - { name: エッジ, rect: [30, 80, 220, 200] }
  - { name: VPC, rect: [290, 50, 680, 560] }
  - { name: 公開, rect: [320, 100, 340, 470] }
  - { name: データ, rect: [690, 100, 250, 470] }
devices:
  - { id: cdn, name: CDN, area: エッジ, out: [OUT:http], pos: [60, 140] }
  - { id: lb, name: LB, area: 公開, in: [IN:http], out: [OUT:tcp], pos: [360, 160] }
  - { id: db, name: DB, area: データ, in: [IN:tcp], pos: [730, 160] }
cables:
  - { from: cdn.OUT, to: lb.IN, type: http }
  - { from: lb.OUT, to: db.IN, type: tcp }
`,
      blank('cloud'),
    );
  const holds = (o: Rect, f: Rect) => o.x <= f.x && o.y <= f.y && o.x + o.w >= f.x + f.w && o.y + o.h >= f.y + f.h;

  it('still holds the network after tidying', () => {
    const after = tidy(board());
    const frame = (name: string) => nodeRect(after.nodes.find((n) => n.type === 'frame' && n.text === name)!);
    expect(holds(frame('クラウド'), frame('VPC'))).toBe(true);
    expect(holds(frame('クラウド'), frame('エッジ'))).toBe(true);
    expect(holds(frame('VPC'), frame('公開'))).toBe(true);
  });
});

describe('bends a tidy laid', () => {
  const board = (tidied: boolean) =>
    fromYaml(
      `kind: software
devices:
  - { id: a, name: A, out: [OUT:http], pos: [0, 0] }
  - { id: b, name: B, in: [IN:http], pos: [400, 200] }
cables:
  - { id: l, from: a.OUT, to: b.IN, type: http, route: [[40, 37], [40, 500], [300, 500], [300, 237]]${tidied ? ', tidied: true' : ''} }
`,
      blank('laid'),
    );

  it('are laid afresh by the next tidy, while bends drawn by hand stay', () => {
    expect(tidy(board(true)).edges[0].route).toBeUndefined();
    expect(tidy(board(false)).edges[0].route).toEqual(board(false).edges[0].route);
  });

  it('are told apart in YAML', () => {
    expect(fromYaml(toYaml(board(true)), blank('laid')).edges[0].tidied).toBe(true);
    expect(fromYaml(toYaml(board(false)), blank('laid')).edges[0].tidied).toBeUndefined();
  });
});

describe('ports in the order the lines come in', () => {
  it('put a line coming over the top of the board above one coming straight in', () => {
    // The webhook's far end is well below, but a wall in the way sends it round over the top.
    const doc = fromYaml(
      `kind: software
devices:
  - { id: waf, name: WAF, out: [OUT:http], pos: [0, 100] }
  - { id: alb, name: ALB, in: [HTTPS:http, Webhook:http], pos: [300, 100] }
  - { id: wall, name: 壁, width: 700, in: [X:http], pos: [200, 180] }
  - { id: pay, name: 決済, out: [Webhook:http], pos: [700, 400] }
cables:
  - { from: waf.OUT, to: alb.HTTPS, type: http }
  - { from: pay.Webhook, to: alb.Webhook, type: http }
`,
      blank('approach'),
    );
    const names = (d: Doc) => (d.nodes.find((n) => n.id === 'alb') as { ports: { name: string }[] }).ports.map((p) => p.name);
    expect(names(tidy(doc))).toEqual(['Webhook', 'HTTPS']);
  });
});

describe('a line between boxes one above the other', () => {
  const doc = () =>
    fromYaml(
      `kind: software
devices:
  - { id: db, name: DB, out: [Copy:tcp], pos: [0, 0] }
  - { id: replica, name: Replica, in: [Copy:tcp], pos: [0, 200] }
cables:
  - { id: copy, from: db.Copy, to: replica.Copy, type: tcp }
`,
      blank('stacked'),
    );
  const bends = (d: Doc) => routeEdges(d).get('copy')!.length - 2;

  it('turns round in a U, its ports on one side, where ports may move', () => {
    const before = doc();
    // Out of the right of one and into the left of the other, it winds round in an S.
    expect(bends(before)).toBe(4);
    const after = tidy(before);
    expect(bends(after)).toBe(2);
    const sides = after.nodes.map((n) => (n.type === 'device' ? n.ports[0].side : null));
    expect(sides[0]).toBe(sides[1]);
  });
});

describe('boxes stacked in an area', () => {
  // The server on top talks to the store at the bottom, the one below to the store on top: their lines cross.
  const board = () =>
    fromYaml(
      `kind: software
areas:
  - { name: アプリ, rect: [0, 0, 260, 420] }
  - { name: データ, rect: [500, 0, 260, 420] }
devices:
  - { id: web, name: Web, area: アプリ, out: [Store:tcp], pos: [40, 60] }
  - { id: job, name: Job, area: アプリ, out: [Cache:tcp], pos: [40, 260] }
  - { id: cache, name: Cache, area: データ, in: [IN:tcp], pos: [540, 60] }
  - { id: store, name: Store, area: データ, in: [IN:tcp], pos: [540, 260] }
cables:
  - { id: s, from: web.Store, to: store.IN, type: tcp }
  - { id: c, from: job.Cache, to: cache.IN, type: tcp }
`,
      blank('stacked'),
    );
  const y = (d: Doc, id: string) => d.nodes.find((n) => n.id === id)!.y;

  it('trade places so their lines run straight across', () => {
    const before = board();
    const after = tidy(before);
    expect(tangle(after)).toBe(0);
    for (const id of ['s', 'c']) expect(routeEdges(after).get(id)!.length).toBe(2);
    // Each box keeps its area.
    for (const id of ['web', 'job', 'cache', 'store']) expect(frameOf(after, after.nodes.find((n) => n.id === id)!)!.text).toBe(frameOf(before, before.nodes.find((n) => n.id === id)!)!.text);
  });

  it('keep their order when a line on them is bent by hand', () => {
    const before = board();
    const routed = { ...before, edges: before.edges.map((e) => (e.id === 's' ? { ...e, route: routeEdges(before).get('s')!.slice(1, -1) } : e)) };
    const after = tidy(routed);
    expect(y(after, 'web')).toBeLessThan(y(after, 'job'));
    expect(y(after, 'cache')).toBeLessThan(y(after, 'store'));
  });
});

describe('an area between the two ends of a line', () => {
  // The app's line to the gateway runs level with the data area in between.
  const board = () =>
    fromYaml(
      `kind: software
areas:
  - { name: アプリ, rect: [0, 0, 260, 400] }
  - { name: データ, rect: [400, 100, 260, 260] }
  - { name: 出口, rect: [800, 100, 260, 260] }
devices:
  - { id: app, name: App, area: アプリ, out: [OUT:http], pos: [40, 180] }
  - { id: db, name: DB, area: データ, in: [IN:tcp], pos: [440, 280] }
  - { id: nat, name: NAT, area: 出口, in: [IN:http], pos: [840, 170] }
cables:
  - { id: out, from: app.OUT, to: nat.IN, type: http }
`,
      blank('aside'),
    );
  const through = (d: Doc) => {
    const f = nodeRect(d.nodes.find((n) => n.type === 'frame' && n.text === 'データ')!);
    const pts = routeEdges(d).get('out')!;
    let sum = 0;
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      if (Math.abs(a.y - b.y) < 0.5 && a.y > f.y && a.y < f.y + f.h) sum += Math.max(0, Math.min(Math.max(a.x, b.x), f.x + f.w) - Math.max(Math.min(a.x, b.x), f.x));
      if (Math.abs(a.x - b.x) < 0.5 && a.x > f.x && a.x < f.x + f.w) sum += Math.max(0, Math.min(Math.max(a.y, b.y), f.y + f.h) - Math.max(Math.min(a.y, b.y), f.y));
    }
    return sum;
  };

  it('goes round the area rather than through it', () => {
    expect(through(board())).toBe(0);
  });
});

describe('boxes nearly in line', () => {
  const stack = (rows: [string, number, number][], more = '') =>
    fromYaml(
      `kind: system
areas:
  - { name: 棚, rect: [0, 0, 300, 900] }
devices:
${rows.map(([id, x, y]) => `  - { id: ${id}, name: ${id}, area: 棚, in: [IN:lan], pos: [${x}, ${y}] }`).join('\n')}
${more}`,
      blank('stack'),
    );
  const box = (d: Doc, id: string) => nodeRect(d.nodes.find((n) => n.id === id)!);
  const gap = (d: Doc, upper: string, lower: string) => box(d, lower).y - (box(d, upper).y + box(d, upper).h);

  it('share an axis and the space between them', () => {
    const after = tidy(stack([['a', 60, 60], ['b', 71, 160], ['c', 52, 285], ['d', 60, 380]]));
    expect(new Set(['a', 'b', 'c', 'd'].map((id) => box(after, id).x)).size).toBe(1);
    const gaps = [gap(after, 'a', 'b'), gap(after, 'b', 'c'), gap(after, 'c', 'd')];
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  });

  it('keep a gap plainly wider than the rest: it sets one group off from another', () => {
    const doc = stack([['a', 60, 60], ['b', 60, 150], ['c', 60, 480], ['d', 60, 575]]);
    const after = tidy(doc);
    expect(gap(after, 'b', 'c')).toBeGreaterThan(gap(after, 'a', 'b') * 3);
  });

  it('are set apart when they touch or overlap', () => {
    const after = tidy(stack([['a', 60, 60], ['b', 60, 112], ['c', 60, 300]]));
    expect(gap(after, 'a', 'b')).toBeGreaterThanOrEqual(16);
    expect(gap(after, 'b', 'c')).toBeGreaterThanOrEqual(16);
  });

  it('line up with the column above them when they stand in no area', () => {
    const after = tidy(stack([['a', 60, 60], ['b', 60, 160]], "  - { id: out, name: 外, in: [IN:lan], pos: [74, 1000] }\n"));
    expect(box(after, 'out').x).toBe(box(after, 'a').x);
  });

  it('come out the same when tidied again, with no change to undo', () => {
    const settled = tidy(stack([['a', 60, 60], ['b', 71, 160], ['c', 52, 285], ['d', 60, 380]]));
    expect(tidy(settled)).toBe(settled);
    for (const seed of [3, 11]) {
      const once = tidy(nudged(system(), seed));
      expect(tidy(once)).toBe(once);
    }
  });
});

describe('a line a small step off straight', () => {
  it('runs straight, wherever the boxes at its ends stand in their columns', () => {
    const doc = fromYaml(
      `kind: system
devices:
  - { id: a1, name: A1, out: [OUT:lan], pos: [0, 0] }
  - { id: a2, name: A2, out: [OUT:lan], pos: [0, 120] }
  - { id: b1, name: B1, in: [IN:lan], pos: [400, 9] }
  - { id: b2, name: B2, in: [IN:lan], pos: [400, 106] }
cables:
  - { id: one, from: a1.OUT, to: b1.IN, type: lan }
  - { id: two, from: a2.OUT, to: b2.IN, type: lan }
`,
      blank('steps'),
    );
    const routes = routeEdges(tidy(doc));
    for (const id of ['one', 'two']) expect(routes.get(id)!.length).toBe(2);
  });
});

describe('a grid of notes', () => {
  it('keeps its columns when the gaps along one row are not all alike', () => {
    const at = [[0, 0], [180, 0], [380, 0], [0, 110], [180, 110], [380, 110]];
    const doc = fromYaml(`shapes:\n${at.map(([x, y], i) => `  - { id: s${i}, shape: rect, text: S${i}, pos: [${x}, ${y}], size: [140, 70] }`).join('\n')}\n`, blank('grid'));
    const after = tidy(doc);
    expect(after.nodes.map((n) => [n.x, n.y])).toEqual(at);
  });
});

describe('the drawing as a whole', () => {
  /** Areas side by side with three lines turning between them, one more down past an area below, and a banner over them. */
  const board = () =>
    fromYaml(
      `kind: system
areas:
  - { name: 裏, rect: [0, 0, 700, 400] }
  - { name: 表, rect: [760, 0, 320, 470] }
  - { name: 回線, rect: [360, 460, 320, 160] }
devices:
  - { id: rt, name: RT, area: 裏, out: [A:lan, B:lan], pos: [40, 60] }
  - { id: low, name: LOW, area: 裏, in: [IN:lan], pos: [40, 250] }
  - { id: pc, name: PC, area: 裏, in: [IN:lan], out: [O1:video, O2:video, O3:video], pos: [400, 60] }
  - { id: m1, name: M1, area: 表, in: [IN:video], pos: [800, 90] }
  - { id: m2, name: M2, area: 表, in: [IN:video], pos: [800, 210] }
  - { id: m3, name: M3, area: 表, in: [IN:video], pos: [800, 330] }
  - { id: net, name: NET, area: 回線, in: [IN:lan], pos: [400, 520] }
cables:
  - { id: in, from: rt.A, to: pc.IN, type: lan }
  - { id: v1, from: pc.O1, to: m1.IN, type: video }
  - { id: v2, from: pc.O2, to: m2.IN, type: video, route: [[705, 0], [705, 0]] }
  - { id: v3, from: pc.O3, to: m3.IN, type: video, route: [[698, 0], [698, 0]] }
  - { id: wan, from: rt.B, to: net.IN, type: lan, route: [[355, 0], [355, 0]] }
shapes:
  - { id: bar, shape: rect, text: 見出し, pos: [12, -80], size: [1010, 40] }
  - { id: foot, shape: rect, text: 補足, pos: [40, 700], size: [140, 60] }
`,
      blank('whole'),
    );
  const frames = (d: Doc) => d.nodes.filter((n) => n.type === 'frame');
  const named = (d: Doc, name: string) => nodeRect(frames(d).find((n) => n.text === name)!);
  /** How near a line's stretches down come to the side of an area they run along. */
  const berth = (d: Doc) =>
    Math.min(
      ...[...routeEdges(d).values()].flatMap((pts) =>
        pts.slice(1).flatMap((p, i) => {
          const q = pts[i];
          if (Math.abs(p.x - q.x) > 0.5) return [];
          return frames(d).map(nodeRect).filter((r) => Math.min(Math.max(p.y, q.y), r.y + r.h) - Math.max(Math.min(p.y, q.y), r.y) > 1).flatMap((r) => [Math.abs(r.x - p.x), Math.abs(r.x + r.w - p.x)]);
        }),
      ),
    );

  it('keeps lines off the borders of areas, those with bends of their own too', () => {
    const doc = board();
    expect(berth(doc)).toBeLessThan(10);
    const after = tidy(doc);
    expect(berth(after)).toBeGreaterThanOrEqual(15);
    // Moved aside, not laid another way.
    for (const id of ['v2', 'v3', 'wan']) expect(routeEdges(after).get(id)!.length).toBe(4);
  });

  it('has areas share edges, and the banner over them start and end where they do', () => {
    const after = tidy(board());
    const [back, front, line] = ['裏', '表', '回線'].map((name) => named(after, name));
    expect(back.y + back.h).toBeCloseTo(front.y + front.h, 0);
    expect(line.x + line.w).toBeCloseTo(back.x + back.w, 0);
    expect(line.y - (back.y + back.h)).toBeGreaterThanOrEqual(40);
    const bar = nodeRect(after.nodes.find((n) => n.id === 'bar')!);
    expect(bar.x).toBeCloseTo(back.x, 0);
    expect(bar.x + bar.w).toBeCloseTo(front.x + front.w, 0);
  });

  it('is settled at one press', () => {
    const after = tidy(board());
    expect(tidy(after)).toBe(after);
  });

  it('leaves a note clear below the areas where it is, however the areas over it move', () => {
    const after = tidy(board());
    expect(after.nodes.find((n) => n.id === 'foot')).toMatchObject({ y: 700 });
  });
});
