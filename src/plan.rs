//! Le planning : les sujets à couvrir, jour par jour, du premier jet au sujet prêt (idée, affecté,
//! en tournage, prêt), avec leur lieu, leur équipe, leurs journalistes et s'il y a un duplex.
//!
//! - `GET /api/plans?day=` : ceux d'un jour ; `?from=&to=` : ceux de plusieurs (31 au plus) ;
//! - `POST /api/plans`, `PUT /api/plans/{id}`, `DELETE /api/plans/{id}` (droit
//!   `newsroom.plan`) ; chaque changement est dit à tous (`{"t":"plans","day":…}`).
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, put},
    Json, Router,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

use crate::{
    model::{new_id, valid_day},
    user::User,
    ApiResult, App,
};

/// Les étapes, dans l'ordre des colonnes.
pub const STAGES: [&str; 4] = ["idea", "assigned", "shooting", "ready"];

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    pub id: String,
    pub day: String,
    pub slug: String,
    /// L'heure du rendez-vous (« HH:MM » ; vide : aucune).
    #[serde(default)]
    pub time: String,
    pub place: String,
    /// L'équipe de tournage (caméra, moyens).
    pub team: String,
    /// Les journalistes.
    pub people: Vec<String>,
    pub stage: String,
    /// Un duplex est prévu.
    pub live: bool,
    pub notes: String,
    /// Le sujet du conducteur fait à partir de celui-ci (vide : aucun).
    pub story: String,
    pub rundown: String,
    pub rundown_name: String,
    pub created: u64,
    pub updated: u64,
    pub by: String,
}

impl Plan {
    /// Remet un sujet dans ses bornes ; refuse ce qui ne se garde pas.
    fn clean(&mut self) -> Result<(), String> {
        let cut = |s: &str, n: usize| -> String { s.trim().chars().take(n).collect() };
        if !valid_day(&self.day) {
            return Err("day: AAAA-MM-JJ".into());
        }
        self.slug = cut(&self.slug, 200);
        if self.slug.is_empty() {
            return Err("a planned story needs a title".into());
        }
        let t = self.time.trim();
        let ok = t.len() == 5
            && t.as_bytes()[2] == b':'
            && t[..2].parse::<u8>().is_ok_and(|h| h < 24)
            && t[3..].parse::<u8>().is_ok_and(|m| m < 60);
        self.time = if ok { t.to_string() } else { String::new() };
        self.place = cut(&self.place, 120);
        self.team = cut(&self.team, 120);
        self.notes = self.notes.chars().take(10_000).collect();
        self.story = cut(&self.story, 40);
        self.rundown = cut(&self.rundown, 40);
        self.rundown_name = cut(&self.rundown_name, 120);
        self.people = self
            .people
            .iter()
            .map(|p| cut(p, 60))
            .filter(|p| !p.is_empty())
            .take(12)
            .collect();
        if !STAGES.contains(&self.stage.as_str()) {
            self.stage = STAGES[0].into();
        }
        Ok(())
    }
}

/// Les sujets du planning, sur le disque (la base de Newsroom, table `plans`).
pub struct Plans {
    db: Mutex<Connection>,
}

fn err(e: impl std::fmt::Display) -> String {
    format!("database: {e}")
}

impl Plans {
    pub fn open(path: &std::path::Path) -> Result<Plans, String> {
        Self::init(Connection::open(path).map_err(err)?)
    }

