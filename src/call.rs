//! Les invités Call d'un sujet (plugin Strata Call). Newsroom parle à l'API interne de Call
//! (`/api/ext/*`, depuis la machine, sans session, avec `X-Strata-App: newsroom`) : créer,
//! changer, renvoyer, révoquer une invitation ; et suit leur état en direct (`/api/ext/events`,
//! SSE), dit aux navigateurs (`{"t":"call"}`).
//!
//! Une invitation est, dans le sujet, un élément MOS `call:<id>` du Core (comme Graphics et Air) :
//! son `<call …/>` (schéma `urn:strata:call`), son canal (`itemChannel`, vide : attente), sa
//! durée prévue (`itemEdDur`) ; les préréglages des heures choisis ici sont gardés à part
//! (`urn:strata:newsroom:call`), pour que les heures suivent le sujet.
//!
//! - `GET /api/call` : Call répond-il, et l'état des invitations de Newsroom ;
//! - `POST /api/rundowns/{id}/call` : créer ou changer l'invitation d'un élément (et l'élément) ;
//! - `POST /api/rundowns/{id}/call/{block}/send`, `/revoke` : renvoyer l'e-mail, révoquer.
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{
    model::{Op, Person, StoryFields},
    mos::proto::{esc, item_xml, Metadata, MosItem},
    user::User,
    ApiResult, App,
};

/// Le schéma des métadonnées de Call (celui de ses objets).
pub const SCHEMA: &str = "urn:strata:call";
/// Les préréglages des heures choisis dans Newsroom.
pub const PRESETS: &str = "urn:strata:newsroom:call";
/// Le droit d'inviter (dans Newsroom : le Core ne dit pas les droits d'un autre plugin).
pub const RIGHT: &str = "newsroom.call";
/// Base de temps de la durée prévue.
const TB: u32 = 25;

#[derive(Default)]
struct Live {
    /// Le flux des événements est ouvert.
    on: bool,
    invites: HashMap<String, Value>,
}

pub struct Call {
    /// L'écouteur interne de Call (`STRATA_CALL_URL`, sinon le port de sa fiche).
    url: String,
    live: Mutex<Live>,
}

impl Default for Call {
    fn default() -> Self {
        Call::new(
            &std::env::var("STRATA_CALL_URL").unwrap_or_else(|_| "http://127.0.0.1:8107".into()),
        )
    }
}

/// Une invitation faite par Newsroom (les autres sont celles de la régie).
fn ours(v: &Value) -> bool {
    v["by"] == "newsroom"
        || v["ext"]
            .as_str()
            .is_some_and(|e| e.starts_with("newsroom:"))
}

/// Ce que les navigateurs en voient (sans le lien, qui vaut entrée).
fn slim(v: &Value) -> Value {
    let mut o = Map::new();
    for k in [
        "id",
        "name",
        "role",
        "email",
        "kind",
        "target",
        "fmt",
        "air",
        "sendAt",
        "opens",
        "closes",
        "revoked",
        "mailed",
        "mailError",
        "seen",
        "state",
        "tests",
        "channel",
        "tally",
    ] {
        if let Some(x) = v.get(k) {
            o.insert(k.into(), x.clone());
        }
    }
    Value::Object(o)
}

impl Call {
    pub fn new(url: &str) -> Call {
        Call {
            url: url.trim_end_matches('/').to_string(),
            live: Mutex::new(Live::default()),
        }
    }

    pub fn view(&self) -> Value {
        let l = self.live.lock().unwrap();
        let mut list: Vec<Value> = l.invites.values().map(slim).collect();
        list.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        json!({ "on": l.on, "invites": list })
    }

    /// Une invitation lue ou changée : gardée et dite à tous.
    fn keep(&self, app: &App, v: &Value) {
        if !ours(v) {
            return;
        }
        if let Some(id) = v["id"].as_str() {
            self.live
                .lock()
                .unwrap()
                .invites
                .insert(id.to_string(), v.clone());
            app.hub
                .notify(json!({ "t": "call", "changed": [slim(v)], "removed": [] }).to_string());
        }
    }

