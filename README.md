# Strata Newsroom

La rédaction des serveurs Strata : conducteurs, sujets, travail à plusieurs en temps réel.
Un plugin derrière le Core (voir `docs/APPLIS.md` du Core).

- `src/` : le serveur (Rust, axum, SQLite `newsroom.db`, WebSocket `/api/ws`).
- `web/` : l'interface (React, `@strata/ui`), embarquée dans le binaire.
- `mockups/` : la maquette interactive.

Développement : `STRATA_NEWSROOM_DEV=1 cargo run` puis `cd web && npm run dev`.

## Droits

Ils sont déclarés dans `strata-app.toml` et donnés par groupe dans le Core ; un administrateur a
tout. Le serveur vérifie chaque geste (`src/rights.rs`), la page cache ou grise ce qui manque.

| Droit | Gestes |
|---|---|
| `newsroom.access` | ouvrir Newsroom, lire les conducteurs, le planning, les dépêches, l'annuaire |
| `newsroom.write` | titre, type, personnes, durée et état d'un sujet, ses textes |
| `newsroom.media` | mettre, changer et retirer vidéos, habillages, sons et directs ; réserver chez LiveCut |
| `newsroom.validate` | passer un sujet à « validé » |
| `newsroom.call` | inviter (avec `newsroom.write`), renvoyer et révoquer une invitation Call |
| `newsroom.rundown` | ajouter, copier et déplacer des sujets, pauses, séquences et médias ; préparation |
| `newsroom.rundown.delete` | retirer un sujet, remettre un sujet retiré |
| `newsroom.rundown.setup` | nom, jour, horaires, présentateurs, émission et régie du conducteur |
| `newsroom.send` | envoyer en régie, renvoyer, retirer de la régie |
| `newsroom.manage` | créer un conducteur ou un modèle, dupliquer |
| `newsroom.manage.delete` | supprimer un conducteur ou un modèle |
| `newsroom.shows` | créer, modifier et supprimer les émissions |
| `newsroom.air` | commencer, avancer et finir l'antenne |
| `newsroom.prompter` | piloter le prompteur |
| `newsroom.plan` | modifier le planning |
| `newsroom.people` | ajouter et modifier l'annuaire |
| `newsroom.people.delete` | supprimer de l'annuaire |

- Un changement qui touche plusieurs choses demande le droit de chacune ; une valeur renvoyée
  telle quelle ne demande rien. Un envoi de plusieurs changements passe en entier ou pas du tout.
- Une émission qui a des rédacteurs en chef : eux seuls (et les administrateurs) valident ses
  sujets, avec ou sans le droit de valider.
- Un élément se déplace dans son sujet, et le titre d'un média se change, avec `newsroom.media` ou
  `newsroom.write` ; une pause ou une séquence se renomme et se règle avec `newsroom.rundown` ou
  `newsroom.write`.
- Un sujet retiré revient tel quel avec `newsroom.rundown.delete` seul ; changé au passage, il
  demande aussi le droit de ce qui a changé.

## Conducteurs

