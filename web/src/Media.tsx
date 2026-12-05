// Les médias d'un sujet : une vidéo lue ici (avec le son, ses points d'entrée et de sortie), un
// direct et sa source du Core, et la liste des vidéos et des directs du conducteur dans l'ordre.
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Film, Radio } from 'lucide-react';
import { Badge, Modal, Segmented, t } from '@strata/ui';
import { api } from './api';
import { send, type Block, type MosItem, type Story } from './live';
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

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`;

/** Une vidéo lue dans la page, avec le son ; ses points d'entrée et de sortie se posent ici. */
export function VideoModal({ s, b, write, onClose }: { s: Story; b: Block; write: boolean; onClose: () => void }) {
  const m = b.mos!;
  const src = mediaUrl(m, m.proxy);
  const tb = m.tb || 25;
  const video = useRef<HTMLVideoElement>(null);
  const [len, setLen] = useState(m.dur / tb);
  const [at, setAt] = useState(0);
  const [inAt, setIn] = useState((m.edStart ?? 0) / tb);
  const [outAt, setOut] = useState(m.edDur ? ((m.edStart ?? 0) + m.edDur) / tb : 0);
  const end = outAt > 0 ? outAt : len;
  const trimmed = inAt > 0 || outAt > 0;
  const save = () => {
    void send([{ op: 'trimMos', story: s.id, block: b.id, edStart: trimmed ? Math.round(inAt * tb) : 0, edDur: trimmed ? Math.max(0, Math.round((end - inAt) * tb)) : 0 }]);
    onClose();
  };
  const pct = (x: number) => `${len > 0 ? Math.min(100, (x / len) * 100) : 0}%`;
  return (
    <Modal
      title={m.slug || m.objId}
      icon={<Film size={16} />}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {write ? t('Cancel') : t('Close')}
          </button>
          {write && (
            <button type="button" className="st-btn primary" onClick={save}>
              {t('Save')}
            </button>
          )}
        </>
      }
    >
      {src ? (
        <video
          ref={video}
          className="nr-video"
          src={src}
          controls
          autoPlay
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (Number.isFinite(v.duration)) setLen(v.duration);
            if (inAt > 0) v.currentTime = inAt;
          }}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            setAt(v.currentTime);
            if (outAt > 0 && v.currentTime >= outAt && !v.paused) v.pause();
          }}
        />
      ) : (
        <div className="nr-video none">
          <Film size={22} />
        </div>
      )}
      <div className="nr-trimbar">
        <span className="sel" style={{ left: pct(inAt), right: `calc(100% - ${pct(end)})` }} />
        <span className="at" style={{ left: pct(at) }} />
      </div>
      <div className="nr-trim">
        <button type="button" className="st-btn small" disabled={!write || !src} onClick={() => (setIn(at), outAt > 0 && outAt <= at && setOut(0))}>
          In
        </button>
        <span className="mono">{clock(inAt)}</span>
        <button type="button" className="st-btn small" disabled={!write || !src || at <= inAt} onClick={() => setOut(at)}>
          Out
        </button>
        <span className="mono">{clock(end)}</span>
        <span className="grow" />
        <span className="mono">{clock(Math.max(0, end - inAt))}</span>
        <button type="button" className="st-btn small" disabled={!write || !trimmed} onClick={() => (setIn(0), setOut(0))}>
          {t('Whole')}
        </button>
      </div>
    </Modal>
  );
}

/** Les vidéos ou les directs du conducteur, dans l'ordre : livré ou manquant, signal ou non. */
export function MediaList({ stories, onClose }: { stories: Story[]; onClose: () => void }) {
  const [kind, setKind] = useState<'VIDEO' | 'LIVE'>('VIDEO');
  const sources = useSources((x) => x.sources);
  const [signal, setSignal] = useState<Record<string, boolean>>({});
  useEffect(loadSources, []);
  const rows = stories
    .filter((s) => !s.brk)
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
