// Le MOS vu du navigateur : les appareils (le Core d'abord) et leurs objets, les plugins HTML5
// (ceux des plugins Strata et ceux des réglages), le plugin ouvert, l'élément qu'on y rouvre. Un plugin HTML5 parle par postMessage (MOS 2.8.5, « ActiveX/HTML5 ») :
// il demande `ncsReqAppInfo`, on répond `ncsAppInfo` ; il envoie un `ncsItem`, on le met dans le
// sujet ; pour changer un élément, on lui envoie son `ncsItem`.
import { create } from 'zustand';
import { api } from './api';
import { select, send, useLive, type Block, type ElementKind, type MosItem } from './live';
import { elKind } from './time';

export interface Device {
  name: string;
  mosId: string;
  core: boolean;
  connected: boolean;
  error: string | null;
  lastAt: number | null;
  objects: number;
}

export interface Plugin {
  id: string;
  name: string;
  icon: string;
  url: string;
  mosId: string;
  /** Le plugin Strata qui le sert (vide pour un plugin des réglages). */
  app: string;
}

export interface MosObj {
  objId: string;
  slug: string;
  group: string;
  kind: string;
  dur: number;
  tb: number;
  description: string;
  xml: string;
  metadata?: { scope: string; schema: string; payload: string }[];
  proxy?: string;
  thumb?: string;
  ready?: boolean;
}

/** Un plugin Strata connecté à la rédaction : son genre et ses canaux. */
export interface Connector {
  id: string;
  name: string;
  kind: string;
  icon: string;
  running: boolean;
  channels: { id: string; name: string; kind?: string }[];
}

interface MosInfo {
  ncsId: string;
  devices: Device[];
  listenError: string | null;
  /** Le MOS du Core activé. */
  coreMos?: boolean;
  plugins: Plugin[];
  /** Les plugins Strata chez qui réserver une place (une vidéo à fournir). */
  places?: { id: string; name: string }[];
  /** L'adresse de chaque plugin Strata pour cette personne. */
  bases?: Record<string, string>;
  connectors?: Connector[];
}

interface MosState {
  info: MosInfo | null;
  /** Le plugin HTML5 ouvert (son id) ; null : aucun. */
  plugin: string | null;
  /** L'élément rouvert dans un plugin. */
  editing: { story: string; block: string; plugin: string } | null;
  /** Où va l'élément du plugin ouvert : après ce morceau (undefined : à la fin). */
  at?: string | null;
}

export const useMos = create<MosState>(() => ({ info: null, plugin: null, editing: null }));

export async function loadMos() {
  try {
    useMos.setState({ info: await api<MosInfo>('GET', '/api/mos') });
  } catch {
    /* gardé */
  }
}

/** Ouvre un plugin HTML5 (null : le ferme) ; ce qu'il envoie va après `at` (sinon à la fin). */
export function openPlugin(id: string | null, at?: string | null) {
  useMos.setState({ plugin: id, editing: null, at: id ? at : undefined });
}

export async function objects(device: string, q: string): Promise<MosObj[]> {
  const r = await api<{ devices: { mosId: string; objects: MosObj[] }[] }>('GET', `/api/mos/objects?device=${encodeURIComponent(device)}&q=${encodeURIComponent(q)}`);
  return r.devices.find((d) => d.mosId === device)?.objects ?? [];
}

/** Le nom de l'appareil d'un MOS ID. */
export function deviceName(mosId: string): string {
  return useMos.getState().info?.devices.find((d) => d.mosId === mosId)?.name ?? mosId;
}

/** Le plugin qui sait rouvrir un élément : celui du plugin Strata nommé au début de l'objID pour le
 *  Core (`graphics:…`), sinon le premier de cet appareil. */
export function pluginFor(b: Block): Plugin | undefined {
  const m = b.mos;
  const list = useMos.getState().info?.plugins ?? [];
  if (!m) return undefined;
  const app = m.objId.split(':')[0];
  return (
    list.find((p) => p.mosId === m.mosId && p.app && p.app === app) ??
    list.find((p) => p.mosId === m.mosId && !p.app) ??
    list.find((p) => p.app && p.app === app)
  );
}

/** Le MOS ID d'un plugin donné à un élément qui n'en a pas (sans lui, l'élément ne part vers aucun appareil). */
export function withMosId(xml: string, mosId: string): string {
  const i = xml.search(/<item[\s>]/);
  if (!mosId || i < 0) return xml;
  const head = xml.slice(0, i);
  let item = xml.slice(i);
  if (/<mosID>\s*[^<\s]/.test(item)) return xml;
  const tag = `<mosID>${esc(mosId)}</mosID>`;
  if (/<mosID\s*\/>|<mosID>\s*<\/mosID>/.test(item)) item = item.replace(/<mosID\s*\/>|<mosID>\s*<\/mosID>/, tag);
  else item = item.replace(/(<\/objID>)/, `$1${tag}`);
  return head + item;
}

