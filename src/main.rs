//! Strata Newsroom : la rédaction d'un serveur Strata (conducteurs, sujets, travail à plusieurs ;
//! plus tard le MOS, le prompteur, le planning et les dépêches). Une appli derrière le Core
//! (docs/APPLIS.md du Core) : elle écoute sur `STRATA_APP_BIND`, le Core la relaie et dit qui est
//! connecté (`X-Strata-*`).
mod api;
mod audit;
mod call;
mod hub;
mod model;
mod mos;
mod people;
mod plan;
mod rights;
mod shows;
mod store;
mod strata;
mod user;
mod wires;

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
    /// Les types à durée tenue : le prévu fait foi dans le minutage (interview, duplex, plateau).
    pub held_kinds: Vec<String>,
    /// Le NCS ID de cette rédaction, donné aux appareils MOS.
    pub ncs_id: String,
    /// Les ports où les appareils lui parlent (les 10540/10541 de la machine sont au Core).
    pub lower_port: u16,
    pub upper_port: u16,
    /// Les appareils MOS en plus du Core (serveurs vidéo, MAM, prompteur…).
    pub devices: Vec<Device>,
    /// D'avant : les plugins HTML5 à part. Chacun est maintenant sur la ligne de son appareil
    /// (`Device::plugin`) ; relus ici, ils y sont rangés.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub plugins: Vec<PluginLink>,
    /// Les flux des dépêches (RSS ou Atom).
    pub feeds: Vec<Feed>,
    /// Les régies de production : une ligne par canal qu'une régie se réserve.
    pub rooms: Vec<RoomChannel>,
}

/// Un canal d'une régie : `channel` est `<connecteur>/<canal>` (un plugin du Core et l'un de ses
/// canaux), ou vide (la régie existe, sans canal).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RoomChannel {
    pub room: String,
    pub channel: String,
}

/// Un appareil MOS : la rédaction lui envoie les conducteurs et lui demande ses objets (s'il a
/// une adresse), et ouvre son plugin HTML5 dans le panneau de droite (s'il en a un).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Device {
    pub name: String,
    pub mos_id: String,
    pub host: String,
    pub lower_port: u16,
    pub upper_port: u16,
    pub enabled: bool,
    /// Les régies qu'il sert (noms séparés par des virgules ; vide : toutes).
    pub rooms: String,
    /// L'adresse de son plugin HTML5 (MOS 2.8.5) ; vide : aucun.
    pub plugin: String,
}

impl Device {
    /// Reçoit-il les conducteurs de cette régie ? (un conducteur sans régie va à tous).
    pub fn serves(&self, room: &str) -> bool {
        let mut mine = self
            .rooms
            .split(',')
            .map(str::trim)
            .filter(|r| !r.is_empty());
        room.is_empty()
            || self.rooms.trim().is_empty()
            || mine.any(|r| r.eq_ignore_ascii_case(room))
    }
}

/// Un flux de dépêches (RSS 2.0 ou Atom), relu chaque minute.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Feed {
    pub name: String,
    pub url: String,
    pub enabled: bool,
}

/// Un plugin HTML5 tel qu'il était réglé avant (à part des appareils).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginLink {
    pub name: String,
    pub url: String,
    /// Le MOS ID de ses éléments (pour les rouvrir) ; vide : aucun.
    pub mos_id: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            read_rate: 168,
            kinds: ["CAM", "SUJET", "DUPLEX", "PLATEAU", "ITW", "MÉTÉO", "BRÈVE"]
                .map(String::from)
                .to_vec(),
            held_kinds: ["DUPLEX", "PLATEAU", "ITW"].map(String::from).to_vec(),
            ncs_id: "strata.newsroom".into(),
            lower_port: 10640,
            upper_port: 10641,
            devices: Vec::new(),
            plugins: Vec::new(),
            feeds: Vec::new(),
            rooms: Vec::new(),
        }
    }
}

