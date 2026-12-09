// Le conducteur ouvert, partagé avec les autres en temps réel. Le serveur dit chaque changement
// (WebSocket /api/ws) ; on change par POST /api/rundowns/:id/ops. Ce qu'on tape s'affiche tout de
// suite et part un instant après ; ce que les autres changent arrive sans toucher au champ où l'on
// écrit.
import { create } from 'zustand';
import { t, toast } from '@strata/ui';
import { api, ApiError } from './api';
import { setHeldKinds } from './time';

export interface User {
  id: string;
  name: string;
  display: string;
  admin: boolean;
  lang: string;
  theme: string;
}

export interface Me {
  user: User;
  can: string[];
  version: string;
  server: string;
  timezone?: string | null;
  now?: number;
  cockpit?: string | null;
}

export interface Settings {
  readRate: number;
  kinds: string[];
  /** Les types dont le prévu fait foi (durée tenue). */
  heldKinds: string[];
  /** Les régies : une ligne par canal réservé (`<connecteur>/<canal>`, ou vide). */
  rooms?: { room: string; channel: string }[];
}

/** Les régies des réglages, dans l'ordre. */
export const roomNames = (s: Settings) => [...new Set((s.rooms ?? []).map((r) => r.room).filter(Boolean))];

export interface MosItem {
  slug: string;
  mosId: string;
  objId: string;
  channel: string;
  abstract: string;
  dur: number;
  tb: number;
  metadata: { scope: string; schema: string; payload: string }[];
  status: string;
  /** Un élément à fournir (sans appareil). */
  kind?: ElementKind;
  /** Ses points d'entrée et de durée choisis ici, à `tb` par seconde. */
  edStart?: number;
  edDur?: number;
  /** Ce qui se lit dans la page et son image (une adresse, ou un chemin chez son plugin Strata). */
  proxy?: string;
  thumb?: string;
  /** Un direct : la source du Core qui le porte. */
  source?: string;
}

export type ElementKind = 'VIDEO' | 'CG' | 'LIVE' | 'AUDIO' | 'CALL';

export interface Block {
  id: string;
  kind: string;
  cam: string;
  text: string;
  mos?: MosItem;
}

/** Une personne d'un sujet : son nom, son rôle (`presenter`, `columnist`, `guest`, `journalist`,
 *  `camera`, `editor`, `crew`, ou libre) et sa fiche de l'annuaire. */
export interface StoryPerson {
  name: string;
  role: string;
  contactId?: string;
}

export interface Story {
  id: string;
  rundown: string;
  slug: string;
  kind: string;
  presenter: string;
  plan: number;
  status: 'draft' | 'review' | 'ok';
  float: boolean;
  brk: boolean;
  /** Une séquence : un bandeau qui ouvre une partie (sa lettre de page), hors minutage. */
  seq?: boolean;
  /** Un jingle : une vidéo ou un son (son seul morceau), compté dans le minutage. */
  jingle?: boolean;
  /** En préparation : sous l'ordre de passage, ni minuté ni à l'antenne. */
  prep?: boolean;
  /** Ceux qui font le sujet, « A, B » (tiré de `crew`). */
  assignee?: string;
  /** À l'antenne : présentateur, chroniqueurs, invités. */
  onAir?: StoryPerson[];
  /** L'équipe qui le prépare : journaliste, JRI, monteur… */
  crew?: StoryPerson[];
  /** Durée tenue (sans valeur : d'après le type). */
  hold?: boolean;
  blocks: Block[];
  updated: number;
  by: string;
}

export interface Rundown {
  id: string;
  name: string;
  day: string;
  start: number;
  end: number;
  order: string[];
  mos?: boolean;
  /** À l'antenne : le sujet en cours, depuis quand (ms, heure du serveur). */
  air?: { story: string; since: number } | null;
  rev: number;
  by: string;
  /** Un modèle (sans jour). */
  template?: boolean;
  /** Les présentateurs de l'édition (le premier va aux nouveaux sujets). */
  presenters?: string[];
  /** La régie qui le produit. */
  room?: string;
  /** L'émission dont il est l'édition. */
  show?: string;
  /** Envoyé en régie : quand (ms ; 0 : pas envoyé) et par qui. */
  sentAt?: number;
  /** Une playlist Graphics par page (conducteurs d'avant, sans émission). */
  gfxPages?: boolean;
  sentBy?: string;
}

