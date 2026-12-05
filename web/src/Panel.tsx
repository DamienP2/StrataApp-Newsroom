// Le panneau MOS à droite : un onglet par appareil (ses objets, à chercher, ajouter ou glisser dans
// le sujet) et par plugin HTML5 (dans une iframe, qui envoie ses éléments par postMessage).
// Replié, il ne garde que ses onglets.
import { useEffect, useRef, useState } from 'react';
import { Box, Cast, Clapperboard, Database, Film, Image, Layers, Mic, MonitorPlay, Music, Plus, Radio, Scissors, Search, Server, Tv, type LucideIcon } from 'lucide-react';
import { Empty, t } from '@strata/ui';
import { can, useLive } from './live';
import { appInfo, isItem, itemXml, loadMos, objects, putItem, setTab, withMosId, elKind, useMos, type Device, type MosObj, type Plugin } from './mos';
import { fmt } from './time';

const ICONS: Record<string, LucideIcon> = { layers: Layers, scissors: Scissors, film: Film, cast: Cast, radio: Radio, 'monitor-play': MonitorPlay, tv: Tv, image: Image, mic: Mic, clapperboard: Clapperboard };

export const pluginIcon = (name: string): LucideIcon => ICONS[name] ?? MonitorPlay;
const deviceIcon = (d: Device): LucideIcon => (d.core ? Server : Database);
const kindIcon = (k: string): LucideIcon => (k === 'VIDEO' ? Film : k === 'AUDIO' ? Music : k === 'STILL' ? Image : Box);

function Objects({ d }: { d: Device }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<MosObj[]>([]);
  const canAdd = useLive((s) => !!s.rd) && can('newsroom.write');
  const admin = useLive((s) => !!s.me?.user.admin);
  useEffect(() => {
    let live = true;
    const load = () =>
      void objects(d.mosId, q)
        .then((l) => live && setList(l))
        .catch(() => {});
    const first = setTimeout(load, 250);
    const every = setInterval(load, 30_000);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [d.mosId, q, d.objects]);
  return (
    <>
      <div className="nr-search">
        <Search size={14} />
        <input value={q} placeholder={t('Search')} onChange={(e) => setQ(e.target.value)} />
      </div>
      {list.map((o) => {
        const k = elKind(o.objId, o.kind);
        const K = k === 'CG' ? Layers : kindIcon(o.kind);
        return (
          <div
            key={o.objId}
            className="nr-clip"
            draggable={canAdd}
            onDragStart={(e) => {
              e.dataTransfer.setData('text/plain', o.xml);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            title={o.description || undefined}
          >
            <span className={`nr-thumb${k ? ` k-${k}` : ''}`}>
              <K size={14} />
              {o.dur > 0 && o.tb > 0 && <small>{fmt(o.dur / o.tb)}</small>}
            </span>
            <div>
              <b>{o.slug || o.objId}</b>
              <small>{[o.group, o.kind].filter(Boolean).join(' · ')}</small>
            </div>
            <button type="button" className="st-icon-btn ghost" title={t('Add to the story')} disabled={!canAdd} onClick={() => void putItem(o.xml)}>
              <Plus size={15} />
            </button>
          </div>
        );
      })}
      {!list.length && (
        <div className="nr-pempty">
          <Empty icon={Database} text={d.connected ? t('No object') : t('Device unreachable')}>{!d.connected && admin && d.error && <small className="nr-errdetail">{d.error}</small>}</Empty>
        </div>
      )}
    </>
  );
}

function Frame({ p }: { p: Plugin }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const editing = useMos((s) => s.editing);
  const origin = (() => {
    try {
      return new URL(p.url, location.href).origin;
    } catch {
      return '*';
    }
  })();
  const post = (msg: string) => ref.current?.contentWindow?.postMessage(msg, origin);
  const sendEdit = () => {
    const e = useMos.getState().editing;
    if (!e || e.plugin !== p.id) return;
    const b = useLive
      .getState()
      .stories.find((s) => s.id === e.story)
      ?.blocks.find((x) => x.id === e.block);
    if (b?.mos) post(itemXml(b));
  };
  useEffect(() => {
    ready.current = false;
    const onMessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string' || !ref.current || ev.source !== ref.current.contentWindow) return;
      if (ev.data.includes('ncsReqAppInfo')) {
        ready.current = true;
        const r = ref.current.getBoundingClientRect();
        post(appInfo(p, useMos.getState().editing?.plugin === p.id, { w: Math.round(r.width), h: Math.round(r.height) }));
        sendEdit();
      } else if (ev.data.includes('ncsItem') && isItem(ev.data)) {
        void putItem(withMosId(ev.data, p.mosId));
      }
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id, p.url]);
  useEffect(() => {
    if (ready.current) sendEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  return <iframe ref={ref} className="nr-frame" src={p.url} title={p.name} allow="clipboard-write" />;
}

export function Panel() {
  const info = useMos((s) => s.info);
  const tab = useMos((s) => s.tab);
  useEffect(() => {
    void loadMos();
    const every = setInterval(() => void loadMos(), 10_000);
    return () => clearInterval(every);
  }, []);
  if (!info) return null;
  const tabs: { id: string; name: string; Icon: LucideIcon; dot?: string }[] = [
    ...info.devices.map((d) => ({ id: `dev:${d.mosId}`, name: d.name, Icon: deviceIcon(d), dot: d.connected ? 'ok' : 'bad' })),
    ...info.plugins.map((p) => ({ id: `plug:${p.id}`, name: p.name, Icon: pluginIcon(p.icon) })),
  ];
  if (!tabs.length) return null;
  const cur = tabs.find((x) => x.id === tab);
  const dev = cur && info.devices.find((d) => `dev:${d.mosId}` === cur.id);
  const plug = cur && info.plugins.find((p) => `plug:${p.id}` === cur.id);
  return (
    <aside className={`nr-panel${cur ? '' : ' closed'}`}>
      <div className="nr-ptabs">
        {tabs.map(({ id, name, Icon, dot }) => (
          <button key={id} type="button" className={id === cur?.id ? 'on' : ''} title={name} aria-label={name} onClick={() => setTab(id === cur?.id ? null : id)}>
            <Icon size={17} />
            {dot && <span className={`st-dot ${dot}`} />}
          </button>
        ))}
      </div>
      {cur && (
        <>
          <div className="nr-phead">
            <cur.Icon size={15} />
            <b>{cur.name}</b>
            <small>
              {dev && <span className={`st-dot ${dev.connected ? 'ok' : 'bad'}`} />} MOS
            </small>
          </div>
          {dev && (
            <div className="nr-pbody">
              <Objects d={dev} />
            </div>
          )}
          {plug && (
            <div className="nr-pbody frame">
              <Frame key={plug.id} p={plug} />
            </div>
          )}
        </>
      )}
    </aside>
  );
}
