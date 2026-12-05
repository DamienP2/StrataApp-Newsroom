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

## Planning et dépêches

- Planning (rail de gauche) : vue Jour, les sujets en quatre colonnes (idées, affecté, en
  tournage, prêt) ; vue Semaine, un jour par colonne. On glisse une carte pour changer son étape ou
  son jour ; clic droit pour modifier, ajouter au conducteur ouvert (la carte garde le lien et
  l'ouvre ensuite) ou supprimer. Droit « Gérer le planning ».
  `GET /api/plans?day=` ou `?from=&to=` (31 jours au plus), `POST/PUT/DELETE /api/plans`.
- Dépêches : les flux RSS ou Atom réglés dans le Core (Newsroom › Dépêches), relus chaque minute
  et gardés sept jours ; FLASH, URGENT et ALERTE repérés au titre. Recherche, filtre par source,
  « Créer un sujet » dans le conducteur ouvert. `GET /api/wires?q=&source=`.

## Éléments, modèles et annuaire

- Éléments d'un sujet : Vidéo, Synthé, Direct ou Son sous le texte, ou un objet glissé du panneau de droite sur le
  sujet ouvert, sur une ligne du conducteur ou en fin de liste (nouveau sujet). Vidéo, Synthé, Direct ou Son crée un élément
  « À fournir » (titre, durée) ; on le remplace en y déposant le vrai objet glissé du panneau de
  droite (appareils MOS, plugins). Le même menu ouvre ces panneaux.
- Modèles : la trame d'une émission (sujets, présentateurs, éléments), sans jour ni antenne.
  « Enregistrer comme modèle » depuis un conducteur, « Nouveau modèle », puis « Sujets de » à la
  création d'un conducteur pour repartir du modèle (horaires et nom repris).
- Annuaire (rail de gauche) : présentateurs, journalistes, invités, technique, avec leur fonction.
  Les présentateurs sont proposés dans les sujets, « Nom — Fonction » dans les titres des synthés.
  Droit « Gérer l'annuaire ». `GET /api/people`, `POST/PUT/DELETE /api/people`.

## Préparation, colonnes, historique

- Deux parties dans un conducteur : les sujets prêts (minutés), puis « Préparation » (hors minutage,
  repliable) ; on y glisse un sujet, ou menu du sujet › « Mettre en préparation ».
- Colonnes au choix (bouton en tête du tableau) : page, éléments (icônes, pâles si à fournir),
  type, présentateur, affecté, prévu, lecture, clips, réel, cumul, heure, heure à tenir.
- Menu ⋮ du conducteur : présentateur par défaut (repris par les nouveaux sujets), dupliquer,
  copier les sujets vers un autre conducteur, historique, imprimer, taille du texte.
- Sujet : affecté à (journalistes de l'annuaire), historique, minutage lecture / clips / réel / prévu.
- Historique : qui a changé quoi et quand, par conducteur ou par sujet, gardé 90 jours.
  `GET /api/rundowns/{id}/history?story=`, `POST /api/rundowns/{id}/copy` (`{from, stories}`).
- MOS : un plugin qui envoie un élément sans `mosID` reçoit le sien ; un élément dont l'appareil
  n'est plus là est signalé. Les objets des plugins Strata passent par l'appareil MOS du Core :
  modèles de Graphics, clips de LiveCut partagés avec tout le monde.

## Synthés, export, antenne

- Synthé Graphics dans un sujet : aperçu rendu par Graphics, champs modifiables sur place
  (texte, case à cocher) ; le crayon rouvre l'élément dans le plugin Graphics.
- Menu ⋮ du conducteur : exporter en XML (sujets, texte, éléments), suivre l'antenne (le sujet à
  l'antenne reste visible).
- Planning : recherche, filtre par personne, par étape en vue semaine.
