// Le conducteur : son choix, son minutage, ses sujets dans l'ordre (glisser pour déplacer, clic
// droit pour le reste) et qui est dans chaque sujet.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  CircleDot,
  Clock,
  Copy,
  CopyPlus,
  Download,
  Eye,
  EyeOff,
  Film,
  GripVertical,
  History as HistoryIcon,
  Inbox,
  LayoutTemplate,
  Layers,
  ListOrdered,
  Lock,
  Mic,
  MoreVertical,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Timer,
  Radio,
  Repeat,
  Settings2,
  SkipForward,
  SlidersHorizontal,
  Square,
  Trash2,
  UserRound,
  Video,
  type LucideIcon,
} from 'lucide-react';
import { Badge, Dropdown, Empty, Modal, confirmDialog, locale, openContextMenu, promptDialog, t, toast, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { HistoryDialog } from './History';
import { can, loadList, open, roomNames, select, send, useLive, type Block, type Op, type Rundown, type Story } from './live';
import { dropItem, elKind, isItem } from './mos';
import { Avatar, StatusBadge, gapCls, itemState, useServerNow } from './parts';
import { usePref } from './prefs';
import { MediaList } from './Media';
import { Paper } from './Paper';
import { PersonPick } from './pick';
import { SendButton } from './Send';
import { ShowLogo } from './Shows';
import { showOf, useShow, useShows } from './shows';
import { actual, clipSecs, dayLabel, daySecs, est, fmt, held, hm, hms, mosSecs, onAir, pages, parseDur, parseHm, speakSecs, today } from './time';

/** Ce qui compte dans le minutage : les sujets à l'antenne et les pauses minutées. */
const timed = (s: Story) => onAir(s) || (s.brk && !s.prep && s.plan > 0);

/** Ce qu'une case de la ligne reçoit. */
interface Cell {
  s: Story;
  rate: number;
  pg: string;
  /** Heure de passage, cumul, heure à tenir (sujets comptés seulement). */
  tm?: { at: number; cume: number; back: number };
  eds: [string, string][];
  build: boolean;
  /** Le présentateur par défaut du conducteur. */
  dp: string;
  /** Changé depuis l'envoi en régie. */
  chg: boolean;
}

const EL_ICON: Record<string, LucideIcon> = { VIDEO: Film, CG: Layers, LIVE: Radio, AUDIO: Mic };

/** Un élément pas prêt : à fournir, ou que son appareil dit pas prêt ou en erreur. */
const pending = (b: Block) => !!b.mos && (!b.mos.mosId || ['NOT READY', 'ERROR'].includes(b.mos.status.toUpperCase()));
const hasPending = (s: Story) => s.blocks.some(pending);

/** Les éléments d'un sujet en icônes : la consigne caméra, puis chaque élément (à fournir en pâle)
 *  avec l'état dit par son appareil. */
function Items({ s }: { s: Story }) {
  const out: { key: string; Icon: LucideIcon; todo: boolean; tip: string; k: string; st: string }[] = [];
  const cam = s.blocks.find((b) => b.kind === 'text' && b.cam);
  if (cam) out.push({ key: 'cam', Icon: Video, todo: false, tip: cam.cam, k: 'CAM', st: '' });
  for (const b of s.blocks as Block[]) {
    if (b.kind !== 'mos' || !b.mos) continue;
    const todo = !b.mos.mosId;
    const k = elKind(b.mos.objId, b.mos.kind);
    const [st, label] = todo ? ['', 'To supply'] : itemState(b.mos.status);
    out.push({ key: b.id, Icon: EL_ICON[k] || Box, todo, k, st, tip: [b.mos.slug, mosSecs(b) ? fmt(mosSecs(b)) : '', label && t(label)].filter(Boolean).join(' · ') });
  }
  return (
    <span className="items">
      {out.slice(0, out.length > 4 ? 3 : 4).map(({ key, Icon, todo, tip, k, st }) => (
        <span key={key} className={`it${k ? ` k-${k}` : ''}${todo ? ' todo' : ''}`} title={tip}>
          <Icon size={12} />
          {st && <i className={`st-dot ${st}`} />}
        </span>
      ))}
      {out.length > 4 && <small>+{out.length - 3}</small>}
    </span>
  );
}

const T = (n: number | undefined, cls = 't') => <span className={cls}>{n === undefined ? '' : fmt(n)}</span>;

/** Les colonnes du conducteur ; `fixed` : toujours là ; `px` : sa largeur (au moins) ; `drop` :
 *  l'ordre où elle s'efface quand la place manque (le plus petit d'abord). */
const COLS: { id: string; label: string; w: string; px: number; drop?: number; t?: boolean; fixed?: boolean; head?: false; cell: (c: Cell) => ReactNode }[] = [
  { id: 'grip', label: 'Columns', w: '16px', px: 16, fixed: true, head: false, cell: (c) => <span className="grip">{c.build && <GripVertical size={13} />}</span> },
  { id: 'page', label: 'Page', w: '42px', px: 42, drop: 9, cell: (c) => <span className="pg">{c.pg}</span> },
  { id: 'items', label: 'Items', w: '86px', px: 86, drop: 10, cell: (c) => <Items s={c.s} /> },
  {
    id: 'slug',
    label: 'Story',
    w: 'minmax(150px, 1fr)',
    px: 150,
    fixed: true,
    cell: (c) => (
      <span className="slug">
        <span className="txt">{c.s.slug || <i className="st-muted">{t('Untitled')}</i>}</span>
        {c.chg && (
          <span className="chg" title={t('Changed since sending')}>
            <RefreshCw size={12} />
          </span>
        )}
        {c.eds.map(([id, name]) => (
          <Avatar key={id} id={id} name={name} />
        ))}
      </span>
    ),
  },
  { id: 'kind', label: 'Type', w: '74px', px: 74, drop: 7, cell: (c) => <span className="ty">{c.s.kind}</span> },
  { id: 'presenter', label: 'Presenter', w: '96px', px: 96, drop: 6, cell: (c) => <span className={`who${c.s.presenter === c.dp ? ' dim' : ''}`}>{c.s.presenter}</span> },
  { id: 'assignee', label: 'Assigned', w: '96px', px: 96, drop: 5, cell: (c) => <span className="who">{c.s.assignee}</span> },
  { id: 'plan', label: 'Planned', w: '54px', px: 54, drop: 8, t: true, cell: (c) => T(c.s.plan) },
  { id: 'speak', label: 'Read', w: '54px', px: 54, drop: 3, t: true, cell: (c) => T(speakSecs(c.s, c.rate)) },
  { id: 'clip', label: 'Clips', w: '54px', px: 54, drop: 4, t: true, cell: (c) => T(clipSecs(c.s)) },
  {
    id: 'total',
    label: 'Est.',
    w: '62px',
    px: 62,
    drop: 12,
    t: true,
    cell: (c) => {
      if (held(c.s))
        return (
          <span className="t held" title={t('Held duration')}>
            <Lock size={10} /> {fmt(c.s.plan)}
          </span>
        );
      const a = actual(c.s, c.rate);
      return <span className={`t${c.s.plan && a > c.s.plan + 5 ? ' over' : ''}`}>{a ? fmt(a) : '—'}</span>;
    },
  },
  { id: 'cume', label: 'Cumulative', w: '58px', px: 58, drop: 2, t: true, cell: (c) => T(c.tm?.cume, 't bt') },
  { id: 'time', label: 'Time', w: '64px', px: 64, drop: 11, t: true, cell: (c) => <span className="t bt">{c.tm ? hms(c.tm.at) : ''}</span> },
  { id: 'back', label: 'Back time', w: '64px', px: 64, drop: 1, t: true, cell: (c) => <span className="t bt">{c.tm ? hms(c.tm.back) : ''}</span> },
  { id: 'status', label: 'Status', w: '84px', px: 84, fixed: true, cell: (c) => <StatusBadge s={c.s.status} /> },
];
const DEFAULT_COLS = ['page', 'items', 'kind', 'presenter', 'plan', 'total', 'time'];

/** Recopier des sujets à la fin d'un autre conducteur. */
function CopyDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const rd = useLive((s) => s.rd);
  const list = useLive((s) => s.list).filter((r) => r.id !== rd?.id);
  const [to, setTo] = useState(list.find((r) => !r.template)?.id ?? list[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!rd || !to || busy) return;
    setBusy(true);
    try {
      await api('POST', `/api/rundowns/${to}/copy`, { from: rd.id, stories: ids });
      toast(t('Copied to {name}', { name: list.find((r) => r.id === to)?.name ?? '' }));
      onClose();
    } catch (e) {
      toast(String((e as Error).message), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={ids.length > 1 ? t('Copy {n} stories', { n: ids.length }) : t('Copy the story')}
      icon={<CopyPlus size={16} />}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!to || busy}>
            {t('Copy')}
          </button>
        </>
      }
    >
      <div className="nr-form">
        <label>
          {t('To')}
          <Dropdown
            value={to}
            options={[
              ...list.filter((r) => !r.template).map((r) => ({ value: r.id, label: r.name, sub: dayLabel(r.day, locale()) })),
              ...list.filter((r) => r.template).map((r) => ({ value: r.id, label: r.name, sub: t('Template') })),
            ]}
            onChange={setTo}
          />
        </label>
      </div>
    </Modal>
  );
}