export interface RundownInfo {
  id: string;
  name: string;
  day: string;
  start: number;
  end: number;
  stories: number;
  template?: boolean;
  room?: string;
  show?: string;
  air?: boolean;
  sent?: boolean;
}

export interface Person {
  conn: number;
  id: string;
  name: string;
  rd: string | null;
  story: string | null;
  block: string | null;
}

/** Un changement (voir src/model.rs). */
export type Op =
  | { op: 'addJingle'; after?: string | null; xml: string; kind: 'VIDEO' | 'AUDIO'; channel?: string; end?: string }
  | { op: 'addStory'; after?: string | null; brk?: boolean; seq?: boolean; prep?: boolean; slug?: string; kind?: string; presenter?: string; plan?: number; text?: string; onAir?: StoryPerson[]; crew?: StoryPerson[] }
  | { op: 'patchStory'; id: string; fields: Partial<Pick<Story, 'slug' | 'kind' | 'presenter' | 'plan' | 'status' | 'float' | 'prep' | 'assignee' | 'hold' | 'onAir' | 'crew'>> }
  | { op: 'deleteStory'; id: string }
  | { op: 'restoreStory'; story: Story; before?: string | null }
  | { op: 'restoreBlock'; story: string; block: Block; before?: string | null }
  | { op: 'moveStory'; id: string; before?: string | null }
  | { op: 'addBlock'; story: string; after?: string | null; cam?: string; text?: string }
  | { op: 'setBlock'; story: string; block: string; text?: string; cam?: string }
  | { op: 'deleteBlock'; story: string; block: string }
  | { op: 'moveBlock'; story: string; block: string; before?: string | null }
  | { op: 'addMos'; story: string; after?: string | null; xml: string; kind?: string }
  | { op: 'replaceMos'; story: string; block: string; xml: string; kind?: string }
  | { op: 'addElement'; story: string; after?: string | null; kind: ElementKind; slug: string; secs: number; source?: string; channel?: string; end?: string; audio?: boolean }
  | { op: 'setElement'; story: string; block: string; slug: string; secs: number; source?: string; channel?: string; end?: string; audio?: boolean }
  | { op: 'trimMos'; story: string; block: string; edStart: number; edDur: number }
  | { op: 'patchRundown'; name?: string; day?: string; start?: number; end?: number; mos?: boolean; presenters?: string[]; room?: string; show?: string }
  | { op: 'sendRoom'; room?: string }
  | { op: 'airStart' }
  | { op: 'airNext' }
  | { op: 'airSet'; story: string }
  | { op: 'airStop' };

export type StoryPatch = Extract<Op, { op: 'patchStory' }>['fields'];

interface LiveState {
  me: Me | null;
  settings: Settings;
  list: RundownInfo[];
  rd: Rundown | null;
  stories: Story[];
  people: Person[];
  sel: string | null;
  /** Le morceau où l'on écrit. */
  block: string | null;
  /** Le morceau choisi dans le sujet (un clic hors de ses champs) : Retour arrière le retire. */
  pick: string | null;
  online: boolean;
}

export const useLive = create<LiveState>(() => ({
  me: null,
  settings: { readRate: 168, kinds: [], heldKinds: [] },
  list: [],
  rd: null,
  stories: [],
  people: [],
  sel: null,
  block: null,
  pick: null,
  online: false,
}));

const get = useLive.getState;
useLive.subscribe((s, p) => {
  if (s.settings !== p.settings) setHeldKinds(s.settings.heldKinds ?? []);
});
const set = useLive.setState;

export const can = (right: string) => !!get().me?.can.includes(right);

// ---------- Ce qu'on tape : gardé ici tant que ce n'est pas parti ----------

/** Les champs en cours d'écriture (« slug:<sujet> », « text:<morceau> », « cam:<morceau> »). */
const editing = new Set<string>();
const timers = new Map<string, number>();
const pending = new Map<string, () => Op>();

