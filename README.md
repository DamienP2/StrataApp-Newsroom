# Strata Newsroom

La rédaction des serveurs Strata : conducteurs, sujets, travail à plusieurs en temps réel.
Un plugin derrière le Core (voir `docs/APPLIS.md` du Core).

- `src/` : le serveur (Rust, axum, SQLite `newsroom.db`, WebSocket `/api/ws`).
- `web/` : l'interface (React, `@strata/ui`), embarquée dans le binaire.
- `mockups/` : la maquette interactive.

Développement : `STRATA_NEWSROOM_DEV=1 cargo run` puis `cd web && npm run dev`.
