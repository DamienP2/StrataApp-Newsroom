// La page d'arrivée des conducteurs : une grille, une ligne par émission (puis « Sans émission »),
// une colonne par jour sur huit jours à partir d'hier. Un clic ouvre le conducteur ; une case vide
// d'un jour où l'émission passe en crée un.
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, LayoutTemplate, ListOrdered, Plus, Search } from 'lucide-react';
import { locale, openContextMenu, t, type MenuEntry } from '@strata/ui';
import { can, loadList, open, setListFrom, useLive, type RundownInfo } from './live';
import { RundownDialog } from './Rundown';
import { ShowLogo } from './Shows';
import { useShows, type Show } from './shows';
import { useServerNow } from './parts';
import { addDays, daySecs, hm, today } from './time';

/** Pas encore fini : un jour à venir, ou aujourd'hui avant sa fin ; à l'antenne, toujours. */
export function isOpen(r: RundownInfo, day: string, now: number) {
  if (r.air) return true;
  if (!r.day) return false;
  if (r.day !== day) return r.day > day;
  const end = r.end < r.start ? r.end + 86400 : r.end;
  return end > now;
}

const DAYS = 8;

const dateOf = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/** Le jour de la semaine (0 : lundi), comme les jours d'une émission. */
const weekday = (day: string) => (dateOf(day).getDay() + 6) % 7;

/** « 6 – 13 décembre 2026 » */
function period(a: string, b: string, loc: string) {
  const x = dateOf(a);
  const y = dateOf(b);
  const full = (d: Date) => d.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric' });
  if (x.getFullYear() !== y.getFullYear()) return `${full(x)} – ${full(y)}`;
  if (x.getMonth() !== y.getMonth()) return `${x.toLocaleDateString(loc, { day: 'numeric', month: 'long' })} – ${full(y)}`;
  return `${x.getDate()} – ${full(y)}`;
}

function head(day: string, now: string, loc: string) {
  const d = dateOf(day);
  const name = day === now ? t('Today') : day === addDays(now, -1) ? t('Yesterday') : day === addDays(now, 1) ? t('Tomorrow') : d.toLocaleDateString(loc, { weekday: 'long' });
  return { name: name.charAt(0).toUpperCase() + name.slice(1), date: d.toLocaleDateString(loc, { day: 'numeric', month: 'short' }) };
}

function Cell({ r, named, past }: { r: RundownInfo; named: boolean; past: boolean }) {
  const [cls, dot, label] = r.air ? ['s-air', 'bad', 'On air'] : past ? ['s-done', '', 'Finished'] : r.sent ? ['s-sent', 'ok', 'In the control room'] : ['s-prep', '', 'In preparation'];
  return (
    <button type="button" className={`rc ${cls}`} title={t(label)} onClick={() => void open(r.id)}>
      {named && <b>{r.name}</b>}
      <span className="tm mono">
        {hm(r.start)} – {hm(r.end)}
      </span>
      <span className="ct">
        <i className={`st-dot ${dot}`} />
        {r.stories === 1 ? t('1 story') : t('{n} stories', { n: r.stories })}
      </span>
    </button>
  );
}

