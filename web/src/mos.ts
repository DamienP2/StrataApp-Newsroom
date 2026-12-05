// Le MOS vu du navigateur : les appareils (le Core d'abord) et leurs objets, les plugins HTML5
// (ceux des plugins Strata et ceux des réglages), l'onglet ouvert du panneau, l'élément qu'on
// rouvre dans son plugin. Un plugin HTML5 parle par postMessage (MOS 2.8.5, « ActiveX/HTML5 ») :
// il demande `ncsReqAppInfo`, on répond `ncsAppInfo` ; il envoie un `ncsItem`, on le met dans le
// sujet ; pour changer un élément, on lui envoie son `ncsItem`.
import { create } from 'zustand';
import { api } from './api';
import { select, send, useLive, type Block, type MosItem } from './live';
import { getPref, setPref } from './prefs';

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
}

interface MosInfo {
  ncsId: string;
  devices: Device[];
  listenError: string | null;
  plugins: Plugin[];
}

interface MosState {
  info: MosInfo | null;
  /** L'onglet ouvert : `dev:<mosID>` ou `plug:<id>` ; null, panneau fermé. */
  tab: string | null;
  /** L'élément rouvert dans un plugin. */
  editing: { story: string; block: string; plugin: string } | null;
}

export const useMos = create<MosState>(() => ({ info: null, tab: getPref('panel'), editing: null }));

export async function loadMos() {
  try {
    useMos.setState({ info: await api<MosInfo>('GET', '/api/mos') });
  } catch {
    /* gardé */
  }
}

export function setTab(tab: string | null) {
  setPref('panel', tab);
  useMos.setState({ tab, editing: null });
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

/** Le type d'un élément pour sa couleur : celui donné (à fournir), sinon d'après le plugin Strata
 *  qui l'a fait (`graphics:` synthé, `livecut:` vidéo), sinon le type de l'objet. */
export function elKind(objId: string, kind = ''): string {
  if (kind === 'VIDEO' || kind === 'CG' || kind === 'LIVE' || kind === 'AUDIO') return kind;
  if (objId.startsWith('graphics:')) return 'CG';
  if (objId.startsWith('livecut:')) return 'VIDEO';
  return '';
}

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

function strataOf(m: MosItem): { i: number; doc: Document; el: Element } | null {
  const i = (m.metadata ?? []).findIndex((x) => x.payload.includes('<strata'));
  if (i < 0) return null;
  const doc = new DOMParser().parseFromString(`<r>${m.metadata[i].payload}</r>`, 'application/xml');
  const el = doc.querySelector('strata');
  return el && !doc.querySelector('parsererror') ? { i, doc, el } : null;
}

export function graphic(m: MosItem): Gfx | null {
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

/** L'aperçu d'un synthé, dessiné par Graphics avec ses champs (null : Graphics n'est pas là). */
export function graphicPreview(g: Gfx, w: number): string | null {
  const p = useMos.getState().info?.plugins.find((x) => x.app === 'graphics');
  if (!p || !g.project || !g.template) return null;
  let origin: string;
  try {
    origin = new URL(p.url, location.href).origin;
  } catch {
    return null;
  }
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
  return (
    `<mos><ncsItem><item><itemID>${esc(b.id)}</itemID><itemSlug>${esc(m.slug)}</itemSlug><objID>${esc(m.objId)}</objID><mosID>${esc(m.mosId)}</mosID>` +
    (m.abstract ? `<mosAbstract>${esc(m.abstract)}</mosAbstract>` : '') +
    (m.channel ? `<itemChannel>${esc(m.channel)}</itemChannel>` : '') +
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
  const open = stories.find((x) => x.id === sel && !x.brk);
  await dropItem(xml, open?.id ?? null, after ?? null);
}

/** Rouvre un élément dans son plugin. */
export function editItem(story: string, b: Block) {
  const p = pluginFor(b);
  if (!p) return;
  setPref('panel', `plug:${p.id}`);
  useMos.setState({ tab: `plug:${p.id}`, editing: { story, block: b.id, plugin: p.id } });
}