export { elKind };

/** Un champ d'un synthé de Graphics (son libellé et son type, si Graphics les a donnés). */
export interface GfxField {
  key: string;
  label: string;
  kind: string;
  value: string;
}

/** Un synthé de Graphics : son projet, son modèle, ses champs (le `<strata>` de son payload). */
export interface Gfx {
  project: string;
  template: string;
  fields: GfxField[];
}

function strataOf(m: Pick<MosItem, 'metadata'>): { i: number; doc: Document; el: Element } | null {
  const i = (m.metadata ?? []).findIndex((x) => x.payload.includes('<strata'));
  if (i < 0) return null;
  const doc = new DOMParser().parseFromString(`<r>${m.metadata[i].payload}</r>`, 'application/xml');
  const el = doc.querySelector('strata');
  return el && !doc.querySelector('parsererror') ? { i, doc, el } : null;
}

export function graphic(m: Pick<MosItem, 'metadata'>): Gfx | null {
  const s = strataOf(m);
  if (!s) return null;
  return {
    project: s.el.getAttribute('project') ?? '',
    template: s.el.getAttribute('template') ?? '',
    fields: [...s.el.children]
      .filter((f) => f.tagName === 'field' && f.getAttribute('key'))
      .map((f) => ({ key: f.getAttribute('key')!, label: f.getAttribute('label') || f.getAttribute('key')!, kind: f.getAttribute('kind') || 'text', value: f.textContent ?? '' })),
  };
}

/** L'élément avec un champ changé. */
export function withField(m: MosItem, key: string, value: string): MosItem {
  const s = strataOf(m);
  if (!s) return m;
  let f = [...s.el.children].find((x) => x.tagName === 'field' && x.getAttribute('key') === key);
  if (!f) {
    f = s.doc.createElement('field');
    f.setAttribute('key', key);
    s.el.appendChild(f);
  }
  f.textContent = value;
  const ser = new XMLSerializer();
  const payload = [...s.doc.documentElement.childNodes].map((n) => ser.serializeToString(n)).join('');
  return { ...m, metadata: m.metadata.map((x, j) => (j === s.i ? { ...x, payload } : x)) };
}

/** L'adresse de Graphics pour cette personne (null : Graphics n'est pas là). */
export function graphicsOrigin(): string | null {
  const p = useMos.getState().info?.plugins.find((x) => x.app === 'graphics');
  if (!p) return null;
  try {
    return new URL(p.url, location.href).origin;
  } catch {
    return null;
  }
}

/** Le nom d'un canal (un lecteur, une sortie). */
export function channelName(id: string): string {
  if (!id) return '';
  for (const c of useMos.getState().info?.connectors ?? []) {
    const ch = c.channels.find((x) => x.id === id);
    if (ch) return ch.name || ch.id;
  }
  return id;
}

/** Où extraire une place réservée chez LiveCut (null : LiveCut n'est pas là). */
export function extractUrl(): string | null {
  const p = useMos.getState().info?.plugins.find((x) => x.app === 'livecut');
  if (!p) return null;
  try {
    const u = new URL(p.url, location.href);
    u.pathname = `${u.pathname.replace(/\/+$/, '')}/extract`;
    return u.href;
  } catch {
    return null;
  }
}

