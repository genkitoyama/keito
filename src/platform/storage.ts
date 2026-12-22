import type { Doc, UserPreset } from '../model/types';
import { boardKind, readBoard, readSerial } from '../model/load';
import { upgradePreset } from '../model/video';

/**
 * Persistence boundary. Boards live in a folder on disk when the keito server
 * is running (`npm run dev` / `npm run preview`): one folder per board holding
 * board.json and its pictures. Without the server — a static build, or
 * `?local` in the URL — everything stays in this browser's localStorage. A
 * Tauri build only needs to supply another Backend.
 */
export interface BoardInfo {
  id: string;
  title: string;
  updated: number;
  /** The project (案件名) it belongs to, and what kind of board it is (unset: a system board). */
  project?: string;
  kind?: Doc['kind'];
}

/** A deleted board that can still be put back. */
export interface TrashedBoard {
  /** What names it in the trash (it may lie there more than once). */
  key: string;
  id: string;
  title: string;
  project?: string;
  kind?: Doc['kind'];
  /** When it was deleted (ms). */
  deleted: number;
}

/** A board written elsewhere: which, at which version, and by which page (when it was one). */
export interface BoardNews {
  id?: string;
  serial?: number;
  writer?: string;
}

export interface Backend {
  /** Where boards are kept: in files on this machine, or in this browser. */
  mode: 'server' | 'local';
  /** Whether pictures are kept apart from the board, in its folder (else inside the board). */
  assets: boolean;
  /** Hear of boards written elsewhere (the command line, another window); returns how to stop. */
  watch?(news: (n: BoardNews) => void): () => void;
  /** Where a picture of a board is shown from (an `asset:` source made into a URL the page can load). */
  assetUrl(boardId: string, src: string): string;
  /** Whether a board can still be written as the page closes, without asking the user to wait. */
  fitsExitSave(doc: Doc): boolean;
  /** Write a board as the page closes: no answer is waited for. */
  exitSave(doc: Doc): void;
  list(): Promise<BoardInfo[]>;
  load(id: string): Promise<Doc | null>;
  /**
   * Store a board. On disk the write is checked against the version the board was read at, and
   * a board changed elsewhere meanwhile throws Conflict unless `force` says to overwrite it.
   */
  save(doc: Doc, force?: boolean): Promise<void>;
  /** The version of a board as last read or written here (on disk only). */
  serialOf?(id: string): number | undefined;
  /** Deleting sets the board aside: it can be put back until the trash is emptied by hand. */
  remove(id: string): Promise<void>;
  /** Deleted boards, the most recently deleted first. */
  trash(): Promise<TrashedBoard[]>;
  /** Put a deleted board back; resolves to its id. Throws, in words for the user, when it cannot. */
  restore(key: string): Promise<string>;
  /** Store a picture for a board; resolves to the `src` to keep on the node. */
  putAsset(boardId: string, dataUrl: string): Promise<string>;
  /** Keep / fetch / drop the board as it stood at a recorded revision. */
  saveRevision(boardId: string, id: string, doc: Doc): Promise<void>;
  loadRevision(boardId: string, id: string): Promise<Doc | null>;
  removeRevision(boardId: string, id: string): Promise<void>;
  /** The user's own device presets, shared by all boards. */
  loadPresets(): Promise<UserPreset[]>;
  savePresets(list: UserPreset[]): Promise<void>;
  /** The order the user has put the tabs in: board ids, of every project in one list (see tabOrder). */
  loadTabOrder(): Promise<string[]>;
  saveTabOrder(ids: string[]): Promise<void>;
}

/** A stored tab order, whatever the file or the browser held. */
export const readTabOrder = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** A board on disk was written by someone else (the command line, another tab) since it was read. */
export class Conflict extends Error {
  constructor(readonly serial: number) {
    super('ボードはほかの場所で更新されています');
  }
}

/** A board on disk was deleted elsewhere since it was read: a write would bring it back. */
export class Gone extends Error {
  constructor() {
    super('ボードはほかの場所で削除されています');
  }
}

