// Le conducteur : son choix, son minutage, ses sujets dans l'ordre (glisser pour déplacer, clic
// droit pour le reste) et qui est dans chaque sujet.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Box,
  Check,
  ChevronDown,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  Film,
  History as HistoryIcon,
  Inbox,
  LayoutTemplate,
  Layers,
  Library,
  ListOrdered,
  Lock,
  Mic,
  Pause,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Timer,
  Radio,
  Settings2,
  SkipForward,
  Trash2,
  Video,
  type LucideIcon,
} from 'lucide-react';
import { Dropdown, Empty, Modal, confirmDialog, locale, openContextMenu, promptDialog, t, toast, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { HistoryDialog } from './History';
import { inviteId, stateOf, useCall } from './call';
import { can, loadList, open, roomNames, select, send, useLive, type Block, type Op, type Rundown, type Story } from './live';
import { airEnd, channelName, dropItem, elKind, isItem, useMos, type MosObj } from './mos';
import { jingleIcon, LibraryPick, players, sounds } from './Elements';
import { DurPick, Pop } from './Pop';
import { Avatar, Grip, Splitter, StatusBadge, deleteKey, itemState, useServerNow } from './parts';
import { usePref } from './prefs';
import { RundownTools, hasPending, type DeskView } from './Head';
import { showOf, useShow, useShows, type ShowJingle } from './shows';
import { actual, bare, clipSecs, dayLabel, est, fmt, held, hm, hms, jingleSecs, mosSecs, onAir, pages, parseHm, speakSecs, today } from './time';

/** Une séquence : un bandeau, trois traits. */
export function SeqIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12h18" />
      <path d="M8 6h8" />
      <path d="M8 18h8" />
    </svg>
  );
}

/** Ce qui compte dans le minutage : les sujets à l'antenne et les pauses minutées. */
export const timed = (s: Story) => onAir(s) || (s.brk && !s.prep && s.plan > 0);

