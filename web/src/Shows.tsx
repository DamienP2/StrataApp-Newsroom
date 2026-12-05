// Les émissions : la liste à gauche, la fiche de l'émission choisie à droite (enregistrée à chaque
// changement). Un conducteur créé pour une émission en reprend la trame, la régie et l'horaire.
import { useEffect, useRef, useState } from 'react';
import { Clapperboard, Plus, Trash2, Upload, X } from 'lucide-react';
import { Dropdown, Empty, confirmDialog, t, toast } from '@strata/ui';
import { api } from './api';
import { useDirectory, watchDirectory } from './directory';
import { can, roomNames, useLive } from './live';
import { allObjects, loadMos, objKind, playerChannels, useMos, type MosObj } from './mos';
import { initials, useShows, watchShows, type Show } from './shows';
import { hm, parseHm } from './time';

/** Le logo d'une émission (ses initiales sans image). */
export function ShowLogo({ show, size = 22 }: { show?: Pick<Show, 'name' | 'logo'>; size?: number }) {
  if (!show) return null;
  return (
    <span className="nr-logo" style={{ width: size, height: size, fontSize: Math.max(8, size * 0.34), borderRadius: Math.round(size / 4) }}>
      {show.logo ? <img src={show.logo} alt="" draggable={false} /> : initials(show.name)}
    </span>
  );
}

const DAYS = ['M', 'T', 'W', 'Th', 'F', 'Sa', 'Su'];

/** Une image ramenée à 256 px au plus (PNG), pour qu'un logo reste léger. */
function shrink(file: File): Promise<string> {
  return new Promise((ok, ko) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 256 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * k));
      c.height = Math.max(1, Math.round(img.height * k));
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      ok(c.toDataURL('image/png'));
    };
    img.onerror = ko;
    img.src = URL.createObjectURL(file);
  });
}

