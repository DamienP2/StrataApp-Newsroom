//! Les réglages de Newsroom montrés par le Core (Strata Core › Newsroom) : les sections, leurs
//! champs et leurs valeurs (`GET /strata/settings`), les valeurs changées (`PUT`), et le Core qui
//! dit que ses réglages ont changé (`POST /strata/changed`).
use axum::{
    extract::State,
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::Arc;

use crate::{user::User, ApiResult, App};

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/strata/settings", get(get_settings).put(put_settings))
        .route("/strata/changed", post(changed))
}

async fn changed() -> StatusCode {
    StatusCode::NO_CONTENT
}

fn doc(s: &App, fr: bool) -> Value {
    let c = s.settings();
    let w = |en: &'static str, f: &'static str| if fr { f } else { en };
    json!({ "sections": [{
        "id": "redaction",
        "name": w("Newsroom", "Rédaction"),
        "icon": "newspaper",
        "cards": [{
            "title": w("Stories", "Sujets"),
            "icon": "newspaper",
            "fields": [
                { "key": "readRate", "type": "number", "label": w("Reading speed", "Vitesse de lecture"), "value": c.read_rate, "min": 60, "max": 400, "step": 5, "unit": w("words/min", "mots/min") },
                { "key": "kinds", "type": "text", "label": w("Story types", "Types de sujet"), "value": c.kinds.join(", "), "placeholder": "CAM, SUJET, DUPLEX" },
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
            _ => {}
        }
    }
    s.set_settings(c)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    tracing::info!("settings changed by {} (in the Core)", me.name);
    Ok(Json(doc(&s, speaks_french(&me))))
}
