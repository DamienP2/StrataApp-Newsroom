// Les petites pièces partagées : la pastille d'une personne, l'état d'un sujet.
import { useEffect, useState } from 'react';
import { GripVertical } from 'lucide-react';
import { t } from '@strata/ui';
import type { Story } from './live';
import { serverNow } from './servertime';
import { colorOf, initials } from './time';

export function Avatar({ id, name, size }: { id: string; name: string; size?: number }) {
  return (
    <span className="st-avatar" style={{ background: colorOf(id), ...(size ? { width: size, height: size, fontSize: size * 0.42 } : {}) }} title={name}>
      {initials(name)}
    </span>
  );
}

/** La poignée de ce qui se déplace par glisser, la même partout : montrée au survol de ce qu'elle
 *  tient (`on` : vide sans le droit de déplacer). */
export function Grip({ on = true, className, ...p }: { on?: boolean } & React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span {...p} className={`nr-hdl${className ? ` ${className}` : ''}`} title={on ? t('Move') : undefined}>
      {on && <GripVertical size={13} />}
    </span>
  );
}

export const STATUS_LABEL: Record<Story['status'], string> = { draft: 'Draft', review: 'To review', ok: 'Approved' };

export function StatusBadge({ s }: { s: Story['status'] }) {
  return <span className={`st-badge nr-st ${s === 'ok' ? 'ok' : s === 'review' ? 'warn' : ''}`}>{t(STATUS_LABEL[s])}</span>;
}

/** L'heure du serveur, relue toutes les `ms`. */
export function useServerNow(ms = 500): number {
  const [n, setN] = useState(serverNow());
  useEffect(() => {
    const id = setInterval(() => setN(serverNow()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return n;
}

/** L'état d'un élément dit par son appareil : sa couleur (ok, warn, bad) et son libellé. */
export function itemState(status: string): [string, string] {
  const s = status.toUpperCase();
  return s === 'READY' ? ['ok', 'Ready'] : s === 'PLAY' ? ['ok', 'On air'] : s === 'STOP' ? ['', 'Stopped'] : s === 'NOT READY' ? ['warn', 'Not ready'] : s === 'ERROR' ? ['bad', 'Error'] : ['', status];
}

/** L'écart à la durée de l'émission : neutre à ±5 s, trop long, trop court. */
export const gapCls = (diff: number) => (Math.abs(diff) <= 5 ? 'ok' : diff > 0 ? 'over' : 'short');

/**
 * La poignée entre deux zones (celle de Graphics) : `x` règle une largeur, `y` une hauteur ;
 * `sign` -1 quand tirer vers le début agrandit la zone (celle du bas). Double clic : `reset`.
 */
export function Splitter({ axis, value, onChange, min, max, sign = 1, reset, className = '' }: { axis: 'x' | 'y'; value: number; onChange: (v: number) => void; min: number; max: number; sign?: 1 | -1; reset?: number; className?: string }) {
  const clamp = (v: number) => Math.round(Math.min(Math.max(min, max), Math.max(min, v)));
  const start = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = axis === 'x' ? e.clientX : e.clientY;
    const base = value;
    const cls = axis === 'x' ? 'resizing-x' : 'resizing-y';
    const el = e.currentTarget;
    el.classList.add('on');
    document.body.classList.add(cls);
    const move = (ev: PointerEvent) => onChange(clamp(base + ((axis === 'x' ? ev.clientX : ev.clientY) - from) * sign));
    const up = () => {
      el.classList.remove('on');
      document.body.classList.remove(cls);
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  };
  return <div className={`nr-split ${axis} ${className}`} onPointerDown={start} onMouseDown={(e) => e.preventDefault()} onDoubleClick={() => reset !== undefined && onChange(clamp(reset))} />;
}

/** Retour arrière ou Suppr hors des champs, des éditeurs et des fenêtres : retirer ce qui est choisi. */
export function deleteKey(e: KeyboardEvent): boolean {
  if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return false;
  const el = e.target as HTMLElement | null;
  if (el?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
  return !document.querySelector('.st-modal-back, .nr-ovl, .nr-pop, .pr-back, .st-menu');
}
