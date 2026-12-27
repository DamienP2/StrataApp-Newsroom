//! L'API du navigateur (relayée par le Core, qui dit qui est connecté).
//!
//! - `GET /api/me` : qui, ses droits, le serveur et son heure.
//! - `GET /api/settings` : la vitesse de lecture, les types de sujet.
//! - `GET /api/rundowns?from=AAAA-MM-JJ` : les conducteurs ; `POST` : en créer un.
//! - `GET /api/rundowns/:id` : un conducteur et ses sujets ; `DELETE` : le supprimer.
//! - `POST /api/rundowns/:id/ops` `{"ops": [...]}` : des changements (voir [`crate::model::Op`]).
//! - `GET /api/ws` : les changements des autres et la présence (voir [`crate::hub`]).
//! - `GET /api/mos` : les appareils MOS et leur état, les plugins HTML5 ; `GET /api/mos/objects`
//!   (`?q=`, `?device=`) : leurs objets (voir [`crate::mos`]).
//! - `GET /api/rundowns/:id/send/preview` (`?room=`) : ce que l'envoi en régie ferait partir, à
//!   chaque appareil, et ce qui ne part pas.
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

use crate::{hub, model::Op, user::User, ApiResult, App, Settings};

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/strata/access", get(access))
        .route("/api/me", get(me))
        .route("/api/settings", get(settings))
        .route("/api/rundowns", get(list).post(create))
        .route("/api/rundowns/{id}", get(one).delete(remove))
        .route("/api/rundowns/{id}/ops", post(ops))
        .route("/api/rundowns/{id}/history", get(history))
        .route("/api/rundowns/{id}/copy", post(copy))
        .route("/api/ws", get(hub::ws))
        .route("/api/mos", get(mos))
        .route("/api/mos/objects", get(mos_objects))
        .route("/api/rundowns/{id}/places", post(reserve))
        .route("/api/rundowns/{id}/send/preview", get(send_preview))
        .route("/api/sources", get(sources))
        .route("/api/sources/preview.jpg", get(source_preview))
}