export function startEdit(key: string) {
  editing.add(key);
}

export function endEdit(key: string) {
  flush(key);
  editing.delete(key);
}

function flush(key: string) {
  const f = pending.get(key);
  clearTimeout(timers.get(key));
  timers.delete(key);
  pending.delete(key);
  if (f) void send([f()], { record: false });
}

/** Un changement qui part 300 ms après la dernière frappe (le dernier l'emporte). */
function later(key: string, op: () => Op) {
  pending.set(key, op);
  clearTimeout(timers.get(key));
  timers.set(key, window.setTimeout(() => flush(key), 300));
}

function patchLocal(id: string, f: (s: Story) => Story) {
  set({ stories: get().stories.map((s) => (s.id === id ? f(s) : s)) });
}

export function typeSlug(id: string, slug: string) {
  patchLocal(id, (s) => ({ ...s, slug }));
  later(`slug:${id}`, () => ({ op: 'patchStory', id, fields: { slug } }));
}

export function typeBlock(story: string, block: string, field: 'text' | 'cam', value: string) {
  patchLocal(story, (s) => ({ ...s, blocks: s.blocks.map((b) => (b.id === block ? { ...b, [field]: value } : b)) }));
  later(`${field}:${block}`, () => ({ op: 'setBlock', story, block, [field]: value }));
}

/** Garde ce qu'on est en train d'écrire dans un sujet qui arrive du serveur. */
function keepMine(fresh: Story, mine: Story | undefined): Story {
  if (!mine) return fresh;
  let s = fresh;
  if (editing.has(`slug:${s.id}`) || pending.has(`slug:${s.id}`)) s = { ...s, slug: mine.slug };
  const blocks = s.blocks.map((b) => {
    const m = mine.blocks.find((x) => x.id === b.id);
    if (!m) return b;
    const text = editing.has(`text:${b.id}`) || pending.has(`text:${b.id}`) ? m.text : b.text;
    const cam = editing.has(`cam:${b.id}`) || pending.has(`cam:${b.id}`) ? m.cam : b.cam;
    return text === b.text && cam === b.cam ? b : { ...b, text, cam };
  });
  return { ...s, blocks };
}

// ---------- Le serveur ----------

/** Ce que la dernière action de cette personne défait : posé par `undo.ts`. */
let recorder: ((ops: Op[], before: { rd: Rundown; stories: Story[] }, created: string[], join?: string) => void) | null = null;
export const setRecorder = (f: typeof recorder) => {
  recorder = f;
};

/** Envoie des changements ; `record: false` : hors de « Annuler » (frappe, annuler lui-même) ;
 *  `join` : défait avec l'ajout de cette ligne (le titre d'une séquence qu'on vient de poser). */
export async function send(ops: Op[], opts: { record?: boolean; join?: string } = {}): Promise<{ rev: number; created: string[] } | null> {
  const rd = get().rd;
  if (!rd) return null;
  const before = { rd, stories: get().stories };
  try {
    const r = await api<{ rev: number; created: string[] }>('POST', `/api/rundowns/${rd.id}/ops`, { ops });
    if (opts.record !== false) recorder?.(ops, before, r?.created ?? [], opts.join);
    return r;
  } catch (e) {
    const msg = e instanceof ApiError && e.status === 409 ? e.message : e instanceof ApiError && e.status === 403 ? t('Not allowed') : t('The change was not saved');
    toast(msg, 'error');
    void reload();
    return null;
  }
}

/** Le premier jour relu (la grille peut remonter plus loin que les sept derniers jours). */
let listFrom = '';

export function setListFrom(day: string) {
  if (listFrom && day >= listFrom) return;
  listFrom = day;
  void loadList();
}

export async function loadList() {
  const from = new Date(Date.now() - 7 * 86400_000);
  let day = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
  if (listFrom && listFrom < day) day = listFrom;
  try {
    const r = await api<{ rundowns: RundownInfo[] }>('GET', `/api/rundowns?from=${day}`);
    set({ list: r.rundowns });
  } catch {
    /* gardée */
  }
}

