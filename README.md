# Strata Newsroom

La rédaction des serveurs Strata : conducteurs, sujets, travail à plusieurs en temps réel.
Un plugin derrière le Core (voir `docs/APPLIS.md` du Core).

- `src/` : le serveur (Rust, axum, SQLite `newsroom.db`, WebSocket `/api/ws`).
- `web/` : l'interface (React, `@strata/ui`), embarquée dans le binaire.
- `mockups/` : la maquette interactive.

Développement : `STRATA_NEWSROOM_DEV=1 cargo run` puis `cd web && npm run dev`.

## MOS

Newsroom est le système de rédaction (NCS) des appareils MOS : le Core d'abord, puis ceux de
Strata Core › Newsroom › MOS. Un conducteur marqué « MOS » leur est envoyé (roCreate, roReplace,
roDelete) avec, par appareil, ses éléments ; leurs états reviennent (roElementStat).

- Écoute : ports 10640 (bas) et 10641 (haut), réglables.
- Dans Strata Core › MOS, l'adresse de la rédaction est `127.0.0.1:10641`.
- Panneau de droite : les objets de chaque appareil (mosReqAll) et les plugins HTML5 (ceux des
  plugins Strata, puis ceux des réglages), qui envoient leurs éléments par postMessage (`ncsItem`).

## Antenne et prompteur

- « Antenne » (droit « Piloter l'antenne et le prompteur ») : le sujet en cours, son temps restant,
  le suivant ; la fin et l'écart suivent l'heure du serveur. Tout le monde le voit en direct.
- Prompteur (rail de gauche) : défilement (Espace, flèches pour la vitesse, Page suivante /
  précédente), miroir. « Écran » ouvre l'écran du plateau (`/?screen=1&rd=<conducteur>`), qui
  suit le pilote depuis n'importe quel poste ; double-clic pour le plein écran.