/// Un MOS ID : 1 à 128 lettres, chiffres et signes, sans espace.
fn mos_id_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_graphic())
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
        let mut held = Vec::new();
        for k in std::mem::take(&mut self.held_kinds) {
            let k: String = k.trim().to_uppercase().chars().take(24).collect();
            if !k.is_empty() && !held.contains(&k) {
                held.push(k);
            }
        }
        held.truncate(40);
        self.held_kinds = held;
        for r in &mut self.rooms {
            r.room = r.room.trim().chars().take(60).collect();
            r.channel = r.channel.trim().chars().take(200).collect();
        }
        self.rooms.retain(|r| !r.room.is_empty());
        self.rooms.dedup();
        self.rooms.truncate(200);
        self.ncs_id = self.ncs_id.trim().to_string();
        if !mos_id_ok(&self.ncs_id) {
            self.ncs_id = Settings::default().ncs_id;
        }
        if self.lower_port == 0 {
            self.lower_port = 10640;
        }
        if self.upper_port == 0 || self.upper_port == self.lower_port {
            self.upper_port = self.lower_port.wrapping_add(1).max(1);
        }
        // Les plugins d'avant : sur la ligne de l'appareil du même MOS ID, sinon sur la leur.
        for p in std::mem::take(&mut self.plugins) {
            if !(p.url.trim().starts_with("https://") || p.url.trim().starts_with("http://")) {
                continue;
            }
            let mos_id = p.mos_id.trim();
            match self
                .devices
                .iter_mut()
                .find(|d| !mos_id.is_empty() && d.mos_id.trim() == mos_id && d.plugin.is_empty())
            {
                Some(d) => d.plugin = p.url,
                None => self.devices.push(Device {
                    name: p.name,
                    mos_id: mos_id.to_string(),
                    plugin: p.url,
                    enabled: true,
                    ..Device::default()
                }),
            }
        }
        for d in &mut self.devices {
            d.name = d.name.trim().chars().take(60).collect();
            d.mos_id = d.mos_id.trim().to_string();
            d.host = d.host.trim().to_string();
            d.plugin = d.plugin.trim().to_string();
            if !(d.plugin.starts_with("https://") || d.plugin.starts_with("http://")) {
                d.plugin.clear();
            }
            if d.lower_port == 0 {
                d.lower_port = 10540;
            }
            if d.upper_port == 0 {
                d.upper_port = 10541;
            }
        }
        self.devices.retain(|d| {
            !(d.name.is_empty() && d.mos_id.is_empty() && d.host.is_empty() && d.plugin.is_empty())
        });
        self.devices.truncate(32);
        for f in &mut self.feeds {
            f.name = f.name.trim().chars().take(40).collect();
            f.url = f.url.trim().to_string();
            if f.name.is_empty() {
                f.name = f.url.split('/').nth(2).unwrap_or("").to_string();
            }
        }
        self.feeds
            .retain(|f| f.url.starts_with("https://") || f.url.starts_with("http://"));
        self.feeds.truncate(32);
    }

    /// Ce qui ne peut pas être gardé (dit à l'administrateur).
    /// Les régies, dans l'ordre des réglages.
    pub fn room_names(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for r in &self.rooms {
            if !r.room.is_empty() && !out.contains(&r.room) {
                out.push(r.room.clone());
            }
        }
        out
    }

    /// Les canaux d'une régie : (connecteur, canal).
    pub fn room_channels(&self, room: &str) -> Vec<(String, String)> {
        self.rooms
            .iter()
            .filter(|r| !room.is_empty() && r.room == room)
            .filter_map(|r| r.channel.split_once('/'))
            .map(|(c, id)| (c.to_string(), id.to_string()))
            .collect()
    }

    pub(crate) fn check(&self) -> Result<(), String> {
        for d in &self.devices {
            if !d.mos_id.is_empty() && !mos_id_ok(&d.mos_id) {
                return Err(format!("not a MOS ID: {}", d.mos_id));
            }
            if d.host
                .contains(|c: char| c.is_whitespace() || "/?#@".contains(c))
            {
                return Err(format!("not an address: {}", d.host));
            }
        }
        Ok(())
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
    pub mos: mos::Mos,
    pub plans: plan::Plans,
    pub people: people::People,
    pub shows: shows::Shows,
    pub wires: wires::Wires,
    /// Les invités du plugin Call.
    pub call: call::Call,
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
        self.mos.settings_changed();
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
        .merge(plan::routes())
        .merge(people::routes())
        .merge(shows::routes())
        .merge(wires::routes())
        .merge(call::routes())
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
    let db = data_dir.join("newsroom.db");
    let opened = (
        plan::Plans::open(&db),
        wires::Wires::open(&db),
        people::People::open(&db),
        shows::Shows::open(&db),
    );
    let (plans, wires, people, shows) = match opened {
        (Ok(p), Ok(w), Ok(h), Ok(e)) => (p, w, h, e),
        (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => {
            tracing::error!("ERROR {e}");
            std::process::exit(1);
        }
    };
    let app = Arc::new(App {
        data_dir: data_dir.clone(),
        core_url: core_url.trim_end_matches('/').to_string(),
        hub: hub::Hub::new(store),
        mos: mos::Mos::default(),
        plans,
        wires,
        people,
        shows,
        call: call::Call::default(),
        settings: RwLock::new(Settings::load(&data_dir)),
        shared: Mutex::new(None),
    });
    if let Ok(all) = app.shows.all() {
        app.hub.set_chiefs(&all);
    }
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
    tokio::spawn(mos::run(app.clone()));
    tokio::spawn(wires::run(app.clone()));
    tokio::spawn(call::run(app.clone()));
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
            ncs_id: " ".into(),
            upper_port: 10640,
            devices: vec![Device {
                name: "Mimir".into(),
                mos_id: "mimir.mos".into(),
                host: "10.0.0.20".into(),
                enabled: true,
                ..Device::default()
            }],
            plugins: vec![
                PluginLink {
                    name: "x".into(),
                    url: "javascript:alert(1)".into(),
                    mos_id: String::new(),
                },
                PluginLink {
                    name: "Mimir".into(),
                    url: "https://mimir.example.com/plugin".into(),
                    mos_id: "mimir.mos".into(),
                },
                PluginLink {
                    name: "Prompteur".into(),
                    url: "https://prompt.example.com/".into(),
                    mos_id: String::new(),
                },
            ],
            ..Settings::default()
        };
        s.clamp();
        assert_eq!(
            (s.read_rate, s.kinds),
            (60, vec!["CAM".to_string(), "SUJET".to_string()])
        );
        assert_eq!(
            (s.ncs_id.as_str(), s.upper_port),
            ("strata.newsroom", 10641)
        );
        // Les plugins d'avant : sur la ligne de leur appareil, ou sur la leur ; les adresses web seules.
        assert!(s.plugins.is_empty());
        let got: Vec<_> = s
            .devices
            .iter()
            .map(|d| (d.name.as_str(), d.host.as_str(), d.plugin.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                ("Mimir", "10.0.0.20", "https://mimir.example.com/plugin"),
                ("Prompteur", "", "https://prompt.example.com/"),
            ]
        );
    }
}
