// Modifier une vidéo d'un sujet, comme dans Air : sa copie légère (celle des aperçus, faite par son
// plugin ; un loader tant qu'elle n'est pas prête) avec son son et son vumètre ; la règle, les pistes image et son (A1, A2), la tête de lecture, les poignées IN
// et OUT ; le transport, les timecodes ; le nom, la fin dans Air, l'écoute. « Enregistrer » renvoie
// l'élément changé (MOS replace) : points, nom, fin. Un clip d'Air se lit comme dans Air : sa bande
// de vignettes, ses crêtes, le son de la tête de lecture et les touches de LiveCut.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, ChevronFirst, ChevronLast, Film, Headphones, Link2, Pause, Play, StepBack, StepForward } from 'lucide-react';
import { Modal, VuLive, t, toast } from '@strata/ui';
import { send, type Block, type Story } from './live';
import { airClip, seekVideo, Strip, stripUrl, useAirMedia, useScrub } from './airmedia';
import { mediaUrl, ProxyLoader, useProxyWait } from './Media';
import { AIR_ENDS, airEnd, editItemXml, itemXml } from './mos';

const FAST = [1.5, 2, 4];

const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
/** hh:mm:ss:ii */
export function tc(ms: number, fps: number): string {
  const total = Math.max(0, Math.floor((ms * fps) / 1000 + 1e-6));
  const f = total % fps;
  const s = Math.floor(total / fps);
  return `${pad(s / 3600)}:${pad((s / 60) % 60)}:${pad(s % 60)}:${pad(f)}`;
}

/** Le volume du casque, gardé pour la fenêtre suivante. */
let phones = 0.8;

const sameOrigin = (url: string | null) => {
  if (!url) return false;
  try {
    return new URL(url, location.href).origin === location.origin;
  } catch {
    return false;
  }
};

/** Les crêtes des deux canaux du son (0 à 1), lues dans la page si le fichier se laisse lire. */
function usePeaks2(url: string | null, n = 480): number[][] | null {
  const [peaks, setPeaks] = useState<number[][] | null>(null);
  useEffect(() => {
    if (!url) return;
    const ctl = new AbortController();
    void (async () => {
      try {
        const r = await fetch(url, { signal: ctl.signal });
        if (!r.ok || Number(r.headers.get('content-length') ?? 0) > 80e6) return;
        const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await r.arrayBuffer());
        const chans = [0, Math.min(1, audio.numberOfChannels - 1)].map((c) => audio.getChannelData(c));
        const step = Math.max(1, Math.floor(chans[0].length / n));
        const out = chans.map((ch) => {
          const o: number[] = [];
          for (let i = 0; i < n; i++) {
            let m = 0;
            for (let j = i * step; j < Math.min(ch.length, (i + 1) * step); j += 8) m = Math.max(m, Math.abs(ch[j]));
            o.push(m);
          }
          return o;
        });
        const top = Math.max(0.01, ...out.flat());
        if (!ctl.signal.aborted) setPeaks(out.map((o) => o.map((x) => x / top)));
      } catch {
        /* pas de forme d'onde */
      }
    })();
    return () => ctl.abort();
  }, [url, n]);
  return peaks;
}

/** Le son de la vidéo par Web Audio (même origine, ou Air qui le permet) : crêtes des deux canaux
 *  et volume ; `mix` reçoit aussi les grains de la tête de lecture. */
