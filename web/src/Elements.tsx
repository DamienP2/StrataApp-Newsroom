// La fenêtre d'un élément. Rouvert depuis un sujet : l'objet, son aperçu et ce qui s'en règle
// (champs et tenue d'un Graphics ; points d'entrée et de sortie, écoute et lecteur d'une vidéo ou
// d'un son). Depuis une place à fournir : à gauche ce qui peut la remplir, à droite l'élément
// choisi ; « Ajouter » le met à sa place.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronFirst, ChevronLast, Film, Layers, Library, Mic, Music, Pause, Phone, Play, Radio, Search, StepBack, StepForward, Volume1, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import { Dropdown, Modal, Segmented, Switch, t, toast } from '@strata/ui';
import { send, useLive, type Block, type ElementKind } from './live';
import { AIR_ENDS, airAudio, airEnd, allObjects, editItemXml, elKind, gfxAllowed, gfxTiming, graphic, graphicPreview, graphicsChannels, graphicsOrigin, itemXml, objKind, openEl, playerChannels, soundChannels, srcOf, SRC_LABEL, useEl, useMos, type ChannelOpt, type ElOpen, type Gfx, type MosObj } from './mos';
import { loadSources, mediaUrl, SourceThumb, useSources, type Source } from './Media';
import { showOf, useShow } from './shows';
import { fmt, parseDur } from './time';
import { airClip, type AirMedia } from './airmedia';

export const EL: Record<ElementKind, { label: string; Icon: LucideIcon }> = {
  VIDEO: { label: 'Video', Icon: Film },
  CG: { label: 'Graphics', Icon: Layers },
  AUDIO: { label: 'Sound', Icon: Mic },
  LIVE: { label: 'Live', Icon: Radio },
  CALL: { label: 'Call', Icon: Phone },
};

