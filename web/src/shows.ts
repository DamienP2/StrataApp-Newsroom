// Les émissions (nom, logo, horaire, régie, présentateurs, trame, modèles Graphics, lecteurs),
// relues quand quelqu'un en change une.
import { create } from 'zustand';
import { api } from './api';
import { can, onEvent, useLive } from './live';

export interface Show {
  id: string;
  name: string;
  logo: string;
  start: number;
  end: number;
  days: boolean[];
  room: string;
  presenters: string[];
  template: string;
  graphics: string[];
  players: string[];
  /** Les rédacteurs en chef : eux seuls valident les sujets. */
  chiefs?: string[];
  /** Une playlist Graphics par page (sinon une seule). */
  gfxPages?: boolean;
  /** Ses jingles, proposés dans ses conducteurs. */
  jingles?: ShowJingle[];
}

/** Un jingle d'une émission : une vidéo ou un son (son `<item>`), sa durée (s). */
export interface ShowJingle {
  id: string;
  kind: 'VIDEO' | 'AUDIO';
  slug: string;
  xml: string;
  secs: number;
}

export const useShows = create<{ list: Show[] }>(() => ({ list: [] }));

export function loadShows() {
  api<{ shows: Show[] }>('GET', '/api/shows')
    .then((r) => useShows.setState({ list: r.shows ?? [] }))
    .catch(() => undefined);
}

let watching = 0;
let stop: (() => void) | null = null;
/** Relit les émissions tant qu'un composant les regarde. */
export function watchShows() {
  if (watching++ === 0) {
    loadShows();
    stop = onEvent('shows', loadShows);
  }
  return () => {
    if (--watching === 0) stop?.();
  };
}

export const showOf = (id?: string | null) => (id ? useShows.getState().list.find((s) => s.id === id) : undefined);

/** L'émission du conducteur ouvert. */
export function useShow(): Show | undefined {
  const id = useLive((s) => s.rd?.show);
  return useShows((s) => s.list.find((x) => x.id === id));
}

/** Peut valider les sujets de cette émission : un de ses rédacteurs en chef (ou un administrateur) ;
 *  sans rédacteur en chef nommé, le droit de valider. */
export function mayValidate(show?: Show): boolean {
  const chiefs = (show?.chiefs ?? []).map((c) => c.toLowerCase());
  if (!chiefs.length) return can('newsroom.validate');
  const u = useLive.getState().me?.user;
  return !!u && (u.admin || [u.name, u.display].some((n) => !!n && chiefs.includes(n.toLowerCase())));
}

export const initials = (name: string) =>
  name
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => (/^\d/.test(w) ? w.slice(0, 3) : w[0]))
    .join('')
    .toUpperCase()
    .slice(0, 3);
