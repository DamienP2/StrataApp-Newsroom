// Le panneau de droite : son contenu, puis un rail d'icônes (Vidéos, Graphics, Sons, Directs, et
// les plugins HTML5 des réglages). Les objets viennent de tous les appareils, rangés par genre ;
// chaque onglet commence par une place « à fournir ». Un clic ouvre l'élément pour le sujet
// ouvert ; on peut aussi le glisser dans le sujet (ou sur une place à fournir du même genre).
// Un clic sur l'onglet ouvert, ou sur « replier », ne laisse que le rail.
import { useEffect, useRef, useState } from 'react';
import { CircleDashed, Film, Layers, Mic, MonitorPlay, PanelRightClose, Radio, Search, type LucideIcon } from 'lucide-react';
import { Segmented, t } from '@strata/ui';
import { can, useLive, type ElementKind } from './live';
import { allObjects, appInfo, gfxAllowed, graphic, graphicPreview, isItem, itemXml, loadMos, objKind, openEl, putItem, setTab, srcOf, SRC_LABEL, useMos, withMosId, type MosObj, type Plugin } from './mos';
import { loadSources, mediaUrl, SourceThumb, useSources, type Source } from './Media';
import { useShow } from './shows';
import { fmt } from './time';

const ICONS: Record<string, LucideIcon> = { layers: Layers, film: Film, radio: Radio, mic: Mic };
export const pluginIcon = (name: string): LucideIcon => ICONS[name] ?? MonitorPlay;

export const KINDS: { id: ElementKind; label: string; Icon: LucideIcon }[] = [
  { id: 'VIDEO', label: 'Videos', Icon: Film },
  { id: 'CG', label: 'Graphics', Icon: Layers },
  { id: 'AUDIO', label: 'Sounds', Icon: Mic },
  { id: 'LIVE', label: 'Lives', Icon: Radio },
];

/** Ce qu'une carte du panneau emporte quand on la glisse. */
export const DRAG = 'application/x-strata-element';
export interface Drag {
  what: 'obj' | 'ph' | 'live';
  kind: ElementKind;
  obj?: MosObj;
  source?: string;
}

const dragProps = (d: Drag, write: boolean) => ({
  draggable: write,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(DRAG, JSON.stringify(d));
    // Sur une ligne du conducteur, un objet va droit dans ce sujet.
    if (d.obj) e.dataTransfer.setData('text/plain', d.obj.xml);
    e.dataTransfer.effectAllowed = 'copy';
  },
});

/** L'élément ouvert pour le sujet ouvert. */
function pick(d: Drag) {
  const { sel, stories } = useLive.getState();
  const s = stories.find((x) => x.id === sel && !x.brk);
  if (!s || !can('newsroom.write')) return;
  openEl({ kind: d.kind, story: s.id, after: null, obj: d.obj, source: d.source });
}

function Placeholder({ kind, row, write }: { kind: ElementKind; row?: boolean; write: boolean }) {
  const d: Drag = { what: 'ph', kind };
  return row ? (
    <button type="button" className="nr-lrow ph" {...dragProps(d, write)} onClick={() => pick(d)}>
      <CircleDashed size={16} />
      <div>
        <b>{t('To supply')}</b>
      </div>
    </button>
  ) : (
    <button type="button" className="nr-card ph" {...dragProps(d, write)} onClick={() => pick(d)}>
      <span className="ph-area">
        <CircleDashed size={20} />
      </span>
      <span className="cap">
        <span>{t('To supply')}</span>
      </span>
    </button>
  );
}

function ClipCard({ o, write }: { o: MosObj; write: boolean }) {
  const thumb = mediaUrl(o, o.thumb);
  const [broken, setBroken] = useState(false);
  const d: Drag = { what: 'obj', kind: 'VIDEO', obj: o };
  return (
    <button type="button" className="nr-card" title={o.description || o.slug} {...dragProps(d, write)} onClick={() => pick(d)}>
      <span className="nr-cthumb">
        {thumb && !broken ? <img src={thumb} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} /> : <Film size={18} />}
        <small className="tag">{t(SRC_LABEL[srcOf(o.objId)])}</small>
        {o.dur > 0 && o.tb > 0 && <small>{fmt(o.dur / o.tb)}</small>}
      </span>
      <span className="cap">
        <span>{o.slug || o.objId}</span>
      </span>
    </button>
  );
}

