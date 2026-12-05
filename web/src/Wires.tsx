// Les dépêches des agences (flux réglés dans le Core) : la liste, les plus récentes en haut, qu'on
// cherche ou filtre par source ; la dépêche ouverte se copie ou devient un sujet du conducteur.
import { useEffect, useState } from 'react';
import { Copy, ExternalLink, Plus, Rss, Search } from 'lucide-react';
import { Badge, Dropdown, Empty, t, toast } from '@strata/ui';
import { api } from './api';
import { can, onEvent, select, send, useLive } from './live';
import { usePref } from './prefs';
import { serverTz } from './servertime';

export interface Wire {
  id: string;
  source: string;
  at: number;
  title: string;
  body: string;
  link: string;
  pri: string;
}

/** L'heure d'une dépêche à l'heure du serveur ; la date si ce n'est pas aujourd'hui. */
function when(ms: number): string {
  const tz = serverTz();
  const day = (x: number) => new Date(x).toLocaleDateString('fr-FR', { timeZone: tz });
  const time = new Date(ms).toLocaleTimeString('fr-FR', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
  if (day(ms) === day(Date.now())) return time;
  return `${new Date(ms).toLocaleDateString('fr-FR', { timeZone: tz, day: 'numeric', month: 'short' })} ${time}`;
}

/** Le titre sans la priorité que l'agence y répète (« URGENT - … »). */
const title = (w: Wire) => (w.pri ? w.title.replace(/^\s*(urgent|flash|alerte)\s*[-–—:·]*\s*/i, '') || w.title : w.title);

const Pri = ({ p }: { p: string }) => (p ? <Badge tone={p === 'FLASH' ? 'bad' : 'warn'}>{p}</Badge> : null);

export function Wires({ toRundown, onSeen }: { toRundown: () => void; onSeen: (at: number) => void }) {
  const rd = useLive((s) => s.rd);
  const [q, setQ] = useState('');
  const [source, setSource] = useState('');
  const [wires, setWires] = useState<Wire[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  /** Les dépêches déjà ouvertes (les 500 dernières). */
  const [read, setRead] = usePref<string[]>('wiresRead', []);

  useEffect(() => {
    let live = true;
    const load = () =>
      void api<{ wires: Wire[]; sources: string[] }>('GET', `/api/wires?q=${encodeURIComponent(q)}&source=${encodeURIComponent(source)}`)
        .then((r) => {
          if (!live) return;
          setWires(r.wires);
          setSources(r.sources);
          if (r.wires[0]) onSeen(r.wires[0].at);
        })
        .catch(() => {});
    const timer = setTimeout(load, q ? 250 : 0);
    const off = onEvent('wires', load);
    return () => {
      live = false;
      clearTimeout(timer);
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, source]);

  const w = wires.find((x) => x.id === sel) ?? wires[0];
  const shown = w?.id;
  useEffect(() => {
    if (shown && !read.includes(shown)) setRead((v) => [...v, shown].slice(-500));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  const toStory = async () => {
    if (!w) return;
    const stories = useLive.getState().stories;
    const r = await send([{ op: 'addStory', after: stories.at(-1)?.id ?? null, slug: title(w).toUpperCase().slice(0, 200), kind: useLive.getState().settings.kinds[0] ?? '', text: w.body }]);
    if (r?.created[0]) {
      toRundown();
      select(r.created[0]);
    }
  };
  const copy = async () => {
    if (!w) return;
    try {
      await navigator.clipboard.writeText(`${title(w)}\n\n${w.body}`);
      toast(t('Copied'));
    } catch {
      toast(t('Copy failed'), 'error');
    }
  };

  return (
    <div className="nr-wires">
      <div className="nr-wlist">
        <div className="nr-wtools">
          <div className="nr-search">
            <Search size={14} />
            <input value={q} placeholder={t('Search')} onChange={(e) => setQ(e.target.value)} />
          </div>
          {sources.length > 1 && <Dropdown value={source} options={[{ value: '', label: t('All sources') }, ...sources.map((s) => ({ value: s, label: s }))]} onChange={setSource} />}
        </div>
        {wires.map((x) => (
          <div key={x.id} className={`nr-w${x.id === w?.id ? ' on' : ''}${read.includes(x.id) ? ' read' : ''}`} onClick={() => setSel(x.id)}>
            <div className="top">
              <b>{x.source}</b> {when(x.at)}
              <Pri p={x.pri} />
            </div>
            <b>{title(x)}</b>
          </div>
        ))}
      </div>
      {w ? (
        <div className="nr-wprev">
          <div className="top">
            {w.source} · {when(w.at)}
            <Pri p={w.pri} />
          </div>
          <h2>{title(w)}</h2>
          {w.body.split('\n').map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          <div className="acts">
            {rd && can('newsroom.rundown') && (
              <button type="button" className="st-btn primary" onClick={() => void toStory()}>
                <Plus size={14} /> {t('Create a story in {name}', { name: rd.name })}
              </button>
            )}
            <button type="button" className="st-btn" onClick={() => void copy()}>
              <Copy size={14} /> {t('Copy')}
            </button>
            {w.link && (
              <a className="st-btn ghost" href={w.link} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={14} />
              </a>
            )}
          </div>
        </div>
      ) : (
        <div className="nr-wprev">
          <Empty icon={Rss} text={t('No wires')} />
        </div>
      )}
    </div>
  );
}
