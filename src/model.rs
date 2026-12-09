//! Les conducteurs et leurs sujets, et les changements qu'on leur applique. Rien ici ne touche au
//! disque ni au réseau : [`Doc::apply`] change un conducteur en mémoire et dit ce qui a changé ;
//! le [`crate::hub`] l'enregistre et le diffuse.
use serde::{Deserialize, Serialize};

use crate::mos::proto::{parse_item, Metadata, MosItem};

/// Les états d'un sujet, dans l'ordre de la relecture.
pub const STATUSES: [&str; 3] = ["draft", "review", "ok"];

/// Un conducteur : une édition (JT 13 h du 5 décembre), ses horaires et l'ordre de ses sujets.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Rundown {
    pub id: String,
    pub name: String,
    /// Le jour de l'édition (AAAA-MM-JJ, heure du serveur).
    pub day: String,
    /// Début et fin à l'antenne, en secondes depuis minuit.
    pub start: u32,
    pub end: u32,
    /// Les sujets, dans l'ordre du conducteur.
    pub order: Vec<String>,
    pub created: u64,
    /// Qui l'a créé (nom montré).
    pub by: String,
    pub updated: u64,
    /// Monte à chaque changement du conducteur ou d'un de ses sujets.
    pub rev: u64,
    /// Envoyé aux appareils MOS (le Core, les serveurs vidéo, le prompteur…).
    pub mos: bool,
    /// À l'antenne : le sujet en cours.
    pub air: Option<Air>,
    /// Un modèle (une trame à reprendre, sans jour) : jamais à l'antenne ni aux appareils MOS.
    pub template: bool,
    /// Les présentateurs de l'édition ; le premier est donné aux nouveaux sujets. Un ancien
    /// conducteur n'en avait qu'un (`presenter`) : relu comme une liste d'un.
    #[serde(alias = "presenter", deserialize_with = "one_or_many")]
    pub presenters: Vec<String>,
    /// La régie qui le produit (son nom dans les réglages ; « » : aucune).
    pub room: String,
    /// L'émission dont il est l'édition (son identifiant ; « » : aucune).
    pub show: String,
    /// Envoyé en régie : quand (ms Unix ; 0 : pas envoyé) et par qui. « Renvoyer tout » le remet
    /// à l'heure, et les appareils reçoivent alors le conducteur entier.
    pub sent_at: u64,
    pub sent_by: String,
    /// Les habillages vont aux appareils dans une playlist par page (sinon une seule). Le réglage
    /// de l'émission l'emporte ; gardé pour les conducteurs d'avant et ceux sans émission.
    pub gfx_pages: bool,
}

/// Le sujet à l'antenne et depuis quand (ms Unix, heure du serveur).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Air {
    pub story: String,
    pub since: u64,
}

/// Un sujet, une pause (`brk`), une séquence (`seq`) ou un jingle (`jingle`).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Story {
    pub id: String,
    pub rundown: String,
    pub slug: String,
    /// Le type (CAM, SUJET, DUPLEX…), libre.
    pub kind: String,
    /// Le présentateur : le premier de l'antenne qui présente (tiré de `on_air`).
    pub presenter: String,
    /// La durée prévue (s).
    pub plan: u32,
    /// `draft`, `review` (à relire) ou `ok` (validé).
    pub status: String,
    /// Hors antenne : gardé dans le conducteur sans compter dans le minutage.
    pub float: bool,
    /// Une pause : seul `slug` compte.
    pub brk: bool,
    /// Une séquence : un bandeau qui ouvre une partie (une lettre de page) ; seul `slug` compte,
    /// hors minutage, jamais aux appareils MOS.
    pub seq: bool,
    /// Un jingle : une vidéo ou un son (son seul morceau, un élément MOS), compté dans le minutage
    /// (`plan` : la durée du fichier) et joué comme une vidéo.
    pub jingle: bool,
    /// En préparation : sous l'ordre de passage, ni minuté, ni à l'antenne, ni aux appareils MOS.
    pub prep: bool,
    /// Ceux qui font le sujet, « A, B » (tiré de `crew`).
    pub assignee: String,
    /// À l'antenne : présentateur, chroniqueurs, invités (un invité peut n'être pas dans
    /// l'annuaire).
    pub on_air: Vec<Person>,
    /// L'équipe qui le prépare : journaliste, JRI, monteur…
    pub crew: Vec<Person>,
    /// Durée tenue : le prévu fait foi dans le minutage (interview, duplex). Sans valeur : d'après
    /// le type du sujet (réglage « types à durée tenue »).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hold: Option<bool>,
    pub blocks: Vec<Block>,
    pub updated: u64,
    /// Le dernier à l'avoir changé (nom montré).
    pub by: String,
}

/// Une personne d'un sujet : son nom, son rôle (`presenter`, `columnist`, `guest`,
/// `journalist`, `camera`, `editor`, ou libre) et sa fiche de l'annuaire.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Person {
    pub name: String,
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contact_id: Option<String>,
}

/// Les personnes d'un sujet au plus, par groupe.
const MAX_PEOPLE: usize = 30;

/// Une liste de personnes propre : noms et rôles bornés, sans vide ni doublon.
fn clean_people(list: Vec<Person>) -> Vec<Person> {
    let mut out: Vec<Person> = Vec::new();
    for p in list {
        let name = cut(p.name.trim(), MAX_FIELD);
        if name.is_empty() || out.iter().any(|x| x.name == name) || out.len() >= MAX_PEOPLE {
            continue;
        }
        out.push(Person {
            name,
            role: cut(p.role.trim(), 60),
            contact_id: p
                .contact_id
                .map(|c| cut(c.trim(), 80))
                .filter(|c| !c.is_empty()),
        });
    }
    out
}

impl Story {
    /// Un sujet d'avant (`presenter`, `assignee` seuls) relu avec ses groupes, puis
    /// `presenter` et `assignee` tirés des groupes.
    pub fn migrate_people(&mut self) {
        if self.on_air.is_empty() && !self.presenter.trim().is_empty() {
            self.on_air = vec![Person {
                name: cut(self.presenter.trim(), MAX_FIELD),
                role: "presenter".into(),
                contact_id: None,
            }];
        }
        if self.crew.is_empty() && !self.assignee.trim().is_empty() {
            self.crew = clean_people(
                self.assignee
                    .split(',')
                    .map(|n| Person {
                        name: n.trim().to_string(),
                        role: "journalist".into(),
                        contact_id: None,
                    })
                    .collect(),
            );
        }
        self.derive_people();
    }

    /// `presenter` et `assignee`, gardés pour ce qui les lit encore (grille, prompteur, export).
    fn derive_people(&mut self) {
        self.presenter = self
            .on_air
            .iter()
            .find(|p| p.role == "presenter")
            .map(|p| p.name.clone())
            .unwrap_or_default();
        self.assignee = self
            .crew
            .iter()
            .map(|p| p.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
    }

    /// Compté dans le minutage et à l'antenne : ni pause, ni séquence, ni hors minutage, ni en
    /// préparation.
    pub fn timed(&self) -> bool {
        !self.brk && !self.seq && !self.float && !self.prep
    }

    /// Une ligne qui n'est qu'un bandeau (pause, séquence) : ni texte ni élément.
    pub fn bare(&self) -> bool {
        self.brk || self.seq
    }

    /// Un jingle : sa durée prévue est celle de son fichier.
    fn sync_jingle(&mut self) {
        if !self.jingle {
            return;
        }
        if let Some(m) = self.blocks.iter().find_map(|b| b.mos.as_ref()) {
            let len = if m.ed_dur > 0 { m.ed_dur } else { m.dur };
            let tb = u64::from(m.tb.max(1));
            self.plan = u32::try_from((len + tb / 2) / tb)
                .unwrap_or(u32::MAX)
                .min(24 * 3600);
            if self.slug.trim().is_empty() {
                self.slug = cut(m.slug.trim(), MAX_SLUG);
            }
        }
    }
}

/// Un morceau d'un sujet : la consigne (caméra, plateau) et le texte lu, ou un élément MOS (ce
/// qu'un appareil joue : un habillage, une vidéo…), dont l'`itemID` est l'identifiant du morceau.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Block {
    pub id: String,
    /// `text` (texte lu, avec sa consigne) ou `mos` (un élément d'un appareil).
    pub kind: String,
    pub cam: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mos: Option<MosItem>,
}

/// Les champs d'un sujet qu'on change ; ceux qui manquent restent.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StoryFields {
    pub slug: Option<String>,
    pub kind: Option<String>,
    pub presenter: Option<String>,
    pub plan: Option<u32>,
    pub status: Option<String>,
    pub float: Option<bool>,
    pub prep: Option<bool>,
    pub assignee: Option<String>,
    pub hold: Option<bool>,
    pub on_air: Option<Vec<Person>>,
    pub crew: Option<Vec<Person>>,
}

