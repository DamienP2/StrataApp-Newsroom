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
