// Le planning : les sujets du jour à couvrir, en quatre colonnes (idées, affectés, en tournage,
// prêts) ; glisser une carte la change de colonne, clic droit pour la modifier, la mettre dans le
// conducteur ouvert ou la supprimer. Ce que les autres changent arrive tout seul.
import { useEffect, useState } from 'react';
import { CalendarDays, Camera, ChevronLeft, ChevronRight, Clock, ListOrdered, ListPlus, MapPin, Pencil, Plus, SatelliteDish, Search, Trash2 } from 'lucide-react';
import { Badge, Dropdown, Modal, Segmented, Switch, confirmDialog, locale, openContextMenu, t, toast, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { can, onEvent, open, select, send, useLive } from './live';
import { getPref, setPref } from './prefs';
import { Avatar, Grip } from './parts';
import { addDays, dayLabel, today } from './time';

export interface Plan {
  id: string;
  day: string;
  slug: string;
  /** L'heure du rendez-vous (« HH:MM » ; vide : aucune). */
  time?: string;
  place: string;
  team: string;
  people: string[];
  stage: Stage;
  live: boolean;
  notes: string;
  /** Le sujet du conducteur fait à partir de celui-ci. */
  story: string;
  rundown: string;
  rundownName: string;
}

type Stage = 'idea' | 'assigned' | 'shooting' | 'ready';
const STAGES: { id: Stage; label: string }[] = [
  { id: 'idea', label: 'Ideas' },
  { id: 'assigned', label: 'Assigned' },
  { id: 'shooting', label: 'Shooting' },
  { id: 'ready', label: 'Ready' },
];

/** Le lundi de la semaine d'un jour. */
function monday(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return addDays(day, -((new Date(y, m - 1, d).getDay() + 6) % 7));
}

function PlanDialog({ day: day0, edit, onClose }: { day: string; edit?: Plan; onClose: () => void }) {
  const [day, setDay] = useState(edit?.day ?? day0);
  const [slug, setSlug] = useState(edit?.slug ?? '');
  const [time, setTime] = useState(edit?.time ?? '');
  const [place, setPlace] = useState(edit?.place ?? '');
  const [team, setTeam] = useState(edit?.team ?? '');
  const [people, setPeople] = useState((edit?.people ?? []).join(', '));
  const [live, setLive] = useState(edit?.live ?? false);
  const [notes, setNotes] = useState(edit?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!slug.trim() || busy) return;
    setBusy(true);
    const body = {
      ...(edit ?? { stage: 'idea' }),
      day,
      slug: slug.trim(),
      time,
      place,
      team,
      people: people.split(',').map((p) => p.trim()).filter(Boolean),
      live,
      notes,
    };
    try {
      await (edit ? api('PUT', `/api/plans/${edit.id}`, body) : api('POST', '/api/plans', body));
      onClose();
    } catch (e) {
      toast(String((e as Error).message), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={edit ? t('Planned story') : t('New planned story')}
      icon={<CalendarDays size={16} />}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!slug.trim() || busy}>
            {edit ? t('Save') : t('Create')}
          </button>
        </>
      }
    >
      <div className="nr-form">
        <label>
          {t('Title')}
          <input autoFocus value={slug} placeholder="Tempête Élise · Brest" onChange={(x) => setSlug(x.target.value)} />
        </label>
        <label>
          {t('Day')}
          <input type="date" value={day} onChange={(x) => x.target.value && setDay(x.target.value)} />
        </label>
        <label>
          {t('Time')}
          <input type="time" value={time} onChange={(x) => setTime(x.target.value)} />
        </label>
        <label>
          {t('Place')}
          <input value={place} onChange={(x) => setPlace(x.target.value)} />
        </label>
        <label>
          {t('Crew')}
          <input value={team} onChange={(x) => setTeam(x.target.value)} />
        </label>
        <label>
          {t('Journalists')}
          <input value={people} placeholder="Thomas, Léa" onChange={(x) => setPeople(x.target.value)} />
        </label>
        <label>
          {t('Live link')}
          <Switch checked={live} onChange={setLive} />
        </label>
        <label className="top">
          {t('Notes')}
          <textarea rows={5} value={notes} onChange={(x) => setNotes(x.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

type Mode = 'day' | 'week';

/** Une carte du planning. */
function Card({ p, week, edit, drag, setDrag, onEdit, onMenu }: { p: Plan; week?: boolean; edit: boolean; drag: string | null; setDrag: (id: string | null) => void; onEdit: () => void; onMenu: (e: React.MouseEvent) => void }) {
  return (
    <div
      className={`nr-card${edit ? ' mv' : ''}${drag === p.id ? ' dragging' : ''}`}
      draggable={edit}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', p.id);
        setDrag(p.id);
      }}
      onDragEnd={() => setDrag(null)}
      onDoubleClick={() => edit && onEdit()}
      onContextMenu={onMenu}
    >
      {edit && <Grip className="nr-cgrip" />}
      {week && <span className={`nr-stage ${p.stage}`}>{t(STAGES.find((x) => x.id === p.stage)?.label ?? '')}</span>}
      <b>{p.slug}</b>
      {(p.time || p.place || p.team) && (
        <small>
          {p.time && (
            <span>
              <Clock size={11} /> {p.time}
            </span>
          )}
          {p.place && (
            <span>
              <MapPin size={11} /> {p.place}
            </span>
          )}
          {p.team && (
            <span>
              <Camera size={11} /> {p.team}
            </span>
          )}
        </small>
      )}
      {p.rundownName && (
        <small>
          <span>
            <ListOrdered size={11} /> {p.rundownName}
          </span>
        </small>
      )}
      {(p.people.length > 0 || p.live) && (
        <div className="people">
          {p.people.map((n) => (
            <Avatar key={n} id={n} name={n} />
          ))}
          {p.live && (
            <span className="end">
              <Badge tone="bad">
                <SatelliteDish size={10} /> {t('Live link')}
              </Badge>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function Planning({ toRundown }: { toRundown: () => void }) {
  const rd = useLive((s) => s.rd);
  const [day, setDay] = useState(today());
  const [mode, setModeState] = useState<Mode>(getPref('planMode') === 'week' ? 'week' : 'day');
  const [all, setPlans] = useState<Plan[]>([]);
  const [q, setQ] = useState('');
  const [who, setWho] = useState('');
  const [stage, setStage] = useState<'' | Stage>('');
  const [dialog, setDialog] = useState<{ edit?: Plan } | null>(null);
  const [drag, setDragState] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const edit = can('newsroom.plan');
  const setMode = (m: Mode) => {
    setModeState(m);
    setPref('planMode', m);
  };
  const setDrag = (id: string | null) => {
    setDragState(id);
    if (!id) setOver(null);
  };
  const from = mode === 'week' ? monday(day) : day;
  const to = mode === 'week' ? addDays(from, 6) : day;

  useEffect(() => {
    let live = true;
    const load = () =>
      void api<{ plans: Plan[] }>('GET', `/api/plans?from=${from}&to=${to}`)
        .then((r) => live && setPlans(r.plans))
        .catch(() => {});
    load();
    const off = onEvent('plans', (m) => {
      const d = String(m.day ?? '');
      if (d >= from && d <= to) load();
    });
    return () => {
      live = false;
      off();
    };
  }, [from, to]);

  const people = [...new Set(all.flatMap((p) => p.people))].sort((a, b) => a.localeCompare(b));
  const needle = q.trim().toLowerCase();
  const plans = all.filter(
    (p) =>
      (!who || p.people.includes(who)) &&
      (mode === 'day' || !stage || p.stage === stage) &&
      (!needle || [p.slug, p.place, p.team, p.notes, ...p.people].some((x) => x.toLowerCase().includes(needle))),
  );

  const save = async (id: string, change: Partial<Plan>) => {
    const p = all.find((x) => x.id === id);
    if (!p) return;
    const next = { ...p, ...change };
    setPlans((l) => l.map((x) => (x.id === id ? next : x)));
    await api('PUT', `/api/plans/${id}`, next).catch((e) => toast(String(e.message), 'error'));
  };

  const toStory = async (p: Plan) => {
    if (!rd) return;
    const stories = useLive.getState().stories;
    const r = await send([{ op: 'addStory', after: stories.at(-1)?.id ?? null, slug: p.slug.toUpperCase(), kind: useLive.getState().settings.kinds[0] ?? '', text: p.notes }]);
    const id = r?.created[0];
    if (!id) return;
    // La carte garde le lien, si l'on peut modifier le planning.
    if (edit) await save(p.id, { story: id, rundown: rd.id, rundownName: rd.name });
    toRundown();
    select(id);
  };

  const openStory = async (p: Plan) => {
    if (useLive.getState().rd?.id !== p.rundown) await open(p.rundown);
    if (useLive.getState().rd?.id !== p.rundown) return toast(t('This rundown no longer exists'), 'error');
    toRundown();
    select(useLive.getState().stories.some((s) => s.id === p.story) ? p.story : null);
  };

  const menu = (e: React.MouseEvent, p: Plan) => {
    e.preventDefault();
    const items: MenuEntry[] = [];
    if (edit) items.push({ label: t('Edit'), icon: <Pencil size={14} />, onClick: () => setDialog({ edit: p }) });
    if (p.rundown) items.push({ label: t('Open in {name}', { name: p.rundownName }), icon: <ListOrdered size={14} />, onClick: () => void openStory(p) });
    if (rd && rd.id !== p.rundown && can('newsroom.rundown')) items.push({ label: t('Add to {name}', { name: rd.name }), icon: <ListPlus size={14} />, onClick: () => void toStory(p) });
    if (edit) {
      items.push('sep');
      items.push({
        label: t('Delete'),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: async () => {
          if (!(await confirmDialog({ title: t('Delete {name}?', { name: p.slug }), confirm: t('Delete'), danger: true }))) return;
          await api('DELETE', `/api/plans/${p.id}`).catch(() => {});
        },
      });
    }
    if (items.length) openContextMenu(e, items);
  };

  /** Une colonne où l'on peut lâcher une carte. */
  const col = (key: string, onDrop: (id: string) => void) => ({
    className: `nr-col${over === key ? ' drop' : ''}`,
    onDragOver: (e: React.DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      if (drag) onDrop(drag);
      setDrag(null);
    },
  });
  const card = (p: Plan, week?: boolean) => <Card key={p.id} p={p} week={week} edit={edit} drag={drag} setDrag={setDrag} onEdit={() => setDialog({ edit: p })} onMenu={(e) => menu(e, p)} />;
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const step = mode === 'week' ? 7 : 1;

  return (
    <div className="nr-page">
      <div className="nr-page-head">
        <button type="button" className="st-icon-btn ghost" aria-label={t('Previous')} onClick={() => setDay(addDays(day, -step))}>
          <ChevronLeft size={16} />
        </button>
        <h1>{mode === 'week' ? `${dayLabel(from, locale())} – ${dayLabel(to, locale())}` : dayLabel(day, locale())}</h1>
        <button type="button" className="st-icon-btn ghost" aria-label={t('Next')} onClick={() => setDay(addDays(day, step))}>
          <ChevronRight size={16} />
        </button>
        {!(today() >= from && today() <= to) && (
          <button type="button" className="st-btn small ghost" onClick={() => setDay(today())}>
            {t('Today')}
          </button>
        )}
        <Segmented value={mode} options={[{ value: 'day', label: t('Day') }, { value: 'week', label: t('Week') }]} onChange={(v) => setMode(v as Mode)} />
        <span className="st-spacer" />
        <div className="nr-search">
          <Search size={14} />
          <input value={q} placeholder={t('Search')} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="nr-filter">
          <Dropdown value={who} options={[{ value: '', label: t('Everyone') }, ...people.map((x) => ({ value: x, label: x }))]} onChange={setWho} />
        </div>
        {mode === 'week' && (
          <div className="nr-filter">
            <Dropdown value={stage} options={[{ value: '', label: t('All stages') }, ...STAGES.map((c) => ({ value: c.id, label: t(c.label) }))]} onChange={(v) => setStage(v as '' | Stage)} />
          </div>
        )}
        {edit && (
          <button type="button" className="st-btn small" onClick={() => setDialog({})}>
            <Plus size={14} /> {t('Story')}
          </button>
        )}
      </div>
      {mode === 'day' ? (
        <div className="nr-kanban">
          {STAGES.map((c) => {
            const cards = plans.filter((p) => p.stage === c.id);
            return (
              <div key={c.id} {...col(c.id, (id) => void save(id, { stage: c.id }))}>
                <header>
                  {t(c.label)}
                  <span className="st-count">{cards.length}</span>
                </header>
                {cards.map((p) => card(p))}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="nr-kanban week">
          {days.map((d) => {
            const cards = plans.filter((p) => p.day === d);
            return (
              <div key={d} {...col(d, (id) => void save(id, { day: d }))}>
                <header>
                  <button
                    type="button"
                    className={d === today() ? 'today' : ''}
                    onClick={() => {
                      setDay(d);
                      setMode('day');
                    }}
                  >
                    {dayLabel(d, locale())}
                  </button>
                  <span className="st-count">{cards.length}</span>
                </header>
                {cards.map((p) => card(p, true))}
              </div>
            );
          })}
        </div>
      )}
      {dialog && <PlanDialog day={day} edit={dialog.edit} onClose={() => setDialog(null)} />}
    </div>
  );
}