/// Un changement demandé par quelqu'un.
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Op {
    /// Un sujet (ou une pause) après `after`, ou à la fin.
    #[serde(rename_all = "camelCase")]
    AddStory {
        #[serde(default)]
        after: Option<String>,
        #[serde(default)]
        brk: bool,
        /// Une séquence (comme une pause : seul le titre compte).
        #[serde(default)]
        seq: bool,
        #[serde(default)]
        slug: String,
        #[serde(default)]
        kind: String,
        #[serde(default)]
        presenter: String,
        #[serde(default)]
        plan: u32,
        /// Le premier texte (une dépêche reprise, par exemple).
        #[serde(default)]
        text: String,
        #[serde(default)]
        on_air: Vec<Person>,
        #[serde(default)]
        crew: Vec<Person>,
        /// En préparation (un sujet ajouté dans cette section ; pas une pause).
        #[serde(default)]
        prep: bool,
    },
    /// Un jingle (l'`<item>` d'une vidéo ou d'un son) après `after`, ou à la fin.
    AddJingle {
        #[serde(default)]
        after: Option<String>,
        xml: String,
        /// `VIDEO` ou `AUDIO`.
        kind: String,
        /// Son lecteur (vide : celui de l'objet, sinon le premier de la régie).
        #[serde(default)]
        channel: String,
        /// Sa fin dans Air (vide : NEXT).
        #[serde(default)]
        end: String,
    },
    PatchStory {
        id: String,
        fields: StoryFields,
    },
    DeleteStory {
        id: String,
    },
    /// Placé avant `before`, ou à la fin.
    MoveStory {
        id: String,
        #[serde(default)]
        before: Option<String>,
    },
    AddBlock {
        story: String,
        #[serde(default)]
        after: Option<String>,
        #[serde(default)]
        cam: String,
        #[serde(default)]
        text: String,
    },
    SetBlock {
        story: String,
        block: String,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        cam: Option<String>,
    },
    DeleteBlock {
        story: String,
        block: String,
    },
    /// Un morceau retiré, remis tel quel (même identifiant) avant `before`, ou à la fin.
    RestoreBlock {
        story: String,
        block: Block,
        #[serde(default)]
        before: Option<String>,
    },
    /// Un sujet retiré, remis tel quel avant `before`, ou à la fin.
    RestoreStory {
        story: Story,
        #[serde(default)]
        before: Option<String>,
    },
    MoveBlock {
        story: String,
        block: String,
        #[serde(default)]
        before: Option<String>,
    },
    /// Un élément MOS (le `<item>` qu'un plugin HTML5 envoie, ou celui d'un objet) après `after`,
    /// ou à la fin.
    AddMos {
        story: String,
        #[serde(default)]
        after: Option<String>,
        xml: String,
        /// Son genre quand on le connaît (`VIDEO`…) : l'`<item>` ne le dit pas.
        #[serde(default)]
        kind: String,
    },
    /// Un élément à fournir (vidéo, synthé, direct, son), sans appareil : à remplacer ensuite par le
    /// vrai (`replaceMos`).
    AddElement {
        story: String,
        #[serde(default)]
        after: Option<String>,
        kind: String,
        #[serde(default)]
        slug: String,
        #[serde(default)]
        secs: u32,
        /// Un direct : la source du Core qui le porte.
        #[serde(default)]
        source: String,
        /// Le canal qui le jouera (un lecteur vidéo), gardé quand le vrai le remplace.
        #[serde(default)]
        channel: String,
        /// La fin d'une vidéo dans Air (`NEXT`, `LOOP`, `CUE`, `STOP`, `HOLD`), gardée aussi.
        #[serde(default)]
        end: String,
        /// Une vidéo lue avec son son (sans valeur : avec).
        #[serde(default)]
        audio: Option<bool>,
    },
    /// Le titre et la durée d'un élément à fournir.
    SetElement {
        story: String,
        block: String,
        #[serde(default)]
        slug: String,
        #[serde(default)]
        secs: u32,
        #[serde(default)]
        source: String,
        #[serde(default)]
        channel: String,
        #[serde(default)]
        end: String,
        /// Avec son son (sans valeur : inchangé).
        #[serde(default)]
        audio: Option<bool>,
    },
    /// Les points d'entrée et de durée d'un élément (à sa base de temps ; 0 : l'objet entier).
    TrimMos {
        story: String,
        block: String,
        #[serde(default, rename = "edStart")]
        ed_start: u64,
        #[serde(default, rename = "edDur")]
        ed_dur: u64,
    },
    /// Un élément MOS changé (rouvert dans son plugin) : il garde sa place et son identifiant.
    ReplaceMos {
        story: String,
        block: String,
        xml: String,
        #[serde(default)]
        kind: String,
    },
    PatchRundown {
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        day: Option<String>,
        #[serde(default)]
        start: Option<u32>,
        #[serde(default)]
        end: Option<u32>,
        #[serde(default)]
        mos: Option<bool>,
        /// Les présentateurs (`presenter`, d'avant : un seul).
        #[serde(default, alias = "presenter", deserialize_with = "opt_one_or_many")]
        presenters: Option<Vec<String>>,
        #[serde(default)]
        room: Option<String>,
        #[serde(default)]
        show: Option<String>,
    },
    /// Envoyé en régie (cette régie, si elle est dite), ou renvoyé en entier. `gfxPages` : une
    /// playlist Graphics par page (sinon une seule).
    #[serde(rename_all = "camelCase")]
    SendRoom {
        #[serde(default)]
        room: Option<String>,
        #[serde(default)]
        gfx_pages: Option<bool>,
    },
    /// L'antenne commence au premier sujet compté.
    AirStart,
    /// Le sujet compté suivant passe à l'antenne.
    AirNext,
    /// Ce sujet passe à l'antenne.
    AirSet {
        story: String,
    },
    /// Fin d'antenne.
    AirStop,
}

/// Ce dont un changement a besoin, pour vérifier les droits.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Need {
    /// Écrire dans un sujet.
    Write,
    /// Construire le conducteur : sujets ajoutés, retirés, déplacés, horaires.
    Rundown,
    /// Valider un sujet.
    Validate,
    /// Piloter l'antenne.
    Air,
}

impl Op {
    pub fn need(&self) -> Need {
        match self {
            Op::AddStory { .. }
            | Op::AddJingle { .. }
            | Op::DeleteStory { .. }
            | Op::RestoreStory { .. }
            | Op::MoveStory { .. }
            | Op::PatchRundown { .. }
            | Op::SendRoom { .. } => Need::Rundown,
            Op::PatchStory { fields, .. } if fields.status.as_deref() == Some("ok") => {
                Need::Validate
            }
            Op::PatchStory { fields, .. } if fields.prep.is_some() => Need::Rundown,
            Op::AirStart | Op::AirNext | Op::AirSet { .. } | Op::AirStop => Need::Air,
            _ => Need::Write,
        }
    }

    /// Le texte d'un morceau qu'il change (pour le verrou de celui qui y écrit).
    pub fn block(&self) -> Option<(&str, &str)> {
        match self {
            Op::SetBlock { story, block, .. }
            | Op::DeleteBlock { story, block }
            | Op::ReplaceMos { story, block, .. }
            | Op::TrimMos { story, block, .. }
            | Op::SetElement { story, block, .. } => Some((story, block)),
            _ => None,
        }
    }
}

/// Ce qu'un changement a touché : à enregistrer et à dire aux autres.
#[derive(Debug, Default, PartialEq)]
pub struct Change {
    /// Le conducteur lui-même (horaires, ordre).
    pub rundown: bool,
    /// Les sujets changés ou créés.
    pub stories: Vec<String>,
    /// Les sujets retirés.
    pub removed: Vec<String>,
    /// L'identifiant créé (sujet ou morceau).
    pub created: Option<String>,
}

/// Les bornes d'un texte : un conducteur reste lisible et léger.
const MAX_SLUG: usize = 200;
/// Les éléments à fournir.
const ELEMENTS: [&str; 4] = ["VIDEO", "CG", "LIVE", "AUDIO"];
const MAX_FIELD: usize = 120;
const MAX_TEXT: usize = 100_000;
const MAX_BLOCKS: usize = 400;
pub const MAX_STORIES: usize = 1000;

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Les présentateurs d'un conducteur au plus.
pub const MAX_PRESENTERS: usize = 20;

/// Une liste de noms propre : sans vide ni doublon, bornée.
pub fn clean_names(list: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in list {
        let n = cut(n.trim(), MAX_FIELD);
        if !n.is_empty() && !out.contains(&n) && out.len() < MAX_PRESENTERS {
            out.push(n);
        }
    }
    out
}