    /// Un événement `invites` de Call : tout (`full`) ou ce qui a changé.
    fn event(&self, app: &App, data: &str) {
        let Ok(v) = serde_json::from_str::<Value>(data) else {
            return;
        };
        let changed: Vec<&Value> = v["changed"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|x| ours(x))
            .collect();
        let removed: Vec<String> = v["removed"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect();
        let full = v["full"] == true;
        {
            let mut l = self.live.lock().unwrap();
            l.on = true;
            if full {
                l.invites.clear();
            }
            for c in &changed {
                if let Some(id) = c["id"].as_str() {
                    l.invites.insert(id.to_string(), (*c).clone());
                }
            }
            for id in &removed {
                l.invites.remove(id);
            }
        }
        let m = if full {
            json!({ "t": "call", "full": true, "on": true, "invites": self.view()["invites"] })
        } else {
            json!({ "t": "call", "changed": changed.iter().map(|x| slim(x)).collect::<Vec<_>>(), "removed": removed })
        };
        app.hub.notify(m.to_string());
    }

    fn set_off(&self, app: &App) {
        let was = std::mem::replace(&mut self.live.lock().unwrap().on, false);
        if was {
            app.hub
                .notify(json!({ "t": "call", "on": false }).to_string());
        }
    }

    /// Une requête à l'API interne de Call.
    fn request(&self, method: &str, path: &str, body: Option<&Value>) -> ApiResult<Value> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(20)))
            .http_status_as_error(false)
            .build()
            .into();
        let url = format!("{}{path}", self.url);
        let r = match (method, body) {
            ("GET", _) => agent.get(&url).header("X-Strata-App", "newsroom").call(),
            ("PATCH", Some(b)) => agent
                .patch(&url)
                .header("X-Strata-App", "newsroom")
                .send_json(b),
            (_, Some(b)) => agent
                .post(&url)
                .header("X-Strata-App", "newsroom")
                .send_json(b),
            _ => agent
                .post(&url)
                .header("X-Strata-App", "newsroom")
                .send_empty(),
        };
        let mut r = r.map_err(|e| {
            tracing::warn!("WARN Call is not reachable: {e}");
            (StatusCode::BAD_GATEWAY, "Call is not reachable".to_string())
        })?;
        let status = r.status().as_u16();
        if (200..300).contains(&status) {
            return r
                .body_mut()
                .read_json::<Value>()
                .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Call: {e}")));
        }
        let text = r.body_mut().read_to_string().unwrap_or_default();
        let code = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
        Err((code, format!("call: {}", text.trim())))
    }

    async fn ask(
        app: &Arc<App>,
        method: &'static str,
        path: String,
        body: Option<Value>,
    ) -> ApiResult<Value> {
        let a = app.clone();
        tokio::task::spawn_blocking(move || a.call.request(method, &path, body.as_ref()))
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    }

    /// L'invitation telle que Newsroom la connaît (sinon lue chez Call).
    async fn current(app: &Arc<App>, id: &str) -> ApiResult<Value> {
        if let Some(v) = app.call.live.lock().unwrap().invites.get(id).cloned() {
            return Ok(v);
        }
        Self::ask(app, "GET", format!("/api/ext/invites/{id}"), None).await
    }
}

// ---------- Les événements en direct ----------