const INDEX = 'keito:boards';
const key = (id: string): string => `keito:board:${id}`;
/** A deleted board in this browser: keito:trash:<id>:<when deleted>, holding the board as it was. */
const TRASH = 'keito:trash:';
/** How many deleted boards this browser keeps (its storage is small); the oldest go first. */
const TRASH_KEEP = 20;
const API = '/api/boards';

const clean = readBoard;

function localList(): BoardInfo[] {
  try {
    const v = JSON.parse(localStorage.getItem(INDEX) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function localLoad(id: string): Doc | null {
  try {
    return clean(JSON.parse(localStorage.getItem(key(id)) ?? 'null'));
  } catch {
    return null;
  }
}

/** Deleted boards kept in this browser, the most recently deleted first. */
function localTrash(): TrashedBoard[] {
  return Object.keys(localStorage)
    .flatMap((k): TrashedBoard[] => {
      const m = k.startsWith(TRASH) ? /^(.+):(\d+)$/.exec(k.slice(TRASH.length)) : null;
      if (!m) return [];
      try {
        const doc = JSON.parse(localStorage.getItem(k) ?? 'null');
        return [{ key: k, id: m[1], title: doc?.meta?.title || '無題のボード', project: doc?.meta?.project || undefined, kind: boardKind(doc?.kind), deleted: Number(m[2]) }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.deleted - a.deleted);
}

/** How many of a board's latest unnamed states are spared when room has to be made. */
const SPARED = 3;

/**
 * Make room in this browser's storage, a little at a time, least missed first: the history of
 * deleted boards, then the oldest unnamed states of every board (each board keeps its latest few,
 * and its named ones), then the oldest deleted boards. False once there is nothing left to let go.
 */
function freeRoom(): boolean {
  const revs = Object.keys(localStorage).filter((k) => k.startsWith('keito:rev:'));
  const live = new Set(localList().map((b) => b.id));
  // States of boards that are only in the trash.
  const orphan = revs.find((k) => !live.has(k.slice('keito:rev:'.length).split(':')[0]));
  if (orphan) {
    localStorage.removeItem(orphan);
    return true;
  }
  // The oldest unnamed state of any board, beyond its latest few; its entry leaves the board's list too.
  let oldest: { board: Doc; id: string; at: string } | null = null;
  for (const b of localList()) {
    const doc = localLoad(b.id);
    const auto = (doc?.revisions ?? []).filter((r) => !r.name).sort((x, y) => (x.at ?? '').localeCompare(y.at ?? ''));
    const r = auto.length > SPARED ? auto[0] : null;
    if (doc && r && (!oldest || (r.at ?? '') < oldest.at)) oldest = { board: doc, id: r.id, at: r.at ?? '' };
  }
  if (oldest) {
    localStorage.removeItem(`keito:rev:${oldest.board.id}:${oldest.id}`);
    const { board, id } = oldest;
    localStorage.setItem(key(board.id), JSON.stringify({ ...board, revisions: (board.revisions ?? []).filter((r) => r.id !== id) }));
    return true;
  }
  const trashed = localTrash().at(-1);
  if (trashed) {
    localStorage.removeItem(trashed.key);
    return true;
  }
  return false;
}

/** Write to this browser's storage, making room as needed; throws only when nothing more can go. */
function setRoomy(k: string, value: string): void {
  for (;;) {
    try {
      return localStorage.setItem(k, value);
    } catch (e) {
      if (!(e instanceof DOMException) || !/quota/i.test(e.name + e.message) || !freeRoom()) throw e;
    }
  }
}

/** Boards kept in this browser — the fallback store, and what gets migrated to disk. */
export const localBoards = (): Doc[] => localList().map((b) => localLoad(b.id)).filter((d): d is Doc => !!d);

export const local: Backend = {
  mode: 'local',
  assets: false,
  assetUrl: (_boardId, src) => src,
  // Browser storage is written on the spot.
  fitsExitSave: () => true,
  exitSave: (doc) => void local.save(doc),
  // Boards listed before projects and kinds were noted in the index get them from the board itself.
  list: async () =>
    localList().map((b) => {
      if (b.project !== undefined || b.kind !== undefined) return { ...b, kind: boardKind(b.kind) };
      const doc = localLoad(b.id);
      return doc ? { ...b, project: doc.meta.project || undefined, kind: doc.kind } : b;
    }),
  load: async (id) => localLoad(id),
  // localStorage holds roughly 5 MB per site: history and deleted boards make way for the board
  // itself (see freeRoom); it throws only when the board alone does not fit.
  save: async (doc) => {
    setRoomy(key(doc.id), JSON.stringify(doc));
    // States let go to make room leave the board's list too.
    const gone = (doc.revisions ?? []).filter((r) => !r.name && localStorage.getItem(`keito:rev:${doc.id}:${r.id}`) === null);
    if (gone.length) localStorage.setItem(key(doc.id), JSON.stringify({ ...doc, revisions: doc.revisions!.filter((r) => !gone.includes(r)) }));
    const info: BoardInfo = { id: doc.id, title: doc.meta.title, updated: Date.now(), project: doc.meta.project || undefined, kind: doc.kind };
    setRoomy(INDEX, JSON.stringify([info, ...localList().filter((b) => b.id !== doc.id)]));
  },
  remove: async (id) => {
    const kept = localStorage.getItem(key(id));
    localStorage.removeItem(key(id));
    localStorage.setItem(INDEX, JSON.stringify(localList().filter((b) => b.id !== id)));
    if (!kept) return;
    try {
      localStorage.setItem(`${TRASH}${id}:${Date.now()}`, kept);
    } catch {
      // No room left even for that: the board is gone, as deleting it used to do.
    }
    // The oldest deleted boards make room, with their history unless the board is back in use.
    for (const t of localTrash().slice(TRASH_KEEP)) {
      localStorage.removeItem(t.key);
      if (localStorage.getItem(key(t.id)) || localTrash().some((x) => x.id === t.id)) continue;
      for (const k of Object.keys(localStorage)) if (k.startsWith(`keito:rev:${t.id}:`)) localStorage.removeItem(k);
    }
  },
  trash: async () => localTrash(),
  restore: async (k) => {
    const doc = localStorage.getItem(k);
    const board = k.startsWith(TRASH) && doc ? clean(JSON.parse(doc)) : null;
    if (!board) throw new Error('削除したボードが見つかりません');
    if (localStorage.getItem(key(board.id))) throw new Error('同じボードがすでにあります');
    await local.save(board);
    localStorage.removeItem(k);
    return board.id;
  },
  putAsset: async (_boardId, dataUrl) => dataUrl,
  // A state of the board is kept only while there is room to spare: it never makes way for itself
  // by letting go of others, and a failed one is left out of the history (see snapshot).
  saveRevision: async (boardId, id, doc) => localStorage.setItem(`keito:rev:${boardId}:${id}`, JSON.stringify(doc)),
  loadRevision: async (boardId, id) => {
    try {
      return clean(JSON.parse(localStorage.getItem(`keito:rev:${boardId}:${id}`) ?? 'null'));
    } catch {
      return null;
    }
  },
  removeRevision: async (boardId, id) => localStorage.removeItem(`keito:rev:${boardId}:${id}`),
  loadPresets: async () => {
    try {
      const v = JSON.parse(localStorage.getItem('keito:presets') ?? '[]');
      return Array.isArray(v) ? v.map(upgradePreset) : [];
    } catch {
      return [];
    }
  },
  savePresets: async (list) => localStorage.setItem('keito:presets', JSON.stringify(list)),
  loadTabOrder: async () => {
    try {
      return readTabOrder(JSON.parse(localStorage.getItem('keito:tab-order') ?? '[]'));
    } catch {
      return [];
    }
  },
  saveTabOrder: async (ids) => localStorage.setItem('keito:tab-order', JSON.stringify(ids)),
};

/**
 * A picture as a board's folder keeps it: its bytes, and a name made from their hash, so the same
 * picture is stored once and its URL never changes. Null for what is not a picture kept that way.
 */
export async function assetOf(dataUrl: string): Promise<{ blob: Blob; name: string } | null> {
  const blob = await (await fetch(dataUrl)).blob();
  const ext = EXT[blob.type.split(';')[0]];
  if (!ext) return null;
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return { blob, name: `${[...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('')}.${ext}` };
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' };

async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(`保存サーバーがエラーを返しました (${res.status})`);
  return res;
}

// The version of each board on disk as this page last read or wrote it.
const serials = new Map<string, number>();

/** This page, as the writer of the boards it saves: news of its own writes is not news to it. */
export const WRITER = Math.random().toString(36).slice(2, 12);

const server: Backend = {
  mode: 'server',
  assets: true,
  watch(news) {
    if (typeof EventSource === 'undefined') return () => {};
    const events = new EventSource('/api/events');
    events.onmessage = (m) => {
      try {
        news(JSON.parse(m.data));
      } catch {
        // Not news.
      }
    };
    return () => events.close();
  },
  assetUrl: (boardId, src) => (src.startsWith('asset:') ? `${API}/${boardId}/assets/${src.slice(6)}` : src),
  fitsExitSave: (doc) => bytes(JSON.stringify(doc)) <= KEEPALIVE_LIMIT,
  exitSave(doc) {
    // keepalive lets the request outlive the page; made on the version this page read, so never
    // over a change made elsewhere meanwhile.
    const body = JSON.stringify(doc);
    if (bytes(body) > KEEPALIVE_LIMIT) return;
    const serial = serials.get(doc.id);
    const headers = { 'Content-Type': 'application/json', 'X-Keito-Writer': WRITER, 'If-Match': serial === undefined ? '*' : String(serial) };
    void fetch(`${API}/${doc.id}`, { method: 'PUT', keepalive: true, headers, body }).catch(() => {});
  },
  list: async () => ((await (await ok(await fetch(API))).json()) as BoardInfo[]).map((b) => ({ ...b, kind: boardKind(b.kind) })),
  load: async (id) => {
    const res = await fetch(`${API}/${id}`);
    if (res.status === 404) return null;
    const raw = await (await ok(res)).json();
    serials.set(id, readSerial(raw?.serial));
    return clean(raw);
  },
  save: async (doc, force) => {
    const known = serials.get(doc.id);
    const res = await fetch(`${API}/${doc.id}`, {
      method: 'PUT',
      // Written on the version read; a board never read here (just made) has nothing to check.
      headers: { 'Content-Type': 'application/json', 'X-Keito-Writer': WRITER, ...(force || known === undefined ? { 'If-Match': '*' } : { 'If-Match': String(known) }) },
      body: JSON.stringify(doc),
    });
    if (res.status === 409) throw new Conflict(readSerial((await res.json()).serial));
    if (res.status === 410) throw new Gone();
    const done = await (await ok(res)).json();
    if (typeof done?.serial === 'number') serials.set(doc.id, done.serial);
  },
  serialOf: (id) => serials.get(id),
  remove: async (id) => {
    await ok(await fetch(`${API}/${id}`, { method: 'DELETE' }));
  },
  trash: async () => ((await (await ok(await fetch('/api/trash'))).json()) as TrashedBoard[]).map((t) => ({ ...t, kind: boardKind(t.kind) })),
  restore: async (k) => {
    const res = await fetch(`/api/trash/${encodeURIComponent(k)}`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `戻せませんでした (${res.status})`);
    return String(body.id);
  },
  putAsset: async (boardId, dataUrl) => {
    const picture = await assetOf(dataUrl);
    if (!picture) return dataUrl;
    await ok(await fetch(`${API}/${boardId}/assets/${picture.name}`, { method: 'PUT', body: picture.blob }));
    return `asset:${picture.name}`;
  },
  saveRevision: async (boardId, id, doc) => {
    await ok(await fetch(`${API}/${boardId}/revisions/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc) }));
  },
  loadRevision: async (boardId, id) => {
    const res = await fetch(`${API}/${boardId}/revisions/${id}`);
    return res.status === 404 ? null : clean(await (await ok(res)).json());
  },
  removeRevision: async (boardId, id) => {
    await ok(await fetch(`${API}/${boardId}/revisions/${id}`, { method: 'DELETE' }));
  },
  loadPresets: async () => {
    const v = await (await ok(await fetch('/api/presets'))).json();
    return Array.isArray(v) ? v.map(upgradePreset) : [];
  },
  savePresets: async (list) => {
    await ok(await fetch('/api/presets', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(list) }));
  },
  loadTabOrder: async () => readTabOrder(await (await ok(await fetch('/api/tab-order'))).json()),
  saveTabOrder: async (ids) => {
    await ok(await fetch('/api/tab-order', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ids) }));
  },
};

/** The store in use, once connected: pictures are shown through it. */
let current: Backend | null = null;

/** The size of a request body as sent (UTF-8: a Japanese character takes three bytes). */
const bytes = (s: string): number => new TextEncoder().encode(s).length;
/** Browsers drop a keepalive request whose body is over 64KB. */
const KEEPALIVE_LIMIT = 60_000;

/**
 * Use the store handed in (the desktop app's), else the on-disk store when the keito server
 * answers, else the browser's own.
 */
export async function connect(given?: Backend): Promise<Backend> {
  current = given ?? (await reach());
  return current;
}

async function reach(): Promise<Backend> {
  if (new URLSearchParams(location.search).has('local')) return local;
  try {
    const res = await fetch(API);
    if (res.ok && Array.isArray(await res.json())) return server;
  } catch {
    // No server (static build / file://): fall through.
  }
  return local;
}

/** URL a picture is displayed from. `asset:` sources live in the board's folder. */
export const assetUrl = (boardId: string | undefined, src: string): string =>
  src.startsWith('asset:') && boardId && current ? current.assetUrl(boardId, src) : src;

/** Move embedded pictures (data URLs) out of the board into its asset folder. */
export async function externalize(doc: Doc, backend: Backend): Promise<Doc> {
  if (!backend.assets || !doc.nodes.some((n) => n.type === 'image' && n.src.startsWith('data:'))) return doc;
  // Assets hang off the board's folder, which exists once the board has been saved.
  await backend.save(doc);
  const nodes = await Promise.all(doc.nodes.map(async (n) => (n.type === 'image' && n.src.startsWith('data:') ? { ...n, src: await backend.putAsset(doc.id, n.src) } : n)));
  return { ...doc, nodes };
}

const toDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('ファイルを読めませんでした'));
    r.readAsDataURL(blob);
  });

/** The opposite: pull pictures back into the board so an export or a saved file stands alone. */
export async function inlineImages(doc: Doc): Promise<Doc> {
  if (!doc.nodes.some((n) => n.type === 'image' && n.src.startsWith('asset:'))) return doc;
  const nodes = await Promise.all(
    doc.nodes.map(async (n) => {
      if (n.type !== 'image' || !n.src.startsWith('asset:')) return n;
      try {
        return { ...n, src: await toDataUrl(await (await ok(await fetch(assetUrl(doc.id, n.src)))).blob()) };
      } catch {
        return n;
      }
    }),
  );
  return { ...doc, nodes };
}

export { safeName } from '../model/names';

export interface LoadedImage {
  src: string;
  w: number;
  h: number;
  name: string;
}

const MAX_SIDE = 2400;
export const isImageFile = (f: File): boolean => f.type.startsWith('image/') || /\.(svg|png|jpe?g|gif|webp)$/i.test(f.name);

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('画像を読み込めませんでした'));
    img.src = src;
  });
}

/** Read a picture as a data URL. SVG stays vector; very large rasters are scaled down. */
export async function readImageFile(file: File): Promise<LoadedImage> {
  const svg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  let src = svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(await file.text())}` : await toDataUrl(file);
  const img = await loadImage(src);
  let w = img.naturalWidth || 300;
  let h = img.naturalHeight || 300;
  if (!svg && Math.max(w, h) > MAX_SIDE) {
    const k = MAX_SIDE / Math.max(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * k);
    canvas.height = Math.round(h * k);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    src = canvas.toDataURL('image/webp', 0.92);
    w = canvas.width;
    h = canvas.height;
  }
  return { src, w, h, name: file.name.replace(/\.[^.]+$/, '') };
}

// The in-app AI panel is gone: an API key it kept in this browser is not left lying there.
try {
  localStorage.removeItem('keito:setting:anthropicKey');
} catch {
  // No browser storage (the command line, tests): nothing was kept.
}