/// Un nom seul (« Ada », « » : personne) ou une liste de noms.
#[derive(Deserialize)]
#[serde(untagged)]
enum OneOrMany {
    One(String),
    Many(Vec<String>),
    Nothing(()),
}

impl OneOrMany {
    fn names(self) -> Vec<String> {
        match self {
            OneOrMany::One(s) => clean_names(&[s]),
            OneOrMany::Many(l) => clean_names(&l),
            OneOrMany::Nothing(()) => Vec::new(),
        }
    }
}

pub fn one_or_many<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    Ok(OneOrMany::deserialize(d)?.names())
}

fn opt_one_or_many<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<String>>, D::Error> {
    Ok(match OneOrMany::deserialize(d)? {
        OneOrMany::Nothing(()) => None,
        v => Some(v.names()),
    })
}

/// Un conducteur chargé : lui et ses sujets.
#[derive(Debug, Clone, Default)]
pub struct Doc {
    pub rundown: Rundown,
    pub stories: Vec<Story>,
}

/// Un identifiant court, unique sur ce serveur.
pub fn new_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let t = crate::now_ms();
    // Un peu d'aléa du processus : deux redémarrages dans la même milliseconde restent distincts.
    let pid = std::process::id();
    format!("{prefix}{t:x}{:04x}", (n ^ pid.rotate_left(7)) & 0xffff)
}

