// Le minutage : durée lue d'un texte, durées du conducteur, pages, heures.
import type { Block, Story } from './live';
import { serverTz } from './servertime';

export const words = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);

/** La durée lue d'un texte (s), à `rate` mots par minute. */
export const readSecs = (t: string, rate: number) => Math.round((words(t) * 60) / Math.max(rate, 1));

/** La durée d'un élément MOS (s). */
export const mosSecs = (b: Block) => (b.mos && b.mos.tb ? Math.round((b.mos.edDur || b.mos.dur) / b.mos.tb) : 0);

/** Le type d'un élément : celui donné (à fournir), sinon d'après le plugin Strata qui l'a fait
 *  (`graphics:` synthé, `livecut:` vidéo), sinon inconnu. */
export function elKind(objId: string, kind = ''): string {
  if (objId.startsWith('call:')) return 'CALL';
  if (kind === 'VIDEO' || kind === 'CG' || kind === 'LIVE' || kind === 'AUDIO') return kind;
  if (objId.startsWith('graphics:')) return 'CG';
  if (objId.startsWith('livecut:') || objId.startsWith('air:')) return 'VIDEO';
  if (objId.startsWith('call:')) return 'CALL';
  return '';
}

/** Un élément qui se pose sur le reste (synthé, son) : sa durée ne s'ajoute pas à celle du sujet. */
export const overlay = (b: Block) => {
  const k = b.mos ? elKind(b.mos.objId, b.mos.kind) : '';
  return k === 'CG' || k === 'AUDIO';
};

/** Les types de sujet à durée tenue (réglage). */
let heldKinds: string[] = [];
export const setHeldKinds = (k: string[]) => {
  heldKinds = k;
};

/** Durée tenue : le prévu fait foi (interview, duplex), au choix du sujet sinon d'après son type. */
export const held = (s: Story) => s.plan > 0 && !s.jingle && (s.hold ?? heldKinds.includes(s.kind));

/** Une ligne qui n'est qu'un bandeau : une pause ou une séquence. */
export const bare = (s: Story) => !!(s.brk || s.seq);

/** La durée d'un jingle : celle de son fichier. */
export const jingleSecs = (s: Story) => {
  const b = (s.blocks ?? []).find((x) => x.mos);
  return b ? mosSecs(b) : 0;
};

/** La durée lue d'un sujet (s). */
export const speakSecs = (s: Story, rate: number) => (s.blocks ?? []).reduce((n, b) => n + (b.kind === 'text' ? readSecs(b.text, rate) : 0), 0);

/** La durée de ses vidéos et directs (s) ; synthés et sons n'y comptent pas. */
export const clipSecs = (s: Story) => (s.blocks ?? []).reduce((n, b) => n + (b.kind === 'mos' && !overlay(b) ? mosSecs(b) : 0), 0);

/** La durée mesurée d'un sujet : son texte lu, ses vidéos et ses directs. */
export const actual = (s: Story, rate: number) => (s.jingle ? jingleSecs(s) : speakSecs(s, rate) + clipSecs(s));

/** La durée comptée : le prévu s'il est tenu, sinon le mesuré, sinon le prévu. */
export const est = (s: Story, rate: number) => (held(s) ? s.plan : actual(s, rate) || s.plan);

/** Ce qui compte dans le minutage : ni pauses, ni séquences, ni sujets hors antenne, ni en préparation. */
export const onAir = (s: Story) => !s.brk && !s.seq && !s.float && !s.prep;

/** m:ss (avec signe si demandé). */
export function fmt(sec: number, sign = false): string {
  const n = Math.abs(Math.round(sec));
  const m = Math.floor(n / 60);
  const x = n % 60;
  return `${sign ? (sec < 0 ? '−' : '+') : ''}${m}:${String(x).padStart(2, '0')}`;
}

/** hh:mm:ss d'une durée (avec signe si demandé). */
export function dur3(sec: number, sign = false): string {
  const n = Math.abs(Math.round(sec));
  const p = (x: number) => String(x).padStart(2, '0');
  return `${sign ? (sec < 0 ? '−' : '+') : ''}${p(Math.floor(n / 3600))}:${p(Math.floor(n / 60) % 60)}:${p(n % 60)}`;
}

/** hh:mm:ss d'une heure en secondes depuis minuit. */
export function hms(sec: number): string {
  const s = ((Math.floor(sec) % 86400) + 86400) % 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const hm = (sec: number) => hms(sec).slice(0, 5);

/** « 13:30 » → 48600 ; null si illisible. */
export function parseHm(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 3600 + mi * 60 : null;
}

/** « 1:30 », « 90 » → 90 s ; null si illisible. */
export function parseDur(v: string): number | null {
  const s = v.trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^(\d+):(\d{1,2})$/.exec(s);
  return m && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Les pages (comme le serveur) : une lettre par séquence (A avant la première, puis B, C…), un
 *  numéro par sujet remis à 01 à chaque séquence ; une séquence a sa lettre. Ni les pauses, ni les
 *  jingles, ni ceux en préparation n'en ont. */
export function pages(stories: Story[]): Map<string, string> {
  const out = new Map<string, string>();
  let part = 0;
  let n = 0;
  let used = false;
  const letter = () => String.fromCharCode(65 + (part % 26));
  for (const s of stories) {
    if (s.prep) continue;
    if (s.seq) {
      if (used) part++;
      used = true;
      n = 0;
      out.set(s.id, letter());
      continue;
    }
    if (s.brk || s.jingle) continue;
    n++;
    used = true;
    out.set(s.id, `${letter()}${String(n).padStart(2, '0')}`);
  }
  return out;
}

/** La date d'aujourd'hui (AAAA-MM-JJ, heure du navigateur). */
export function today(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Le jour d'avant ou d'après (AAAA-MM-JJ). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const x = new Date(y, m - 1, d + n);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

/** « Ven. 5 déc. » (« ven. 5 déc. » sans majuscule). */
export function dayLabel(day: string, locale: string, cap = true): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  const s = new Date(y, m - 1, d).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
  return cap ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Une couleur stable par personne. */
const COLORS = ['#8fa3ff', '#3ecf8e', '#f5a623', '#e86a92', '#22c3a6', '#b48cff', '#5cc8ff', '#ff8a65'];
export function colorOf(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length];
}

/** « Claire Dumont » → « C. Dumont » ; « Jean-Pierre Le Floch » → « J.-P. Le Floch ». */
export function abbr(name: string): string {
  const p = name.trim().split(/\s+/);
  if (p.length < 2) return name.trim();
  const first = p[0]
    .split('-')
    .map((x) => (x ? `${x[0].toUpperCase()}.` : ''))
    .join('-');
  return `${first} ${p.slice(1).join(' ')}`;
}

export function initials(name: string): string {
  const p = name.trim().split(/[\s._-]+/).filter(Boolean);
  return ((p[0]?.[0] ?? '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}

/** Les secondes depuis minuit d'un instant (ms), dans le fuseau du serveur. */
export function daySecs(ms: number): number {
  try {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: serverTz(), hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
    const n = (k: string) => Number(p.find((x) => x.type === k)?.value ?? 0);
    return n('hour') * 3600 + n('minute') * 60 + n('second');
  } catch {
    const d = new Date(ms);
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  }
}
