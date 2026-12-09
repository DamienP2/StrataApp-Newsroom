// Le conducteur imprimé : l'en-tête de l'émission, une ligne par sujet avec tout son contenu
// (textes, vidéos, sons, Graphics, directs), sa durée, son cumul et son heure ; les pauses en gris,
// le total et l'écart. Montré comme il sort : des feuilles A4 à l'italienne, les lignes réparties
// d'après leur hauteur (jamais coupées), l'en-tête des colonnes sur chacune.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { locale, t } from '@strata/ui';
import { useLive, type Block, type Rundown, type Story } from './live';
import { channelName, elKind, graphic, graphicPreview } from './mos';
import { callCfg, describe, hmOf, useCall } from './call';
import { loadSources, useSources } from './Media';
import { ShowLogo } from './Shows';
import { useShow } from './shows';
import { dayLabel, est, fmt, hms, mosSecs, onAir, pages } from './time';

/** Une vidéo ou un son : son nom, son lecteur, sa durée. */
function Media({ b }: { b: Block }) {
  const m = b.mos!;
  const d = mosSecs(b);
  return (
    <div className="pr-el">
      <b>{m.slug || m.objId || '—'}</b>
      <small>{[channelName(m.channel), d ? fmt(d) : ''].filter(Boolean).join(' · ')}</small>
    </div>
  );
}

/** Un invité Call : son nom, « Call · Direct · Canal 2 · 16:9 », l'ouverture et la fermeture du lien. */
function CallPaper({ b }: { b: Block }) {
  const m = b.mos!;
  const c = callCfg(m);
  const inv = useCall((x) => x.invites[c.id]);
  const opens = inv?.opens ?? c.opens;
  const closes = inv?.closes ?? c.closes;
  const d = mosSecs(b);
  const parts = describe(inv?.kind ?? c.kind, inv ? inv.target : c.target, inv?.fmt ?? c.fmt);
  return (
    <div className="pr-el">
      <b>{m.slug || c.name || '—'}</b>
      <small>{['Call', ...parts, d ? fmt(d) : ''].filter(Boolean).join(' · ')}</small>
      {opens !== null && closes !== null && (
        <small>
          {hmOf(opens)} → {hmOf(closes)}
        </small>
      )}
    </div>
  );
}

/** Un Graphics : son aperçu et ses données. */
function Gfx({ b }: { b: Block }) {
  const m = b.mos!;
  const g = graphic(m);
  const img = g ? graphicPreview(g, 320) : null;
  return (
    <div className="pr-el">
      {img && <img src={img} alt="" />}
      {g ? (
        g.fields
          .filter((f) => f.value && f.kind !== 'image' && f.kind !== 'table')
          .map((f) => (
            <small key={f.key}>
              {f.label || f.key} : <b>{f.value}</b>
            </small>
          ))
      ) : (
        <b>{m.slug || '—'}</b>
      )}
    </div>
  );
}

/** Une feuille : 297 × 210 mm, 10 mm de marge. */
const SHEET = { w: 297, h: 210, margin: 10 };
/** L'écart entre deux feuilles à l'écran (px). */
const GAP = 16;
/** La largeur des colonnes (%), la même sur chaque feuille. */
const COLS = [3.5, 4.5, 30, 11, 11, 11, 11, 5.5, 5.5, 7];

/** Les lignes de chaque feuille, d'après les hauteurs mesurées (`first` : l'en-tête de l'émission
 *  et la marge du tableau ; `foot` : le total et la signature, sur la dernière). */
function paginate(room: number, first: number, head: number, rows: number[], foot: number): number[][] {
  const pages: number[][] = [];
  let cur: number[] = [];
  let used = first + head;
  rows.forEach((h, i) => {
    if (cur.length && used + h > room) {
      pages.push(cur);
      cur = [];
      used = head;
    }
    cur.push(i);
    used += h;
  });
  if (used + foot > room && cur.length) {
    pages.push(cur);
    cur = [];
  }
  pages.push(cur);
  return pages;
}

