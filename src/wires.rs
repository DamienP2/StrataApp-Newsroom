//! Les dépêches : les flux RSS ou Atom des agences (Strata Core › Newsroom › Dépêches), relus
//! chaque minute ; les nouvelles sont gardées sept jours et dites à tous (`{"t":"wires","n":…}`).
//! Une dépêche dont le titre commence par FLASH, URGENT ou ALERTE est marquée comme telle.
//!
//! - `GET /api/wires?q=&source=` : les plus récentes d'abord.
use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use crate::{user::User, ApiResult, App, Feed};

/// Combien de temps une dépêche est gardée.
const KEEP_MS: u64 = 7 * 86_400_000;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Wire {
    pub id: String,
    /// Le nom du flux (AFP, Reuters…).
    pub source: String,
    /// Sa date (ms Unix).
    pub at: u64,
    pub title: String,
    pub body: String,
    pub link: String,
    /// `FLASH`, `URGENT`, `ALERTE` ou rien.
    pub pri: String,
}

pub struct Wires {
    db: Mutex<Connection>,
    /// L'erreur de chaque flux (par adresse), pour ne la dire qu'une fois.
    errors: Mutex<HashMap<String, String>>,
}

fn err(e: impl std::fmt::Display) -> String {
    format!("database: {e}")
}

impl Wires {
    pub fn open(path: &std::path::Path) -> Result<Wires, String> {
        Self::init(Connection::open(path).map_err(err)?)
    }

    #[cfg(test)]
    pub fn memory() -> Wires {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(db: Connection) -> Result<Wires, String> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS wires (
               id TEXT PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL,
               title TEXT NOT NULL, body TEXT NOT NULL, json TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS wires_at ON wires(at);",
        )
        .map_err(err)?;
        Ok(Wires {
            db: Mutex::new(db),
            errors: Mutex::default(),
        })
    }

    /// Garde les dépêches qu'on n'a pas encore ; dit combien sont nouvelles.
    pub fn add(&self, list: &[Wire]) -> Result<usize, String> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(err)?;
        let mut n = 0;
        for w in list {
            n += tx
                .execute(
                    "INSERT OR IGNORE INTO wires (id, at, source, title, body, json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![w.id, w.at as i64, w.source, w.title, w.body, serde_json::to_string(w).unwrap_or_default()],
                )
                .map_err(err)?;
        }
        tx.execute(
            "DELETE FROM wires WHERE at < ?1",
            params![crate::now_ms().saturating_sub(KEEP_MS) as i64],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(n)
    }

