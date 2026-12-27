//! Les réglages de Newsroom montrés par le Core (Strata Core › Newsroom) : les sections, leurs
//! champs et leurs valeurs (`GET /strata/settings`), les valeurs changées (`PUT`), et le Core qui
//! dit que ses réglages ont changé (`POST /strata/changed`).
use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::Arc;

use crate::{model::valid_day, user::User, ApiResult, App, Device, Feed, RoomChannel};

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/strata/settings", get(get_settings).put(put_settings))
        .route("/strata/changed", post(changed))
        .route("/strata/day", get(day))
}

#[derive(Deserialize)]
struct Day {
    #[serde(default)]
    day: String,
}

/// Le jour, pour les plugins du serveur (Dashboard, Display…) : les éditions et les émissions
/// prévues, avec leur régie et leurs présentateurs, et ceux qui y travaillent. `/strata/…` n'est
/// jamais relayé à un navigateur.
async fn day(State(s): State<Arc<App>>, Query(q): Query<Day>) -> ApiResult<Json<Value>> {
    if !valid_day(&q.day) {
        return Err((StatusCode::BAD_REQUEST, "day: AAAA-MM-JJ".into()));
    }
    let shows = s
        .shows
        .all()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let name_of = |id: &str| shows.iter().find(|x| x.id == id);
    let mut out: Vec<Value> = Vec::new();
    let mut team: Vec<(String, String, String)> = Vec::new();
    let mut done: Vec<String> = Vec::new();
    for r in s.hub.list(Some(&q.day))? {
        if r.template || r.day != q.day {
            continue;
        }
        let doc = s.hub.doc(&r.id)?;
        let show = name_of(&r.show);
        let name = show.map_or(r.name.clone(), |x| x.name.clone());
        for p in &doc.rundown.presenters {
            team.push((p.clone(), "presenter".into(), name.clone()));
        }
        for p in doc
            .ordered()
            .iter()
            .flat_map(|st| st.on_air.iter().chain(&st.crew))
        {
            team.push((p.name.clone(), p.role.clone(), name.clone()));
        }
        done.push(r.show.clone());
        out.push(json!({ "id": r.id, "name": name, "room": r.room, "start": r.start, "end": r.end, "air": r.air, "people": doc.rundown.presenters }));
    }
    // Une émission de ce jour dont le conducteur n'existe pas encore.
    let week = weekday(&q.day);
    for x in shows
        .iter()
        .filter(|x| x.days.get(week) == Some(&true) && !done.contains(&x.id))
    {
        for p in &x.presenters {
            team.push((p.clone(), "presenter".into(), x.name.clone()));
        }
        out.push(json!({ "id": x.id, "name": x.name, "room": x.room, "start": x.start, "end": x.end, "air": false, "people": x.presenters }));
    }
    out.sort_by_key(|x| x["start"].as_u64());
    let mut people: Vec<Value> = Vec::new();
    for (name, role, show) in team {
        match people
            .iter_mut()
            .find(|p| p["name"] == name.as_str() && p["role"] == role.as_str())
        {
            Some(p) => {
                let l = p["shows"].as_array_mut().expect("a list");
                if !l.iter().any(|x| x == show.as_str()) {
                    l.push(json!(show));
                }
            }
            None => people.push(json!({ "name": name, "role": role, "shows": [show] })),
        }
    }
    Ok(Json(json!({ "shows": out, "people": people })))
}

/// Le jour de la semaine d'une date (0 : lundi).
fn weekday(day: &str) -> usize {
    let n = |r: std::ops::Range<usize>| day[r].parse::<i64>().unwrap_or(1);
    let (y, m, d) = (n(0..4), n(5..7), n(8..10));
    let (y, m) = if m < 3 { (y - 1, m + 12) } else { (y, m) };
    // Zeller, ramené à lundi = 0.
    let h = (d + 13 * (m + 1) / 5 + y + y / 4 - y / 100 + y / 400).rem_euclid(7);
    ((h + 5) % 7) as usize
}

#[cfg(test)]
mod tests {
    #[test]
    fn weekdays() {
        assert_eq!(super::weekday("2026-12-28"), 0);
        assert_eq!(super::weekday("2026-12-27"), 6);
        assert_eq!(super::weekday("2028-02-29"), 1);
    }
}

async fn changed() -> StatusCode {
    StatusCode::NO_CONTENT
}

