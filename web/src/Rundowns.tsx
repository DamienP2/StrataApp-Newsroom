// La page d'arrivée des conducteurs : ceux qui ne sont pas passés (par jour), ou les passés ; un
// clic ouvre le conducteur.
import { useEffect, useState } from 'react';
import { ChevronRight, LayoutTemplate, ListOrdered, Plus, Search } from 'lucide-react';
import { Badge, Empty, Segmented, locale, t } from '@strata/ui';
import { can, loadList, open, useLive, type RundownInfo } from './live';
import { RundownDialog } from './Rundown';
import { ShowLogo } from './Shows';
import { useShows } from './shows';
import { useServerNow } from './parts';
import { dayLabel, daySecs, hm, today } from './time';

/** Pas encore fini : un jour à venir, ou aujourd'hui avant sa fin ; à l'antenne, toujours. */
export function isOpen(r: RundownInfo, day: string, now: number) {
  if (r.air) return true;
  if (!r.day) return false;
  if (r.day !== day) return r.day > day;
  const end = r.end < r.start ? r.end + 86400 : r.end;
  return end > now;
}

export function RundownList() {
  const list = useLive((s) => s.list);
  const shows = useShows((s) => s.list);
  const nowMs = useServerNow();
  const [past, setPast] = useState<'open' | 'past'>('open');
  const [q, setQ] = useState('');
  const [dialog, setDialog] = useState<null | { template: boolean }>(null);
  // L'antenne et les envois changent l'état : relus de temps en temps.
  useEffect(() => {
    const h = setInterval(() => void loadList(), 30_000);
    return () => clearInterval(h);
  }, []);
  const day = today();
  const now = daySecs(nowMs);
  const ql = q.trim().toLowerCase();
  const rows = list
    .filter((r) => !r.template && isOpen(r, day, now) === (past === 'open'))
    .filter((r) => !ql || r.name.toLowerCase().includes(ql) || (r.room ?? '').toLowerCase().includes(ql));
  if (past === 'past') rows.reverse();
  const templates = past === 'open' ? list.filter((r) => r.template && (!ql || r.name.toLowerCase().includes(ql))) : [];
  const groups: { label: string; rows: RundownInfo[] }[] = [];
  for (const r of rows) {
    const label = r.day === day ? t('Today') : dayLabel(r.day, locale());
    if (groups[groups.length - 1]?.label !== label) groups.push({ label, rows: [] });
    groups[groups.length - 1].rows.push(r);
  }
  if (templates.length) groups.push({ label: t('Templates'), rows: templates });
  const row = (r: RundownInfo) => {
    const sh = shows.find((x) => x.id === r.show);
    return (
      <button key={r.id} type="button" className={`nr-rdl-row${r.air ? ' air' : ''}`} onClick={() => void open(r.id)}>
        {r.template ? <span className="nr-rdl-ico"><LayoutTemplate size={16} /></span> : sh ? <ShowLogo show={sh} size={30} /> : <span className="nr-rdl-ico"><ListOrdered size={16} /></span>}
        <b>{r.name}</b>
        <span className="mono">
          {hm(r.start)} – {hm(r.end)}
        </span>
        <span>{r.room || ''}</span>
        <span className="dim">{t('{n} stories', { n: r.stories })}</span>
        <span className="st">
          {r.air ? <Badge tone="bad">{t('On air')}</Badge> : r.sent ? <Badge tone="ok">{t('In the control room')}</Badge> : r.template ? null : <Badge>{t('In preparation')}</Badge>}
        </span>
        <ChevronRight size={14} className="dim" />
      </button>
    );
  };
  return (
    <div className="nr-rdl">
      <div className="nr-rdl-in">
        <div className="nr-rdl-head">
          <h1>{t('Rundowns')}</h1>
          <Segmented<'open' | 'past'>
            value={past}
            onChange={setPast}
            options={[
              { value: 'open', label: t('Open') },
              { value: 'past', label: t('Past') },
            ]}
          />
          <label className="st-search">
            <Search size={14} />
            <input placeholder={t('Search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {can('newsroom.manage') && (
            <button type="button" className="st-btn primary" onClick={() => setDialog({ template: false })}>
              <Plus size={14} /> {t('New')}
            </button>
          )}
        </div>
        {groups.map((g) => (
          <div key={g.label} className="nr-rdl-group">
            <div className="nr-rdl-day">{g.label}</div>
            {g.rows.map(row)}
          </div>
        ))}
        {!groups.length && <Empty icon={ListOrdered} text={t('No rundown')} />}
      </div>
      {dialog && <RundownDialog template={dialog.template} onClose={() => setDialog(null)} />}
    </div>
  );
}