function TemplateCard({ o, write }: { o: MosObj; write: boolean }) {
  const g = graphic({ metadata: o.metadata ?? [] });
  const src = g ? graphicPreview(g, 360) : null;
  const [broken, setBroken] = useState(false);
  const d: Drag = { what: 'obj', kind: 'CG', obj: o };
  return (
    <button type="button" className="nr-card" title={o.description || o.slug} {...dragProps(d, write)} onClick={() => pick(d)}>
      <span className="nr-cthumb gfx">{src && !broken ? <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} /> : <Layers size={18} />}</span>
      <span className="cap">
        <span>{o.slug.split(' — ').pop() || o.objId}</span>
      </span>
    </button>
  );
}

function SoundRow({ o, write }: { o: MosObj; write: boolean }) {
  const d: Drag = { what: 'obj', kind: 'AUDIO', obj: o };
  return (
    <button type="button" className="nr-lrow" title={o.description || o.slug} {...dragProps(d, write)} onClick={() => pick(d)}>
      <i className="k k-AUDIO">
        <Mic size={15} />
      </i>
      <div>
        <b>{o.slug || o.objId}</b>
        <small>{t(SRC_LABEL[srcOf(o.objId)])}</small>
      </div>
      {o.dur > 0 && o.tb > 0 && <small>{fmt(o.dur / o.tb)}</small>}
    </button>
  );
}

function LiveRow({ s, write }: { s: Source; write: boolean }) {
  const [ok, setOk] = useState(true);
  const d: Drag = { what: 'live', kind: 'LIVE', source: s.key };
  return (
    <button type="button" className="nr-lrow" {...dragProps(d, write)} onClick={() => pick(d)}>
      <span className="nr-thumb k-LIVE">
        <SourceThumb source={s.key} onSignal={setOk} />
      </span>
      <div>
        <b>{s.label}</b>
        <small>{s.kind}</small>
      </div>
      <span className={`st-dot ${ok ? 'ok' : 'off'}`} title={ok ? t('Signal') : t('No signal')} />
    </button>
  );
}

/** Un plugin HTML5 des réglages (MOS 2.8.5), qui envoie ses éléments par postMessage. */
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

/** La dernière liste sans recherche : montrée tout de suite à la réouverture. */
let lastObjects: MosObj[] = [];

/** Les objets de tous les appareils : la dernière liste tout de suite, puis ceux des appareils
 *  relus à l'ouverture (le serveur les redemande), puis toutes les 15 s et quand on cherche. */
function useObjects(q: string, on: boolean) {
  const [list, setList] = useState<MosObj[]>(() => (q ? [] : lastObjects));
  const n = useMos((s) => s.info?.devices.reduce((a, d) => a + d.objects, 0) ?? 0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = (fresh = false) =>
      void allObjects(q, fresh)
        .then((l) => {
          if (!live) return;
          if (!q) lastObjects = l;
          setList(l);
        })
        .catch(() => {});
    const first = setTimeout(() => load(true), q ? 200 : 0);
    const again = setTimeout(load, 2500);
    const every = setInterval(load, 15_000);
    return () => {
      live = false;
      clearTimeout(first);
      clearTimeout(again);
      clearInterval(every);
    };
  }, [q, on, n]);
  return list;
}

