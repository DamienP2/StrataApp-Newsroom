//! Les droits de Newsroom (ceux de `strata-app.toml`) et ce que chaque changement d'un conducteur
//! demande.
//!
//! Un changement peut toucher plusieurs choses (le titre et l'état d'un sujet, l'horaire et la
//! régie d'un conducteur) : il est comparé à ce qui existe, et chaque chose qui change demande son
//! droit. Une valeur renvoyée telle quelle ne demande rien de plus.
use crate::{
    model::{cut, Block, Doc, Op, Rundown, Story, StoryFields, MAX_TEXT},
    mos::proto::{parse_item, MosItem},
};

/// Tous les droits, dans l'ordre de la fiche.
pub const RIGHTS: [&str; 17] = [
    "newsroom.access",
    "newsroom.write",
    "newsroom.media",
    "newsroom.validate",
    "newsroom.call",
    "newsroom.rundown",
    "newsroom.rundown.delete",
    "newsroom.rundown.setup",
    "newsroom.send",
    "newsroom.manage",
    "newsroom.manage.delete",
    "newsroom.shows",
    "newsroom.air",
    "newsroom.prompter",
    "newsroom.plan",
    "newsroom.people",
    "newsroom.people.delete",
];

/// Ce dont un changement a besoin.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Need {
    /// Écrire dans un sujet.
    Write,
    /// Mettre, changer ou retirer un élément (vidéo, habillage, son, direct).
    Media,
    /// Déplacer un élément dans son sujet.
    Order,
    /// Le titre d'un jingle : il suit son fichier.
    Title,
    /// Le titre ou la durée d'une pause ou d'une séquence.
    Line,
    /// Construire le conducteur : sujets ajoutés, déplacés, mis en préparation.
    Rundown,
    /// Retirer un sujet, ou remettre un sujet retiré.
    Remove,
    /// L'en-tête du conducteur : nom, jour, horaires, présentateurs, émission.
    Setup,
    /// Envoyer en régie, ou en retirer.
    Send,
    /// Valider un sujet (d'après l'émission : voir `Hub::may_validate`).
    Validate,
    /// Piloter l'antenne.
    Air,
}

impl Need {
    /// Les droits qui y suffisent : un seul des droits donnés.
    pub fn rights(self) -> &'static [&'static str] {
        match self {
            Need::Write => &["newsroom.write"],
            Need::Media => &["newsroom.media"],
            Need::Order | Need::Title => &["newsroom.media", "newsroom.write"],
            Need::Line => &["newsroom.rundown", "newsroom.write"],
            Need::Rundown => &["newsroom.rundown"],
            Need::Remove => &["newsroom.rundown.delete"],
            Need::Setup => &["newsroom.rundown.setup"],
            Need::Send => &["newsroom.send"],
            Need::Validate => &["newsroom.validate"],
            Need::Air => &["newsroom.air"],
        }
    }
}

/// Ce que demande un changement, d'après le conducteur tel qu'il est avant lui.
pub fn needs(op: &Op, doc: &Doc) -> Vec<Need> {
    match op {
        Op::AddStory { .. } | Op::AddJingle { .. } | Op::MoveStory { .. } => vec![Need::Rundown],
        Op::DeleteStory { .. } => vec![Need::Remove],
        Op::RestoreStory { story, .. } => restored(story, doc),
        Op::PatchStory { id, fields } => patched(op, id, fields, doc),
        Op::PatchRundown { .. } => setup(op, doc),
        Op::SendRoom { .. } => vec![Need::Send],
        Op::AirStart | Op::AirNext | Op::AirSet { .. } | Op::AirStop => vec![Need::Air],
        Op::AddBlock { .. } => vec![Need::Write],
        Op::SetBlock { story, block, .. }
        | Op::DeleteBlock { story, block }
        | Op::TrimMos { story, block, .. }
        | Op::SetElement { story, block, .. } => vec![of_block(doc, story, block)],
        Op::MoveBlock { story, block, .. } => match of_block(doc, story, block) {
            Need::Media => vec![Need::Order],
            n => vec![n],
        },
        Op::RestoreBlock { block, .. } => vec![block_need(block)],
        Op::AddElement { .. } => vec![Need::Media],
        Op::AddMos { xml, .. } => vec![of_xml(xml)],
        Op::ReplaceMos {
            story, block, xml, ..
        } => {
            let mut out = vec![of_block(doc, story, block)];
            push(&mut out, of_xml(xml));
            out
        }
    }
}