const NO_ITEM = { onDragOver: () => {}, onDragLeave: () => {}, onDrop: () => {} };

/** Créer un conducteur, ou changer son nom et ses horaires. */
export function RundownDialog({ edit, template: asTemplate, from: from0, show: show0, day: day0, onClose }: { edit?: Rundown; template?: boolean; from?: string; show?: string; day?: string; onClose: () => void }) {
  const list = useLive((s) => s.list);
  const template = edit ? !!edit.template : !!asTemplate;
  const src = list.find((r) => r.id === from0);
  // Une émission donnée (la case vide de la grille) : son nom, son horaire, sa régie, son modèle.
  const sh0 = edit ? undefined : showOf(show0);
  const tpl0 = sh0?.template && list.some((r) => r.id === sh0.template) ? sh0.template : '';
  const [name, setName] = useState(edit?.name ?? src?.name ?? sh0?.name ?? '');
  const [day, setDay] = useState(edit?.day ?? day0 ?? today());
  const [start, setStart] = useState(hm(edit?.start ?? src?.start ?? sh0?.start ?? 13 * 3600));
  const [end, setEnd] = useState(hm(edit?.end ?? src?.end ?? sh0?.end ?? 13 * 3600 + 30 * 60));
  const [from, setFrom] = useState(from0 ?? tpl0);
  const rooms = roomNames(useLive((x) => x.settings));
  const [room, setRoom] = useState(edit?.room ?? sh0?.room ?? '');
  const shows = useShows((x) => x.list);
  const [show, setShow] = useState(edit?.show ?? sh0?.id ?? '');
  const pickShow = (id: string) => {
    setShow(id);
    const sh = showOf(id);
    if (!sh) return;
    setName(sh.name);
    setStart(hm(sh.start));
    setEnd(hm(sh.end));
    if (sh.room) setRoom(sh.room);
    if (!edit && sh.template && list.some((r) => r.id === sh.template)) setFrom(sh.template);
  };
  const pick = (id: string) => {
    setFrom(id);
    const r = list.find((x) => x.id === id);
    if (r?.template) {
      setStart(hm(r.start));
      setEnd(hm(r.end));
      if (!name.trim()) setName(r.name);
    }
  };
  const [busy, setBusy] = useState(false);
  const s = parseHm(start);
  const e = parseHm(end);
  const ok = name.trim() && (template || day) && s !== null && e !== null;
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      const endSec = e! <= s! ? e! + 86400 : e!;
      if (edit) {
        await send([{ op: 'patchRundown', name: name.trim(), ...(template ? {} : { day }), start: s!, end: endSec, ...(room !== (edit.room ?? '') ? { room } : {}), ...(show !== (edit.show ?? '') ? { show } : {}) }]);
      } else {
        const r = await api<Rundown>('POST', '/api/rundowns', { name: name.trim(), day: template ? '' : day, start: s, end: endSec, from: from || null, template, room, show, presenter: showOf(show)?.presenters[0] ?? '' });
        await loadList();
        await open(r.id);
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={template ? (edit ? t('Template') : t('New template')) : edit ? t('Rundown') : t('New rundown')}
      icon={template ? <LayoutTemplate size={16} /> : <ListOrdered size={16} />}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!ok || busy}>
            {edit ? t('Save') : t('Create')}
          </button>
        </>
      }
    >
      <div className="nr-form">
        {!template && shows.length > 0 && (
          <label>
            {t('Show')}
            <Dropdown value={show} options={[{ value: '', label: '—' }, ...shows.map((x) => ({ value: x.id, label: x.name, sub: `${hm(x.start)} – ${hm(x.end)}` }))]} onChange={pickShow} />
          </label>
        )}
        <label>
          {t('Name')}
          <input autoFocus value={name} placeholder="JT 13H" onChange={(x) => setName(x.target.value)} />
        </label>
        {!template && (
          <label>
            {t('Day')}
            <input type="date" value={day} onChange={(x) => setDay(x.target.value)} />
          </label>
        )}
        <label>
          {t('Start')}
          <input type="time" value={start} onChange={(x) => setStart(x.target.value)} />
        </label>
        <label>
          {t('End')}
          <input type="time" value={end} onChange={(x) => setEnd(x.target.value)} />
        </label>
        <label>
          {t('Control room')}
          <Dropdown value={room} options={[{ value: '', label: '—' }, ...[...new Set([...rooms, room].filter(Boolean))].map((r) => ({ value: r, label: r }))]} onChange={setRoom} />
        </label>
        {!edit && list.length > 0 && (
          <label>
            {t('Stories from')}
            <Dropdown
              value={from}
              options={[
                { value: '', label: t('None') },
                ...list.filter((r) => r.template).map((r) => ({ value: r.id, label: r.name, sub: t('Template') })),
                ...list.filter((r) => !r.template).map((r) => ({ value: r.id, label: r.name, sub: dayLabel(r.day, locale()) })),
              ]}
              onChange={pick}
            />
          </label>
        )}
      </div>
    </Modal>
  );
}