function useMeter(video: React.RefObject<HTMLVideoElement | null>, on: boolean, again = 0) {
  const [read, setRead] = useState<(() => number[]) | null>(null);
  const gain = useRef<GainNode | null>(null);
  const mix = useRef<GainNode | null>(null);
  useEffect(() => {
    const v = video.current;
    if (!v || !on) return;
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(v);
    const split = ctx.createChannelSplitter(2);
    const g = ctx.createGain();
    const an = [0, 1].map(() => {
      const a = ctx.createAnalyser();
      a.fftSize = 2048;
      return a;
    });
    const m = ctx.createGain();
    src.connect(m);
    m.connect(split);
    an.forEach((a, i) => split.connect(a, i));
    m.connect(g).connect(ctx.destination);
    gain.current = g;
    mix.current = m;
    const buf = new Float32Array(2048);
    setRead(() => () =>
      an.map((a) => {
        a.getFloatTimeDomainData(buf);
        let p = 0;
        for (const x of buf) p = Math.max(p, Math.abs(x));
        return p;
      }),
    );
    const wake = () => void ctx.resume();
    addEventListener('pointerdown', wake, true);
    addEventListener('keydown', wake, true);
    return () => {
      removeEventListener('pointerdown', wake, true);
      removeEventListener('keydown', wake, true);
      gain.current = null;
      mix.current = null;
      setRead(null);
      void ctx.close();
    };
  }, [video, on, again]);
  return { read, gain, mix };
}

