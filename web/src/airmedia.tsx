// Ce qu'Air donne d'un de ses clips pour la lecture dans une page, lu d'ici (une autre origine du
// même serveur, avec les cookies : Air le permet à la rédaction) : où en est sa copie légère, ses
// images par seconde, les crêtes du son, la bande des vignettes, et le son de la tête de lecture
// (des grains à chaque déplacement, comme dans Air et LiveCut). Un autre plugin, ou un Air d'avant :
// rien de tout ça, la lecture simple d'avant.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface AirMedia {
  ready: boolean;
  progress: number;
  error: string | null;
  recording: boolean;
  fps?: number | null;
  /** Deux canaux, 0 à 255 (en dB). */
  peaks?: number[][] | null;
  strip?: { n: number; every: number } | null;
  version?: number;
}

/** Un clip d'Air : sa copie légère est `<Air>/api/clips/<id>/proxy.mp4`. */
export function airClip(url: string | null): { base: string; id: string } | null {
  if (!url) return null;
  try {
    const u = new URL(url, location.href);
    const m = /^\/api\/clips\/([^/]+)\/proxy\.mp4$/.exec(u.pathname);
    return m ? { base: u.origin, id: decodeURIComponent(m[1]) } : null;
  } catch {
    return null;
  }
}

const known = new Map<string, AirMedia>();

/** Ce qu'Air dit du clip de cette copie légère : suivi jusqu'à ce qu'elle soit prête. `undefined` :
 *  pas encore su ; `null` : pas un clip d'Air qui le dise (la lecture d'avant). */
export function useAirMedia(url: string | null): AirMedia | null | undefined {
  const clip = useMemo(() => airClip(url), [url]);
  const key = clip ? `${clip.base}|${clip.id}` : '';
  const [m, setM] = useState<AirMedia | null | undefined>(() => (clip ? known.get(key) : null));
  useEffect(() => {
    if (!clip) return setM(null);
    let gone = false;
    let h = 0;
    const ask = () =>
      fetch(`${clip.base}/api/clips/${encodeURIComponent(clip.id)}/media`, { credentials: 'include' })
        .then((r) => (r.ok ? (r.json() as Promise<AirMedia>) : null))
        .then((x) => {
          if (gone) return;
          if (x?.ready) known.set(key, x);
          setM(x);
          if (x && !x.ready && !x.error && !x.recording) h = window.setTimeout(ask, 700);
        })
        .catch(() => !gone && setM(null));
    void ask();
    return () => {
      gone = true;
      clearTimeout(h);
    };
  }, [clip, key]);
  return m;
}

const pending = new WeakMap<HTMLVideoElement, { sec: number; fast: boolean } | null>();

function apply(v: HTMLVideoElement, sec: number, fast: boolean) {
  // Glissé : une image clé si le saut est grand ; sinon à l'image près.
  if (fast && typeof v.fastSeek === 'function' && Math.abs(v.currentTime - sec) > 1) v.fastSeek(sec);
  else v.currentTime = sec;
}

/** Montre l'image de `ms` dans `v` : un seul seek à la fois, le dernier demandé gagne. */
export function seekVideo(v: HTMLVideoElement, ms: number, fast = false) {
  const sec = Math.max(0, ms) / 1000 + 0.0005;
  if (!pending.has(v))
    v.addEventListener('seeked', () => {
      const n = pending.get(v);
      if (!n) return;
      pending.set(v, null);
      apply(v, n.sec, n.fast);
    });
  if (v.seeking) return void pending.set(v, { sec, fast });
  pending.set(v, null);
  apply(v, sec, fast);
}

const SCRUB_RATE = 12000;
const GRAIN = 0.09;
/** Le son est demandé par quarts de seconde, gardés : repasser au même endroit ne redemande rien. */
const BLOCK = SCRUB_RATE / 4;
const KEEP = 240;