/** Le choix du conducteur (les sept derniers jours et la suite). */
/** À l'antenne, la fin et l'écart d'après l'heure : le reste du sujet en cours puis les suivants. */
function LiveEnd({ rd, stories, rate }: { rd: Rundown; stories: Story[]; rate: number }) {
  const now = useServerNow(1000);
  const air = rd.air!;
  const live = stories.filter(onAir);
  const i = live.findIndex((x) => x.id === air.story);
  const cur = live[i];
  const after = stories.filter(timed);
  const j = after.findIndex((x) => x.id === air.story);
  void live;
  void i;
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

/** Le bandeau de l'antenne : le sujet en cours, son temps restant, le suivant. */
function OnAirBar({ rd, stories, rate }: { rd: Rundown; stories: Story[]; rate: number }) {
  const now = useServerNow();
  const air = rd.air!;
  const live = stories.filter(onAir);
  const s = stories.find((x) => x.id === air.story);
  const i = live.findIndex((x) => x.id === air.story);
  const next = live[i + 1];
  const left = (s ? est(s, rate) : 0) - Math.max(0, now - air.since) / 1000;
  return (
    <div className="nr-onair">
      <span className="tag">{t('ON AIR')}</span>
      <b>{s?.slug || t('Untitled')}</b>
      <span className={`clk${left < 0 ? ' neg' : ''}`}>{left < 0 ? fmt(left, true) : fmt(left)}</span>
      <span className="st-spacer" />
      {next && (
        <small>
          {t('Next')} : {next.slug || t('Untitled')}
        </small>
      )}
      {can('newsroom.air') && next && (
        <button type="button" className="st-btn small" onClick={() => void send([{ op: 'airNext' }])}>
          <SkipForward size={14} /> {t('Next')}
        </button>
      )}
    </div>
  );
}

function Picker({ onNew, onEdit, onTemplate }: { onNew: () => void; onEdit: () => void; onTemplate: (from?: string) => void }) {
  const rd = useLive((s) => s.rd);
  const show = useShow();
  const shows = useShows((s) => s.list);
  const all = useLive((s) => s.list);
  const rooms = roomNames(useLive((s) => s.settings));
  // Sa régie : seuls ses conducteurs (et ceux sans régie) sont proposés.
  const [mine, setMine] = usePref<string>('room', '');
  const room = rooms.includes(mine) ? mine : '';
  const list = all.filter((r) => !room || !r.room || r.room === room);
  const menu = (e: React.MouseEvent) => {
    const entries: MenuEntry[] = [];
    if (rooms.length > 1) {
      entries.push({ note: t('Control room') });
      for (const r of ['', ...rooms]) entries.push({ label: r || t('All'), icon: r === room ? <Check size={14} /> : <span style={{ width: 14 }} />, onClick: () => setMine(r) });
    }
    let day = '';
    for (const r of list.filter((x) => !x.template)) {
      if (r.day !== day) {
        day = r.day;
        entries.push({ note: dayLabel(r.day, locale()) });
      }
      const sh = shows.find((x) => x.id === r.show);
      entries.push({ label: r.name, icon: sh ? <ShowLogo show={sh} size={16} /> : undefined, side: `${r.room && !room ? `${r.room} · ` : ''}${hm(r.start)} – ${hm(r.end)}`, onClick: () => void open(r.id) });
    }
    const templates = list.filter((x) => x.template);
    if (templates.length) {
      entries.push({ note: t('Templates') });
      for (const r of templates) entries.push({ label: r.name, icon: <LayoutTemplate size={14} />, side: `${hm(r.start)} – ${hm(r.end)}`, onClick: () => void open(r.id) });
    }
    if (can('newsroom.manage') || (rd && can('newsroom.rundown'))) entries.push('sep');
    if (can('newsroom.manage')) entries.push({ label: t('New rundown'), icon: <Plus size={14} />, onClick: onNew });
    if (can('newsroom.manage')) entries.push({ label: t('New template'), icon: <LayoutTemplate size={14} />, onClick: () => onTemplate() });
    if (rd && !rd.template && can('newsroom.manage')) entries.push({ label: t('Save as a template'), icon: <Copy size={14} />, onClick: () => onTemplate(rd.id) });
    if (rd && can('newsroom.rundown')) entries.push({ label: t('Name and times'), icon: <Clock size={14} />, onClick: onEdit });
    if (rd && can('newsroom.manage'))
      entries.push({
        label: rd.template ? t('Delete this template') : t('Delete this rundown'),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: async () => {
          if (!(await confirmDialog({ title: t('Delete {name}?', { name: rd.name }), confirm: t('Delete'), danger: true }))) return;
          await api('DELETE', `/api/rundowns/${rd.id}`).catch(() => undefined);
          await open(null);
        },
      });
    if (!entries.length) entries.push({ note: t('No rundown') });
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, entries);
  };
  return (
    <button type="button" className="nr-rdsel" onClick={menu}>
      {show ? <ShowLogo show={show} /> : <ListOrdered size={15} />}
      {rd ? rd.name : t('Rundowns')}
      {rd && (
        <small>
          {hm(rd.start)} – {hm(rd.end)}
        </small>
      )}
      <ChevronDown size={14} />
    </button>
  );
}