pub fn valid_day(d: &str) -> bool {
    let b = d.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

impl Doc {
    pub fn story(&self, id: &str) -> Option<&Story> {
        self.stories.iter().find(|s| s.id == id)
    }

    fn story_mut(&mut self, id: &str) -> Result<&mut Story, String> {
        self.stories
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| "this story no longer exists".to_string())
    }

    /// Les sujets comptés à l'antenne (ni pauses ni hors antenne), dans l'ordre.
    /// Les sujets pas encore validés (ni pauses, ni en préparation) : tant qu'il y en a, le
    /// conducteur ne part pas en régie.
    pub fn unvalidated(&self) -> usize {
        self.ordered()
            .into_iter()
            .filter(|s| !s.bare() && !s.jingle && !s.prep && s.status != "ok")
            .count()
    }

    pub fn on_air(&self) -> Vec<String> {
        self.ordered()
            .into_iter()
            .filter(|s| s.timed())
            .map(|s| s.id.clone())
            .collect()
    }

    /// Les sujets dans l'ordre du conducteur (ceux que l'ordre oublierait, à la fin).
    pub fn ordered(&self) -> Vec<&Story> {
        let mut out: Vec<&Story> = self
            .rundown
            .order
            .iter()
            .filter_map(|id| self.story(id))
            .collect();
        for s in &self.stories {
            if !self.rundown.order.contains(&s.id) {
                out.push(s);
            }
        }
        out
    }

    fn place(&mut self, id: &str, before: Option<&str>) {
        self.rundown.order.retain(|x| x != id);
        let at = before
            .and_then(|b| self.rundown.order.iter().position(|x| x == b))
            .unwrap_or(self.rundown.order.len());
        self.rundown.order.insert(at, id.to_string());
    }

    /// Une nouvelle ligne après `after` (avant celle qui la suit), ou à la fin.
    fn insert_after(&mut self, s: Story, after: Option<&str>) -> String {
        let id = s.id.clone();
        let before = after.and_then(|a| {
            let o = &self.rundown.order;
            o.iter()
                .position(|x| x == a)
                .and_then(|i| o.get(i + 1))
                .cloned()
        });
        self.stories.push(s);
        self.place(&id, before.as_deref());
        id
    }

    /// Applique un changement fait par `by` (nom montré).
    pub fn apply(&mut self, op: Op, by: &str) -> Result<Change, String> {
        let now = crate::now_ms();
        let mut ch = Change::default();
        let touch = |s: &mut Story| {
            s.updated = now;
            s.by = by.to_string();
        };
        match op {
            Op::AddStory {
                after,
                brk,
                seq,
                slug,
                kind,
                presenter,
                plan,
                text,
                on_air,
                crew,
                prep,
            } => {
                if self.stories.len() >= MAX_STORIES {
                    return Err("too many stories in this rundown".into());
                }
                let id = new_id("s");
                let seq = seq && !brk;
                let mut s = Story {
                    id: id.clone(),
                    rundown: self.rundown.id.clone(),
                    slug: cut(slug.trim(), MAX_SLUG),
                    kind: cut(kind.trim(), MAX_FIELD),
                    presenter: cut(
                        if presenter.trim().is_empty() {
                            self.rundown.presenters.first().map_or("", |p| p.as_str())
                        } else {
                            presenter.trim()
                        },
                        MAX_FIELD,
                    ),
                    plan: plan.min(24 * 3600),
                    status: "draft".into(),
                    brk,
                    seq,
                    prep: prep && !brk && !seq,
                    ..Story::default()
                };
                s.on_air = clean_people(on_air);
                s.crew = clean_people(crew);
                if s.on_air.is_empty() && !s.presenter.is_empty() {
                    s.on_air.push(Person {
                        name: s.presenter.clone(),
                        role: "presenter".into(),
                        contact_id: None,
                    });
                }
                s.derive_people();
                if s.bare() {
                    s.kind.clear();
                    s.presenter.clear();
                    s.on_air.clear();
                    s.crew.clear();
                    s.assignee.clear();
                    s.plan = 0;
                } else {
                    s.blocks.push(Block {
                        id: new_id("b"),
                        kind: "text".into(),
                        text: cut(&text, MAX_TEXT),
                        ..Block::default()
                    });
                }
                touch(&mut s);
                self.insert_after(s, after.as_deref());
                ch.rundown = true;
                ch.stories.push(id.clone());
                ch.created = Some(id);
            }
            Op::AddJingle {
                after,
                xml,
                kind,
                channel,
                end,
            } => {
                if self.stories.len() >= MAX_STORIES {
                    return Err("too many stories in this rundown".into());
                }
                let kind = kind.trim().to_ascii_uppercase();
                if kind != "VIDEO" && kind != "AUDIO" {
                    return Err("a media item is a video or a sound".into());
                }
                let mut item = parse_item(&cut(&xml, MAX_TEXT))?;
                item.kind = kind;
                item.status.clear();
                if !channel.trim().is_empty() {
                    item.channel = cut(channel.trim(), 120);
                }
                let end = if end.trim().is_empty() && air_end(&item).is_empty() {
                    "NEXT"
                } else {
                    end.as_str()
                };
                set_air(&mut item, end, None);
                let id = new_id("s");
                let mut s = Story {
                    id: id.clone(),
                    rundown: self.rundown.id.clone(),
                    slug: cut(item.slug.trim(), MAX_SLUG),
                    status: "ok".into(),
                    jingle: true,
                    blocks: vec![Block {
                        id: new_id("b"),
                        kind: "mos".into(),
                        mos: Some(item),
                        ..Block::default()
                    }],
                    ..Story::default()
                };
                s.sync_jingle();
                touch(&mut s);
                self.insert_after(s, after.as_deref());
                ch.rundown = true;
                ch.stories.push(id.clone());
                ch.created = Some(id);
            }
            Op::PatchStory { id, fields } => {
                let s = self.story_mut(&id)?;
                if let Some(v) = fields.slug {
                    s.slug = cut(v.trim(), MAX_SLUG);
                }
                if let Some(v) = fields.kind {
                    s.kind = cut(v.trim(), MAX_FIELD);
                }
                // D'avant : un présentateur seul, à la tête de l'antenne.
                if let Some(v) = fields.presenter {
                    let v = cut(v.trim(), MAX_FIELD);
                    s.on_air.retain(|p| p.role != "presenter" && p.name != v);
                    if !v.is_empty() {
                        s.on_air.insert(
                            0,
                            Person {
                                name: v,
                                role: "presenter".into(),
                                contact_id: None,
                            },
                        );
                    }
                }
                // D'avant : les noms de l'équipe, « A, B » (chacun garde son rôle).
                if let Some(v) = fields.assignee {
                    let old = std::mem::take(&mut s.crew);
                    s.crew = clean_people(
                        v.split(',')
                            .map(|n| {
                                let n = n.trim();
                                old.iter().find(|p| p.name == n).cloned().unwrap_or(Person {
                                    name: n.to_string(),
                                    role: "journalist".into(),
                                    contact_id: None,
                                })
                            })
                            .collect(),
                    );
                }
                if let Some(v) = fields.on_air {
                    s.on_air = clean_people(v);
                }
                if let Some(v) = fields.crew {
                    s.crew = clean_people(v);
                }
                if !s.bare() {
                    s.derive_people();
                }
                if let Some(v) = fields.plan.filter(|_| !s.jingle) {
                    s.plan = v.min(24 * 3600);
                }
                if let Some(v) = fields.status {
                    if !STATUSES.contains(&v.as_str()) {
                        return Err(format!("unknown status: {v}"));
                    }
                    s.status = v;
                }
                if let Some(v) = fields.float {
                    s.float = v;
                }
                if let Some(v) = fields.prep {
                    s.prep = v && !s.bare() && !s.jingle;
                }
                if let Some(v) = fields.hold {
                    s.hold = Some(v);
                }
                touch(s);
                ch.stories.push(id);
            }
            Op::DeleteStory { id } => {
                // Le sujet à l'antenne retiré : le suivant y passe.
                if self.rundown.air.as_ref().is_some_and(|a| a.story == id) {
                    let live = self.on_air();
                    let next = live
                        .iter()
                        .position(|x| *x == id)
                        .and_then(|i| live.get(i + 1))
                        .cloned();
                    self.rundown.air = next.map(|story| Air { story, since: now });
                }
                let n = self.stories.len();
                self.stories.retain(|s| s.id != id);
                if self.stories.len() == n {
                    return Err("this story no longer exists".into());
                }
                self.rundown.order.retain(|x| *x != id);
                ch.rundown = true;
                ch.removed.push(id);
            }
            Op::MoveStory { id, before } => {
                self.story_mut(&id)?;
                if before.as_deref() == Some(id.as_str()) {
                    return Ok(ch);
                }
                self.place(&id, before.as_deref());
                ch.rundown = true;
            }
            Op::AddBlock {
                story,
                after,
                cam,
                text,
            } => {
                let s = self.story_mut(&story)?;
                if s.bare() || s.jingle {
                    return Err("a break has no text".into());
                }
                if s.blocks.len() >= MAX_BLOCKS {
                    return Err("too many blocks in this story".into());
                }
                let b = Block {
                    id: new_id("b"),
                    kind: "text".into(),
                    cam: cut(&cam, MAX_FIELD),
                    text: cut(&text, MAX_TEXT),
                    mos: None,
                };
                let at = after
                    .and_then(|a| s.blocks.iter().position(|x| x.id == a))
                    .map(|i| i + 1)
                    .unwrap_or(s.blocks.len());
                ch.created = Some(b.id.clone());
                s.blocks.insert(at, b);
                touch(s);
                ch.stories.push(story);
            }
            Op::SetBlock {
                story,
                block,
                text,
                cam,
            } => {
                let s = self.story_mut(&story)?;
                let b = s
                    .blocks
                    .iter_mut()
                    .find(|b| b.id == block)
                    .ok_or("this block no longer exists")?;
                if let Some(t) = text {
                    b.text = cut(&t, MAX_TEXT);
                }
                if let Some(c) = cam {
                    b.cam = cut(&c, MAX_FIELD);
                }
                touch(s);
                ch.stories.push(story);
            }
            Op::DeleteBlock { story, block } => {
                let s = self.story_mut(&story)?;
                if s.jingle {
                    return Err("a media item keeps its file".into());
                }
                let n = s.blocks.len();
                s.blocks.retain(|b| b.id != block);
                if s.blocks.len() == n {
                    return Err("this block no longer exists".into());
                }
                touch(s);
                ch.stories.push(story);
            }
            Op::RestoreBlock {
                story,
                mut block,
                before,
            } => {
                let s = self.story_mut(&story)?;
                if s.bare() || s.jingle {
                    return Err("a break has no text".into());
                }
                if s.blocks.len() >= MAX_BLOCKS {
                    return Err("too many blocks in this story".into());
                }
                if block.id.trim().is_empty() || s.blocks.iter().any(|b| b.id == block.id) {
                    return Err("this block is already there".into());
                }
                if block.kind == "mos" {
                    if block.mos.is_none() {
                        return Err("this item is empty".into());
                    }
                } else {
                    block.kind = "text".into();
                    block.mos = None;
                }
                block.cam = cut(&block.cam, MAX_FIELD);
                block.text = cut(&block.text, MAX_TEXT);
                let at = before
                    .and_then(|x| s.blocks.iter().position(|b| b.id == x))
                    .unwrap_or(s.blocks.len());
                s.blocks.insert(at, block);
                touch(s);
                ch.stories.push(story);
            }
            Op::RestoreStory { mut story, before } => {
                if self.stories.len() >= MAX_STORIES {
                    return Err("too many stories in this rundown".into());
                }
                if story.id.trim().is_empty() || self.story(&story.id).is_some() {
                    return Err("this story is already there".into());
                }
                if story.blocks.len() > MAX_BLOCKS {
                    return Err("too many blocks in this story".into());
                }
                story.rundown = self.rundown.id.clone();
                story.slug = cut(story.slug.trim(), MAX_SLUG);
                if !STATUSES.contains(&story.status.as_str()) {
                    story.status = "draft".into();
                }
                story.on_air = clean_people(std::mem::take(&mut story.on_air));
                story.crew = clean_people(std::mem::take(&mut story.crew));
                story.migrate_people();
                story.seq = story.seq && !story.brk;
                story.jingle = story.jingle && !story.bare();
                if story.bare() || story.jingle {
                    story.prep = false;
                }
                if story.bare() {
                    story.blocks.clear();
                }
                story.sync_jingle();
                touch(&mut story);
                let id = story.id.clone();
                self.stories.push(story);
                self.place(&id, before.as_deref());
                ch.rundown = true;
                ch.stories.push(id);
            }
            Op::MoveBlock {
                story,
                block,
                before,
            } => {
                let s = self.story_mut(&story)?;
                let i = s
                    .blocks
                    .iter()
                    .position(|b| b.id == block)
                    .ok_or("this block no longer exists")?;
                let b = s.blocks.remove(i);
                let at = before
                    .and_then(|x| s.blocks.iter().position(|b| b.id == x))
                    .unwrap_or(s.blocks.len());
                s.blocks.insert(at, b);
                touch(s);
                ch.stories.push(story);
            }
            Op::AddMos {
                story,
                after,
                xml,
                kind,
            } => {
                let mut item = parse_item(&cut(&xml, MAX_TEXT))?;
                set_kind(&mut item, &kind);
                let s = self.story_mut(&story)?;
                if s.bare() || s.jingle {
                    return Err("a break has no items".into());
                }
                if s.blocks.len() >= MAX_BLOCKS {
                    return Err("too many blocks in this story".into());
                }
                let b = Block {
                    id: new_id("b"),
                    kind: "mos".into(),
                    mos: Some(item),
                    ..Block::default()
                };
                let at = after
                    .and_then(|a| s.blocks.iter().position(|x| x.id == a))
                    .map(|i| i + 1)
                    .unwrap_or(s.blocks.len());
                ch.created = Some(b.id.clone());
                s.blocks.insert(at, b);
                touch(s);
                ch.stories.push(story);
            }
            Op::AddElement {
                story,
                after,
                kind,
                slug,
                secs,
                source,
                channel,
                end,
                audio,
            } => {
                if !ELEMENTS.contains(&kind.as_str()) {
                    return Err("unknown element".into());
                }
                let s = self.story_mut(&story)?;
                if s.bare() || s.jingle {
                    return Err("a break has no items".into());
                }
                if s.blocks.len() >= MAX_BLOCKS {
                    return Err("too many blocks in this story".into());
                }
                let mut b = Block {
                    id: new_id("b"),
                    kind: "mos".into(),
                    mos: Some(MosItem {
                        slug: cut(slug.trim(), MAX_SLUG),
                        obj_id: new_id("x"),
                        dur: u64::from(secs.min(24 * 3600)),
                        tb: 1,
                        source: if kind == "LIVE" {
                            cut(source.trim(), 200)
                        } else {
                            String::new()
                        },
                        channel: cut(channel.trim(), 120),
                        kind,
                        ..MosItem::default()
                    }),
                    ..Block::default()
                };
                if let Some(m) = b.mos.as_mut() {
                    set_air(m, &end, audio);
                }
                let at = after
                    .and_then(|a| s.blocks.iter().position(|x| x.id == a))
                    .map(|i| i + 1)
                    .unwrap_or(s.blocks.len());
                ch.created = Some(b.id.clone());
                s.blocks.insert(at, b);
                touch(s);
                ch.stories.push(story);
            }
            Op::SetElement {
                story,
                block,
                slug,
                secs,
                source,
                channel,
                end,
                audio,
            } => {
                let s = self.story_mut(&story)?;
                let m = s
                    .blocks
                    .iter_mut()
                    .find(|b| b.id == block)
                    .and_then(|b| b.mos.as_mut())
                    .filter(|m| m.mos_id.is_empty())
                    .ok_or("this element no longer exists")?;
                m.slug = cut(slug.trim(), MAX_SLUG);
                m.dur = u64::from(secs.min(24 * 3600));
                m.tb = 1;
                m.source = if m.kind == "LIVE" {
                    cut(source.trim(), 200)
                } else {
                    String::new()
                };
                m.channel = cut(channel.trim(), 120);
                set_air(m, &end, audio);
                touch(s);
                ch.stories.push(story);
            }
            Op::TrimMos {
                story,
                block,
                ed_start,
                ed_dur,
            } => {
                let s = self.story_mut(&story)?;
                let m = s
                    .blocks
                    .iter_mut()
                    .find(|b| b.id == block)
                    .and_then(|b| b.mos.as_mut())
                    .filter(|m| !m.mos_id.is_empty())
                    .ok_or("this item no longer exists")?;
                // Dans l'objet (quand sa durée est connue) ; rien de choisi : l'objet entier.
                let (mut a, mut d) = (ed_start, ed_dur);
                if m.dur > 0 {
                    a = a.min(m.dur);
                    d = d.min(m.dur - a);
                }
                if d == 0 || (a == 0 && d == m.dur) {
                    (a, d) = (0, 0);
                }
                m.ed_start = a;
                m.ed_dur = d;
                s.sync_jingle();
                touch(s);
                ch.stories.push(story);
            }
            Op::ReplaceMos {
                story,
                block,
                xml,
                kind,
            } => {
                let mut item = parse_item(&cut(&xml, MAX_TEXT))?;
                set_kind(&mut item, &kind);
                let s = self.story_mut(&story)?;
                let b = s
                    .blocks
                    .iter_mut()
                    .find(|b| b.id == block && b.kind == "mos")
                    .ok_or("this item no longer exists")?;
                // Sans canal, il garde celui qui lui était donné (le lecteur d'une vidéo à fournir) ;
                // un invité Call sans canal est en attente.
                if item.channel.is_empty() && !item.obj_id.starts_with("call:") {
                    item.channel = b
                        .mos
                        .as_ref()
                        .map(|m| m.channel.clone())
                        .unwrap_or_default();
                }
                // Le même objet du même appareil (titre, points, champs changés) garde son état
                // jusqu'à ce que l'appareil en dise un autre.
                if let Some(old) = b.mos.as_ref().filter(|o| {
                    item.status.is_empty()
                        && !o.mos_id.is_empty()
                        && o.mos_id == item.mos_id
                        && o.obj_id == item.obj_id
                }) {
                    item.status = old.status.clone();
                }
                // Son genre aussi (une vidéo à fournir reste une vidéo).
                if item.kind.is_empty() {
                    item.kind = b.mos.as_ref().map(|m| m.kind.clone()).unwrap_or_default();
                }
                // De même pour sa fin dans Air.
                if !item.metadata.iter().any(|m| m.schema == AIR_SCHEMA) {
                    if let Some(old) = b
                        .mos
                        .as_ref()
                        .and_then(|m| m.metadata.iter().find(|x| x.schema == AIR_SCHEMA))
                    {
                        item.metadata.push(old.clone());
                    }
                }
                b.mos = Some(item);
                s.sync_jingle();
                touch(s);
                ch.stories.push(story);
            }
            Op::PatchRundown {
                name,
                day,
                start,
                end,
                mos,
                presenters,
                room,
                show,
            } => {
                let r = &mut self.rundown;
                if let Some(v) = show {
                    r.show = cut(v.trim(), 80);
                }
                if let Some(v) = room {
                    r.room = cut(v.trim(), 60);
                }
                if let Some(v) = presenters {
                    r.presenters = clean_names(&v);
                }
                if let Some(v) = name {
                    let v = cut(v.trim(), MAX_FIELD);
                    if v.is_empty() {
                        return Err("a rundown needs a name".into());
                    }
                    r.name = v;
                }
                if let Some(v) = day.filter(|_| !r.template) {
                    if !valid_day(&v) {
                        return Err("the day is AAAA-MM-DD".into());
                    }
                    r.day = v;
                }
                if let Some(v) = start {
                    r.start = v.min(86399);
                }
                if let Some(v) = end {
                    r.end = v.min(2 * 86400);
                }
                if let Some(v) = mos {
                    let v = v && !r.template;
                    if v && !r.mos {
                        r.sent_at = now;
                        r.sent_by = by.to_string();
                    }
                    if !v {
                        r.sent_at = 0;
                        r.sent_by.clear();
                    }
                    r.mos = v;
                }
                ch.rundown = true;
            }
            Op::SendRoom { room, gfx_pages } => {
                if self.rundown.template {
                    return Err("a template does not go to a control room".into());
                }
                let waiting = self.unvalidated();
                if waiting > 0 {
                    return Err(format!(
                        "{waiting} stories are not validated: every story must be validated before sending"
                    ));
                }
                let r = &mut self.rundown;
                if let Some(v) = gfx_pages {
                    r.gfx_pages = v;
                }
                if let Some(v) = room {
                    r.room = cut(v.trim(), 60);
                }
                r.mos = true;
                r.sent_at = now;
                r.sent_by = by.to_string();
                ch.rundown = true;
            }
            Op::AirStart | Op::AirNext | Op::AirSet { .. } if self.rundown.template => {
                return Err("a template does not go on air".into());
            }
            Op::AirStart => {
                let first = self
                    .on_air()
                    .into_iter()
                    .next()
                    .ok_or("no story to put on air")?;
                self.rundown.air = Some(Air {
                    story: first,
                    since: now,
                });
                ch.rundown = true;
            }
            Op::AirNext => {
                let live = self.on_air();
                let cur = self.rundown.air.as_ref().ok_or("not on air")?;
                let next = live
                    .iter()
                    .position(|x| *x == cur.story)
                    .map_or(live.first(), |i| live.get(i + 1))
                    .cloned()
                    .ok_or("this is the last story")?;
                self.rundown.air = Some(Air {
                    story: next,
                    since: now,
                });
                ch.rundown = true;
            }
            Op::AirSet { story } => {
                if self.story_mut(&story)?.bare() {
                    return Err("a break does not go on air".into());
                }
                self.rundown.air = Some(Air { story, since: now });
                ch.rundown = true;
            }
            Op::AirStop => {
                self.rundown.air = None;
                ch.rundown = true;
            }
        }
        self.rundown.updated = now;
        self.rundown.rev += 1;
        Ok(ch)
    }
}