/// Suit les invitations de Call (`/api/ext/events`) ; rouvert s'il tombe.
pub async fn run(app: Arc<App>) {
    let mut quiet = false;
    loop {
        match follow(&app).await {
            Ok(()) => quiet = false,
            Err(e) => {
                if !quiet {
                    tracing::info!("Call events: {e}");
                    quiet = true;
                }
            }
        }
        app.call.set_off(&app);
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

/// `http://hôte:port` → (hôte:port, chemin de base).
fn split_url(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("http://")?;
    let (host, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let host = if host.contains(':') {
        host.to_string()
    } else {
        format!("{host}:80")
    };
    Some((host, path.trim_end_matches('/').to_string()))
}

/// Le flux des événements, lu jusqu'à ce qu'il tombe (rien en 45 s : battement manqué).
async fn follow(app: &Arc<App>) -> Result<(), String> {
    let (host, base) = split_url(&app.call.url).ok_or("STRATA_CALL_URL: http only")?;
    let wait = Duration::from_secs(45);
    let mut sock = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::net::TcpStream::connect(&host),
    )
    .await
    .map_err(|_| "timeout".to_string())?
    .map_err(|e| e.to_string())?;
    let req = format!(
        "GET {base}/api/ext/events HTTP/1.1\r\nHost: {host}\r\nX-Strata-App: newsroom\r\nAccept: text/event-stream\r\nConnection: close\r\n\r\n"
    );
    sock.write_all(req.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    let mut raw: Vec<u8> = Vec::new();
    let mut buf = [0u8; 16384];
    let mut head: Option<bool> = None;
    let mut sse = Sse::default();
    let mut chunks = Chunks::default();
    loop {
        let n = tokio::time::timeout(wait, sock.read(&mut buf))
            .await
            .map_err(|_| "no heartbeat".to_string())?
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("closed".into());
        }
        raw.extend_from_slice(&buf[..n]);
        if head.is_none() {
            let Some(end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
                if raw.len() > 65536 {
                    return Err("bad answer".into());
                }
                continue;
            };
            let h = String::from_utf8_lossy(&raw[..end]).to_ascii_lowercase();
            let status = h.split_whitespace().nth(1).unwrap_or_default().to_string();
            if status != "200" {
                return Err(format!("status {status}"));
            }
            head = Some(h.contains("transfer-encoding: chunked"));
            raw.drain(..end + 4);
        }
        let body = if head == Some(true) {
            chunks.feed(&mut raw)?
        } else {
            std::mem::take(&mut raw)
        };
        for (event, data) in sse.feed(&body) {
            if event == "invites" {
                app.call.event(app, &data);
            }
        }
    }
}

/// Le corps en morceaux (`Transfer-Encoding: chunked`).
#[derive(Default)]
struct Chunks {
    /// Ce qui reste du morceau en cours.
    left: usize,
    /// La fin du morceau (CRLF) reste à lire.
    tail: bool,
}

impl Chunks {
    fn feed(&mut self, raw: &mut Vec<u8>) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        loop {
            if self.left > 0 {
                let n = self.left.min(raw.len());
                out.extend(raw.drain(..n));
                self.left -= n;
                if self.left > 0 {
                    return Ok(out);
                }
                self.tail = true;
            }
            if self.tail {
                if raw.len() < 2 {
                    return Ok(out);
                }
                raw.drain(..2);
                self.tail = false;
            }
            let Some(eol) = raw.windows(2).position(|w| w == b"\r\n") else {
                return Ok(out);
            };
            let line = String::from_utf8_lossy(&raw[..eol]).to_string();
            let size = usize::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16)
                .map_err(|_| "bad chunk".to_string())?;
            raw.drain(..eol + 2);
            if size == 0 {
                return Err("end of stream".into());
            }
            self.left = size;
        }
    }
}

/// Les événements SSE, lus au fil du texte.
#[derive(Default)]
struct Sse {
    text: Vec<u8>,
}

impl Sse {
    fn feed(&mut self, bytes: &[u8]) -> Vec<(String, String)> {
        self.text.extend_from_slice(bytes);
        let mut out = Vec::new();
        loop {
            let s = &self.text;
            let Some((end, sep)) = s
                .windows(2)
                .position(|w| w == b"\n\n")
                .map(|i| (i, 2))
                .or_else(|| s.windows(4).position(|w| w == b"\r\n\r\n").map(|i| (i, 4)))
            else {
                break;
            };
            let block = String::from_utf8_lossy(&s[..end]).to_string();
            self.text.drain(..end + sep);
            let (mut event, mut data) = (String::from("message"), Vec::new());
            for line in block.lines() {
                if let Some(v) = line.strip_prefix("event:") {
                    event = v.trim().to_string();
                } else if let Some(v) = line.strip_prefix("data:") {
                    data.push(v.strip_prefix(' ').unwrap_or(v).to_string());
                }
            }
            if !data.is_empty() {
                out.push((event, data.join("\n")));
            }
        }
        out
    }
}

// ---------- L'élément d'un sujet ----------

/// Les préréglages des heures (vide : une heure saisie).
#[derive(Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Presets {
    pub send: String,
    pub opens: String,
    pub closes: String,
}

fn preset(v: &str) -> String {
    v.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(12)
        .collect()
}