export function RundownView({ width: fixed }: { width?: number }) {
  const rd = useLive((s) => s.rd);
  const stories = useLive((s) => s.stories);
  const people = useLive((s) => s.people);
  const me = useLive((s) => s.me);
  const sel = useLive((s) => s.sel);
  const rate = useLive((s) => s.settings.readRate);
  const [dialog, setDialog] = useState<null | { kind: 'new' | 'edit' | 'template'; from?: string }>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [into, setInto] = useState<string | null>(null);
  const [copy, setCopy] = useState<string[] | null>(null);
  const [hist, setHist] = useState<{ story?: string; title: string } | null>(null);
  const [media, setMedia] = useState(false);
  const [pres, setPres] = useState(false);
  const [paper, setPaper] = useState(false);
  const [brkEdit, setBrkEdit] = useState<string | null>(null);
  const [shown, setShown] = usePref<string[]>('cols', DEFAULT_COLS);
  const [prepOpen, setPrepOpen] = usePref<boolean>('prepOpen', true);
  const [size, setSize] = usePref<'' | 'l' | 'xl'>('textSize', '');
  const [follow, setFollow] = usePref<boolean>('followAir', true);
  /** N'afficher que les sujets dont un élément n'est pas prêt. */
  const [todoOnly, setTodoOnly] = useState(false);
  // La largeur du tableau : les colonnes les moins utiles s'effacent quand la place manque.
  const table = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const open_ = !!rd;
  useEffect(() => {
    const el = table.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [open_]);
  const airStory = rd?.air?.story;
  useEffect(() => {
    if (follow && airStory) document.querySelector('.nr-row.air')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [follow, airStory]);
  const write = can('newsroom.write');
  const build = can('newsroom.rundown');
  const roomList = roomNames(useLive((x) => x.settings));
  // La régie du conducteur, choisie d'un clic sur sa pastille.
  const roomMenu = (e: React.MouseEvent) => {
    const items: MenuEntry[] = ['', ...new Set([...roomList, rd?.room ?? ''].filter(Boolean))].map((r) => ({
      label: r || '—',
      icon: (rd?.room ?? '') === r ? <Check size={14} /> : <span style={{ width: 14 }} />,
      onClick: () => void send([{ op: 'patchRundown', room: r }]),
    }));
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, items);
  };
  // Flèches haut / bas : sujet précédent / suivant (hors champs de texte).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, [contenteditable]') || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      const list = useLive.getState().stories.filter((s) => !s.brk);
      const i = list.findIndex((s) => s.id === useLive.getState().sel);
      const next = list[e.key === 'ArrowDown' ? Math.min(i + 1, list.length - 1) : Math.max(i - 1, 0)];
      if (next) {
        e.preventDefault();
        select(next.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const dialogs = dialog && <RundownDialog edit={dialog.kind === 'edit' ? (rd ?? undefined) : undefined} template={dialog.kind === 'template'} from={dialog.from} onClose={() => setDialog(null)} />;
  const picker = <Picker onNew={() => setDialog({ kind: 'new' })} onEdit={() => setDialog({ kind: 'edit' })} onTemplate={(from) => setDialog({ kind: 'template', from })} />;
  if (!rd)
    return (
      <section className="nr-rd" style={fixed ? { width: fixed, flex: 'none' } : undefined}>
        <div className="nr-rdhead">
          {picker}
        </div>
        <div className="nr-empty">
          <Empty icon={ListOrdered} text={t('No rundown open')}>
            {can('newsroom.manage') && (
              <button type="button" className="st-btn primary" onClick={() => setDialog({ kind: 'new' })}>
                <Plus size={14} /> {t('New rundown')}
              </button>
            )}
          </Empty>
        </div>
        {dialogs}
      </section>
    );
  const ready = stories.filter((x) => !x.prep);
  const prepList = stories.filter((x) => x.prep && !x.brk);
  const pg = pages(ready);
  const live = stories.filter(onAir);
  const counted = ready.filter(timed);
  const planned = counted.reduce((n, s) => n + s.plan, 0);
  const total = counted.reduce((n, s) => n + est(s, rate), 0);
  const chg = new Set(rd.mos && rd.sentAt ? stories.filter((x) => !x.prep && x.updated > rd.sentAt!).map((x) => x.id) : []);
  const diff = total - (rd.end - rd.start);
  const airIdx = rd.air ? live.findIndex((s) => s.id === rd.air!.story) : -1;
  const nextId = airIdx > -1 ? live[airIdx + 1]?.id : undefined;
  const todoCount = ready.filter((x) => !x.brk && hasPending(x)).length;
  const keep = (x: Story) => !todoOnly || (!x.brk && hasPending(x));
  // La durée de chaque partie, dite sur la pause qui la ferme.
  const parts = new Map<string, number>();
  {
    let n = 0;
    for (const x of ready) {
      if (x.brk) {
        parts.set(x.id, n);
        n = 0;
      } else if (onAir(x)) n += est(x, rate);
    }
  }
  const others = (id: string) => {
    const seen = new Map<string, string>();
    for (const p of people) if (p.rd === rd.id && p.story === id && p.id !== me?.user.id) seen.set(p.id, p.name);
    return [...seen.entries()];
  };
  const add = async (after: string | null, brk = false) => {
    const r = await send([{ op: 'addStory', after, brk, slug: brk ? t('Break') : '', kind: brk ? '' : (useLive.getState().settings.kinds[0] ?? '') }]);
    if (r && !brk && r.created[0]) select(r.created[0]);
  };
  const rowMenu = (e: React.MouseEvent, s: Story) => {
    e.preventDefault();
    const items: MenuEntry[] = [{ note: s.slug || t('Untitled') }];
    if (build) {
      items.push({ label: t('Add a story after'), icon: <Plus size={14} />, onClick: () => void add(s.id) });
      items.push({ label: t('Add a break after'), icon: <Repeat size={14} />, onClick: () => void add(s.id, true) });
      items.push({ label: t('Duplicate'), icon: <Copy size={14} />, onClick: () => void duplicate(s) });
    }
    if (rd.air && !s.brk && can('newsroom.air') && s.id !== rd.air.story)
      items.push({ label: t('Put on air'), icon: <Radio size={14} />, onClick: () => void send([{ op: 'airSet', story: s.id }]) });
    if (s.brk && build) items.push({ label: t('Rename'), icon: <Pencil size={14} />, onClick: () => void renameBreak(s) });
    if (!s.brk && build)
      items.push({
        label: s.prep ? t('Put back in the rundown') : t('Move to preparation'),
        icon: <Inbox size={14} />,
        onClick: () => void send([{ op: 'patchStory', id: s.id, fields: { prep: !s.prep } }]),
      });
    if (!s.brk && build) items.push({ label: t('Copy to…'), icon: <CopyPlus size={14} />, onClick: () => setCopy([s.id]) });
    if (!s.brk) items.push({ label: t('History'), icon: <HistoryIcon size={14} />, onClick: () => setHist({ story: s.id, title: s.slug || t('Untitled') }) });
    if (!s.brk && can('newsroom.write'))
      items.push({
        label: s.float ? t('Count in the timing') : t('Leave out of the timing'),
        icon: s.float ? <Eye size={14} /> : <EyeOff size={14} />,
        onClick: () => void send([{ op: 'patchStory', id: s.id, fields: { float: !s.float } }]),
      });
    if (build) {
      items.push('sep');
      items.push({
        label: t('Delete'),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: async () => {
          if (!s.brk && !(await confirmDialog({ title: t('Delete {name}?', { name: s.slug || t('Untitled') }), confirm: t('Delete'), danger: true }))) return;
          void send([{ op: 'deleteStory', id: s.id }]);
        },
      });
    }
    openContextMenu(e, items);
  };
  const duplicate = async (s: Story) => {
    const text = s.blocks.map((b) => b.text).join('\n\n');
    const r = await send([{ op: 'addStory', after: s.id, slug: s.slug, kind: s.kind, presenter: s.presenter, plan: s.plan, text }]);
    if (r?.created[0]) select(r.created[0]);
  };
  const renameBreak = async (s: Story) => {
    const v = await promptDialog({ title: t('Break'), value: s.slug, confirm: t('Save') });
    if (v !== null) void send([{ op: 'patchStory', id: s.id, fields: { slug: v } }]);
  };
  /** Déposé avant `target` (ou à la fin d'une section) : passe dans la section d'arrivée. */
  const drop = (target: string | null, toPrep = false) => {
    const moved = stories.find((x) => x.id === drag);
    if (drag && moved && drag !== target) {
      const prep = target ? !!stories.find((x) => x.id === target)?.prep : toPrep;
      const ops: Op[] = [{ op: 'moveStory', id: drag, before: target }];
      if (!moved.brk && !!moved.prep !== prep) ops.push({ op: 'patchStory', id: drag, fields: { prep } });
      void send(ops);
    }
    setDrag(null);
    setOver(null);
  };
  // Un élément MOS (appareil, plugin) glissé sur une ligne va dans ce sujet ; en fin de liste, il
  // devient un nouveau sujet.
  const mayDrop = (e: React.DragEvent) => !drag && write && e.dataTransfer.types.includes('text/plain');
  const itemDnd = (id: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!mayDrop(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setInto(id ?? '__end');
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setInto(null);
    },
    onDrop: (e: React.DragEvent) => {
      setInto(null);
      if (drag) return;
      const data = e.dataTransfer.getData('text/plain');
      if (!write || !isItem(data)) return;
      e.preventDefault();
      e.stopPropagation();
      void dropItem(data, id);
    },
  });
  const dnd = (id: string, takes = true, item = takes ? itemDnd(id) : NO_ITEM) =>
    build
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            setDrag(id);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', id);
          },
          onDragOver: (e: React.DragEvent) => {
            if (!drag) return item.onDragOver(e);
            e.preventDefault();
            setOver(id);
          },
          onDragLeave: item.onDragLeave,
          onDrop: (e: React.DragEvent) => {
            if (!drag) return item.onDrop(e);
            e.preventDefault();
            drop(id);
          },
          onDragEnd: () => {
            setDrag(null);
            setOver(null);
          },
        }
      : takes
        ? item
        : {};
  const tail = itemDnd(null);
  let cols = COLS.filter((c) => c.fixed || shown.includes(c.id));
  const need = () => cols.reduce((n, c) => n + c.px + 8, 16);
  while (width && need() > width) {
    const out = cols.filter((c) => !c.fixed).sort((a, b) => (a.drop ?? 0) - (b.drop ?? 0))[0];
    if (!out) break;
    cols = cols.filter((c) => c !== out);
  }
  const grid = { gridTemplateColumns: cols.map((c) => c.w).join(' ') };
  const colMenu = (e: React.MouseEvent) => {
    const items: MenuEntry[] = COLS.filter((c) => !c.fixed).map((c) => ({
      label: t(c.label),
      icon: shown.includes(c.id) ? <Check size={14} /> : <span style={{ width: 14 }} />,
      onClick: () => setShown((v) => (v.includes(c.id) ? v.filter((x) => x !== c.id) : [...v, c.id])),
    }));
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, items);
  };
  // Le minutage de chaque sujet compté : heure de passage, cumul, et heure à tenir pour finir à l'heure.
  const times = new Map<string, { at: number; cume: number; back: number }>();
  {
    let clock = rd.start;
    let left = total;
    for (const x of ready) {
      if (x.brk) {
        if (x.plan > 0) {
          clock += x.plan;
          left -= x.plan;
        }
        continue;
      }
      times.set(x.id, { at: clock, cume: clock - rd.start, back: rd.end - left });
      if (onAir(x)) {
        clock += est(x, rate);
        left -= est(x, rate);
      }
    }
  }
  const prepPlanned = prepList.reduce((n, x) => n + x.plan, 0);
  const prepTotal = prepList.reduce((n, x) => n + est(x, rate), 0);
  const row = (s: Story) => {
    if (s.brk)
      return (
        <div key={s.id} className={`nr-break${over === s.id ? ' drop' : ''}`} onContextMenu={(e) => rowMenu(e, s)} onDoubleClick={() => build && void renameBreak(s)} {...dnd(s.id, false)}>
          <Repeat size={12} /> {s.slug || t('Break')}
          <span className="st-spacer" />
          {brkEdit === s.id ? (
            <input
              className="nr-bdin"
              autoFocus
              defaultValue={s.plan ? fmt(s.plan) : ''}
              placeholder="0:00"
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') setBrkEdit(null);
              }}
              onBlur={(e) => {
                const v = e.target.value.trim() ? parseDur(e.target.value) : 0;
                if (v !== null && v !== s.plan) void send([{ op: 'patchStory', id: s.id, fields: { plan: v } }]);
                setBrkEdit(null);
              }}
            />
          ) : (
            <button type="button" className={`nr-bdur${s.plan ? '' : ' zero'}`} title={t('Duration')} disabled={!build} onClick={(e) => (e.stopPropagation(), setBrkEdit(s.id))}>
              <Timer size={12} /> {fmt(s.plan)}
            </button>
          )}
          {!!parts.get(s.id) && <span className="sub">{fmt(parts.get(s.id)!)}</span>}
        </div>
      );
    const tm = times.get(s.id);
    const eds = others(s.id);
    const li = live.indexOf(s);
    const airCls = !rd.air ? '' : s.id === rd.air.story ? ' air' : s.id === nextId ? ' next' : li > -1 && li < airIdx ? ' done' : '';
    const ctx: Cell = { s, rate, pg: s.float || s.prep ? '—' : (pg.get(s.id) ?? ''), tm: s.float || s.prep ? undefined : tm, eds, build, dp: rd.presenter ?? '', chg: chg.has(s.id) };
    return (
      <div
        key={s.id}
        style={grid}
        className={`nr-row${airCls}${sel === s.id ? ' sel' : ''}${s.float ? ' float' : ''}${over === s.id ? ' drop' : ''}${into === s.id ? ' into' : ''}${drag === s.id ? ' dragging' : ''}`}
        onClick={() => select(s.id)}
        onContextMenu={(e) => rowMenu(e, s)}
        {...dnd(s.id)}
      >
        {cols.map((c) => (
          <Fragment key={c.id}>{c.cell(ctx)}</Fragment>
        ))}
      </div>
    );
  };
  const more = (e: React.MouseEvent) => {
    const items: MenuEntry[] = [];
    if (build)
      items.push({
        label: t('Default presenter'),
        icon: <UserRound size={14} />,
        side: rd.presenter || undefined,
        onClick: () => setPres(true),
      });
    if (can('newsroom.manage')) items.push({ label: t('Duplicate'), icon: <Copy size={14} />, onClick: () => setDialog({ kind: 'new', from: rd.id }) });
    if (build && ready.some((x) => !x.brk)) items.push({ label: t('Copy the stories to…'), icon: <CopyPlus size={14} />, onClick: () => setCopy(ready.filter((x) => !x.brk).map((x) => x.id)) });
    items.push({ label: t('History'), icon: <HistoryIcon size={14} />, onClick: () => setHist({ title: rd.name }) });
    items.push({ label: t('Media'), icon: <Film size={14} />, onClick: () => setMedia(true) });
    items.push({ label: t('Export XML'), icon: <Download size={14} />, onClick: () => exportXml(rd, stories) });
    items.push({ label: t('Follow the air'), icon: follow ? <Check size={14} /> : <span style={{ width: 14 }} />, onClick: () => setFollow(!follow) });
    items.push('sep', { note: t('Text size') });
    for (const [v, l] of [['', 'Normal'], ['l', 'Large'], ['xl', 'Very large']] as const)
      items.push({ label: t(l), icon: size === v ? <Check size={14} /> : <span style={{ width: 14 }} />, onClick: () => setSize(v) });
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.right - 220, clientY: r.bottom + 4 }, items);
  };
  return (
    <section className="nr-rd" style={fixed ? { width: fixed, flex: 'none' } : undefined}>
      <div className="nr-rdhead">
        {picker}
        <b className="nr-print">
          {rd.name}
          {!rd.template && ` · ${dayLabel(rd.day, locale())} · ${hm(rd.start)} – ${hm(rd.end)}`}
        </b>
        {rd.template && <Badge>{t('TEMPLATE')}</Badge>}
        {!rd.template && can('newsroom.air') && (
          <button type="button" className={`st-btn small${rd.air ? ' danger-solid' : ''}`} onClick={() => void send([{ op: rd.air ? 'airStop' : 'airStart' }])}>
            {rd.air ? <Square size={13} /> : <CircleDot size={13} />} {rd.air ? t('End of broadcast') : t('Go on air')}
          </button>
        )}
        {!rd.template && <SendButton rd={rd} stories={stories} />}
        <button type="button" className="nr-chip" title={t('Print')} onClick={() => setPaper(true)}>
          <Printer size={13} /> PDF
        </button>
        {!(rd.mos && rd.sentAt) &&
          (build ? (
            <button type="button" className="nr-chip who" title={t('Control room')} onClick={roomMenu}>
              <SlidersHorizontal size={12} /> {rd.room || t('Control room')}
            </button>
          ) : (
            rd.room && (
              <span className="nr-chip who" title={t('Control room')}>
                <SlidersHorizontal size={12} /> {rd.room}
              </span>
            )
          ))}
        {rd.presenter && (
          <span className="nr-chip who" title={t('Default presenter')}>
            <UserRound size={12} /> <span>{rd.presenter}</span>
          </span>
        )}
        {(todoCount > 0 || todoOnly) && (
          <button type="button" className={`nr-chip${todoOnly ? ' on' : ''}`} title={t('Items not ready')} onClick={() => setTodoOnly(!todoOnly)}>
            <AlertTriangle size={12} /> {todoCount}
          </button>
        )}
        <button type="button" className="st-icon-btn ghost nr-more" title={t('More')} onClick={more}>
          <MoreVertical size={16} />
        </button>
        <div className="nr-timing">
          <div>
            {t('Planned')}
            <b>{fmt(planned)}</b>
          </div>
          <div>
            {t('Estimated')}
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
      </div>
      {rd.air && <OnAirBar rd={rd} stories={stories} rate={rate} />}
      <div ref={table} className={`nr-table${size ? ` big-${size}` : ''}`}>
        <div className="nr-row h" style={grid}>
          {cols.map((c) =>
            c.id === 'grip' ? (
              <button key={c.id} type="button" className="nr-cols" title={t('Columns')} onClick={colMenu}>
                <Settings2 size={12} />
              </button>
            ) : (
              <span key={c.id} className={c.t ? 't' : undefined}>
                {c.head === false ? '' : t(c.label)}
              </span>
            ),
          )}
        </div>
        {ready.filter(keep).map(row)}
        <div
          className={`nr-tail${over === '__end' || into === '__end' ? ' drop' : ''}`}
          onDragOver={(e) => (drag ? (e.preventDefault(), setOver('__end')) : tail.onDragOver(e))}
          onDragLeave={tail.onDragLeave}
          onDrop={(e) => (drag ? (e.preventDefault(), drop(null)) : tail.onDrop(e))}
        >
          {build && (
            <>
              <button type="button" className="st-btn small ghost" onClick={() => void add(null)}>
                <Plus size={14} /> {t('Story')}
              </button>
              <button type="button" className="st-btn small ghost" onClick={() => void add(null, true)}>
                <Repeat size={13} /> {t('Break')}
              </button>
            </>
          )}
        </div>
        <div
          className={`nr-sect${over === '__prep' ? ' drop' : ''}`}
          onClick={() => setPrepOpen(!prepOpen)}
          onDragOver={(e) => drag && !stories.find((x) => x.id === drag)?.brk && (e.preventDefault(), setOver('__prep'))}
          onDrop={(e) => drag && (e.preventDefault(), drop(null, true))}
        >
          <ChevronDown size={14} className={prepOpen ? '' : 'shut'} />
          <b>{t('Preparation')}</b>
          <span className="n">{prepList.length}</span>
          <span className="st-spacer" />
          <span>
            {t('Planned')} <b>{fmt(prepPlanned)}</b>
          </span>
          <span>
            {t('Est.')} <b>{fmt(prepTotal)}</b>
          </span>
        </div>
        {prepOpen && prepList.filter(keep).map(row)}
      </div>
      {copy && <CopyDialog ids={copy} onClose={() => setCopy(null)} />}
      {hist && <HistoryDialog story={hist.story} title={hist.title} onClose={() => setHist(null)} />}
      {paper && <Paper rd={rd} stories={stories} onClose={() => setPaper(false)} />}
      {pres && (
        <Modal title={t('Default presenter')} icon={<UserRound size={16} />} onClose={() => setPres(false)}>
          <div className="mk-modal-body">
            <PersonPick
              value={rd.presenter ?? ''}
              prefer="presenter"
              onChange={(v) => {
                void send([{ op: 'patchRundown', presenter: v }]);
                setPres(false);
              }}
            />
          </div>
        </Modal>
      )}
      {media && <MediaList stories={stories.filter((x) => !x.prep)} onClose={() => setMedia(false)} />}
      {dialogs}
    </section>
  );
}

