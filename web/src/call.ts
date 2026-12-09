// Les invités Call d'un sujet : l'état des invitations (suivi par le serveur chez Call et dit à
// tous, `{"t":"call"}`), ce qu'un élément `call:<id>` porte (son `<call …/>` et ses préréglages),
// les heures d'antenne et les préréglages des heures (calculés à l'heure du serveur).
import { create } from 'zustand';
import { t } from '@strata/ui';
import { api } from './api';
import { can, onEvent, useLive, type Block, type MosItem, type Rundown, type Story } from './live';
import { useMos } from './mos';
import { serverNow, serverTz } from './servertime';
import { est, onAir } from './time';

export type CallState = 'created' | 'scheduled' | 'sent' | 'active' | 'test' | 'ready' | 'connected' | 'expired' | 'revoked';

/** Une invitation, telle que Call la dit. */
export interface Invite {
  id: string;
  name: string;
  role: string;
  email: string;
  kind: 'direct' | 'off';
  target: number;
  fmt: '16:9' | '9:16';
  air: number | null;
  sendAt: number | null;
  opens: number;
  closes: number;
  revoked: number | null;
  mailed: number | null;
  mailError: string | null;
  state: CallState;
  channel: number | null;
  tally: string | null;
}

export const useCall = create<{ on: boolean; invites: Record<string, Invite> }>(() => ({ on: false, invites: {} }));

let started = false;

async function load() {
  try {
    const r = await api<{ on: boolean; invites: Invite[] }>('GET', '/api/call');
    useCall.setState({ on: r.on, invites: Object.fromEntries(r.invites.map((i) => [i.id, i])) });
  } catch {
    /* gardé */
  }
}

/** Suit l'état des invitations. */
export function watchCall() {
  if (started) return;
  started = true;
  void load();
  onEvent('call', (m) => {
    const s = useCall.getState();
    const invites = m.full ? {} : { ...s.invites };
    for (const i of ((m.full ? m.invites : m.changed) ?? []) as Invite[]) invites[i.id] = i;
    for (const id of (m.removed ?? []) as string[]) delete invites[id];
    useCall.setState({ invites, on: typeof m.on === 'boolean' ? m.on : s.on });
  });
}

export const keepInvite = (i: Invite) => useCall.setState((s) => ({ invites: { ...s.invites, [i.id]: i } }));

/** Call est là (installé, en marche) et la personne peut inviter. */
export const useCallAllowed = () => {
  const here = useMos((x) => !!x.info?.connectors?.some((c) => c.id === 'call'));
  const on = useCall((x) => x.on);
  useLive((x) => x.me);
  return (here || on) && can('newsroom.write') && can('newsroom.call');
};

// ---------- L'élément ----------

export const isCall = (m?: MosItem | null) => !!m?.objId.startsWith('call:');
export const inviteId = (m: MosItem) => m.objId.slice(5);

/** Les préréglages des heures (vide : une heure saisie). */
export interface Presets {
  send: string;
  opens: string;
  closes: string;
}

/** Ce que l'élément porte : l'invitation au moment où il a été enregistré, ses préréglages. */
export interface CallCfg {
  id: string;
  name: string;
  role: string;
  email: string;
  kind: 'direct' | 'off';
  target: number;
  fmt: '16:9' | '9:16';
  air: number | null;
  send: number | null;
  opens: number | null;
  closes: number | null;
  presets: Presets;
}

function attrs(m: MosItem, schema: string, tag: string): Element | null {
  const p = m.metadata?.find((x) => x.schema === schema)?.payload;
  if (!p) return null;
  const doc = new DOMParser().parseFromString(`<r>${p}</r>`, 'application/xml');
  return doc.querySelector('parsererror') ? null : doc.querySelector(tag);
}

const num = (v: string | null | undefined) => (v && /^\d+$/.test(v) ? Number(v) : null);

export function callCfg(m: MosItem): CallCfg {
  const c = attrs(m, 'urn:strata:call', 'call');
  const p = attrs(m, 'urn:strata:newsroom:call', 'presets');
  const a = (k: string) => c?.getAttribute(k) ?? '';
  return {
    id: a('id') || inviteId(m),
    name: a('name'),
    role: a('role'),
    email: a('email'),
    kind: a('kind') === 'off' ? 'off' : 'direct',
    target: Number(a('channel')) || 0,
    fmt: a('fmt') === '9:16' ? '9:16' : '16:9',
    air: num(a('air')),
    send: num(a('send')),
    opens: num(a('opens')),
    closes: num(a('closes')),
    presets: { send: p?.getAttribute('send') ?? '', opens: p?.getAttribute('opens') ?? '', closes: p?.getAttribute('closes') ?? '' },
  };
}

