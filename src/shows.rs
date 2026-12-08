//! Les émissions : ce qui revient d'une édition à l'autre (nom, logo, horaire, jours, régie,
//! présentateurs, trame de conducteur, modèles Graphics, lecteurs vidéo, jingles). Un conducteur
//! créé pour une émission en reprend tout.
//!
//! - `GET /api/shows` : toutes, par horaire ;
//! - `POST /api/shows`, `PUT /api/shows/{id}`, `DELETE /api/shows/{id}` (droit `newsroom.manage`) ;
//!   chaque changement est dit à tous (`{"t":"shows"}`).
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, put},
    Json, Router,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

use crate::{model::new_id, user::User, ApiResult, App};

/// Combien d'émissions au plus.
const MAX: usize = 200;
/// La taille d'un logo (une image en `data:`).
const MAX_LOGO: usize = 400_000;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Show {
    pub id: String,
    pub name: String,
    /// Son logo, une image en `data:image/…` (vide : ses initiales).
    pub logo: String,
    /// Début et fin à l'antenne, en secondes depuis minuit.
    pub start: u32,
    pub end: u32,
    /// Les jours de diffusion, du lundi au dimanche.
    pub days: Vec<bool>,
    /// La régie qui la produit.
    pub room: String,
    /// Les présentateurs, le premier par défaut.
    pub presenters: Vec<String>,
    /// La trame : le modèle de conducteur repris par chaque édition.
    pub template: String,
    /// Les modèles Graphics proposés (leurs objets, `graphics:<projet>/<modèle>` ; vide : tous).
    pub graphics: Vec<String>,
    /// Les lecteurs vidéo (`<connecteur>/<canal>`).
    pub players: Vec<String>,
    /// Les rédacteurs en chef (noms de l'annuaire) : eux seuls valident les sujets.
    pub chiefs: Vec<String>,
    /// Les habillages vont aux appareils dans une playlist par page (sinon une seule). Sans valeur
    /// (une émission d'avant) : ce que chaque conducteur avait gardé.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gfx_pages: Option<bool>,
    /// Ses jingles (vidéos et sons), proposés dans ses conducteurs.
    pub jingles: Vec<ShowJingle>,
    pub updated: u64,
}

/// Un jingle d'une émission : une vidéo ou un son, l'`<item>` qu'il devient dans un conducteur.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ShowJingle {
    pub id: String,
    /// `VIDEO` ou `AUDIO`.
    pub kind: String,
    pub slug: String,
    pub xml: String,
    /// Sa durée (s), tirée de l'élément.
    pub secs: u32,
}

/// Les jingles d'une émission au plus, et la taille de chacun.
const MAX_JINGLES: usize = 60;
const MAX_JINGLE_XML: usize = 20_000;

impl Show {
    fn clean(&mut self) -> Result<(), String> {
        let cut = |s: &str, n: usize| -> String { s.trim().chars().take(n).collect() };
        self.name = cut(&self.name, 120);
        if self.name.is_empty() {
            return Err("a show needs a name".into());
        }
        if !self.logo.is_empty()
            && (!self.logo.starts_with("data:image/") || self.logo.len() > MAX_LOGO)
        {
            return Err("the logo is an image of 300 KB at most".into());
        }
        self.start = self.start.min(86399);
        self.end = self.end.min(2 * 86400);
        if self.end <= self.start {
            self.end = self.start + 30 * 60;
        }
        self.days.resize(7, false);
        self.room = cut(&self.room, 60);
        self.template = cut(&self.template, 80);
        let list = |l: &mut Vec<String>, n: usize| {
            let mut seen = Vec::new();
            for x in l.iter().map(|x| cut(x, 200)).filter(|x| !x.is_empty()) {
                if !seen.contains(&x) && seen.len() < n {
                    seen.push(x);
                }
            }
            *l = seen;
        };
        list(&mut self.presenters, 20);
        list(&mut self.graphics, 200);
        list(&mut self.players, 40);
        list(&mut self.chiefs, 20);
        let mut jingles = Vec::new();
        for mut j in std::mem::take(&mut self.jingles) {
            j.kind = j.kind.trim().to_ascii_uppercase();
            if (j.kind != "VIDEO" && j.kind != "AUDIO") || j.xml.len() > MAX_JINGLE_XML {
                continue;
            }
            let Ok(item) = crate::mos::proto::parse_item(&j.xml) else {
                continue;
            };
            if item.obj_id.is_empty() || jingles.len() >= MAX_JINGLES {
                continue;
            }
            j.slug = cut(
                if j.slug.trim().is_empty() {
                    &item.slug
                } else {
                    &j.slug
                },
                200,
            );
            let len = if item.ed_dur > 0 {
                item.ed_dur
            } else {
                item.dur
            };
            let tb = u64::from(item.tb.max(1));
            j.secs = u32::try_from((len + tb / 2) / tb).unwrap_or(0);
            if j.id.trim().is_empty() || jingles.iter().any(|x: &ShowJingle| x.id == j.id) {
                j.id = new_id("j");
            }
            j.id = cut(&j.id, 40);
            jingles.push(j);
        }
        self.jingles = jingles;
        Ok(())
    }
}

pub struct Shows {
    db: Mutex<Connection>,
}

fn err(e: impl std::fmt::Display) -> String {
    format!("database: {e}")
}

