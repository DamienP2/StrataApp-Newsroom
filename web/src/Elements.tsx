// La fenêtre d'un élément. Ouverte depuis un objet (une carte du panneau, ou l'élément d'un sujet) :
// cet objet seul, avec son aperçu et ce qui s'en règle (champs et tenue d'un Graphics ; points
// d'entrée et de sortie, écoute et lecteur d'une vidéo ou d'un son). Ouverte depuis une place à
// fournir : son titre et sa durée.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronFirst, ChevronLast, CircleDashed, Film, Layers, Mic, Pause, Play, Radio, StepBack, StepForward, Volume1, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import { Badge, Dropdown, Modal, Segmented, Switch, t, toast } from '@strata/ui';
import { api } from './api';
import { send, useLive, type Block, type ElementKind } from './live';
import { AIR_ENDS, airEnd, editItemXml, elKind, gfxTiming, graphic, graphicPreview, graphicsChannels, graphicsOrigin, itemXml, openEl, playerChannels, useEl, useMos, type ChannelOpt, type ElOpen, type Gfx, type MosObj } from './mos';
import { loadSources, mediaUrl, SourceThumb, useSources } from './Media';
import { showOf } from './shows';
import { fmt, parseDur } from './time';

export const EL: Record<ElementKind, { label: string; Icon: LucideIcon }> = {
  VIDEO: { label: 'Video', Icon: Film },
  CG: { label: 'Graphics', Icon: Layers },
  AUDIO: { label: 'Sound', Icon: Mic },
  LIVE: { label: 'Live', Icon: Radio },
};

