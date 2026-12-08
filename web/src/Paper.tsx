// Le conducteur imprimé : l'en-tête de l'émission, une ligne par sujet avec tout son contenu
// (textes, vidéos, sons, Graphics, directs), sa durée, son cumul et son heure ; les pauses en gris,
// le total et l'écart.
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { locale, t } from '@strata/ui';
import { useLive, type Block, type Rundown, type Story } from './live';
import { channelName, elKind, graphic, graphicPreview } from './mos';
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
        </td>
        <td className="n">{d ? fmt(d) : ''}</td>
        <td className="n">{counted ? fmt(cum) : ''}</td>
        <td className="n">{counted ? hms(start) : ''}</td>
      </tr>
    );
  });
  const gap = at - rd.end;
  const now = new Date();
  return createPortal(
    <div className="pr-back">
      <div className="pr-bar">
        <button type="button" className="st-btn primary" onClick={() => window.print()}>
          <Printer size={14} /> {t('Print')}
        </button>
        <button type="button" className="st-btn" onClick={onClose}>
          <X size={14} /> {t('Close')}
        </button>
      </div>
      <div className="pr-page">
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
        <table>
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
          <tbody>{rows}</tbody>
        </table>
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
      </div>
    </div>,
    document.body,
  );
}