/** Ce qu'une case de la ligne reçoit. */
interface Cell {
  /** Peut changer la durée prévue. */
  write: boolean;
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

const EL_ICON: Record<string, LucideIcon> = { VIDEO: Film, CG: Layers, LIVE: Radio, AUDIO: Mic, CALL: Phone };


/** Le lecteur d'un jingle (sans choix : le premier proposé). */
function jingleChannel(s: Story): string {
  const m = s.blocks.find((b) => b.mos)?.mos;
  if (!m) return '';
  if (m.channel) return channelName(m.channel);
  return (m.kind === 'AUDIO' ? sounds() : players())[0]?.label ?? '';
}

/** Les éléments d'un sujet en icônes : la consigne caméra, puis chaque élément (à fournir en pâle)
 *  avec l'état dit par son appareil. Un jingle : son genre et son lecteur. */
function Items({ s }: { s: Story }) {
  if (s.jingle) {
    const m = s.blocks.find((b) => b.mos)?.mos;
    const k = m?.kind === 'AUDIO' ? 'AUDIO' : 'VIDEO';
    const Icon = jingleIcon(k);
    const [st] = m?.status ? itemState(m.status) : [''];
    return (
      <span className="items">
        <span className={`it k-${k}`} title={m?.slug}>
          <Icon size={12} />
          {st && <i className={`st-dot ${st}`} />}
        </span>
        <span className="chn">{jingleChannel(s)}</span>
      </span>
    );
  }
  const invites = useCall((x) => x.invites);
  const out: { key: string; Icon: LucideIcon; todo: boolean; tip: string; k: string; st: string }[] = [];
  const cam = s.blocks.find((b) => b.kind === 'text' && b.cam);
  if (cam) out.push({ key: 'cam', Icon: Video, todo: false, tip: cam.cam, k: 'CAM', st: '' });
  for (const b of s.blocks as Block[]) {
    if (b.kind !== 'mos' || !b.mos) continue;
    const k = elKind(b.mos.objId, b.mos.kind);
    const todo = !b.mos.mosId && k !== 'CALL';
    // Un invité Call : son état chez Call (programmée, envoyée, en test, prêt…).
    let [st, label] = todo ? ['', 'To supply'] : itemState(b.mos.status);
    if (k === 'CALL') [label, st] = stateOf(invites[inviteId(b.mos)]?.state);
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

/** La durée prévue d'une ligne (sujet, pause), réglée sur place (minutes et secondes). Ce qui se
 *  passe dans la fenêtre ne remonte pas à la ligne (clic, double clic, glisser). */
function PlanPick({ s, cls, btn, title, children }: { s: Story; cls: string; btn: string; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <span className={cls} onClick={stop} onDoubleClick={stop} onPointerDown={stop} onContextMenu={stop}>
      <button ref={ref} type="button" className={`${btn}${open ? ' open' : ''}`} title={title} draggable={false} onClick={() => setOpen(!open)}>
        {children}
      </button>
      {open && <DurPick anchor={ref.current} value={s.plan} onCommit={(v) => void send([{ op: 'patchStory', id: s.id, fields: { plan: v } }])} onClose={() => setOpen(false)} />}
    </span>
  );
}

/** La durée prévue d'un sujet. */
function PlanCell({ s, write }: { s: Story; write: boolean }) {
  if (!write || s.jingle) return T(s.plan);
  return (
    <PlanPick s={s} cls="t pv" btn="dpk" title={t('Planned')}>
      {fmt(s.plan)}
    </PlanPick>
  );
}

/** Les colonnes du conducteur ; `fixed` : toujours là ; `px` : sa largeur (au moins) ; `drop` :
 *  l'ordre où elle s'efface quand la place manque (le plus petit d'abord). */
const COLS: { id: string; label: string; w: string; px: number; drop?: number; t?: boolean; fixed?: boolean; head?: false; cell: (c: Cell) => ReactNode }[] = [
  { id: 'grip', label: 'Columns', w: '16px', px: 16, fixed: true, head: false, cell: (c) => <Grip on={c.build} /> },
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
  { id: 'kind', label: 'Type', w: '74px', px: 74, drop: 7, cell: (c) => <span className="ty">{c.s.jingle ? t('MEDIA') : c.s.kind}</span> },
  { id: 'presenter', label: 'Presenter', w: '96px', px: 96, drop: 6, cell: (c) => <span className={`who${c.s.presenter === c.dp ? ' dim' : ''}`}>{c.s.presenter}</span> },
  { id: 'assignee', label: 'Assigned', w: '96px', px: 96, drop: 5, cell: (c) => <span className="who">{c.s.assignee}</span> },
  { id: 'plan', label: 'Planned', w: '54px', px: 54, drop: 8, t: true, cell: (c) => <PlanCell s={c.s} write={c.write} /> },
  { id: 'speak', label: 'Read', w: '54px', px: 54, drop: 3, t: true, cell: (c) => (c.s.jingle ? T(undefined) : T(speakSecs(c.s, c.rate))) },
  { id: 'clip', label: 'Clips', w: '54px', px: 54, drop: 4, t: true, cell: (c) => T(c.s.jingle ? jingleSecs(c.s) : clipSecs(c.s)) },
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
  {
    id: 'status',
    label: 'Status',
    w: '84px',
    px: 84,
    fixed: true,
    cell: (c) => {
      if (!c.s.jingle) return <StatusBadge s={c.s.status} />;
      const end = airEnd(c.s.blocks.find((b) => b.mos)?.mos?.metadata) || 'NEXT';
      return (
        <span className="nr-st nr-ams">
          <span className={`at on sm m-${end.toLowerCase()}`}>{end}</span>
        </span>
      );
    },
  },
];
const DEFAULT_COLS = ['page', 'items', 'kind', 'presenter', 'plan', 'total', 'time'];

/** Recopier des sujets à la fin d'un autre conducteur. */
export function CopyDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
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
        const r = await api<Rundown>('POST', '/api/rundowns', { name: name.trim(), day: template ? '' : day, start: s, end: endSec, from: from || null, template, room, show, presenters: showOf(show)?.presenters.slice(0, 1) ?? [] });
        await loadList();
        await open(r.id);
        // Un conducteur neuf : son sujet vide est prêt.
        if (!from) select(useLive.getState().stories.find((x) => !bare(x))?.id ?? null);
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

/** Le nom d'une ligne, pour la confirmation d'un retrait. */
const rowName = (s: Story) => s.slug || (s.seq ? t('Sequence') : s.brk ? t('Break') : s.jingle ? t('Media item') : t('Untitled'));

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

/** Ce qu'on insère dans le conducteur : un sujet, une pause, une séquence, les jingles de
 *  l'émission et la bibliothèque (`only` : les jingles seuls, depuis la barre du bas). */
function InsertMenu({ anchor, jingles, only, onPick, onClose }: { anchor: HTMLElement; jingles: ShowJingle[]; only: boolean; onPick: (w: 'story' | 'brk' | 'seq' | 'lib' | ShowJingle) => void; onClose: () => void }) {
  return (
    <Pop anchor={anchor} width={250} gap={only ? 8 : 4} className="insm" onClose={onClose}>
      {!only && (
        <>
          <button type="button" className="it" onClick={() => onPick('story')}>
            <Plus size={14} />
            <span className="nm">{t('Story')}</span>
          </button>
          <button type="button" className="it" onClick={() => onPick('brk')}>
            <Pause size={14} />
            <span className="nm">{t('Break')}</span>
          </button>
          <button type="button" className="it" onClick={() => onPick('seq')}>
            <SeqIcon size={14} />
            <span className="nm">{t('Sequence')}</span>
          </button>
          {jingles.length > 0 && (
            <>
              <div className="sp" />
              <div className="hd">{t('Media items')}</div>
            </>
          )}
        </>
      )}
      {jingles.map((j) => {
        const Icon = jingleIcon(j.kind);
        return (
          <button key={j.id} type="button" className={`it jl k-${j.kind}`} onClick={() => onPick(j)}>
            <span className="ki">
              <Icon size={13} />
            </span>
            <span className="nm">{j.slug}</span>
            <small className="mono">{fmt(j.secs)}</small>
          </button>
        );
      })}
      {(jingles.length > 0 || !only) && <div className="sp" />}
      <button type="button" className="it" onClick={() => onPick('lib')}>
        <Library size={14} />
        <span className="nm">{t('Library')}</span>
      </button>
    </Pop>
  );
}

/** Le titre d'une séquence écrit sur place : Entrée ou un clic ailleurs le garde, Échap l'annule
 *  (une séquence qu'on vient de poser garde son titre par défaut). */
function SeqInput({ s, fresh, onDone }: { s: Story; fresh: boolean; onDone: () => void }) {
  const [v, setV] = useState(s.slug || t('Sequence'));
  const done = useRef(false);
  const end = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const x = v.trim();
    if (keep && x && x !== s.slug) void send([{ op: 'patchStory', id: s.id, fields: { slug: x } }], fresh ? { join: s.id } : {});
    onDone();
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <input
      className="seqin"
      value={v}
      autoFocus
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          end(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          end(false);
        }
      }}
      onBlur={() => end(true)}
      onClick={stop}
      onDoubleClick={stop}
      onPointerDown={stop}
    />
  );
}

