# Strata Newsroom

La rédaction des serveurs Strata : conducteurs, sujets, travail à plusieurs en temps réel.
Un plugin derrière le Core (voir `docs/APPLIS.md` du Core).

- `src/` : le serveur (Rust, axum, SQLite `newsroom.db`, WebSocket `/api/ws`).
- `web/` : l'interface (React, `@strata/ui`), embarquée dans le binaire.
- `mockups/` : la maquette interactive.

Développement : `STRATA_NEWSROOM_DEV=1 cargo run` puis `cd web && npm run dev`.

## Conducteurs

L'arrivée est la liste des conducteurs ouverts (à venir, ou d'aujourd'hui avant leur fin, ou à
l'antenne), par jour, avec leur régie, leurs sujets et leur état (en préparation, en régie, à
l'antenne) ; « Passés » montre ceux des sept derniers jours, puis les modèles. Un clic ouvre le
conducteur ; l'icône Conducteurs du rail revient à la liste.

## MOS

Newsroom est le système de rédaction (NCS) des appareils MOS : le Core d'abord, puis ceux de
Strata Core › Rédaction › Connecteurs (« Appareils externes » : un appareil a une adresse, un
plugin HTML5, ou les deux). Ses propres NCS ID et ports : Strata Core › Rédaction › Protocole. Un conducteur marqué « MOS » leur est envoyé (roCreate, roReplace,
roDelete) avec, par appareil, ses éléments ; leurs états reviennent (roElementStat).

- Écoute : ports 10640 (bas) et 10641 (haut), réglables ; seuls cette machine et les appareils
  activés des réglages peuvent s'y connecter.
- Newsroom s'annonce au Core (`POST /api/mos/ncs`, toutes les 30 s) : rien à régler dans
  le Core pour que les états reviennent.
- Un changement part seul (roMetadataReplace, roElementAction : INSERT, DELETE, MOVE, REPLACE) ;
  au-delà de 12 messages, ou sur un refus, le conducteur entier (roReplace).
- Antenne : roReadyToAir, puis roCtrl (EXECUTE du sujet en cours, STOP à la fin).
- Le Core garde le dernier état de chaque élément et le renvoie jusqu'à l'accusé de réception,
  après une reconnexion et après un roCreate.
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

## Régies

Une régie de production se réserve des canaux des connecteurs (sorties de Graphics, enregistreurs
de Restream… : ce que chaque plugin déclare au Core, `[mos] kind` et `channels`).

- Strata Core › Rédaction › Régies : chaque régie coche ses canaux. Un appareil externe peut
  n'être qu'à certaines régies (colonne « Régies », vide : toutes).
- Le conducteur prend sa régie à sa création (ou dans « Nom et horaires ») ; avec une régie, il
  part d'emblée en MOS. Le sélecteur de conducteurs se filtre par régie.
- Le Core reçoit la régie et ses canaux dans l'en-tête du conducteur (`mosExternalMetadata`,
  schéma `urn:strata:room`) ; un élément sans canal prend celui de sa régie (`itemChannel`).
- Les appareils d'une autre régie ne reçoivent pas le conducteur.

## Vidéos et directs

- « Vidéo » à fournir, avec « Réserver chez » : une place est réservée chez le plugin Strata choisi
  (LiveCut : `mosObjCreate` au Core) ; le montage la remplit. L'élément passe de « Pas prêt » à
  « Prêt », avec sa durée réelle, son image et sa lecture.
- Une vidéo qui se lit (`objProxyPath` de l'objet : LiveCut, un serveur vidéo, une médiathèque) :
  bouton ▶, lecture dans la page avec le son, points d'entrée et de sortie (In, Out) envoyés à
  l'appareil (`itemEdStart`, `itemEdDur`) ; la durée du sujet les suit.
- « Direct » : lié à une source reçue par le Core (SDI, 2110, NDI, flux réseau), avec son image
  et « Signal » ou « Pas de signal ».
- Menu ⋮ du conducteur › Médias : les vidéos (livrées ou manquantes) et les directs, dans l'ordre.
- Le panneau des vidéos montre tout de suite la dernière liste ; à son ouverture les objets des
  appareils sont redemandés (au plus toutes les 15 s), sinon toutes les minutes ; les vignettes se
  chargent quand elles se voient.

## Synthés, export, antenne

- Bouton ▶ d'un synthé : Graphics le joue en grand (entrée, tenue, sortie).

- Synthé Graphics dans un sujet : aperçu rendu par Graphics, champs modifiables sur place
  (texte, case à cocher) ; le crayon rouvre l'élément dans le plugin Graphics.
- Menu ⋮ du conducteur : exporter en XML (sujets, texte, éléments), suivre l'antenne (le sujet à
  l'antenne reste visible).
- Planning : recherche, filtre par personne, par étape en vue semaine.

## Minutage et lisibilité

- Durée tenue (cadenas du sujet ; par défaut DUPLEX, PLATEAU, ITW — réglage « Types à durée
  tenue ») : la durée prévue compte, pas la mesure. Les synthés et le son d'ambiance ne comptent
  pas dans la durée d'un sujet.
- Conducteur : état de chaque élément, filtre « à fournir », sujet suivant marqué, sous-total par
  partie, écart en vert à ±5 s ; les colonnes les moins utiles se retirent quand la place manque.
- Prompteur : taille du texte réglable, partagée avec le retour plateau.
- Dépêches : lues en gris. Planning : heure de tournage.

