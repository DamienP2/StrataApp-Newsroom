// Un média du conducteur (une vidéo seule ou un son seul) : son aperçu (lu dans la page), son fichier (remplaçable), sa durée, son
// lecteur (et le son d'une vidéo), sa fin dans Air.
import { useEffect, useRef, useState } from 'react';
import { File, History as HistoryIcon, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { confirmDialog, t } from '@strata/ui';
import { can, endEdit, send, startEdit, typeSlug, type Story } from './live';
import { jingleIcon, LibraryPick, players, sounds, usePeaks } from './Elements';
import { Ends, fileName, Pick, Snd } from './Item';
import { HistoryDialog } from './History';
import { mediaUrl, ProxyLoader, useProxyWait } from './Media';
import { airAudio, airEnd, channelName, editItemXml, itemXml, useMos, type MosObj } from './mos';
import { fmt, jingleSecs } from './time';

/** L'aperçu : l'image (ou la forme d'onde d'un son), lire / pause, la tête, le temps. */
function Preview({ kind, url, thumb, from, len, muted }: { kind: 'VIDEO' | 'AUDIO'; url: string | null; thumb: string | null; from: number; len: number; muted: boolean }) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const peaks = usePeaks(kind === 'AUDIO' ? url : null);
  const Icon = jingleIcon(kind);
  const px = useProxyWait(url);
  useEffect(() => {
    const m = media.current;
    if (m) m.currentTime = from;
  }, [from, url]);
  const toggle = () => {
    const m = media.current;
    if (!m) return;
    if (m.paused) {
      if (m.currentTime < from || (len > 0 && m.currentTime >= from + len - 0.05)) m.currentTime = from;
      void m.play().catch(() => {});
    } else m.pause();
  };
  const common = {
    ref: media,
    src: url ?? undefined,
    preload: 'metadata' as const,
    muted,
    onLoadedMetadata: px.onLoadedMetadata,
    onError: px.onError,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
    onTimeUpdate: () => {
      const m = media.current;
      if (!m) return;
      if (len > 0 && m.currentTime >= from + len) {
        m.pause();
        m.currentTime = from + len;
      }
      setAt(Math.max(0, m.currentTime - from));
    },
  };
  const pct = len > 0 ? Math.min(100, (at / len) * 100) : 0;
  return (
    <div className={`jpv k-${kind}`}>
      <div className="jart" onClick={url ? toggle : undefined}>
        {kind === 'VIDEO' && url ? <video {...common} poster={thumb ?? undefined} playsInline /> : kind === 'VIDEO' && thumb ? <img src={thumb} alt="" draggable={false} /> : null}
        {kind === 'AUDIO' && (
          <>
            {url && <audio {...common} />}
            {peaks ? (
              <span className="wave">
                {peaks.map((p, i) => (
                  <i key={i} className={(i / peaks.length) * 100 < pct ? 'on' : undefined} style={{ height: `${Math.max(4, p * 100)}%` }} />
                ))}
              </span>
            ) : (
              <Icon size={36} />
            )}
          </>
        )}
        {kind === 'VIDEO' && !url && !thumb && <Icon size={36} />}
        {url && !px.ready && <ProxyLoader />}
      </div>
      <div className="jbar">
        <button type="button" className="pb" title={playing ? t('Pause') : t('Play')} disabled={!url || !px.ready} onClick={toggle}>
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <span
          className="jtl"
          onPointerDown={(e) => {
            const m = media.current;
            if (!m || !len) return;
            const r = e.currentTarget.getBoundingClientRect();
            m.currentTime = from + Math.min(len, Math.max(0, ((e.clientX - r.left) / r.width) * len));
          }}
        >
          <i style={{ width: `${pct}%` }} />
        </span>
        <span className="mono">
          {fmt(at)} / {fmt(len)}
        </span>
      </div>
    </div>
  );
}