/** La part de la préparation dans la hauteur, par défaut et au plus ; sa hauteur au moins, et
 *  celle qui reste au conducteur. */
const PREP = { share: 0.35, max: 0.8, min: 120, rest: 160 };

export function RundownView({ width: fixed, view }: { width?: number; view: DeskView }) {
  const rd = useLive((s) => s.rd);
  const stories = useLive((s) => s.stories);
  const people = useLive((s) => s.people);
  const me = useLive((s) => s.me);
  const sel = useLive((s) => s.sel);
  const rate = useLive((s) => s.settings.readRate);
  const [dialog, setDialog] = useState(false);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [into, setInto] = useState<string | null>(null);
  const [copy, setCopy] = useState<string[] | null>(null);
  const [hist, setHist] = useState<{ story?: string; title: string } | null>(null);
  /** Le « + » ouvert entre deux lignes (après celle-ci), ou le menu Jingle de la barre. */
  const [ins, setIns] = useState<{ after: string | null; el: HTMLElement; jingles?: boolean } | null>(null);
  const [lib, setLib] = useState<string | null | undefined>(undefined);
  const show = useShow();
  useMos((x) => x.info);
  const [shown, setShown] = usePref<string[]>('cols', DEFAULT_COLS);
  const [prepShare, setPrepShare] = usePref<number>('prepShare', PREP.share);
  /** La séquence dont on écrit le titre (`fresh` : on vient de la poser). */
  const [seqEdit, setSeqEdit] = useState<{ id: string; fresh: boolean } | null>(null);
  // La hauteur des deux zones, pour la poignée entre elles.
  const zones = useRef<HTMLDivElement>(null);
  const [zonesH, setZonesH] = useState(0);
  const { size, follow, todoOnly } = view;
  // La largeur du tableau : les colonnes les moins utiles s'effacent quand la place manque.
  const table = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const open_ = !!rd;
  useEffect(() => {
    const el = table.current;
    if (!el) return;
    const z = zones.current;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      if (z) setZonesH(z.clientHeight);
    });
    ro.observe(el);
    if (z) ro.observe(z);
    setWidth(el.clientWidth);
    if (z) setZonesH(z.clientHeight);
    return () => ro.disconnect();
  }, [open_]);
  const airStory = rd?.air?.story;
  useEffect(() => {
    if (follow && airStory) document.querySelector('.nr-row.air')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [follow, airStory]);
  const write = can('newsroom.write');
  const media = can('newsroom.media');
  const build = can('newsroom.rundown');
  const mayDelete = can('newsroom.rundown.delete');
  // Flèches haut / bas : sujet précédent / suivant (hors champs de texte).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, [contenteditable]') || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      // Dans l'ordre affiché : le conducteur, puis la préparation (d'une séquence ou d'une pause
      // choisie : le sujet d'à côté).
      const all = useLive.getState().stories;
      const rows = [...all.filter((s) => !s.prep), ...all.filter((s) => s.prep && !bare(s))];
      const i = rows.findIndex((s) => s.id === useLive.getState().sel);
      const down = e.key === 'ArrowDown';
      const list = rows.filter((s) => !bare(s));
      const next = i < 0 ? list[0] : down ? (rows.slice(i + 1).find((s) => !bare(s)) ?? list.at(-1)) : (rows.slice(0, i).findLast((s) => !bare(s)) ?? list[0]);
      if (next) {
        e.preventDefault();
        select(next.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Retour arrière ou Suppr : la ligne choisie (hors champs ; un morceau choisi passe avant).
  const delRow = useRef<() => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!deleteKey(e) || useLive.getState().pick || !useLive.getState().sel) return;
      e.preventDefault();
      delRow.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!rd)
    return (
      <section className="nr-rd" style={fixed ? { width: fixed, flex: 'none' } : undefined}>
        <div className="nr-empty">
          <Empty icon={ListOrdered} text={t('No rundown open')}>
            {can('newsroom.manage') && (
              <button type="button" className="st-btn primary" onClick={() => setDialog(true)}>
                <Plus size={14} /> {t('New rundown')}
              </button>
            )}
          </Empty>
        </div>
        {dialog && <RundownDialog onClose={() => setDialog(false)} />}
      </section>
    );
  const ready = stories.filter((x) => !x.prep);
  const prepList = stories.filter((x) => x.prep && !bare(x));
  const pg = pages(ready);
  const live = stories.filter(onAir);
  const counted = ready.filter(timed);
  const total = counted.reduce((n, s) => n + est(s, rate), 0);
  const chg = new Set(rd.mos && rd.sentAt ? stories.filter((x) => !x.prep && x.updated > rd.sentAt!).map((x) => x.id) : []);
  const airIdx = rd.air ? live.findIndex((s) => s.id === rd.air!.story) : -1;
  const nextId = airIdx > -1 ? live[airIdx + 1]?.id : undefined;
  const keep = (x: Story) => !todoOnly || (!bare(x) && hasPending(x));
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
  const add = async (after: string | null, brk = false, prep = false) => {
    const r = await send([{ op: 'addStory', after, brk, prep, slug: brk ? t('Break') : '', kind: brk ? '' : (useLive.getState().settings.kinds[0] ?? '') }]);
    if (r && !brk && r.created[0]) select(r.created[0]);
  };
  /** Une séquence posée à sa place, son titre prêt à écrire. */
  const addSeq = async (after: string | null) => {
    const r = await send([{ op: 'addStory', after, seq: true, slug: t('Sequence') }]);
    if (r?.created[0]) setSeqEdit({ id: r.created[0], fresh: true });
  };
  const addJingle = async (after: string | null, j: { xml: string; kind: 'VIDEO' | 'AUDIO' }) => {
    const r = await send([{ op: 'addJingle', after, xml: j.xml, kind: j.kind }]);
    if (r?.created[0]) select(r.created[0]);
  };
  /** Ce qu'on insère : un sujet, une pause, une séquence, un jingle de l'émission, la bibliothèque. */
  const insert = (after: string | null, what: 'story' | 'brk' | 'seq' | 'lib' | ShowJingle) => {
    setIns(null);
    if (what === 'story') void add(after);
    else if (what === 'brk') void add(after, true);
    else if (what === 'seq') void addSeq(after);
    else if (what === 'lib') setLib(after);
    else void addJingle(after, what);
  };
  const rowMenu = (e: React.MouseEvent, s: Story) => {
    e.preventDefault();
    const items: MenuEntry[] = [{ note: s.slug || t('Untitled') }];
    const story = !bare(s) && !s.jingle;
    if (build) {
      items.push({ label: t('Add a story after'), icon: <Plus size={14} />, onClick: () => void add(s.id, false, !!s.prep) });
      if (!s.prep) items.push({ label: t('Add a break after'), icon: <Pause size={14} />, onClick: () => void add(s.id, true) });
      if (story) items.push({ label: t('Duplicate'), icon: <Copy size={14} />, onClick: () => void duplicate(s) });
    }
    if (rd.air && !bare(s) && can('newsroom.air') && s.id !== rd.air.story)
      items.push({ label: t('Put on air'), icon: <Radio size={14} />, onClick: () => void send([{ op: 'airSet', story: s.id }]) });
    if (bare(s) && build) items.push({ label: t('Rename'), icon: <Pencil size={14} />, onClick: () => (s.seq ? setSeqEdit({ id: s.id, fresh: false }) : void renameBreak(s)) });
    if (story && build)
      items.push({
        label: s.prep ? t('Put back in the rundown') : t('Move to preparation'),
        icon: <Inbox size={14} />,
        onClick: () => void send([{ op: 'patchStory', id: s.id, fields: { prep: !s.prep } }]),
      });
    if (!bare(s) && build) items.push({ label: t('Copy to…'), icon: <CopyPlus size={14} />, onClick: () => setCopy([s.id]) });
    if (!s.brk) items.push({ label: t('History'), icon: <HistoryIcon size={14} />, onClick: () => setHist({ story: s.id, title: s.slug || t('Untitled') }) });
    if (story && can('newsroom.write'))
      items.push({
        label: s.float ? t('Count in the timing') : t('Leave out of the timing'),
        icon: s.float ? <Eye size={14} /> : <EyeOff size={14} />,
        onClick: () => void send([{ op: 'patchStory', id: s.id, fields: { float: !s.float } }]),
      });
    if (mayDelete) {
      items.push('sep');
      items.push({
        label: t('Delete'),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: async () => {
          if (!s.brk && !(await confirmDialog({ title: t('Delete {name}?', { name: rowName(s) }), confirm: t('Delete'), danger: true }))) return;
          void send([{ op: 'deleteStory', id: s.id }]);
        },
      });
    }
    openContextMenu(e, items);
  };
  const duplicate = async (s: Story) => {
    const text = s.blocks.map((b) => b.text).join('\n\n');
    const r = await send([{ op: 'addStory', after: s.id, slug: s.slug, kind: s.kind, presenter: s.presenter, plan: s.plan, text, onAir: s.onAir, crew: s.crew, prep: !!s.prep }]);
    if (r?.created[0]) select(r.created[0]);
  };
  const renameBreak = async (s: Story) => {
    const v = await promptDialog({ title: t('Break'), value: s.slug, confirm: t('Save') });
    if (v !== null) void send([{ op: 'patchStory', id: s.id, fields: { slug: v } }]);
  };
  // Les lignes montrées, zone par zone (la suivante ou la précédente prend la main après un retrait).
  const readyShown = ready.filter(keep);
  const prepShown = prepList.filter(keep);
  delRow.current = async () => {
    const s = stories.find((x) => x.id === useLive.getState().sel);
    if (!mayDelete || !s) return;
    const list = s.prep && !bare(s) ? prepShown : readyShown;
    const i = list.findIndex((x) => x.id === s.id);
    const next = i < 0 ? undefined : (list[i + 1] ?? list[i - 1]);
    if (!(await confirmDialog({ title: t('Delete {name}?', { name: rowName(s) }), confirm: t('Delete'), danger: true }))) return;
    const r = await send([{ op: 'deleteStory', id: s.id }]);
    if (r) select(next?.id ?? null);
  };
  /** Déposé avant `target` (ou à la fin d'une section) : passe dans la section d'arrivée. */
  const drop = (target: string | null, toPrep = false) => {
    const moved = stories.find((x) => x.id === drag);
    if (drag && moved && drag !== target) {
      const prep = target ? !!stories.find((x) => x.id === target)?.prep : toPrep;
      const ops: Op[] = [{ op: 'moveStory', id: drag, before: target }];
      if (!bare(moved) && !moved.jingle && !!moved.prep !== prep) ops.push({ op: 'patchStory', id: drag, fields: { prep } });
      void send(ops);
    }
    setDrag(null);
    setOver(null);
  };
  // Un élément MOS (appareil, plugin) glissé sur une ligne va dans ce sujet ; en fin de liste, il
  // devient un nouveau sujet.
  const takesItem = (id: string | null) => media && (id !== null || build);
  const mayDrop = (e: React.DragEvent, id: string | null) => !drag && takesItem(id) && e.dataTransfer.types.includes('text/plain');
  const itemDnd = (id: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!mayDrop(e, id)) return;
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
      if (!takesItem(id) || !isItem(data)) return;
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
  // La préparation (son en-tête, sa fin) prend le sujet glissé, à sa fin.
  const toPrep = (key: string) => ({
    onDragOver: (e: React.DragEvent) => {
      const d = stories.find((x) => x.id === drag);
      if (!drag || !d || bare(d) || d.jingle) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o === key ? null : o));
    },
    onDrop: (e: React.DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      drop(null, true);
    },
  });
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
      if (x.seq) continue;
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
  // La hauteur de la préparation : sa part gardée, dans ses bornes.
  const prepH = zonesH ? Math.round(Math.max(PREP.min, Math.min(zonesH * prepShare, zonesH * PREP.max, zonesH - PREP.rest))) : 0;
  const prepPlanned = prepList.reduce((n, x) => n + x.plan, 0);
  const prepTotal = prepList.reduce((n, x) => n + est(x, rate), 0);
  const row = (s: Story) => {
    if (s.seq) {
      const ed = build && seqEdit?.id === s.id;
      return (
        <div
          key={s.id}
          className={`nr-seq${sel === s.id ? ' sel' : ''}${ed ? ' sqe' : ''}${over === s.id ? ' drop' : ''}${drag === s.id ? ' dragging' : ''}`}
          onClick={() => select(s.id)}
          onContextMenu={(e) => rowMenu(e, s)}
          onDoubleClick={() => build && setSeqEdit({ id: s.id, fresh: false })}
          {...(ed ? {} : dnd(s.id, false))}
        >
          <Grip on={build && !ed} />
          <span className="sl">{pg.get(s.id)}</span>
          {ed ? <SeqInput s={s} fresh={seqEdit.fresh} onDone={() => setSeqEdit((x) => (x?.id === s.id ? null : x))} /> : <b>{s.slug || t('Sequence')}</b>}
        </div>
      );
    }
    if (s.brk)
      return (
        <div key={s.id} className={`nr-break${sel === s.id ? ' sel' : ''}${over === s.id ? ' drop' : ''}${drag === s.id ? ' dragging' : ''}`} onClick={() => select(s.id)} onContextMenu={(e) => rowMenu(e, s)} onDoubleClick={() => build && void renameBreak(s)} {...dnd(s.id, false)}>
          <Grip on={build} />
          <Pause size={12} /> {s.slug || t('Break')}
          <span className="st-spacer" />
          {build ? (
            <PlanPick s={s} cls="bdw" btn={`nr-bdur${s.plan ? '' : ' zero'}`} title={t('Duration')}>
              <Timer size={12} /> {fmt(s.plan)}
            </PlanPick>
          ) : (
            <span className={`nr-bdur${s.plan ? '' : ' zero'}`}>
              <Timer size={12} /> {fmt(s.plan)}
            </span>
          )}
          {!!parts.get(s.id) && <span className="sub">{fmt(parts.get(s.id)!)}</span>}
        </div>
      );
    const tm = times.get(s.id);
    const eds = others(s.id);
    const li = live.indexOf(s);
    const airCls = !rd.air ? '' : s.id === rd.air.story ? ' air' : s.id === nextId ? ' next' : li > -1 && li < airIdx ? ' done' : '';
    const jk = s.jingle ? (s.blocks.find((b) => b.mos)?.mos?.kind === 'AUDIO' ? ' jg k-AUDIO' : ' jg k-VIDEO') : '';
    const ctx: Cell = { s, rate, pg: s.jingle ? '' : s.float || s.prep ? '—' : (pg.get(s.id) ?? ''), tm: s.float || s.prep ? undefined : tm, eds, build, write, dp: rd.presenters?.[0] ?? '', chg: chg.has(s.id) };
    return (
      <div
        key={s.id}
        style={grid}
        className={`nr-row${jk}${airCls}${sel === s.id ? ' sel' : ''}${!s.slug && !s.jingle ? ' empty' : ''}${s.float ? ' float' : ''}${over === s.id ? ' drop' : ''}${into === s.id ? ' into' : ''}${drag === s.id ? ' dragging' : ''}`}
        onClick={() => select(s.id)}
        onContextMenu={(e) => rowMenu(e, s)}
        {...dnd(s.id, !s.jingle)}
      >
        {cols.map((c) => (
          <Fragment key={c.id}>{c.cell(ctx)}</Fragment>
        ))}
      </div>
    );
  };
  return (
    <section className="nr-rd" style={fixed ? { width: fixed, flex: 'none' } : undefined}>
      <RundownTools view={view} />
      {rd.air && <OnAirBar rd={rd} stories={stories} rate={rate} />}
      <div ref={zones} className="nr-zones">
        <div className="nr-zone" style={{ flex: `${1 - prepH / Math.max(1, zonesH)} 1 0` }}>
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
            {readyShown.map((s, i, list) => (
              <Fragment key={s.id}>
                {i > 0 && build && !drag && (
                  <div className={`nr-insz${ins && !ins.jingles && ins.after === list[i - 1].id ? ' on' : ''}`}>
                    <span className="ln" />
                    <button type="button" className="ipl" title={t('Insert')} onClick={(e) => setIns({ after: list[i - 1].id, el: e.currentTarget })}>
                      <Plus size={13} />
                    </button>
                  </div>
                )}
                {row(s)}
              </Fragment>
            ))}
            <div
              className={`nr-tail${over === '__end' || into === '__end' ? ' drop' : ''}`}
              onDragOver={(e) => (drag ? (e.preventDefault(), setOver('__end')) : tail.onDragOver(e))}
              onDragLeave={tail.onDragLeave}
              onDrop={(e) => (drag ? (e.preventDefault(), drop(null)) : tail.onDrop(e))}
            />
          </div>
          {build && (
            <div className="nr-rdbar">
              <button type="button" className="st-btn small ghost" onClick={() => insert(null, 'story')}>
                <Plus size={14} /> {t('Story')}
              </button>
              <button type="button" className="st-btn small ghost" onClick={() => insert(null, 'brk')}>
                <Pause size={13} /> {t('Break')}
              </button>
              <button type="button" className="st-btn small ghost" onClick={() => insert(null, 'seq')}>
                <SeqIcon size={13} /> {t('Sequence')}
              </button>
              <button type="button" className={`st-btn small ghost${ins?.jingles ? ' open' : ''}`} onClick={(e) => setIns(ins?.jingles ? null : { after: null, el: e.currentTarget, jingles: true })}>
                <Film size={13} /> {t('Media item')}
                <ChevronDown size={11} className="cv" />
              </button>
            </div>
          )}
        </div>
        <Splitter axis="y" sign={-1} value={prepH} min={PREP.min} max={Math.min(zonesH * PREP.max, zonesH - PREP.rest)} reset={zonesH * PREP.share} onChange={(v) => zonesH && setPrepShare(v / zonesH)} />
        <div className="nr-prep" style={{ flex: `${prepH / Math.max(1, zonesH)} 1 0` }}>
          <div className={`nr-sect fix${over === '__prep' ? ' drop' : ''}`} {...toPrep('__prep')}>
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
          <div className={`nr-table nr-ptable${size ? ` big-${size}` : ''}`}>
            {prepShown.map(row)}
            <div className={`nr-tail nr-ptail${over === '__ptail' ? ' drop' : ''}`} {...toPrep('__ptail')} />
          </div>
          {build && (
            <div className="nr-rdbar pb">
              <button type="button" className="st-btn small ghost" onClick={() => void add(prepList.at(-1)?.id ?? null, false, true)}>
                <Plus size={14} /> {t('Story')}
              </button>
            </div>
          )}
        </div>
      </div>
      {ins && <InsertMenu anchor={ins.el} jingles={show?.jingles ?? []} only={!!ins.jingles} onPick={(w) => insert(ins.after, w)} onClose={() => setIns(null)} />}
      {lib !== undefined && (
        <LibraryPick
          onPick={async (o: MosObj, kind) => {
            const after = lib;
            setLib(undefined);
            await addJingle(after, { xml: o.xml, kind });
          }}
          onClose={() => setLib(undefined)}
        />
      )}
      {copy && <CopyDialog ids={copy} onClose={() => setCopy(null)} />}
      {hist && <HistoryDialog story={hist.story} title={hist.title} onClose={() => setHist(null)} />}
    </section>
  );
}

