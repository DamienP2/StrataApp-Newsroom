// Le prompteur : les sujets comptés à l'antenne, texte lu en grand, consignes et éléments MOS entre
// crochets. Celui qui a le droit de piloter fait défiler (bouton, Espace, flèches pour la vitesse,
// Page suivante / précédente pour changer de sujet, molette) ; les autres fenêtres du même
// conducteur — l'écran du plateau (`?screen=1&rd=…`), sur cette machine ou une autre — suivent.
// La position partagée est le sujet à la ligne de lecture et la part lue de ce sujet : elle tient
// quelle que soit la taille de l'écran. Le sujet qui passe à l'antenne vient à la ligne de lecture.
import { useEffect, useRef, useState } from 'react';
import { AArrowDown, AArrowUp, FlipHorizontal, Monitor, Pause, Play } from 'lucide-react';
import { Segmented, t } from '@strata/ui';
import { can, onPrompt, sendPrompt, useLive } from './live';
import { getPref, setPref } from './prefs';
import { fmt, mosSecs, onAir, overlay, pages } from './time';

/** Les tailles du texte (1 à 5). */
const SIZES = [0.7, 0.85, 1, 1.2, 1.45];

/** La ligne de lecture, en part de la hauteur. */
const LINE = 0.3;
/** La vitesse d'un cran (em par seconde). */
const STEP = 0.25;

interface Pos {
  story: string;
  at: number;
}

