//! L'annuaire de la rédaction : présentateurs, journalistes, invités, équipe technique, avec leur
//! fonction (celle des synthés) ; repris dans les sujets, le planning et les éléments.
//!
//! - `GET /api/people` : tous, par nom ;
//! - `POST /api/people`, `PUT /api/people/{id}` (droit `newsroom.people`), `DELETE
//!   /api/people/{id}` (droit `newsroom.people.delete`) ; chaque changement est dit à tous
//!   (`{"t":"directory"}`).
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

/// Les rôles, dans l'ordre de l'annuaire.
pub const ROLES: [&str; 4] = ["presenter", "journalist", "guest", "crew"];
/// Combien l'annuaire en garde au plus.
const MAX: usize = 5000;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub role: String,
    /// La fonction, telle que dans un synthé (« Ministre de l'Économie »).
    pub title: String,
    pub phone: String,
    /// L'e-mail (proposé pour une invitation Call).
    pub email: String,
    pub notes: String,
    pub updated: u64,
}

impl Person {
    fn clean(&mut self) -> Result<(), String> {
        let cut = |s: &str, n: usize| -> String { s.trim().chars().take(n).collect() };
        self.name = cut(&self.name, 80);
        if self.name.is_empty() {
            return Err("a person needs a name".into());
        }
        if !ROLES.contains(&self.role.as_str()) {
            self.role = "guest".into();
        }
        self.title = cut(&self.title, 160);
        self.phone = cut(&self.phone, 40);
        self.email = cut(&self.email, 200);
        self.notes = self.notes.chars().take(2000).collect();
        Ok(())
    }
}

pub struct People {
    db: Mutex<Connection>,
}

fn err(e: impl std::fmt::Display) -> String {
    format!("database: {e}")
}

impl People {
    pub fn open(path: &std::path::Path) -> Result<People, String> {
        Self::init(Connection::open(path).map_err(err)?)
    }

    #[cfg(test)]
    pub fn memory() -> People {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(db: Connection) -> Result<People, String> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, json TEXT NOT NULL);",
        )
        .map_err(err)?;
        Ok(People { db: Mutex::new(db) })
    }

    pub fn all(&self) -> Result<Vec<Person>, String> {
        let db = self.db.lock().unwrap();
        let mut q = db.prepare("SELECT json FROM people").map_err(err)?;
        let rows = q.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
        let mut out: Vec<Person> = rows
            .filter_map(|j| j.ok().and_then(|j| serde_json::from_str(&j).ok()))
            .collect();
        out.sort_by_key(|p| p.name.to_lowercase());
        Ok(out)
    }

    fn count(&self) -> Result<usize, String> {
        self.db
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM people", [], |r| r.get::<_, i64>(0))
            .map(|n| n as usize)
            .map_err(err)
    }

    fn exists(&self, id: &str) -> Result<bool, String> {
        self.db
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM people WHERE id = ?1",
                params![id],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n > 0)
            .map_err(err)
    }

    pub fn put(&self, p: &Person) -> Result<(), String> {
        self.db
            .lock()
            .unwrap()
            .execute(
                "INSERT OR REPLACE INTO people (id, json) VALUES (?1, ?2)",
                params![p.id, serde_json::to_string(p).unwrap_or_default()],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.db
            .lock()
            .unwrap()
            .execute("DELETE FROM people WHERE id = ?1", params![id])
            .map_err(err)?;
        Ok(())
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/people", get(list).post(create))
        .route("/api/people/{id}", put(update).delete(remove))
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
    s.hub.notify(json!({ "t": "directory" }).to_string());
}

async fn list(State(s): State<Arc<App>>, me: User) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    Ok(Json(json!({ "people": s.people.all().map_err(db)? })))
}

async fn create(
    State(s): State<Arc<App>>,
    me: User,
    Json(mut p): Json<Person>,
) -> ApiResult<Json<Person>> {
    need(&me, "newsroom.people")?;
    if s.people.count().map_err(db)? >= MAX {
        return Err((StatusCode::BAD_REQUEST, "the directory is full".into()));
    }
    p.id = new_id("h");
    p.updated = crate::now_ms();
    p.clean().map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    s.people.put(&p).map_err(db)?;
    told(&s);
    Ok(Json(p))
}

async fn update(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Json(mut p): Json<Person>,
) -> ApiResult<Json<Person>> {
    need(&me, "newsroom.people")?;
    if !s.people.exists(&id).map_err(db)? {
        return Err((StatusCode::NOT_FOUND, "no such person".into()));
    }
    p.id = id;
    p.updated = crate::now_ms();
    p.clean().map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    s.people.put(&p).map_err(db)?;
    told(&s);
    Ok(Json(p))
}

async fn remove(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    need(&me, "newsroom.people.delete")?;
    s.people.delete(&id).map_err(db)?;
    told(&s);
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory() {
        let ps = People::memory();
        let mut p = Person {
            id: "h1".into(),
            name: "  Claire Martin ".into(),
            role: "boss".into(),
            ..Person::default()
        };
        p.clean().unwrap();
        assert_eq!(
            (p.name.as_str(), p.role.as_str()),
            ("Claire Martin", "guest")
        );
        ps.put(&p).unwrap();
        ps.put(&Person {
            id: "h2".into(),
            name: "Ada".into(),
            ..Person::default()
        })
        .unwrap();
        let all = ps.all().unwrap();
        assert_eq!(all[0].name, "Ada");
        assert!(ps.exists("h1").unwrap());
        ps.delete("h1").unwrap();
        assert_eq!(ps.count().unwrap(), 1);
        assert!(Person::default().clean().is_err());
    }
}