fn doc(s: &App, fr: bool) -> Value {
    let c = s.settings();
    let w = |en: &'static str, f: &'static str| if fr { f } else { en };
    // Les canaux des plugins du Core, et ceux déjà choisis (un plugin arrêté ne les dit plus).
    let mut channels: Vec<Value> = Vec::new();
    for k in s.mos.core().map(|c| c.connectors).unwrap_or_default() {
        for ch in &k.channels {
            channels.push(json!({ "value": format!("{}/{}", k.id, ch.id), "label": if ch.name.is_empty() { &ch.id } else { &ch.name }, "group": k.name }));
        }
    }
    for r in c.rooms.iter().filter(|r| !r.channel.is_empty()) {
        if !channels.iter().any(|o| o["value"] == r.channel.as_str()) {
            let (app, id) = r.channel.split_once('/').unwrap_or(("", &r.channel));
            channels.push(json!({ "value": r.channel, "label": id, "group": app }));
        }
    }
    // Une régie et ses canaux (les lignes des réglages, regroupées).
    let rooms: Vec<Value> = c
        .room_names()
        .iter()
        .map(|n| {
            let items: Vec<&str> = c
                .rooms
                .iter()
                .filter(|r| &r.room == n && !r.channel.is_empty())
                .map(|r| r.channel.as_str())
                .collect();
            json!({ "name": n, "items": items })
        })
        .collect();
    // `place` : ces sections se montrent dans Réglages › Rédaction du Core, avec les siennes.
    json!({ "sections": [{
        "id": "redaction",
        "name": w("Stories", "Sujets"),
        "icon": "newspaper",
        "cards": [{
            "title": w("Stories", "Sujets"),
            "icon": "newspaper",
            "fields": [
                { "key": "readRate", "type": "number", "label": w("Reading speed", "Vitesse de lecture"), "value": c.read_rate, "min": 60, "max": 400, "step": 5, "unit": w("words/min", "mots/min") },
                { "key": "kinds", "type": "text", "label": w("Story types", "Types de sujet"), "value": c.kinds.join(", "), "placeholder": "CAM, SUJET, DUPLEX" },
                { "key": "heldKinds", "type": "text", "label": w("Types with a held duration", "Types à durée tenue"), "value": c.held_kinds.join(", "), "placeholder": "DUPLEX, PLATEAU, ITW" },
            ],
        }],
    }, {
        "id": "rooms",
        "place": "newsroom/rooms",
        "name": w("Control rooms", "Régies"),
        "icon": "sliders-horizontal",
        "cards": [{
            "title": w("Control rooms", "Régies"),
            "icon": "sliders-horizontal",
            "fields": [
                { "key": "rooms", "type": "sets", "label": "", "value": rooms, "options": channels, "placeholder": w("Control room A", "Régie A") },
            ],
        }],
    }, {
        "id": "devices",
        "place": "newsroom/connectors",
        "name": w("Devices", "Appareils"),
        "icon": "radio",
        "cards": [{
            "title": w("External devices", "Appareils externes"),
            "icon": "radio",
            "fields": [
                { "key": "devices", "type": "list", "label": "", "value": c.devices, "columns": [
                    { "key": "name", "label": w("Name", "Nom"), "placeholder": "Mimir", "width": 2 },
                    { "key": "mosId", "label": "MOS ID", "placeholder": "mimir.mos", "width": 2 },
                    { "key": "host", "label": w("Address", "Adresse"), "placeholder": "10.0.0.20", "width": 2 },
                    { "key": "lowerPort", "label": w("Lower", "Bas"), "type": "number", "placeholder": "10540" },
                    { "key": "upperPort", "label": w("Upper", "Haut"), "type": "number", "placeholder": "10541" },
                    { "key": "rooms", "label": w("Control rooms", "Régies"), "placeholder": w("all", "toutes"), "width": 2 },
                    { "key": "plugin", "label": w("HTML5 plugin", "Plugin HTML5"), "placeholder": "https://…", "width": 3 },
                    { "key": "enabled", "label": w("On", "Actif"), "type": "switch" },
                ]},
            ],
        }],
    }, {
        "id": "protocol",
        "place": "newsroom/protocol",
        "name": w("Protocol", "Protocole"),
        "icon": "cast",
        "cards": [{
            "title": "Newsroom",
            "icon": "cast",
            "fields": [
                { "key": "ncsId", "type": "text", "label": "NCS ID", "value": c.ncs_id, "placeholder": "strata.newsroom" },
                { "key": "lowerPort", "type": "number", "label": w("Lower port", "Port bas"), "value": c.lower_port, "min": 1, "max": 65535, "step": 1 },
                { "key": "upperPort", "type": "number", "label": w("Upper port", "Port haut"), "value": c.upper_port, "min": 1, "max": 65535, "step": 1 },
            ],
        }],
    }, {
        "id": "wires",
        "name": w("Wires", "Dépêches"),
        "icon": "rss",
        "cards": [{
            "title": w("Feeds", "Flux"),
            "icon": "rss",
            "fields": [
                { "key": "feeds", "type": "list", "label": w("RSS or Atom feeds", "Flux RSS ou Atom"), "value": c.feeds, "columns": [
                    { "key": "name", "label": w("Name", "Nom"), "placeholder": "AFP", "width": 2 },
                    { "key": "url", "label": "URL", "placeholder": "https://example.com/feed.xml", "width": 5 },
                    { "key": "enabled", "label": w("On", "Actif"), "type": "switch" },
                ]},
            ],
        }],
    }]})
}