    #[cfg(test)]
    pub fn memory() -> Plans {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(db: Connection) -> Result<Plans, String> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, day TEXT NOT NULL, json TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS plans_day ON plans(day);",
        )
        .map_err(err)?;
        Ok(Plans { db: Mutex::new(db) })
    }

    /// Ceux des jours `from` à `to` (compris).
    pub fn days(&self, from: &str, to: &str) -> Result<Vec<Plan>, String> {
        let db = self.db.lock().unwrap();
        let mut q = db
            .prepare("SELECT json FROM plans WHERE day >= ?1 AND day <= ?2")
            .map_err(err)?;
        let rows = q
            .query_map(params![from, to], |r| r.get::<_, String>(0))
            .map_err(err)?;
        let mut out: Vec<Plan> = rows
            .filter_map(|j| j.ok().and_then(|j| serde_json::from_str(&j).ok()))
            .collect();
        // Par jour, puis par heure (sans heure : à la fin), puis dans l'ordre de création.
        out.sort_by(|a, b| {
            a.day
                .cmp(&b.day)
                .then(a.time.is_empty().cmp(&b.time.is_empty()))
                .then(a.time.cmp(&b.time))
                .then(a.created.cmp(&b.created))
        });
        Ok(out)
    }

    pub fn get(&self, id: &str) -> Result<Option<Plan>, String> {
        let db = self.db.lock().unwrap();
        let j: Option<String> = db
            .query_row("SELECT json FROM plans WHERE id = ?1", params![id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        Ok(j.and_then(|j| serde_json::from_str(&j).ok()))
    }

    pub fn put(&self, p: &Plan) -> Result<(), String> {
        self.db
            .lock()
            .unwrap()
            .execute(
                "INSERT OR REPLACE INTO plans (id, day, json) VALUES (?1, ?2, ?3)",
                params![p.id, p.day, serde_json::to_string(p).unwrap_or_default()],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.db
            .lock()
            .unwrap()
            .execute("DELETE FROM plans WHERE id = ?1", params![id])
            .map_err(err)?;
        Ok(())
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/plans", get(list).post(create))
        .route("/api/plans/{id}", put(update).delete(remove))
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

fn told(s: &App, day: &str) {
    s.hub
        .notify(json!({ "t": "plans", "day": day }).to_string());
}

#[derive(Deserialize)]
struct DayQ {
    #[serde(default)]
    day: String,
    #[serde(default)]
    from: String,
    #[serde(default)]
    to: String,
}

/// Les jours d'écart entre deux dates valides (AAAA-MM-JJ).
fn span(from: &str, to: &str) -> i64 {
    let n = |d: &str| -> i64 {
        let p: Vec<i64> = d.split('-').filter_map(|x| x.parse().ok()).collect();
        let (y, m, d) = (p[0], p[1], p[2]);
        let y = if m <= 2 { y - 1 } else { y };
        let era = y.div_euclid(400);
        let yoe = y - era * 400;
        let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
        era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy
    };
    n(to) - n(from)
}

async fn list(
    State(s): State<Arc<App>>,
    me: User,
    Query(q): Query<DayQ>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    let (from, to) = if q.day.is_empty() {
        (q.from, q.to)
    } else {
        (q.day.clone(), q.day)
    };
    if !valid_day(&from) || !valid_day(&to) {
        return Err((StatusCode::BAD_REQUEST, "day: AAAA-MM-JJ".into()));
    }
    if !(0..31).contains(&span(&from, &to)) {
        return Err((StatusCode::BAD_REQUEST, "31 days at most".into()));
    }
    Ok(Json(
        json!({ "plans": s.plans.days(&from, &to).map_err(db)? }),
    ))
}

async fn create(
    State(s): State<Arc<App>>,
    me: User,
    Json(mut p): Json<Plan>,
) -> ApiResult<Json<Plan>> {
    need(&me, "newsroom.plan")?;
    let now = crate::now_ms();
    p.id = new_id("p");
    p.created = now;
    p.updated = now;
    p.by = me.shown().to_string();
    p.clean().map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    s.plans.put(&p).map_err(db)?;
    told(&s, &p.day);
    Ok(Json(p))
}

async fn update(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Json(mut p): Json<Plan>,
) -> ApiResult<Json<Plan>> {
    need(&me, "newsroom.plan")?;
    let old = s
        .plans
        .get(&id)
        .map_err(db)?
        .ok_or((StatusCode::NOT_FOUND, "no such planned story".to_string()))?;
    p.id = id;
    p.created = old.created;
    p.updated = crate::now_ms();
    p.by = me.shown().to_string();
    p.clean().map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    s.plans.put(&p).map_err(db)?;
    told(&s, &p.day);
    if old.day != p.day {
        told(&s, &old.day);
    }
    Ok(Json(p))
}

async fn remove(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    need(&me, "newsroom.plan")?;
    if let Some(p) = s.plans.get(&id).map_err(db)? {
        s.plans.delete(&id).map_err(db)?;
        told(&s, &p.day);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_by_day() {
        let ps = Plans::memory();
        let mut p = Plan {
            id: "p1".into(),
            day: "2026-12-05".into(),
            slug: "  Tempête Élise · Brest ".into(),
            stage: "nope".into(),
            people: vec!["Thomas".into(), " ".into()],
            ..Plan::default()
        };
        p.clean().unwrap();
        assert_eq!(p.slug, "Tempête Élise · Brest");
        assert_eq!(p.stage, "idea");
        assert_eq!(p.people, ["Thomas"]);
        ps.put(&p).unwrap();
        assert_eq!(ps.days("2026-12-05", "2026-12-05").unwrap().len(), 1);
        assert_eq!(ps.days("2026-11-30", "2026-12-06").unwrap().len(), 1);
        assert!(ps.days("2026-12-06", "2026-12-12").unwrap().is_empty());
        assert_eq!(span("2026-11-30", "2026-12-06"), 6);
        assert_eq!(span("2026-12-28", "2027-01-03"), 6);
        ps.delete("p1").unwrap();
        assert!(ps.get("p1").unwrap().is_none());
        let mut bad = Plan {
            day: "5/12".into(),
            slug: "x".into(),
            ..Plan::default()
        };
        assert!(bad.clean().is_err());
    }
}