/// Les métadonnées MOS d'Air (la fin d'une vidéo : `<end>CUE</end>`).
/// Le genre d'un élément venu d'un appareil, s'il est connu (sinon : d'après son objet).
fn set_kind(m: &mut MosItem, kind: &str) {
    let k = kind.trim();
    if ELEMENTS.contains(&k) {
        m.kind = k.to_string();
    } else if m.obj_id.starts_with("air:") || m.obj_id.starts_with("livecut:") {
        m.kind = "VIDEO".into();
    }
}

pub const AIR_SCHEMA: &str = "urn:strata:air";

/// Les fins d'un élément dans Air.
pub const AIR_ENDS: [&str; 5] = ["NEXT", "LOOP", "CUE", "STOP", "HOLD"];

/// Le texte d'une balise des métadonnées d'Air d'un élément (vide : aucune).
fn air_tag(m: &MosItem, tag: &str) -> String {
    m.metadata
        .iter()
        .find(|x| x.schema == AIR_SCHEMA)
        .and_then(|x| {
            let a = x.payload.find(&format!("<{tag}>"))? + tag.len() + 2;
            let b = x.payload[a..].find(&format!("</{tag}>"))? + a;
            Some(x.payload[a..b].trim().to_string())
        })
        .unwrap_or_default()
}

/// La fin dans Air d'un élément (`<end>CUE</end>` ; vide : aucune).
pub fn air_end(m: &MosItem) -> String {
    air_tag(m, "end").to_ascii_uppercase()
}

/// Une vidéo lue avec son son (`<audio>false</audio>` : sans).
pub fn air_audio(m: &MosItem) -> bool {
    !air_tag(m, "audio").eq_ignore_ascii_case("false")
}

