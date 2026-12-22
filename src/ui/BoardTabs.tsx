import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { KINDS, KIND_ORDER } from '../model/kinds';
import { useStore } from '../model/store';
import type { Doc } from '../model/types';
import type { BoardInfo } from '../platform/storage';
import { openBoards } from './Boards';
import { composing } from './keys';

const rank = (kind: Doc['kind']): number => KIND_ORDER.indexOf(kind ?? 'system');

/**
 * Boards of one project in the order of their tabs: those the user has put in order (`order`, by
 * dragging), then the others by kind (system, software, sequence, free) and title.
 */
export function tabOrder<T extends { id: string; kind?: Doc['kind']; title: string }>(list: T[], order: string[] = []): T[] {
  const at = new Map(order.map((id, i) => [id, i]));
  const place = (b: T): number => at.get(b.id) ?? order.length;
  return [...list].sort((a, b) => place(a) - place(b) || rank(a.kind) - rank(b.kind) || a.title.localeCompare(b.title, 'ja', { numeric: true }));
}

/** The open board's project as tabs (the open board as it is now, its title or kind just edited included). */
function projectTabs(doc: Doc, boards: BoardInfo[], order: string[]): BoardInfo[] {
  const project = doc.meta.project?.trim();
  const here: BoardInfo = { id: doc.id, title: doc.meta.title, updated: Date.now(), project: doc.meta.project || undefined, kind: doc.kind };
  if (!project) return [here];
  return tabOrder([here, ...boards.filter((b) => b.id !== doc.id && (b.project ?? '').trim() === project)], order);
}

/** projectTabs for the store's open board, re-rendered as it, the boards or their order change. */
export function useProjectTabs(): BoardInfo[] {
  const doc = useStore((s) => s.doc);
  const boards = useStore((s) => s.boards);
  const order = useStore((s) => s.tabOrder);
  return projectTabs(doc, boards, order);
}

/**
 * The id of the tab `step` tabs away (−1: back) from the tab `from`, or from the open board's tab when
 * `from` is not one of them; past either end, it wraps round. Undefined when the open board's project
 * has only one tab.
 */
export function boardBeside(doc: Doc, boards: BoardInfo[], step: 1 | -1, from?: string, order: string[] = []): string | undefined {
  const tabs = projectTabs(doc, boards, order);
  if (tabs.length < 2) return undefined;
  const at = tabs.findIndex((b) => b.id === from);
  const here = at >= 0 ? at : tabs.findIndex((b) => b.id === doc.id);
  return tabs[(here + step + tabs.length) % tabs.length].id;
}

/** Give the board on screen the title typed in its tab, as one undo step; an empty one changes nothing. */
export function renameOpenBoard(id: string, title: string): void {
  const { doc, mutate } = useStore.getState();
  const name = title.trim();
  if (doc.id !== id || !name || name === doc.meta.title) return;
  mutate((d) => ({ ...d, meta: { ...d.meta, title: name } }));
}

/** The title of a tab being typed: taken on Enter or when the field is left, put back on Escape. */
function TabName({ id, title, done }: { id: string; title: string; done: () => void }) {
  const dropped = useRef(false);
  // Whether a press is under way, the one that takes the focus from here among them.
  const pressed = useRef(false);
  useEffect(() => {
    const down = () => void (pressed.current = true);
    const up = () => void (pressed.current = false);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, []);
  /**
   * Take the name. The tabs then change width (and place), so when a press took the focus away it
   * waits for the press to end: another tab or ＋ would otherwise move from under the pointer, and
   * its click be lost. Taken before that click does its work, or after a release without one.
   */
  const take = (name: string) => {
    let taken = false;
    const now = () => {
      if (taken) return;
      taken = true;
      window.removeEventListener('click', now, true);
      window.removeEventListener('pointerup', soon, true);
      window.removeEventListener('pointercancel', soon, true);
      renameOpenBoard(id, name);
      done();
    };
    const soon = () => void setTimeout(now);
    if (!pressed.current) return now();
    window.addEventListener('click', now, true);
    window.addEventListener('pointerup', soon, true);
    window.addEventListener('pointercancel', soon, true);
  };
  return (
    <input
      autoFocus
      defaultValue={title}
      aria-label="ボードの名前"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        if (dropped.current) done();
        else take(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        if (composing(e) || (e.key !== 'Enter' && e.key !== 'Escape')) return;
        e.preventDefault();
        dropped.current = e.key === 'Escape';
        e.currentTarget.blur();
      }}
    />
  );
}