/** « Direct · Canal 2 · 16:9 » en morceaux (traduits). */
export function describe(kind: string, target: number, fmt: string): string[] {
  if (kind === 'off') return ['Off', fmt];
  return [t('Live'), target ? `${t('Channel')} ${target}` : t('Waiting'), fmt];
}

/** L'état montré : son libellé (clé de traduction) et sa couleur. */
export function stateOf(s: CallState | undefined): [string, string] {
  switch (s) {
    case 'created':
    case 'scheduled':
      return ['Scheduled', ''];
    case 'sent':
    case 'active':
      return ['Mailed', 'accent'];
    case 'test':
      return ['Testing', 'warn'];
    case 'ready':
      return ['Ready', 'ok'];
    case 'connected':
      return ['Connected', 'ok'];
    case 'expired':
      return ['Expired', ''];
    case 'revoked':
      return ['Revoked', 'bad'];
    default:
      return ['', ''];
  }
}

// ---------- Les heures, à l'heure du serveur ----------

/** L'écart du fuseau du serveur à UTC (ms) à un instant. */
function tzOffset(ms: number): number {
  try {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: serverTz(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
    const n = (k: string) => Number(p.find((x) => x.type === k)?.value ?? 0);
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(ms / 1000) * 1000;
  } catch {
    return -new Date(ms).getTimezoneOffset() * 60_000;
  }
}

/** Un jour (AAAA-MM-JJ) et une heure (s depuis minuit), à l'heure du serveur → ms. */
export function zonedMs(day: string, secs: number): number | null {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return null;
  const guess = Date.UTC(y, m - 1, d) + secs * 1000;
  let t = guess - tzOffset(guess);
  t = guess - tzOffset(t);
  return t;
}

/** Le jour (AAAA-MM-JJ) et l'heure (s) d'un instant, à l'heure du serveur. */
export function zonedParts(ms: number): { day: string; secs: number } {
  const local = ms + tzOffset(ms);
  const d = new Date(local);
  const p = (n: number) => String(n).padStart(2, '0');
  return { day: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, secs: Math.floor((local % 86_400_000) / 1000) };
}

const p2 = (n: number) => String(n).padStart(2, '0');
/** « 18:31 ». */
export const hmOf = (ms: number) => {
  const s = zonedParts(ms).secs;
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}`;
};
/** « 7/12 18:31 ». */
export const dhmOf = (ms: number) => {
  const { day } = zonedParts(ms);
  const [, m, d] = day.split('-').map(Number);
  return `${d}/${m} ${hmOf(ms)}`;
};
/** « 18:31 », « Veille 18:00 », « 7/12 18:31 » d'après le jour d'antenne. */
export function shortOf(ms: number, air: number | null, veille: string): string {
  const ref = zonedParts(air ?? serverNow()).day;
  const day = zonedParts(ms).day;
  if (day === ref) return hmOf(ms);
  const prev = zonedParts((zonedMs(ref, 12 * 3600) ?? ms) - 86_400_000).day;
  return day === prev ? `${veille} ${hmOf(ms)}` : dhmOf(ms);
}

/** « 7/12 18:31 » → ms (l'année : celle de `ref`, au plus près). */
export function parseDhm(v: string, ref: number): number | null {
  const m = /^\s*(?:(\d{1,2})\/(\d{1,2})\s+)?(\d{1,2})[:h](\d{2})\s*$/.exec(v);
  if (!m) return null;
  const h = Number(m[3]);
  const mi = Number(m[4]);
  if (h > 23 || mi > 59) return null;
  const r = zonedParts(ref).day;
  const [ry, rm, rd] = r.split('-').map(Number);
  const mo = m[2] ? Number(m[2]) : rm;
  const da = m[1] ? Number(m[1]) : rd;
  if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
  let best: number | null = null;
  for (const y of [ry - 1, ry, ry + 1]) {
    const t = zonedMs(`${y}-${p2(mo)}-${p2(da)}`, h * 3600 + mi * 60);
    if (t !== null && (best === null || Math.abs(t - ref) < Math.abs(best - ref))) best = t;
  }
  return best;
}

/** L'heure de passage prévue de chaque sujet (s depuis minuit), comme le conducteur la montre. */
export function startsOf(rd: Rundown, stories: Story[], rate: number): Map<string, number> {
  const out = new Map<string, number>();
  let clock = rd.start;
  for (const x of stories.filter((s) => !s.prep)) {
    if (x.seq) continue;
    if (x.brk) {
      if (x.plan > 0) clock += x.plan;
      continue;
    }
    out.set(x.id, clock);
    if (onAir(x)) clock += est(x, rate);
  }
  return out;
}

/** L'heure d'antenne d'un sujet (ms ; null : pas d'heure, un modèle, en préparation). */
export function airOf(story: string): number | null {
  const { rd, stories, settings } = useLive.getState();
  if (!rd || rd.template || !rd.day) return null;
  const at = startsOf(rd, stories, settings.readRate).get(story);
  return at === undefined ? null : zonedMs(rd.day, at);
}

export const SEND = [
  { v: 'now', label: 'Now' },
  { v: 'd18', label: 'Day before 18:00' },
  { v: '-180', label: '−3 h' },
  { v: '-90', label: '−1 h 30' },
];
export const OPENS = [
  { v: 'mail', label: 'On sending' },
  { v: '-60', label: '−1 h' },
  { v: '-30', label: '−30 min' },
  { v: '-15', label: '−15 min' },
];
export const CLOSES = [
  { v: '30', label: '+30 min' },
  { v: '60', label: '+1 h' },
  { v: '120', label: '+2 h' },
  { v: 'eod', label: 'End of day' },
];
export const DEFAULT_PRESETS: Presets = { send: '-90', opens: '-30', closes: '60' };

const MIN = 60_000;

/** Un préréglage de l'envoi → ms (`now` : maintenant) ; null : pas d'heure d'antenne. */
export function sendAt(p: string, air: number | null, now: number): number | null {
  if (p === 'now') return now;
  if (air === null) return null;
  if (p === 'd18') {
    const noon = zonedMs(zonedParts(air).day, 12 * 3600);
    return noon === null ? null : zonedMs(zonedParts(noon - 86_400_000).day, 18 * 3600);
  }
  return /^-?\d+$/.test(p) ? air + Number(p) * MIN : null;
}

export function opensAt(p: string, air: number | null, send: number | null, now: number): number | null {
  if (p === 'mail') return send ?? now;
  if (air === null) return null;
  return /^-?\d+$/.test(p) ? air + Number(p) * MIN : null;
}

export function closesAt(p: string, air: number | null, opens: number | null): number | null {
  const base = air ?? opens;
  if (base === null) return null;
  if (p === 'eod') return zonedMs(zonedParts(base).day, 23 * 3600 + 59 * 60);
  return /^\d+$/.test(p) ? base + Number(p) * MIN : null;
}

/** Les trois heures d'après les préréglages (une saisie garde la sienne). */
export function timesOf(pr: Presets, air: number | null, now: number, fixed: { send: number | null; opens: number | null; closes: number | null }) {
  const send = pr.send ? sendAt(pr.send, air, now) : fixed.send;
  const opens = pr.opens ? opensAt(pr.opens, air, send, now) : fixed.opens;
  const closes = pr.closes ? closesAt(pr.closes, air, opens) : fixed.closes;
  return { send, opens, closes };
}

/** Ce qu'on envoie au serveur pour une invitation. */
export interface CallSave {
  story: string;
  block?: string;
  after?: string | null;
  name: string;
  role: string;
  email: string;
  kind: 'direct' | 'off';
  target: number;
  fmt: '16:9' | '9:16';
  air: number | null;
  send?: number | 'now' | 'none' | null;
  opens: number | 'now';
  closes: number;
  presets: Presets;
  secs?: number;
  slug?: string;
  follow?: boolean;
}

export async function saveCall(b: CallSave): Promise<{ created: string[]; invite: Invite }> {
  const rd = useLive.getState().rd!;
  const r = await api<{ created: string[]; invite: Invite }>('POST', `/api/rundowns/${rd.id}/call`, b);
  if (r.invite) keepInvite(r.invite);
  return r;
}

export async function callAction(block: string, what: 'send' | 'revoke'): Promise<void> {
  const rd = useLive.getState().rd!;
  keepInvite(await api<Invite>('POST', `/api/rundowns/${rd.id}/call/${block}/${what}`));
}

/** Les éléments Call d'un sujet. */
export const callBlocks = (s: Story): Block[] => s.blocks.filter((b) => isCall(b.mos));