function ShowForm({ show, write }: { show: Show; write: boolean }) {
  const [s, setS] = useState(show);
  const timer = useRef(0);
  const list = useLive((x) => x.list);
  const rooms = roomNames(useLive((x) => x.settings));
  const people = useDirectory((x) => x.people);
  const info = useMos((x) => x.info);
  const [templates, setTemplates] = useState<MosObj[]>([]);
  useEffect(() => setS(show), [show.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void allObjects('')
      .then((l) => setTemplates(l.filter((o) => objKind(o) === 'CG')))
      .catch(() => undefined);
  }, []);
  const save = (next: Show, wait = 0) => {
    setS(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api('PUT', `/api/shows/${next.id}`, next).catch((e) => toast((e as Error).message, 'error'));
    }, wait);
  };
  const set = <K extends keyof Show>(k: K, v: Show[K], wait = 0) => save({ ...s, [k]: v }, wait);
  const toggle = (k: 'graphics' | 'players', v: string) => set(k, s[k].includes(v) ? s[k].filter((x) => x !== v) : [...s[k], v]);
  const players = playerChannels();
  void info;
  const rest = people.filter((p) => !s.presenters.includes(p.name)).sort((a, b) => Number(b.role === 'presenter') - Number(a.role === 'presenter'));
  const row = (label: string, body: React.ReactNode) => (
    <div className="nr-set">
      <span>{t(label)}</span>
      <div>{body}</div>
    </div>
  );
  return (
    <div className="nr-showform">
      <fieldset disabled={!write}>
        {row('Name', <input value={s.name} onChange={(e) => set('name', e.target.value, 600)} />)}
        {row(
          'Logo',
          <div className="nr-logorow">
            <ShowLogo show={s} size={64} />
            <label className="st-btn small">
              <Upload size={13} /> {t('Change')}
              <input
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void shrink(f).then((logo) => set('logo', logo));
                  e.target.value = '';
                }}
              />
            </label>
            {s.logo && (
              <button type="button" className="st-icon-btn ghost" title={t('Remove')} onClick={() => set('logo', '')}>
                <X size={14} />
              </button>
            )}
          </div>,
        )}
        {row(
          'Schedule',
          <div className="nr-hours">
            <input type="time" value={hm(s.start)} onChange={(e) => parseHm(e.target.value) !== null && set('start', parseHm(e.target.value)!, 600)} />
            <span>–</span>
            <input
              type="time"
              value={hm(s.end)}
              onChange={(e) => {
                const v = parseHm(e.target.value);
                if (v !== null) set('end', v <= s.start ? v + 86400 : v, 600);
              }}
            />
          </div>,
        )}
        {row(
          'Days',
          <div className="nr-togs">
            {DAYS.map((d, i) => (
              <button key={i} type="button" className={`nr-tog day${s.days[i] ? ' on' : ''}`} onClick={() => set('days', s.days.map((x, j) => (j === i ? !x : x)))}>
                {t(d)}
              </button>
            ))}
          </div>,
        )}
        {row('Control room', <Dropdown value={s.room} options={[{ value: '', label: '—' }, ...[...new Set([...rooms, s.room].filter(Boolean))].map((r) => ({ value: r, label: r }))]} onChange={(v) => set('room', v)} />)}
        {row(
          'Presenters',
          <div className="nr-chips">
            {s.presenters.map((p) => (
              <span key={p} className="c">
                {p}
                <button type="button" title={t('Remove')} onClick={() => set('presenters', s.presenters.filter((x) => x !== p))}>
                  <X size={13} />
                </button>
              </span>
            ))}
            {rest.length > 0 && <Dropdown value="" placeholder={`+ ${t('Add')}`} options={rest.map((p) => ({ value: p.name, label: p.name }))} onChange={(v) => v && set('presenters', [...s.presenters, v])} className="nr-addpres" />}
          </div>,
        )}
        {row(
          'Rundown template',
          <Dropdown
            value={s.template}
            options={[{ value: '', label: '—' }, ...list.filter((r) => r.template).map((r) => ({ value: r.id, label: r.name }))]}
            onChange={(v) => set('template', v)}
          />,
        )}
        {templates.length > 0 &&
          row(
            'Graphics templates',
            <div className="nr-togs">
              {templates.map((o) => (
                <button key={o.objId} type="button" className={`nr-tog${s.graphics.includes(o.objId) ? ' on' : ''}`} onClick={() => toggle('graphics', o.objId)}>
                  {o.slug.split(' — ').pop() || o.objId}
                </button>
              ))}
            </div>,
          )}
        {players.length > 0 &&
          row(
            'Video players',
            <div className="nr-togs">
              {players.map((p) => (
                <button key={p.key} type="button" className={`nr-tog${s.players.includes(p.key) ? ' on' : ''}`} onClick={() => toggle('players', p.key)}>
                  {p.label}
                </button>
              ))}
            </div>,
          )}
      </fieldset>
      {write && (
        <div className="nr-showdel">
          <button
            type="button"
            className="st-btn danger"
            onClick={async () => {
              if (!(await confirmDialog({ title: t('Delete {name}?', { name: s.name }), confirm: t('Delete'), danger: true }))) return;
              await api('DELETE', `/api/shows/${s.id}`).catch((e) => toast((e as Error).message, 'error'));
            }}
          >
            <Trash2 size={14} /> {t('Delete')}
          </button>
        </div>
      )}
    </div>
  );
}

export function ShowsView() {
  const list = useShows((s) => s.list);
  const [sel, setSel] = useState<string | null>(null);
  const write = can('newsroom.manage');
  useEffect(watchShows, []);
  useEffect(watchDirectory, []);
  useEffect(() => void loadMos(), []);
  const cur = list.find((s) => s.id === sel) ?? list[0];
  const add = async () => {
    try {
      const s = await api<Show>('POST', '/api/shows', { name: t('New show'), start: 12 * 3600, end: 12 * 3600 + 1800, days: [true, true, true, true, true, false, false] });
      setSel(s.id);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <div className="nr-shows">
      <div className="nr-showlist">
        <h3>
          <span>{t('Shows')}</span>
          {write && (
            <button type="button" className="st-icon-btn" title={t('New show')} onClick={() => void add()}>
              <Plus size={15} />
            </button>
          )}
        </h3>
        {list.map((s) => (
          <button key={s.id} type="button" className={`nr-lrow${s.id === cur?.id ? ' on' : ''}`} onClick={() => setSel(s.id)}>
            <ShowLogo show={s} size={36} />
            <div>
              <b>{s.name}</b>
            </div>
            <small>{hm(s.start)}</small>
          </button>
        ))}
      </div>
      {cur ? (
        <ShowForm key={cur.id} show={cur} write={write} />
      ) : (
        <div className="nr-empty">
          <Empty icon={Clapperboard} text={t('No show')}>
            {write && (
              <button type="button" className="st-btn primary" onClick={() => void add()}>
                <Plus size={14} /> {t('New show')}
              </button>
            )}
          </Empty>
        </div>
      )}
    </div>
  );
}
