//! Le travail à plusieurs : les conducteurs chargés en mémoire, les changements appliqués un par
//! un (enregistrés puis diffusés à tous ceux qui ont le conducteur ouvert), et qui est où (le
//! sujet ouvert, le morceau de texte où il écrit, que les autres ne peuvent pas changer).
//!
//! Le navigateur ouvre `GET /api/ws` (WebSocket) : il y reçoit les changements de son conducteur
//! et la présence, et y dit où il est (`{"t":"where","rd":…,"story":…,"block":…}`). Les
//! changements eux-mêmes passent par `POST /api/rundowns/:id/ops`, qui répond ou refuse.
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::StatusCode,
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{broadcast, watch};

use crate::{
    model::{new_id, valid_day, Block, Change, Doc, Op, Rundown, Story},
    rights::{needs, Need},
    store::{RundownInfo, Store},
    user::User,
    ApiResult, App,
};

/// Un message diffusé : à ceux qui ont ce conducteur ouvert, ou à tous.
pub struct Msg {
    pub rd: Option<String>,
    pub text: String,
    /// La fenêtre qui l'a envoyé (0 : personne), qui ne le reçoit pas.
    pub from: u64,
}

/// Quelqu'un de connecté (une fenêtre ouverte).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub conn: u64,
    pub id: String,
    pub name: String,
    pub rd: Option<String>,
    pub story: Option<String>,
    /// Le morceau de texte où il écrit (verrouillé pour les autres).
    pub block: Option<String>,
}

struct Inner {
    store: Store,
    docs: HashMap<String, Doc>,
    people: BTreeMap<u64, Person>,
    next: u64,
    /// Le dernier état du prompteur de chaque conducteur (pour un écran qui s'ouvre).
    prompts: HashMap<String, String>,
}

pub struct Hub {
    inner: Mutex<Inner>,
    tx: broadcast::Sender<Arc<Msg>>,
    /// Monte à chaque changement d'un conducteur : les liens MOS regardent s'il faut renvoyer.
    pub changed: watch::Sender<u64>,
    /// Les rédacteurs en chef de chaque émission (en minuscules) : eux seuls valident ses sujets.
    chiefs: Mutex<HashMap<String, Vec<String>>>,
}

fn fail(code: StatusCode, e: impl Into<String>) -> (StatusCode, String) {
    (code, e.into())
}

fn db(e: String) -> (StatusCode, String) {
    tracing::error!("ERROR {e}");
    (StatusCode::INTERNAL_SERVER_ERROR, e)
}

/// Un morceau où quelqu'un d'autre écrit ne se change pas.
fn unlocked(op: &Op, locked: &[(String, String, String)]) -> ApiResult<()> {
    let who = op
        .block()
        .and_then(|(story, block)| locked.iter().find(|(s, b, _)| s == story && b == block));
    match who {
        Some((_, _, name)) => Err(fail(
            StatusCode::CONFLICT,
            format!("{name} is writing here"),
        )),
        None => Ok(()),
    }
}

/// Un nouveau conducteur.
#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NewRundown {
    pub name: String,
    pub day: String,
    pub start: u32,
    pub end: u32,
    /// Reprendre les sujets de ce conducteur (un modèle, l'édition de la veille).
    pub from: Option<String>,
    /// Un modèle (sans jour).
    #[serde(default)]
    pub template: bool,
    /// La régie qui le produit (« » : celle du conducteur repris, sinon aucune).
    pub room: String,
    /// L'émission dont il est l'édition.
    pub show: String,
    /// Les présentateurs (aucun : ceux du conducteur repris ; `presenter`, d'avant : un seul).
    #[serde(alias = "presenter", deserialize_with = "crate::model::one_or_many")]
    pub presenters: Vec<String>,
    /// Créé depuis l'interface sans rien reprendre : une séquence, puis un sujet vide de ce type
    /// (le premier des réglages).
    #[serde(skip)]
    pub fresh: Option<String>,
}

impl Inner {
    fn doc(&mut self, id: &str) -> Result<&mut Doc, (StatusCode, String)> {
        if !self.docs.contains_key(id) {
            let d = self
                .store
                .load(id)
                .map_err(db)?
                .ok_or_else(|| fail(StatusCode::NOT_FOUND, "this rundown no longer exists"))?;
            self.docs.insert(id.to_string(), d);
        }
        Ok(self.docs.get_mut(id).expect("loaded"))
    }

    fn presence(&self) -> String {
        json!({ "t": "presence", "people": self.people.values().collect::<Vec<_>>() }).to_string()
    }
}

/// Le conducteur et ses sujets dans l'ordre, tels que le navigateur les lit.
pub fn doc_json(d: &Doc) -> Value {
    json!({ "rundown": d.rundown, "stories": d.ordered() })
}

impl Hub {
    pub fn new(store: Store) -> Hub {
        let (tx, _) = broadcast::channel(512);
        Hub {
            inner: Mutex::new(Inner {
                store,
                docs: HashMap::new(),
                people: BTreeMap::new(),
                prompts: HashMap::new(),
                next: 1,
            }),
            tx,
            changed: watch::Sender::new(0),
            chiefs: Mutex::new(HashMap::new()),
        }
    }

