// L'en-tête du conducteur, sur toute la largeur et une ligne : la grille, le logo de l'émission
// (il ouvre la fiche : nom, date, horaire, régie, présentateurs, actions), le nom, le minutage,
// l'antenne, l'envoi. La barre d'outils du conducteur (affichage, médias, exports) est au-dessus
// du tableau.
import { useEffect, useRef, useState } from 'react';
import {
  ALargeSmall,
  AlertTriangle,
  Calendar,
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
import { abbr, dayLabel, daySecs, dur3, est, hm, hms, onAir, parseHm, today } from './time';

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

/** Le minutage, sans cadre : la fin, puis le prévu, le réel et l'écart. */
function Clock({ end, planned, total, diff }: { end: number; planned: number; total: number; diff: number }) {
  return (
    <div className="nr-clk">
      <div className="fin">
        <span>{t('Ends')}</span>
        <b>{hms(end)}</b>
      </div>
      <div>
        <span>{t('Planned')}</span>
        <b>{dur3(planned)}</b>
      </div>
      <div>
        <span>{t('Est.')}</span>
        <b>{dur3(total)}</b>
      </div>
      <div>
        <span>{t('Over/under')}</span>
        <b className={gapCls(diff)}>{dur3(diff, true)}</b>
      </div>
    </div>
  );
}

/** À l'antenne, la fin et l'écart d'après l'heure : le reste du sujet en cours puis les suivants. */
function LiveClock({ rd, stories, rate, planned, total }: { rd: Rundown; stories: Story[]; rate: number; planned: number; total: number }) {
  const now = useServerNow(1000);
  const air = rd.air!;
  const cur = stories.find((x) => x.id === air.story && onAir(x));
  const after = stories.filter(timed);
  const j = after.findIndex((x) => x.id === air.story);
  const rest = Math.max(0, (cur ? est(cur, rate) : 0) - (now - air.since) / 1000) + after.slice(j + 1).reduce((n, s) => n + est(s, rate), 0);
  let end = daySecs(now) + rest;
  if (end < rd.start - 43200) end += 86400;
  return <Clock end={end} planned={planned} total={total} diff={end - rd.end} />;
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

/** Un champ de la fiche : gardé en le quittant ou en fermant la fiche, Échap l'annule. Gardé
 * seulement dans le conducteur où il a été écrit. */
function useKeep(save: () => void) {
  const id = useLive((s) => s.rd?.id);
  const keep = useRef(save);
  keep.current = save;
  useEffect(
    () => () => {
      if (useLive.getState().rd?.id === id) keep.current();
    },
    [id],
  );
}

/** Le nom, dans la fiche. */
function FicheName({ rd, write }: { rd: Rundown; write: boolean }) {
  const [v, setV] = useState(rd.name);
  const cur = useRef({ v, cancel: false, was: rd.name });
  cur.current.v = v;
  useEffect(() => {
    if (document.activeElement?.closest('.nr-pop.fiche .f-h')) return;
    setV(rd.name);
    cur.current.was = rd.name;
  }, [rd.name]);
  const save = () => {
    const n = cur.current.v.trim();
    if (cur.current.cancel || !n || n === cur.current.was) {
      cur.current.cancel = false;
      setV(cur.current.was);
      return;
    }
    cur.current.was = n;
    void send([{ op: 'patchRundown', name: n }]);
  };
  useKeep(save);
  return (
    <input
      value={v}
      readOnly={!write}
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') cur.current.cancel = true;
      }}
    />
  );
}

/** L'horaire de l'édition : début et fin. */
function FicheHours({ rd, write }: { rd: Rundown; write: boolean }) {
  const [a, setA] = useState(hm(rd.start));
  const [b, setB] = useState(hm(rd.end));
  const was = useRef({ start: rd.start, end: rd.end, cancel: false });
  const cur = useRef({ a, b });
  cur.current = { a, b };
  useEffect(() => {
    if (document.activeElement?.closest('.nr-pop.fiche .hrs')) return;
    was.current = { start: rd.start, end: rd.end, cancel: false };
    setA(hm(rd.start));
    setB(hm(rd.end));
  }, [rd.start, rd.end]);
  const save = () => {
    const s = parseHm(cur.current.a);
    const e0 = parseHm(cur.current.b);
    if (s === null || e0 === null || was.current.cancel) {
      was.current.cancel = false;
      setA(hm(was.current.start));
      setB(hm(was.current.end));
      return;
    }
    const e = e0 <= s ? e0 + 86400 : e0;
    if (s === was.current.start && e === was.current.end) return;
    was.current = { start: s, end: e, cancel: false };
    void send([{ op: 'patchRundown', start: s, end: e }]);
  };
  useKeep(save);
  const field = (label: string, v: string, set: (v: string) => void) => (
    <input
      className="t"
      value={v}
      title={t(label)}
      aria-label={t(label)}
      maxLength={5}
      inputMode="numeric"
      spellCheck={false}
      readOnly={!write}
      onChange={(e) => set(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') was.current.cancel = true;
      }}
    />
  );
  return (
    <div className="v hrs">
      {field('Start', a, setA)}
      <span className="d">–</span>
      {field('End', b, setB)}
    </div>
  );
}

