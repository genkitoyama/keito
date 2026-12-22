import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Doc } from '../src/model/types';
import type { BoardInfo } from '../src/platform/storage';
import { blank } from './helpers';
import { stubPage, versionedDisk } from './page';

let page: ReturnType<typeof stubPage>;
beforeAll(() => void (page = stubPage()));
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('going to another tab and back', () => {
  it('keeps the board’s undo steps and where it was looked at', async () => {
    const { boot, useStore } = await import('../src/model/store');
    const { backend, box } = versionedDisk([{ ...blank('aaa'), meta: { title: 'A', project: 'P' } }, { ...blank('bbb'), meta: { title: 'B', project: 'P' } }]);
    page.storage.set('keito:current', 'aaa');
    await boot(backend);
    const s = () => useStore.getState();
    s().mutate((d) => ({ ...d, meta: { ...d.meta, title: 'A2' } }));
    s().setView({ x: 12, y: 34, k: 2 });
    s().openBoard('bbb');
    await vi.advanceTimersByTimeAsync(10);
    expect(s().doc.id).toBe('bbb');
    expect(s().past).toHaveLength(0);
    s().openBoard('aaa');
    await vi.advanceTimersByTimeAsync(10);
    expect(s().doc.meta.title).toBe('A2');
    expect(s().view).toEqual({ x: 12, y: 34, k: 2 });
    s().undo();
    expect(s().doc.meta.title).toBe('A');

    // Changed elsewhere meanwhile: the old steps no longer apply, and start afresh.
    s().openBoard('bbb');
    await vi.advanceTimersByTimeAsync(10);
    const a = box.kept.get('aaa')!;
    box.kept.set('aaa', { ...a, doc: { ...a.doc, meta: { ...a.doc.meta, title: 'A from the command line' } }, serial: a.serial + 1 });
    s().openBoard('aaa');
    await vi.advanceTimersByTimeAsync(10);
    expect(s().doc.meta.title).toBe('A from the command line');
    expect(s().past).toHaveLength(0);
  });

  it('keeps the board’s undo steps when it was left for a part of another board (the shared panel)', async () => {
    const { boot, useStore } = await import('../src/model/store');
    const part = { id: 'n1', type: 'text' as const, x: 0, y: 0, w: 10, h: 10, text: 'shared' };
    const { backend } = versionedDisk([{ ...blank('aaa'), meta: { title: 'A', project: 'P' } }, { ...blank('bbb'), meta: { title: 'B', project: 'P' }, nodes: [part] }]);
    page.storage.set('keito:current', 'aaa');
    await boot(backend);
    const s = () => useStore.getState();
    s().mutate((d) => ({ ...d, meta: { ...d.meta, title: 'A2' } }));
    s().openAt('bbb', 'n1');
    await vi.advanceTimersByTimeAsync(10);
    expect(s().doc.id).toBe('bbb');
    s().openBoard('aaa');
    await vi.advanceTimersByTimeAsync(10);
    s().undo();
    expect(s().doc.meta.title).toBe('A');
  });
});

describe('the next and the previous tab (⌘⇧] / ⌘⇧[)', () => {
  const boards: BoardInfo[] = [
    { id: 'seq', title: 'A', updated: 0, project: 'P', kind: 'sequence' },
    { id: 'c', title: 'C', updated: 0, project: 'P' },
    { id: 'b', title: 'B', updated: 0, project: 'P', kind: 'system' },
    { id: 'free', title: 'Z', updated: 0, project: 'P', kind: 'free' },
    { id: 'other', title: 'O', updated: 0, project: 'Q' },
  ];
  const open = (id: string): Doc => {
    const b = boards.find((x) => x.id === id)!;
    return { ...blank(id), kind: b.kind, meta: { title: b.title, project: b.project ?? '' } };
  };

  it('goes along the tabs as they are shown, and round from either end', async () => {
    const { boardBeside } = await import('../src/ui/BoardTabs');
    // The tabs: B, C (system), A (sequence), Z (free).
    expect(boardBeside(open('b'), boards, 1)).toBe('c');
    expect(boardBeside(open('c'), boards, 1)).toBe('seq');
    expect(boardBeside(open('free'), boards, 1)).toBe('b');
    expect(boardBeside(open('b'), boards, -1)).toBe('free');
  });

  it('goes along the tabs in the order the user has put them', async () => {
    const { boardBeside } = await import('../src/ui/BoardTabs');
    const order = ['free', 'c', 'seq', 'b'];
    expect(boardBeside(open('free'), boards, 1, undefined, order)).toBe('c');
    expect(boardBeside(open('b'), boards, 1, undefined, order)).toBe('free');
  });

  it('goes nowhere from a board alone in its project, or in none', async () => {
    const { boardBeside } = await import('../src/ui/BoardTabs');
    expect(boardBeside(open('other'), boards, 1)).toBeUndefined();
    expect(boardBeside({ ...blank('x'), meta: { title: 'X', project: '' } }, boards, -1)).toBeUndefined();
  });
});

