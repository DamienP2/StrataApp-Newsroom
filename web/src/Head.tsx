// L'en-tête du conducteur, sur toute la largeur. En haut : la grille, l'émission, l'édition
// d'avant et d'après, l'horaire, la régie, les présentateurs, le minutage, l'antenne, l'envoi.
// Dessous : l'affichage (éléments pas prêts, suivre l'antenne, taille du texte) puis les actions.
import { useEffect, useRef, useState } from 'react';
import {
  ALargeSmall,
  AlertTriangle,
  Check,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock4,
  Copy,
  CopyPlus,
  FileCode,
  Film,
  History as HistoryIcon,
  LayoutGrid,
  LayoutTemplate,
  LocateFixed,
  Plus,
  Printer,
  SlidersHorizontal,
  Square,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { Badge, confirmDialog, locale, openContextMenu, t, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { useDirectory, watchDirectory } from './directory';
import { HistoryDialog } from './History';
import { can, open, roomNames, send, useLive, type Rundown, type Story } from './live';
import { MediaList } from './Media';
import { Paper } from './Paper';
import { Avatar, gapCls, useServerNow } from './parts';
import { PeoplePop, type PersonOpt } from './Pop';
import { CopyDialog, RundownDialog, exportXml, timed } from './Rundown';
import { SendButton } from './Send';
import { ShowLogo } from './Shows';
import { useShow } from './shows';
import { dayLabel, daySecs, est, fmt, hm, hms, onAir } from './time';

export interface DeskView {
  todoOnly: boolean;
  setTodoOnly: (v: boolean) => void;
  size: '' | 'l' | 'xl';
  setSize: (v: '' | 'l' | 'xl') => void;
  follow: boolean;
  setFollow: (v: boolean) => void;
}

/** Un élément pas prêt : à fournir, ou que son appareil dit pas prêt ou en erreur. */
export const hasPending = (s: Story) => s.blocks.some((b) => !!b.mos && (!b.mos.mosId || ['NOT READY', 'ERROR'].includes(b.mos.status.toUpperCase())));

/** À l'antenne, la fin et l'écart d'après l'heure : le reste du sujet en cours puis les suivants. */
function LiveEnd({ rd, stories, rate }: { rd: Rundown; stories: Story[]; rate: number }) {
  const now = useServerNow(1000);
  const air = rd.air!;
  const cur = stories.find((x) => x.id === air.story && onAir(x));
  const after = stories.filter(timed);
  const j = after.findIndex((x) => x.id === air.story);
  const rest = Math.max(0, (cur ? est(cur, rate) : 0) - (now - air.since) / 1000) + after.slice(j + 1).reduce((n, s) => n + est(s, rate), 0);
  let end = daySecs(now) + rest;
  if (end < rd.start - 43200) end += 86400;
  const diff = end - rd.end;
  return (
    <>
      <div>
        {t('Over/under')}
        <b className={gapCls(diff)}>{fmt(diff, true)}</b>
      </div>
      <div>
        {t('Ends')}
        <b>{hms(end)}</b>
      </div>
    </>
  );
}

/** L'édition d'avant et d'après de la même émission (sinon du même nom). */
function useSiblings(rd: Rundown) {
  const list = useLive((s) => s.list);
  const same = list
    .filter((r) => !r.template && r.id !== rd.id && (rd.show ? r.show === rd.show : !r.show && r.name === rd.name))
    .sort((a, b) => (a.day === b.day ? a.start - b.start : a.day < b.day ? -1 : 1));
  const before = (r: { day: string; start: number }) => r.day < rd.day || (r.day === rd.day && r.start < rd.start);
  return { prev: same.filter(before).at(-1), next: same.find((r) => !before(r)) };
}

export function RundownHead({ view }: { view: DeskView }) {
  const rd = useLive((s) => s.rd)!;
  const stories = useLive((s) => s.stories);
  const rate = useLive((s) => s.settings.readRate);
  const rooms = roomNames(useLive((s) => s.settings));
  const people = useDirectory((x) => x.people);
  const show = useShow();
  const { prev, next } = useSiblings(rd);
  const [dialog, setDialog] = useState<null | { kind: 'new' | 'edit' | 'template'; from?: string }>(null);
  const [copy, setCopy] = useState<string[] | null>(null);
  const [hist, setHist] = useState(false);
  const [media, setMedia] = useState(false);
  const [paper, setPaper] = useState(false);
  const [pres, setPres] = useState(false);
  const presRef = useRef<HTMLDivElement>(null);
  useEffect(watchDirectory, []);
  const build = can('newsroom.rundown');
  const manage = can('newsroom.manage');
  const ready = stories.filter((x) => !x.prep);
  const counted = ready.filter(timed);
  const planned = counted.reduce((n, s) => n + s.plan, 0);
  const total = counted.reduce((n, s) => n + est(s, rate), 0);
  const diff = total - (rd.end - rd.start);
  const todoCount = ready.filter((x) => !x.brk && hasPending(x)).length;
  const sent = !!(rd.mos && rd.sentAt);
  const presenters = rd.presenters ?? [];
  const setPresenters = (v: string[]) => void send([{ op: 'patchRundown', presenters: v }]);
  const edit = build ? () => setDialog({ kind: 'edit' }) : undefined;
  const roomMenu = (e: React.MouseEvent) => {
    const items: MenuEntry[] = ['', ...new Set([...rooms, rd.room ?? ''].filter(Boolean))].map((r) => ({
      label: r || '—',
      icon: (rd.room ?? '') === r ? <Check size={14} /> : <span style={{ width: 14 }} />,
      onClick: () => void send([{ op: 'patchRundown', room: r }]),
    }));
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, items);
  };
  // Les présentateurs de l'émission (et ceux du conducteur), puis le reste de l'annuaire.
  const mine = [...new Set([...(show?.presenters ?? []), ...presenters])];
  const rest: PersonOpt[] = [...people]
    .filter((p) => !mine.includes(p.name))
    .sort((a, b) => Number(b.role === 'presenter') - Number(a.role === 'presenter') || a.name.localeCompare(b.name))
    .map((p) => ({ name: p.name, note: p.title || undefined }));
  const remove = async () => {
    if (!(await confirmDialog({ title: t('Delete {name}?', { name: rd.name }), confirm: t('Delete'), danger: true }))) return;
    await api('DELETE', `/api/rundowns/${rd.id}`).catch(() => undefined);
    await open(null);
  };
  const storyIds = ready.filter((x) => !x.brk).map((x) => x.id);
  const sizes = [
    ['', 'Normal', 12],
    ['l', 'Large', 13.5],
    ['xl', 'Very large', 15],
  ] as const;
  return (
    <div className="nr-ph">
      <div className="nr-ph1">
        <button type="button" className="nr-ib b" title={t('Rundowns')} onClick={() => void open(null)}>
          <LayoutGrid size={16} />
        </button>
        <div className="id">
          {show ? (
            <ShowLogo show={show} size={30} />
          ) : (
            <span className="nr-logo ico" style={{ width: 30, height: 30, borderRadius: 7 }}>
              <LayoutTemplate size={15} />
            </span>
          )}
          <button type="button" className="name" title={t('Name and times')} disabled={!edit} onClick={edit}>
            {rd.name}
          </button>
          {rd.template && <Badge>{t('TEMPLATE')}</Badge>}
        </div>
        {!rd.template && (
          <div className="date">
            <button type="button" className="nr-ib" title={t('Previous')} disabled={!prev} onClick={() => prev && void open(prev.id)}>
              <ChevronLeft size={15} />
            </button>
            <button type="button" className="nr-chip2" disabled={!edit} onClick={edit}>
              <CalendarDays size={13} /> {dayLabel(rd.day, locale())}
            </button>
            <button type="button" className="nr-ib" title={t('Next')} disabled={!next} onClick={() => next && void open(next.id)}>
              <ChevronRight size={15} />
            </button>
          </div>
        )}
        <button type="button" className="nr-chip2 mono" title={t('Name and times')} disabled={!edit} onClick={edit}>
          <Clock4 size={13} /> {hm(rd.start)}–{hm(rd.end)}
        </button>
        <button type="button" className="nr-chip2" title={t('Control room')} disabled={!build || sent} onClick={roomMenu}>
          <SlidersHorizontal size={13} /> {rd.room || t('Control room')}
          {build && !sent && <ChevronDown size={13} className="cv" />}
        </button>
        <div ref={presRef} className={`nr-grp${pres ? ' open' : ''}${presenters.length > 2 ? ' many' : ''}`} title={t('Presenters')}>
          <UserRound size={13} />
          {presenters.map((n) => (
            <span key={n} className="nr-pp" title={n}>
              <Avatar id={n} name={n} size={20} />
              <span className="nm">{n}</span>
              {build && (
                <button type="button" className="x" title={t('Remove')} onClick={() => setPresenters(presenters.filter((x) => x !== n))}>
                  <X size={12} />
                </button>
              )}
            </span>
          ))}
          {build && (
            <button type="button" className="add" title={t('Add')} onClick={() => setPres(!pres)}>
              <Plus size={13} />
            </button>
          )}
        </div>
        <div className="nr-tm">
          <div>
            {t('Planned')}
            <b>{fmt(planned)}</b>
          </div>
          <div>
            {t('Est.')}
            <b>{fmt(total)}</b>
          </div>
          {rd.air ? (
            <LiveEnd rd={rd} stories={stories} rate={rate} />
          ) : (
            <>
              <div>
                {t('Over/under')}
                <b className={gapCls(diff)}>{fmt(diff, true)}</b>
              </div>
              <div>
                {t('Ends')}
                <b>{hms(rd.start + total)}</b>
              </div>
            </>
          )}
        </div>
        {!rd.template && can('newsroom.air') && (
          <button type="button" className={`nr-air${rd.air ? ' on' : ''}`} onClick={() => void send([{ op: rd.air ? 'airStop' : 'airStart' }])}>
            {rd.air ? <Square size={13} /> : <CircleDot size={14} />} <span className="lb">{rd.air ? t('End of broadcast') : t('Go on air')}</span>
          </button>
        )}
        {!rd.template && <SendButton rd={rd} stories={stories} />}
      </div>
      <div className="nr-ph2">
        <button type="button" className={`nr-tg${view.todoOnly ? ' on' : ''}`} title={t('Items not ready')} disabled={!todoCount && !view.todoOnly} onClick={() => view.setTodoOnly(!view.todoOnly)}>
          <AlertTriangle size={13} /> {todoCount}
        </button>
        {!rd.template && (
          <button type="button" className={`nr-tg${view.follow ? ' on' : ''}`} onClick={() => view.setFollow(!view.follow)}>
            <LocateFixed size={13} /> {t('Follow the air')}
          </button>
        )}
        <div className="nr-seg" title={t('Text size')}>
          <ALargeSmall size={14} />
          {sizes.map(([v, label, px]) => (
            <button key={v} type="button" className={view.size === v ? 'on' : ''} style={{ fontSize: px }} title={t(label)} onClick={() => view.setSize(v)}>
              A
            </button>
          ))}
        </div>
        <span className="st-spacer" />
        <button type="button" className="nr-tg" onClick={() => setMedia(true)}>
          <Film size={13} /> {t('Media')}
        </button>
        <button type="button" className="nr-tg" title={t('Print')} onClick={() => setPaper(true)}>
          <Printer size={13} /> PDF
        </button>
        <button type="button" className="nr-tg" title={t('Export XML')} onClick={() => exportXml(rd, stories)}>
          <FileCode size={13} /> XML
        </button>
        <span className="nr-vsep" />
        <button type="button" className="nr-ib" title={t('History')} onClick={() => setHist(true)}>
          <HistoryIcon size={15} />
        </button>
        {manage && (
          <button type="button" className="nr-ib" title={t('Duplicate')} onClick={() => setDialog({ kind: 'new', from: rd.id })}>
            <Copy size={15} />
          </button>
        )}
        {build && (
          <button type="button" className="nr-ib" title={t('Copy the stories to…')} disabled={!storyIds.length} onClick={() => setCopy(storyIds)}>
            <CopyPlus size={15} />
          </button>
        )}
        {manage && !rd.template && (
          <button type="button" className="nr-ib" title={t('Save as a template')} onClick={() => setDialog({ kind: 'template', from: rd.id })}>
            <LayoutTemplate size={15} />
          </button>
        )}
        {manage && (
          <button type="button" className="nr-ib" title={rd.template ? t('Delete this template') : t('Delete this rundown')} onClick={() => void remove()}>
            <Trash2 size={15} />
          </button>
        )}
      </div>
      {pres && (
        <PeoplePop
          anchor={presRef.current}
          groups={[
            { label: show?.name ?? rd.name, list: mine.map((n) => ({ name: n })) },
            { label: t('Directory'), list: rest },
          ]}
          picked={presenters}
          free
          onPick={(n) => setPresenters(presenters.includes(n) ? presenters.filter((x) => x !== n) : [...presenters, n])}
          onClose={() => setPres(false)}
        />
      )}
      {dialog && <RundownDialog edit={dialog.kind === 'edit' ? rd : undefined} template={dialog.kind === 'template'} from={dialog.from} onClose={() => setDialog(null)} />}
      {copy && <CopyDialog ids={copy} onClose={() => setCopy(null)} />}
      {hist && <HistoryDialog title={rd.name} onClose={() => setHist(false)} />}
      {paper && <Paper rd={rd} stories={stories} onClose={() => setPaper(false)} />}
      {media && <MediaList stories={ready} onClose={() => setMedia(false)} />}
    </div>
  );
}