class Blocks {
  private got = new Map<number, Promise<Int16Array | null>>();
  constructor(private readonly url: string) {}
  get(k: number): Promise<Int16Array | null> {
    let p = this.got.get(k);
    if (!p) {
      p = fetch(`${this.url}?from=${k * BLOCK}&n=${BLOCK}`, { credentials: 'include' })
        .then(async (r) => (r.ok ? new Int16Array(await r.arrayBuffer()) : null))
        .catch(() => null);
      p.then((b) => b === null && this.got.delete(k));
      this.got.set(k, p);
      if (this.got.size > KEEP) this.got.delete(this.got.keys().next().value!);
    }
    return p;
  }
  async slice(a: number, n: number): Promise<Int16Array | null> {
    const k = Math.floor(a / BLOCK);
    const parts = await Promise.all(Array.from({ length: Math.floor((a + n - 1) / BLOCK) - k + 1 }, (_, i) => this.get(k + i)));
    if (!parts[0]) return null;
    const out = new Int16Array(n * 2);
    let at = 0;
    parts.forEach((b, i) => {
      if (!b) return;
      const from = i === 0 ? (a - k * BLOCK) * 2 : 0;
      const take = b.subarray(from, Math.min(b.length, from + (n * 2 - at)));
      out.set(take, at);
      at += take.length;
    });
    return at ? out.subarray(0, at) : null;
  }
}

/** Un grain du son du clip à chaque déplacement de la tête, dans `mix` (le dernier demandé gagne). */
export function useScrub(url: string | null, on: boolean, mix: React.RefObject<GainNode | null>) {
  const clip = useMemo(() => (on ? airClip(url) : null), [url, on]);
  const blocks = useMemo(() => (clip ? new Blocks(`${clip.base}/api/clips/${encodeURIComponent(clip.id)}/scrub.pcm`) : null), [clip]);
  const want = useRef(0);
  const last = useRef<{ src: AudioBufferSourceNode; g: GainNode } | null>(null);
  const fadeOut = (l: { src: AudioBufferSourceNode; g: GainNode }) => {
    const now = l.g.context.currentTime;
    l.g.gain.setValueAtTime(l.g.gain.value, now);
    l.g.gain.linearRampToValueAtTime(0, now + 0.006);
    try {
      l.src.stop(now + 0.008);
    } catch {
      /* déjà fini */
    }
  };
  const stop = useCallback(() => {
    want.current++;
    if (last.current) fadeOut(last.current);
    last.current = null;
  }, []);
  const play = useCallback(
    async (ms: number) => {
      const m = mix.current;
      if (!m || m.context.state !== 'running' || !blocks) return;
      const me = ++want.current;
      const n = Math.round(GRAIN * SCRUB_RATE);
      const a = Math.floor((Math.max(0, ms) / 1000) * SCRUB_RATE);
      void blocks.get(Math.floor(a / BLOCK) + 1);
      const raw = await blocks.slice(a, n);
      if (!raw || me !== want.current || mix.current !== m) return;
      const len = raw.length >> 1;
      if (!len) return;
      const ctx = m.context;
      const buf = ctx.createBuffer(2, len, SCRUB_RATE);
      const fade = Math.min(len >> 2, Math.round(0.006 * SCRUB_RATE));
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < len; i++) d[i] = (raw[i * 2 + c] / 32768) * Math.min(1, i / fade, (len - 1 - i) / fade);
      }
      if (last.current) fadeOut(last.current);
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      src.buffer = buf;
      src.connect(g).connect(m);
      src.start();
      last.current = { src, g };
    },
    [blocks, mix],
  );
  return useMemo(() => ({ play, stop }), [play, stop]);
}

/** La bande des vignettes de la piste image : `n` images d'Air côte à côte, chacune à sa place. */
export const Strip = memo(function Strip({ url, n, every, durMs }: { url: string; n: number; every: number; durMs: number }) {
  const box = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [img, setImg] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = box.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    let gone = false;
    const i = new Image();
    i.onload = () => !gone && setImg({ w: i.naturalWidth / n, h: i.naturalHeight });
    i.src = url;
    return () => {
      gone = true;
    };
  }, [url, n]);
  const tiles: React.ReactNode[] = [];
  if (img && size.w && size.h && durMs > 0) {
    const tw = (size.h * img.w) / img.h;
    const slots = Math.ceil(size.w / tw);
    for (let j = 0; j < slots; j++) {
      const k = Math.min(n - 1, Math.floor((((j + 0.5) * tw) / size.w) * (durMs / 1000) / every));
      tiles.push(<i key={j} style={{ left: j * tw, width: tw, backgroundImage: `url("${url}")`, backgroundSize: `${n * tw}px ${size.h}px`, backgroundPosition: `${-k * tw}px 0` }} />);
    }
  }
  return <span ref={box}>{tiles}</span>;
});

/** L'adresse de la bande d'un clip d'Air. */
export function stripUrl(url: string | null, m: AirMedia | null | undefined): string | null {
  const c = airClip(url);
  return c && m?.strip ? `${c.base}/api/clips/${encodeURIComponent(c.id)}/strip.jpg?v=${m.version ?? 0}` : null;
}