    /// Les plus récentes d'abord (300 au plus), qui contiennent `q`, de ce flux.
    pub fn list(&self, q: &str, source: &str) -> Result<Vec<Wire>, String> {
        let db = self.db.lock().unwrap();
        let like = format!(
            "%{}%",
            q.trim()
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        let mut st = db
            .prepare(
                "SELECT json FROM wires WHERE (title LIKE ?1 ESCAPE '\\' OR body LIKE ?1 ESCAPE '\\')
                 AND (?2 = '' OR source = ?2) ORDER BY at DESC LIMIT 300",
            )
            .map_err(err)?;
        let rows = st
            .query_map(params![like, source], |r| r.get::<_, String>(0))
            .map_err(err)?;
        Ok(rows
            .filter_map(|j| j.ok().and_then(|j| serde_json::from_str(&j).ok()))
            .collect())
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/api/wires", get(list))
}

#[derive(Deserialize)]
struct ListQ {
    #[serde(default)]
    q: String,
    #[serde(default)]
    source: String,
}

async fn list(
    State(s): State<Arc<App>>,
    me: User,
    Query(q): Query<ListQ>,
) -> ApiResult<Json<Value>> {
    if !me.can("newsroom.access") {
        return Err((
            StatusCode::FORBIDDEN,
            "missing right: newsroom.access".into(),
        ));
    }
    let wires = s
        .wires
        .list(&q.q, &q.source)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let sources: Vec<String> = s
        .settings()
        .feeds
        .iter()
        .filter(|f| f.enabled)
        .map(|f| f.name.clone())
        .collect();
    Ok(Json(json!({ "wires": wires, "sources": sources })))
}

/// Relit les flux chaque minute.
pub async fn run(app: Arc<App>) {
    let mut tick = tokio::time::interval(Duration::from_secs(60));
    loop {
        tick.tick().await;
        for f in app.settings().feeds.into_iter().filter(|f| f.enabled) {
            let a = app.clone();
            let got = tokio::task::spawn_blocking(move || fetch(&f).map(|l| (f, l))).await;
            let Ok(got) = got else { continue };
            match got {
                Ok((f, list)) => {
                    a.wires.errors.lock().unwrap().remove(&f.url);
                    match a.wires.add(&list) {
                        Ok(n) if n > 0 => a.hub.notify(json!({ "t": "wires", "n": n }).to_string()),
                        Ok(_) => {}
                        Err(e) => tracing::warn!("wires: {e}"),
                    }
                }
                Err((url, e)) => {
                    let mut errs = a.wires.errors.lock().unwrap();
                    if errs.get(&url) != Some(&e) {
                        tracing::warn!("wires: {url}: {e}");
                        errs.insert(url, e);
                    }
                }
            }
        }
    }
}

/// Lit un flux (bloquant, 15 s au plus).
fn fetch(f: &Feed) -> Result<Vec<Wire>, (String, String)> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        .build()
        .into();
    let e = |e: String| (f.url.clone(), e);
    let body = agent
        .get(&f.url)
        .header("User-Agent", "Strata Newsroom")
        .call()
        .map_err(|x| e(x.to_string()))?
        .body_mut()
        .with_config()
        .limit(8 << 20)
        .read_to_string()
        .map_err(|x| e(x.to_string()))?;
    parse_feed(&f.name, &body).map_err(e)
}

/// Un identifiant stable (FNV-1a 64 bits) : la même dépêche relue n'est gardée qu'une fois.
fn stable_id(parts: &[&str]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for p in parts {
        for b in p.bytes().chain([0]) {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    }
    format!("w{h:016x}")
}

/// Les dépêches d'un flux RSS 2.0 ou Atom.
pub fn parse_feed(source: &str, xml: &str) -> Result<Vec<Wire>, String> {
    let doc = roxmltree::Document::parse(xml.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("not RSS or Atom: {e}"))?;
    let txt = |n: roxmltree::Node, name: &str| -> String {
        n.children()
            .find(|c| c.is_element() && c.tag_name().name() == name)
            .map(|c| {
                c.descendants()
                    .filter(|d| d.is_text())
                    .filter_map(|d| d.text())
                    .collect::<String>()
                    .trim()
                    .to_string()
            })
            .unwrap_or_default()
    };
    let now = crate::now_ms();
    let mut out = Vec::new();
    for n in doc.descendants().filter(|n| n.is_element()) {
        let (title, body, link, guid, date) = match n.tag_name().name() {
            "item" => {
                let body = [txt(n, "encoded"), txt(n, "description")]
                    .into_iter()
                    .find(|s| !s.is_empty())
                    .unwrap_or_default();
                let date = [txt(n, "pubDate"), txt(n, "date")]
                    .into_iter()
                    .find(|s| !s.is_empty())
                    .unwrap_or_default();
                (txt(n, "title"), body, txt(n, "link"), txt(n, "guid"), date)
            }
            "entry" => {
                let body = [txt(n, "content"), txt(n, "summary")]
                    .into_iter()
                    .find(|s| !s.is_empty())
                    .unwrap_or_default();
                let link = n
                    .children()
                    .filter(|c| c.is_element() && c.tag_name().name() == "link")
                    .find(|c| c.attribute("rel").is_none_or(|r| r == "alternate"))
                    .and_then(|c| c.attribute("href"))
                    .unwrap_or_default()
                    .to_string();
                let date = [txt(n, "published"), txt(n, "updated")]
                    .into_iter()
                    .find(|s| !s.is_empty())
                    .unwrap_or_default();
                (txt(n, "title"), body, link, txt(n, "id"), date)
            }
            _ => continue,
        };
        let title = plain(&title);
        if title.is_empty() {
            continue;
        }
        let body = plain(&body);
        let key = if !guid.is_empty() {
            guid.as_str()
        } else if !link.is_empty() {
            link.as_str()
        } else {
            title.as_str()
        };
        let up = title.to_uppercase();
        let pri = ["FLASH", "URGENT", "ALERTE"]
            .into_iter()
            .find(|p| up.starts_with(p))
            .unwrap_or_default();
        out.push(Wire {
            id: stable_id(&[source, key]),
            source: source.to_string(),
            at: parse_date(&date).unwrap_or(now).min(now + 60_000),
            title: title.chars().take(400).collect(),
            body: body.chars().take(20_000).collect(),
            link: if link.starts_with("http://") || link.starts_with("https://") {
                link
            } else {
                String::new()
            },
            pri: pri.to_string(),
        });
    }
    Ok(out)
}

/// Du HTML (ou du texte) en texte : balises retirées, paragraphes gardés, entités lues.
fn plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('<') {
        out.push_str(&rest[..i]);
        let Some(j) = rest[i..].find('>') else {
            rest = &rest[i..];
            break;
        };
        let tag = rest[i + 1..i + j]
            .trim_start_matches('/')
            .to_ascii_lowercase();
        if ["p", "br", "div", "li", "h1", "h2", "h3"].iter().any(|t| {
            tag == *t || tag.starts_with(&format!("{t} ")) || tag.starts_with(&format!("{t}/"))
        }) {
            out.push('\n');
        }
        rest = &rest[i + j + 1..];
    }
    out.push_str(rest);
    let text = entities(&out);
    // Les espaces de trop, sans lignes vides.
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .collect();
    lines.join("\n")
}

fn entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        let end = after.find(';').filter(|&e| e <= 10);
        let decoded = end.and_then(|e| {
            let name = &after[..e];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "rsquo" | "lsquo" => Some('’'),
                "laquo" => Some('«'),
                "raquo" => Some('»'),
                "hellip" => Some('…'),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                "eacute" => Some('é'),
                "egrave" => Some('è'),
                "agrave" => Some('à'),
                "ccedil" => Some('ç'),
                _ => name
                    .strip_prefix("#x")
                    .or_else(|| name.strip_prefix("#X"))
                    .and_then(|h| u32::from_str_radix(h, 16).ok())
                    .or_else(|| name.strip_prefix('#').and_then(|d| d.parse().ok()))
                    .and_then(char::from_u32),
            };
            c.map(|c| (c, e))
        });
        match decoded {
            Some((c, e)) => {
                out.push(c);
                rest = &after[e + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Les jours depuis le 1er janvier 1970 (calendrier civil).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Une date RFC 3339 (Atom) ou RFC 2822 (RSS), en ms Unix.
fn parse_date(s: &str) -> Option<u64> {
    let s = s.trim();
    let num = |t: &str| t.parse::<i64>().ok();
    let (y, mo, d, hh, mi, ss, off);
    if s.len() >= 19 && s.as_bytes()[4] == b'-' {
        // 2026-12-05T13:02:00(.123)(Z|+01:00)
        y = num(&s[0..4])?;
        mo = num(&s[5..7])?;
        d = num(&s[8..10])?;
        hh = num(&s[11..13])?;
        mi = num(&s[14..16])?;
        ss = num(&s[17..19])?;
        let tail = s[19..].trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
        off = zone(tail)?;
    } else {
        // Tue, 01 Dec 2026 13:02:00 +0100
        let s = s.split_once(',').map_or(s, |(_, r)| r).trim();
        let p: Vec<&str> = s.split_whitespace().collect();
        if p.len() < 4 {
            return None;
        }
        d = num(p[0])?;
        let months = [
            "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
        ];
        mo = months
            .iter()
            .position(|m| p[1].to_ascii_lowercase().starts_with(m))? as i64
            + 1;
        let yy = num(p[2])?;
        y = if yy < 100 { 2000 + yy } else { yy };
        let t: Vec<&str> = p[3].split(':').collect();
        hh = num(t.first()?)?;
        mi = num(t.get(1)?)?;
        ss = t.get(2).and_then(|x| num(x)).unwrap_or(0);
        off = zone(p.get(4).copied().unwrap_or("GMT"))?;
    }
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || hh > 23 || mi > 59 || ss > 60 {
        return None;
    }
    let secs = days_from_civil(y, mo, d) * 86_400 + hh * 3600 + mi * 60 + ss - off;
    u64::try_from(secs).ok().map(|s| s * 1000)
}

/// Un fuseau (`Z`, `GMT`, `+01:00`, `+0100`) en secondes à l'est.
fn zone(z: &str) -> Option<i64> {
    let z = z.trim();
    match z {
        "" | "Z" | "z" | "GMT" | "UT" | "UTC" => return Some(0),
        _ => {}
    }
    let sign = match z.as_bytes()[0] {
        b'+' => 1,
        b'-' => -1,
        _ => return Some(0),
    };
    let digits: String = z[1..].chars().filter(char::is_ascii_digit).collect();
    if digits.len() < 4 {
        return None;
    }
    let h: i64 = digits[0..2].parse().ok()?;
    let m: i64 = digits[2..4].parse().ok()?;
    Some(sign * (h * 3600 + m * 60))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rss_and_atom() {
        let rss = r#"<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>AFP</title>
          <item><title>URGENT Grève SNCF : un TGV sur quatre lundi</title><link>https://example.com/1</link><guid>afp-1</guid>
          <pubDate>Tue, 01 Dec 2026 13:02:00 +0100</pubDate><description>&lt;p&gt;La SNCF a annoncé&amp;nbsp;vendredi.&lt;/p&gt;&lt;p&gt;Les Intercités l&amp;rsquo;arrêt.&lt;/p&gt;</description></item>
          <item><title>Sans date</title></item></channel></rss>"#;
        let w = parse_feed("AFP", rss).unwrap();
        assert_eq!(w.len(), 2);
        assert_eq!(w[0].pri, "URGENT");
        assert_eq!(
            w[0].body,
            "La SNCF a annoncé vendredi.\nLes Intercités l’arrêt."
        );
        assert_eq!(w[0].at, 1_796_126_520_000);
        assert_eq!(w[0].link, "https://example.com/1");
        assert_eq!(w[0].id, parse_feed("AFP", rss).unwrap()[0].id);
        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Tempête Élise</title><id>urn:r:2</id>
          <link rel="alternate" href="https://example.com/2"/><updated>2026-12-01T12:48:00Z</updated><summary>Vigilance orange.</summary></entry></feed>"#;
        let a = parse_feed("Reuters", atom).unwrap();
        assert_eq!(a[0].title, "Tempête Élise");
        assert_eq!(a[0].at, 1_796_129_280_000);
        assert_eq!(a[0].link, "https://example.com/2");
        assert!(parse_feed("x", "pas du xml").is_err());
        let store = Wires::memory();
        // Récentes, sinon le ménage (7 jours) les retire aussitôt.
        let mut w = w;
        for x in &mut w {
            x.at = crate::now_ms();
        }
        assert_eq!(store.add(&w).unwrap(), 2);
        assert_eq!(store.add(&w).unwrap(), 0);
        assert_eq!(store.list("intercités", "").unwrap().len(), 1);
        assert_eq!(store.list("", "Reuters").unwrap().len(), 0);
        assert_eq!(store.list("50%", "").unwrap().len(), 0);
    }
}