export function Prompter({ screen }: { screen?: boolean }) {
  const rd = useLive((s) => s.rd);
  const stories = useLive((s) => s.stories);
  const pilot = !screen && can('newsroom.prompter');
  const box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const y = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [mirror, setMirror] = useState(false);
  const [size, setSize] = useState<number>(() => Math.max(1, Math.min(SIZES.length, Number(getPref('promptSize')) || 3)));
  const st = useRef({ playing, speed, mirror, size, rd: rd?.id ?? '' });
  st.current = { playing, speed, mirror, size, rd: rd?.id ?? '' };
  /** Cette fenêtre pilote (on vient d'y toucher). */
  const lead = useRef(false);
  const last = useRef<Pos>({ story: '', at: 0 });

  const em = () => (text.current ? parseFloat(getComputedStyle(text.current).fontSize) : 40);
  const lineY = () => (box.current?.clientHeight ?? 0) * LINE;
  const clamp = (v: number) => Math.max(-lineY(), Math.min(v, (text.current?.scrollHeight ?? 0) - lineY()));
  const paint = () => {
    if (text.current) text.current.style.transform = `translateY(${-y.current}px)${st.current.mirror ? ' scaleX(-1)' : ''}`;
  };
  const anchor = (): Pos => {
    const at = y.current + lineY();
    let el: HTMLElement | null = null;
    for (const e of text.current?.querySelectorAll<HTMLElement>('[data-st]') ?? []) {
      if (e.offsetTop <= at || !el) el = e;
      else break;
    }
    if (!el) return { story: '', at: 0 };
    return { story: el.dataset.st!, at: Math.max(0, Math.min(1, (at - el.offsetTop) / Math.max(1, el.offsetHeight))) };
  };
  const place = (p: Pos): number | null => {
    const el = p.story ? text.current?.querySelector<HTMLElement>(`[data-st="${CSS.escape(p.story)}"]`) : null;
    return el ? el.offsetTop + p.at * el.offsetHeight - lineY() : null;
  };
  const share = () => {
    last.current = anchor();
    if (!pilot || !lead.current || !st.current.rd) return;
    const { playing: pl, speed: sp, mirror: mi, size: sz } = st.current;
    sendPrompt({ rd: st.current.rd, ...last.current, playing: pl, speed: sp, mirror: mi, size: sz });
  };
  const jump = (p: Pos) => {
    const v = place(p);
    if (v === null) return;
    y.current = clamp(v);
    paint();
    share();
  };

  // Le défilement, image par image ; la position partagée quatre fois par seconde.
  useEffect(() => {
    let raf = 0;
    let prev = performance.now();
    let sent = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - prev) / 1000);
      prev = now;
      if (st.current.playing) {
        y.current = clamp(y.current + st.current.speed * STEP * em() * dt);
        paint();
        if (now - sent > 250) {
          sent = now;
          share();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ce qu'une autre fenêtre pilote.
  useEffect(
    () =>
      onPrompt((p) => {
        lead.current = false;
        setPlaying(p.playing);
        setSpeed(p.speed || 1);
        setMirror(p.mirror);
        if (p.size) setSize(p.size);
        st.current = { ...st.current, playing: p.playing, speed: p.speed || 1, mirror: p.mirror, size: p.size || st.current.size };
        const v = place(p);
        if (v === null) return;
        const d = v - y.current;
        y.current = !p.playing || Math.abs(d) > em() * 1.5 ? v : y.current + d * 0.3;
        last.current = { story: p.story, at: p.at };
        paint();
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Un réglage changé ici : dit aux autres.
  useEffect(() => {
    paint();
    if (lead.current) share();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, mirror]);

  // La taille change : on garde l'endroit lu.
  useEffect(() => {
    setPref('promptSize', String(size));
    const v = place(last.current);
    if (v !== null) y.current = v;
    paint();
    if (lead.current) share();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size]);

  // Le sujet qui passe à l'antenne vient à la ligne de lecture.
  const air = rd?.air?.story;
  useEffect(() => {
    if (air) requestAnimationFrame(() => jump({ story: air, at: 0 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [air]);

  // L'écran change de taille : on garde l'endroit lu.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const v = place(last.current);
      if (v !== null) y.current = v;
      paint();
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const live = stories.filter((s) => onAir(s) && !s.jingle);
  const pg = pages(stories);
  const act = (f: () => void) => {
    lead.current = true;
    f();
  };
  const step = (dir: 1 | -1) => {
    const cur = anchor();
    const i = live.findIndex((s) => s.id === cur.story);
    const to = dir < 0 && cur.at > 0.05 ? live[i] : live[i + dir];
    if (to) act(() => jump({ story: to.id, at: 0 }));
  };

  // Les touches du pilote.
  useEffect(() => {
    if (!pilot) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, [contenteditable]')) return;
      if (e.key === ' ') act(() => setPlaying((p) => !p));
      else if (e.key === 'ArrowUp') act(() => setSpeed((v) => Math.min(4, v + 1)));
      else if (e.key === 'ArrowDown') act(() => setSpeed((v) => Math.max(1, v - 1)));
      else if (e.key === 'PageDown') step(1);
      else if (e.key === 'PageUp') step(-1);
      else if (e.key === 'Home') act(() => jump({ story: live[0]?.id ?? '', at: 0 }));
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const openScreen = () => {
    if (rd) window.open(`${location.pathname}?screen=1&rd=${encodeURIComponent(rd.id)}`, 'nr-prompter', 'popup,width=1280,height=720');
  };

  return (
    <section className={`nr-prompt${screen ? ' screen' : ''}`} onDoubleClick={screen ? () => void document.documentElement.requestFullscreen?.().catch(() => {}) : undefined}>
      {!screen && (
        <div className="nr-pbar">
          {pilot && (
            <>
              <button type="button" className="st-btn small" onClick={() => act(() => setPlaying((p) => !p))}>
                {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? t('Pause') : t('Scroll')}
              </button>
              <Segmented value={String(speed)} options={[1, 2, 3, 4].map((v) => ({ value: String(v), label: `×${v}` }))} onChange={(v) => act(() => setSpeed(Number(v)))} />
              <button type="button" className={`st-btn small${mirror ? ' on' : ''}`} onClick={() => act(() => setMirror((m) => !m))}>
                <FlipHorizontal size={14} /> {t('Mirror')}
              </button>
              <span className="st-btn-group">
                <button type="button" className="st-icon-btn" title={t('Smaller text')} disabled={size <= 1} onClick={() => act(() => setSize((v) => Math.max(1, v - 1)))}>
                  <AArrowDown size={15} />
                </button>
                <button type="button" className="st-icon-btn" title={t('Larger text')} disabled={size >= SIZES.length} onClick={() => act(() => setSize((v) => Math.min(SIZES.length, v + 1)))}>
                  <AArrowUp size={15} />
                </button>
              </span>
            </>
          )}
          <span className="sp" />
          <button type="button" className="st-btn small ghost" onClick={openScreen}>
            <Monitor size={14} /> {t('Screen')}
          </button>
        </div>
      )}
      <div
        className="nr-pscroll"
        ref={box}
        onWheel={(e) => {
          if (!pilot) return;
          lead.current = true;
          y.current = clamp(y.current + e.deltaY);
          paint();
          share();
        }}
      >
        <div className="nr-ptext" ref={text} style={{ '--ps': SIZES[size - 1] ?? 1 } as React.CSSProperties}>
          {live.map((s) => (
            <div key={s.id} data-st={s.id} className={`ps${air === s.id ? ' cur' : ''}`}>
              <h3>
                {pg.get(s.id)} · {s.slug || t('Untitled')}
              </h3>
              {s.blocks.map((b) =>
                b.kind === 'mos' && overlay(b) ? null : b.kind === 'mos' ? (
                  <i key={b.id}>
                    [{b.mos?.slug || b.mos?.objId}
                    {mosSecs(b) > 0 && ` · ${fmt(mosSecs(b))}`}]
                  </i>
                ) : (
                  <p key={b.id}>
                    {b.cam && <i>[{b.cam}]</i>}
                    {b.text}
                  </p>
                ),
              )}
            </div>
          ))}
        </div>
        <div className="nr-pline" />
      </div>
    </section>
  );
}