/** L'aperçu d'un synthé, dessiné par Graphics avec ses champs (null : Graphics n'est pas là). */
export function graphicPreview(g: Gfx, w: number): string | null {
  const origin = graphicsOrigin();
  if (!origin || !g.project || !g.template) return null;
  const data = Object.fromEntries(g.fields.map((f) => [f.key, f.value]));
  return `${origin}/api/projects/${encodeURIComponent(g.project)}/templates/${encodeURIComponent(g.template)}/thumbnail.png?w=${w}&data=${encodeURIComponent(JSON.stringify(data))}`;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** La réponse à `ncsReqAppInfo`. */
export function appInfo(p: Plugin, edit: boolean, size: { w: number; h: number }): string {
  const info = useMos.getState().info;
  const me = useLive.getState().me;
  return (
    `<mos><ncsAppInfo><mosID>${esc(p.mosId)}</mosID><ncsID>${esc(info?.ncsId ?? '')}</ncsID>` +
    `<ncsInformation><userID>${esc(me?.user.name ?? '')}</userID><runContext>${edit ? 'EDIT' : 'BROWSE'}</runContext>` +
    `<software><manufacturer>Strata</manufacturer><product>Strata Newsroom</product><version>${esc(me?.version ?? '')}</version></software>` +
    `<UImetric num="1"><startx>0</startx><starty>0</starty><endx>${size.w}</endx><endy>${size.h}</endy><mode>CONTAINED</mode><canClose>FALSE</canClose></UImetric>` +
    `</ncsInformation></ncsAppInfo></mos>`
  );
}

/** L'élément d'un morceau, en XML, pour le rouvrir dans son plugin. */
export function itemXml(b: Block): string {
  const m = b.mos!;
  const paths = [m.proxy && `<objProxyPath techDescription="MP4">${esc(m.proxy)}</objProxyPath>`, m.thumb && `<objProxyPath techDescription="JPEG">${esc(m.thumb)}</objProxyPath>`].filter(Boolean).join('');
  return (
    `<mos><ncsItem><item><itemID>${esc(b.id)}</itemID><itemSlug>${esc(m.slug)}</itemSlug><objID>${esc(m.objId)}</objID><mosID>${esc(m.mosId)}</mosID>` +
    (m.abstract ? `<mosAbstract>${esc(m.abstract)}</mosAbstract>` : '') +
    (paths ? `<objPaths>${paths}</objPaths>` : '') +
    (m.channel ? `<itemChannel>${esc(m.channel)}</itemChannel>` : '') +
    (m.edDur ? `<itemEdStart>${m.edStart ?? 0}</itemEdStart><itemEdDur>${m.edDur}</itemEdDur>` : '') +
    (m.dur ? `<objDur>${m.dur}</objDur><objTB>${m.tb || 1}</objTB>` : '') +
    (m.metadata ?? [])
      .map((x) => `<mosExternalMetadata><mosScope>${esc(x.scope || 'PLAYLIST')}</mosScope><mosSchema>${esc(x.schema)}</mosSchema><mosPayload>${x.payload}</mosPayload></mosExternalMetadata>`)
      .join('') +
    `</item></ncsItem></mos>`
  );
}

/** Ce qu'un plugin ou un glisser apporte : un `<item>` (seul ou dans un `ncsItem`). */
export const isItem = (data: string) => /<item[\s>]/.test(data) && data.includes('objID');

/** Le nom d'un élément (`itemSlug`, sinon `objSlug`). */
function itemSlug(xml: string): string {
  const m = /<(?:itemSlug|objSlug)>([^<]*)</.exec(xml);
  const el = document.createElement('textarea');
  el.innerHTML = m?.[1] ?? '';
  return el.value.trim();
}

/** Met un élément dans un sujet ; sans sujet, en crée un à la fin du conducteur, ouvert ensuite. */
export async function dropItem(xml: string, story: string | null, after: string | null = null) {
  if (!story) {
    const { stories, settings } = useLive.getState();
    const r = await send([{ op: 'addStory', after: stories.at(-1)?.id ?? null, slug: itemSlug(xml).toUpperCase().slice(0, 200), kind: settings.kinds[0] ?? '' }]);
    story = r?.created[0] ?? null;
    if (!story) return;
  }
  await send([{ op: 'addMos', story, after, xml }]);
  select(story);
}

/** Met un élément dans le sujet ouvert (après `after`), ou remplace celui qu'on rouvre. */
export async function putItem(xml: string, after?: string | null) {
  const { editing } = useMos.getState();
  if (editing) {
    useMos.setState({ editing: null });
    await send([{ op: 'replaceMos', story: editing.story, block: editing.block, xml }]);
    return;
  }
  const { sel, stories } = useLive.getState();
  const open = stories.find((x) => x.id === sel && !x.brk && !x.seq && !x.jingle);
  await dropItem(xml, open?.id ?? null, after ?? useMos.getState().at ?? null);
}

/** Rouvre un élément dans son plugin. */
export function editItem(story: string, b: Block) {
  const p = pluginFor(b);
  if (!p) return;
  useMos.setState({ plugin: p.id, editing: { story, block: b.id, plugin: p.id } });
}


// ---------- Les objets par genre, et l'élément qu'on en fait ----------

/** Le plugin Strata d'un objet (`livecut:7` → `livecut`). */
export const objApp = (objId: string) => (objId.includes(':') ? objId.split(':')[0] : '');

/** D'où vient une vidéo ou un son : les extraits (LiveCut) ou les médias (MAM et autres). */
export const srcOf = (objId: string): 'ext' | 'med' => (objApp(objId) === 'livecut' ? 'ext' : 'med');
export const SRC_LABEL = { ext: 'Excerpts', med: 'Media' } as const;

/** Le genre d'un objet : un modèle Graphics, une vidéo, un son (vide : autre). */
export function objKind(o: { objId: string; kind: string; metadata?: { payload: string }[] }): ElementKind | '' {
  // Un invité Call se met par sa fenêtre, pas comme une vidéo.
  if (objApp(o.objId) === 'call') return '';
  if (o.objId.startsWith('graphics:') || o.metadata?.some((m) => m.payload.includes('<strata'))) return 'CG';
  if (o.kind === 'AUDIO') return 'AUDIO';
  if (o.kind === 'VIDEO' || elKind(o.objId) === 'VIDEO') return 'VIDEO';
  return '';
}

/** Les objets de tous les appareils (le Core d'abord), sans doublon. */
export async function allObjects(q: string, fresh = false): Promise<MosObj[]> {
  const r = await api<{ devices: { mosId: string; objects: MosObj[] }[] }>('GET', `/api/mos/objects?q=${encodeURIComponent(q)}${fresh ? '&fresh=true' : ''}`);
  const seen = new Set<string>();
  const out: MosObj[] = [];
  for (const d of r.devices) for (const o of d.objects) if (!seen.has(`${d.mosId}|${o.objId}`)) (seen.add(`${d.mosId}|${o.objId}`), out.push(o));
  return out;
}

/** Un canal de plugin : sa valeur (`itemChannel`), son nom, et `<connecteur>/<canal>`. */
export interface ChannelOpt {
  value: string;
  label: string;
  key: string;
}

const channelsOf = (pred: (c: Connector) => boolean, kinds?: string[]): ChannelOpt[] =>
  (useMos.getState().info?.connectors ?? [])
    .filter(pred)
    .flatMap((c) => c.channels.filter((ch) => !kinds || !ch.kind || kinds.includes(ch.kind)).map((ch) => ({ value: ch.id, label: ch.name || ch.id, key: `${c.id}/${ch.id}` })));

const isPlayer = (c: Connector) => c.id === 'recplay' || ['playout', 'player', 'playback'].includes(c.kind);
/** Les lecteurs vidéo (RecPlay et autres serveurs de lecture). */
export const playerChannels = () => channelsOf(isPlayer, ['player']);
/** Les lecteurs son : ceux d'un plugin de son, ou le canal `audio` d'un lecteur. */
export const soundChannels = (): ChannelOpt[] =>
  (useMos.getState().info?.connectors ?? []).flatMap((c) =>
    c.channels.filter((ch) => (c.kind === 'audio' && (!ch.kind || ch.kind === 'player')) || (isPlayer(c) && ch.kind === 'audio')).map((ch) => ({ value: ch.id, label: ch.name || ch.id, key: `${c.id}/${ch.id}` })),
  );
/** Les sorties de Graphics. */
export const graphicsChannels = () => channelsOf((c) => c.id === 'graphics');

/** Le `<strata>` d'un élément de Graphics : son entrée, sa sortie (s) et sa tenue (s ; 0 : sortie manuelle). */
export function gfxTiming(m: { metadata?: { payload: string }[] }): { in: number; out: number; hold: number } | null {
  const p = m.metadata?.find((x) => x.payload.includes('<strata'));
  if (!p) return null;
  const el = new DOMParser().parseFromString(`<r>${p.payload}</r>`, 'application/xml').querySelector('strata');
  if (!el) return null;
  const n = (a: string) => Math.max(0, Number(el.getAttribute(a)) || 0);
  return { in: n('in'), out: n('out'), hold: n('hold') };
}

/** Un `<item>` changé : son titre, son canal, ses points d'entrée et de durée, et pour Graphics
 *  ses champs et sa tenue. */
export function editItemXml(xml: string, c: { slug?: string; channel?: string; edStart?: number; edDur?: number; fields?: Record<string, string>; hold?: number; end?: string; audio?: boolean }): string {
  const i = xml.search(/<item[\s>]/);
  const j = xml.lastIndexOf('</item>');
  if (i < 0 || j < 0) return xml;
  const doc = new DOMParser().parseFromString(xml.slice(i, j + 7), 'application/xml');
  const item = doc.documentElement;
  if (doc.querySelector('parsererror')) return xml;
  const tag = (name: string, value: string | null) => {
    let el = [...item.children].find((x) => x.tagName === name);
    if (value === null || value === '') return void el?.remove();
    if (!el) {
      el = doc.createElement(name);
      const meta = [...item.children].find((x) => x.tagName === 'mosExternalMetadata');
      item.insertBefore(el, meta ?? null);
    }
    el.textContent = value;
  };
  if (c.slug !== undefined) tag('itemSlug', c.slug);
  if (c.channel !== undefined) tag('itemChannel', c.channel);
  if (c.edDur !== undefined) {
    tag('itemEdStart', c.edDur ? String(Math.round(c.edStart ?? 0)) : null);
    tag('itemEdDur', c.edDur ? String(Math.round(c.edDur)) : null);
  }
  // La fin et le son dans Air : ses métadonnées à elle, refaites (ce qui n'est pas dit reste).
  if (c.end || c.audio !== undefined) {
    const old = [...item.children].filter((x) => x.tagName === 'mosExternalMetadata' && x.getElementsByTagName('mosSchema')[0]?.textContent?.trim() === AIR_SCHEMA);
    const was = (tag: string) => old.map((m) => m.getElementsByTagName(tag)[0]?.textContent?.trim() ?? '').find(Boolean) ?? '';
    const end = c.end || was('end').toUpperCase();
    const audio = c.audio ?? was('audio').toLowerCase() !== 'false';
    old.forEach((m) => m.remove());
    if (end || !audio) {
      const m = doc.createElement('mosExternalMetadata');
      for (const [n, v] of [['mosScope', 'PLAYLIST'], ['mosSchema', AIR_SCHEMA]]) {
        const e = doc.createElement(n);
        e.textContent = v;
        m.appendChild(e);
      }
      const p = doc.createElement('mosPayload');
      for (const [n, v] of [['end', end], ['audio', audio ? '' : 'false']]) {
        if (!v) continue;
        const e = doc.createElement(n);
        e.textContent = v;
        p.appendChild(e);
      }
      m.appendChild(p);
      item.appendChild(m);
    }
  }
  const strata = item.getElementsByTagName('strata')[0];
  if (strata) {
    for (const [k, v] of Object.entries(c.fields ?? {})) {
      let f = [...strata.children].find((x) => x.tagName === 'field' && x.getAttribute('key') === k);
      if (!f) {
        f = doc.createElement('field');
        f.setAttribute('key', k);
        strata.appendChild(f);
      }
      f.textContent = v;
    }
    if (c.hold !== undefined) strata.setAttribute('hold', String(Math.max(0, Math.round(c.hold * 10) / 10)));
  }
  return xml.slice(0, i) + new XMLSerializer().serializeToString(item).replace(/ xmlns="[^"]*"/, '') + xml.slice(j + 7);
}

/** Les métadonnées MOS d'Air. */
export const AIR_SCHEMA = 'urn:strata:air';
export const AIR_ENDS = ['NEXT', 'LOOP', 'CUE', 'STOP', 'HOLD'];
/** Une vidéo lue avec son son (`<audio>false</audio>` dans les métadonnées d'Air : sans). */
export function airAudio(metadata?: { schema: string; payload: string }[]): boolean {
  const p = metadata?.find((m) => m.schema === AIR_SCHEMA)?.payload ?? '';
  return !/<audio>\s*false\s*<\/audio>/i.test(p);
}

/** La fin d'une vidéo dans Air, lue dans ses métadonnées (vide : aucune). */
export function airEnd(metadata?: { schema: string; payload: string }[]): string {
  const p = metadata?.find((m) => m.schema === AIR_SCHEMA)?.payload ?? '';
  const v = /<end>\s*([A-Za-z]+)\s*<\/end>/.exec(p)?.[1]?.toUpperCase() ?? '';
  return AIR_ENDS.includes(v) ? v : '';
}

/** La fenêtre d'un élément : un objet choisi (aperçu, champs), ou une place à fournir. */
export interface ElOpen {
  kind: ElementKind;
  story: string;
  /** Où le mettre (après ce morceau ; null : à la fin). */
  after?: string | null;
  /** L'objet choisi dans le panneau. */
  obj?: MosObj;
  /** Une source du Core (un direct). */
  source?: string;
  /** Le morceau changé : l'élément lui-même, ou la place à fournir que l'objet remplit. */
  block?: Block;
}

export const useEl = create<{ open: ElOpen | null }>(() => ({ open: null }));
export const openEl = (o: ElOpen | null) => useEl.setState({ open: o });

/** Le projet d'un modèle Graphics : `graphics:<projet>/<modèle>` → `graphics:<projet>`. */
export const projectOf = (objId: string) => (objId.includes('/') ? objId.slice(0, objId.indexOf('/')) : objId);
/** Un modèle permis par une émission : son projet coché (ou, d'avant, le modèle lui-même). */
export const gfxAllowed = (allowed: string[], objId: string) => !allowed.length || allowed.includes(objId) || allowed.includes(projectOf(objId));
