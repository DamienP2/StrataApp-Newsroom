// Le planning : les sujets du jour à couvrir, en quatre colonnes (idées, affectés, en tournage,
// prêts) ; glisser une carte la change de colonne, clic droit pour la modifier, la mettre dans le
// conducteur ouvert ou la supprimer. Ce que les autres changent arrive tout seul.
import { useEffect, useState } from 'react';
import { CalendarDays, Camera, ChevronLeft, ChevronRight, ListPlus, MapPin, Pencil, Plus, SatelliteDish, Trash2 } from 'lucide-react';
import { Badge, Modal, Switch, confirmDialog, locale, openContextMenu, t, toast, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { can, onEvent, select, send, useLive } from './live';
import { Avatar } from './parts';
import { addDays, dayLabel, today } from './time';

export interface Plan {
  id: string;
  day: string;
  slug: string;
  place: string;
  team: string;
  people: string[];
  stage: Stage;
  live: boolean;
  notes: string;
}

type Stage = 'idea' | 'assigned' | 'shooting' | 'ready';
const STAGES: { id: Stage; label: string }[] = [
  { id: 'idea', label: 'Ideas' },
  { id: 'assigned', label: 'Assigned' },
  { id: 'shooting', label: 'Shooting' },
  { id: 'ready', label: 'Ready' },
];

function PlanDialog({ day, edit, onClose }: { day: string; edit?: Plan; onClose: () => void }) {
  const [slug, setSlug] = useState(edit?.slug ?? '');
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
      ...(edit ?? { day, stage: 'idea' }),
      slug: slug.trim(),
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

export function Planning({ toRundown }: { toRundown: () => void }) {
  const rd = useLive((s) => s.rd);
  const [day, setDay] = useState(today());
  const [plans, setPlans] = useState<Plan[]>([]);
  const [dialog, setDialog] = useState<{ edit?: Plan } | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const edit = can('newsroom.plan');

  useEffect(() => {
    let live = true;
    const load = () =>
      void api<{ plans: Plan[] }>('GET', `/api/plans?day=${day}`)
        .then((r) => live && setPlans(r.plans))
        .catch(() => {});
    load();
    const off = onEvent('plans', (m) => {
      if (m.day === day) load();
    });
    return () => {
      live = false;
      off();
    };
  }, [day]);

  const move = async (id: string, stage: Stage) => {
    const p = plans.find((x) => x.id === id);
    if (!p || p.stage === stage) return;
    setPlans((l) => l.map((x) => (x.id === id ? { ...x, stage } : x)));
    await api('PUT', `/api/plans/${id}`, { ...p, stage }).catch((e) => toast(String(e.message), 'error'));
  };

  const toStory = async (p: Plan) => {
    const stories = useLive.getState().stories;
    const r = await send([{ op: 'addStory', after: stories.at(-1)?.id ?? null, slug: p.slug.toUpperCase(), kind: useLive.getState().settings.kinds[0] ?? '', text: p.notes }]);
    if (r?.created[0]) {
      toRundown();
      select(r.created[0]);
    }
  };

  const menu = (e: React.MouseEvent, p: Plan) => {
    e.preventDefault();
    const items: MenuEntry[] = [];
    if (edit) items.push({ label: t('Edit'), icon: <Pencil size={14} />, onClick: () => setDialog({ edit: p }) });
    if (rd && can('newsroom.rundown')) items.push({ label: t('Add to {name}', { name: rd.name }), icon: <ListPlus size={14} />, onClick: () => void toStory(p) });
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

  return (
    <div className="nr-page">
      <div className="nr-page-head">
        <button type="button" className="st-icon-btn ghost" aria-label={t('Previous day')} onClick={() => setDay(addDays(day, -1))}>
          <ChevronLeft size={16} />
        </button>
        <h1>{dayLabel(day, locale())}</h1>
        <button type="button" className="st-icon-btn ghost" aria-label={t('Next day')} onClick={() => setDay(addDays(day, 1))}>
          <ChevronRight size={16} />
        </button>
        {day !== today() && (
          <button type="button" className="st-btn small ghost" onClick={() => setDay(today())}>
            {t('Today')}
          </button>
        )}
        <span className="st-spacer" />
        {edit && (
          <button type="button" className="st-btn small" onClick={() => setDialog({})}>
            <Plus size={14} /> {t('Story')}
          </button>
        )}
      </div>
      <div className="nr-kanban">
        {STAGES.map((col) => {
          const cards = plans.filter((p) => p.stage === col.id);
          return (
            <div
              key={col.id}
              className={`nr-col${over === col.id ? ' drop' : ''}`}
              onDragOver={(e) => {
                if (!drag) return;
                e.preventDefault();
                setOver(col.id);
              }}
              onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                if (drag) void move(drag, col.id);
                setDrag(null);
                setOver(null);
              }}
            >
              <header>
                {t(col.label)}
                <span className="st-count">{cards.length}</span>
              </header>
              {cards.map((p) => (
                <div
                  key={p.id}
                  className={`nr-card${drag === p.id ? ' dragging' : ''}`}
                  draggable={edit}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', p.id);
                    setDrag(p.id);
                  }}
                  onDragEnd={() => {
                    setDrag(null);
                    setOver(null);
                  }}
                  onDoubleClick={() => edit && setDialog({ edit: p })}
                  onContextMenu={(e) => menu(e, p)}
                >
                  <b>{p.slug}</b>
                  {(p.place || p.team) && (
                    <small>
                      {p.place && (
                        <>
                          <MapPin size={11} /> {p.place}
                        </>
                      )}
                      {p.place && p.team && ' · '}
                      {p.team && (
                        <>
                          <Camera size={11} /> {p.team}
                        </>
                      )}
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
              ))}
            </div>
          );
        })}
      </div>
      {dialog && <PlanDialog day={day} edit={dialog.edit} onClose={() => setDialog(null)} />}
    </div>
  );
}