export function VideoEditor({ s, b, onClose }: { s: Story; b: Block; onClose: () => void }) {
  const m = b.mos!;
  const tb = m.tb || 25;
  const url = mediaUrl(m, m.proxy);
  // Un clip d'Air : ce qu'Air en dit (images par seconde, crêtes, bande) ; lu avec les cookies.
  const air = useAirMedia(url);
  const viaAir = !!airClip(url) && air !== null;
  const fps = air?.fps && Math.abs(air.fps - Math.round(air.fps)) < 0.01 ? Math.round(air.fps) : tb >= 10 && tb <= 120 ? Math.round(tb) : 25;
  const frame = 1000 / fps;
  const [durMs, setDurMs] = useState(m.tb ? (m.dur / m.tb) * 1000 : 0);
  const [label, setLabel] = useState(m.slug);
  const [inMs, setIn] = useState<number | null>(m.edStart ? (m.edStart / tb) * 1000 : null);
  const [outMs, setOut] = useState<number | null>(m.edDur ? (((m.edStart ?? 0) + m.edDur) / tb) * 1000 : null);
  const [mode, setMode] = useState(airEnd(m.metadata) || 'CUE');
  const [listen, setListen] = useState(true);
  const [vol, setVol] = useState(phones);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pos, setPosState] = useState(0);
  const posRef = useRef(0);
  const video = useRef<HTMLVideoElement>(null);
  const tl = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLSpanElement>(null);
  const tcRef = useRef<HTMLElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const local = sameOrigin(url);
  // La copie légère pas encore faite chez son plugin : le loader, et un nouvel essai.
  const px = useProxyWait(url);
  // Air d'avant (rien dit) : la vidéo relue sans les cookies.
  const vKey = air === null ? 1 : 0;
  const meter = useMeter(video, ready && (local || viaAir), vKey);
  const grain = useScrub(url, viaAir, meter.mix);
  const fromAir = air?.peaks;
  const mine = usePeaks2(air === null ? url : null);
  const peaks = useMemo(() => (fromAir ? fromAir.map((c) => c.map((v) => v / 255)) : mine), [fromAir, mine]);
  const strip = stripUrl(url, air);
  useEffect(() => {
    const h = setTimeout(() => view.current?.focus(), 50);
    return () => clearTimeout(h);
  }, []);
  // Le son entendu : écouté, au volume du casque.
  useEffect(() => {
    phones = vol;
    const v = video.current;
    if (meter.gain.current) meter.gain.current.gain.value = listen ? vol : 0;
    else if (v) {
      v.muted = !listen;
      v.volume = vol;
    }
  }, [listen, vol, meter.read, meter.gain, ready]);

  const setPos = useCallback((ms: number) => {
    posRef.current = ms;
    setPosState(ms);
  }, []);
  // La tête et le temps à chaque image ; arrêt sur OUT.
  const draw = useRef({ durMs, fps, outMs });
  draw.current = { durMs, fps, outMs };
  useEffect(() => {
    let id = 0;
    let last = '';
    let lastPos = -1;
    const paint = () => {
      const d = draw.current;
      const v = video.current;
      if (v && !v.paused) {
        const ms = v.currentTime * 1000;
        if (d.outMs != null && ms >= d.outMs - frame / 2) {
          v.pause();
          v.currentTime = d.outMs / 1000;
          posRef.current = d.outMs;
        } else posRef.current = ms;
        if (Math.abs(posRef.current - lastPos) > 240) {
          lastPos = posRef.current;
          setPosState(posRef.current);
        }
      }
      const h = headRef.current;
      const box = tl.current;
      if (h && box) {
        const f = d.durMs ? Math.min(1, Math.max(0, posRef.current / d.durMs)) : 0;
        h.style.transform = `translateX(${(54 + (box.clientWidth - 54) * f).toFixed(2)}px)`;
      }
      const txt = tc(posRef.current, d.fps);
      if (tcRef.current && txt !== last) tcRef.current.textContent = last = txt;
      id = requestAnimationFrame(paint);
    };
    id = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(id);
  }, [frame]);

  // La lecture en arrière (R) : image par image à intervalles (un navigateur ne lit pas à l'envers).
  const back = useRef(0);
  const rateRef = useRef(1);
  const stopBack = useCallback(() => {
    if (!back.current) return;
    clearInterval(back.current);
    back.current = 0;
    setPlaying(false);
  }, []);
  useEffect(() => () => clearInterval(back.current), []);
  // Une image demandée, avec son grain de son (pas deux fois au même point d'un glissé) ; `drop` :
  // lâché, à l'image près et sans grain.
  const lastAt = useRef<number | null>(null);
  const seek = useCallback(
    (ms: number, how?: 'drag' | 'drop', keep?: boolean) => {
      if (!keep) stopBack();
      const top = Math.max(0, durMs - frame);
      const f = Math.floor((Math.min(top, Math.max(0, ms)) * fps) / 1000 + 1e-6);
      const at = (f * 1000) / fps;
      const v = video.current;
      if (v) {
        const was = !v.paused;
        v.pause();
        seekVideo(v, at, how === 'drag');
        if (!was && (!how || (how === 'drag' && at !== lastAt.current))) void grain.play(at);
      }
      lastAt.current = at;
      setPos(at);
    },
    [durMs, frame, fps, setPos, grain, stopBack],
  );
  /** Lit à cette vitesse (1 : normale), depuis le IN si on est au OUT. */
  const play = useCallback(
    (r = 1) => {
      const v = video.current;
      if (!v || !ready) return;
      stopBack();
      rateRef.current = r;
      v.playbackRate = r;
      const p = posRef.current;
      if (outMs != null && p >= outMs - frame) seekVideo(v, inMs ?? 0);
      else if (p >= durMs - frame) seekVideo(v, 0);
      void v.play().catch(() => {});
    },
    [ready, stopBack, outMs, inMs, durMs, frame],
  );
  // Lecture / pause ; en lecture rapide ou en arrière : la vitesse normale, comme LiveCut.
  const toggle = useCallback(() => {
    const v = video.current;
    if (!v || !ready) return;
    if (back.current || (!v.paused && rateRef.current !== 1)) return play(1);
    if (!v.paused) return seek(v.currentTime * 1000);
    play(1);
  }, [ready, seek, play]);
  /** En avant (F) ou en arrière (R), plus vite à chaque appui : ×1,5, ×2, ×4. */
  const fast = useCallback(
    (dir: 1 | -1) => {
      const v = video.current;
      if (!v || !ready) return;
      const cur = back.current || !v.paused ? rateRef.current : 1;
      const now = Math.sign(cur) === dir ? Math.abs(cur) : 0;
      const r = dir * FAST[(FAST.indexOf(now) + 1) % FAST.length];
      if (r > 0) return play(r);
      stopBack();
      v.pause();
      rateRef.current = r;
      const every = Math.max(40, 1000 / fps / -r);
      const step = Math.max(1, Math.round((-r * fps * every) / 1000));
      setPlaying(true);
      back.current = window.setInterval(() => {
        const to = posRef.current - step * frame;
        const from = inMs ?? 0;
        if (to <= from) return seek(from);
        seek(to, undefined, true);
      }, every);
    },
    [ready, play, stopBack, seek, fps, frame, inMs],
  );
  /** Des secondes en avant ou en arrière ; la lecture continue si elle était en cours. */
  const jump = useCallback(
    (sec: number) => {
      const v = video.current;
      const was = !!v && !v.paused;
      seek(posRef.current + sec * 1000);
      if (was) play(rateRef.current > 0 ? rateRef.current : 1);
    },
    [seek, play],
  );
  const setInAt = useCallback(() => {
    const p = posRef.current;
    if (outMs != null && p >= outMs) return toast(t('The out point must be after the in point'), 'error');
    setIn(p > 0 ? p : null);
  }, [outMs]);
  const setOutAt = useCallback(() => {
    const p = posRef.current;
    if (inMs != null && p <= inMs) return toast(t('The out point must be after the in point'), 'error');
    setOut(p < durMs - frame ? p + frame : null);
  }, [inMs, durMs, frame]);

  // Le clavier de la fenêtre (pas dans le champ du nom).
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
      const p = posRef.current;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const toIn = () => seek(inMs ?? 0);
      const toOut = () => seek(outMs != null ? outMs - frame : durMs);
      // Ceux de LiveCut : K / Espace, J L et ↓ ↑ (10 s), ← → (une image), F R (vite), M (son), I O,
      // ⇧ I O (aller au point), ⌫ (efface les points) ; ⇧ ← → (1 s), Début / Fin (IN / OUT).
      const act: Record<string, () => void> = {
        ' ': toggle,
        k: toggle,
        l: () => jump(10),
        j: () => jump(-10),
        ArrowUp: () => jump(10),
        ArrowDown: () => jump(-10),
        f: () => fast(1),
        r: () => fast(-1),
        m: () => setListen((x) => !x),
        ArrowLeft: () => seek(p - (e.shiftKey ? 1000 : frame)),
        ArrowRight: () => seek(p + (e.shiftKey ? 1000 : frame)),
        ',': () => seek(p - frame),
        '.': () => seek(p + frame),
        Home: toIn,
        End: toOut,
        i: e.shiftKey ? toIn : setInAt,
        o: e.shiftKey ? toOut : setOutAt,
        Backspace: () => {
          setIn(null);
          setOut(null);
        },
      };
      const f = act[k];
      if (!f) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      f();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [toggle, seek, jump, fast, frame, inMs, outMs, durMs, setInAt, setOutAt]);

  // Les pistes : un clic ou un glissé déplace la tête ; les poignées, les points.
  const snap = (ms: number) => Math.round((Math.min(durMs, Math.max(0, ms)) * fps) / 1000) * (1000 / fps);
  const msAt = (x: number, lane: Element) => {
    const r = lane.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - r.left) / r.width)) * durMs;
  };
  const grab = (e: React.PointerEvent<HTMLElement>, set: (ms: number) => void) => {
    e.stopPropagation();
    e.preventDefault();
    const lane = e.currentTarget.closest('.air-lane');
    if (!lane) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => set(msAt(ev.clientX, lane));
    const up = () => {
      seek(posRef.current, 'drop');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    seek(msAt(e.clientX, e.currentTarget));
    grab(e, (ms) => seek(ms, 'drag'));
  };
  const vA = inMs ?? 0;
  const vB = outMs ?? durMs;
  const setV = (which: 'in' | 'out') => (ms: number) => {
    const x = snap(ms);
    if (which === 'in') {
      const p = x < vB - frame ? x : vB - frame;
      setIn(p > 0 ? p : null);
      seek(p, 'drag');
    } else {
      const p = x > vA + frame ? x : vA + frame;
      setOut(p < durMs - frame / 2 ? p : null);
      seek(p - frame, 'drag');
    }
  };
  const pct = (ms: number) => `${durMs ? Math.min(100, Math.max(0, (ms / durMs) * 100)) : 0}%`;
  const lane = (kind: 'v' | 'a', wave?: number[]) => (
    <div className={`air-lane ${kind}`} onPointerDown={scrub}>
      {kind === 'v' ? <span className="air-strip">{strip && air?.strip && <Strip url={strip} n={air.strip.n} every={air.strip.every} durMs={durMs} />}</span> : wave && <Wave peaks={wave} />}
      <span className="air-off" style={{ left: 0, width: pct(vA) }} />
      <span className="air-off" style={{ left: pct(vB), right: 0 }} />
      <span className="air-h" style={{ left: pct(vA) }} onPointerDown={(e) => (grab(e, setV('in')), seek(vA))} />
      <span className="air-h" style={{ left: pct(vB) }} onPointerDown={(e) => (grab(e, setV('out')), seek(vB - frame))} />
    </div>
  );

  const save = () => {
    const trimmed = inMs != null || outMs != null;
    const a = inMs ?? 0;
    const z = outMs ?? durMs;
    const xml = editItemXml(itemXml(b), {
      slug: label.trim(),
      edStart: trimmed ? (a / 1000) * tb : 0,
      edDur: trimmed ? Math.max(1, ((z - a) / 1000) * tb) : 0,
      end: mode,
    });
    void send([{ op: 'replaceMos', story: s.id, block: b.id, xml, kind: 'VIDEO' }]);
    onClose();
  };
  const usedMs = (outMs ?? durMs) - (inMs ?? 0);

  return (
    <Modal
      title={t('Edit')}
      wide
      onClose={onClose}
      onSubmit={save}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary">
            {t('Save')}
          </button>
        </>
      }
    >
      <div className="air-ed">
        <div ref={view} tabIndex={-1} className="air-ed-view" onClick={toggle}>
          {url ? (
            <video
              key={vKey}
              ref={video}
              src={url}
              crossOrigin={viaAir ? 'use-credentials' : undefined}
              preload="auto"
              playsInline
              poster={mediaUrl(m, m.thumb) ?? undefined}
              onLoadedMetadata={(e) => {
                px.onLoadedMetadata();
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0 && !durMs) setDurMs(d * 1000);
              }}
              onError={px.onError}
              onLoadedData={() => {
                setReady(true);
                seek(inMs ?? 0);
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => {
                // La tête tenue par la lecture (ou par le dernier point demandé, pas le seek en cours).
                setPlaying(false);
                setPos(posRef.current);
              }}
            />
          ) : (
            <Film size={26} className="air-ed-wait" />
          )}
          {url && !ready && <ProxyLoader />}
          <VuLive read={meter.read} names={['L', 'R']} overlay className="air-ed-vu" />
        </div>
        <div ref={tl} className="air-tl" role="slider" tabIndex={0} aria-label={t('Playhead')} aria-valuemin={0} aria-valuemax={durMs} aria-valuenow={pos}>
          <div className="air-trk">
            <span className="air-lab" />
            <Ruler durMs={durMs} />
          </div>
          <div className="air-trk">
            <span className="air-lab">
              <Film size={12} />V
            </span>
            {lane('v')}
          </div>
          {[0, 1].map((k) => (
            <div key={k} className="air-trk">
              <span className="air-lab">
                <AudioLines size={12} />A{k + 1}
              </span>
              {lane('a', peaks?.[k])}
            </div>
          ))}
          <span ref={headRef} className="air-tl-head" />
        </div>
        <div className="air-ed-bar">
          <b ref={tcRef} className="air-ed-tc mono" />
          <div className="air-ed-ctrls">
            <button type="button" className="st-icon-btn ghost" title="IN (Home)" onClick={() => seek(inMs ?? 0)}>
              <ChevronFirst size={16} />
            </button>
            <button type="button" className="st-icon-btn ghost" title="←" onClick={() => seek(posRef.current - frame)}>
              <StepBack size={16} />
            </button>
            <button type="button" className="st-icon-btn" title={t('Play / pause')} onClick={toggle} disabled={!ready}>
              {playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <button type="button" className="st-icon-btn ghost" title="→" onClick={() => seek(posRef.current + frame)}>
              <StepForward size={16} />
            </button>
            <button type="button" className="st-icon-btn ghost" title="OUT (End)" onClick={() => seek(outMs != null ? outMs - frame : durMs)}>
              <ChevronLast size={16} />
            </button>
          </div>
          <button type="button" className={`air-ed-pt${inMs != null ? ' on' : ''}`} title="I" onClick={setInAt} onContextMenu={(e) => (e.preventDefault(), setIn(null))}>
            <Film size={12} />
            IN <span className="mono">{inMs != null ? tc(inMs, fps) : '--:--:--:--'}</span>
          </button>
          <button type="button" className={`air-ed-pt${outMs != null ? ' on' : ''}`} title="O" onClick={setOutAt} onContextMenu={(e) => (e.preventDefault(), setOut(null))}>
            <Film size={12} />
            OUT <span className="mono">{outMs != null ? tc(outMs, fps) : '--:--:--:--'}</span>
          </button>
          <button type="button" className="st-icon-btn ghost" title={t('Sound linked to the picture')} disabled>
            <Link2 size={15} />
          </button>
          <span className="air-ed-pt">
            <AudioLines size={12} />
            IN <span className="mono">{tc(vA, fps)}</span>
          </span>
          <span className="air-ed-pt">
            <AudioLines size={12} />
            OUT <span className="mono">{tc(vB, fps)}</span>
          </span>
          <span className="air-ed-dur mono" title={t('Duration')}>
            {tc(Math.max(0, usedMs), fps)}
          </span>
        </div>
        <div className="air-ed-foot">
          <input aria-label={t('Name')} value={label} onChange={(e) => setLabel(e.target.value)} />
          <span role="group" aria-label={t('End')} className="nr-ams">
            {AIR_ENDS.map((x) => (
              <button key={x} type="button" className={`at m-${x.toLowerCase()}${mode === x ? ' on' : ''}`} onClick={() => setMode(x)}>
                {x}
              </button>
            ))}
          </span>
          <div className="air-solo">
            <button type="button" className={`air-ico${listen ? ' on' : ''}`} aria-label={t('Listen')} title={t('Listen')} onClick={() => setListen(!listen)}>
              <Headphones size={14} />
            </button>
            <input type="range" className="air-dim" min={0} max={1} step={0.01} value={vol} aria-label={t('Headphones')} title={`${Math.round(vol * 100)} %`} onChange={(e) => setVol(Number(e.target.value))} />
            <button type="button" className="air-clear-solo" disabled={!listen} onClick={() => setListen(false)}>
              CLEAR SOLO
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** Les crêtes d'un canal de son (0 à 1). */
const Wave = memo(function Wave({ peaks }: { peaks: number[] }) {
  let d = '';
  peaks.forEach((v, i) => {
    const h = Math.max(0.6, v * 15);
    d += `M${i} ${16 - h}h0.7v${h * 2}h-0.7z`;
  });
  return (
    <svg className="air-wave" viewBox={`0 0 ${peaks.length} 32`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} />
    </svg>
  );
});

/** La règle des temps au-dessus des pistes. */
const Ruler = memo(function Ruler({ durMs }: { durMs: number }) {
  const sec = durMs / 1000;
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((x) => sec / x <= 10) ?? 7200;
  const ticks: number[] = [];
  for (let x = 0; x <= sec + 1e-6 && durMs > 0; x += step) ticks.push(x);
  const fmt = (x: number) => (x >= 3600 ? `${Math.floor(x / 3600)}:` : '') + `${String(Math.floor(x / 60) % 60).padStart(2, '0')}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
  return (
    <div className="air-ruler">
      {ticks.map((x) => (
        <span key={x} className={x / sec > 0.93 && x > 0 ? 'end' : undefined} style={{ left: `${(x / sec) * 100}%` }}>
          {fmt(x)}
        </span>
      ))}
    </div>
  );
});