export async function open(id: string | null) {
  if (!id) {
    set({ rd: null, stories: [], sel: null, block: null });
    where();
    return;
  }
  try {
    const d = await api<{ rundown: Rundown; stories: Story[] }>('GET', `/api/rundowns/${id}`);
    const keepSel = get().rd?.id === id ? get().sel : null;
    set({ rd: d.rundown, stories: d.stories, sel: keepSel && d.stories.some((s) => s.id === keepSel) ? keepSel : null });
  } catch {
    set({ rd: null, stories: [], sel: null });
  }
  where();
}

async function reload() {
  const rd = get().rd;
  if (rd) await open(rd.id);
}

export function select(sel: string | null) {
  if (get().pick) set({ pick: null });
  if (sel === get().sel) return;
  set({ sel, block: null });
  where();
}

/** Choisit un morceau du sujet ouvert (null : aucun). */
export function pickBlock(pick: string | null) {
  if (pick !== get().pick) set({ pick });
}

export function focusBlock(block: string | null) {
  set({ block });
  where();
}

let ws: WebSocket | null = null;

function where() {
  const { rd, sel, block } = get();
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'where', rd: rd?.id ?? null, story: sel, block }));
}

/** Où en est le prompteur : le sujet à la ligne de lecture, la part lue de ce sujet. */
export interface PromptState {
  rd: string;
  story: string;
  at: number;
  playing: boolean;
  speed: number;
  mirror: boolean;
  /** La taille du texte (1 à 5 ; 3 : normale). */
  size?: number;
}

const promptSubs = new Set<(p: PromptState) => void>();

/** Suit le prompteur piloté depuis une autre fenêtre. */
export function onPrompt(f: (p: PromptState) => void): () => void {
  promptSubs.add(f);
  return () => promptSubs.delete(f);
}

/** Dit aux autres fenêtres où en est le prompteur. */
export function sendPrompt(p: PromptState) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'prompt', ...p }));
}

const eventSubs = new Map<string, Set<(m: Record<string, unknown>) => void>>();

/** Suit un message dit à tous (`plans`, `wires`). */
export function onEvent(kind: string, f: (m: Record<string, unknown>) => void): () => void {
  if (!eventSubs.has(kind)) eventSubs.set(kind, new Set());
  eventSubs.get(kind)!.add(f);
  return () => eventSubs.get(kind)?.delete(f);
}

function onMessage(m: { t: string; rd?: string; rundown?: Rundown; stories?: Story[]; removed?: string[]; people?: Person[] }) {
  const s = get();
  eventSubs.get(m.t)?.forEach((f) => f(m as Record<string, unknown>));
  switch (m.t) {
    case 'prompt':
      if (s.rd?.id === m.rd) promptSubs.forEach((f) => f(m as unknown as PromptState));
      break;
    case 'presence':
      set({ people: m.people ?? [] });
      break;
    case 'rundowns':
      void loadList();
      break;
    case 'resync':
      void reload();
      break;
    case 'deleted':
      if (s.rd?.id === m.rd) set({ rd: null, stories: [], sel: null, block: null });
      break;
    case 'change': {
      if (!s.rd || s.rd.id !== m.rd) return;
      const removed = new Set(m.removed ?? []);
      const byId = new Map(s.stories.map((x) => [x.id, x]));
      for (const fresh of m.stories ?? []) byId.set(fresh.id, keepMine(fresh, byId.get(fresh.id)));
      for (const id of removed) byId.delete(id);
      const rundown = m.rundown ?? s.rd;
      const ordered = rundown.order.map((id) => byId.get(id)).filter(Boolean) as Story[];
      set({ rd: rundown, stories: ordered, sel: s.sel && removed.has(s.sel) ? null : s.sel });
      break;
    }
  }
}

/** La connexion en temps réel, rouverte si elle tombe (et le conducteur relu alors). */
export function connect() {
  let delay = 500;
  const go = () => {
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
    ws = sock;
    sock.onopen = () => {
      delay = 500;
      set({ online: true });
      where();
      void loadList();
      void reload();
    };
    sock.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch {
        /* message illisible */
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      set({ online: false, people: [] });
      setTimeout(go, delay);
      delay = Math.min(delay * 2, 8000);
    };
  };
  go();
}
