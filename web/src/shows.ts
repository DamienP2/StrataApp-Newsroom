// Les émissions (nom, logo, horaire, régie, présentateurs, trame, modèles Graphics, lecteurs),
// relues quand quelqu'un en change une.
import { create } from 'zustand';
import { api } from './api';
import { onEvent, useLive } from './live';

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