/** La fiche du conducteur, ouverte par le logo de l'émission. */
function Fiche({ anchor, onClose }: { anchor: HTMLElement | null; onClose: () => void }) {
  const rd = useLive((s) => s.rd)!;
  const stories = useLive((s) => s.stories);
  const rooms = roomNames(useLive((s) => s.settings));
  const people = useDirectory((x) => x.people);
  const show = useShow();
  const { prev, next } = useSiblings(rd);
  const [cal, setCal] = useState(false);
  const [pres, setPres] = useState(false);
  const [dialog, setDialog] = useState<null | 'dup' | 'template' | 'copy' | 'hist'>(null);
  const calRef = useRef<HTMLButtonElement>(null);
  const presRef = useRef<HTMLButtonElement>(null);
  useEffect(watchDirectory, []);
  const build = can('newsroom.rundown');
  const setup = can('newsroom.rundown.setup');
  const manage = can('newsroom.manage');
  const sent = !!(rd.mos && rd.sentAt);
  const presenters = rd.presenters ?? [];
  const setPresenters = (v: string[]) => void send([{ op: 'patchRundown', presenters: v }]);
  const storyIds = stories.filter((x) => !x.prep && !x.brk && !x.seq).map((x) => x.id);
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
    onClose();
    if (!(await confirmDialog({ title: t('Delete {name}?', { name: rd.name }), confirm: t('Delete'), danger: true }))) return;
    await api('DELETE', `/api/rundowns/${rd.id}`).catch(() => undefined);
    await open(null);
  };
  const act = (Icon: typeof Copy, label: string, onClick: () => void, opts: { off?: boolean; cls?: string } = {}) => (
    <button type="button" className={`fa${opts.cls ? ` ${opts.cls}` : ''}`} disabled={opts.off} onClick={onClick}>
      <Icon size={14} />
      <span>{label}</span>
    </button>
  );
  const day = (() => {
    const [y, m, d] = rd.day.split('-').map(Number);
    return y && m && d ? new Date(y, m - 1, d).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : rd.day;
  })();
  return (
    <>
      {!dialog && (
        <Pop anchor={anchor} width={400} gap={16} className="fiche" onClose={onClose}>
          <div className="f-h">
            <Logo show={show} />
            <FicheName key={rd.id} rd={rd} write={setup} />
          </div>
          <div className="f-g">
            {!rd.template && (
              <>
                <span className="l">{t('Date')}</span>
                <div className="v">
                  <button ref={calRef} type="button" className={`nr-chip2${cal ? ' open' : ''}`} title={t('Day')} disabled={!setup} onClick={() => setCal(!cal)}>
                    <Calendar size={14} />
                    {day}
                  </button>
                  <button type="button" className="nr-ib" title={t('Previous')} disabled={!prev} onClick={() => prev && void open(prev.id)}>
                    <ChevronLeft size={15} />
                  </button>
                  <button type="button" className="nr-ib" title={t('Next')} disabled={!next} onClick={() => next && void open(next.id)}>
                    <ChevronRight size={15} />
                  </button>
                </div>
              </>
            )}
            <span className="l">{t('Schedule')}</span>
            <FicheHours key={rd.id} rd={rd} write={setup} />
            <span className="l">{t('Control room')}</span>
            <div className="v">
              <button type="button" className="nr-chip2" title={t('Control room')} disabled={!setup || sent} onClick={roomMenu}>
                <SlidersHorizontal size={13} /> {rd.room || '—'}
                {setup && !sent && <ChevronDown size={13} className="cv" />}
              </button>
            </div>
            <span className="l">{t('Presentation')}</span>
            <div className="v pps">
              {presenters.map((n) => (
                <span key={n} className="nr-pp" title={n}>
                  <Avatar id={n} name={n} size={20} />
                  <span className="nm">{abbr(n)}</span>
                  {setup && (
                    <button type="button" className="x" title={t('Remove')} onClick={() => setPresenters(presenters.filter((x) => x !== n))}>
                      <X size={12} />
                    </button>
                  )}
                </span>
              ))}
              {setup && (
                <button ref={presRef} type="button" className={`add${pres ? ' on' : ''}`} title={t('Add')} onClick={() => setPres(!pres)}>
                  <Plus size={13} />
                </button>
              )}
            </div>
          </div>
          <div className="f-a">
            {act(HistoryIcon, t('History'), () => setDialog('hist'))}
            {manage && act(Copy, t('Duplicate'), () => setDialog('dup'))}
            {build && act(CopyPlus, t('Copy the stories to…'), () => setDialog('copy'), { off: !storyIds.length })}
            {manage && !rd.template && act(LayoutTemplate, t('Save as a template'), () => setDialog('template'))}
            {can('newsroom.manage.delete') && (
              <>
                <span className="sp" />
                {act(Trash2, t('Delete'), () => void remove(), { cls: 'dg' })}
              </>
            )}
          </div>
        </Pop>
      )}
      {pres && !dialog && (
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
      {cal && !dialog && (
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
      {(dialog === 'dup' || dialog === 'template') && <RundownDialog template={dialog === 'template'} from={rd.id} onClose={onClose} />}
      {dialog === 'copy' && <CopyDialog ids={storyIds} onClose={onClose} />}
      {dialog === 'hist' && <HistoryDialog title={rd.name} onClose={onClose} />}
    </>
  );
}

/** Le logo de l'émission (un modèle sans émission : son icône). */
function Logo({ show }: { show: ReturnType<typeof useShow> }) {
  return show ? (
    <ShowLogo show={show} size={40} />
  ) : (
    <span className="nr-logo ico" style={{ width: 40, height: 40, borderRadius: 9 }}>
      <LayoutTemplate size={18} />
    </span>
  );
}

export function RundownHead() {
  const rd = useLive((s) => s.rd)!;
  const stories = useLive((s) => s.stories);
  const rate = useLive((s) => s.settings.readRate);
  const show = useShow();
  const [fiche, setFiche] = useState(false);
  const logoRef = useRef<HTMLButtonElement>(null);
  const setup = can('newsroom.rundown.setup');
  const counted = stories.filter((x) => !x.prep).filter(timed);
  const planned = counted.reduce((n, s) => n + s.plan, 0);
  const total = counted.reduce((n, s) => n + est(s, rate), 0);
  const sub = [!rd.template && dayLabel(rd.day, locale(), false), `${hm(rd.start)}–${hm(rd.end)}`, rd.room].filter(Boolean).join(' · ');
  return (
    <div className="nr-ph">
      <div className="nr-ph1">
        <button type="button" className="nr-ib b" title={t('Rundowns')} onClick={() => void open(null)}>
          <LayoutGrid size={16} />
        </button>
        <button ref={logoRef} type="button" className={`nr-lgb${fiche ? ' on' : ''}`} title={t('Sheet')} aria-expanded={fiche} onClick={() => setFiche(!fiche)}>
          <Logo show={show} />
          <span className="cb">
            <ChevronDown size={10} />
          </span>
        </button>
        <div className="idt">
          <div className="l1">
            <NameEdit rd={rd} write={setup} />
            {rd.template && <Badge>{t('TEMPLATE')}</Badge>}
          </div>
          <span className="sub">{sub}</span>
        </div>
        <span className="st-spacer" />
        {rd.air ? <LiveClock rd={rd} stories={stories} rate={rate} planned={planned} total={total} /> : <Clock end={rd.start + total} planned={planned} total={total} diff={total - (rd.end - rd.start)} />}
        {!rd.template && can('newsroom.air') && (
          <button type="button" className={`nr-air${rd.air ? ' on' : ''}`} onClick={() => void send([{ op: rd.air ? 'airStop' : 'airStart' }])}>
            {rd.air ? <Square size={13} /> : <CircleDot size={14} />} <span className="lb">{rd.air ? t('End of broadcast') : t('Go on air')}</span>
          </button>
        )}
        {!rd.template && <SendButton rd={rd} stories={stories} />}
      </div>
      {fiche && <Fiche anchor={logoRef.current} onClose={() => setFiche(false)} />}
    </div>
  );
}

/** La barre d'outils du conducteur, au-dessus du tableau : l'affichage, puis les médias et les exports. */
export function RundownTools({ view }: { view: DeskView }) {
  const rd = useLive((s) => s.rd)!;
  const stories = useLive((s) => s.stories);
  const [media, setMedia] = useState(false);
  const [paper, setPaper] = useState(false);
  const ready = stories.filter((x) => !x.prep);
  const todoCount = ready.filter((x) => !x.brk && !x.seq && hasPending(x)).length;
  const sizes = [
    ['', 'Normal', 12],
    ['l', 'Large', 13.5],
    ['xl', 'Very large', 15],
  ] as const;
  return (
    <div className="nr-tools">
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
      {paper && <Paper rd={rd} stories={stories} onClose={() => setPaper(false)} />}
      {media && <MediaList stories={ready} onClose={() => setMedia(false)} />}
    </div>
  );
}
