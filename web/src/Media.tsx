// Les médias d'un sujet : un direct et sa source du Core, et la liste des vidéos et des directs du
// conducteur dans l'ordre.
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Film, LoaderCircle, Radio } from 'lucide-react';
import { Badge, Modal, Segmented, t } from '@strata/ui';
import { api } from './api';
import { type MosItem, type Story } from './live';
import { useMos } from './mos';
import { itemState } from './parts';
import { elKind, fmt, mosSecs } from './time';

export interface Source {
  key: string;
  label: string;
  kind: string;
}

/** Les sources reçues par le Core (gardées 30 s). */
export const useSources = create<{ sources: Source[]; at: number }>(() => ({ sources: [], at: 0 }));

export function loadSources() {
  if (Date.now() - useSources.getState().at < 30_000) return;
  useSources.setState({ at: Date.now() });
  api<{ sources: Source[] }>('GET', '/api/sources')
    .then((r) => useSources.setState({ sources: r.sources ?? [] }))
    .catch(() => undefined);
}

export const sourceLabel = (key: string) => useSources.getState().sources.find((s) => s.key === key)?.label ?? key;

/** L'adresse de ce qui se lit (ou de l'image) d'un élément : telle quelle, ou chez le plugin
 *  Strata de l'objet (`livecut:…`) pour cette personne. */
export function mediaUrl(m: Pick<MosItem, 'objId'>, path?: string): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  const base = useMos.getState().info?.bases?.[m.objId.split(':')[0]];
  if (!base || !path.startsWith('/')) return null;
  try {
    return new URL(base, location.href).origin + path;
  } catch {
    return null;
  }
}

/** La copie légère d'un élément se lit-elle ? Tant que son plugin la fabrique (Air répond « pas
 *  prête » et la commence), le lecteur réessaie toutes les 2 s : `ready` dès qu'elle se lit. À
 *  brancher sur le `<video>` ou l'`<audio>` (`onLoadedMetadata`, `onError`). */
export function useProxyWait(url: string | null) {
  const [ready, setReady] = useState(false);
  const timer = useRef(0);
  useEffect(() => {
    setReady(false);
    return () => clearTimeout(timer.current);
  }, [url]);
  return {
    ready,
    onLoadedMetadata: () => setReady(true),
    onError: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const m = e.currentTarget;
      setReady(false);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => m.isConnected && m.load(), 2000);
    },
  };
}

/** Le loader d'une lecture qui attend sa copie légère. */
export const ProxyLoader = () => (
  <span className="nr-pxw">
    <LoaderCircle size={22} className="st-spin" />
  </span>
);

/** L'image d'une source du Core, relue toutes les 5 s ; `onSignal` dit si elle arrive. */
export function SourceThumb({ source, onSignal }: { source: string; onSignal?: (ok: boolean) => void }) {
  const [n, setN] = useState(0);
  const [ok, setOk] = useState(true);
  useEffect(() => {
    const id = setInterval(() => setN((x) => x + 1), 5000);
    return () => clearInterval(id);
  }, []);
  const set = (v: boolean) => {
    setOk(v);
    onSignal?.(v);
  };
  return (
    <>
      <img src={`/api/sources/preview.jpg?source=${encodeURIComponent(source)}&n=${n}`} alt="" draggable={false} style={ok ? undefined : { display: 'none' }} onLoad={() => set(true)} onError={() => set(false)} />
      {!ok && <Radio size={16} />}
    </>
  );
}

/** Les vidéos ou les directs du conducteur, dans l'ordre : livré ou manquant, signal ou non. */
export function MediaList({ stories, onClose }: { stories: Story[]; onClose: () => void }) {
  const [kind, setKind] = useState<'VIDEO' | 'LIVE'>('VIDEO');
  const sources = useSources((x) => x.sources);
  const [signal, setSignal] = useState<Record<string, boolean>>({});
  useEffect(loadSources, []);
  const rows = stories
    .filter((s) => !s.brk && !s.seq)
    .flatMap((s, i) => (s.blocks ?? []).filter((b) => b.kind === 'mos' && b.mos && elKind(b.mos.objId, b.mos.kind) === kind).map((b) => ({ s, b, n: i + 1 })));
  return (
    <Modal title={t('Media')} icon={<Film size={16} />} wide onClose={onClose}>
      <Segmented
        value={kind}
        options={[
          { value: 'VIDEO', label: t('Videos') },
          { value: 'LIVE', label: t('Lives') },
        ]}
        onChange={(v) => setKind(v as 'VIDEO' | 'LIVE')}
      />
      <div className="nr-media">
        {rows.map(({ s, b, n }) => {
          const m = b.mos!;
          const thumb = mediaUrl(m, m.thumb);
          const secs = mosSecs(b);
          const [cls, label] = m.mosId ? itemState(m.status || 'NOT READY') : ['warn', 'To supply'];
          return (
            <div key={b.id} className="nr-media-row">
              <span className="n mono">{n}</span>
              <span className="nr-thumb">
                {kind === 'LIVE' && m.source ? <SourceThumb source={m.source} onSignal={(ok) => setSignal((x) => (x[b.id] === ok ? x : { ...x, [b.id]: ok }))} /> : thumb ? <img src={thumb} alt="" draggable={false} /> : kind === 'LIVE' ? <Radio size={16} /> : <Film size={16} />}
              </span>
              <span className="story">{s.slug}</span>
              <b>{m.slug || (kind === 'LIVE' && m.source ? (sources.find((x) => x.key === m.source)?.label ?? m.source) : '')}</b>
              <span className="mono dur">{secs > 0 ? fmt(secs) : ''}</span>
              {kind === 'LIVE' ? m.source ? <Badge tone={signal[b.id] === false ? 'warn' : undefined}>{signal[b.id] === false ? t('No signal') : t('Signal')}</Badge> : <Badge tone="warn">{t('No source')}</Badge> : <span className={`st-badge ${cls}`}>{t(label)}</span>}
            </div>
          );
        })}
        {rows.length === 0 && <p className="nr-media-none">—</p>}
      </div>
    </Modal>
  );
}