/** m:ss.d */
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`;
/** « 1:05.4 », « 65 » → secondes ; null si illisible. */
function parseClock(v: string): number | null {
  const m = /^(?:(\d+):)?(\d+(?:[.,]\d+)?)$/.exec(v.trim());
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2].replace(',', '.'));
}

/** Les lecteurs proposés : ceux de la régie du conducteur (sinon ceux de l'émission, sinon tous). */
export function players(): ChannelOpt[] {
  const all = playerChannels();
  const { rd, settings } = useLive.getState();
  const room = (settings.rooms ?? []).filter((r) => rd?.room && r.room === rd.room).map((r) => r.channel);
  const inRoom = all.filter((p) => room.includes(p.key));
  if (inRoom.length) return inRoom;
  const show = showOf(rd?.show);
  const mine = show?.players.length ? all.filter((p) => show.players.includes(p.key)) : all;
  return mine.length ? mine : all;
}

/** Les sorties de Graphics proposées : celles de la régie du conducteur (sinon toutes). */
function outputs(): ChannelOpt[] {
  const all = graphicsChannels();
  const { rd, settings } = useLive.getState();
  const room = (settings.rooms ?? []).filter((r) => rd?.room && r.room === rd.room).map((r) => r.channel);
  const mine = all.filter((c) => room.includes(c.key));
  return mine.length ? mine : all;
}

const peaksCache = new Map<string, number[]>();

/** Le niveau du son d'une vidéo ou d'un son (120 barres), lu dans la page s'il se laisse lire. */
function usePeaks(url: string | null): number[] | null {
  const [peaks, setPeaks] = useState<number[] | null>(url ? (peaksCache.get(url) ?? null) : null);
  useEffect(() => {
    if (!url || peaksCache.has(url)) return;
    const ctl = new AbortController();
    void (async () => {
      try {
        const r = await fetch(url, { signal: ctl.signal });
        if (!r.ok || Number(r.headers.get('content-length') ?? 0) > 60e6) return;
        const buf = await r.arrayBuffer();
        const ac = new OfflineAudioContext(1, 1, 44100);
        const audio = await ac.decodeAudioData(buf);
        const ch = audio.getChannelData(0);
        const n = 120;
        const step = Math.max(1, Math.floor(ch.length / n));
        const out: number[] = [];
        for (let i = 0; i < n; i++) {
          let m = 0;
          for (let j = i * step; j < Math.min(ch.length, (i + 1) * step); j += 16) m = Math.max(m, Math.abs(ch[j]));
          out.push(m);
        }
        const top = Math.max(...out, 0.01);
        const norm = out.map((x) => x / top);
        peaksCache.set(url, norm);
        setPeaks(norm);
      } catch {
        /* pas de forme d'onde */
      }
    })();
    return () => ctl.abort();
  }, [url]);
  return peaks;
}

/** La ligne de temps : la forme d'onde, les parties coupées, les poignées In et Out, la tête. */
function Timeline({ len, inAt, outAt, at, peaks, tall, onIn, onOut, onSeek }: { len: number; inAt: number; outAt: number; at: number; peaks: number[] | null; tall?: boolean; onIn: (v: number) => void; onOut: (v: number) => void; onSeek: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const pct = (x: number) => `${len > 0 ? Math.min(100, Math.max(0, (x / len) * 100)) : 0}%`;
  const timeAt = (e: { clientX: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.min(len, Math.max(0, ((e.clientX - r.left) / r.width) * len));
  };
  const drag = (which: 'in' | 'out') => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => (which === 'in' ? onIn(timeAt(ev)) : onOut(timeAt(ev)));
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };
  return (
    <div ref={ref} className={`nr-tl${tall ? ' tall' : ''}`} onPointerDown={(e) => onSeek(timeAt(e))}>
      <div className="wave">{(peaks ?? Array.from({ length: 120 }, () => 0.06)).map((p, i) => <i key={i} style={{ height: `${Math.max(4, p * 100)}%` }} />)}</div>
      <div className="cut" style={{ left: 0, width: pct(inAt) }} />
      <div className="cut" style={{ left: pct(outAt), right: 0 }} />
      <div className="hd" style={{ left: pct(inAt) }} onPointerDown={drag('in')} title="In" />
      <div className="hd" style={{ left: pct(outAt) }} onPointerDown={drag('out')} title="Out" />
      <div className="ph" style={{ left: pct(at) }} />
    </div>
  );
}

/** hh:mm:ss:ii (les heures seulement s'il y en a). */
function tcode(f: number, fps: number) {
  const r = Math.round(fps) || 25;
  const s = Math.floor(f / r);
  const p = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return `${h ? `${p(h)}:` : ''}${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(f % r)}`;
}

/** Une vidéo ou un son : le lecteur de LiveCut (image, tête de lecture, timecode, image par image,
 *  volume, raccourcis), lu par le navigateur ; ses points d'entrée et de sortie dessous. */
function Clip({ kind, url, thumb, len: len0, fps, inAt, outAt, setIn, setOut }: { kind: 'VIDEO' | 'AUDIO'; url: string | null; thumb: string | null; len: number; fps: number; inAt: number; outAt: number; setIn: (v: number) => void; setOut: (v: number) => void }) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const scrub = useRef<HTMLDivElement>(null);
  const drag = useRef(false);
  const [len, setLen] = useState(len0);
  const [at, setAt] = useState(inAt);
  const [playing, setPlaying] = useState(false);
  const [vol, setVol] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const peaks = usePeaks(url);
  const end = outAt > 0 ? outAt : len;
  const frames = Math.max(1, Math.round(len * fps));
  const last = frames - 1;
  const frame = Math.min(last, Math.max(0, Math.floor(at * fps + 0.001)));
  const seekT = (v: number) => {
    const x = Math.min(len, Math.max(0, v));
    setAt(x);
    if (media.current) media.current.currentTime = x;
  };
  const seek = (f: number) => {
    media.current?.pause();
    seekT(Math.min(last, Math.max(0, Math.round(f))) / fps + 0.001);
  };
  const toggle = () => {
    const m = media.current;
    if (!m) return;
    if (m.paused) {
      if (m.currentTime >= end - 0.05 || m.currentTime < inAt) m.currentTime = inAt;
      void m.play();
    } else m.pause();
  };
  // Pendant la lecture, la tête suit chaque image (et s'arrête au point de sortie).
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const m = media.current;
      if (m) {
        setAt(m.currentTime);
        if (m.currentTime >= end) m.pause();
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, end]);
  useEffect(() => {
    const m = media.current;
    if (m) {
      m.volume = vol;
      m.muted = muted;
    }
  }, [vol, muted]);
  // Les raccourcis de LiveCut.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    if (!url || el.closest('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return;
    const big = Math.round(fps);
    const k = e.key.toLowerCase();
    if (e.key === ' ' || k === 'k') toggle();
    else if (e.key === 'ArrowLeft') seek(frame - (e.shiftKey ? big : 1));
    else if (e.key === 'ArrowRight') seek(frame + (e.shiftKey ? big : 1));
    else if (e.key === 'Home') seek(0);
    else if (e.key === 'End') seek(last);
    else if (k === 'm') setMuted((x) => !x);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', on, true);
    return () => removeEventListener('keydown', on, true);
  }, []);
  const scrubTo = (e: React.PointerEvent) => {
    const r = scrub.current!.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * last);
  };
  const common = {
    ref: media,
    src: url ?? undefined,
    preload: 'auto',
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const v = e.currentTarget;
      if (Number.isFinite(v.duration) && v.duration > 0) setLen(v.duration);
      v.currentTime = inAt;
      v.volume = vol;
      v.muted = muted;
    },
    onSeeked: (e: React.SyntheticEvent<HTMLMediaElement>) => setAt(e.currentTarget.currentTime),
    onPlay: () => setPlaying(true),
    onPause: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      setPlaying(false);
      setAt(e.currentTarget.currentTime);
    },
  };
  const VolIcon = muted || vol === 0 ? VolumeX : vol < 0.5 ? Volume1 : Volume2;
  const pos = `${(last ? frame / last : 0) * 100}%`;
  return (
    <div className="nr-clipview">
      {kind === 'VIDEO' ? (
        <div className="nr-cv" onClick={toggle}>
          {url ? <video {...common} poster={thumb ?? undefined} playsInline /> : thumb ? <img src={thumb} alt="" /> : <Film size={26} />}
        </div>
      ) : (
        url && <audio {...common} />
      )}
      <div
        ref={scrub}
        className="nr-scrub"
        role="slider"
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={frame}
        onPointerDown={(e) => {
          if (!url) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = true;
          scrubTo(e);
        }}
        onPointerMove={(e) => drag.current && scrubTo(e)}
        onPointerUp={() => {
          drag.current = false;
        }}
      >
        <span className="done" style={{ width: pos }} />
        <span className="head" style={{ left: pos }} />
      </div>
      <div className="nr-cbar">
        <div className="tc">{tcode(frame, fps)}</div>
        <span className="st-muted n">{t('Frame {n} of {total}', { n: frame + 1, total: frames })}</span>
        <div className="ctrls">
          <button type="button" className="st-icon-btn ghost" disabled={!url} title={`${t('First frame')}  (Home)`} onClick={() => seek(0)}>
            <ChevronFirst size={16} />
          </button>
          <button type="button" className="st-icon-btn ghost" disabled={!url} title={`${t('Previous frame')}  (←)`} onClick={() => seek(frame - 1)}>
            <StepBack size={16} />
          </button>
          <button type="button" className="st-icon-btn play" disabled={!url} title={`${t('Play / pause')}  (K, Space)`} onClick={toggle}>
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <button type="button" className="st-icon-btn ghost" disabled={!url} title={`${t('Next frame')}  (→)`} onClick={() => seek(frame + 1)}>
            <StepForward size={16} />
          </button>
          <button type="button" className="st-icon-btn ghost" disabled={!url} title={`${t('Last frame')}  (End)`} onClick={() => seek(last)}>
            <ChevronLast size={16} />
          </button>
        </div>
        <button type="button" className="st-btn small" disabled={!url} onClick={() => setIn(Math.min(at, end - 0.2))}>
          In
        </button>
        <button type="button" className="st-btn small" disabled={!url} onClick={() => setOut(Math.max(at, inAt + 0.2))}>
          Out
        </button>
        <span className="st-spacer" />
        <div className="vol">
          <button type="button" className={`st-icon-btn ghost${muted ? ' on' : ''}`} title={`${muted ? t('Sound on') : t('Mute')}  (M)`} aria-pressed={muted} onClick={() => setMuted(!muted)}>
            <VolIcon size={18} />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : vol}
            aria-label={t('Volume')}
            onChange={(e) => {
              setVol(Number(e.target.value));
              setMuted(false);
            }}
          />
        </div>
      </div>
      <Timeline len={len} inAt={inAt} outAt={end} at={at} peaks={peaks} tall={kind === 'AUDIO'} onIn={(v) => setIn(Math.min(v, end - 0.2))} onOut={(v) => setOut(Math.max(v, inAt + 0.2))} onSeek={seekT} />
    </div>
  );
}

/** La durée d'un Graphics : la tenue, entre la fin de l'entrée et le début de la sortie. */
function HoldBox({ on, setOn, hold, setHold, anim }: { on: boolean; setOn: (v: boolean) => void; hold: string; setHold: (v: string) => void; anim: { in: number; out: number } | null }) {
  const secs = parseDur(hold);
  return (
    <div className="nr-hold">
      <div>
        <span>{t('Duration')}</span>
        <Switch checked={on} onChange={setOn} />
      </div>
      <div className={`nr-hbar${on ? '' : ' off'}`}>
        {anim && on && <span>{t('In')} {anim.in.toFixed(1)}</span>}
        <span className="h">{on ? <input className="mono" value={hold} onChange={(e) => setHold(e.target.value)} placeholder="0:05" /> : t('Manual out')}</span>
        {anim && on && <span>{t('Out')} {anim.out.toFixed(1)}</span>}
      </div>
      {on && anim && secs !== null && (
        <div className="tot">
          {t('Total')}
          <b>{fmt(anim.in + secs + anim.out)}</b>
        </div>
      )}
    </div>
  );
}

/** Le Graphics joué en grand par Graphics : son entrée, sa tenue, sa sortie. */
export function GraphicTest({ title, g, onClose }: { title: string; g: Gfx; onClose: () => void }) {
  const origin = graphicsOrigin();
  const frame = useRef<HTMLIFrameElement>(null);
  const [phase, setPhase] = useState('');
  const play = (action: 'in' | 'out') => {
    const data = Object.fromEntries(g.fields.map((f) => [f.key, f.value]));
    if (origin) frame.current?.contentWindow?.postMessage({ type: 'pcg-play', projectId: g.project, templateId: g.template, data, action }, origin);
  };
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== frame.current?.contentWindow || ev.origin !== origin) return;
      const m = ev.data as { type?: string; phase?: string } | null;
      if (m?.type === 'pcg-ready') play('in');
      if (m?.type === 'pcg-state') setPhase(m.phase ?? '');
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!origin) return null;
  return (
    <Modal
      title={title}
      icon={<Layers size={16} />}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="st-btn" disabled={phase === 'in'} onClick={() => play('in')}>
            {t('Way in')}
          </button>
          <button type="button" className="st-btn" disabled={phase !== 'on'} onClick={() => play('out')}>
            {t('Way out')}
          </button>
          <button type="button" className="st-btn primary" onClick={onClose}>
            {t('Close')}
          </button>
        </>
      }
    >
      <iframe ref={frame} className="nr-gfxtest" src={`${origin}/embed/preview`} title={title} />
    </Modal>
  );
}

/** Ce que la fenêtre montre : l'objet (nouveau, ou l'élément d'un sujet) ou une place à fournir. */
interface Target {
  kind: ElementKind;
  /** L'élément tel qu'il partira (un `<item>`), s'il vient d'un objet. */
  xml: string | null;
  slug: string;
  objId: string;
  metadata: { scope: string; schema: string; payload: string }[];
  proxy?: string;
  thumb?: string;
  dur: number;
  tb: number;
  edStart: number;
  edDur: number;
  channel: string;
  source: string;
}

function target(o: ElOpen): Target {
  const b = o.block?.mos;
  const own = !!b?.mosId && !o.obj;
  if (o.obj) {
    const x: MosObj = o.obj;
    return { kind: o.kind, xml: x.xml, slug: x.slug, objId: x.objId, metadata: x.metadata ?? [], proxy: x.proxy, thumb: x.thumb, dur: x.dur, tb: x.tb || 25, edStart: 0, edDur: 0, channel: b?.channel ?? '', source: '' };
  }
  if (own && b) {
    return { kind: (elKind(b.objId, b.kind) || o.kind) as ElementKind, xml: itemXml(o.block!), slug: b.slug, objId: b.objId, metadata: b.metadata ?? [], proxy: b.proxy, thumb: b.thumb, dur: b.dur, tb: b.tb || 25, edStart: b.edStart ?? 0, edDur: b.edDur ?? 0, channel: b.channel, source: '' };
  }
  return { kind: o.kind, xml: null, slug: b?.slug ?? '', objId: '', metadata: [], dur: b?.dur ?? 0, tb: b?.tb || 1, edStart: 0, edDur: 0, channel: b?.channel ?? '', source: o.source ?? b?.source ?? '' };
}

function ElementModal({ o }: { o: ElOpen }) {
  const tg = useMemo(() => target(o), [o]);
  const k = tg.kind;
  const E = EL[k];
  const isObj = !!tg.xml;
  /** Un objet qui remplit une place à fournir. */
  const fill = !!o.obj && !!o.block && !o.block.mos?.mosId;
  const g = isObj && k === 'CG' ? graphic({ metadata: tg.metadata }) : null;
  const timing = isObj && k === 'CG' ? gfxTiming({ metadata: tg.metadata }) : null;
  const places = useMos((x) => x.info?.places) ?? [];
  const sources = useSources((x) => x.sources);
  useEffect(() => {
    if (k === 'LIVE') loadSources();
  }, [k]);
  const [slug, setSlug] = useState(tg.slug);
  const [dur, setDur] = useState(() => (tg.dur && !isObj ? fmt(tg.dur / (tg.tb || 1)) : k === 'LIVE' && tg.source ? '1:00' : ''));
  const [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries((g?.fields ?? []).map((f) => [f.key, f.value])));
  const [holdOn, setHoldOn] = useState(() => (isObj ? (timing?.hold ?? 0) > 0 : !o.block || (tg.dur ?? 0) > 0));
  const [hold, setHold] = useState(() => fmt(isObj ? timing?.hold || 5 : tg.dur ? tg.dur / (tg.tb || 1) : 5));
  const tb = tg.tb || 25;
  const len = tg.dur / tb;
  const [inAt, setIn] = useState(tg.edStart / tb);
  const [outAt, setOut] = useState(tg.edDur ? (tg.edStart + tg.edDur) / tb : len);
  useMos((x) => x.info);
  const chans = k === 'VIDEO' ? players() : k === 'CG' && isObj ? outputs() : [];
  const [picked, setChannel] = useState(tg.channel);
  const channel = picked || chans[0]?.value || '';
  // La fin d'une vidéo dans Air (CUE par défaut).
  const [end, setEnd] = useState(() => airEnd(tg.metadata) || airEnd(o.block?.mos?.metadata) || 'CUE');
  const [place, setPlace] = useState('');
  const [testing, setTesting] = useState(false);
  // L'aperçu de Graphics suit les champs (un instant après la frappe).
  const [shown, setShown] = useState(fields);
  useEffect(() => {
    const id = setTimeout(() => setShown(fields), 350);
    return () => clearTimeout(id);
  }, [fields]);
  const gNow: Gfx | null = g ? { ...g, fields: g.fields.map((f) => ({ ...f, value: shown[f.key] ?? f.value })) } : null;
  const preview = gNow ? graphicPreview(gNow, 960) : null;
  const [broken, setBroken] = useState<string | null>(null);
  const holdSecs = parseDur(hold);
  const secs = dur.trim() ? parseDur(dur) : 0;
  const ok = (k !== 'CG' || !holdOn || holdSecs !== null) && (isObj || secs !== null);
  const close = () => openEl(null);
  const save = async () => {
    if (!ok) return;
    const story = o.story;
    const ch = chans.length ? channel : undefined;
    try {
      if (isObj) {
        const trimmed = (k === 'VIDEO' || k === 'AUDIO') && len > 0 && (inAt > 0.05 || outAt < len - 0.05);
        const title = k === 'CG' ? Object.values(fields).filter(Boolean).slice(0, 2).join(' — ') || slug : slug;
        const xml = editItemXml(tg.xml!, {
          slug: title,
          channel: ch,
          ...(k === 'VIDEO' ? { end } : {}),
          ...(k === 'VIDEO' || k === 'AUDIO' ? { edStart: trimmed ? inAt * tb : 0, edDur: trimmed ? Math.max(1, (outAt - inAt) * tb) : 0 } : {}),
          ...(k === 'CG' ? { fields, hold: holdOn ? (holdSecs ?? 0) : 0 } : {}),
        });
        if (o.block) await send([{ op: 'replaceMos', story, block: o.block.id, xml, kind: k }]);
        else await send([{ op: 'addMos', story, after: o.after ?? null, xml, kind: k }]);
      } else {
        const s = k === 'CG' ? (holdOn ? (holdSecs ?? 0) : 0) : (secs ?? 0);
        const title = slug.trim() || (k === 'LIVE' && tg.source ? (sources.find((x) => x.key === tg.source)?.label ?? '') : '');
        if (o.block) await send([{ op: 'setElement', story, block: o.block.id, slug: title, secs: s, source: tg.source, channel: ch, end: k === 'VIDEO' ? end : undefined }]);
        else {
          const r = await send([{ op: 'addElement', story, after: o.after ?? null, kind: k, slug: title, secs: s, source: tg.source, channel: ch, end: k === 'VIDEO' ? end : undefined }]);
          const rd = useLive.getState().rd?.id;
          if (k === 'VIDEO' && place && rd && r?.created[0]) await api('POST', `/api/rundowns/${rd}/places`, { story, block: r.created[0], connector: place, slug: title, secs: s });
        }
      }
      close();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const titleField = (
    <label>
      {t('Title')}
      <input autoFocus={!isObj} value={slug} onChange={(e) => setSlug(e.target.value)} />
    </label>
  );
  const chanField = chans.length > (k === 'CG' ? 1 : 0) && (
    <label>
      {k === 'VIDEO' ? t('Player') : t('Output')}
      <Dropdown value={channel} options={chans.map((c) => ({ value: c.value, label: c.label }))} onChange={setChannel} />
    </label>
  );
  const endField = k === 'VIDEO' && (
    <label>
      {t('End')}
      <Segmented className="nr-ends" value={end} onChange={setEnd} options={AIR_ENDS.map((m) => ({ value: m, label: m }))} />
    </label>
  );
  let side: React.ReactNode;
  let main: React.ReactNode = null;
  if (!isObj) {
    side = (
      <>
        {titleField}
        {k === 'CG' ? (
          <HoldBox on={holdOn} setOn={setHoldOn} hold={hold} setHold={setHold} anim={null} />
        ) : (
          <label>
            {t('Duration')}
            <input className="mono" value={dur} placeholder="1:20" onChange={(e) => setDur(e.target.value)} />
          </label>
        )}
        {k === 'VIDEO' && !o.block && places.length > 0 && (
          <label>
            {t('Source')}
            <Dropdown value={place} options={[{ value: '', label: 'MAM' }, ...places.map((p) => ({ value: p.id, label: p.name }))]} onChange={setPlace} />
          </label>
        )}
        {chanField}
        {endField}
      </>
    );
    if (k === 'LIVE' && tg.source)
      main = (
        <div className="nr-livebig">
          <SourceThumb source={tg.source} />
          <Badge>{sources.find((x) => x.key === tg.source)?.label ?? tg.source}</Badge>
        </div>
      );
  } else if (k === 'CG') {
    main = (
      <div className="nr-gprev">
        {preview && broken !== preview ? <img src={preview} alt="" draggable={false} onError={() => setBroken(preview)} /> : <Layers size={28} />}
        {gNow && graphicsOrigin() && (
          <button type="button" className="st-icon-btn" title={t('Test')} onClick={() => setTesting(true)}>
            <Play size={15} />
          </button>
        )}
      </div>
    );
    side = (
      <>
        {(g?.fields ?? []).map((f) => (
          <label key={f.key}>
            {f.label}
            {f.kind === 'boolean' ? (
              <Switch checked={fields[f.key] === 'true' || fields[f.key] === '1'} onChange={(v) => setFields({ ...fields, [f.key]: v ? 'true' : 'false' })} />
            ) : f.kind === 'image' || f.kind === 'table' ? (
              <input value={fields[f.key] ?? ''} readOnly />
            ) : (
              <input value={fields[f.key] ?? ''} onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })} />
            )}
          </label>
        ))}
        <HoldBox on={holdOn} setOn={setHoldOn} hold={hold} setHold={setHold} anim={timing && (timing.in || timing.out) ? timing : null} />
        {chanField}
      </>
    );
  } else {
    const url = mediaUrl({ objId: tg.objId }, tg.proxy);
    const thumb = mediaUrl({ objId: tg.objId }, tg.thumb);
    main = <Clip kind={k as 'VIDEO' | 'AUDIO'} url={url} thumb={thumb} len={len} fps={tb} inAt={inAt} outAt={outAt} setIn={setIn} setOut={setOut} />;
    const num = (v: number, set: (x: number) => void) => (
      <input
        key={v}
        className="mono"
        defaultValue={clock(v)}
        onBlur={(e) => {
          const x = parseClock(e.target.value);
          if (x !== null) set(x);
          else e.target.value = clock(v);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    );
    side = (
      <>
        {titleField}
        <label>
          In
          {num(inAt, (x) => setIn(Math.max(0, Math.min(x, outAt - 0.2))))}
        </label>
        <label>
          Out
          {num(outAt, (x) => setOut(Math.min(len || x, Math.max(x, inAt + 0.2))))}
        </label>
        <label>
          {t('Duration')}
          <input className="mono" value={clock(Math.max(0, outAt - inAt))} readOnly />
        </label>
        {chanField}
        {endField}
      </>
    );
  }
  const title = isObj ? t(E.label) : `${t(E.label)} · ${t('to supply')}`;
  return (
    <Modal
      title={title}
      icon={
        <span className={`k k-${k}`}>
          {isObj || tg.source ? <E.Icon size={16} /> : <CircleDashed size={16} />}
        </span>
      }
      wide={!!main}
      onClose={close}
      onSubmit={() => void save()}
      footer={
        <>
          <button type="button" className="st-btn" onClick={close}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!ok}>
            {o.block && !fill ? t('Save') : t('Add')}
          </button>
        </>
      }
    >
      {main ? (
        <div className="nr-elbody">
          <div className="nr-elmain">{main}</div>
          <div className="nr-elform">{side}</div>
        </div>
      ) : (
        <div className="nr-elform">{side}</div>
      )}
      {testing && gNow && <GraphicTest title={slug || tg.objId} g={gNow} onClose={() => setTesting(false)} />}
    </Modal>
  );
}

/** La fenêtre ouverte (une seule à la fois). */
export function ElementHost() {
  const o = useEl((s) => s.open);
  if (!o) return null;
  return <ElementModal key={`${o.story}|${o.block?.id ?? ''}|${o.obj?.objId ?? ''}|${o.source ?? ''}|${o.kind}`} o={o} />;
}

/** Rouvre un élément d'un sujet : l'objet (s'il vient d'un appareil) ou sa place à fournir. */
export function editElement(story: string, b: Block) {
  const m = b.mos;
  if (!m) return;
  openEl({ kind: (elKind(m.objId, m.kind) || 'VIDEO') as ElementKind, story, block: b });
}
