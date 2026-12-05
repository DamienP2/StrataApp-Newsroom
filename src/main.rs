//! Strata Newsroom : la rédaction d'un serveur Strata (conducteurs, sujets, travail à plusieurs ;
//! plus tard le MOS, le prompteur, le planning et les dépêches). Une appli derrière le Core
//! (docs/APPLIS.md du Core) : elle écoute sur `STRATA_APP_BIND`, le Core la relaie et dit qui est
//! connecté (`X-Strata-*`).
mod api;
mod hub;
mod model;
mod store;
mod strata;
mod user;

use axum::{
    http::{header, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

pub type ApiResult<T> = Result<T, (StatusCode, String)>;

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Les réglages de Newsroom (`settings.json`), changés dans le Core (Strata Core › Newsroom).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// La vitesse de lecture des présentateurs (mots par minute) : la durée d'un texte.
    pub read_rate: u32,
    /// Les types de sujet proposés, dans l'ordre.
    pub kinds: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            read_rate: 168,
            kinds: ["CAM", "SUJET", "DUPLEX", "PLATEAU", "ITW", "MÉTÉO", "BRÈVE"]
                .map(String::from)
                .to_vec(),
        }
    }
}

impl Settings {
    fn file(dir: &Path) -> PathBuf {
        dir.join("settings.json")
    }

    pub fn load(dir: &Path) -> Settings {
        let mut s: Settings = std::fs::read_to_string(Self::file(dir))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        s.clamp();
        s
    }

    pub(crate) fn clamp(&mut self) {
        self.read_rate = self.read_rate.clamp(60, 400);
        let mut seen = Vec::new();
        for k in std::mem::take(&mut self.kinds) {
            let k: String = k.trim().to_uppercase().chars().take(24).collect();
            if !k.is_empty() && !seen.contains(&k) {
                seen.push(k);
            }
        }
        seen.truncate(40);
        self.kinds = if seen.is_empty() {
            Settings::default().kinds
        } else {
            seen
        };
    }

    pub(crate) fn save(&self, dir: &Path) -> std::io::Result<()> {
        let tmp = Self::file(dir).with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self).unwrap_or_default())?;
        std::fs::rename(tmp, Self::file(dir))
    }
}

pub struct App {
    pub data_dir: PathBuf,
    pub core_url: String,
    pub hub: hub::Hub,
    settings: RwLock<Settings>,
    /// Ce que le Core partage (fuseau horaire), gardé un instant.
    shared: Mutex<Option<(Instant, Value)>>,
}

impl App {
    pub fn settings(&self) -> Settings {
        self.settings.read().unwrap().clone()
    }

    pub fn set_settings(&self, mut v: Settings) -> std::io::Result<Settings> {
        v.clamp();
        v.save(&self.data_dir)?;
        *self.settings.write().unwrap() = v.clone();
        Ok(v)
    }

    /// Le fuseau horaire du serveur (celui du Core).
    pub fn timezone(&self) -> Option<String> {
        let mut c = self.shared.lock().unwrap();
        if c.as_ref()
            .is_none_or(|(t, _)| t.elapsed() > Duration::from_secs(60))
        {
            let agent: ureq::Agent = ureq::Agent::config_builder()
                .timeout_global(Some(Duration::from_secs(2)))
                .build()
                .into();
            let v = agent
                .get(format!("{}/api/hardware/shared", self.core_url))
                .header("X-Strata-App", "newsroom")
                .call()
                .ok()
                .and_then(|mut r| r.body_mut().read_json::<Value>().ok())
                .unwrap_or(Value::Null);
            *c = Some((Instant::now(), v));
        }
        c.as_ref()
            .and_then(|(_, v)| v["clock"]["timezone"].as_str().map(str::to_string))
    }
}

#[derive(rust_embed::RustEmbed)]
#[folder = "web/dist"]
#[allow_missing = true]
struct Web;

/// L'interface : les fichiers construits (`web/dist`), `index.html` pour toute autre adresse.
async fn web(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let (file, path) = match Web::get(path) {
        Some(f) if !path.is_empty() => (f, path.to_string()),
        _ => match Web::get("index.html") {
            Some(f) => (f, "index.html".to_string()),
            None => {
                return (
                    StatusCode::NOT_FOUND,
                    "the interface is not built (web/dist)",
                )
                    .into_response()
            }
        },
    };
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, mime.as_ref().to_string()),
            (header::CACHE_CONTROL, cache.to_string()),
        ],
        file.data,
    )
        .into_response()
}

pub fn router(app: Arc<App>) -> axum::Router {
    api::routes()
        .merge(strata::routes())
        .fallback(web)
        .with_state(app)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .with_ansi(false)
        .init();
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!("strata-newsroom {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let bind = std::env::var("STRATA_APP_BIND").unwrap_or_else(|_| "127.0.0.1:8104".into());
    let data_dir =
        PathBuf::from(std::env::var("STRATA_APP_DATA").unwrap_or_else(|_| "data".into()));
    let core_url =
        std::env::var("STRATA_CORE_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".into());
    if let Err(e) = std::fs::create_dir_all(&data_dir) {
        tracing::error!("ERROR cannot create {}: {e}", data_dir.display());
    }
    let store = match store::Store::open(&data_dir.join("newsroom.db")) {
        Ok(s) => s,
        Err(e) => {
            tracing::error!("ERROR {e}");
            std::process::exit(1);
        }
    };
    let app = Arc::new(App {
        data_dir: data_dir.clone(),
        core_url: core_url.trim_end_matches('/').to_string(),
        hub: hub::Hub::new(store),
        settings: RwLock::new(Settings::load(&data_dir)),
        shared: Mutex::new(None),
    });
    tracing::info!(
        "Strata Newsroom {} on {bind}, Core {core_url}",
        env!("CARGO_PKG_VERSION")
    );
    let listener = match tokio::net::TcpListener::bind(&bind).await {
        Ok(l) => l,
        Err(e) => {
            tracing::error!("ERROR cannot listen on {bind}: {e}");
            std::process::exit(1);
        }
    };
    let shutdown = async {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("SIGTERM");
        tokio::select! {
            _ = term.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
    };
    let _ = axum::serve(listener, router(app))
        .with_graceful_shutdown(shutdown)
        .await;
    tracing::info!("Strata Newsroom stopped");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_bounds() {
        let mut s = Settings {
            read_rate: 5,
            kinds: vec![" cam ".into(), "CAM".into(), "".into(), "sujet".into()],
        };
        s.clamp();
        assert_eq!(
            (s.read_rate, s.kinds),
            (60, vec!["CAM".to_string(), "SUJET".to_string()])
        );
    }
}
