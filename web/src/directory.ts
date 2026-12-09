// L'annuaire de la rédaction, gardé à jour pour toute l'interface (sujets, synthés, planning).
import { create } from 'zustand';
import { api } from './api';
import { onEvent } from './live';

export type Role = 'presenter' | 'journalist' | 'guest' | 'crew';

export interface Contact {
  id: string;
  name: string;
  role: Role;
  /** La fonction, telle que dans un synthé. */
  title: string;
  phone: string;
  /** Proposé pour une invitation Call. */
  email?: string;
  notes: string;
}

export const ROLES: { id: Role; label: string }[] = [
  { id: 'presenter', label: 'Presenters' },
  { id: 'journalist', label: 'Journalists' },
  { id: 'guest', label: 'Guests' },
  { id: 'crew', label: 'Crew' },
];

export const useDirectory = create<{ people: Contact[] }>(() => ({ people: [] }));

let started = false;

async function load() {
  try {
    const r = await api<{ people: Contact[] }>('GET', '/api/people');
    useDirectory.setState({ people: r.people });
  } catch {
    /* gardé */
  }
}

/** Charge l'annuaire une fois, puis le suit. */
export function watchDirectory() {
  if (started) return;
  started = true;
  void load();
  onEvent('directory', () => void load());
}

/** « Nom — Fonction », comme dans un synthé. */
export const caption = (p: Contact) => (p.title ? `${p.name} — ${p.title}` : p.name);
