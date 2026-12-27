//! Le disque : une base SQLite (`newsroom.db`) dans le dossier de l'appli. Un conducteur et
//! chacun de ses sujets y sont gardés en JSON ; l'écriture se fait à chaque changement.
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

use crate::audit::{Entry, KEEP_MS, MERGE_MS};
use crate::model::{Doc, Rundown, Story};

pub struct Store {
    db: Connection,
}

/// Un conducteur dans la liste (sans ses sujets).
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RundownInfo {
    pub id: String,
    pub name: String,
    pub day: String,
    pub start: u32,
    pub end: u32,
    pub stories: usize,
    pub updated: u64,
    pub template: bool,
    pub room: String,
    pub show: String,
    /// À l'antenne.
    pub air: bool,
    /// Envoyé en régie.
    pub sent: bool,
}

type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    format!("database: {e}")
}

impl Store {
    pub fn open(path: &Path) -> Res<Store> {
        let db = Connection::open(path).map_err(err)?;
        Self::init(db)
    }

    #[cfg(test)]
    pub fn memory() -> Store {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(db: Connection) -> Res<Store> {
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS rundowns (
               id TEXT PRIMARY KEY, day TEXT NOT NULL, start INTEGER NOT NULL, json TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS rundowns_day ON rundowns(day);
             CREATE TABLE IF NOT EXISTS stories (
               id TEXT PRIMARY KEY, rundown TEXT NOT NULL, json TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS stories_rundown ON stories(rundown);
             CREATE TABLE IF NOT EXISTS audit (
               id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, rd TEXT NOT NULL,
               story TEXT NOT NULL, by TEXT NOT NULL, what TEXT NOT NULL, json TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS audit_rd ON audit(rd, at);",
        )
        .map_err(err)?;
        Ok(Store { db })
    }

    /// Les conducteurs à partir de ce jour (tous sans jour) et les modèles, du plus proche au plus lointain.
    pub fn list(&self, from: Option<&str>) -> Res<Vec<RundownInfo>> {
        let mut q = self
            .db
            .prepare("SELECT json FROM rundowns WHERE day >= ?1 OR day = '' ORDER BY day, start")
            .map_err(err)?;
        let rows = q
            .query_map(params![from.unwrap_or("")], |r| r.get::<_, String>(0))
            .map_err(err)?;
        let mut out = Vec::new();
        for j in rows {
            if let Ok(r) = serde_json::from_str::<Rundown>(&j.map_err(err)?) {
                out.push(RundownInfo {
                    id: r.id,
                    name: r.name,
                    day: r.day,
                    start: r.start,
                    end: r.end,
                    stories: r.order.len(),
                    updated: r.updated,
                    template: r.template,
                    room: r.room,
                    show: r.show,
                    air: r.air.is_some(),
                    sent: r.mos,
                });
            }
        }
        Ok(out)
    }

    /// Les conducteurs envoyés aux appareils MOS.
    pub fn mos_ids(&self) -> Res<Vec<String>> {
        let mut q = self
            .db
            .prepare("SELECT id FROM rundowns WHERE json_extract(json, '$.mos') = 1")
            .map_err(err)?;
        let ids = q
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err);
        ids
    }

    pub fn load(&self, id: &str) -> Res<Option<Doc>> {
        let j: Option<String> = self
            .db
            .query_row(
                "SELECT json FROM rundowns WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let Some(j) = j else { return Ok(None) };
        let rundown: Rundown = serde_json::from_str(&j).map_err(err)?;
        let mut q = self
            .db
            .prepare("SELECT json FROM stories WHERE rundown = ?1")
            .map_err(err)?;
        let rows = q
            .query_map(params![id], |r| r.get::<_, String>(0))
            .map_err(err)?;
        let mut stories = Vec::new();
        for j in rows {
            match serde_json::from_str::<Story>(&j.map_err(err)?) {
                Ok(mut s) => {
                    s.migrate_people();
                    stories.push(s);
                }
                Err(e) => tracing::warn!("story of {id} unreadable: {e}"),
            }
        }
        Ok(Some(Doc {
            rundown,
            stories,
            ..Doc::default()
        }))
    }

    pub fn save_rundown(&self, r: &Rundown) -> Res<()> {
        let j = serde_json::to_string(r).map_err(err)?;
        self.db
            .execute(
                "INSERT INTO rundowns (id, day, start, json) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET day = ?2, start = ?3, json = ?4",
                params![r.id, r.day, r.start, j],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn save_story(&self, s: &Story) -> Res<()> {
        let j = serde_json::to_string(s).map_err(err)?;
        self.db
            .execute(
                "INSERT INTO stories (id, rundown, json) VALUES (?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET rundown = ?2, json = ?3",
                params![s.id, s.rundown, j],
            )
            .map_err(err)?;
        Ok(())
    }

    pub fn delete_story(&self, id: &str) -> Res<()> {
        self.db
            .execute("DELETE FROM stories WHERE id = ?1", params![id])
            .map_err(err)?;
        Ok(())
    }

    pub fn delete_rundown(&self, id: &str) -> Res<()> {
        self.db
            .execute("DELETE FROM stories WHERE rundown = ?1", params![id])
            .map_err(err)?;
        self.db
            .execute("DELETE FROM rundowns WHERE id = ?1", params![id])
            .map_err(err)?;
        Ok(())
    }

    /// Une ligne d'historique ; une retouche de texte rejoint la précédente de la même personne
    /// dans le même sujet si elle date de moins de deux minutes.
    pub fn add_audit(&self, e: &Entry) -> Res<()> {
        if e.what == "text" {
            let n = self
                .db
                .execute(
                    "UPDATE audit SET at = ?1 WHERE id = (SELECT id FROM audit WHERE rd = ?2 AND story = ?3
                       AND by = ?4 AND what = 'text' AND at >= ?5 ORDER BY at DESC LIMIT 1)",
                    params![e.at as i64, e.rd, e.story, e.by, e.at.saturating_sub(MERGE_MS) as i64],
                )
                .map_err(err)?;
            if n > 0 {
                return Ok(());
            }
        }
        self.db
            .execute(
                "INSERT INTO audit (at, rd, story, by, what, json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    e.at as i64,
                    e.rd,
                    e.story,
                    e.by,
                    e.what,
                    serde_json::to_string(e).map_err(err)?
                ],
            )
            .map_err(err)?;
        Ok(())
    }

    /// L'historique d'un conducteur (ou d'un de ses sujets), le plus récent d'abord.
    pub fn history(&self, rd: &str, story: Option<&str>, limit: usize) -> Res<Vec<Entry>> {
        let mut q = self
            .db
            .prepare(
                "SELECT id, at, json FROM audit WHERE rd = ?1 AND (?2 = '' OR story = ?2)
                 ORDER BY at DESC, id DESC LIMIT ?3",
            )
            .map_err(err)?;
        let rows = q
            .query_map(params![rd, story.unwrap_or(""), limit as i64], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(err)?;
        let mut out = Vec::new();
        for row in rows {
            let (id, at, j) = row.map_err(err)?;
            if let Ok(mut e) = serde_json::from_str::<Entry>(&j) {
                e.id = id;
                e.at = at as u64;
                out.push(e);
            }
        }
        Ok(out)
    }

    /// Oublie l'historique de plus de 90 jours.
    pub fn prune_audit(&self, now: u64) -> Res<()> {
        self.db
            .execute(
                "DELETE FROM audit WHERE at < ?1",
                params![now.saturating_sub(KEEP_MS) as i64],
            )
            .map_err(err)?;
        Ok(())
    }

    /// Plusieurs écritures d'un coup (un changement qui touche le conducteur et ses sujets).
    pub fn batch<T>(&mut self, f: impl FnOnce(&Store) -> Res<T>) -> Res<T> {
        self.db.execute_batch("BEGIN").map_err(err)?;
        match f(self) {
            Ok(v) => {
                self.db.execute_batch("COMMIT").map_err(err)?;
                Ok(v)
            }
            Err(e) => {
                let _ = self.db.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_rundown_keeps_its_presenter() {
        let st = Store::memory();
        st.db
            .execute(
                "INSERT INTO rundowns (id, day, start, json) VALUES ('r0', '2026-12-01', 0, ?1)",
                params![r#"{"id":"r0","name":"JT","day":"2026-12-01","presenter":"Ada"}"#],
            )
            .unwrap();
        let d = st.load("r0").unwrap().unwrap();
        assert_eq!(d.rundown.presenters, vec!["Ada".to_string()]);
    }

    #[test]
    fn roundtrip() {
        let mut st = Store::memory();
        let r = Rundown {
            id: "r1".into(),
            name: "JT 13H".into(),
            day: "2026-12-05".into(),
            start: 46800,
            order: vec!["s1".into()],
            ..Rundown::default()
        };
        let s = Story {
            id: "s1".into(),
            rundown: "r1".into(),
            slug: "OUVERTURE".into(),
            ..Story::default()
        };
        st.batch(|t| {
            t.save_rundown(&r)?;
            t.save_story(&s)
        })
        .unwrap();
        let d = st.load("r1").unwrap().unwrap();
        assert_eq!((d.rundown.name.as_str(), d.stories.len()), ("JT 13H", 1));
        assert_eq!(st.list(Some("2026-12-05")).unwrap().len(), 1);
        assert_eq!(st.list(Some("2026-12-06")).unwrap().len(), 0);
        st.delete_rundown("r1").unwrap();
        assert!(st.load("r1").unwrap().is_none());
    }
}