export function RundownList() {
  const list = useLive((s) => s.list);
  const shows = useShows((s) => s.list);
  const nowMs = useServerNow(5000);
  const now = today();
  const [from, setFrom] = useState(() => addDays(today(), -1));
  const [q, setQ] = useState('');
  const [dialog, setDialog] = useState<null | { template?: boolean; show?: string; day?: string }>(null);
  // L'antenne et les envois changent l'état : relus de temps en temps.
  useEffect(() => {
    const h = setInterval(() => void loadList(), 30_000);
    return () => clearInterval(h);
  }, []);
  useEffect(() => setListFrom(from), [from]);
  const days = Array.from({ length: DAYS }, (_, i) => addDays(from, i));
  const last = days[DAYS - 1];
  const secs = daySecs(nowMs);
  const manage = can('newsroom.manage');
  const loc = locale();
  const ql = q.trim().toLowerCase();
  const hit = (r: RundownInfo, sh?: Show) => !ql || r.name.toLowerCase().includes(ql) || (r.room ?? '').toLowerCase().includes(ql) || !!sh?.name.toLowerCase().includes(ql);
  const inRange = list.filter((r) => !r.template && r.day >= from && r.day <= last);
  const known = new Set(shows.map((s) => s.id));
  const loose = inRange.filter((r) => !r.show || !known.has(r.show)).filter((r) => hit(r));
  const rows: { show?: Show; list: RundownInfo[] }[] = shows
    .map((sh) => ({ show: sh, list: inRange.filter((r) => r.show === sh.id && hit(r, sh)) }))
    .filter((x) => !ql || x.list.length > 0);
  if (loose.length || !shows.length) rows.push({ list: loose });
  const templates = list.filter((r) => r.template);
  const tplMenu = (e: React.MouseEvent) => {
    const items: MenuEntry[] = templates.map((r) => ({ label: r.name, icon: <LayoutTemplate size={14} />, onClick: () => void open(r.id) }));
    if (manage) {
      if (items.length) items.push('sep');
      items.push({ label: t('New template'), icon: <Plus size={14} />, onClick: () => setDialog({ template: true }) });
    }
    if (!items.length) return;
    const b = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: b.left, clientY: b.bottom + 4 }, items);
  };
  return (
    <div className="nr-rdl">
      <div className="nr-rdl-head">
        <h1>{t('Rundowns')}</h1>
        <div className="wk">
          <button type="button" className="st-icon-btn ghost" title={t('Previous week')} onClick={() => setFrom(addDays(from, -7))}>
            <ChevronLeft size={16} />
          </button>
          <button type="button" className="st-btn small" onClick={() => setFrom(addDays(today(), -1))}>
            {t('Today')}
          </button>
          <button type="button" className="st-icon-btn ghost" title={t('Next week')} onClick={() => setFrom(addDays(from, 7))}>
            <ChevronRight size={16} />
          </button>
          <span className="rg">{period(from, last, loc)}</span>
        </div>
        <span className="st-spacer" />
        <label className="st-search">
          <Search size={14} />
          <input placeholder={t('Search')} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button type="button" className="st-btn ghost" onClick={tplMenu}>
          <LayoutTemplate size={15} /> {t('Templates')}
        </button>
        {manage && (
          <button type="button" className="st-btn primary" onClick={() => setDialog({})}>
            <Plus size={14} /> {t('New')}
          </button>
        )}
      </div>
      <div className="nr-grid">
        <div className="gr h">
          <div className="gs" />
          {days.map((d) => {
            const h = head(d, now, loc);
            return (
              <div key={d} className={`gc${d === now ? ' td' : ''}`}>
                <b>{h.name}</b>
                <span>{h.date}</span>
              </div>
            );
          })}
        </div>
        {rows.map(({ show, list: rds }) => (
          <div key={show?.id ?? ''} className={`gr${show ? '' : ' none'}`}>
            <div className="gs">
              {show ? (
                <ShowLogo show={show} size={30} />
              ) : (
                <span className="nr-logo ico">
                  <ListOrdered size={16} />
                </span>
              )}
              <b>{show ? show.name : t('Without show')}</b>
            </div>
            {days.map((d) => {
              const here = rds.filter((r) => r.day === d);
              const airs = !!show && !!show.days[weekday(d)] && d >= now;
              return (
                <div key={d} className={`gc${d === now ? ' td' : ''}`}>
                  {here.map((r) => (
                    <Cell key={r.id} r={r} named={!show || r.name !== show.name} past={!isOpen(r, now, secs)} />
                  ))}
                  {!here.length && airs && manage && !ql && (
                    <button type="button" className="rc add" title={t('New rundown')} onClick={() => setDialog({ show: show.id, day: d })}>
                      <Plus size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {dialog && <RundownDialog template={dialog.template} show={dialog.show} day={dialog.day} onClose={() => setDialog(null)} />}
    </div>
  );
}