/// Les appareils MOS (le Core d'abord) et les plugins HTML5 : ceux des plugins Strata (à
/// l'adresse où la personne arrive), puis ceux des réglages.
async fn mos(State(s): State<Arc<App>>, headers: HeaderMap, me: User) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    let at = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get("host"))
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let s2 = s.clone();
    let core_at = tokio::task::spawn_blocking(move || s2.mos.core_at(&s2.core_url, &at))
        .await
        .unwrap_or_default();
    let core_plugins = &core_at.plugins;
    let core = s.mos.core();
    let core_id = core
        .as_ref()
        .filter(|c| c.enabled)
        .map(|c| c.mos_id.clone())
        .unwrap_or_default();
    let set = s.settings();
    let mut plugins: Vec<Value> = core_plugins
        .iter()
        .filter(|p| p.running)
        .map(|p| json!({ "id": format!("core:{}", p.id), "name": p.name, "icon": p.icon, "url": p.url, "mosId": core_id, "app": p.id }))
        .collect();
    // Ceux des appareils Strata qui nous suivent (dédiés, serveurs reliés) : des plugins HTML5,
    // comme ceux des réglages.
    plugins.extend(core_at.followers.iter().flat_map(|f| {
        f.plugins.iter().filter(|p| p.running).map(move |p| {
            json!({ "id": format!("follow:{}:{}", f.mos_id, p.id), "name": if f.server_name.is_empty() { p.name.clone() } else { format!("{} · {}", p.name, f.server_name) }, "icon": p.icon, "url": p.url, "mosId": f.mos_id, "app": "" })
        })
    }));
    plugins.extend(set.devices.iter().enumerate().filter(|(_, d)| !d.plugin.is_empty()).map(|(i, d)| {
        json!({ "id": format!("own:{i}"), "name": if d.name.is_empty() { &d.plugin } else { &d.name }, "icon": "", "url": d.plugin, "mosId": d.mos_id, "app": "" })
    }));
    Ok(Json(json!({
        "ncsId": set.ncs_id,
        "devices": s.mos.devices(),
        "listenError": s.mos.listen_error(),
        // Le MOS du Core activé : sans lui, rien ne part vers les plugins Strata.
        "coreMos": !core_id.is_empty(),
        "plugins": plugins,
        // Les plugins Strata chez qui réserver une place (une vidéo à fournir).
        "places": core_at.connectors.iter().filter(|c| !core_id.is_empty() && c.running && c.create).map(|c| json!({ "id": c.id, "name": c.name })).collect::<Vec<_>>(),
        // L'adresse de chaque plugin Strata pour cette personne : ses lectures et ses images.
        "bases": core_at.connectors.iter().map(|c| (c.id.clone(), json!(c.base))).collect::<serde_json::Map<String, Value>>(),
        // Les plugins Strata connectés : leur genre (Graphics, extraits, médias, lecteurs) et leurs canaux.
        "connectors": core_at.connectors.iter().map(|c| json!({ "id": c.id, "name": c.name, "kind": c.kind, "icon": c.icon, "running": c.running, "channels": c.channels })).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize)]
struct ObjQ {
    #[serde(default)]
    q: String,
    device: Option<String>,
    /// La bibliothèque s'ouvre : relire les objets des appareils.
    #[serde(default)]
    fresh: bool,
}

async fn mos_objects(
    State(s): State<Arc<App>>,
    me: User,
    Query(q): Query<ObjQ>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    if q.fresh {
        s.mos.refresh_objects();
    }
    Ok(Json(
        json!({ "devices": s.mos.objects(q.device.as_deref(), &q.q, 300) }),
    ))
}

#[derive(Deserialize)]
struct RoomQ {
    room: Option<String>,
}

/// Le récapitulatif de l'envoi en régie : ce qui partirait, tiré de ce qui part vraiment.
async fn send_preview(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Query(q): Query<RoomQ>,
) -> ApiResult<Json<crate::mos::SendPreview>> {
    need(&me, "newsroom.access")?;
    let d = s.hub.doc(&id)?;
    let room = q.room.filter(|r| !r.trim().is_empty());
    Ok(Json(crate::mos::send_preview(&s, &d, room)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reserve {
    story: String,
    #[serde(default)]
    after: Option<String>,
    /// L'élément à fournir que la place remplace.
    #[serde(default)]
    block: Option<String>,
    connector: String,
    slug: String,
    #[serde(default)]
    secs: u32,
}

/// « Vidéo à fournir » : une place réservée chez un plugin Strata (le montage la remplira), mise
/// dans le sujet.
async fn reserve(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Json(b): Json<Reserve>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.media")?;
    let slug: String = b.slug.trim().chars().take(120).collect();
    if slug.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "a title is needed".into()));
    }
    let group = s
        .hub
        .list(None)?
        .into_iter()
        .find(|r| r.id == id)
        .map(|r| r.name)
        .ok_or((StatusCode::NOT_FOUND, "unknown rundown".to_string()))?;
    // Pour le plugin qui la remplit : le sujet et ceux qui le font (sa liste de tâches).
    let about = s
        .hub
        .story(&id, &b.story)
        .map(|st| {
            let who: Vec<&str> = st.crew.iter().map(|p| p.name.as_str()).collect();
            json!({ "story": st.slug, "for": who }).to_string()
        })
        .unwrap_or_default();
    let o = crate::mos::reserve(
        &s,
        &b.connector,
        &slug,
        &group,
        b.secs.min(24 * 3600),
        &me.display,
        &about,
    )
    .await
    .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
    let core = s.mos.core().map(|c| c.mos_id).unwrap_or_default();
    let xml = crate::mos::proto::item_xml("", &o.item(&core));
    let op = match b.block {
        Some(block) => crate::model::Op::ReplaceMos {
            story: b.story,
            block,
            xml,
            kind: "VIDEO".into(),
        },
        None => crate::model::Op::AddMos {
            story: b.story,
            after: b.after,
            xml,
            kind: "VIDEO".into(),
        },
    };
    Ok(Json(s.hub.apply(&me, &id, vec![op])?))
}

fn core_get(core_url: &str, path: &str) -> Option<ureq::http::Response<ureq::Body>> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(3)))
        .http_status_as_error(false)
        .build()
        .into();
    agent
        .get(format!("{core_url}{path}"))
        .header("X-Strata-App", "newsroom")
        .call()
        .ok()
        .filter(|r| r.status().is_success())
}