export function Paper({ rd, stories, onClose }: { rd: Rundown; stories: Story[]; onClose: () => void }) {
  const show = useShow();
  const me = useLive((s) => s.me);
  const rate = useLive((s) => s.settings.readRate);
  const sources = useSources((x) => x.sources);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  useEffect(() => {
    if (stories.some((s) => s.blocks.some((b) => b.mos?.source))) loadSources();
  }, [stories]);
  const live = (k?: string) => (k ? (sources.find((x) => x.key === k)?.label ?? k) : '');
  const list = stories.filter((s) => !s.prep);
  const pg = pages(list);
  let at = rd.start;
  let cum = 0;
  let n = 0;
  const rows = list.map((s) => {
    if (s.seq) {
      return (
        <tr key={s.id} className="b sq">
          <td className="n">{pg.get(s.id)}</td>
          <td colSpan={9}>{(s.slug || t('Sequence')).toUpperCase()}</td>
        </tr>
      );
    }
    if (s.brk) {
      at += s.plan;
      cum += s.plan;
      return (
        <tr key={s.id} className="b">
          <td colSpan={7}>{s.slug || t('Break')}</td>
          <td className="n">{s.plan ? fmt(s.plan) : ''}</td>
          <td className="n">{fmt(cum)}</td>
          <td className="n">{hms(at - s.plan)}</td>
        </tr>
      );
    }
    const counted = onAir(s);
    const d = est(s, rate);
    const start = at;
    if (counted) {
      at += d;
      cum += d;
    }
    const of = (k: string) => s.blocks.filter((b) => b.mos && elKind(b.mos.objId, b.mos.kind) === k);
    const texts = s.blocks.filter((b) => !b.mos && (b.text.trim() || b.cam.trim()));
    return (
      <tr key={s.id}>
        <td className="n">{++n}</td>
        <td className="n">{counted ? pg.get(s.id) : '—'}</td>
        <td className="t">
          <b>{(s.slug || t('Untitled')).toUpperCase()}</b>
          <small>{s.jingle ? t('MEDIA') : [s.kind, s.presenter].filter(Boolean).join(' · ')}</small>
          {texts.map((b) => (
            <p key={b.id}>
              {b.cam.trim() && <em>{b.cam}</em>}
              {b.text}
            </p>
          ))}
        </td>
        <td>{of('VIDEO').map((b) => <Media key={b.id} b={b} />)}</td>
        <td>{of('AUDIO').map((b) => <Media key={b.id} b={b} />)}</td>
        <td>{of('CG').map((b) => <Gfx key={b.id} b={b} />)}</td>
        <td>
          {of('LIVE').map((b) => (
            <div key={b.id} className="pr-el">
              <b>{b.mos!.slug || live(b.mos!.source) || '—'}</b>
            </div>
          ))}
          {of('CALL').map((b) => (
            <CallPaper key={b.id} b={b} />
          ))}
        </td>
        <td className="n">{d ? fmt(d) : ''}</td>
        <td className="n">{counted ? fmt(cum) : ''}</td>
        <td className="n">{counted ? hms(start) : ''}</td>
      </tr>
    );
  });
  const gap = at - rd.end;
  const now = new Date();
  // Les mesures : la feuille cachée garde tout, ses hauteurs donnent la répartition.
  const measure = useRef<HTMLDivElement>(null);
  const [plan, setPlan] = useState<number[][] | null>(null);
  const [fonts, setFonts] = useState(0);
  const pxmm = 96 / 25.4;
  useLayoutEffect(() => {
    const el = measure.current;
    if (!el) return;
    const tb = el.querySelector('table');
    const trs = [...el.querySelectorAll<HTMLElement>('tbody > tr')];
    const sign = el.querySelector('.pr-sign');
    if (!tb || !sign) return;
    const top = el.getBoundingClientRect().top + SHEET.margin * pxmm;
    const t0 = tb.getBoundingClientRect();
    const tops = trs.map((r) => r.getBoundingClientRect().top);
    const head = (tops[0] ?? t0.bottom) - t0.top;
    const heights = tops.map((y, i) => (tops[i + 1] ?? t0.bottom) - y);
    const foot = sign.getBoundingClientRect().bottom - t0.bottom;
    // Un peu de marge pour l'arrondi de l'impression.
    const room = (SHEET.h - 2 * SHEET.margin) * pxmm - 2;
    const next = paginate(room, t0.top - top, head, heights, foot);
    setPlan((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  });
  useEffect(() => {
    void document.fonts?.ready.then(() => setFonts((n) => n + 1));
  }, []);
  void fonts;
  // À l'écran : les feuilles réduites à la largeur, sans défilement de côté.
  const back = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = back.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, (el.clientWidth - 32) / (SHEET.w * pxmm)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pxmm]);
  const topEl = <>
        <div className="pr-top">
          {show ? <ShowLogo show={show} size={64} /> : <span />}
          <h1>
            <small>{t('RUNDOWN')}</small>
            {rd.name}
          </h1>
          <dl>
            {!rd.template && (
              <>
                <dt>{t('Date')}</dt>
                <dd>{dayLabel(rd.day, locale())}</dd>
              </>
            )}
            <dt>{t('On air')}</dt>
            <dd>
              {hms(rd.start)} – {hms(rd.end)}
            </dd>
            {rd.room && (
              <>
                <dt>{t('Control room')}</dt>
                <dd>{rd.room}</dd>
              </>
            )}
            {!!(rd.presenters?.length || show?.presenters.length) && (
              <>
                <dt>{t('Presenters')}</dt>
                <dd>{(rd.presenters?.length ? rd.presenters : (show?.presenters ?? [])).join(', ')}</dd>
              </>
            )}
          </dl>
        </div>
  </>;
  const headEl = (
          <thead>
            <tr>
              <th className="n">{t('No.')}</th>
              <th className="n">{t('Page')}</th>
              <th className="s">{t('Story')}</th>
              <th className="m">{t('Video')}</th>
              <th className="m">{t('Sound')}</th>
              <th className="m">{t('Graphics')}</th>
              <th className="m">{t('Live')}</th>
              <th className="n">{t('Duration')}</th>
              <th className="n">{t('Cumulative')}</th>
              <th className="n">{t('Time')}</th>
            </tr>
          </thead>
  );
  const footEl = <>
        <div className="pr-foot">
          <span>
            {t('Total')}
            <b>{fmt(cum)}</b>
          </span>
          <span>
            {t('Planned end')}
            <b>{hms(at)}</b>
          </span>
          <span>
            {t('Over/under')}
            <b>{fmt(gap, true)}</b>
          </span>
        </div>
        <div className="pr-sign">
          <span>
            Strata Newsroom · {now.toLocaleDateString(locale())} {now.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })} · {me?.user.display || me?.user.name}
          </span>
        </div>
  </>;
  const table = (body: ReactNode) => (
    <table>
      <colgroup>
        {COLS.map((w, i) => (
          <col key={i} style={{ width: `${w}%` }} />
        ))}
      </colgroup>
      {headEl}
      <tbody>{body}</tbody>
    </table>
  );
  const sheets = plan ?? [rows.map((_, i) => i)];
  const sheetW = SHEET.w * pxmm;
  const sheetH = SHEET.h * pxmm;
  return createPortal(
    <div ref={back} className="pr-back">
      <div className="pr-bar">
        <button type="button" className="st-btn primary" onClick={() => window.print()}>
          <Printer size={14} /> {t('Print')}
        </button>
        <button type="button" className="st-btn" onClick={onClose}>
          <X size={14} /> {t('Close')}
        </button>
      </div>
      <div className="pr-sheets" style={{ width: sheetW * scale, height: (sheets.length * sheetH + (sheets.length - 1) * GAP) * scale }}>
        <div className="pr-stack" style={scale < 1 ? { transform: `scale(${scale})` } : undefined}>
          {sheets.map((idx, p) => (
            <div key={p} className="pr-page">
              {p === 0 && topEl}
              {(idx.length > 0 || p === 0) && table(idx.map((i) => rows[i]))}
              {p === sheets.length - 1 && footEl}
              <span className="pr-pn">
                {p + 1} / {sheets.length}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div ref={measure} className="pr-page pr-measure" aria-hidden="true">
        {topEl}
        {table(rows)}
        {footEl}
      </div>
    </div>,
    document.body,
  );
}