/// « Direct · Canal 2 · 16:9 », « Direct · Attente · 9:16 », « Off · 16:9 ».
pub fn description(inv: &Value) -> String {
    let off = inv["kind"] == "off";
    let fmt = if inv["fmt"] == "9:16" { "9:16" } else { "16:9" };
    if off {
        return format!("Off · {fmt}");
    }
    match inv["target"].as_u64().unwrap_or(0) {
        0 => format!("Direct · Attente · {fmt}"),
        n => format!("Direct · Canal {n} · {fmt}"),
    }
}

/// L'élément MOS d'une invitation, tel qu'il va dans le sujet (et au Core).
pub fn item(inv: &Value, slug: &str, secs: u32, p: &Presets, mos_id: &str) -> MosItem {
    let s = |k: &str| esc(inv[k].as_str().unwrap_or_default());
    let n = |k: &str| inv[k].as_u64().map(|x| x.to_string()).unwrap_or_default();
    let id = inv["id"].as_str().unwrap_or_default();
    let target = inv["target"].as_u64().unwrap_or(0);
    let direct = inv["kind"] != "off";
    let payload = format!(
        r#"<call id="{}" name="{}" role="{}" email="{}" kind="{}" channel="{}" fmt="{}" show="{}" air="{}" send="{}" opens="{}" closes="{}"/>"#,
        esc(id),
        s("name"),
        s("role"),
        s("email"),
        if direct { "direct" } else { "off" },
        if direct { target } else { 0 },
        if inv["fmt"] == "9:16" { "9:16" } else { "16:9" },
        s("show"),
        n("air"),
        n("sendAt"),
        n("opens"),
        n("closes"),
    );
    let presets = format!(
        r#"<presets send="{}" opens="{}" closes="{}"/>"#,
        esc(&preset(&p.send)),
        esc(&preset(&p.opens)),
        esc(&preset(&p.closes))
    );
    let name = inv["name"].as_str().unwrap_or_default();
    let role = inv["role"].as_str().unwrap_or_default();
    let slug = slug.trim();
    MosItem {
        slug: if !slug.is_empty() {
            slug.chars().take(200).collect()
        } else if role.is_empty() {
            name.to_string()
        } else {
            format!("{name} — {role}")
        },
        mos_id: mos_id.to_string(),
        obj_id: format!("call:{id}"),
        channel: if direct && target > 0 {
            target.to_string()
        } else {
            String::new()
        },
        abstract_: description(inv),
        tb: TB,
        ed_dur: u64::from(secs.min(24 * 3600)) * u64::from(TB),
        metadata: vec![
            Metadata {
                scope: "PLAYLIST".into(),
                schema: SCHEMA.into(),
                payload,
            },
            Metadata {
                scope: "PLAYLIST".into(),
                schema: PRESETS.into(),
                payload: presets,
            },
        ],
        ..MosItem::default()
    }
}

/// L'invitation d'un élément (`call:<id>` → `<id>`).
pub fn invite_of(m: &MosItem) -> Option<&str> {
    m.obj_id.strip_prefix("call:").filter(|x| !x.is_empty())
}

// ---------- L'API du navigateur ----------

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/call", get(state))
        .route("/api/rundowns/{id}/call", post(save))
        .route("/api/rundowns/{id}/call/{block}/send", post(resend))
        .route("/api/rundowns/{id}/call/{block}/revoke", post(revoke))
}

fn need(me: &User, rights: &[&str]) -> ApiResult<()> {
    match rights.iter().find(|r| !me.can(r)) {
        Some(r) => Err((StatusCode::FORBIDDEN, format!("missing right: {r}"))),
        None => Ok(()),
    }
}