/// Les sources reçues par le Core (SDI, 2110, NDI, flux réseau) : ce qu'un direct porte.
async fn sources(State(s): State<Arc<App>>, me: User) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    let url = s.core_url.clone();
    let v = tokio::task::spawn_blocking(move || {
        core_get(&url, "/api/sources").and_then(|mut r| r.body_mut().read_json::<Value>().ok())
    })
    .await
    .ok()
    .flatten()
    .unwrap_or(Value::Null);
    let list: Vec<Value> = v["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|x| x["way"] == "in" && !x["video"].is_null())
        .map(|x| json!({ "key": x["key"], "label": x["label"], "kind": x["kind"] }))
        .collect();
    Ok(Json(json!({ "sources": list })))
}

#[derive(Deserialize)]
struct SourceQ {
    source: String,
}

/// L'image d'une source du Core (404 : pas de signal).
async fn source_preview(
    State(s): State<Arc<App>>,
    me: User,
    Query(q): Query<SourceQ>,
) -> ApiResult<impl axum::response::IntoResponse> {
    need(&me, "newsroom.access")?;
    let url = s.core_url.clone();
    let key: String = q
        .source
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    let img = tokio::task::spawn_blocking(move || {
        core_get(&url, &format!("/api/sources/preview.jpg?source={key}"))
            .and_then(|mut r| r.body_mut().with_config().limit(4 << 20).read_to_vec().ok())
    })
    .await
    .ok()
    .flatten()
    .ok_or((StatusCode::NOT_FOUND, "no signal".to_string()))?;
    Ok((
        [
            (axum::http::header::CONTENT_TYPE, "image/jpeg"),
            (axum::http::header::CACHE_CONTROL, "no-store"),
        ],
        img,
    ))
}

fn need(me: &User, right: &str) -> ApiResult<()> {
    if me.can(right) {
        Ok(())
    } else {
        Err((StatusCode::FORBIDDEN, format!("missing right: {right}")))
    }
}

/// Le cockpit demande si quelqu'un voit Newsroom.
async fn access(me: User) -> Json<Value> {
    Json(json!({ "access": me.can("newsroom.access") }))
}

async fn me(State(s): State<Arc<App>>, headers: HeaderMap, me: User) -> Json<Value> {
    let s2 = s.clone();
    let tz = tokio::task::spawn_blocking(move || s2.timezone())
        .await
        .ok()
        .flatten();
    // L'accès va de soi : la page est ouverte.
    let rights: Vec<&str> = crate::rights::RIGHTS
        .into_iter()
        .filter(|r| *r != "newsroom.access" && me.can(r))
        .collect();
    Json(json!({
        "user": me,
        "can": rights,
        "version": env!("CARGO_PKG_VERSION"),
        "server": std::env::var("STRATA_SERVER_NAME").unwrap_or_default(),
        "timezone": tz,
        "now": crate::now_ms(),
        // Le Core, vu du navigateur : les réglages de Newsroom y sont.
        "cockpit": headers.get("x-strata-cockpit").and_then(|v| v.to_str().ok()),
    }))
}

async fn settings(State(s): State<Arc<App>>, me: User) -> ApiResult<Json<Settings>> {
    need(&me, "newsroom.access")?;
    Ok(Json(s.settings()))
}

#[derive(Deserialize)]
struct From {
    from: Option<String>,
}

async fn list(
    State(s): State<Arc<App>>,
    me: User,
    Query(q): Query<From>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    Ok(Json(json!({ "rundowns": s.hub.list(q.from.as_deref())? })))
}