    /// Les rédacteurs en chef des émissions, relus quand une émission change.
    pub fn set_chiefs(&self, shows: &[crate::shows::Show]) {
        *self.chiefs.lock().unwrap() = shows
            .iter()
            .filter(|s| !s.chiefs.is_empty())
            .map(|s| {
                (
                    s.id.clone(),
                    s.chiefs.iter().map(|c| c.to_lowercase()).collect(),
                )
            })
            .collect();
    }

    /// Peut valider les sujets de cette émission : un de ses rédacteurs en chef (ou un
    /// administrateur) ; sans rédacteur en chef nommé, le droit de valider.
    fn may_validate(&self, me: &User, show: &str) -> bool {
        match self.chiefs.lock().unwrap().get(show) {
            Some(list) => {
                me.admin
                    || [me.name.to_lowercase(), me.display.to_lowercase()]
                        .iter()
                        .any(|n| !n.is_empty() && list.contains(n))
            }
            None => me.can("newsroom.validate"),
        }
    }

    /// Tous les droits qu'un changement demande sur ce conducteur (403 sinon).
    fn allow(&self, me: &User, op: &Op, doc: &Doc, show: &str) -> ApiResult<()> {
        for n in needs(op, doc) {
            if n == Need::Validate {
                if !self.may_validate(me, show) {
                    return Err(fail(
                        StatusCode::FORBIDDEN,
                        "only the editors-in-chief validate the stories",
                    ));
                }
            } else if !n.rights().iter().any(|r| me.can(r)) {
                return Err(fail(
                    StatusCode::FORBIDDEN,
                    format!("missing right: {}", n.rights().join(" / ")),
                ));
            }
        }
        Ok(())
    }

    fn bump(&self) {
        self.changed.send_modify(|n| *n += 1);
    }

    /// Les conducteurs envoyés aux appareils MOS, tels qu'ils sont maintenant.
    pub fn mos_docs(&self) -> Vec<Doc> {
        let mut g = self.inner.lock().unwrap();
        let ids = g.store.mos_ids().unwrap_or_else(|e| {
            tracing::warn!("{e}");
            Vec::new()
        });
        ids.iter()
            .filter_map(|id| g.doc(id).ok().filter(|d| d.rundown.mos).cloned())
            .collect()
    }

    /// L'état d'un élément dit par son appareil (`roElementStat`) : gardé et montré à tous.
    pub fn mos_status(
        &self,
        rd: &str,
        story: &str,
        item: &str,
        status: &str,
    ) -> Result<bool, String> {
        let mut g = self.inner.lock().unwrap();
        let doc = g.doc(rd).map_err(|(_, e)| e)?;
        let s = doc
            .stories
            .iter_mut()
            .find(|s| s.id == story)
            .ok_or_else(|| format!("unknown story {story}"))?;
        let m = s
            .blocks
            .iter_mut()
            .find(|b| b.id == item)
            .and_then(|b| b.mos.as_mut())
            .ok_or_else(|| format!("unknown item {item}"))?;
        let status: String = status.trim().to_uppercase().chars().take(24).collect();
        if m.status == status {
            return Ok(false);
        }
        m.status = status;
        let s = s.clone();
        let rev = doc.rundown.rev;
        g.store.save_story(&s).map_err(|e| e.to_string())?;
        drop(g);
        let m =
            json!({ "t": "change", "rd": rd, "rev": rev, "by": "", "stories": [s], "removed": [] });
        self.send(Some(rd), m.to_string());
        Ok(true)
    }

    /// Les objets d'un appareil ont été relus : les éléments des conducteurs MOS reprennent leur
    /// durée réelle, ce qui s'en lit et son image (une place réservée, une fois remplie).
    pub fn mos_objects_seen(&self, mos_id: &str, objs: &[crate::mos::proto::MosObj]) {
        let ids = {
            let g = self.inner.lock().unwrap();
            g.store.mos_ids().unwrap_or_default()
        };
        for rd in ids {
            let mut g = self.inner.lock().unwrap();
            let Ok(doc) = g.doc(&rd) else { continue };
            let rev = doc.rundown.rev;
            let mut changed = Vec::new();
            for s in doc.stories.iter_mut() {
                let mut touched = false;
                for m in s
                    .blocks
                    .iter_mut()
                    .filter_map(|b| b.mos.as_mut())
                    .filter(|m| m.mos_id == mos_id)
                {
                    let Some(o) = objs.iter().find(|o| o.obj_id == m.obj_id) else {
                        continue;
                    };
                    let (dur, tb) = if o.ready && o.dur > 0 {
                        (o.dur, o.tb)
                    } else {
                        (m.dur, m.tb)
                    };
                    if (m.dur, m.tb) != (dur, tb) || m.proxy != o.proxy || m.thumb != o.thumb {
                        if (m.dur, m.tb) != (dur, tb) {
                            // Ses points d'entrée et de sortie ne valent plus.
                            m.ed_start = 0;
                            m.ed_dur = 0;
                        }
                        m.dur = dur;
                        m.tb = tb;
                        m.proxy = o.proxy.clone();
                        m.thumb = o.thumb.clone();
                        touched = true;
                    }
                }
                if touched {
                    changed.push(s.clone());
                }
            }
            if changed.is_empty() {
                continue;
            }
            for s in &changed {
                if let Err(e) = g.store.save_story(s) {
                    tracing::warn!("{e}");
                }
            }
            drop(g);
            let m = json!({ "t": "change", "rd": rd, "rev": rev, "by": "", "stories": changed, "removed": [] });
            self.send(Some(&rd), m.to_string());
            self.changed.send_modify(|n| *n += 1);
        }
    }

