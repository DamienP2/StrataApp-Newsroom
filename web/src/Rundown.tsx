// Le conducteur : son choix, son minutage, ses sujets dans l'ordre (glisser pour déplacer, clic
// droit pour le reste) et qui est dans chaque sujet.
import { useEffect, useState } from 'react';
import { ChevronDown, CircleDot, Clock, Copy, Eye, EyeOff, GripVertical, LayoutTemplate, ListOrdered, Pencil, Plus, Radio, Repeat, SkipForward, Square, Trash2 } from 'lucide-react';
import { Badge, Dropdown, Empty, Modal, confirmDialog, locale, openContextMenu, promptDialog, t, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { can, loadList, open, select, send, useLive, type Rundown, type Story } from './live';
import { dropItem, isItem } from './mos';
import { Avatar, StatusBadge, useServerNow } from './parts';
import { actual, dayLabel, daySecs, est, fmt, hm, hms, onAir, pages, parseHm, today } from './time';

const NO_ITEM = { onDragOver: () => {}, onDragLeave: () => {}, onDrop: () => {} };

/** Créer un conducteur, ou changer son nom et ses horaires. */
function RundownDialog({ edit, template: asTemplate, from: from0, onClose }: { edit?: Rundown; template?: boolean; from?: string; onClose: () => void }) {
  const list = useLive((s) => s.list);
  const template = edit ? !!edit.template : !!asTemplate;
  const src = list.find((r) => r.id === from0);
  const [name, setName] = useState(edit?.name ?? (src && asTemplate ? src.name : ''));
  const [day, setDay] = useState(edit?.day ?? today());
  const [start, setStart] = useState(hm(edit?.start ?? src?.start ?? 13 * 3600));
  const [end, setEnd] = useState(hm(edit?.end ?? src?.end ?? 13 * 3600 + 30 * 60));
  const [from, setFrom] = useState(from0 ?? '');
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
        await send([{ op: 'patchRundown', name: name.trim(), ...(template ? {} : { day }), start: s!, end: endSec }]);
      } else {
        const r = await api<Rundown>('POST', '/api/rundowns', { name: name.trim(), day: template ? '' : day, start: s, end: endSec, from: from || null, template });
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
  const rest = Math.max(0, (cur ? est(cur, rate) : 0) - (now - air.since) / 1000) + live.slice(i + 1).reduce((n, s) => n + est(s, rate), 0);
  let end = daySecs(now) + rest;
  if (end < rd.start - 43200) end += 86400;
  const diff = end - rd.end;
  return (
    <>
      <div>
        {t('Over/under')}
        <b className={diff > 0 ? 'over' : 'under'}>{fmt(diff, true)}</b>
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
  const list = useLive((s) => s.list);
  const menu = (e: React.MouseEvent) => {
    const entries: MenuEntry[] = [];
    let day = '';
    for (const r of list.filter((x) => !x.template)) {
      if (r.day !== day) {
        day = r.day;
        entries.push({ note: dayLabel(r.day, locale()) });
      }
      entries.push({ label: r.name, side: `${hm(r.start)} – ${hm(r.end)}`, onClick: () => void open(r.id) });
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
      <ListOrdered size={15} />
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

export function RundownView() {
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
  const write = can('newsroom.write');
  const build = can('newsroom.rundown');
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
      <section className="nr-rd">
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
  const pg = pages(stories);
  const live = stories.filter(onAir);
  const planned = live.reduce((n, s) => n + s.plan, 0);
  const total = live.reduce((n, s) => n + est(s, rate), 0);
  const diff = total - (rd.end - rd.start);
  const airIdx = rd.air ? live.findIndex((s) => s.id === rd.air!.story) : -1;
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
  const drop = (target: string | null) => {
    if (drag && drag !== target) void send([{ op: 'moveStory', id: drag, before: target }]);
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
  let clock = rd.start;
  return (
    <section className="nr-rd">
      <div className="nr-rdhead">
        {picker}
        {rd.template && <Badge>{t('TEMPLATE')}</Badge>}
        {!rd.template && can('newsroom.air') && (
          <button type="button" className={`st-btn small${rd.air ? ' danger-solid' : ''}`} onClick={() => void send([{ op: rd.air ? 'airStop' : 'airStart' }])}>
            {rd.air ? <Square size={13} /> : <CircleDot size={13} />} {rd.air ? t('End of broadcast') : t('Go on air')}
          </button>
        )}
        {!rd.template && (
          <button type="button" className="nr-chip" title={t('Send to the MOS devices')} disabled={!can('newsroom.rundown')} onClick={() => void send([{ op: 'patchRundown', mos: !rd.mos }])}>
            <span className={`st-dot ${rd.mos ? 'ok' : 'off'}`} /> MOS
          </button>
        )}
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
                <b className={diff > 0 ? 'over' : 'under'}>{fmt(diff, true)}</b>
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
      <div className="nr-table">
        <div className="nr-row h">
          <span />
          <span>{t('Page')}</span>
          <span>{t('Story')}</span>
          <span>{t('Type')}</span>
          <span>{t('Presenter')}</span>
          <span className="t">{t('Planned')}</span>
          <span className="t">{t('Est.')}</span>
          <span className="t">{t('Time')}</span>
          <span className="t">{t('Status')}</span>
        </div>
        {stories.map((s) => {
          if (s.brk)
            return (
              <div key={s.id} className={`nr-break${over === s.id ? ' drop' : ''}`} onContextMenu={(e) => rowMenu(e, s)} onDoubleClick={() => build && void renameBreak(s)} {...dnd(s.id, false)}>
                <Repeat size={12} /> {s.slug || t('Break')}
              </div>
            );
          const a = actual(s, rate);
          const at = clock;
          if (onAir(s)) clock += est(s, rate);
          const eds = others(s.id);
          const li = live.indexOf(s);
          const airCls = !rd.air ? '' : s.id === rd.air.story ? ' air' : li > -1 && li < airIdx ? ' done' : '';
          return (
            <div
              key={s.id}
              className={`nr-row${airCls}${sel === s.id ? ' sel' : ''}${s.float ? ' float' : ''}${over === s.id ? ' drop' : ''}${into === s.id ? ' into' : ''}${drag === s.id ? ' dragging' : ''}`}
              onClick={() => select(s.id)}
              onContextMenu={(e) => rowMenu(e, s)}
              {...dnd(s.id)}
            >
              <span className="grip">{build && <GripVertical size={13} />}</span>
              <span className="pg">{s.float ? '—' : pg.get(s.id)}</span>
              <span className="slug">
                <span className="txt">{s.slug || <i className="st-muted">{t('Untitled')}</i>}</span>
                {eds.map(([id, name]) => (
                  <Avatar key={id} id={id} name={name} />
                ))}
              </span>
              <span className="ty">{s.kind}</span>
              <span className="who">{s.presenter}</span>
              <span className="t">{fmt(s.plan)}</span>
              <span className={`t${s.plan && a > s.plan + 5 ? ' over' : ''}`}>{a ? fmt(a) : '—'}</span>
              <span className="t bt">{s.float ? '' : hms(at)}</span>
              <StatusBadge s={s.status} />
            </div>
          );
        })}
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
      </div>
      {dialogs}
    </section>
  );
}
