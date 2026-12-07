// L'en-tête du conducteur, sur toute la largeur. En haut : la grille, l'émission, l'édition
// d'avant et d'après, l'horaire, la régie, les présentateurs, le minutage, l'antenne, l'envoi.
// Dessous : l'affichage (éléments pas prêts, suivre l'antenne, taille du texte) puis les actions.
import { useEffect, useRef, useState } from 'react';
import {
  ALargeSmall,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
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
import { Pop, PeoplePop, type PersonOpt } from './Pop';
import { CopyDialog, RundownDialog, exportXml, timed } from './Rundown';
import { SendButton } from './Send';
import { ShowLogo } from './Shows';
import { useShow } from './shows';
import { dayLabel, daySecs, dur3, est, hm, hms, onAir, parseHm, today } from './time';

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
        <b className={gapCls(diff)}>{dur3(diff, true)}</b>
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

/** Le nom de l'émission, changé sur place (comme le titre d'un sujet). */
function NameEdit({ rd, write }: { rd: Rundown; write: boolean }) {
  const [v, setV] = useState(rd.name);
  const [on, setOn] = useState(false);
  const skip = useRef(false);
  useEffect(() => {
    if (!on) setV(rd.name);
  }, [rd.name, on]);
  const commit = () => {
    setOn(false);
    const n = v.trim();
    if (skip.current || !n || n === rd.name) {
      skip.current = false;
      setV(rd.name);
      return;
    }
    void send([{ op: 'patchRundown', name: n }]);
  };
  return (
    <input
      className="name"
      value={v}
      title={write ? t('Rename') : undefined}
      readOnly={!write}
      spellCheck={false}
      onFocus={(e) => {
        if (!write) return;
        setOn(true);
        e.currentTarget.select();
      }}
      onBlur={commit}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          skip.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Le jour de l'édition : un calendrier, la semaine commence le lundi. */
function CalPop({ anchor, day, onPick, onClose }: { anchor: HTMLElement | null; day: string; onPick: (d: string) => void; onClose: () => void }) {
  const [y0, m0] = day.split('-').map(Number);
  const [ym, setYm] = useState({ y: y0 || new Date().getFullYear(), m: (m0 || new Date().getMonth() + 1) - 1 });
  const first = new Date(ym.y, ym.m, 1);
  const off = (first.getDay() + 6) % 7;
  const len = new Date(ym.y, ym.m + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((off + len) / 7) * 7 }, (_, i) => new Date(ym.y, ym.m, 1 - off + i));
  const week = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(locale(), { weekday: 'narrow' }));
  const now = today();
  const month = (n: number) => setYm(({ y, m }) => ({ y: y + Math.floor((m + n) / 12), m: (((m + n) % 12) + 12) % 12 }));
  return (
    <Pop anchor={anchor} width={252} className="cal" onClose={onClose}>
      <div className="mh">
        <button type="button" className="nr-ib" title={t('Previous month')} onClick={() => month(-1)}>
          <ChevronLeft size={15} />
        </button>
        {first.toLocaleDateString(locale(), { month: 'long', year: 'numeric' })}
        <button type="button" className="nr-ib" title={t('Next month')} onClick={() => month(1)}>
          <ChevronRight size={15} />
        </button>
      </div>
      <div className="g">
        {week.map((w, i) => (
          <span key={`w${i}`} className="w">
            {w.toUpperCase()}
          </span>
        ))}
        {cells.map((d) => {
          const k = ymd(d);
          const cls = [d.getMonth() !== ym.m && 'o', k === now && 'td', k === day && 'on'].filter(Boolean).join(' ');
          return (
            <button key={k} type="button" className={cls} onClick={() => onPick(k)}>
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </Pop>
  );
}

/** L'horaire de l'édition : début et fin. */
function HoursPop({ anchor, rd, onClose }: { anchor: HTMLElement | null; rd: Rundown; onClose: () => void }) {
  const [a, setA] = useState(hm(rd.start));
  const [b, setB] = useState(hm(rd.end));
  const first = useRef<HTMLInputElement>(null);
  const was = useRef({ start: rd.start, end: rd.end, cancel: false });
  const cur = useRef({ a, b });
  cur.current = { a, b };
  const save = () => {
    const s = parseHm(cur.current.a);
    const e0 = parseHm(cur.current.b);
    if (s === null || e0 === null || was.current.cancel) {
      setA(hm(was.current.start));
      setB(hm(was.current.end));
      return;
    }
    const e = e0 <= s ? e0 + 86400 : e0;
    if (s === was.current.start && e === was.current.end) return;
    was.current = { start: s, end: e, cancel: false };
    void send([{ op: 'patchRundown', start: s, end: e }]);
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    first.current?.select();
    // Fermé d'un clic ailleurs : ce qui est écrit est gardé.
    return () => saveRef.current();
  }, []);
  const field = (label: string, v: string, set: (v: string) => void, ref?: React.Ref<HTMLInputElement>) => (
    <label>
      {t(label)}
      <input
        ref={ref}
        className="f"
        value={v}
        maxLength={5}
        inputMode="numeric"
        spellCheck={false}
        onChange={(e) => set(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            save();
            onClose();
          }
          if (e.key === 'Escape') was.current.cancel = true;
        }}
      />
    </label>
  );
  return (
    <Pop anchor={anchor} width={224} className="hr" onClose={onClose}>
      {field('Start', a, setA, first)}
      {field('End', b, setB)}
    </Pop>
  );
}

export function RundownHead({ view }: { view: DeskView }) {
  const rd = useLive((s) => s.rd)!;
  const stories = useLive((s) => s.stories);
  const rate = useLive((s) => s.settings.readRate);
  const rooms = roomNames(useLive((s) => s.settings));
  const people = useDirectory((x) => x.people);
  const show = useShow();
  const { prev, next } = useSiblings(rd);
  const [dialog, setDialog] = useState<null | { kind: 'new' | 'template'; from?: string }>(null);
  const [cal, setCal] = useState(false);
  const [hours, setHours] = useState(false);
  const calRef = useRef<HTMLButtonElement>(null);
  const hoursRef = useRef<HTMLButtonElement>(null);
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
          <NameEdit rd={rd} write={build} />
          {rd.template && <Badge>{t('TEMPLATE')}</Badge>}
        </div>
        {!rd.template && (
          <div className="date">
            <button type="button" className="nr-ib" title={t('Previous')} disabled={!prev} onClick={() => prev && void open(prev.id)}>
              <ChevronLeft size={15} />
            </button>
            <button ref={calRef} type="button" className={`nr-chip2${cal ? ' open' : ''}`} title={t('Day')} disabled={!build} onClick={() => setCal(!cal)}>
              {dayLabel(rd.day, locale(), false)}
            </button>
            <button type="button" className="nr-ib" title={t('Next')} disabled={!next} onClick={() => next && void open(next.id)}>
              <ChevronRight size={15} />
            </button>
          </div>
        )}
        <button ref={hoursRef} type="button" className={`nr-chip2 mono${hours ? ' open' : ''}`} title={t('Schedule')} disabled={!build} onClick={() => setHours(!hours)}>
          {hm(rd.start)}–{hm(rd.end)}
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
            <b>{dur3(planned)}</b>
          </div>
          <div>
            {t('Est.')}
            <b>{dur3(total)}</b>
          </div>
          {rd.air ? (
            <LiveEnd rd={rd} stories={stories} rate={rate} />
          ) : (
            <>
              <div>
                {t('Over/under')}
                <b className={gapCls(diff)}>{dur3(diff, true)}</b>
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
      {cal && (
        <CalPop
          anchor={calRef.current}
          day={rd.day}
          onPick={(d) => {
            setCal(false);
            if (d !== rd.day) void send([{ op: 'patchRundown', day: d }]);
          }}
          onClose={() => setCal(false)}
        />
      )}
      {hours && <HoursPop anchor={hoursRef.current} rd={rd} onClose={() => setHours(false)} />}
      {dialog && <RundownDialog template={dialog.kind === 'template'} from={dialog.from} onClose={() => setDialog(null)} />}
      {copy && <CopyDialog ids={copy} onClose={() => setCopy(null)} />}
      {hist && <HistoryDialog title={rd.name} onClose={() => setHist(false)} />}
      {paper && <Paper rd={rd} stories={stories} onClose={() => setPaper(false)} />}
      {media && <MediaList stories={ready} onClose={() => setMedia(false)} />}
    </div>
  );
}