async fn state(State(s): State<Arc<App>>, me: User) -> ApiResult<Json<Value>> {
    need(&me, &["newsroom.access"])?;
    Ok(Json(s.call.view()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Save {
    story: String,
    /// L'élément changé ; sans lui, un nouveau.
    #[serde(default)]
    block: Option<String>,
    /// Où mettre le nouveau (après ce morceau ; sans lui : à la fin).
    #[serde(default)]
    after: Option<String>,
    name: String,
    #[serde(default)]
    role: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    target: u8,
    #[serde(default)]
    fmt: String,
    /// L'heure d'antenne du sujet (ms) ; sans elle : aucune.
    #[serde(default)]
    air: Option<u64>,
    /// L'envoi de l'e-mail : `"now"`, `"none"` ou ms ; sans valeur : inchangé.
    #[serde(default)]
    send: Option<Value>,
    opens: Value,
    closes: Value,
    #[serde(default)]
    presets: Presets,
    #[serde(default)]
    secs: Option<u32>,
    #[serde(default)]
    slug: Option<String>,
    /// Les heures suivent le sujet (déplacé, minutage changé) : jamais de nouvel e-mail.
    #[serde(default)]
    follow: bool,
}

/// Une heure donnée par le navigateur : `now`, ms, ou les préréglages de Call.
fn when(v: &Value) -> Option<Value> {
    match v {
        Value::Number(n) if n.as_u64().is_some() => Some(v.clone()),
        Value::String(s) if ["now", "none"].contains(&s.as_str()) => Some(v.clone()),
        _ => None,
    }
}

/// La demande à Call : ce qui change. `cur` : l'invitation actuelle (sans : une nouvelle).
fn request(b: &Save, show: &str, cur: Option<&Value>) -> ApiResult<Value> {
    let bad = |f: &str| (StatusCode::BAD_REQUEST, format!("call: {f}"));
    let opens = when(&b.opens).filter(|v| v != "none").ok_or(bad("opens"))?;
    let closes = when(&b.closes)
        .filter(|v| v.is_number())
        .ok_or(bad("closes"))?;
    let mut r = json!({
        "name": b.name.trim(),
        "role": b.role.trim(),
        "email": b.email.trim(),
        "kind": if b.kind == "off" { "off" } else { "direct" },
        "target": if b.kind == "off" { 0 } else { b.target.min(4) },
        "fmt": if b.fmt == "9:16" { "9:16" } else { "16:9" },
        "show": show,
        "air": b.air,
        "opens": opens,
        "closes": closes,
    });
    let send = b.send.as_ref().and_then(when);
    match cur {
        None => {
            r["send"] = match send {
                _ if b.email.trim().is_empty() => json!("none"),
                Some(v) => v,
                None => json!("none"),
            };
        }
        Some(c) => {
            // Un e-mail déjà parti ne repart que vers une autre adresse (« Renvoyer » sinon) ; un
            // envoi dont l'heure ne change pas n'est pas redit (Call le referait).
            let mailed = !c["mailed"].is_null();
            if let Some(v) = send {
                let same = match &v {
                    Value::Number(n) => c["sendAt"].as_u64() == n.as_u64(),
                    Value::String(s) if s == "none" => c["sendAt"].is_null(),
                    _ => false,
                };
                let email_changed = c["email"].as_str().unwrap_or_default() != b.email.trim();
                if !same && !(mailed && !email_changed) {
                    r["send"] = v;
                }
            }
        }
    }
    Ok(r)
}

fn call_block<'a>(d: &'a crate::model::Doc, story: &str, block: &str) -> ApiResult<&'a MosItem> {
    d.story(story)
        .and_then(|s| s.blocks.iter().find(|b| b.id == block))
        .and_then(|b| b.mos.as_ref())
        .filter(|m| invite_of(m).is_some())
        .ok_or((StatusCode::NOT_FOUND, "no such Call item".to_string()))
}

/// Créer ou changer l'invitation d'un élément, puis l'élément (et l'invité à l'antenne).
async fn save(
    State(s): State<Arc<App>>,
    me: User,
    Path(rd): Path<String>,
    Json(b): Json<Save>,
) -> ApiResult<Json<Value>> {
    need(&me, &["newsroom.write", RIGHT])?;
    if b.name.trim().is_empty() {
        return Err((StatusCode::BAD_REQUEST, "call: name".into()));
    }
    let d = s.hub.doc(&rd)?;
    let story = d
        .story(&b.story)
        .ok_or((StatusCode::NOT_FOUND, "unknown story".to_string()))?;
    let old = match &b.block {
        Some(block) => Some(call_block(&d, &b.story, block)?.clone()),
        None => None,
    };
    let show = s
        .shows
        .get(&d.rundown.show)
        .ok()
        .flatten()
        .map(|x| x.name)
        .unwrap_or_else(|| d.rundown.name.clone());
    // L'invitation : changée, ou une nouvelle (aucune, ou révoquée, ou perdue chez Call).
    let cur = match old.as_ref().and_then(invite_of) {
        Some(id) => match Call::current(&s, id).await {
            Ok(v) if v["revoked"].is_null() => Some(v),
            Ok(_) | Err((StatusCode::NOT_FOUND, _)) => None,
            Err(e) => return Err(e),
        },
        None => None,
    };
    if b.follow && cur.is_none() {
        return Ok(Json(json!({ "skipped": true })));
    }
    let req = request(&b, &show, cur.as_ref())?;
    let fresh = cur.is_none();
    let inv = match &cur {
        Some(c) => {
            let id = c["id"].as_str().unwrap_or_default().to_string();
            match Call::ask(
                &s,
                "PATCH",
                format!("/api/ext/invites/{id}"),
                Some(req.clone()),
            )
            .await
            {
                Err((StatusCode::CONFLICT | StatusCode::NOT_FOUND, _)) if !b.follow => {
                    let mut r = req;
                    if r.get("send").is_none() {
                        r["send"] = b.send.as_ref().and_then(when).unwrap_or(json!("none"));
                    }
                    Call::ask(&s, "POST", "/api/ext/invites".into(), Some(r)).await?
                }
                x => x?,
            }
        }
        None => Call::ask(&s, "POST", "/api/ext/invites".into(), Some(req)).await?,
    };
    s.call.keep(&s, &inv);
    let inv_id = inv["id"].as_str().unwrap_or_default().to_string();
    let mos_id = s.mos.core().map(|c| c.mos_id).unwrap_or_default();
    let secs = b
        .secs
        .or_else(|| {
            old.as_ref()
                .map(|m| (m.ed_dur / u64::from(m.tb.max(1))) as u32)
        })
        .unwrap_or(0);
    let slug = b
        .slug
        .clone()
        .or_else(|| old.as_ref().map(|m| m.slug.clone()))
        .filter(|x| !x.trim().is_empty())
        .unwrap_or_else(|| {
            let (n, r) = (b.name.trim(), b.role.trim());
            if r.is_empty() {
                n.to_string()
            } else {
                format!("{n} — {r}")
            }
        });
    let it = item(&inv, &slug, secs, &b.presets, &mos_id);
    let mut ops = Vec::new();
    match &b.block {
        Some(block) => {
            let unchanged = old.as_ref().is_some_and(|o| {
                o.obj_id == it.obj_id
                    && o.slug == it.slug
                    && o.channel == it.channel
                    && o.abstract_ == it.abstract_
                    && o.ed_dur == it.ed_dur
                    && o.metadata == it.metadata
            });
            if !unchanged {
                ops.push(Op::ReplaceMos {
                    story: b.story.clone(),
                    block: block.clone(),
                    xml: item_xml(block, &it),
                    kind: String::new(),
                });
            }
        }
        None => ops.push(Op::AddMos {
            story: b.story.clone(),
            after: b.after.clone(),
            xml: item_xml("", &it),
            kind: String::new(),
        }),
    }
    // L'invité, à l'antenne du sujet.
    let name = b.name.trim().to_string();
    if !b.follow && !story.on_air.iter().any(|p| p.name == name) {
        let mut on_air = story.on_air.clone();
        on_air.push(Person {
            name,
            role: "guest".into(),
            contact_id: None,
        });
        ops.push(Op::PatchStory {
            id: b.story.clone(),
            fields: StoryFields {
                on_air: Some(on_air),
                ..StoryFields::default()
            },
        });
    }
    let res = if ops.is_empty() {
        json!({ "created": [] })
    } else {
        match s.hub.apply(&me, &rd, ops) {
            Ok(v) => v,
            Err(e) => {
                // Une invitation neuve sans élément ne sert à rien.
                if fresh {
                    let _ = Call::ask(
                        &s,
                        "POST",
                        format!("/api/ext/invites/{inv_id}/revoke"),
                        None,
                    )
                    .await;
                }
                return Err(e);
            }
        }
    };
    // La référence de l'élément, chez Call.
    let block = b
        .block
        .clone()
        .or_else(|| res["created"][0].as_str().map(str::to_string));
    if let Some(block) = block {
        let ext = format!("newsroom:{rd}/{}/{block}", b.story);
        if inv["ext"].as_str() != Some(ext.as_str()) {
            if let Ok(v) = Call::ask(
                &s,
                "PATCH",
                format!("/api/ext/invites/{inv_id}"),
                Some(json!({ "ext": ext })),
            )
            .await
            {
                s.call.keep(&s, &v);
            }
        }
    }
    Ok(Json(
        json!({ "created": res["created"], "invite": slim(&inv) }),
    ))
}

/// L'invitation d'un élément d'un conducteur.
async fn of_block(s: &Arc<App>, rd: &str, block: &str) -> ApiResult<String> {
    let d = s.hub.doc(rd)?;
    d.stories
        .iter()
        .flat_map(|st| st.blocks.iter())
        .find(|b| b.id == block)
        .and_then(|b| b.mos.as_ref())
        .and_then(invite_of)
        .map(str::to_string)
        .ok_or((StatusCode::NOT_FOUND, "no such Call item".to_string()))
}

async fn resend(
    State(s): State<Arc<App>>,
    me: User,
    Path((rd, block)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    need(&me, &["newsroom.write", RIGHT])?;
    let id = of_block(&s, &rd, &block).await?;
    let v = Call::ask(&s, "POST", format!("/api/ext/invites/{id}/send"), None).await?;
    s.call.keep(&s, &v);
    tracing::info!("{} sent the Call invitation {id} again", me.name);
    Ok(Json(slim(&v)))
}

async fn revoke(
    State(s): State<Arc<App>>,
    me: User,
    Path((rd, block)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    need(&me, &["newsroom.write", RIGHT])?;
    let id = of_block(&s, &rd, &block).await?;
    let v = Call::ask(&s, "POST", format!("/api/ext/invites/{id}/revoke"), None).await?;
    s.call.keep(&s, &v);
    tracing::info!("{} revoked the Call invitation {id}", me.name);
    Ok(Json(slim(&v)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inv() -> Value {
        json!({ "id": "k3m9x2p7qa", "name": "Claire Martin", "role": "Maire de Lyon", "email": "claire@exemple.fr",
            "kind": "direct", "show": "France Soir", "air": 1765313700000u64, "target": 2, "fmt": "16:9",
            "by": "newsroom", "sendAt": 1765290000000u64, "opens": 1765310100000u64, "closes": 1765320900000u64,
            "mailed": null, "state": "scheduled", "link": "https://call.exemple.fr/j/secret" })
    }

    #[test]
    fn the_item_of_an_invitation() {
        let p = Presets {
            send: "-90".into(),
            opens: "-30".into(),
            closes: "60".into(),
        };
        let it = item(&inv(), "", 90, &p, "strata.mos");
        assert_eq!(it.obj_id, "call:k3m9x2p7qa");
        assert_eq!(it.slug, "Claire Martin — Maire de Lyon");
        assert_eq!(
            (it.channel.as_str(), it.abstract_.as_str()),
            ("2", "Direct · Canal 2 · 16:9")
        );
        assert_eq!((it.ed_dur, it.tb), (90 * 25, 25));
        assert!(it.metadata[0].payload.contains(r#"opens="1765310100000""#));
        assert!(it.metadata[0].payload.contains(r#"channel="2""#));
        assert_eq!(
            it.metadata[1].payload,
            r#"<presets send="-90" opens="-30" closes="60"/>"#
        );
        // Il part au Core comme un élément ordinaire, et se relit tel quel.
        let xml = item_xml("b1", &it);
        let back = crate::mos::proto::parse_item(&xml).unwrap();
        assert_eq!(
            (back.obj_id.as_str(), back.ed_dur, back.channel.as_str()),
            ("call:k3m9x2p7qa", 2250, "2")
        );
        assert_eq!(back.metadata, it.metadata);
        // Off, en attente.
        let mut v = inv();
        v["kind"] = json!("off");
        assert_eq!(item(&v, "x", 0, &Presets::default(), "m").channel, "");
        assert_eq!(description(&v), "Off · 16:9");
        v["kind"] = json!("direct");
        v["target"] = json!(0);
        v["fmt"] = json!("9:16");
        assert_eq!(description(&v), "Direct · Attente · 9:16");
        // Le lien (qui vaut entrée) ne va pas aux navigateurs.
        assert!(slim(&inv()).get("link").is_none());
    }

    fn save(send: Option<Value>, follow: bool) -> Save {
        Save {
            story: "s".into(),
            block: Some("b".into()),
            after: None,
            name: "Claire Martin".into(),
            role: String::new(),
            email: "claire@exemple.fr".into(),
            kind: "direct".into(),
            target: 2,
            fmt: "16:9".into(),
            air: Some(1),
            send,
            opens: json!(10),
            closes: json!(20),
            presets: Presets::default(),
            secs: None,
            slug: None,
            follow,
        }
    }

    #[test]
    fn a_sent_mail_does_not_go_again_by_itself() {
        let mut c = inv();
        // Pas encore parti : une nouvelle heure part.
        let r = request(&save(Some(json!(5)), true), "JT", Some(&c)).unwrap();
        assert_eq!(r["send"], 5);
        // La même heure : rien.
        let r = request(&save(Some(json!(1765290000000u64)), false), "JT", Some(&c)).unwrap();
        assert!(r.get("send").is_none());
        // Parti : les heures suivent le sujet sans le renvoyer.
        c["mailed"] = json!(1);
        let r = request(&save(Some(json!(5)), true), "JT", Some(&c)).unwrap();
        assert!(r.get("send").is_none());
        let r = request(&save(Some(json!("now")), false), "JT", Some(&c)).unwrap();
        assert!(r.get("send").is_none());
        // Une autre heure choisie à la main non plus (« Renvoyer » pour cela)…
        let r = request(&save(Some(json!(5)), false), "JT", Some(&c)).unwrap();
        assert!(r.get("send").is_none());
        // … sauf pour une autre adresse.
        let mut s = save(Some(json!(5)), false);
        s.email = "autre@exemple.fr".into();
        assert_eq!(request(&s, "JT", Some(&c)).unwrap()["send"], 5);
        // Une nouvelle : sans e-mail, pas d'envoi.
        let mut s = save(Some(json!("now")), false);
        s.email.clear();
        assert_eq!(request(&s, "JT", None).unwrap()["send"], "none");
        let s = save(Some(json!("now")), false);
        let r = request(&s, "JT", None).unwrap();
        assert_eq!(
            (r["send"].as_str(), r["target"].as_u64(), r["show"].as_str()),
            (Some("now"), Some(2), Some("JT"))
        );
        let mut s = save(None, false);
        s.closes = json!("eod");
        assert!(request(&s, "JT", None).is_err());
    }

    fn chunk(s: &str) -> Vec<u8> {
        let mut v = format!("{:x}\r\n", s.len()).into_bytes();
        v.extend_from_slice(s.as_bytes());
        v.extend_from_slice(b"\r\n");
        v
    }

    #[test]
    fn the_event_stream_is_read() {
        let mut c = Chunks::default();
        let mut sse = Sse::default();
        let all = [
            chunk("event: invites\ndata: {\"a\""),
            chunk(":1}\n\n: hb\n\n"),
            chunk("event: invites\ndata: 2\n\n"),
        ]
        .concat();
        // Lu par bouts de 7 octets, coupés n'importe où.
        let mut got = Vec::new();
        let mut raw = Vec::new();
        for part in all.chunks(7) {
            raw.extend_from_slice(part);
            got.extend(sse.feed(&c.feed(&mut raw).unwrap()));
        }
        assert_eq!(
            got,
            vec![
                ("invites".to_string(), "{\"a\":1}".to_string()),
                ("invites".to_string(), "2".to_string())
            ]
        );
        let mut raw = b"0\r\n\r\n".to_vec();
        assert!(c.feed(&mut raw).is_err());
        assert_eq!(
            split_url("http://127.0.0.1:8107/"),
            Some(("127.0.0.1:8107".into(), String::new()))
        );
        assert_eq!(
            split_url("http://call/x"),
            Some(("call:80".into(), "/x".into()))
        );
        assert!(split_url("https://call").is_none());
    }
}
