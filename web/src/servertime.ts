// L'heure du serveur : l'écart avec l'horloge du navigateur, mesuré au serveur (aller-retour compté
// pour moitié), au départ puis chaque minute. L'antenne et l'horloge de la barre s'en servent.
import { api } from './api';

let offset = 0;
let tz: string | undefined;
const subs = new Set<() => void>();
let started = false;

/** Maintenant, à l'heure du serveur (ms Unix). */
export const serverNow = () => Date.now() + offset;

export const serverTz = () => tz;

async function measure() {
  try {
    const t0 = Date.now();
    const me = await api<{ now?: number; timezone?: string | null }>('GET', '/api/me');
    const t1 = Date.now();
    if (me.now) offset = me.now - (t0 + t1) / 2;
    if (me.timezone) tz = me.timezone;
    subs.forEach((f) => f());
  } catch {
    /* l'heure du navigateur en attendant */
  }
}

/** Suit l'heure du serveur ; `f` est appelé à chaque mesure. */
export function watchServerTime(f: () => void): () => void {
  subs.add(f);
  if (!started) {
    started = true;
    void measure();
    setInterval(() => void measure(), 60_000);
  }
  return () => subs.delete(f);
}
