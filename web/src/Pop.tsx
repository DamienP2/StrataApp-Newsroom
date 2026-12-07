// Les fenêtres flottantes : posées sous ce qui les ouvre, fermées d'un clic ailleurs ou par Échap.
// Le choix de personnes (présentateurs, affectés) : une recherche, puis des groupes.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Plus, Search } from 'lucide-react';
import { t } from '@strata/ui';
import { Avatar } from './parts';

export function Pop({ anchor, align = 'left', width, onClose, children, className }: { anchor: HTMLElement | null; align?: 'left' | 'right'; width: number; onClose: () => void; children: ReactNode; className?: string }) {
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
      let top = r.bottom + 6;
      if (top + h > innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
      setPos({ left, top });
    };
    place();
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    return () => {
      removeEventListener('resize', place);
      removeEventListener('scroll', place, true);
    };
  }, [anchor, align, width]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const el = e.target as Node;
      if (ref.current?.contains(el) || anchor?.contains(el) || (el as HTMLElement).closest?.('.st-ctx-menu, .st-dd-list, .st-modal')) return;
      close.current();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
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
