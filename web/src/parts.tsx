// Les petites pièces partagées : la pastille d'une personne, l'état d'un sujet.
import { useEffect, useState } from 'react';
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