    /// Dit à tous (planning, dépêches).
    pub fn notify(&self, text: String) {
        self.send(None, text);
    }

    fn send(&self, rd: Option<&str>, text: String) {
        let _ = self.tx.send(Arc::new(Msg {
            rd: rd.map(str::to_string),
            text,
            from: 0,
        }));
    }

    /// Le prompteur piloté depuis une fenêtre : les autres (écrans du plateau) le suivent.
    pub fn prompt(&self, conn: u64, p: &Prompt) {
        let text = json!({ "t": "prompt", "rd": p.rd, "story": p.story, "at": p.at.clamp(0.0, 1.0), "playing": p.playing, "speed": p.speed.min(9), "mirror": p.mirror, "size": p.size.min(5) }).to_string();
        self.inner
            .lock()
            .unwrap()
            .prompts
            .insert(p.rd.clone(), text.clone());
        let _ = self.tx.send(Arc::new(Msg {
            rd: Some(p.rd.clone()),
            text,
            from: conn,
        }));
    }

    /// Le dernier état du prompteur d'un conducteur.
    pub fn last_prompt(&self, rd: &str) -> Option<String> {
        self.inner.lock().unwrap().prompts.get(rd).cloned()
    }

    pub fn list(&self, from: Option<&str>) -> ApiResult<Vec<RundownInfo>> {
        self.inner.lock().unwrap().store.list(from).map_err(db)
    }

    pub fn doc(&self, id: &str) -> ApiResult<Doc> {
        Ok(self.inner.lock().unwrap().doc(id)?.clone())
    }

    pub fn get(&self, id: &str) -> ApiResult<Value> {
        let mut g = self.inner.lock().unwrap();
        Ok(doc_json(g.doc(id)?))
    }

    pub fn create(&self, me: &User, n: NewRundown) -> ApiResult<Rundown> {
        let name: String = n.name.trim().chars().take(120).collect();
        if name.is_empty() {
            return Err(fail(StatusCode::BAD_REQUEST, "a rundown needs a name"));
        }
        if !n.template && !valid_day(&n.day) {
            return Err(fail(StatusCode::BAD_REQUEST, "the day is AAAA-MM-DD"));
        }
        let now = crate::now_ms();
        let mut g = self.inner.lock().unwrap();
        let mut doc = Doc {
            rundown: Rundown {
                id: new_id("r"),
                name,
                day: if n.template { String::new() } else { n.day },
                template: n.template,
                room: n.room.trim().chars().take(60).collect(),
                show: n.show.trim().chars().take(80).collect(),
                start: n.start.min(86399),
                end: n.end.min(2 * 86400),
                created: now,
                updated: now,
                by: me.shown().to_string(),
                ..Rundown::default()
            },
            ..Doc::default()
        };
        if doc.rundown.end <= doc.rundown.start {
            doc.rundown.end = doc.rundown.start + 30 * 60;
        }
        // Les sujets d'un autre conducteur, repris comme brouillons.
        let from = n.from.filter(|f| !f.is_empty());
        if let Some(from) = &from {
            let src = g.doc(from)?.clone();
            doc.rundown.presenters = src.rundown.presenters.clone();
            if doc.rundown.room.is_empty() {
                doc.rundown.room = src.rundown.room.clone();
            }
            for s in src.ordered() {
                let c = copy_story(s, &doc.rundown.id, me.shown(), now);
                doc.rundown.order.push(c.id.clone());
                doc.stories.push(c);
            }
        }
        let presenters = crate::model::clean_names(&n.presenters);
        if !presenters.is_empty() {
            doc.rundown.presenters = presenters;
        }
        // Un conducteur neuf : une séquence (A), puis un sujet vide (A01).
        if let (None, Some(kind)) = (&from, n.fresh) {
            let by = me.shown().to_string();
            for op in [
                Op::AddStory {
                    after: None,
                    brk: false,
                    seq: true,
                    slug: "Séquence".into(),
                    kind: String::new(),
                    presenter: String::new(),
                    plan: 0,
                    text: String::new(),
                    on_air: Vec::new(),
                    crew: Vec::new(),
                    prep: false,
                },
                Op::AddStory {
                    after: None,
                    brk: false,
                    seq: false,
                    slug: String::new(),
                    kind,
                    presenter: String::new(),
                    plan: 0,
                    text: String::new(),
                    on_air: Vec::new(),
                    crew: Vec::new(),
                    prep: false,
                },
            ] {
                doc.apply(op, &by)
                    .map_err(|e| fail(StatusCode::BAD_REQUEST, e))?;
            }
        }
        let entry = crate::audit::Entry {
            at: now,
            rd: doc.rundown.id.clone(),
            by: me.shown().to_string(),
            what: "rundown.create".into(),
            ..Default::default()
        };
        g.store
            .batch(|t| {
                t.save_rundown(&doc.rundown)?;
                doc.stories.iter().try_for_each(|s| t.save_story(s))?;
                t.add_audit(&entry)?;
                t.prune_audit(now)
            })
            .map_err(db)?;
        let r = doc.rundown.clone();
        g.docs.insert(r.id.clone(), doc);
        drop(g);
        tracing::info!("rundown {} ({}) created by {}", r.name, r.day, me.name);
        self.send(None, json!({ "t": "rundowns" }).to_string());
        self.bump();
        Ok(r)
    }