/** The project's boards as tabs under the top bar: one click to another board of the same project. */
export function BoardTabs() {
  const st = useStore.getState;
  const current = useStore((s) => s.doc.id);
  const viewing = useStore((s) => !!s.viewing);
  const project = useStore((s) => s.doc.meta.project?.trim());
  const tabs = useProjectTabs();
  // The tab whose name was double-clicked. Its board may still be loading (the first click opens
  // it): the name turns into a field once the board is on screen, and so can be changed.
  const [naming, setNaming] = useState<string | null>(null);
  // A tab being dragged, and the order the tabs would take if it were let go now.
  const [drag, setDrag] = useState<{ id: string; ids: string[] } | null>(null);
  const shown = drag ? tabOrder(tabs, drag.ids) : tabs;

  // A board that does not open after all: the next press anywhere lets go of naming it.
  const waiting = naming !== null && naming !== current;
  useEffect(() => {
    if (!waiting) return;
    const forget = () => setNaming(null);
    window.addEventListener('pointerdown', forget, true);
    return () => window.removeEventListener('pointerdown', forget, true);
  }, [waiting]);

  /**
   * Tabs are dragged with the pointer, as the rows of the lists are (see ListsPanel): the drag
   * starts once the pointer has moved a little, so a click still opens the board; the tabs make
   * room as it goes, the strip scrolls near its ends, and Escape puts the tab back.
   */
  const grab = (ev: ReactPointerEvent<HTMLElement>, id: string) => {
    if (ev.button !== 0 || tabs.length < 2) return;
    const tab = ev.currentTarget;
    const strip = tab.parentElement;
    if (!strip) return;
    const before = tabs.map((b) => b.id);
    const startX = ev.clientX;
    let x = startX;
    let ids = before;
    let started = false;
    let frame = 0;
    // A see-through copy of the tab rides under the pointer; its own place stays open where it would land.
    let ghost: HTMLElement | null = null;
    let grip = 0;
    let under = 0;
    const lift = () => {
      const box = tab.getBoundingClientRect();
      grip = startX - box.left;
      under = box.top - strip.getBoundingClientRect().top;
      ghost = tab.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-tab');
      ghost.classList.add('tab-ghost');
      ghost.style.width = `${box.width}px`;
      strip.appendChild(ghost);
    };
    const follow = () => {
      if (!ghost) return;
      const box = strip.getBoundingClientRect();
      ghost.style.left = `${Math.max(box.left, Math.min(box.right - ghost.offsetWidth, x - grip))}px`;
      // The strip itself may move meanwhile (the top bar wraps, or no longer does).
      ghost.style.top = `${box.top + under}px`;
    };
    // The tab goes after every other one whose middle the pointer has passed.
    const place = () => {
      const others = [...strip.querySelectorAll<HTMLElement>('[data-tab]')].filter((el) => el.dataset.tab !== id);
      const to = others.filter((el) => {
        const box = el.getBoundingClientRect();
        return box.left + box.width / 2 < x;
      }).length;
      const next = others.map((el) => el.dataset.tab!);
      next.splice(to, 0, id);
      if (next.join() === ids.join()) return;
      ids = next;
      setDrag({ id, ids });
    };
    const scroll = () => {
      const box = strip.getBoundingClientRect();
      const zone = 36;
      const left = box.left + zone - x;
      const right = x - (box.right - zone);
      const step = left > 0 ? -Math.min(left, zone) / 3 : right > 0 ? Math.min(right, zone) / 3 : 0;
      if (step) {
        strip.scrollLeft += step;
        place();
      }
      frame = requestAnimationFrame(scroll);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== ev.pointerId) return;
      x = e.clientX;
      if (!started) {
        if (Math.abs(x - startX) < 4) return;
        started = true;
        document.body.classList.add('row-dragging');
        lift();
        setDrag({ id, ids });
        frame = requestAnimationFrame(scroll);
      }
      follow();
      place();
    };
    const finish = (keep: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      cancelAnimationFrame(frame);
      ghost?.remove();
      document.body.classList.remove('row-dragging');
      setDrag(null);
      if (!started) return;
      // The click that ends a drag (if the browser makes one) must not also open the board. It
      // comes straight after the release or not at all, so a later click is never swallowed.
      const swallow = (e: MouseEvent) => e.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }));
      if (keep && ids.join() !== before.join()) st().setTabOrder(ids);
    };
    const drop = (e: PointerEvent) => e.pointerId === ev.pointerId && finish(true);
    const cancel = () => finish(false);
    const key = (e: KeyboardEvent) => {
      if (!started || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
  };

  return (
    <nav className="board-tabs" aria-label="同じ案件のボード">
      {shown.map((b) => {
        const kind = KINDS[b.kind ?? 'system'];
        const look = `board-tab ${kind.id}${b.id === current ? ' on' : ''}${b.id === drag?.id ? ' dragging' : ''}`;
        // A state from the history on screen takes no edit (see setDoc), its title included.
        if (b.id === naming && b.id === current && !viewing)
          return (
            <div key={b.id} data-tab={b.id} className={look}>
              <i />
              <TabName id={b.id} title={b.title} done={() => setNaming(null)} />
            </div>
          );
        return (
          <button
            key={b.id}
            data-tab={b.id}
            className={look}
            title={`${kind.label}　${b.title}\nダブルクリックで名前を変更${tabs.length > 1 ? '、ドラッグで並べ替え' : ''}`}
            onPointerDown={(e) => grab(e, b.id)}
            onClick={() => st().openBoard(b.id)}
            onDoubleClick={() => setNaming(b.id)}
          >
            <i />
            <span>{b.title || '無題のボード'}</span>
          </button>
        );
      })}
      <button className="board-tab add" data-tip={project ? `「${project}」に新しいボードを追加` : '新しいボード'} aria-label="新しいボード" onClick={() => openBoards(true)}>
        ＋
      </button>
      {!project && <span className="board-tabs-hint">ボード設定で案件名を付けると、同じ案件のボードがここにタブで並びます</span>}
    </nav>
  );
}