fn push(out: &mut Vec<Need>, n: Need) {
    if !out.contains(&n) {
        out.push(n);
    }
}

/// Un invité Call est une ligne du sujet comme une autre : l'invitation elle-même a son droit
/// (`newsroom.call`, dans `call.rs`).
fn item_need(m: &MosItem) -> Need {
    if crate::call::invite_of(m).is_some() {
        Need::Write
    } else {
        Need::Media
    }
}

fn block_need(b: &Block) -> Need {
    match &b.mos {
        Some(m) if b.kind == "mos" => item_need(m),
        _ => Need::Write,
    }
}

fn of_block(doc: &Doc, story: &str, block: &str) -> Need {
    doc.story(story)
        .and_then(|s| s.blocks.iter().find(|b| b.id == block))
        .map_or(Need::Write, block_need)
}

fn of_xml(xml: &str) -> Need {
    parse_item(&cut(xml, MAX_TEXT)).map_or(Need::Media, |m| item_need(&m))
}

/// Les champs d'un sujet : ce qui change vraiment, chacun son droit.
fn patched(op: &Op, id: &str, f: &StoryFields, doc: &Doc) -> Vec<Need> {
    let Some(old) = doc.story(id) else {
        return vec![Need::Write];
    };
    let mut after = Doc {
        stories: vec![old.clone()],
        ..Doc::default()
    };
    if after.apply(op.clone(), "").is_ok() {
        let out = changed(old, &after.stories[0]);
        if !out.is_empty() {
            return out;
        }
    }
    // Rien ne change (ou c'est refusé) : le droit de ce qui est demandé.
    let writes = f.slug.is_some()
        || f.kind.is_some()
        || f.presenter.is_some()
        || f.plan.is_some()
        || f.float.is_some()
        || f.assignee.is_some()
        || f.hold.is_some()
        || f.on_air.is_some()
        || f.crew.is_some();
    vec![if writes && old.bare() {
        Need::Line
    } else if writes {
        Need::Write
    } else if f.prep.is_some() {
        Need::Rundown
    } else if f.status.as_deref() == Some("ok") {
        Need::Validate
    } else {
        Need::Write
    }]
}

/// Un sujet retiré qu'on remet : le droit de retirer et de restaurer, s'il revient tel qu'il est
/// parti. Changé au passage, chaque chose changée demande son droit ; jamais vu, c'est un ajout.
fn restored(new: &Story, doc: &Doc) -> Vec<Need> {
    let mut out = vec![Need::Remove];
    match doc.removed.iter().rev().find(|s| s.id == new.id) {
        Some(old) => changed(old, new)
            .into_iter()
            .for_each(|n| push(&mut out, n)),
        None => {
            push(&mut out, Need::Rundown);
            // Un jingle est toujours prêt : un seul élément, rien à valider.
            let jingle = new.jingle && new.blocks.iter().all(|b| b.kind == "mos");
            if new.status == "ok" && !jingle && !new.bare() {
                push(&mut out, Need::Validate);
            }
        }
    }
    out
}