describe('the order of the tabs', () => {
  const list = [
    { id: 'seq', title: 'A', kind: 'sequence' as const },
    { id: 'c', title: 'C' },
    { id: 'b', title: 'B' },
  ];
  const ids = (l: { id: string }[]) => l.map((b) => b.id);

  it('is by kind and title until the user drags one, boards made since then coming last', async () => {
    const { tabOrder } = await import('../src/ui/BoardTabs');
    expect(ids(tabOrder(list))).toEqual(['b', 'c', 'seq']);
    expect(ids(tabOrder(list, ['seq', 'c', 'b']))).toEqual(['seq', 'c', 'b']);
    expect(ids(tabOrder(list, ['gone', 'seq']))).toEqual(['seq', 'b', 'c']);
  });

  it('is kept in the storage, in the order last given, beside that of other projects', async () => {
    const { boot, useStore } = await import('../src/model/store');
    const { backend } = versionedDisk([{ ...blank('aaa'), meta: { title: 'A', project: 'P' } }]);
    let kept = ['x', 'y'];
    backend.loadTabOrder = async () => kept;
    backend.saveTabOrder = async (order) => void (kept = order);
    page.storage.set('keito:current', 'aaa');
    await boot(backend);
    expect(useStore.getState().tabOrder).toEqual(['x', 'y']);
    kept = ['y', 'x', 'z']; // another window's, meanwhile
    useStore.getState().setTabOrder(['bbb', 'aaa']);
    useStore.getState().setTabOrder(['aaa', 'bbb']);
    expect(useStore.getState().tabOrder).toEqual(['x', 'y', 'aaa', 'bbb']);
    await vi.advanceTimersByTimeAsync(10);
    expect(kept).toEqual(['y', 'x', 'z', 'aaa', 'bbb']);
  });

  it('goes back to what is stored when it cannot be written', async () => {
    const { boot, useStore } = await import('../src/model/store');
    const { backend } = versionedDisk([{ ...blank('aaa'), meta: { title: 'A', project: 'P' } }]);
    backend.loadTabOrder = async () => ['aaa', 'bbb'];
    backend.saveTabOrder = async () => Promise.reject(new Error('full'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await boot(backend);
    useStore.getState().setTabOrder(['bbb', 'aaa']);
    await vi.advanceTimersByTimeAsync(10);
    expect(useStore.getState().tabOrder).toEqual(['aaa', 'bbb']);
    vi.restoreAllMocks();
  });
});

describe('a name typed in a tab', () => {
  it('is the board’s title, as one undo step; an empty one, or another board’s, changes nothing', async () => {
    const { boot, useStore } = await import('../src/model/store');
    const { renameOpenBoard } = await import('../src/ui/BoardTabs');
    const { backend, box } = versionedDisk([{ ...blank('ttt'), meta: { title: 'A', project: 'P' } }]);
    page.storage.set('keito:current', 'ttt');
    await boot(backend);
    const s = () => useStore.getState();
    renameOpenBoard('ttt', '  ');
    renameOpenBoard('ttt', 'A');
    renameOpenBoard('other', 'B');
    expect(s().past).toHaveLength(0);
    renameOpenBoard('ttt', ' 配線図 ');
    expect(s().doc.meta.title).toBe('配線図');
    expect(s().past).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(box.kept.get('ttt')!.doc.meta.title).toBe('配線図');
    s().undo();
    expect(s().doc.meta.title).toBe('A');
  });
});
