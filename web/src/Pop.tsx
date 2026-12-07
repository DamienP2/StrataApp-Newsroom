// Les fenêtres flottantes : posées sous ce qui les ouvre, fermées d'un clic ailleurs ou par Échap.
// Une fenêtre ouverte depuis une autre (le calendrier de la fiche) se ferme seule la première.
// Le choix de personnes (présentateurs, affectés) : une recherche, puis des groupes.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Minus, Plus, Search } from 'lucide-react';
import { t } from '@strata/ui';
import { Avatar } from './parts';

export function Pop({ anchor, align = 'left', width, gap = 6, onClose, children, className }: { anchor: HTMLElement | null; align?: 'left' | 'right'; width: number; gap?: number; onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const place = () => {
      if (!anchor?.isConnected) return close.current();
      const r = anchor.getBoundingClientRect();
      const h = ref.current?.offsetHeight ?? 0;
      const left = Math.max(8, Math.min(align === 'left' ? r.left : r.right - width, innerWidth - width - 8));
      let top = r.bottom + gap;
      if (top + h > innerHeight - 8 && r.top - h - gap > 8) top = r.top - h - gap;
      setPos({ left, top });
    };
    place();
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    return () => {
      removeEventListener('resize', place);
      removeEventListener('scroll', place, true);
    };
  }, [anchor, align, width, gap]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const el = e.target as Node;
      if (ref.current?.contains(el) || anchor?.contains(el) || (el as HTMLElement).closest?.('.st-ctx-menu, .st-dd-list, .st-modal, .nr-pop')) return;
      close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const all = document.querySelectorAll('.nr-pop');
      if (all[all.length - 1] === ref.current) close.current();
    };
    addEventListener('pointerdown', down, true);
    addEventListener('keydown', key);
    return () => {
      removeEventListener('pointerdown', down, true);
      removeEventListener('keydown', key);
    };
  }, [anchor]);
  return createPortal(
    <div ref={ref} className={`nr-pop${className ? ` ${className}` : ''}`} style={{ width, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}>
      {children}
    </div>,
    document.body,
  );
}

export interface PersonOpt {
  name: string;
  note?: string;
}

/** Des personnes à cocher, par groupes ; `free` : un nom écrit qui n'est dans aucun groupe. */
export function PeoplePop({ anchor, groups, picked, onPick, onClose, free }: { anchor: HTMLElement | null; groups: { label: string; list: PersonOpt[] }[]; picked: string[]; onPick: (name: string) => void; onClose: () => void; free?: boolean }) {
  const [q, setQ] = useState('');
  const ql = q.trim().toLowerCase();
  const shown = groups.map((g) => ({ ...g, list: g.list.filter((p) => !ql || p.name.toLowerCase().includes(ql) || (p.note ?? '').toLowerCase().includes(ql)) })).filter((g) => g.list.length);
  const exact = groups.some((g) => g.list.some((p) => p.name.toLowerCase() === ql));
  const extra = free && q.trim() && !exact ? q.trim() : '';
  const first = shown[0]?.list[0]?.name ?? extra;
  return (
    <Pop anchor={anchor} width={280} onClose={onClose}>
      <label className="srch">
        <Search size={14} />
        <input
          autoFocus
          value={q}
          placeholder={t('Search')}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && first) {
              e.preventDefault();
              onPick(first);
              setQ('');
            }
          }}
        />
      </label>
      <div className="list">
        {shown.map((g, i) => (
          <Fragment key={g.label}>
            {i > 0 && <div className="sp" />}
            <div className="hd">{g.label}</div>
            {g.list.map((p) => {
              const on = picked.includes(p.name);
              return (
                <button key={p.name} type="button" className={`it${on ? ' on' : ''}`} onClick={() => onPick(p.name)}>
                  <Avatar id={p.name} name={p.name} size={22} />
                  <span className="nm">{p.name}</span>
                  {p.note && <small>{p.note}</small>}
                  {on && <Check size={14} className="ck" />}
                </button>
              );
            })}
          </Fragment>
        ))}
        {extra && (
          <button type="button" className="it" onClick={() => (onPick(extra), setQ(''))}>
            <span className="plus">
              <Plus size={13} />
            </span>
            <span className="nm">{extra}</span>
          </button>
        )}
      </div>
    </Pop>
  );
}

/** Une durée choisie en minutes et secondes (+ / −, flèches, chiffres tapés) ; gardée en fermant,
 *  sauf par Échap. */
export function DurPick({ anchor, value, onCommit, onClose }: { anchor: HTMLElement | null; value: number; onCommit: (secs: number) => void; onClose: () => void }) {
  const [v, setV] = useState(Math.max(0, Math.round(value)));
  const [fo, setFo] = useState<0 | 1>(1);
  const cur = useRef(v);
  cur.current = v;
  const cancel = useRef(false);
  const typed = useRef('');
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(
    () => () => {
      if (!cancel.current && cur.current !== Math.round(value)) commit.current(cur.current);
    },
    // Une fois, à la fermeture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const m = Math.floor(v / 60);
  const sec = v % 60;
  const set = (mm: number, ss: number) => setV(Math.max(0, Math.min(99, mm)) * 60 + Math.max(0, Math.min(59, ss)));
  const bump = (col: 0 | 1, d: number) => {
    typed.current = '';
    setFo(col);
    if (col === 0) set(m + d, sec);
    else {
      const n = Math.max(0, Math.min(99 * 60 + 59, v + d));
      setV(n);
    }
  };
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const k = e.key;
      if (k === 'Escape') {
        cancel.current = true;
        return;
      }
      let done = true;
      if (k === 'Enter') close.current();
      else if (k === 'ArrowUp') bumpRef.current(focus.current, 1);
      else if (k === 'ArrowDown') bumpRef.current(focus.current, -1);
      else if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Tab' || k === ':') {
        typed.current = '';
        setFo((f) => (k === 'ArrowLeft' ? 0 : k === 'ArrowRight' ? 1 : f === 0 ? 1 : 0));
      } else if (/^\d$/.test(k)) {
        typed.current = (typed.current + k).slice(-2);
        const n = Number(typed.current);
        const c = cur.current;
        if (focus.current === 0) setV(Math.min(99, n) * 60 + (c % 60));
        else setV(Math.floor(c / 60) * 60 + Math.min(59, n));
        if (focus.current === 0 && typed.current.length === 2) {
          typed.current = '';
          setFo(1);
        }
      } else if (k === 'Backspace') {
        typed.current = '';
        const c = cur.current;
        setV(focus.current === 0 ? c % 60 : Math.floor(c / 60) * 60);
      } else done = false;
      if (done) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, []);
  const focus = useRef(fo);
  focus.current = fo;
  const bumpRef = useRef(bump);
  bumpRef.current = bump;
  const col = (c: 0 | 1, n: number) => (
    <div className="dc">
      <button type="button" title="+" onClick={() => bump(c, 1)}>
        <Plus size={13} />
      </button>
      <b className={fo === c ? 'fo' : undefined} onClick={() => ((typed.current = ''), setFo(c))} onWheel={(e) => bump(c, e.deltaY < 0 ? 1 : -1)}>
        {String(n).padStart(2, '0')}
      </b>
      <button type="button" title="−" onClick={() => bump(c, -1)}>
        <Minus size={13} />
      </button>
    </div>
  );
  return (
    <Pop anchor={anchor} align="right" width={128} className="dp" onClose={onClose}>
      {col(0, m)}
      <span className="dpc">:</span>
      {col(1, sec)}
    </Pop>
  );
}