const xesc = (v: unknown) => String(v ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** Le conducteur en XML (sujets dans l'ordre, texte, éléments), téléchargé. */
function exportXml(rd: Rundown, stories: Story[]) {
  const attrs = (o: Record<string, unknown>) =>
    Object.entries(o)
      .filter(([, v]) => v !== undefined && v !== '' && v !== false)
      .map(([k, v]) => ` ${k}="${xesc(v)}"`)
      .join('');
  const block = (b: Block) => {
    if (!b.mos) return `      <text${attrs({ cam: b.cam })}>${xesc(b.text)}</text>`;
    const m = b.mos;
    const meta = m.metadata.map((x) => `<mosExternalMetadata${attrs({ scope: x.scope, schema: x.schema })}>${x.payload}</mosExternalMetadata>`).join('');
    return `      <item${attrs({ kind: m.kind, mosId: m.mosId, objId: m.objId, slug: m.slug, channel: m.channel, dur: m.dur, tb: m.tb, status: m.status })}>${meta}</item>`;
  };
  const story = (s: Story) =>
    `    <story${attrs({ id: s.id, slug: s.slug, kind: s.kind, presenter: s.presenter, assignee: s.assignee, status: s.status, plan: s.plan, float: s.float, break: s.brk, prep: s.prep })}>\n${s.blocks.map(block).join('\n')}\n    </story>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<rundown${attrs({ id: rd.id, name: rd.name, day: rd.day, start: rd.start, end: rd.end })}>\n${stories.map(story).join('\n')}\n</rundown>\n`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  a.download = `${rd.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}_${rd.day}.xml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