/// La fin d'une vidéo ou d'un son dans Air (vide ou inconnue : gardée) et son son (sans valeur :
/// gardé), dans les métadonnées d'Air (`<end>CUE</end><audio>false</audio>`).
fn set_air(m: &mut MosItem, end: &str, audio: Option<bool>) {
    if m.kind != "VIDEO" && m.kind != "AUDIO" {
        return;
    }
    let end = end.trim().to_ascii_uppercase();
    let end = if AIR_ENDS.contains(&end.as_str()) {
        end
    } else {
        air_end(m)
    };
    let audio = audio.unwrap_or_else(|| air_audio(m)) || m.kind != "VIDEO";
    let mut payload = String::new();
    if AIR_ENDS.contains(&end.as_str()) {
        payload.push_str(&format!("<end>{end}</end>"));
    }
    if !audio {
        payload.push_str("<audio>false</audio>");
    }
    m.metadata.retain(|x| x.schema != AIR_SCHEMA);
    if payload.is_empty() {
        return;
    }
    m.metadata.push(Metadata {
        scope: "PLAYLIST".into(),
        schema: AIR_SCHEMA.into(),
        payload,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> Doc {
        Doc {
            rundown: Rundown {
                id: "r1".into(),
                name: "JT".into(),
                ..Rundown::default()
            },
            stories: vec![],
        }
    }

    fn add(d: &mut Doc, slug: &str, after: Option<&str>) -> String {
        d.apply(
            Op::AddStory {
                after: after.map(Into::into),
                brk: false,
                seq: false,
                slug: slug.into(),
                kind: String::new(),
                presenter: String::new(),
                plan: 30,
                text: String::new(),
                on_air: Vec::new(),
                crew: Vec::new(),
                prep: false,
            },
            "a",
        )
        .unwrap()
        .created
        .unwrap()
    }

    fn slugs(d: &Doc) -> Vec<String> {
        d.ordered().iter().map(|s| s.slug.clone()).collect()
    }

    #[test]
    fn order() {
        let mut d = doc();
        let a = add(&mut d, "A", None);
        let c = add(&mut d, "C", None);
        add(&mut d, "B", Some(&a));
        assert_eq!(slugs(&d), ["A", "B", "C"]);
        d.apply(
            Op::MoveStory {
                id: c.clone(),
                before: Some(a.clone()),
            },
            "a",
        )
        .unwrap();
        assert_eq!(slugs(&d), ["C", "A", "B"]);
        d.apply(
            Op::MoveStory {
                id: c,
                before: None,
            },
            "a",
        )
        .unwrap();
        assert_eq!(slugs(&d), ["A", "B", "C"]);
        add(&mut d, "D", Some("missing"));
        assert_eq!(slugs(&d), ["A", "B", "C", "D"]);
        d.apply(Op::DeleteStory { id: a }, "a").unwrap();
        assert_eq!(slugs(&d), ["B", "C", "D"]);
        assert_eq!(d.rundown.rev, 7);
    }

    #[test]
    fn sequences_and_jingles() {
        let mut d = doc();
        let a = add(&mut d, "A", None);
        let q = d
            .apply(
                Op::AddStory {
                    after: Some(a.clone()),
                    brk: false,
                    seq: true,
                    slug: "SPORT".into(),
                    kind: String::new(),
                    presenter: String::new(),
                    plan: 30,
                    text: "texte".into(),
                    on_air: Vec::new(),
                    crew: Vec::new(),
                    prep: true,
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        let sq = d.story(&q).unwrap();
        assert!(sq.seq && !sq.prep && !sq.timed() && sq.blocks.is_empty() && sq.plan == 0);
        assert!(d
            .apply(
                Op::AddBlock {
                    story: q.clone(),
                    after: None,
                    cam: String::new(),
                    text: String::new(),
                },
                "a"
            )
            .is_err());
        // Un jingle : un sujet validé, son seul élément, la durée de son fichier.
        let xml = "<item><itemID>1</itemID><itemSlug>Générique</itemSlug><objID>air:gen</objID><mosID>strata.mos</mosID><objDur>250</objDur><objTB>25</objTB></item>";
        let j = d
            .apply(
                Op::AddJingle {
                    after: Some(q.clone()),
                    xml: xml.into(),
                    kind: "video".into(),
                    channel: String::new(),
                    end: String::new(),
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        assert_eq!(slugs(&d), ["A", "SPORT", "Générique"]);
        let js = d.story(&j).unwrap();
        assert!(js.jingle && js.timed() && js.status == "ok");
        assert_eq!((js.plan, js.blocks.len()), (10, 1));
        let m = js.blocks[0].mos.as_ref().unwrap();
        assert_eq!((air_end(m).as_str(), air_audio(m)), ("NEXT", true));
        let jb = js.blocks[0].id.clone();
        assert!(d
            .apply(
                Op::DeleteBlock {
                    story: j.clone(),
                    block: jb.clone()
                },
                "a"
            )
            .is_err());
        assert!(d
            .apply(
                Op::AddBlock {
                    story: j.clone(),
                    after: None,
                    cam: String::new(),
                    text: String::new(),
                },
                "a"
            )
            .is_err());
        assert!(d
            .apply(
                Op::AddJingle {
                    after: None,
                    xml: xml.into(),
                    kind: "CG".into(),
                    channel: String::new(),
                    end: String::new(),
                },
                "a"
            )
            .is_err());
        // Le prévu d'un jingle suit son fichier.
        let patch: Op = serde_json::from_str(&format!(
            r#"{{"op":"patchStory","id":"{j}","fields":{{"plan":99}}}}"#
        ))
        .unwrap();
        d.apply(patch, "a").unwrap();
        assert_eq!(d.story(&j).unwrap().plan, 10);
        d.apply(
            Op::TrimMos {
                story: j.clone(),
                block: jb,
                ed_start: 0,
                ed_dur: 125,
            },
            "a",
        )
        .unwrap();
        assert_eq!(d.story(&j).unwrap().plan, 5);
    }

    #[test]
    fn the_sound_of_a_video() {
        let mut m = MosItem {
            kind: "VIDEO".into(),
            ..Default::default()
        };
        set_air(&mut m, "CUE", Some(false));
        assert_eq!(m.metadata[0].payload, "<end>CUE</end><audio>false</audio>");
        // La fin changée garde le son ; le son changé garde la fin.
        set_air(&mut m, "LOOP", None);
        assert_eq!((air_end(&m).as_str(), air_audio(&m)), ("LOOP", false));
        set_air(&mut m, "", Some(true));
        assert_eq!(m.metadata.len(), 1);
        assert_eq!(m.metadata[0].payload, "<end>LOOP</end>");
        // Un son garde toujours le sien.
        m.kind = "AUDIO".into();
        set_air(&mut m, "", Some(false));
        assert!(air_audio(&m));
    }

    #[test]
    fn preparation() {
        let mut d = doc();
        let a = add(&mut d, "A", None);
        let b = add(&mut d, "B", None);
        // Glissé dans la préparation : déplacé à la fin, puis mis en préparation.
        let into_prep: Vec<Op> = serde_json::from_value(serde_json::json!([
            { "op": "moveStory", "id": a, "before": null },
            { "op": "patchStory", "id": a, "fields": { "prep": true } },
        ]))
        .unwrap();
        for op in into_prep {
            assert_eq!(op.need(), Need::Rundown);
            d.apply(op, "a").unwrap();
        }
        assert!(d.story(&a).unwrap().prep);
        assert_eq!(d.on_air(), std::slice::from_ref(&b));
        assert_eq!(d.unvalidated(), 1);
        // Un sujet ajouté dans la préparation y reste ; une pause jamais.
        let added: Op = serde_json::from_value(serde_json::json!(
            { "op": "addStory", "after": a, "slug": "C", "prep": true }
        ))
        .unwrap();
        let c = d.apply(added, "a").unwrap().created.unwrap();
        assert!(d.story(&c).unwrap().prep);
        let brk: Op = serde_json::from_value(serde_json::json!(
            { "op": "addStory", "brk": true, "prep": true }
        ))
        .unwrap();
        let p = d.apply(brk, "a").unwrap().created.unwrap();
        assert!(!d.story(&p).unwrap().prep);
        assert_eq!(slugs(&d), ["B", "A", "C", ""]);
        assert_eq!(d.on_air(), std::slice::from_ref(&b));
        // Gardé à l'enregistrement, puis remis dans le conducteur.
        let back: Story =
            serde_json::from_str(&serde_json::to_string(d.story(&c).unwrap()).unwrap()).unwrap();
        assert!(back.prep);
        d.apply(
            Op::PatchStory {
                id: a.clone(),
                fields: StoryFields {
                    prep: Some(false),
                    ..StoryFields::default()
                },
            },
            "a",
        )
        .unwrap();
        assert_eq!(d.on_air(), [b, a]);
    }

    #[test]
    fn blocks_and_fields() {
        let mut d = doc();
        let s = add(&mut d, "A", None);
        let first = d.story(&s).unwrap().blocks[0].id.clone();
        let b = d
            .apply(
                Op::AddBlock {
                    story: s.clone(),
                    after: None,
                    cam: "CAM 1".into(),
                    text: "Bonjour".into(),
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        d.apply(
            Op::MoveBlock {
                story: s.clone(),
                block: b.clone(),
                before: Some(first.clone()),
            },
            "a",
        )
        .unwrap();
        assert_eq!(d.story(&s).unwrap().blocks[0].id, b);
        d.apply(
            Op::SetBlock {
                story: s.clone(),
                block: first.clone(),
                text: Some("Texte".into()),
                cam: None,
            },
            "Marc",
        )
        .unwrap();
        let st = d.story(&s).unwrap();
        assert_eq!(
            (st.blocks[1].text.as_str(), st.by.as_str()),
            ("Texte", "Marc")
        );
        let f = StoryFields {
            status: Some("nope".into()),
            ..StoryFields::default()
        };
        assert!(d
            .apply(
                Op::PatchStory {
                    id: s.clone(),
                    fields: f
                },
                "a"
            )
            .is_err());
        let f = StoryFields {
            status: Some("ok".into()),
            plan: Some(99),
            ..StoryFields::default()
        };
        let op = Op::PatchStory {
            id: s.clone(),
            fields: f,
        };
        assert_eq!(op.need(), Need::Validate);
        d.apply(op, "a").unwrap();
        assert_eq!(d.story(&s).unwrap().plan, 99);
        assert!(d
            .apply(
                Op::DeleteBlock {
                    story: s,
                    block: "x".into()
                },
                "a"
            )
            .is_err());
    }

    #[test]
    fn on_air() {
        let mut d = doc();
        let a = add(&mut d, "A", None);
        let b = add(&mut d, "B", Some(&a));
        let c = add(&mut d, "C", Some(&b));
        assert_eq!(Op::AirNext.need(), Need::Air);
        assert!(d.apply(Op::AirNext, "a").is_err());
        let fields = StoryFields {
            float: Some(true),
            ..StoryFields::default()
        };
        d.apply(
            Op::PatchStory {
                id: b.clone(),
                fields,
            },
            "a",
        )
        .unwrap();
        d.apply(Op::AirStart, "a").unwrap();
        assert_eq!(d.rundown.air.as_ref().unwrap().story, a);
        // B est hors antenne : on passe à C, le dernier.
        d.apply(Op::AirNext, "a").unwrap();
        assert_eq!(d.rundown.air.as_ref().unwrap().story, c);
        assert!(d.apply(Op::AirNext, "a").is_err());
        d.apply(Op::AirSet { story: a.clone() }, "a").unwrap();
        d.apply(Op::DeleteStory { id: a }, "a").unwrap();
        assert_eq!(d.rundown.air.as_ref().unwrap().story, c);
        d.apply(Op::AirStop, "a").unwrap();
        assert!(d.rundown.air.is_none());
    }

    #[test]
    fn elements_and_templates() {
        let mut d = doc();
        let s = add(&mut d, "A", None);
        let op = |kind: &str| Op::AddElement {
            story: s.clone(),
            after: None,
            kind: kind.into(),
            slug: " Grève · gare ".into(),
            secs: 80,
            source: String::new(),
            channel: String::new(),
            end: "cue".into(),
            audio: None,
        };
        assert!(d.apply(op("NOPE"), "a").is_err());
        let b = d.apply(op("VIDEO"), "a").unwrap().created.unwrap();
        let m = d.story(&s).unwrap().blocks[1].mos.clone().unwrap();
        assert_eq!(
            (
                m.slug.as_str(),
                m.secs(),
                m.kind.as_str(),
                m.mos_id.as_str()
            ),
            ("Grève · gare", 80, "VIDEO", "")
        );
        d.apply(
            Op::SetElement {
                story: s.clone(),
                block: b,
                slug: "Grève".into(),
                secs: 95,
                source: String::new(),
                channel: String::new(),
                end: "LOOP".into(),
                audio: None,
            },
            "a",
        )
        .unwrap();
        assert_eq!(
            d.story(&s).unwrap().blocks[1].mos.as_ref().unwrap().secs(),
            95
        );
        let md = &d.story(&s).unwrap().blocks[1]
            .mos
            .as_ref()
            .unwrap()
            .metadata;
        assert_eq!(md.len(), 1);
        assert_eq!(md[0].payload, "<end>LOOP</end>");
        // Le vrai clip remplace la vidéo à fournir : elle reste une vidéo, avec sa fin.
        let bid = d.story(&s).unwrap().blocks[1].id.clone();
        d.apply(
            Op::ReplaceMos {
                story: s.clone(),
                block: bid,
                xml: "<item><itemID>1</itemID><objID>mam-1</objID><mosID>strata.mos</mosID></item>"
                    .into(),
                kind: String::new(),
            },
            "a",
        )
        .unwrap();
        let m = d.story(&s).unwrap().blocks[1].mos.clone().unwrap();
        assert_eq!((m.kind.as_str(), m.metadata.len()), ("VIDEO", 1));
        // Son titre changé ici : son état reste ; un autre objet n'a pas encore d'état.
        let bid = d.story(&s).unwrap().blocks[1].id.clone();
        let replace = |d: &mut Doc, xml: &str| {
            d.apply(
                Op::ReplaceMos {
                    story: s.clone(),
                    block: bid.clone(),
                    xml: xml.into(),
                    kind: String::new(),
                },
                "a",
            )
            .unwrap();
            d.story(&s).unwrap().blocks[1].mos.clone().unwrap()
        };
        d.stories[0].blocks[1].mos.as_mut().unwrap().status = "READY".into();
        let m = replace(
            &mut d,
            "<item><itemSlug>ITW</itemSlug><objID>mam-1</objID><mosID>strata.mos</mosID></item>",
        );
        assert_eq!((m.slug.as_str(), m.status.as_str()), ("ITW", "READY"));
        let m = replace(
            &mut d,
            "<item><objID>mam-9</objID><mosID>strata.mos</mosID></item>",
        );
        assert_eq!(m.status, "");
        let c = d
            .apply(
                Op::AddMos {
                    story: s.clone(),
                    after: None,
                    xml: "<item><itemID>2</itemID><objID>mam-2</objID><mosID>strata.mos</mosID></item>".into(),
                    kind: "VIDEO".into(),
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        let k = |d: &Doc, id: &str| {
            d.story(&s)
                .unwrap()
                .blocks
                .iter()
                .find(|b| b.id == id)
                .unwrap()
                .mos
                .as_ref()
                .unwrap()
                .kind
                .clone()
        };
        assert_eq!(k(&d, &c), "VIDEO");
        d.rundown.template = true;
        assert!(d.apply(Op::AirStart, "a").is_err());
        d.apply(
            Op::PatchRundown {
                name: None,
                day: Some("2026-12-05".into()),
                start: None,
                end: None,
                mos: Some(true),
                presenters: None,
                room: None,
                show: None,
            },
            "a",
        )
        .unwrap();
        assert!(!d.rundown.mos && d.rundown.day.is_empty());
    }

    #[test]
    fn sent_to_the_control_room() {
        let mut d = doc();
        let room = |r: &str| Op::SendRoom {
            room: Some(r.into()),
            gfx_pages: Some(true),
        };
        d.apply(
            Op::AddStory {
                after: None,
                brk: false,
                seq: false,
                slug: "A".into(),
                kind: String::new(),
                presenter: String::new(),
                plan: 0,
                text: String::new(),
                on_air: Vec::new(),
                crew: Vec::new(),
                prep: false,
            },
            "Ada",
        )
        .unwrap();
        // Pas tant qu'un sujet n'est pas validé.
        assert!(d.apply(room("Régie A"), "Ada").is_err());
        let ids: Vec<String> = d
            .ordered()
            .iter()
            .filter(|s| !s.brk)
            .map(|s| s.id.clone())
            .collect();
        for id in ids {
            let fields = StoryFields {
                status: Some("ok".into()),
                ..StoryFields::default()
            };
            d.apply(Op::PatchStory { id, fields }, "Chef").unwrap();
        }
        d.apply(room("Régie A"), "Ada").unwrap();
        assert!(d.rundown.gfx_pages);
        let at = d.rundown.sent_at;
        assert!(d.rundown.mos && at > 0 && d.rundown.room == "Régie A");
        assert_eq!(d.rundown.sent_by, "Ada");
        d.apply(
            Op::PatchRundown {
                name: None,
                day: None,
                start: None,
                end: None,
                mos: Some(false),
                presenters: None,
                room: None,
                show: None,
            },
            "a",
        )
        .unwrap();
        assert!(!d.rundown.mos && d.rundown.sent_at == 0);
        d.rundown.template = true;
        assert!(d.apply(room("Régie B"), "a").is_err());
    }

    #[test]
    fn presenters_old_and_new() {
        // Un ancien conducteur : un seul présentateur, relu comme une liste d'un.
        let old: Rundown =
            serde_json::from_str(r#"{"id":"r1","name":"JT","presenter":"Ada Lovelace"}"#).unwrap();
        assert_eq!(old.presenters, vec!["Ada Lovelace".to_string()]);
        let none: Rundown = serde_json::from_str(r#"{"id":"r1","presenter":""}"#).unwrap();
        assert!(none.presenters.is_empty());
        let missing: Rundown = serde_json::from_str(r#"{"id":"r1"}"#).unwrap();
        assert!(missing.presenters.is_empty());
        let null: Rundown = serde_json::from_str(r#"{"id":"r1","presenter":null}"#).unwrap();
        assert!(null.presenters.is_empty());
        // Le nouveau : une liste, nettoyée ; écrite sous son nouveau nom seulement.
        let new: Rundown =
            serde_json::from_str(r#"{"id":"r1","presenters":[" Ada ","","Lin","Ada"]}"#).unwrap();
        assert_eq!(new.presenters, vec!["Ada".to_string(), "Lin".to_string()]);
        let j = serde_json::to_value(&new).unwrap();
        assert_eq!(j["presenters"], serde_json::json!(["Ada", "Lin"]));
        assert!(j.get("presenter").is_none());
        let back: Rundown = serde_json::from_value(j).unwrap();
        assert_eq!(back.presenters, new.presenters);
    }

    #[test]
    fn presenters_changed_and_given_to_new_stories() {
        let mut d = doc();
        let patch = |json: &str| serde_json::from_str::<Op>(json).unwrap();
        d.apply(
            patch(r#"{"op":"patchRundown","presenters":["Ada","Lin","Ada",""]}"#),
            "a",
        )
        .unwrap();
        assert_eq!(d.rundown.presenters, vec!["Ada", "Lin"]);
        // Le premier va aux nouveaux sujets ; un présentateur donné l'emporte.
        let s = add(&mut d, "A", None);
        assert_eq!(d.story(&s).unwrap().presenter, "Ada");
        // L'ancienne forme (un seul) remplace la liste.
        d.apply(patch(r#"{"op":"patchRundown","presenter":"Lin"}"#), "a")
            .unwrap();
        assert_eq!(d.rundown.presenters, vec!["Lin"]);
        // Sans le champ, la liste reste ; vide, elle se vide.
        d.apply(patch(r#"{"op":"patchRundown","name":"JT 2"}"#), "a")
            .unwrap();
        assert_eq!(d.rundown.presenters, vec!["Lin"]);
        d.apply(patch(r#"{"op":"patchRundown","presenters":[]}"#), "a")
            .unwrap();
        assert!(d.rundown.presenters.is_empty());
        let s = add(&mut d, "B", None);
        assert_eq!(d.story(&s).unwrap().presenter, "");
        // Au plus vingt.
        let many: Vec<String> = (0..30).map(|i| format!("P{i}")).collect();
        d.apply(
            patch(&serde_json::json!({ "op": "patchRundown", "presenters": many }).to_string()),
            "a",
        )
        .unwrap();
        assert_eq!(d.rundown.presenters.len(), MAX_PRESENTERS);
    }

    #[test]
    fn days() {
        assert!(valid_day("2026-12-05"));
        assert!(!valid_day("2026-1-05"));
        assert!(!valid_day("2026/12/05"));
    }

    fn op(j: serde_json::Value) -> Op {
        serde_json::from_value(j).unwrap()
    }

    #[test]
    fn people_old_stories_and_groups() {
        // Un sujet d'avant : son présentateur à l'antenne, ses affectés dans l'équipe.
        let mut old: Story =
            serde_json::from_str(r#"{"id":"s1","presenter":"Ada","assignee":"Léa, Max , ,Léa"}"#)
                .unwrap();
        old.migrate_people();
        assert_eq!(old.on_air.len(), 1);
        assert_eq!(
            (old.on_air[0].name.as_str(), old.on_air[0].role.as_str()),
            ("Ada", "presenter")
        );
        let crew: Vec<(&str, &str)> = old
            .crew
            .iter()
            .map(|p| (p.name.as_str(), p.role.as_str()))
            .collect();
        assert_eq!(crew, [("Léa", "journalist"), ("Max", "journalist")]);
        assert_eq!(
            (old.presenter.as_str(), old.assignee.as_str()),
            ("Ada", "Léa, Max")
        );
        let j = serde_json::to_value(&old).unwrap();
        assert_eq!(j["onAir"][0]["role"], "presenter");
        assert!(j["onAir"][0].get("contactId").is_none());

        // Les groupes changés : `presenter` et `assignee` suivent.
        let mut d = doc();
        let s = add(&mut d, "A", None);
        d.apply(
            op(serde_json::json!({"op":"patchStory","id":s,"fields":{
                "onAir":[{"name":"Lin","role":"guest"},{"name":" Ada ","role":"presenter","contactId":"p1"},{"name":"","role":"guest"}],
                "crew":[{"name":"Léa","role":"camera"},{"name":"Léa","role":"editor"}]}})),
            "a",
        )
        .unwrap();
        let st = d.story(&s).unwrap();
        assert_eq!(st.on_air.len(), 2);
        assert_eq!(st.on_air[1].contact_id.as_deref(), Some("p1"));
        assert_eq!(
            (st.presenter.as_str(), st.assignee.as_str()),
            ("Ada", "Léa")
        );
        // D'avant : un présentateur et des affectés écrits ; les rôles gardés.
        d.apply(
            op(serde_json::json!({"op":"patchStory","id":s,"fields":{"presenter":"Max","assignee":"Léa, Tom"}})),
            "a",
        )
        .unwrap();
        let st = d.story(&s).unwrap();
        let on: Vec<&str> = st.on_air.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(on, ["Max", "Lin"]);
        let crew: Vec<(&str, &str)> = st
            .crew
            .iter()
            .map(|p| (p.name.as_str(), p.role.as_str()))
            .collect();
        assert_eq!(crew, [("Léa", "camera"), ("Tom", "journalist")]);
        assert_eq!(
            (st.presenter.as_str(), st.assignee.as_str()),
            ("Max", "Léa, Tom")
        );
        // Un nouveau sujet avec un présentateur : à l'antenne.
        d.apply(
            op(serde_json::json!({"op":"addStory","slug":"B","presenter":"Ada"})),
            "a",
        )
        .unwrap();
        let b = d.ordered().last().unwrap().on_air.clone();
        assert_eq!(b[0].name, "Ada");
    }

    #[test]
    fn a_deleted_block_comes_back_in_its_place() {
        let mut d = doc();
        let s = add(&mut d, "A", None);
        let first = d.story(&s).unwrap().blocks[0].id.clone();
        for t in ["deux", "trois"] {
            d.apply(
                op(serde_json::json!({"op":"addBlock","story":s,"text":t})),
                "a",
            )
            .unwrap();
        }
        let blocks = d.story(&s).unwrap().blocks.clone();
        let mid = blocks[1].clone();
        d.apply(
            op(serde_json::json!({"op":"deleteBlock","story":s,"block":mid.id})),
            "a",
        )
        .unwrap();
        assert_eq!(d.story(&s).unwrap().blocks.len(), 2);
        let back = op(
            serde_json::json!({"op":"restoreBlock","story":s,"block":mid,"before":blocks[2].id}),
        );
        d.apply(back.clone(), "a").unwrap();
        assert_eq!(d.story(&s).unwrap().blocks, blocks);
        // Pas deux fois.
        assert!(d.apply(back, "a").is_err());
        // Un élément remis à la fin (la suite n'est plus là).
        d.apply(
            op(serde_json::json!({"op":"addElement","story":s,"kind":"VIDEO","slug":"ITW","secs":20})),
            "a",
        )
        .unwrap();
        let el = d.story(&s).unwrap().blocks[3].clone();
        d.apply(
            op(serde_json::json!({"op":"deleteBlock","story":s,"block":el.id})),
            "a",
        )
        .unwrap();
        d.apply(
            op(serde_json::json!({"op":"restoreBlock","story":s,"block":el,"before":"gone"})),
            "a",
        )
        .unwrap();
        let now = &d.story(&s).unwrap().blocks;
        assert_eq!(now.last().unwrap(), &el);
        assert_eq!(now[0].id, first);
        // Un élément sans son contenu ne revient pas.
        let empty = Block {
            id: "bx".into(),
            kind: "mos".into(),
            ..Block::default()
        };
        assert!(d
            .apply(
                op(serde_json::json!({"op":"restoreBlock","story":s,"block":empty})),
                "a"
            )
            .is_err());
    }

    #[test]
    fn a_deleted_story_comes_back_in_its_place() {
        let mut d = doc();
        let a = add(&mut d, "A", None);
        let b = add(&mut d, "B", None);
        add(&mut d, "C", None);
        let st = d.story(&b).unwrap().clone();
        d.apply(Op::DeleteStory { id: b.clone() }, "a").unwrap();
        assert_eq!(slugs(&d), ["A", "C"]);
        let c = d.rundown.order[1].clone();
        let back = op(serde_json::json!({"op":"restoreStory","story":st,"before":c}));
        assert_eq!(back.need(), Need::Rundown);
        d.apply(back.clone(), "a").unwrap();
        assert_eq!(slugs(&d), ["A", "B", "C"]);
        assert_eq!(d.story(&b).unwrap().blocks, st.blocks);
        assert!(d.apply(back, "a").is_err());
        assert_eq!(d.story(&a).unwrap().slug, "A");
    }
}