/// Ce qui n'est pas pareil entre deux états d'un sujet.
fn changed(old: &Story, new: &Story) -> Vec<Need> {
    let mut out = Vec::new();
    // Une autre sorte de ligne (pause, séquence, jingle) : comme un autre sujet.
    let sort = |s: &Story| (s.brk, s.seq, s.jingle);
    let same_sort = sort(old) == sort(new);
    if !same_sort || old.prep != new.prep {
        push(&mut out, Need::Rundown);
    }
    if new.status == "ok" && (old.status != "ok" || !same_sort) {
        push(&mut out, Need::Validate);
    } else if old.status != new.status {
        push(&mut out, Need::Write);
    }
    if old.slug != new.slug {
        push(
            &mut out,
            if old.bare() {
                Need::Line
            } else if old.jingle {
                Need::Title
            } else {
                Need::Write
            },
        );
    }
    let fields = |s: &Story| {
        (
            s.kind.clone(),
            s.presenter.clone(),
            s.assignee.clone(),
            s.on_air.clone(),
            s.crew.clone(),
            s.float,
            s.hold,
            // Celle d'un jingle est la durée de son fichier.
            if s.jingle { 0 } else { s.plan },
        )
    };
    if fields(old) != fields(new) {
        push(&mut out, if old.bare() { Need::Line } else { Need::Write });
    }
    let texts = |s: &Story| -> Vec<(String, String, String)> {
        s.blocks
            .iter()
            .filter(|b| b.kind != "mos")
            .map(|b| (b.id.clone(), b.cam.clone(), b.text.clone()))
            .collect()
    };
    if texts(old) != texts(new) {
        push(&mut out, Need::Write);
    }
    // Les éléments, sans ce que leur appareil en dit (état, durée, images).
    let items = |s: &Story| -> Vec<(String, MosItem)> {
        s.blocks
            .iter()
            .filter(|b| b.kind == "mos")
            .filter_map(|b| b.mos.clone().map(|m| (b.id.clone(), m)))
            .map(|(id, m)| {
                (
                    id,
                    MosItem {
                        status: String::new(),
                        dur: 0,
                        tb: 0,
                        ed_start: 0,
                        ed_dur: 0,
                        proxy: String::new(),
                        thumb: String::new(),
                        ..m
                    },
                )
            })
            .collect()
    };
    let (a, b) = (items(old), items(new));
    for x in a.iter().filter(|x| !b.contains(x)) {
        push(&mut out, item_need(&x.1));
    }
    for x in b.iter().filter(|x| !a.contains(x)) {
        push(&mut out, item_need(&x.1));
    }
    out
}