impl Shows {
    pub fn open(path: &std::path::Path) -> Result<Shows, String> {
        Self::init(Connection::open(path).map_err(err)?)
    }

    #[cfg(test)]
    pub fn memory() -> Shows {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(db: Connection) -> Result<Shows, String> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS shows (id TEXT PRIMARY KEY, json TEXT NOT NULL);",
        )
        .map_err(err)?;
        Ok(Shows { db: Mutex::new(db) })
    }

    pub fn all(&self) -> Result<Vec<Show>, String> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT json FROM shows").map_err(err)?;
        let rows = q.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
        let mut out: Vec<Show> = rows
            .filter_map(|j| j.ok().and_then(|j| serde_json::from_str(&j).ok()))
            .collect();
        out.sort_by_key(|a| (a.start, a.name.to_lowercase()));
        Ok(out)
    }

    pub fn get(&self, id: &str) -> Result<Option<Show>, String> {
        Ok(self.all()?.into_iter().find(|s| s.id == id))
    }

    pub fn put(&self, s: &Show) -> Result<(), String> {
        self.db
            .lock()
            .unwrap()
            .execute(
                "INSERT OR REPLACE INTO shows (id, json) VALUES (?1, ?2)",
                params![s.id, serde_json::to_string(s).unwrap_or_default()],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.db
            .lock()
            .unwrap()
            .execute("DELETE FROM shows WHERE id = ?1", params![id])
            .map_err(err)?;
        Ok(())
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/shows", get(list).post(create))
        .route("/api/shows/{id}", put(update).delete(remove))
}

fn need(me: &User, right: &str) -> ApiResult<()> {
    if me.can(right) {
        Ok(())
    } else {
        Err((StatusCode::FORBIDDEN, format!("missing right: {right}")))
    }
}

fn db(e: String) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e)
}

fn told(s: &App) {
    if let Ok(all) = s.shows.all() {
        s.hub.set_chiefs(&all);
    }
    s.hub.notify(json!({ "t": "shows" }).to_string());
}

async fn list(State(s): State<Arc<App>>, me: User) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    Ok(Json(json!({ "shows": s.shows.all().map_err(db)? })))
}

async fn create(
    State(s): State<Arc<App>>,
    me: User,
    Json(mut x): Json<Show>,
) -> ApiResult<Json<Show>> {
    need(&me, "newsroom.manage")?;
    if s.shows.all().map_err(db)?.len() >= MAX {
        return Err((StatusCode::BAD_REQUEST, "too many shows".into()));
    }
    x.id = new_id("e");
    x.updated = crate::now_ms();
    x.clean().map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    s.shows.put(&x).map_err(db)?;
    told(&s);
    Ok(Json(x))
}

async fn update(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Json(mut x): Json<Show>,
) -> ApiResult<Json<Show>> {
    need(&me, "newsroom.manage")?;
    if s.shows.get(&id).map_err(db)?.is_none() {
        return Err((StatusCode::NOT_FOUND, "no such show".into()));
    }
    x.id = id;
    x.updated = crate::now_ms();
    x.clean().map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    s.shows.put(&x).map_err(db)?;
    told(&s);
    Ok(Json(x))
}

async fn remove(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    need(&me, "newsroom.manage")?;
    s.shows.delete(&id).map_err(db)?;
    told(&s);
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_jingles_of_a_show() {
        let j = |id: &str, kind: &str, xml: &str| ShowJingle {
            id: id.into(),
            kind: kind.into(),
            xml: xml.into(),
            ..ShowJingle::default()
        };
        let ok = "<item><itemSlug>Générique</itemSlug><objID>air:gen</objID><mosID>strata.mos</mosID><objDur>250</objDur><objTB>25</objTB></item>";
        let mut s = Show {
            name: "JT".into(),
            jingles: vec![
                j("x", "video", ok),
                j("x", "AUDIO", ok),
                j("", "CG", ok),
                j("", "VIDEO", "<item><objID></objID></item>"),
                j("", "VIDEO", "pas du XML"),
            ],
            ..Show::default()
        };
        s.clean().unwrap();
        assert_eq!(s.jingles.len(), 2);
        assert_eq!(
            (
                s.jingles[0].kind.as_str(),
                s.jingles[0].slug.as_str(),
                s.jingles[0].secs
            ),
            ("VIDEO", "Générique", 10)
        );
        assert_ne!(s.jingles[0].id, s.jingles[1].id);
    }

    #[test]
    fn shows() {
        let all = Shows::memory();
        let mut s = Show {
            id: "e1".into(),
            name: " JT 20H ".into(),
            start: 72000,
            end: 0,
            presenters: vec!["Ada".into(), "Ada".into(), " ".into(), "Lin".into()],
            ..Show::default()
        };
        s.clean().unwrap();
        assert_eq!(
            (s.name.as_str(), s.end, s.days.len(), s.presenters.len()),
            ("JT 20H", 73800, 7, 2)
        );
        all.put(&s).unwrap();
        assert_eq!(all.get("e1").unwrap().unwrap().name, "JT 20H");
        s.logo = "javascript:x".into();
        assert!(s.clean().is_err());
        all.delete("e1").unwrap();
        assert!(all.all().unwrap().is_empty());
        assert!(Show::default().clean().is_err());
    }
}