L'arrivée est une grille : une ligne par émission (puis « Sans émission »), une colonne par jour
sur huit jours à partir d'hier (flèches : semaine d'avant, d'après ; « Aujourd'hui »). Chaque case :
l'horaire, l'état (en préparation, en régie, à l'antenne) et le nombre de sujets ; une case vide
d'un jour où l'émission passe a un « + » qui crée son conducteur. « Modèles » ouvre les modèles. Un
clic ouvre le conducteur ; l'icône Conducteurs du rail revient à la grille.

- Barre du bas du conducteur : Sujet, Pause, Séquence, Média (ceux de l'émission, puis
  « Bibliothèque »). Le « + » entre deux lignes insère au même endroit.
- Toutes les lignes (sujet, pause, séquence, média, préparation) ont la même hauteur. Tout ce qui
  se déplace par glisser a la même poignée, montrée au survol : lignes du conducteur et de la
  préparation, morceaux d'un sujet, cartes du planning, médias d'une émission.
- Séquence : un bandeau (lettre et titre) sans durée, hors minutage, jamais envoyé. Chaque
  séquence change la lettre des pages (A avant la première, puis B, C…, numéros repris à 01) ;
  une pause ne la change pas.
- Média : une ligne qui n'est pas un sujet, une vidéo seule ou un son seul, de l'émission
  (Émissions › Médias, dans l'ordre glissé) ou de la bibliothèque ; il compte dans le minutage
  (prévu = réel = durée du fichier) et part comme une vidéo, un son à un lecteur son. Son
  panneau : aperçu, fichier, durée, lecteur (et son), fin. Dans les données, un média reste
  `jingle` (conducteurs et émissions d'avant relus tels quels).
- Un clic sur le prévu d'un sujet, ou sur la durée d'une pause, la règle sur place.
- Sujet : la barre d'ajout reste en bas ; le « + » entre deux morceaux insère au même endroit.

## MOS

Newsroom est le système de rédaction (NCS) des appareils MOS : le Core d'abord, puis ceux de
Strata Core › Rédaction › Connecteurs (« Appareils externes » : un appareil a une adresse, un
plugin HTML5, ou les deux). Ses propres NCS ID et ports : Strata Core › Rédaction › Protocole. Un conducteur marqué « MOS » leur est envoyé (roCreate, roReplace,
roDelete) avec, par appareil, ses éléments ; leurs états reviennent (roElementStat). Un appareil
Strata (le Core) dit d'abord ceux qu'il garde (roReqAll) : ceux supprimés entre-temps lui sont
retirés.

- Écoute : ports 10640 (bas) et 10641 (haut), réglables ; seuls cette machine et les appareils
  activés des réglages peuvent s'y connecter.
- Newsroom s'annonce au Core (`POST /api/mos/ncs`, toutes les 30 s) : rien à régler dans
  le Core pour que les états reviennent.
- Un changement part seul (roMetadataReplace, roElementAction : INSERT, DELETE, MOVE, REPLACE) ;
  au-delà de 12 messages, ou sur un refus, le conducteur entier (roReplace).
- Antenne : roReadyToAir, puis roCtrl (EXECUTE du sujet en cours, STOP à la fin).
- Le Core garde le dernier état de chaque élément et le renvoie jusqu'à l'accusé de réception,
  après une reconnexion et après un roCreate.
- Une vidéo à fournir part au Core comme élément sans objet (`<objID/>`, le MOS ID du Core, sa durée
  prévue, son lecteur, sa fin) : Air la montre « non fournie ». Le vrai élément la remplace sous le
  même itemID (roElementAction REPLACE du sujet).
- Les objets des appareils (mosReqAll) se choisissent dans la fenêtre d'une place à fournir ; les
  plugins HTML5 des réglages s'ouvrent depuis « ⋯ » sous le sujet et envoient leurs éléments par
  postMessage (`ncsItem`).

## Antenne et prompteur

- « Antenne » (droit « Piloter l'antenne ») : le sujet en cours, son temps restant,
  le suivant ; la fin et l'écart suivent l'heure du serveur. Tout le monde le voit en direct.
- Prompteur (rail de gauche ; droit « Piloter le prompteur ») : défilement (Espace, flèches pour la vitesse, Page suivante /
  précédente), miroir. « Écran » ouvre l'écran du plateau (`/?screen=1&rd=<conducteur>`), qui
  suit le pilote depuis n'importe quel poste ; double-clic pour le plein écran.

## Planning et dépêches

- Planning (rail de gauche) : vue Jour, les sujets en quatre colonnes (idées, affecté, en
  tournage, prêt) ; vue Semaine, un jour par colonne. On glisse une carte pour changer son étape ou
  son jour ; clic droit pour modifier, ajouter au conducteur ouvert (la carte garde le lien et
  l'ouvre ensuite) ou supprimer. Droit « Modifier le planning ».
  `GET /api/plans?day=` ou `?from=&to=` (31 jours au plus), `POST/PUT/DELETE /api/plans`.
- Dépêches : les flux RSS ou Atom réglés dans le Core (Newsroom › Dépêches), relus chaque minute
  et gardés sept jours ; FLASH, URGENT et ALERTE repérés au titre. Recherche, filtre par source,
  « Créer un sujet » dans le conducteur ouvert. `GET /api/wires?q=&source=`.

## Éléments, modèles et annuaire

- Éléments d'un sujet : Vidéo, Graphics, Son ou Direct sous le texte crée une place « À fournir »
  (titre et durée prévue modifiables sur place). Un double-clic ouvre son choix : les vidéos (tous,
  extraits, médias), les modèles Graphics de l'émission, les sons ou les sources du Core ; à droite
  l'aperçu, les points d'entrée et de sortie, le lecteur, la fin ; « Ajouter » la remplace. Clic
  droit sur une vidéo à fournir : la réserver chez LiveCut. « ⋯ » ouvre les plugins HTML5.
- Modèles : la trame d'une émission (sujets, présentateurs, éléments), sans jour ni antenne.
  « Enregistrer comme modèle » depuis un conducteur, « Nouveau modèle », puis « Sujets de » à la
  création d'un conducteur pour repartir du modèle (horaires et nom repris).
- Annuaire (rail de gauche) : présentateurs, journalistes, invités, technique, avec leur fonction.
  Les présentateurs sont proposés dans les sujets, « Nom — Fonction » dans les titres des synthés.
  Droits « Ajouter et modifier l'annuaire » et « Supprimer de
  l'annuaire ». `GET /api/people`, `POST/PUT/DELETE /api/people`.

## Préparation, colonnes, historique

- Deux zones l'une sous l'autre, chacune défile seule avec sa barre d'ajout en bas : le conducteur
  (minuté ; Sujet, Pause, Séquence, Média), puis « Préparation » (hors minutage ; en-tête : nombre,
  prévu, réel ; Sujet y ajoute un sujet vide). On glisse un sujet de l'une à l'autre, à une place
  précise (sur une ligne : avant elle ; sur l'en-tête ou le bas de la préparation : à sa fin), ou
  menu du sujet › « Mettre en préparation ». « Ajouter un sujet après » et « Dupliquer » d'un
  sujet en préparation y créent le nouveau sujet.
- La poignée entre les deux zones (préparation : 35 % par défaut, bornée) et celle entre le
  conducteur et le sujet sont celles de Graphics : invisibles au repos, un filet au survol ;
  double clic : la taille par défaut. Les tailles sont gardées par utilisateur dans le navigateur.
- Un nouveau conducteur (sans rien reprendre : page Conducteurs, case d'une émission sans modèle,
  modèle neuf) commence par une séquence « Séquence » (A) et un sujet vide (A01). Dupliquer ou
  partir d'un modèle reprend ses lignes telles quelles.
- Séquence : posée à sa place, son titre s'écrit aussitôt ; double clic sur une séquence pour la
  renommer. Entrée ou un clic ailleurs garde, Échap annule (une séquence qu'on vient de poser
  garde « Séquence »). Annuler retire la séquence posée et son titre d'un coup.
- Retour arrière ou Suppr retire ce qui est choisi, avec la même confirmation que le menu
  (Entrée, Échap) : une ligne du conducteur ou de la préparation (sujet, pause, séquence, média),
  ou un morceau du sujet (un clic hors de ses champs le choisit : vidéo, son, Graphics, direct,
  texte). Rien dans un champ ni sans le droit de le retirer ; ensuite le suivant (sinon le précédent)
  est choisi. Annuler le remet.
- Colonnes au choix (bouton en tête du tableau) : page, éléments (icônes, pâles si à fournir),
  type, présentateur, affecté, prévu, lecture, clips, réel, cumul, heure, heure à tenir.
- En-tête du conducteur, une ligne : liste des conducteurs, logo de l'émission (il ouvre la fiche),
  nom (renommé sur place) avec jour, horaire et régie dessous, minutage (fin, prévu, réel, écart),
  antenne, envoi. Fiche : nom, date (calendrier, ‹ › édition précédente, suivante), horaire,
  régie, présentateurs (plusieurs, « + » : ceux de l'émission puis l'annuaire ; le premier est
  repris par les nouveaux sujets), puis historique, dupliquer, copier les sujets vers…,
  enregistrer comme modèle, supprimer. Au-dessus du tableau : éléments pas prêts, suivre
  l'antenne, taille du texte, Médias, PDF, XML.
  `presenters` (liste) ; l'ancien `presenter` est encore lu.
- PDF : des feuilles A4 à l'italienne, comme elles sortent (l'impression donne les mêmes) ;
  les lignes réparties d'après leur hauteur, jamais coupées, l'en-tête des colonnes sur chaque
  feuille, l'émission sur la première, total, écart et signature sur la dernière, numéro de page.
  Séquences en gris moyen, pauses en gris clair. Réduites à la largeur sur un petit écran.
- Sujet, en-tête : titre, état (Brouillon / À relire / Validé), historique ; type, présentateur
  (parmi ceux du conducteur), affectés ; prévu, tenue, minuté, lecture / clips / réel.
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
  bouton ▶, lecture dans la page avec le son, points d'entrée et de sortie (ciseaux à côté de la
  durée) envoyés à l'appareil (`itemEdStart`, `itemEdDur`) ; la durée du sujet les suit.
- « Modifier » une vidéo (la fenêtre de montage, comme dans Air) et l'aperçu d'un média lisent
  la copie légère que donne le plugin (`proxy` de l'objet ; pour Air, faite en fond pour chaque
  clip enregistré ou importé) : lecture en temps réel avec le son. Pas encore prête, un loader
  et un nouvel essai toutes les 2 s. Un clip d'Air s'y monte comme dans Air, lu chez Air avec la
  session (CORS d'Air, sans requête préalable) : vignettes sur la piste V, forme d'onde déjà
  faite, vumètre, son de la tête de lecture au clic, au glissé et image par image ; touches de
  LiveCut : `K` ou `Espace` lecture / pause, `J` `L` (ou `↓` `↑`) −10 s / +10 s, `←` `→` une
  image (`Maj` : 1 s), `F` `R` plus vite en avant / en arrière, `M` écoute, `I` `O` les points,
  `Maj+I` `Maj+O` (ou `Début` `Fin`) y aller, `⌫` les efface.
- Éléments d'un sujet, tous au même format, remplis ou à fournir : vignette, titre modifiable
  sur place, fichier et provenance, réglages (lecteur et fin, champs du synthé, source), durée,
  état. Un titre ou un point d'entrée changé part en REPLACE.
- Son d'une vidéo (bouton à côté du lecteur) : coupé, il part dans les métadonnées d'Air
  (`<audio>false</audio>`) et se voit dans la fenêtre d'envoi.
- « Direct » : lié à une source reçue par le Core (SDI, 2110, NDI, flux réseau), avec son image
  et « Signal » ou « Pas de signal ».
- Conducteur › Médias : les vidéos (livrées ou manquantes) et les directs, dans l'ordre.
- Le panneau des vidéos montre tout de suite la dernière liste ; à son ouverture les objets des
  appareils sont redemandés (au plus toutes les 15 s), sinon toutes les minutes ; les vignettes se
  chargent quand elles se voient.

## Synthés, export, antenne

- Bouton ▶ d'un synthé : Graphics le joue en grand (entrée, tenue, sortie).

- Synthé Graphics dans un sujet : aperçu rendu par Graphics, champs modifiables sur place
  (texte, case à cocher) ; le crayon rouvre l'élément dans le plugin Graphics.
- Conducteur : exporter en XML (sujets, texte, éléments), suivre l'antenne (le sujet à
  l'antenne reste visible).
- Planning : recherche, filtre par personne, par étape en vue semaine.

## Invités Call

- Avec le plugin Call et le droit « Inviter des invités Call » (`newsroom.call`) : « Call » dans
  les éléments d'un sujet ouvre la fenêtre de l'invitation (nom, e-mail pris dans l'annuaire,
  Direct ou Off, canal Attente ou 1 à 4, 16:9 ou 9:16, heures d'envoi, d'ouverture et de
  fermeture). Les préréglages partent de l'heure d'antenne du sujet et la suivent quand le sujet
  bouge ; une heure saisie reste fixe. Un e-mail déjà parti ne repart que par « Renvoyer » (ou
  vers une autre adresse).
- Le serveur parle à l'API interne de Call (`/api/ext/*`, `X-Strata-App: newsroom`) à l'adresse
  `STRATA_CALL_URL` (par défaut `http://127.0.0.1:8107`) et suit ses événements
  (`/api/ext/events`) : l'état de chaque invitation est montré en direct dans le sujet, l'équipe
  (rôle Invité) et la colonne Éléments du conducteur.
- L'élément est un objet MOS `call:<id>` (mosID du Core, canal = canal Call, métadonnées
  `urn:strata:call` et `urn:strata:newsroom:call`) : il part en régie comme Graphics et Air et
  figure dans le PDF. Le retirer propose de révoquer l'invitation.

## Minutage et lisibilité

- Durée tenue (cadenas du sujet ; par défaut DUPLEX, PLATEAU, ITW — réglage « Types à durée
  tenue ») : la durée prévue compte, pas la mesure. Les synthés et le son d'ambiance ne comptent
  pas dans la durée d'un sujet.
- Conducteur : état de chaque élément, filtre « à fournir », sujet suivant marqué, sous-total par
  partie, écart en vert à ±5 s ; les colonnes les moins utiles se retirent quand la place manque.
- Prompteur : taille du texte réglable, partagée avec le retour plateau.
- Dépêches : lues en gris. Planning : heure de tournage.