async fn create(
    State(s): State<Arc<App>>,
    me: User,
    Json(mut n): Json<hub::NewRundown>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.manage")?;
    // L'édition d'une émission : ce qui n'est pas dit vient d'elle.
    if let Some(e) = s
        .shows
        .get(n.show.trim())
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    {
        if n.name.trim().is_empty() {
            n.name = e.name.clone();
        }
        if n.room.trim().is_empty() {
            n.room = e.room.clone();
        }
        let kept = s.hub.list(None)?.iter().any(|r| r.id == e.template);
        if n.from.as_deref().is_none_or(str::is_empty) && kept {
            n.from = Some(e.template.clone());
        }
        if crate::model::clean_names(&n.presenters).is_empty() {
            n.presenters = e.presenters.iter().take(1).cloned().collect();
        }
        if n.start == 0 && n.end == 0 {
            (n.start, n.end) = (e.start, e.end);
        }
    }
    n.fresh = Some(s.settings().kinds.first().cloned().unwrap_or_default());
    Ok(Json(json!(s.hub.create(&me, n)?)))
}

async fn one(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    Ok(Json(s.hub.get(&id)?))
}

async fn remove(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    need(&me, "newsroom.manage.delete")?;
    s.hub.delete(&me, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Ops {
    ops: Vec<Op>,
}

async fn ops(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Json(b): Json<Ops>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    if b.ops.is_empty() || b.ops.len() > 200 {
        return Err((StatusCode::BAD_REQUEST, "1 to 200 changes at a time".into()));
    }
    Ok(Json(s.hub.apply(&me, &id, b.ops)?))
}

#[derive(Deserialize)]
struct HistQ {
    #[serde(default)]
    story: Option<String>,
}

async fn history(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Query(q): Query<HistQ>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    let story = q.story.filter(|x| !x.is_empty());
    Ok(Json(
        json!({ "entries": s.hub.history(&id, story.as_deref())? }),
    ))
}

#[derive(Deserialize)]
struct CopyB {
    /// Le conducteur d'où viennent les sujets.
    from: String,
    stories: Vec<String>,
}

/// Recopie des sujets de `from` à la fin du conducteur `id`.
async fn copy(
    State(s): State<Arc<App>>,
    me: User,
    Path(id): Path<String>,
    Json(b): Json<CopyB>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    if b.stories.is_empty() || b.stories.len() > 500 {
        return Err((StatusCode::BAD_REQUEST, "1 to 500 stories at a time".into()));
    }
    Ok(Json(
        json!({ "copied": s.hub.copy(&me, &id, &b.from, &b.stories)? }),
    ))
}

#[cfg(test)]
mod tests {
    use crate::{hub::Hub, store::Store, App, Settings};
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex, RwLock};
    use tower::ServiceExt;

    fn app() -> axum::Router {
        let dir = std::env::temp_dir().join(format!("newsroom-test-{}", crate::model::new_id("")));
        std::fs::create_dir_all(&dir).unwrap();
        crate::router(Arc::new(App {
            data_dir: dir,
            core_url: "http://127.0.0.1:1".into(),
            hub: Hub::new(Store::memory()),
            mos: crate::mos::Mos::default(),
            plans: crate::plan::Plans::memory(),
            people: crate::people::People::memory(),
            shows: crate::shows::Shows::memory(),
            wires: crate::wires::Wires::memory(),
            call: crate::call::Call::new("http://127.0.0.1:1"),
            settings: RwLock::new(Settings::default()),
            shared: Mutex::new(None),
        }))
    }

    async fn call(
        app: &axum::Router,
        method: &str,
        path: &str,
        rights: &str,
        body: Option<Value>,
    ) -> (u16, Value) {
        let mut r = Request::builder()
            .method(method)
            .uri(path)
            .header("x-strata-user-id", "u1")
            .header("x-strata-user", "ann")
            .header("x-strata-rights", rights);
        if body.is_some() {
            r = r.header("content-type", "application/json");
        }
        let req = r
            .body(
                body.map(|b| Body::from(b.to_string()))
                    .unwrap_or_else(Body::empty),
            )
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        let code = res.status().as_u16();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Le jour, pour les autres plugins : sans session (jamais relayé), les éditions et leur équipe.
    #[tokio::test]
    async fn the_day() {
        let app = app();
        let all = crate::rights::RIGHTS.join(",");
        let new = json!({ "name": "Le 20h", "day": "2026-12-28", "start": 72_000, "end": 74_400, "presenters": ["Ann"], "room": "Régie A" });
        assert_eq!(
            call(&app, "POST", "/api/rundowns", &all, Some(new)).await.0,
            200
        );
        let (code, v) = call(&app, "GET", "/strata/day?day=2026-12-28", "", None).await;
        assert_eq!(
            (code, v["shows"][0]["name"].as_str()),
            (200, Some("Le 20h"))
        );
        assert_eq!(v["shows"][0]["start"], 72_000);
        let (_, v) = call(&app, "GET", "/strata/day?day=2026-12-29", "", None).await;
        assert_eq!(v["shows"], json!([]));
        assert_eq!(
            call(&app, "GET", "/strata/day?day=x", "", None).await.0,
            400
        );
    }

    #[tokio::test]
    async fn rundown_flow() {
        let app = app();
        let all = crate::rights::RIGHTS.join(",");
        let all = all.as_str();
        // Sans en-têtes du Core : refusé.
        let res = app
            .clone()
            .oneshot(Request::get("/api/rundowns").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), 401);
        let (c, _) = call(
            &app,
            "POST",
            "/api/rundowns",
            "newsroom.access",
            Some(json!({ "name": "JT", "day": "2026-12-05" })),
        )
        .await;
        assert_eq!(c, 403);
        let (c, r) = call(
            &app,
            "POST",
            "/api/rundowns",
            all,
            Some(json!({ "name": "JT 13H", "day": "2026-12-05", "start": 46800, "end": 48600 })),
        )
        .await;
        assert_eq!(c, 200);
        let id = r["id"].as_str().unwrap().to_string();
        let ops = json!({ "ops": [
            { "op": "addStory", "slug": "OUVERTURE", "kind": "CAM", "plan": 40 },
            { "op": "addStory", "brk": true, "slug": "Pause" },
        ] });
        let (c, out) = call(
            &app,
            "POST",
            &format!("/api/rundowns/{id}/ops"),
            all,
            Some(ops),
        )
        .await;
        assert_eq!(
            (c, out["created"].as_array().map(|a| a.len())),
            (200, Some(2))
        );
        let (c, _) = call(
            &app,
            "POST",
            &format!("/api/rundowns/{id}/ops"),
            all,
            Some(json!({ "ops": [{ "op": "nope" }] })),
        )
        .await;
        assert_eq!(c, 422);
        let (_, d) = call(
            &app,
            "GET",
            &format!("/api/rundowns/{id}"),
            "newsroom.access",
            None,
        )
        .await;
        // Neuf : une séquence, un sujet vide, puis ce qui a été ajouté.
        assert_eq!(
            (
                d["stories"][0]["seq"].as_bool(),
                d["stories"][0]["slug"].as_str(),
                d["stories"][1]["slug"].as_str(),
                d["stories"][1]["kind"].as_str(),
            ),
            (Some(true), Some("Séquence"), Some(""), Some("CAM"))
        );
        assert_eq!(
            (
                d["stories"][2]["slug"].as_str(),
                d["stories"][3]["brk"].as_bool()
            ),
            (Some("OUVERTURE"), Some(true))
        );
        let (_, l) = call(
            &app,
            "GET",
            "/api/rundowns?from=2026-12-01",
            "newsroom.access",
            None,
        )
        .await;
        assert_eq!(l["rundowns"][0]["stories"], 4);
        let (_, me) = call(
            &app,
            "GET",
            "/api/me",
            "newsroom.access,newsroom.write",
            None,
        )
        .await;
        assert_eq!(me["can"], json!(["newsroom.write"]));
        let (c, _) = call(&app, "DELETE", &format!("/api/rundowns/{id}"), all, None).await;
        assert_eq!(c, 204);
    }

    /// Chaque droit ouvre son geste, et lui seul.
    #[tokio::test]
    async fn each_right_opens_its_own_routes() {
        let app = app();
        let all = crate::rights::RIGHTS.join(",");
        let but = |r: &str| {
            crate::rights::RIGHTS
                .into_iter()
                .filter(|x| *x != r)
                .collect::<Vec<_>>()
                .join(",")
        };
        let new = json!({ "name": "JT", "day": "2026-12-05", "start": 100, "end": 200 });
        let (_, r) = call(&app, "POST", "/api/rundowns", &all, Some(new.clone())).await;
        let id = r["id"].as_str().unwrap().to_string();
        let ops = format!("/api/rundowns/{id}/ops");
        let (_, out) = call(
            &app,
            "POST",
            &ops,
            &all,
            Some(json!({ "ops": [{ "op": "addStory", "slug": "UN" }] })),
        )
        .await;
        let s = out["created"][0].as_str().unwrap().to_string();
        let one = |v: Value| Some(json!({ "ops": [v] }));
        let patch = |f: Value| one(json!({ "op": "patchStory", "id": s, "fields": f }));
        let (_, h) = call(
            &app,
            "POST",
            "/api/people",
            &all,
            Some(json!({ "name": "Ada" })),
        )
        .await;
        let person = format!("/api/people/{}", h["id"].as_str().unwrap());
        let (_, e) = call(
            &app,
            "POST",
            "/api/shows",
            &all,
            Some(json!({ "name": "JT" })),
        )
        .await;
        let show = format!("/api/shows/{}", e["id"].as_str().unwrap());
        let doc = format!("/api/rundowns/{id}");
        let places = format!("/api/rundowns/{id}/places");
        // Refusé sans le droit de ce geste, même avec tous les autres.
        for (right, method, path, body) in [
            ("newsroom.manage", "POST", "/api/rundowns", Some(new)),
            ("newsroom.manage.delete", "DELETE", doc.as_str(), None),
            (
                "newsroom.shows",
                "POST",
                "/api/shows",
                Some(json!({ "name": "X" })),
            ),
            ("newsroom.shows", "PUT", &show, Some(json!({ "name": "X" }))),
            ("newsroom.shows", "DELETE", &show, None),
            (
                "newsroom.people",
                "POST",
                "/api/people",
                Some(json!({ "name": "X" })),
            ),
            (
                "newsroom.people",
                "PUT",
                &person,
                Some(json!({ "name": "X" })),
            ),
            ("newsroom.people.delete", "DELETE", &person, None),
            (
                "newsroom.media",
                "POST",
                &places,
                Some(json!({ "story": s, "connector": "livecut", "slug": "X" })),
            ),
            (
                "newsroom.media",
                "POST",
                &ops,
                one(json!({ "op": "addElement", "story": s, "kind": "VIDEO" })),
            ),
            (
                "newsroom.write",
                "POST",
                &ops,
                patch(json!({ "slug": "X" })),
            ),
            (
                "newsroom.write",
                "POST",
                &ops,
                one(json!({ "op": "addBlock", "story": s })),
            ),
            (
                "newsroom.validate",
                "POST",
                &ops,
                patch(json!({ "status": "ok" })),
            ),
            (
                "newsroom.rundown",
                "POST",
                &ops,
                one(json!({ "op": "addStory" })),
            ),
            (
                "newsroom.rundown",
                "POST",
                &ops,
                one(json!({ "op": "moveStory", "id": s })),
            ),
            (
                "newsroom.rundown",
                "POST",
                &ops,
                patch(json!({ "prep": true })),
            ),
            (
                "newsroom.rundown.delete",
                "POST",
                &ops,
                one(json!({ "op": "deleteStory", "id": s })),
            ),
            (
                "newsroom.rundown.setup",
                "POST",
                &ops,
                one(json!({ "op": "patchRundown", "start": 5 })),
            ),
            (
                "newsroom.send",
                "POST",
                &ops,
                one(json!({ "op": "patchRundown", "mos": true })),
            ),
            (
                "newsroom.send",
                "POST",
                &ops,
                one(json!({ "op": "sendRoom" })),
            ),
            (
                "newsroom.air",
                "POST",
                &ops,
                one(json!({ "op": "airStart" })),
            ),
        ] {
            let (c, _) = call(&app, method, path, &but(right), body).await;
            assert_eq!(c, 403, "{method} {path} without {right}");
        }
        // Et ouvert avec lui seul.
        for (right, body) in [
            (
                "newsroom.write",
                patch(json!({ "slug": "DEUX", "status": "review" })),
            ),
            (
                "newsroom.media",
                one(json!({ "op": "addElement", "story": s, "kind": "VIDEO" })),
            ),
            (
                "newsroom.validate",
                patch(json!({ "slug": "DEUX", "status": "ok" })),
            ),
            (
                "newsroom.rundown",
                patch(json!({ "prep": true, "slug": "DEUX" })),
            ),
            (
                "newsroom.rundown.setup",
                one(json!({ "op": "patchRundown", "start": 5, "room": "B" })),
            ),
            (
                "newsroom.send",
                one(json!({ "op": "patchRundown", "mos": true, "start": 5 })),
            ),
            (
                "newsroom.rundown.delete",
                one(json!({ "op": "deleteStory", "id": s })),
            ),
        ] {
            let (c, _) = call(
                &app,
                "POST",
                &ops,
                &format!("newsroom.access,{right}"),
                body,
            )
            .await;
            assert_eq!(c, 200, "{right}");
        }
        let (c, _) = call(&app, "DELETE", &person, "newsroom.people.delete", None).await;
        assert_eq!(c, 204);
        let (c, _) = call(&app, "DELETE", &doc, "newsroom.manage.delete", None).await;
        assert_eq!(c, 204);
    }

    #[tokio::test]
    async fn the_send_preview_and_the_show_graphics_playlists() {
        let app = app();
        let all = crate::rights::RIGHTS.join(",");
        let all = all.as_str();
        let (_, r) = call(
            &app,
            "POST",
            "/api/rundowns",
            all,
            Some(json!({ "name": "JT 20H", "day": "2026-12-07", "start": 72000, "end": 73800 })),
        )
        .await;
        let id = r["id"].as_str().unwrap().to_string();
        let (_, out) = call(
            &app,
            "POST",
            &format!("/api/rundowns/{id}/ops"),
            all,
            Some(json!({ "ops": [
                { "op": "addStory", "slug": "UN", "plan": 60 },
                { "op": "addStory", "brk": true, "slug": "Pause" },
                { "op": "addStory", "slug": "DEUX", "plan": 60 },
            ] })),
        )
        .await;
        let story = out["created"][0].as_str().unwrap().to_string();
        call(
            &app,
            "POST",
            &format!("/api/rundowns/{id}/ops"),
            all,
            Some(json!({ "ops": [
                { "op": "addElement", "story": story, "kind": "LIVE", "slug": "Duplex", "secs": 90 },
                { "op": "addElement", "story": story, "kind": "VIDEO", "slug": "ITW", "secs": 30 },
            ] })),
        )
        .await;
        let (c, p) = call(
            &app,
            "GET",
            &format!("/api/rundowns/{id}/send/preview?room=R%C3%A9gie%20B"),
            "newsroom.access",
            None,
        )
        .await;
        assert_eq!(c, 200);
        // Sans Core ni appareil : rien ne part, trois sujets à valider (avec le sujet vide d'un
        // conducteur neuf).
        assert_eq!(
            (&p["room"], &p["stories"], &p["items"], &p["waiting"]),
            (&json!("Régie B"), &json!(3), &json!(0), &json!(3))
        );
        assert_eq!(p["targets"], json!([]));
        assert_eq!(p["left"][0]["slug"], "Duplex");
        assert_eq!(p["left"][0]["page"], "A02");
        assert_eq!(p["left"][1]["kind"], "VIDEO");
        assert_eq!(p["left"][1]["secs"], 30);
        // Le conducteur n'a pas changé.
        let (_, r) = call(&app, "GET", &format!("/api/rundowns/{id}"), all, None).await;
        assert_eq!(r["rundown"]["room"], "");
        assert_eq!(r["rundown"]["mos"], false);
        // Les playlists Graphics : un réglage de l'émission.
        let (c, show) = call(
            &app,
            "POST",
            "/api/shows",
            all,
            Some(json!({ "name": "JT 20H", "gfxPages": true })),
        )
        .await;
        assert_eq!(c, 200);
        assert_eq!(show["gfxPages"], true);
        let sid = show["id"].as_str().unwrap().to_string();
        let (c, _) = call(
            &app,
            "PUT",
            &format!("/api/shows/{sid}"),
            all,
            Some(json!({ "name": "JT 20H", "gfxPages": false })),
        )
        .await;
        assert_eq!(c, 200);
        let (_, list) = call(&app, "GET", "/api/shows", all, None).await;
        assert_eq!(list["shows"][0]["gfxPages"], false);
    }
}