export function JinglePanel({ s }: { s: Story }) {
  const b = s.blocks.find((x) => x.mos);
  const write = can('newsroom.write');
  const media = can('newsroom.media');
  const mayDelete = can('newsroom.rundown.delete');
  useMos((x) => x.info);
  const [hist, setHist] = useState(false);
  const [lib, setLib] = useState(false);
  if (!b?.mos) return <section className="nr-story nr-jg" />;
  const m = b.mos;
  const k = m.kind === 'AUDIO' ? 'AUDIO' : 'VIDEO';
  const Icon = jingleIcon(k);
  const secs = jingleSecs(s);
  const tb = m.tb || 25;
  const audio = airAudio(m.metadata);
  const chans = k === 'AUDIO' ? sounds() : players();
  const channel = m.channel || chans[0]?.value || '';
  const end = airEnd(m.metadata) || 'NEXT';
  const set = (c: { channel?: string; end?: string; audio?: boolean }) =>
    void send([{ op: 'replaceMos', story: s.id, block: b.id, xml: editItemXml(itemXml(b), { channel: c.channel ?? channel, end: c.end ?? end, audio: c.audio }), kind: k }]);
  const replace = async (o: MosObj, kind: 'VIDEO' | 'AUDIO') => {
    const xml = editItemXml(o.xml, { slug: o.slug, channel: kind === k ? channel : '', end, ...(kind === 'VIDEO' ? { audio } : {}) });
    // Le titre suit le fichier s'il était le sien.
    const same = !s.slug.trim() || s.slug === m.slug;
    if (await send([{ op: 'replaceMos', story: s.id, block: b.id, xml, kind }, ...(same ? [{ op: 'patchStory' as const, id: s.id, fields: { slug: o.slug } }] : [])])) setLib(false);
  };
  const remove = async () => {
    if (await confirmDialog({ title: t('Delete {name}?', { name: s.slug || t('Media item') }), confirm: t('Delete'), danger: true })) void send([{ op: 'deleteStory', id: s.id }]);
  };
  return (
    <section className={`nr-story nr-jg k-${k}`}>
      <div className="jh">
        <div className="kick">
          <span className={`ki k-${k}`}>
            <Icon size={13} />
          </span>
          <span className="tyl">{t('MEDIA')}</span>
          <span className="sp" />
          <button type="button" className="nr-ib" title={t('History')} onClick={() => setHist(true)}>
            <HistoryIcon size={15} />
          </button>
          {mayDelete && (
            <button type="button" className="nr-ib" title={t('Delete')} onClick={() => void remove()}>
              <Trash2 size={15} />
            </button>
          )}
        </div>
        <input
          className="ttl"
          value={s.slug}
          placeholder={t('Media item')}
          readOnly={!write && !media}
          onFocus={() => startEdit(`slug:${s.id}`)}
          onBlur={() => endEdit(`slug:${s.id}`)}
          onChange={(e) => typeSlug(s.id, e.target.value)}
        />
      </div>
      <div className="jb">
        <Preview key={m.objId} kind={k} url={mediaUrl(m, m.proxy)} thumb={mediaUrl(m, m.thumb)} from={(m.edStart ?? 0) / tb} len={secs} muted={!audio} />
        <div className="jg-g">
          <span className="l">{t('File')}</span>
          <div className="v">
            <span className="fn" title={m.objId}>
              <File size={12} />
              <span>{fileName(m)}</span>
            </span>
            {media && (
              <button type="button" className="nr-ib sm" title={t('Replace')} onClick={() => setLib(true)}>
                <RefreshCw size={13} />
              </button>
            )}
          </div>
          <span className="l">{t('Duration')}</span>
          <div className="v">
            <b className="mono">{fmt(secs)}</b>
          </div>
          <span className="l">{t('Player')}</span>
          <div className="v">
            {chans.length > 0 ? <Pick value={channel} label={chans.find((c) => c.value === channel)?.label ?? channelName(channel)} title={t('Player')} options={chans} disabled={!media} onPick={(v) => set({ channel: v })} /> : <span className="nr-dd empty">—</span>}
            {k === 'VIDEO' && <Snd on={audio} disabled={!media} onChange={(v) => set({ audio: v })} />}
          </div>
          <span className="l">{t('End')}</span>
          <div className="v">
            <Ends value={end} disabled={!media} onChange={(v) => set({ end: v })} />
          </div>
        </div>
      </div>
      {hist && <HistoryDialog story={s.id} title={s.slug || t('Media item')} onClose={() => setHist(false)} />}
      {lib && <LibraryPick kinds={k === 'AUDIO' ? ['AUDIO', 'VIDEO'] : ['VIDEO', 'AUDIO']} onPick={replace} onClose={() => setLib(false)} />}
    </section>
  );
}