export function Panel({ width }: { width: number }) {
  const info = useMos((s) => s.info);
  const tab = useMos((s) => s.tab);
  const show = useShow();
  const write = useLive((s) => !!s.rd) && can('newsroom.write');
  const [q, setQ] = useState('');
  const [src, setSrc] = useState<'' | 'ext' | 'med'>('');
  const kind = KINDS.find((k) => `k:${k.id}` === tab);
  const plug = info?.plugins.find((p) => !p.app && `plug:${p.id}` === tab);
  const list = useObjects(q, !!kind && kind.id !== 'LIVE');
  const sources = useSources((s) => s.sources);
  useEffect(() => {
    void loadMos();
    const every = setInterval(() => void loadMos(), 10_000);
    return () => clearInterval(every);
  }, []);
  useEffect(() => {
    if (kind?.id === 'LIVE') loadSources();
  }, [kind?.id]);
  const go = (id: string | null) => {
    setQ('');
    setSrc('');
    setTab(id === tab ? null : id);
  };
  // Les plugins HTML5 des réglages (ceux des plugins Strata sont dans les onglets).
  const own = (info?.plugins ?? []).filter((p) => !p.app);
  const hit = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());
  let body: React.ReactNode = null;
  let rows = false;
  if (kind?.id === 'VIDEO') body = list.filter((o) => objKind(o) === 'VIDEO' && (!src || srcOf(o.objId) === src)).map((o) => <ClipCard key={o.objId} o={o} write={write} />);
  else if (kind?.id === 'CG') body = list.filter((o) => objKind(o) === 'CG' && gfxAllowed(show?.graphics ?? [], o.objId)).map((o) => <TemplateCard key={o.objId} o={o} write={write} />);
  else if (kind?.id === 'AUDIO') {
    rows = true;
    body = list.filter((o) => objKind(o) === 'AUDIO' && (!src || srcOf(o.objId) === src)).map((o) => <SoundRow key={o.objId} o={o} write={write} />);
  } else if (kind?.id === 'LIVE') {
    rows = true;
    body = sources.filter((s) => hit(s.label)).map((s) => <LiveRow key={s.key} s={s} write={write} />);
  }
  const open = kind || plug;
  return (
    <aside className="nr-panel" style={open ? { width: width + 48 } : undefined}>
      {kind && (
        <div className="nr-pmain">
          <div className="nr-phead">
            <kind.Icon size={15} />
            <span>{t(kind.label)}</span>
            <button type="button" className="st-icon-btn ghost" title={t('Collapse')} onClick={() => go(null)}>
              <PanelRightClose size={15} />
            </button>
          </div>
          <div className="nr-search">
            <Search size={14} />
            <input value={q} placeholder={t('Search')} onChange={(e) => setQ(e.target.value)} />
          </div>
          {(kind.id === 'VIDEO' || kind.id === 'AUDIO') && (
            <div className="nr-pfilter">
              <Segmented
                value={src}
                options={[
                  { value: '', label: t('All') },
                  { value: 'ext', label: t('Excerpts') },
                  { value: 'med', label: t('Media') },
                ]}
                onChange={(v) => setSrc(v as '' | 'ext' | 'med')}
              />
            </div>
          )}
          <div className={`nr-pbody${rows ? ' rows' : ''}`}>
            <Placeholder kind={kind.id} row={rows} write={write} />
            {body}
          </div>
        </div>
      )}
      {plug && (
        <div className="nr-pmain">
          <div className="nr-phead">
            <MonitorPlay size={15} />
            <span>{plug.name}</span>
            <button type="button" className="st-icon-btn ghost" title={t('Collapse')} onClick={() => go(null)}>
              <PanelRightClose size={15} />
            </button>
          </div>
          <div className="nr-pbody frame">
            <Frame key={plug.id} p={plug} />
          </div>
        </div>
      )}
      <div className="nr-prail">
        {KINDS.map((k) => (
          <button key={k.id} type="button" className={`k-${k.id}${tab === `k:${k.id}` ? ' on' : ''}`} title={t(k.label)} aria-label={t(k.label)} onClick={() => go(`k:${k.id}`)}>
            <k.Icon size={18} />
          </button>
        ))}
        {own.length > 0 && <span className="sep" />}
        {own.map((p) => (
          <button key={p.id} type="button" className={tab === `plug:${p.id}` ? 'on' : ''} title={p.name} aria-label={p.name} onClick={() => go(`plug:${p.id}`)}>
            <MonitorPlay size={18} />
          </button>
        ))}
      </div>
    </aside>
  );
}