/** m:ss.d */
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`;
/** « 1:05.4 », « 65 » → secondes ; null si illisible. */
export function parseClock(v: string): number | null {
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

/** Les lecteurs son proposés (un média son) : ceux de la régie, sinon tous ; sans lecteur son, les
 *  lecteurs. */
export function sounds(): ChannelOpt[] {
  const all = soundChannels();
  if (!all.length) return players();
  const { rd, settings } = useLive.getState();
  const room = (settings.rooms ?? []).filter((r) => rd?.room && r.room === rd.room).map((r) => r.channel);
  const mine = all.filter((p) => room.includes(p.key));
  return mine.length ? mine : all;
}

/** L'icône d'un média : une vidéo, ou un son. */
export const jingleIcon = (k?: string): LucideIcon => (k === 'AUDIO' ? Music : Film);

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
export function usePeaks(url: string | null): number[] | null {
  const [peaks, setPeaks] = useState<number[] | null>(url ? (peaksCache.get(url) ?? null) : null);
  useEffect(() => {
    if (!url || peaksCache.has(url)) return;
    const ctl = new AbortController();
    void (async () => {
      try {
        // Un clip d'Air : ses crêtes, déjà faites (en dB, 0 à 255).
        const air = airClip(url);
        const m = air ? await fetch(`${air.base}/api/clips/${encodeURIComponent(air.id)}/media`, { credentials: 'include', signal: ctl.signal }).then((r) => (r.ok ? (r.json() as Promise<AirMedia>) : null), () => null) : null;
        if (m?.peaks?.[0]?.length) {
          const ch = m.peaks[0];
          const n = Math.min(120, ch.length);
          const step = ch.length / n;
          const out = Array.from({ length: n }, (_, i) => Math.max(...ch.slice(Math.floor(i * step), Math.floor((i + 1) * step)), 0) / 255);
          peaksCache.set(url, out);
          return setPeaks(out);
        }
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

/** Ce que la fenêtre montre : un objet (nouveau, ou l'élément d'un sujet). */
interface Target {
  kind: ElementKind;
  /** L'élément tel qu'il partira (un `<item>`). */
  xml: string;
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
}

function target(o: ElOpen): Target {
  const b = o.block?.mos;
  if (o.obj) {
    const x: MosObj = o.obj;
    return { kind: o.kind, xml: x.xml, slug: x.slug, objId: x.objId, metadata: x.metadata ?? [], proxy: x.proxy, thumb: x.thumb, dur: x.dur, tb: x.tb || 25, edStart: 0, edDur: 0, channel: b?.channel ?? '' };
  }
  const m = b!;
  return { kind: (elKind(m.objId, m.kind) || o.kind) as ElementKind, xml: itemXml(o.block!), slug: m.slug, objId: m.objId, metadata: m.metadata ?? [], proxy: m.proxy, thumb: m.thumb, dur: m.dur, tb: m.tb || 25, edStart: m.edStart ?? 0, edDur: m.edDur ?? 0, channel: m.channel };
}

/** L'élément tel qu'il part : son titre (pour Graphics, ses premiers champs), son canal, sa fin
 *  dans Air, ses points d'entrée et de sortie, les champs et la tenue de Graphics. */
function objXml(tg: Target, c: { slug: string; channel?: string; end: string; audio?: boolean; inAt: number; outAt: number; len: number; fields: Record<string, string>; hold: number }): string {
  const k = tg.kind;
  const tb = tg.tb || 25;
  const trimmed = (k === 'VIDEO' || k === 'AUDIO') && c.len > 0 && (c.inAt > 0.05 || c.outAt < c.len - 0.05);
  const title = k === 'CG' ? Object.values(c.fields).filter(Boolean).slice(0, 2).join(' — ') || c.slug : c.slug;
  return editItemXml(tg.xml, {
    slug: title,
    channel: c.channel,
    ...(k === 'VIDEO' ? { end: c.end, ...(c.audio !== undefined ? { audio: c.audio } : {}) } : {}),
    ...(k === 'VIDEO' || k === 'AUDIO' ? { edStart: trimmed ? c.inAt * tb : 0, edDur: trimmed ? Math.max(1, (c.outAt - c.inAt) * tb) : 0 } : {}),
    ...(k === 'CG' ? { fields: c.fields, hold: c.hold } : {}),
  });
}

const timeInput = (v: number, set: (x: number) => void) => (
  <input
    key={v}
    className="mono"
    defaultValue={clock(v)}
    onBlur={(e) => {
      const x = parseClock(e.target.value);
      if (x !== null) set(x);
      else e.target.value = clock(v);
    }}
    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), (e.target as HTMLInputElement).blur())}
  />
);

/** Un élément d'un sujet rouvert : son aperçu et ce qui s'en règle (champs et tenue d'un
 *  Graphics ; points d'entrée et de sortie, écoute et lecteur d'une vidéo ou d'un son). */
function ElementModal({ o }: { o: ElOpen }) {
  const tg = useMemo(() => target(o), [o]);
  const k = tg.kind;
  const E = EL[k];
  const g = k === 'CG' ? graphic({ metadata: tg.metadata }) : null;
  const timing = k === 'CG' ? gfxTiming({ metadata: tg.metadata }) : null;
  const [slug, setSlug] = useState(tg.slug);
  const [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries((g?.fields ?? []).map((f) => [f.key, f.value])));
  const [holdOn, setHoldOn] = useState(() => (timing?.hold ?? 0) > 0);
  const [hold, setHold] = useState(() => fmt(timing?.hold || 5));
  const tb = tg.tb || 25;
  const len = tg.dur / tb;
  const [inAt, setIn] = useState(tg.edStart / tb);
  const [outAt, setOut] = useState(tg.edDur ? (tg.edStart + tg.edDur) / tb : len);
  useMos((x) => x.info);
  const chans = k === 'VIDEO' ? players() : k === 'CG' ? outputs() : [];
  const [picked, setChannel] = useState(tg.channel);
  const channel = picked || chans[0]?.value || '';
  // La fin d'une vidéo dans Air (CUE par défaut).
  const [end, setEnd] = useState(() => airEnd(tg.metadata) || 'CUE');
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
  const ok = k !== 'CG' || !holdOn || holdSecs !== null;
  const close = () => openEl(null);
  const save = async () => {
    if (!ok) return;
    const xml = objXml(tg, { slug, channel: chans.length ? channel : undefined, end, inAt, outAt, len, fields, hold: holdOn ? (holdSecs ?? 0) : 0 });
    try {
      if (o.block) await send([{ op: 'replaceMos', story: o.story, block: o.block.id, xml, kind: k }]);
      else await send([{ op: 'addMos', story: o.story, after: o.after ?? null, xml, kind: k }]);
      close();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const chanField = chans.length > (k === 'CG' ? 1 : 0) && (
    <label>
      {k === 'VIDEO' ? t('Player') : t('Output')}
      <Dropdown value={channel} options={chans.map((c) => ({ value: c.value, label: c.label }))} onChange={setChannel} />
    </label>
  );
  let main: React.ReactNode;
  let side: React.ReactNode;
  if (k === 'CG') {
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
        <GfxFields g={g} fields={fields} setFields={setFields} />
        <HoldBox on={holdOn} setOn={setHoldOn} hold={hold} setHold={setHold} anim={timing && (timing.in || timing.out) ? timing : null} />
        {chanField}
      </>
    );
  } else {
    const url = mediaUrl({ objId: tg.objId }, tg.proxy);
    const thumb = mediaUrl({ objId: tg.objId }, tg.thumb);
    main = <Clip kind={k as 'VIDEO' | 'AUDIO'} url={url} thumb={thumb} len={len} fps={tb} inAt={inAt} outAt={outAt} setIn={setIn} setOut={setOut} />;
    side = (
      <>
        <label>
          {t('Title')}
          <input value={slug} onChange={(e) => setSlug(e.target.value)} />
        </label>
        <label>
          In
          {timeInput(inAt, (x) => setIn(Math.max(0, Math.min(x, outAt - 0.2))))}
        </label>
        <label>
          Out
          {timeInput(outAt, (x) => setOut(Math.min(len || x, Math.max(x, inAt + 0.2))))}
        </label>
        <label>
          {t('Duration')}
          <input className="mono" value={clock(Math.max(0, outAt - inAt))} readOnly />
        </label>
        {chanField}
        {k === 'VIDEO' && (
          <label>
            {t('End')}
            <Segmented className="nr-ends" value={end} onChange={setEnd} options={AIR_ENDS.map((m) => ({ value: m, label: m }))} />
          </label>
        )}
      </>
    );
  }
  return (
    <Modal
      title={t(E.label)}
      icon={
        <span className={`k k-${k}`}>
          <E.Icon size={16} />
        </span>
      }
      wide
      onClose={close}
      onSubmit={() => void save()}
      footer={
        <>
          <button type="button" className="st-btn" onClick={close}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!ok}>
            {o.block ? t('Save') : t('Add')}
          </button>
        </>
      }
    >
      <div className="nr-elbody">
        <div className="nr-elmain">{main}</div>
        <div className="nr-elform">{side}</div>
      </div>
      {testing && gNow && <GraphicTest title={slug || tg.objId} g={gNow} onClose={() => setTesting(false)} />}
    </Modal>
  );
}

/** Les champs d'un Graphics. */
function GfxFields({ g, fields, setFields }: { g: Gfx | null; fields: Record<string, string>; setFields: (f: Record<string, string>) => void }) {
  return (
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
    </>
  );
}

// ---------- Une place à fournir : choisir ce qui la remplit ----------

/** La dernière liste sans recherche : montrée tout de suite à la réouverture. */
let lastObjects: MosObj[] = [];

/** Les objets de tous les appareils : la dernière liste tout de suite, puis ceux des appareils
 *  relus à l'ouverture (le serveur les redemande), puis toutes les 15 s et quand on cherche. */
function useObjects(q: string, on: boolean) {
  const [list, setList] = useState<MosObj[]>(() => (q ? [] : lastObjects));
  const n = useMos((s) => s.info?.devices.reduce((a, d) => a + d.objects, 0) ?? 0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = (fresh = false) =>
      void allObjects(q, fresh)
        .then((l) => {
          if (!live) return;
          if (!q) lastObjects = l;
          setList(l);
        })
        .catch(() => {});
    const first = setTimeout(() => load(true), q ? 200 : 0);
    const again = setTimeout(load, 2500);
    const every = setInterval(load, 15_000);
    return () => {
      live = false;
      clearTimeout(first);
      clearTimeout(again);
      clearInterval(every);
    };
  }, [q, on, n]);
  return list;
}

function ObjCard({ o, kind, on, pick }: { o: MosObj; kind: ElementKind; on: boolean; pick: () => void }) {
  const g = kind === 'CG' ? graphic({ metadata: o.metadata ?? [] }) : null;
  const src = g ? graphicPreview(g, 360) : kind === 'VIDEO' ? mediaUrl(o, o.thumb) : null;
  const [broken, setBroken] = useState(false);
  const Icon = EL[kind].Icon;
  return (
    <button type="button" className={`nr-card${on ? ' on' : ''}`} title={o.description || o.slug} onClick={pick}>
      <span className={`nr-cthumb${kind === 'CG' ? ' gfx' : ''}${kind === 'AUDIO' ? ' k-AUDIO' : ''}`}>
        {src && !broken ? <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} /> : <Icon size={18} />}
        {kind !== 'CG' && <small className="tag">{t(SRC_LABEL[srcOf(o.objId)])}</small>}
        {kind !== 'CG' && o.dur > 0 && o.tb > 0 && <small>{fmt(o.dur / o.tb)}</small>}
      </span>
      <span className="cap">
        <span>{(kind === 'CG' ? o.slug.split(' — ').pop() : o.slug) || o.objId}</span>
      </span>
    </button>
  );
}

function SourceCard({ s, on, pick }: { s: Source; on: boolean; pick: () => void }) {
  return (
    <button type="button" className={`nr-card${on ? ' on' : ''}`} title={s.label} onClick={pick}>
      <span className="nr-cthumb k-LIVE">
        <SourceThumb source={s.key} />
        <small className="tag">{s.kind}</small>
      </span>
      <span className="cap">
        <span>{s.label}</span>
      </span>
    </button>
  );
}

/** Une vidéo ou un son lu en petit : l'image (ou le son), la tête, les points d'entrée et de sortie. */
function MiniClip({ kind, url, thumb, fps, inAt, outAt, len, onLen }: { kind: 'VIDEO' | 'AUDIO'; url: string | null; thumb: string | null; fps: number; inAt: number; outAt: number; len: number; onLen: (v: number) => void }) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [at, setAt] = useState(inAt);
  const [playing, setPlaying] = useState(false);
  const end = outAt > 0 ? outAt : len;
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const m = media.current;
      if (m) {
        setAt(m.currentTime);
        if (end > 0 && m.currentTime >= end) m.pause();
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, end]);
  // Un point changé : la tête y va.
  useEffect(() => {
    const m = media.current;
    if (m && !playing && m.readyState > 0) {
      m.currentTime = inAt;
      setAt(inAt);
    }
  }, [inAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = () => {
    const m = media.current;
    if (!m || !url) return;
    if (m.paused) {
      if (m.currentTime >= end - 0.05 || m.currentTime < inAt) m.currentTime = inAt;
      void m.play();
    } else m.pause();
  };
  const common = {
    ref: media,
    src: url ?? undefined,
    preload: 'metadata',
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const v = e.currentTarget;
      if (Number.isFinite(v.duration) && v.duration > 0) onLen(v.duration);
      v.currentTime = inAt;
    },
    onSeeked: (e: React.SyntheticEvent<HTMLMediaElement>) => setAt(e.currentTarget.currentTime),
    onPlay: () => setPlaying(true),
    onPause: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      setPlaying(false);
      setAt(e.currentTarget.currentTime);
    },
  };
  const pct = (x: number) => `${len > 0 ? Math.min(100, Math.max(0, (x / len) * 100)) : 0}%`;
  const Icon = EL[kind].Icon;
  return (
    <>
      <div className="nr-cv" onClick={toggle}>
        {kind === 'VIDEO' && url ? <video {...common} poster={thumb ?? undefined} playsInline /> : thumb ? <img src={thumb} alt="" /> : <Icon size={26} />}
        {kind === 'AUDIO' && url && <audio {...common} />}
        {url && !playing && (
          <span className="big">
            <Play size={20} />
          </span>
        )}
        <span className="tc">{tcode(Math.floor(at * fps + 0.001), fps)}</span>
      </div>
      <div
        className="nr-trim2"
        onPointerDown={(e) => {
          const m = media.current;
          if (!m || !len) return;
          const r = e.currentTarget.getBoundingClientRect();
          m.currentTime = Math.min(len, Math.max(0, ((e.clientX - r.left) / r.width) * len));
        }}
      >
        <span className="sel" style={{ left: pct(inAt), right: `calc(100% - ${pct(end)})` }} />
        <span className="at" style={{ left: pct(at) }} />
      </div>
    </>
  );
}

/** Ce qu'on règle de l'objet choisi, puis « Ajouter » : il remplace la place à fournir. */
function ObjSide({ o, obj, save }: { o: ElOpen; obj: MosObj; save: React.MutableRefObject<(() => Promise<void>) | null> }) {
  const tg = useMemo(() => target({ ...o, obj }), [o, obj]);
  const k = tg.kind;
  const ph = o.block!.mos!;
  const g = k === 'CG' ? graphic({ metadata: tg.metadata }) : null;
  const timing = k === 'CG' ? gfxTiming({ metadata: tg.metadata }) : null;
  const [slug, setSlug] = useState(ph.slug || tg.slug);
  const [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries((g?.fields ?? []).map((f) => [f.key, f.value])));
  const planned = ph.tb ? ph.dur / ph.tb : 0;
  const [holdOn, setHoldOn] = useState(() => (timing?.hold ?? 0) > 0 || planned > 0);
  const [hold, setHold] = useState(() => fmt(planned || timing?.hold || 5));
  const tb = tg.tb || 25;
  const [len, setLen] = useState(tg.dur / tb);
  const [inAt, setIn] = useState(0);
  const [outAt, setOut] = useState(tg.dur / tb);
  useMos((x) => x.info);
  const chans = k === 'VIDEO' ? players() : k === 'CG' ? outputs() : [];
  const [picked, setChannel] = useState(tg.channel);
  const channel = picked || chans[0]?.value || '';
  const [end, setEnd] = useState(() => airEnd(ph.metadata) || airEnd(tg.metadata) || 'CUE');
  const [shown, setShown] = useState(fields);
  useEffect(() => {
    const id = setTimeout(() => setShown(fields), 350);
    return () => clearTimeout(id);
  }, [fields]);
  const gNow: Gfx | null = g ? { ...g, fields: g.fields.map((f) => ({ ...f, value: shown[f.key] ?? f.value })) } : null;
  const preview = gNow ? graphicPreview(gNow, 640) : null;
  const [broken, setBroken] = useState<string | null>(null);
  const holdSecs = parseDur(hold);
  save.current = async () => {
    if (k === 'CG' && holdOn && holdSecs === null) return;
    const xml = objXml(tg, { slug, channel: chans.length ? channel : undefined, end, audio: airAudio(ph.metadata), inAt, outAt, len, fields, hold: holdOn ? (holdSecs ?? 0) : 0 });
    if (await send([{ op: 'replaceMos', story: o.story, block: o.block!.id, xml, kind: k }])) openEl(null);
  };
  const chanField = chans.length > (k === 'CG' ? 1 : 0) && (
    <label>
      {k === 'VIDEO' ? t('Player') : t('Output')}
      <Dropdown value={channel} options={chans.map((c) => ({ value: c.value, label: c.label }))} onChange={setChannel} />
    </label>
  );
  if (k === 'CG')
    return (
      <>
        <div className="nr-gprev">{preview && broken !== preview ? <img src={preview} alt="" draggable={false} onError={() => setBroken(preview)} /> : <Layers size={28} />}</div>
        <GfxFields g={g} fields={fields} setFields={setFields} />
        <HoldBox on={holdOn} setOn={setHoldOn} hold={hold} setHold={setHold} anim={timing && (timing.in || timing.out) ? timing : null} />
        {chanField}
      </>
    );
  const url = mediaUrl({ objId: tg.objId }, tg.proxy);
  const thumb = mediaUrl({ objId: tg.objId }, tg.thumb);
  return (
    <>
      <MiniClip
        kind={k as 'VIDEO' | 'AUDIO'}
        url={url}
        thumb={thumb}
        fps={tb}
        inAt={inAt}
        outAt={outAt}
        len={len}
        onLen={(v) => {
          if (Math.abs(v - len) < 0.05) return;
          if (!outAt || Math.abs(outAt - len) < 0.05 || outAt > v) setOut(v);
          setLen(v);
        }}
      />
      <label>
        {t('Title')}
        <input value={slug} onChange={(e) => setSlug(e.target.value)} />
      </label>
      <div className="three">
        <label>
          {t('In')}
          {timeInput(inAt, (x) => setIn(Math.max(0, Math.min(x, outAt - 0.2))))}
        </label>
        <label>
          {t('Out')}
          {timeInput(outAt, (x) => setOut(Math.min(len || x, Math.max(x, inAt + 0.2))))}
        </label>
        <label>
          {t('Duration')}
          <input className="mono" value={clock(Math.max(0, outAt - inAt))} readOnly />
        </label>
      </div>
      {chanField}
      {k === 'VIDEO' && (
        <label>
          {t('End')}
          <Segmented className="nr-ends" value={end} onChange={setEnd} options={AIR_ENDS.map((m) => ({ value: m, label: m }))} />
        </label>
      )}
    </>
  );
}

/** Un direct : la source choisie, son titre et sa durée. */
function LiveSide({ o, source, save }: { o: ElOpen; source: string; save: React.MutableRefObject<(() => Promise<void>) | null> }) {
  const ph = o.block!.mos!;
  const label = useSources((x) => x.sources.find((s) => s.key === source)?.label ?? source);
  const [slug, setSlug] = useState(ph.slug);
  const [dur, setDur] = useState(() => fmt(ph.tb ? ph.dur / ph.tb : 60));
  save.current = async () => {
    const secs = parseDur(dur);
    if (secs === null) return;
    if (await send([{ op: 'setElement', story: o.story, block: o.block!.id, slug: slug.trim() || label, secs, source, channel: ph.channel, end: '' }])) openEl(null);
  };
  return (
    <>
      <div className="nr-livebig">
        <SourceThumb source={source} />
      </div>
      <label>
        {t('Title')}
        <input value={slug} placeholder={label} onChange={(e) => setSlug(e.target.value)} />
      </label>
      <label>
        {t('Duration')}
        <input className="mono" value={dur} onChange={(e) => setDur(e.target.value)} />
      </label>
    </>
  );
}

/** La fenêtre d'une place à fournir : à gauche ce qui peut la remplir (les vidéos, les modèles
 *  Graphics de l'émission, les sons, les sources du Core), à droite l'élément choisi. */
function PickModal({ o }: { o: ElOpen }) {
  const ph = o.block!.mos!;
  const k = (ph.kind || o.kind) as ElementKind;
  const E = EL[k];
  const show = useShow();
  const [q, setQ] = useState('');
  const [src, setSrc] = useState<'' | 'ext' | 'med'>('');
  const [obj, setObj] = useState<MosObj | null>(null);
  const [source, setSource] = useState(ph.source ?? '');
  const save = useRef<(() => Promise<void>) | null>(null);
  const list = useObjects(q, k !== 'LIVE');
  const sources = useSources((x) => x.sources);
  useEffect(() => {
    if (k === 'LIVE') loadSources();
  }, [k]);
  const ql = q.trim().toLowerCase();
  const objs = list.filter((x) => objKind(x) === k && (k === 'CG' ? gfxAllowed(show?.graphics ?? [], x.objId) : !src || srcOf(x.objId) === src));
  const picked = k === 'LIVE' ? !!source : !!obj;
  const planned = ph.tb ? ph.dur / ph.tb : 0;
  const close = () => openEl(null);
  return (
    <Modal
      title={
        <>
          {ph.slug || t(E.label)}
          {planned > 0 && <span className="nr-pl">{fmt(planned)}</span>}
        </>
      }
      icon={
        <span className={`k k-${k}`}>
          <E.Icon size={16} />
        </span>
      }
      wide
      onClose={close}
      onSubmit={() => void save.current?.()}
      footer={
        <>
          <button type="button" className="st-btn" onClick={close}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!picked}>
            {t('Add')}
          </button>
        </>
      }
    >
      <div className="nr-pickbody">
        <div className="nr-pick">
          <div className="nr-picktools">
            <label className="nr-search">
              <Search size={14} />
              <input value={q} placeholder={t('Search')} onChange={(e) => setQ(e.target.value)} />
            </label>
            {(k === 'VIDEO' || k === 'AUDIO') && (
              <Segmented
                value={src}
                options={[
                  { value: '', label: t('All') },
                  { value: 'ext', label: t('Excerpts') },
                  { value: 'med', label: t('Media') },
                ]}
                onChange={(v) => setSrc(v as '' | 'ext' | 'med')}
              />
            )}
          </div>
          <div className="nr-pickgrid">
            {k === 'LIVE'
              ? sources.filter((s) => !ql || s.label.toLowerCase().includes(ql)).map((s) => <SourceCard key={s.key} s={s} on={s.key === source} pick={() => setSource(s.key)} />)
              : objs.map((x) => <ObjCard key={x.objId} o={x} kind={k} on={x.objId === obj?.objId} pick={() => setObj(x)} />)}
          </div>
        </div>
        <div className="nr-elform">
          {k === 'LIVE' && source ? (
            <LiveSide key={source} o={o} source={source} save={save} />
          ) : obj ? (
            <ObjSide key={obj.objId} o={o} obj={obj} save={save} />
          ) : (
            <div className="nr-cv none">
              <E.Icon size={26} />
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** La fenêtre ouverte (une seule à la fois). */
export function ElementHost() {
  const o = useEl((s) => s.open);
  if (!o) return null;
  const key = `${o.story}|${o.block?.id ?? ''}|${o.obj?.objId ?? ''}|${o.kind}`;
  // Une place à fournir (ou un direct) : on choisit ce qui la remplit.
  if (o.block?.mos && !o.block.mos.mosId && !o.obj) return <PickModal key={key} o={o} />;
  return <ElementModal key={key} o={o} />;
}

/** Rouvre un élément d'un sujet : l'objet (s'il vient d'un appareil) ou sa place à fournir. */
export function editElement(story: string, b: Block) {
  const m = b.mos;
  if (!m) return;
  openEl({ kind: (elKind(m.objId, m.kind) || 'VIDEO') as ElementKind, story, block: b });
}

/** La bibliothèque : les vidéos et les sons des appareils ; « Ajouter » rend celui choisi. */
export function LibraryPick({ kinds = ['VIDEO', 'AUDIO'], onPick, onClose }: { kinds?: ('VIDEO' | 'AUDIO')[]; onPick: (o: MosObj, kind: 'VIDEO' | 'AUDIO') => unknown; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [k, setK] = useState<'VIDEO' | 'AUDIO'>(kinds[0]);
  const [obj, setObj] = useState<MosObj | null>(null);
  const [len, setLen] = useState(0);
  const [busy, setBusy] = useState(false);
  const list = useObjects(q, true);
  const objs = list.filter((x) => objKind(x) === k);
  const E = EL[k];
  const pick = async () => {
    if (!obj || busy) return;
    setBusy(true);
    try {
      await onPick(obj, k);
    } finally {
      setBusy(false);
    }
  };
  const tb = obj?.tb || 25;
  return (
    <Modal
      title={t('Library')}
      icon={<Library size={16} />}
      wide
      onClose={onClose}
      onSubmit={() => void pick()}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!obj || busy}>
            {t('Add')}
          </button>
        </>
      }
    >
      <div className="nr-pickbody">
        <div className="nr-pick">
          <div className="nr-picktools">
            <label className="nr-search">
              <Search size={14} />
              <input value={q} placeholder={t('Search')} onChange={(e) => setQ(e.target.value)} />
            </label>
            {kinds.length > 1 && (
              <Segmented
                value={k}
                options={kinds.map((x) => ({ value: x, label: t(x === 'VIDEO' ? 'Video' : 'Sound') }))}
                onChange={(v) => {
                  setK(v as 'VIDEO' | 'AUDIO');
                  setObj(null);
                }}
              />
            )}
          </div>
          <div className="nr-pickgrid">
            {objs.map((x) => (
              <ObjCard key={x.objId} o={x} kind={k} on={x.objId === obj?.objId} pick={() => (setObj(x), setLen(x.dur / (x.tb || 25)))} />
            ))}
          </div>
        </div>
        <div className="nr-elform">
          {obj ? (
            <>
              <MiniClip key={obj.objId} kind={k} url={mediaUrl({ objId: obj.objId }, obj.proxy)} thumb={mediaUrl({ objId: obj.objId }, obj.thumb)} fps={tb} inAt={0} outAt={len} len={len} onLen={setLen} />
              <label>
                {t('Title')}
                <input value={obj.slug} readOnly />
              </label>
              <label>
                {t('Duration')}
                <input className="mono" value={fmt(len)} readOnly />
              </label>
            </>
          ) : (
            <div className="nr-cv none">
              <E.Icon size={26} />
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