/// L'en-tête d'un conducteur : ses horaires d'un côté, la régie où il est envoyé de l'autre.
fn setup(op: &Op, doc: &Doc) -> Vec<Need> {
    let old = &doc.rundown;
    let mut after = Doc {
        rundown: old.clone(),
        ..Doc::default()
    };
    let mut out = Vec::new();
    if after.apply(op.clone(), "").is_ok() {
        let new = &after.rundown;
        let head = |r: &Rundown| {
            (
                r.name.clone(),
                r.day.clone(),
                r.start,
                r.end,
                r.presenters.clone(),
                r.show.clone(),
            )
        };
        if head(old) != head(new) {
            push(&mut out, Need::Setup);
        }
        if old.mos != new.mos || old.sent_at != new.sent_at {
            push(&mut out, Need::Send);
        }
        // La régie : un réglage tant qu'il n'est pas envoyé ; ensuite, il part ailleurs.
        if old.room != new.room {
            push(
                &mut out,
                if old.mos || new.mos {
                    Need::Send
                } else {
                    Need::Setup
                },
            );
        }
    }
    if out.is_empty() {
        out.push(if matches!(op, Op::PatchRundown { mos: Some(_), .. }) {
            Need::Send
        } else {
            Need::Setup
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::BTreeSet, path::Path};

    /// Les droits écrits entre guillemets dans un texte.
    fn quoted(text: &str, q: char, out: &mut BTreeSet<String>) {
        for part in text.split(&format!("{q}newsroom.")).skip(1) {
            let id = part.split(q).next().unwrap_or_default();
            if !id.is_empty() && id.chars().all(|c| c.is_ascii_lowercase() || c == '.') {
                out.insert(format!("newsroom.{id}"));
            }
        }
    }

    fn files(dir: &Path, ext: &[&str], out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                files(&p, ext, out);
            } else if p
                .extension()
                .is_some_and(|x| ext.iter().any(|e| x.to_str() == Some(e)))
            {
                out.push(p);
            }
        }
    }

    /// La fiche, la liste et ce que le code vérifie disent la même chose.
    #[test]
    fn the_rights_of_the_manifest_are_the_ones_asked() {
        let declared: Vec<&str> = include_str!("../strata-app.toml")
            .split("[[rights]]")
            .skip(1)
            .filter_map(|r| r.split("id = \"").nth(1)?.split('"').next())
            .collect();
        assert_eq!(declared, RIGHTS);
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut src = Vec::new();
        files(&root.join("src"), &["rs"], &mut src);
        let mut asked = BTreeSet::new();
        for p in src {
            // `user.rs` : les droits sans en-tête du Core, rien n'y est vérifié.
            if p.ends_with("user.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            let mut code = text.split("#[cfg(test)]\nmod tests").next().unwrap();
            if p.ends_with("rights.rs") {
                // Après la liste elle-même.
                code = code.split_once("];").unwrap().1;
            }
            quoted(code, '"', &mut asked);
        }
        // La base, pas un droit.
        asked.remove("newsroom.db");
        let all: BTreeSet<String> = RIGHTS.iter().map(|r| r.to_string()).collect();
        assert_eq!(asked, all);
        // La page ne parle que de droits qui existent.
        let mut web = Vec::new();
        files(&root.join("web/src"), &["ts", "tsx"], &mut web);
        let mut shown = BTreeSet::new();
        for p in web {
            quoted(&std::fs::read_to_string(&p).unwrap(), '\'', &mut shown);
        }
        assert_eq!(shown.difference(&all).count(), 0, "{shown:?}");
    }

    fn op(json: serde_json::Value) -> Op {
        serde_json::from_value(json).unwrap()
    }

    fn doc() -> Doc {
        let block = |id: &str, mos: Option<&str>| Block {
            id: id.into(),
            kind: if mos.is_some() { "mos" } else { "text" }.into(),
            text: if mos.is_some() { "" } else { "Bonjour" }.into(),
            mos: mos.map(|o| MosItem {
                mos_id: "strata.mos".into(),
                obj_id: o.into(),
                ..MosItem::default()
            }),
            ..Block::default()
        };
        let story = |id: &str| Story {
            id: id.into(),
            slug: id.to_uppercase(),
            status: "review".into(),
            ..Story::default()
        };
        let mut d = Doc {
            rundown: Rundown {
                id: "r".into(),
                name: "JT".into(),
                day: "2026-12-05".into(),
                start: 100,
                end: 200,
                room: "A".into(),
                ..Rundown::default()
            },
            ..Doc::default()
        };
        d.stories.push(Story {
            blocks: vec![
                block("txt", None),
                block("vid", Some("air:x")),
                block("inv", Some("call:k")),
            ],
            ..story("s")
        });
        d.stories.push(Story {
            brk: true,
            ..story("b")
        });
        d.stories.push(Story {
            jingle: true,
            status: "ok".into(),
            blocks: vec![block("jv", Some("air:gen"))],
            ..story("j")
        });
        d.rundown.order = vec!["s".into(), "b".into(), "j".into()];
        d
    }

    #[test]
    fn each_thing_changed_asks_its_right() {
        use serde_json::json;
        let d = doc();
        let ask = |v| needs(&op(v), &d);
        let story = |id: &str, f: serde_json::Value| {
            ask(json!({ "op": "patchStory", "id": id, "fields": f }))
        };
        // Tout le sujet renvoyé : seulement ce qui change.
        assert_eq!(
            story("s", json!({ "slug": "S", "prep": false, "status": "ok" })),
            [Need::Validate]
        );
        assert_eq!(
            story("s", json!({ "slug": "X", "prep": true, "status": "ok" })),
            [Need::Rundown, Need::Validate, Need::Write]
        );
        assert_eq!(story("s", json!({ "status": "draft" })), [Need::Write]);
        // Rien de changé : pas ouvert à tous pour autant.
        assert_eq!(story("s", json!({ "slug": "S" })), [Need::Write]);
        // Une pause se nomme et se règle en construisant ; le titre d'un jingle suit son fichier.
        assert_eq!(story("b", json!({ "slug": "X", "plan": 9 })), [Need::Line]);
        assert_eq!(story("j", json!({ "slug": "X" })), [Need::Title]);
        // L'en-tête du conducteur.
        let head = |mut f: serde_json::Value| {
            f["op"] = json!("patchRundown");
            ask(f)
        };
        assert_eq!(head(json!({ "start": 5, "name": "JT" })), [Need::Setup]);
        assert_eq!(head(json!({ "room": "B" })), [Need::Setup]);
        assert_eq!(head(json!({ "mos": true, "start": 100 })), [Need::Send]);
        assert_eq!(
            head(json!({ "mos": true, "start": 5 })),
            [Need::Setup, Need::Send]
        );
        let mut sent = doc();
        sent.rundown.mos = true;
        assert_eq!(
            needs(&op(json!({ "op": "patchRundown", "room": "B" })), &sent),
            [Need::Send]
        );
        // Les morceaux : le texte (et un invité Call) d'un côté, les éléments de l'autre.
        let blk = |o: &str, b: &str| ask(json!({ "op": o, "story": "s", "block": b }));
        assert_eq!(blk("deleteBlock", "txt"), [Need::Write]);
        assert_eq!(blk("deleteBlock", "vid"), [Need::Media]);
        assert_eq!(blk("deleteBlock", "inv"), [Need::Write]);
        assert_eq!(blk("moveBlock", "vid"), [Need::Order]);
        assert_eq!(blk("trimMos", "vid"), [Need::Media]);
        let put = |b: &str, obj: &str| {
            ask(json!({ "op": "replaceMos", "story": "s", "block": b,
                "xml": format!("<item><objID>{obj}</objID><mosID>m</mosID></item>") }))
        };
        assert_eq!(put("inv", "call:k"), [Need::Write]);
        assert_eq!(put("inv", "air:x"), [Need::Write, Need::Media]);
        assert_eq!(put("vid", "air:y"), [Need::Media]);
    }

    #[test]
    fn a_story_put_back_as_it_was() {
        use serde_json::json;
        let mut d = doc();
        d.stories[0].status = "ok".into();
        let was = d.stories[0].clone();
        let back = |s: &Story| op(json!({ "op": "restoreStory", "story": s }));
        // Jamais retiré d'ici : un ajout, et une validation.
        assert_eq!(
            needs(
                &back(&Story {
                    id: "new".into(),
                    ..was.clone()
                }),
                &d
            ),
            [Need::Remove, Need::Rundown, Need::Validate]
        );
        d.apply(op(json!({ "op": "deleteStory", "id": "s" })), "a")
            .unwrap();
        assert_eq!(needs(&back(&was), &d), [Need::Remove]);
        // Son appareil a parlé entre-temps : pareil.
        let mut s = was.clone();
        s.blocks[1].mos.as_mut().unwrap().status = "READY".into();
        assert_eq!(needs(&back(&s), &d), [Need::Remove]);
        // Réécrit au passage.
        s.blocks[0].text = "Autre".into();
        s.blocks.remove(1);
        assert_eq!(
            needs(&back(&s), &d),
            [Need::Remove, Need::Write, Need::Media]
        );
        d.apply(back(&was), "a").unwrap();
        assert!(d.removed.is_empty());
        // Un brouillon retiré ne revient pas validé.
        d.stories.last_mut().unwrap().status = "draft".into();
        d.apply(op(json!({ "op": "deleteStory", "id": "s" })), "a")
            .unwrap();
        assert_eq!(needs(&back(&was), &d), [Need::Remove, Need::Validate]);
    }
}