fn speaks_french(me: &User) -> bool {
    me.lang.is_empty() || me.lang.starts_with("fr")
}

async fn get_settings(State(s): State<Arc<App>>, me: User) -> ApiResult<Json<Value>> {
    if !me.admin {
        return Err((
            StatusCode::FORBIDDEN,
            "only the server administrators".into(),
        ));
    }
    Ok(Json(doc(&s, speaks_french(&me))))
}

/// Une régie telle que le Core la renvoie : son nom et ses canaux cochés.
#[derive(Deserialize)]
struct RoomSet {
    #[serde(default)]
    name: String,
    #[serde(default)]
    items: Vec<String>,
}

#[derive(Deserialize)]
struct Put {
    #[serde(default)]
    values: Map<String, Value>,
}

async fn put_settings(
    State(s): State<Arc<App>>,
    me: User,
    Json(b): Json<Put>,
) -> ApiResult<Json<Value>> {
    if !me.admin {
        return Err((
            StatusCode::FORBIDDEN,
            "only the server administrators".into(),
        ));
    }
    let mut c = s.settings();
    for (k, v) in &b.values {
        match k.as_str() {
            "readRate" => {
                if let Some(n) = v
                    .as_u64()
                    .or_else(|| v.as_str().and_then(|x| x.parse().ok()))
                {
                    c.read_rate = n.min(1000) as u32;
                }
            }
            "kinds" => {
                if let Some(t) = v.as_str() {
                    c.kinds = t.split([',', ';', '\n']).map(str::to_string).collect();
                }
            }
            "heldKinds" => {
                if let Some(t) = v.as_str() {
                    c.held_kinds = t.split([',', ';', '\n']).map(str::to_string).collect();
                }
            }
            "ncsId" => {
                if let Some(t) = v.as_str() {
                    c.ncs_id = t.to_string();
                }
            }
            "lowerPort" | "upperPort" => {
                let n = v
                    .as_u64()
                    .or_else(|| v.as_str().and_then(|x| x.parse().ok()))
                    .filter(|n| (1..=65535).contains(n))
                    .ok_or((StatusCode::BAD_REQUEST, "ports are 1 to 65535".to_string()))?
                    as u16;
                if k == "lowerPort" {
                    c.lower_port = n;
                } else {
                    c.upper_port = n;
                }
            }
            "devices" => {
                c.devices = serde_json::from_value::<Vec<Device>>(v.clone())
                    .map_err(|e| (StatusCode::BAD_REQUEST, format!("devices: {e}")))?;
            }
            "rooms" => {
                // Une régie et ses canaux : une ligne par canal (une seule, vide, sans canal).
                let sets = serde_json::from_value::<Vec<RoomSet>>(v.clone())
                    .map_err(|e| (StatusCode::BAD_REQUEST, format!("rooms: {e}")))?;
                c.rooms = sets
                    .into_iter()
                    .flat_map(|r| {
                        let items = if r.items.is_empty() {
                            vec![String::new()]
                        } else {
                            r.items
                        };
                        items.into_iter().map(move |channel| RoomChannel {
                            room: r.name.clone(),
                            channel,
                        })
                    })
                    .collect();
            }
            "feeds" => {
                c.feeds = serde_json::from_value::<Vec<Feed>>(v.clone())
                    .map_err(|e| (StatusCode::BAD_REQUEST, format!("feeds: {e}")))?;
            }
            _ => {}
        }
    }
    c.check().map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    if c.lower_port == c.upper_port {
        return Err((
            StatusCode::BAD_REQUEST,
            "the lower and upper ports must differ".into(),
        ));
    }
    s.set_settings(c)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    tracing::info!("settings changed by {} (in the Core)", me.name);
    Ok(Json(doc(&s, speaks_french(&me))))
}
