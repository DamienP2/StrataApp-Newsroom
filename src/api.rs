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
    let core_plugins = tokio::task::spawn_blocking(move || s2.mos.core_plugins(&s2.core_url, &at))
        .await
        .unwrap_or_default();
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
    plugins.extend(set.plugins.iter().enumerate().map(|(i, p)| {
        json!({ "id": format!("own:{i}"), "name": if p.name.is_empty() { &p.url } else { &p.name }, "icon": "", "url": p.url, "mosId": p.mos_id, "app": "" })
    }));
    Ok(Json(json!({
        "ncsId": set.ncs_id,
        "devices": s.mos.devices(),
        "listenError": s.mos.listen_error(),
        "plugins": plugins,
    })))
}

#[derive(Deserialize)]
struct ObjQ {
    #[serde(default)]
    q: String,
    device: Option<String>,
}

async fn mos_objects(
    State(s): State<Arc<App>>,
    me: User,
    Query(q): Query<ObjQ>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.access")?;
    Ok(Json(
        json!({ "devices": s.mos.objects(q.device.as_deref(), &q.q, 300) }),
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
    let rights: Vec<&str> = [
        "newsroom.write",
        "newsroom.rundown",
        "newsroom.validate",
        "newsroom.manage",
        "newsroom.air",
        "newsroom.plan",
        "newsroom.people",
    ]
    .into_iter()
    .filter(|r| me.can(r))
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
    Json(n): Json<hub::NewRundown>,
) -> ApiResult<Json<Value>> {
    need(&me, "newsroom.manage")?;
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
    need(&me, "newsroom.manage")?;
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
            wires: crate::wires::Wires::memory(),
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

    #[tokio::test]
    async fn rundown_flow() {
        let app = app();
        let all =
            "newsroom.access,newsroom.write,newsroom.rundown,newsroom.validate,newsroom.manage";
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
        assert_eq!(
            (
                d["stories"][0]["slug"].as_str(),
                d["stories"][1]["brk"].as_bool()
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
        assert_eq!(l["rundowns"][0]["stories"], 2);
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
}
