// Ce que Newsroom garde dans le navigateur (le conducteur ouvert), par utilisateur :
// chacun retrouve sa page comme il l'a laissée.
import { useState } from 'react';
let user = '';

/** L'utilisateur connecté (avant de lire ou d'écrire). */
export function setPrefUser(u: string) {
  user = u;
}

const key = (k: string) => `newsroom.${user}.${k}`;

export function getPref(k: string): string | null {
  try {
    return localStorage.getItem(key(k));
  } catch {
    return null;
  }
}

export function setPref(k: string, v: string | null) {
  try {
    if (v == null) localStorage.removeItem(key(k));
    else localStorage.setItem(key(k), v);
  } catch {
    /* navigation privée : rien de gardé */
  }
}

/** Une préférence gardée (JSON), comme un état React. */
export function usePref<T>(k: string, init: T): [T, (v: T | ((old: T) => T)) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = getPref(k);
      return raw == null ? init : (JSON.parse(raw) as T);
    } catch {
      return init;
    }
  });
  const set = (x: T | ((old: T) => T)) =>
    setV((old) => {
      const next = typeof x === 'function' ? (x as (o: T) => T)(old) : x;
      setPref(k, JSON.stringify(next));
      return next;
    });
  return [v, set];
}