    /// Des sujets d'un conducteur recopiés à la fin d'un autre (brouillons, nouveaux identifiants).
    pub fn copy(&self, me: &User, to: &str, from: &str, ids: &[String]) -> ApiResult<usize> {
        if !me.can("newsroom.rundown") {
            return Err(fail(
                StatusCode::FORBIDDEN,
                "missing right: newsroom.rundown",
            ));
        }
        if to == from {
            return Err(fail(StatusCode::BAD_REQUEST, "same rundown"));
        }
        let now = crate::now_ms();
        let mut g = self.inner.lock().unwrap();
        let src = g.doc(from)?.clone();
        let picked: Vec<Story> = src
            .ordered()
            .into_iter()
            .filter(|s| ids.contains(&s.id))
            .cloned()
            .collect();
        if picked.is_empty() {
            return Err(fail(StatusCode::BAD_REQUEST, "nothing to copy"));
        }
        let doc = g.doc(to)?;
        if doc.stories.len() + picked.len() > crate::model::MAX_STORIES {
            return Err(fail(
                StatusCode::BAD_REQUEST,
                "too many stories in this rundown",
            ));
        }
        let mut copies = Vec::new();
        for s in &picked {
            let c = copy_story(s, to, me.shown(), now);
            doc.rundown.order.push(c.id.clone());
            doc.stories.push(c.clone());
            copies.push(c);
        }
        doc.rundown.rev += 1;
        doc.rundown.updated = now;
        let r = doc.rundown.clone();
        let entries: Vec<crate::audit::Entry> = copies
            .iter()
            .map(|c| crate::audit::Entry {
                at: now,
                rd: to.to_string(),
                story: c.id.clone(),
                slug: c.slug.clone(),
                by: me.shown().to_string(),
                what: "story.copy".into(),
                detail: json!({ "from": src.rundown.name }),
                ..Default::default()
            })
            .collect();
        g.store
            .batch(|t| {
                t.save_rundown(&r)?;
                copies.iter().try_for_each(|c| t.save_story(c))?;
                entries.iter().try_for_each(|e| t.add_audit(e))
            })
            .map_err(db)?;
        drop(g);
        let m = json!({ "t": "change", "rd": to, "rev": r.rev, "by": me.id, "stories": copies, "removed": [], "rundown": r });
        self.send(Some(to), m.to_string());
        self.send(None, json!({ "t": "rundowns" }).to_string());
        self.bump();
        Ok(copies.len())
    }

    /// Un sujet d'un conducteur, tel qu'il est.
    pub fn story(&self, rd: &str, id: &str) -> Option<crate::model::Story> {
        let mut g = self.inner.lock().unwrap();
        g.doc(rd)
            .ok()?
            .ordered()
            .into_iter()
            .find(|s| s.id == id)
            .cloned()
    }

    /// L'historique d'un conducteur, ou d'un de ses sujets.
    pub fn history(&self, rd: &str, story: Option<&str>) -> ApiResult<Vec<crate::audit::Entry>> {
        let mut g = self.inner.lock().unwrap();
        g.doc(rd)?;
        g.store.history(rd, story, 300).map_err(db)
    }

    pub fn delete(&self, me: &User, id: &str) -> ApiResult<()> {
        let mut g = self.inner.lock().unwrap();
        let name = g.doc(id)?.rundown.name.clone();
        g.store.delete_rundown(id).map_err(db)?;
        g.docs.remove(id);
        drop(g);
        tracing::info!("rundown {name} deleted by {}", me.name);
        self.send(None, json!({ "t": "rundowns" }).to_string());
        self.send(Some(id), json!({ "t": "deleted", "rd": id }).to_string());
        self.bump();
        Ok(())
    }

