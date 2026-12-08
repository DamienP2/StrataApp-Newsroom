//! L'historique : qui a changé quoi, et quand, dans un conducteur et ses sujets. Chaque
//! changement accepté y laisse une ligne ; les retouches de texte d'une même personne dans un même
//! sujet se regroupent (deux minutes). Gardé 90 jours.
//!
//! `GET /api/rundowns/{id}/history?story=` : les lignes, les plus récentes d'abord.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::model::{Doc, Op};

/// Combien de temps une ligne est gardée (ms).
pub const KEEP_MS: u64 = 90 * 86_400_000;
/// Les retouches de texte regroupées dans cet intervalle (ms).
pub const MERGE_MS: u64 = 120_000;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Entry {
    pub id: i64,
    pub at: u64,
    pub rd: String,
    /// Le sujet touché (vide pour le conducteur lui-même).
    pub story: String,
    /// Son titre à ce moment (le sujet a pu être supprimé depuis).
    pub slug: String,
    /// Qui (nom montré).
    pub by: String,
    /// Ce qui a été fait : `story.add`, `story.delete`, `story.move`, `story.patch`, `text`,
    /// `item.add`, `item.replace`, `item.remove`, `element.add`, `element.set`, `rundown.create`,
    /// `rundown.patch`, `room.send`, `room.unsend`, `story.copy`, `air.start`, `air.next`, `air.set`, `air.stop`.
    pub what: String,
    /// Le détail (champs changés, nom d'un élément…).
    pub detail: Value,
}

fn item_slug(xml: &str) -> String {
    let doc = roxmltree::Document::parse(xml).ok();
    doc.and_then(|d| {
        d.descendants()
            .find(|n| n.has_tag_name("itemSlug") || n.has_tag_name("objSlug"))
            .and_then(|n| n.text().map(str::to_string))
    })
    .unwrap_or_default()
}

/// La ligne qu'un changement laisse, d'après le conducteur juste avant lui.
pub fn describe(op: &Op, doc: &Doc) -> Option<Entry> {
    let slug = |id: &str| doc.story(id).map(|s| s.slug.clone()).unwrap_or_default();
    let block_is_mos = |story: &str, block: &str| {
        doc.story(story)
            .and_then(|s| s.blocks.iter().find(|b| b.id == block))
            .is_some_and(|b| b.kind == "mos")
    };
    let block_slug = |story: &str, block: &str| {
        doc.story(story)
            .and_then(|s| s.blocks.iter().find(|b| b.id == block))
            .and_then(|b| b.mos.as_ref().map(|m| m.slug.clone()))
            .unwrap_or_default()
    };
    let e = |story: &str, what: &str, detail: Value| Entry {
        story: story.to_string(),
        slug: if story.is_empty() {
            String::new()
        } else {
            slug(story)
        },
        what: what.to_string(),
        detail,
        ..Entry::default()
    };
    Some(match op {
        Op::AddStory { slug, brk, seq, .. } => Entry {
            slug: slug.clone(),
            what: "story.add".into(),
            detail: json!({ "brk": brk, "seq": seq }),
            ..Entry::default()
        },
        Op::AddJingle { xml, .. } => Entry {
            slug: item_slug(xml),
            what: "story.add".into(),
            detail: json!({ "jingle": true }),
            ..Entry::default()
        },
        Op::DeleteStory { id } => e(id, "story.delete", Value::Null),
        Op::MoveStory { id, .. } => e(id, "story.move", Value::Null),
        Op::PatchStory { id, fields } => {
            let mut d = serde_json::to_value(fields).unwrap_or(Value::Null);
            if let Value::Object(m) = &mut d {
                m.retain(|_, v| !v.is_null());
            }
            e(id, "story.patch", d)
        }
        Op::AddBlock { story, .. } | Op::SetBlock { story, .. } | Op::MoveBlock { story, .. } => {
            e(story, "text", Value::Null)
        }
        Op::DeleteBlock { story, block } if block_is_mos(story, block) => e(
            story,
            "item.remove",
            json!({ "item": block_slug(story, block) }),
        ),
        Op::DeleteBlock { story, .. } => e(story, "text", Value::Null),
        Op::RestoreBlock { story, block, .. } => match block.mos.as_ref() {
            Some(m) => e(story, "item.add", json!({ "item": m.slug })),
            None => e(story, "text", Value::Null),
        },
        Op::RestoreStory { story, .. } => Entry {
            story: story.id.clone(),
            slug: story.slug.clone(),
            what: "story.add".into(),
            detail: json!({ "brk": story.brk, "seq": story.seq, "jingle": story.jingle }),
            ..Entry::default()
        },
        Op::AddMos { story, xml, .. } => e(story, "item.add", json!({ "item": item_slug(xml) })),
        Op::ReplaceMos { story, xml, .. } => {
            e(story, "item.replace", json!({ "item": item_slug(xml) }))
        }
        Op::AddElement {
            story, kind, slug, ..
        } => e(story, "element.add", json!({ "kind": kind, "item": slug })),
        Op::SetElement { story, slug, .. } => e(story, "element.set", json!({ "item": slug })),
        Op::TrimMos { story, block, .. } => e(
            story,
            "item.replace",
            json!({ "item": block_slug(story, block) }),
        ),
        Op::PatchRundown {
            mos: Some(false), ..
        } => e("", "room.unsend", Value::Null),
        Op::PatchRundown { .. } => e("", "rundown.patch", Value::Null),
        Op::SendRoom { room, .. } => e("", "room.send", json!({ "room": room })),
        Op::AirStart => e("", "air.start", Value::Null),
        Op::AirNext => e("", "air.next", Value::Null),
        Op::AirSet { story } => e(story, "air.set", Value::Null),
        Op::AirStop => e("", "air.stop", Value::Null),
    })
}
