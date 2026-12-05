// Le conducteur imprimé : l'en-tête de l'émission, une ligne par sujet (sources, durée, cumul,
// heure), les pauses en gris, le total et l'écart.
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { locale, t } from '@strata/ui';
import { useLive, type Rundown, type Story } from './live';
import { elKind } from './mos';
import { ShowLogo } from './Shows';
import { useShow } from './shows';
import { dayLabel, est, fmt, hms, onAir, pages } from './time';

const SRC: Record<string, string> = { VIDEO: 'VID', CG: 'GFX', LIVE: 'DIR', AUDIO: 'SON' };

export function Paper({ rd, stories, onClose }: { rd: Rundown; stories: Story[]; onClose: () => void }) {
  const show = useShow();
  const me = useLive((s) => s.me);
  const rate = useLive((s) => s.settings.readRate);
  const list = stories.filter((s) => !s.prep);
  const pg = pages(list);
  let at = rd.start;
  let cum = 0;
  let n = 0;
  const rows = list.map((s) => {
    if (s.brk) {
      at += s.plan;
      cum += s.plan;
      return (
        <tr key={s.id} className="b">
          <td colSpan={6}>{s.slug || t('Break')}</td>
          <td className="n">{s.plan ? fmt(s.plan) : ''}</td>
          <td className="n">{fmt(cum)}</td>
          <td className="n">{hms(at - s.plan)}</td>
          <td />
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
    const items = s.blocks.filter((b) => b.mos);
    const srcs = [...new Set(items.map((b) => SRC[elKind(b.mos!.objId, b.mos!.kind)]).filter(Boolean))].join(' · ');
    const detail = items.map((b) => b.mos!.slug).filter(Boolean).join(' / ');
    return (
      <tr key={s.id}>
        <td className="n">{++n}</td>
        <td className="n">{counted ? pg.get(s.id) : '—'}</td>
        <td className="t">
          <b>{s.slug || t('Untitled')}</b>
          {detail && <small>{detail}</small>}
        </td>
        <td className="k">{s.kind}</td>
        <td>{s.presenter}</td>
        <td className="k">{srcs}</td>
        <td className="n">{d ? fmt(d) : ''}</td>
        <td className="n">{counted ? fmt(cum) : ''}</td>
        <td className="n">{counted ? hms(start) : ''}</td>
        <td className="o" />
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
            {(show?.presenters.length || rd.presenter) && (
              <>
                <dt>{t('Presenters')}</dt>
                <dd>{show?.presenters.length ? show.presenters.join(', ') : rd.presenter}</dd>
              </>
            )}
          </dl>
        </div>
        <table>
          <thead>
            <tr>
              <th className="n">{t('No.')}</th>
              <th className="n">{t('Page')}</th>
              <th>{t('Story')}</th>
              <th>{t('Type')}</th>
              <th>{t('Presenter')}</th>
              <th>{t('Sources')}</th>
              <th className="n">{t('Duration')}</th>
              <th className="n">{t('Cumulative')}</th>
              <th className="n">{t('Time')}</th>
              <th>{t('Notes')}</th>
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