const xesc = (v: unknown) => String(v ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** Le conducteur en XML (sujets dans l'ordre, texte, éléments), téléchargé. */
export function exportXml(rd: Rundown, stories: Story[]) {
  const attrs = (o: Record<string, unknown>) =>
    Object.entries(o)
      .filter(([, v]) => v !== undefined && v !== '' && v !== false)
      .map(([k, v]) => ` ${k}="${xesc(v)}"`)
      .join('');
  const block = (b: Block) => {
    if (!b.mos) return `      <text${attrs({ cam: b.cam })}>${xesc(b.text)}</text>`;
    const m = b.mos;
    const meta = m.metadata.map((x) => `<mosExternalMetadata${attrs({ scope: x.scope, schema: x.schema })}>${x.payload}</mosExternalMetadata>`).join('');
    return `      <item${attrs({ kind: m.kind, mosId: m.mosId, objId: m.objId, slug: m.slug, channel: m.channel, dur: m.dur, tb: m.tb, edStart: m.edStart, edDur: m.edDur, status: m.status })}>${meta}</item>`;
  };
  const story = (s: Story) =>
    `    <story${attrs({ id: s.id, slug: s.slug, kind: s.kind, presenter: s.presenter, assignee: s.assignee, status: s.status, plan: s.plan, float: s.float, break: s.brk, sequence: s.seq, jingle: s.jingle, prep: s.prep })}>\n${s.blocks.map(block).join('\n')}\n    </story>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<rundown${attrs({ id: rd.id, name: rd.name, day: rd.day, start: rd.start, end: rd.end, room: rd.room, presenters: (rd.presenters ?? []).join(', ') })}>\n${stories.map(story).join('\n')}\n</rundown>\n`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  a.download = `${rd.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}_${rd.day}.xml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