    /// Des changements d'un coup, dans l'ordre : tous ou aucun.
    pub fn apply(&self, me: &User, rd: &str, ops: Vec<Op>) -> ApiResult<Value> {
        let mut g = self.inner.lock().unwrap();
        // Les morceaux où quelqu'un d'autre écrit.
        let locked: Vec<(String, String, String)> = g
            .people
            .values()
            .filter(|p| p.id != me.id)
            .filter_map(|p| Some((p.story.clone()?, p.block.clone()?, p.name.clone())))
            .collect();
        // Celle du départ : un changement d'émission ne sert pas à valider dans le même envoi.
        let show = g.doc(rd)?.rundown.show.clone();
        let before = g.doc(rd)?.clone();
        let doc = g.doc(rd)?;
        let mut all = Change::default();
        let mut created = Vec::new();
        let mut entries = Vec::new();
        let now = crate::now_ms();
        for op in ops {
            // Les droits de ce qu'il change vraiment, puis les verrous : un refus défait tout.
            if let Err(e) = self
                .allow(me, &op, doc, &show)
                .and_then(|()| unlocked(&op, &locked))
            {
                *doc = before;
                return Err(e);
            }
            let entry = crate::audit::describe(&op, doc);
            match doc.apply(op, me.shown()) {
                Ok(ch) => {
                    if let Some(mut e) = entry {
                        if let Some(id) = ch.created.as_ref().filter(|_| e.story.is_empty()) {
                            if e.what == "story.add" {
                                e.story = id.clone();
                            }
                        }
                        // Its title after the change (a story just created or just named).
                        if e.slug.is_empty() && !e.story.is_empty() {
                            if let Some(st) = doc.story(&e.story) {
                                e.slug = st.slug.clone();
                            }
                        }
                        e.at = now;
                        e.rd = rd.to_string();
                        e.by = me.shown().to_string();
                        entries.push(e);
                    }
                    all.rundown |= ch.rundown;
                    for s in ch.stories {
                        if !all.stories.contains(&s) {
                            all.stories.push(s);
                        }
                    }
                    all.removed.extend(ch.removed);
                    created.extend(ch.created);
                }
                Err(e) => {
                    *doc = before;
                    return Err(fail(StatusCode::BAD_REQUEST, e));
                }
            }
        }
        all.stories.retain(|s| !all.removed.contains(s));
        let doc = doc.clone();
        let saved = g.store.batch(|t| {
            t.save_rundown(&doc.rundown)?;
            for id in &all.stories {
                if let Some(s) = doc.story(id) {
                    t.save_story(s)?;
                }
            }
            all.removed.iter().try_for_each(|id| t.delete_story(id))?;
            entries.iter().try_for_each(|e| t.add_audit(e))
        });
        if let Err(e) = saved {
            g.docs.insert(rd.to_string(), before);
            return Err(db(e));
        }
        let rev = doc.rundown.rev;
        let list_changed = before.rundown.name != doc.rundown.name
            || before.rundown.day != doc.rundown.day
            || before.rundown.start != doc.rundown.start
            || before.rundown.order.len() != doc.rundown.order.len();
        drop(g);
        let stories: Vec<_> = all.stories.iter().filter_map(|id| doc.story(id)).collect();
        let mut m = json!({ "t": "change", "rd": rd, "rev": rev, "by": me.id, "stories": stories, "removed": all.removed });
        if all.rundown {
            m["rundown"] = json!(doc.rundown);
        }
        self.send(Some(rd), m.to_string());
        if list_changed {
            self.send(None, json!({ "t": "rundowns" }).to_string());
        }
        self.bump();
        Ok(json!({ "rev": rev, "created": created }))
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Arc<Msg>> {
        self.tx.subscribe()
    }

    pub fn join(&self, me: &User) -> u64 {
        let mut g = self.inner.lock().unwrap();
        let conn = g.next;
        g.next += 1;
        g.people.insert(
            conn,
            Person {
                conn,
                id: me.id.clone(),
                name: me.shown().to_string(),
                rd: None,
                story: None,
                block: None,
            },
        );
        let p = g.presence();
        drop(g);
        self.send(None, p);
        conn
    }

    pub fn set_where(
        &self,
        conn: u64,
        rd: Option<String>,
        story: Option<String>,
        block: Option<String>,
    ) {
        let mut g = self.inner.lock().unwrap();
        let Some(p) = g.people.get_mut(&conn) else {
            return;
        };
        let block = if story.is_some() { block } else { None };
        if p.rd == rd && p.story == story && p.block == block {
            return;
        }
        (p.rd, p.story, p.block) = (rd, story, block);
        let m = g.presence();
        drop(g);
        self.send(None, m);
    }

    pub fn leave(&self, conn: u64) {
        let mut g = self.inner.lock().unwrap();
        if g.people.remove(&conn).is_some() {
            let m = g.presence();
            drop(g);
            self.send(None, m);
        }
    }

    #[cfg(test)]
    pub fn people(&self) -> Vec<Person> {
        self.inner
            .lock()
            .unwrap()
            .people
            .values()
            .cloned()
            .collect()
    }
}

/// Où en est le prompteur : le sujet à la ligne de lecture et la part déjà lue de ce sujet.
#[derive(Deserialize)]
pub struct Prompt {
    pub rd: String,
    #[serde(default)]
    pub story: String,
    #[serde(default)]
    pub at: f64,
    #[serde(default)]
    pub playing: bool,
    #[serde(default)]
    pub speed: u8,
    #[serde(default)]
    pub mirror: bool,
    /// La taille du texte (1 à 5 ; 0 : normale).
    #[serde(default)]
    pub size: u8,
}

#[derive(Deserialize)]
struct Where {
    t: String,
    #[serde(default)]
    rd: Option<String>,
    #[serde(default)]
    story: Option<String>,
    #[serde(default)]
    block: Option<String>,
}

pub async fn ws(
    State(app): State<Arc<App>>,
    me: User,
    up: WebSocketUpgrade,
) -> ApiResult<Response> {
    if !me.can("newsroom.access") {
        return Err(fail(
            StatusCode::FORBIDDEN,
            "missing right: newsroom.access",
        ));
    }
    Ok(up.on_upgrade(move |sock| run(app, me, sock)))
}

async fn run(app: Arc<App>, me: User, sock: WebSocket) {
    let (mut tx, mut rx) = sock.split();
    let mut sub = app.hub.subscribe();
    let conn = app.hub.join(&me);
    let can_write = me.can("newsroom.write");
    let can_prompt = me.can("newsroom.prompter");
    let mut rd: Option<String> = None;
    let mut ping = tokio::time::interval(Duration::from_secs(25));
    loop {
        tokio::select! {
            m = rx.next() => match m {
                Some(Ok(Message::Text(t))) => {
                    if let Ok(w) = serde_json::from_str::<Where>(&t) {
                        if w.t == "where" {
                            let opened = w.rd.is_some() && w.rd != rd;
                            rd = w.rd.clone();
                            app.hub.set_where(conn, w.rd, w.story, if can_write { w.block } else { None });
                            if let Some(last) = rd.as_deref().filter(|_| opened).and_then(|r| app.hub.last_prompt(r)) {
                                if tx.send(Message::Text(last.into())).await.is_err() {
                                    break;
                                }
                            }
                        } else if w.t == "prompt" && can_prompt {
                            if let Ok(p) = serde_json::from_str::<Prompt>(&t) {
                                if rd.as_deref() == Some(p.rd.as_str()) {
                                    app.hub.prompt(conn, &p);
                                }
                            }
                        }
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
            e = sub.recv() => match e {
                Ok(m) => {
                    if (m.rd.is_none() || m.rd == rd) && m.from != conn && tx.send(Message::Text(m.text.clone().into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if tx.send(Message::Text(json!({ "t": "resync" }).to_string().into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            _ = ping.tick() => {
                if tx.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
        }
    }
    app.hub.leave(conn);
}

/// Un sujet recopié dans `rd` : brouillon, nouveaux identifiants, états des éléments oubliés.
fn copy_story(s: &Story, rd: &str, by: &str, now: u64) -> Story {
    let mut c = s.clone();
    c.id = new_id("s");
    c.rundown = rd.to_string();
    c.status = "draft".into();
    c.updated = now;
    c.by = by.to_string();
    c.blocks = c
        .blocks
        .into_iter()
        .map(|mut b| {
            if let Some(m) = b.mos.as_mut() {
                m.status.clear();
            }
            Block {
                id: new_id("b"),
                ..b
            }
        })
        .collect();
    c
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::StoryFields;

    fn user(id: &str, rights: &[&str]) -> User {
        User {
            id: id.into(),
            name: id.into(),
            display: id.to_uppercase(),
            rights: Some(rights.iter().map(|s| s.to_string()).collect()),
            ..User::default()
        }
    }

    #[test]
    fn rights_locks_and_events() {
        let hub = Hub::new(Store::memory());
        let boss = user(
            "boss",
            &[
                "newsroom.access",
                "newsroom.write",
                "newsroom.rundown",
                "newsroom.validate",
            ],
        );
        let marc = user("marc", &["newsroom.access", "newsroom.write"]);
        let r = hub
            .create(
                &boss,
                NewRundown {
                    room: String::new(),
                    show: String::new(),
                    presenters: Vec::new(),
                    name: "JT 13H".into(),
                    day: "2026-12-05".into(),
                    start: 46800,
                    end: 48600,
                    from: None,
                    template: false,
                    fresh: None,
                },
            )
            .unwrap();
        let mut rx = hub.subscribe();
        let add = Op::AddStory {
            after: None,
            brk: false,
            seq: false,
            slug: "GRÈVE".into(),
            kind: "SUJET".into(),
            presenter: String::new(),
            plan: 90,
            text: "Bonjour".into(),
            on_air: Vec::new(),
            crew: Vec::new(),
            prep: false,
        };
        assert_eq!(
            hub.apply(&marc, &r.id, vec![add.clone()]).unwrap_err().0,
            StatusCode::FORBIDDEN
        );
        let out = hub.apply(&boss, &r.id, vec![add]).unwrap();
        let sid = out["created"][0].as_str().unwrap().to_string();
        let m = rx.try_recv().unwrap();
        assert_eq!(m.rd.as_deref(), Some(r.id.as_str()));
        assert!(m.text.contains("GRÈVE"));
        // Valider : un droit à part.
        let ok = Op::PatchStory {
            id: sid.clone(),
            fields: StoryFields {
                status: Some("ok".into()),
                ..StoryFields::default()
            },
        };
        assert_eq!(
            hub.apply(&marc, &r.id, vec![ok]).unwrap_err().0,
            StatusCode::FORBIDDEN
        );
        // Marc écrit dans le premier morceau : le chef ne peut pas le changer.
        let doc = hub.get(&r.id).unwrap();
        let bid = doc["stories"][0]["blocks"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let c = hub.join(&marc);
        hub.set_where(c, Some(r.id.clone()), Some(sid.clone()), Some(bid.clone()));
        let set = |t: &str| Op::SetBlock {
            story: sid.clone(),
            block: bid.clone(),
            text: Some(t.into()),
            cam: None,
        };
        assert_eq!(
            hub.apply(&boss, &r.id, vec![set("x")]).unwrap_err().0,
            StatusCode::CONFLICT
        );
        hub.apply(&marc, &r.id, vec![set("Bonjour à tous")])
            .unwrap();
        hub.leave(c);
        assert!(hub.people().is_empty());
        hub.apply(&boss, &r.id, vec![set("Bonsoir")]).unwrap();
        // Tous ou aucun.
        let bad = Op::DeleteStory { id: "nope".into() };
        assert!(hub.apply(&boss, &r.id, vec![set("perdu"), bad]).is_err());
        assert_eq!(
            hub.get(&r.id).unwrap()["stories"][0]["blocks"][0]["text"],
            "Bonsoir"
        );
        // Un conducteur repris d'un autre.
        let copy = hub
            .create(
                &boss,
                NewRundown {
                    room: String::new(),
                    show: String::new(),
                    presenters: Vec::new(),
                    name: "JT 13H".into(),
                    day: "2026-12-06".into(),
                    start: 46800,
                    end: 48600,
                    from: Some(r.id.clone()),
                    template: false,
                    fresh: None,
                },
            )
            .unwrap();
        let d = hub.get(&copy.id).unwrap();
        assert_eq!(
            (
                d["stories"][0]["slug"].as_str(),
                d["stories"][0]["status"].as_str()
            ),
            (Some("GRÈVE"), Some("draft"))
        );
        assert_eq!(hub.list(Some("2026-12-01")).unwrap().len(), 2);
        hub.delete(&boss, &r.id).unwrap();
        assert_eq!(hub.get(&r.id).unwrap_err().0, StatusCode::NOT_FOUND);
    }

    #[test]
    fn a_change_of_several_things_and_the_editors_in_chief() {
        let hub = Hub::new(Store::memory());
        let all = user("boss", &crate::rights::RIGHTS);
        let n = json!({ "name": "JT", "day": "2026-12-05", "show": "e1" });
        let r = hub
            .create(&all, serde_json::from_value(n).unwrap())
            .unwrap();
        let ops = |v: Value| serde_json::from_value::<Vec<Op>>(v).unwrap();
        let out = hub
            .apply(
                &all,
                &r.id,
                ops(json!([{ "op": "addStory", "slug": "UN" }])),
            )
            .unwrap();
        let sid = out["created"][0].as_str().unwrap().to_string();
        let code = |u: &User, v: Value| hub.apply(u, &r.id, ops(v)).err().map(|e| e.0.as_u16());
        let marc = user("marc", &["newsroom.access", "newsroom.write"]);
        let val = user("val", &["newsroom.access", "newsroom.validate"]);
        let patch = |f: Value| json!([{ "op": "patchStory", "id": sid, "fields": f }]);
        // Le titre et la validation d'un coup : les deux droits, et rien de fait sinon.
        let both = patch(json!({ "slug": "X", "status": "ok" }));
        assert_eq!(code(&marc, both.clone()), Some(403));
        assert_eq!(code(&val, both), Some(403));
        assert_eq!(hub.doc(&r.id).unwrap().story(&sid).unwrap().slug, "UN");
        // Une suite refusée en route : rien n'est gardé.
        let two = json!([
            { "op": "patchStory", "id": sid, "fields": { "slug": "X" } },
            { "op": "deleteStory", "id": sid },
        ]);
        assert_eq!(code(&marc, two), Some(403));
        assert_eq!(hub.doc(&r.id).unwrap().story(&sid).unwrap().slug, "UN");
        // Une émission avec ses rédacteurs en chef : eux seuls valident, même sans le droit ; et
        // changer l'émission du conducteur dans le même envoi n'y change rien.
        hub.set_chiefs(&[crate::shows::Show {
            id: "e1".into(),
            chiefs: vec!["Marc".into()],
            ..Default::default()
        }]);
        let ok = patch(json!({ "status": "ok" }));
        assert_eq!(code(&val, ok.clone()), Some(403));
        let around = json!([
            { "op": "patchRundown", "show": "" },
            { "op": "patchStory", "id": sid, "fields": { "status": "ok" } },
        ]);
        assert_eq!(code(&all, around), Some(403));
        assert_eq!(code(&marc, ok), None);
        // Retiré puis remis validé, tel quel : sans valider de nouveau.
        let was = hub.doc(&r.id).unwrap().story(&sid).unwrap().clone();
        let tidy = user("tidy", &["newsroom.access", "newsroom.rundown.delete"]);
        assert_eq!(
            code(&tidy, json!([{ "op": "deleteStory", "id": sid }])),
            None
        );
        assert_eq!(
            code(&tidy, json!([{ "op": "restoreStory", "story": was }])),
            None
        );
        assert_eq!(hub.doc(&r.id).unwrap().story(&sid).unwrap().status, "ok");
    }

    #[test]
    fn new_rundowns_and_their_presenters() {
        let hub = Hub::new(Store::memory());
        let boss = user("boss", &["newsroom.access", "newsroom.rundown"]);
        let mk = |json: serde_json::Value| {
            let mut n: NewRundown = serde_json::from_value(json).unwrap();
            n.fresh = Some("CAM".into());
            hub.create(&boss, n).unwrap()
        };
        // L'ancienne forme : un présentateur.
        let a = mk(json!({ "name": "JT", "day": "2026-12-05", "presenter": "Ada" }));
        assert_eq!(a.presenters, vec!["Ada"]);
        // Neuf : une séquence, puis un sujet vide (avec le présentateur).
        let st = hub
            .doc(&a.id)
            .unwrap()
            .ordered()
            .into_iter()
            .cloned()
            .collect::<Vec<_>>();
        assert_eq!(st.len(), 2);
        assert!(st[0].seq && st[0].slug == "Séquence" && st[0].blocks.is_empty());
        assert!(!st[1].bare() && st[1].slug.is_empty() && st[1].presenter == "Ada");
        assert_eq!(st[1].blocks.len(), 1);
        let b = mk(json!({ "name": "JT", "day": "2026-12-05", "presenters": ["Ada", "Lin"] }));
        assert_eq!(b.presenters, vec!["Ada", "Lin"]);
        // Repris d'un autre conducteur : ses présentateurs, sauf ceux donnés.
        let c = mk(json!({ "name": "JT", "day": "2026-12-06", "from": b.id }));
        assert_eq!(c.presenters, vec!["Ada", "Lin"]);
        // Repris : les mêmes lignes, rien d'ajouté.
        let bs = hub.doc(&b.id).unwrap().stories;
        let cs = hub.doc(&c.id).unwrap().stories;
        assert_eq!(bs.len(), cs.len());
        assert!(cs
            .iter()
            .zip(&bs)
            .all(|(x, y)| x.slug == y.slug && x.seq == y.seq));
        let d =
            mk(json!({ "name": "JT", "day": "2026-12-06", "from": b.id, "presenters": ["Max"] }));
        assert_eq!(d.presenters, vec!["Max"]);
        assert_eq!(
            hub.get(&b.id).unwrap()["rundown"]["presenters"],
            json!(["Ada", "Lin"])
        );
    }

    #[test]
    fn history_and_copy() {
        let hub = Hub::new(Store::memory());
        let boss = user(
            "boss",
            &["newsroom.access", "newsroom.write", "newsroom.rundown"],
        );
        let mk = |name: &str| {
            hub.create(
                &boss,
                NewRundown {
                    room: String::new(),
                    show: String::new(),
                    presenters: Vec::new(),
                    name: name.into(),
                    day: "2026-12-05".into(),
                    start: 46800,
                    end: 48600,
                    from: None,
                    template: false,
                    fresh: None,
                },
            )
            .unwrap()
        };
        let a = mk("JT 13H");
        let b = mk("JT 20H");
        let out = hub
            .apply(
                &boss,
                &a.id,
                vec![Op::AddStory {
                    after: None,
                    brk: false,
                    seq: false,
                    slug: "GRÈVE".into(),
                    kind: String::new(),
                    presenter: String::new(),
                    plan: 0,
                    text: String::new(),
                    on_air: Vec::new(),
                    crew: Vec::new(),
                    prep: false,
                }],
            )
            .unwrap();
        let sid = out["created"][0].as_str().unwrap().to_string();
        let set = |t: &str| Op::SetBlock {
            story: sid.clone(),
            block: hub.doc(&a.id).unwrap().story(&sid).unwrap().blocks[0]
                .id
                .clone(),
            text: Some(t.into()),
            cam: None,
        };
        hub.apply(&boss, &a.id, vec![set("Bonjour")]).unwrap();
        hub.apply(&boss, &a.id, vec![set("Bonjour à tous")])
            .unwrap();
        hub.apply(
            &boss,
            &a.id,
            vec![Op::PatchStory {
                id: sid.clone(),
                fields: StoryFields {
                    prep: Some(true),
                    assignee: Some("Léa".into()),
                    ..StoryFields::default()
                },
            }],
        )
        .unwrap();
        let h = hub.history(&a.id, Some(&sid)).unwrap();
        let whats: Vec<&str> = h.iter().map(|e| e.what.as_str()).collect();
        // Les deux retouches de texte n'en font qu'une.
        assert_eq!(whats, ["story.patch", "text", "story.add"]);
        assert_eq!(h[0].detail["assignee"], "Léa");
        assert!(hub.doc(&a.id).unwrap().on_air().is_empty());
        assert_eq!(
            hub.history(&a.id, None).unwrap().last().unwrap().what,
            "rundown.create"
        );
        assert_eq!(
            hub.copy(&boss, &b.id, &a.id, std::slice::from_ref(&sid))
                .unwrap(),
            1
        );
        let d = hub.doc(&b.id).unwrap();
        assert_eq!((d.stories.len(), d.stories[0].slug.as_str()), (1, "GRÈVE"));
        assert_ne!(d.stories[0].id, sid);
        assert_eq!(hub.history(&b.id, None).unwrap()[0].what, "story.copy");
        let marc = user("marc", &["newsroom.access", "newsroom.write"]);
        assert!(hub.copy(&marc, &b.id, &a.id, &[sid]).is_err());
    }
}
