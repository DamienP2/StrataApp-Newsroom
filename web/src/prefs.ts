// Ce que Newsroom garde dans le navigateur (le conducteur ouvert), par utilisateur :
// chacun retrouve sa page comme il l'a laissée.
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
