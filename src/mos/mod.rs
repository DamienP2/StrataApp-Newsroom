//! Newsroom, rédaction MOS (NCS) : elle envoie ses conducteurs aux appareils MOS (`roCreate`,
//! puis chaque changement seul : `roElementAction`, `roMetadataReplace` ; `roReplace` quand il y
//! en a trop ; `roDelete`) et la position d'antenne (`roReadyToAir`, `roCtrl`) sur leur port
//! haut, leur demande leurs objets (`mosReqAll` sur leur port bas) et écoute ce qu'ils lui disent
//! (l'état des éléments `roElementStat`, les objets `mosObj` / `mosListAll`, `heartbeat`) sur ses
//! propres ports — ouverts aux seuls appareils des réglages et à cette machine.
//!
//! Elle s'annonce au Core (`POST /api/mos/ncs`) : il lui renvoie l'état des éléments sans réglage.
//!
//! Le premier appareil est le Core (son service MOS, `GET /api/mos/device`, quand il suit cette
//! rédaction) : ce qu'il reçoit, les plugins Strata le jouent (Graphics…). Puis ceux que le Core
//! dit la suivre (`followers`) : les appareils dédiés des plugins de ce serveur, et les Core (ou
//! appareils dédiés) des serveurs reliés qui l'ont choisie, sans rien saisir. Les autres (serveurs
//! vidéo, MAM, prompteur) sont dans les réglages. Seuls les conducteurs marqués « MOS » partent,
//! sans les pauses ni les sujets hors minutage ; à chaque appareil, ses seuls éléments.
pub mod proto;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    task::JoinHandle,
};

use crate::{model::Doc, App, Device, Settings};
use proto::{esc, hms, text, Encoding, MosObj};

/// Un message au plus (une liste d'objets de MAM peut être longue).
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
/// La réponse d'un appareil.
const ANSWER: Duration = Duration::from_secs(5);
/// Les objets d'un appareil sont redemandés.
const OBJECTS_EVERY: Duration = Duration::from_secs(60);
/// La bibliothèque ouverte : les objets relus, pas plus souvent que ça.
const OBJECTS_FRESH: Duration = Duration::from_secs(15);
const HEARTBEAT_EVERY: Duration = Duration::from_secs(30);

/// L'appareil MOS du Core et les plugins HTML5 des plugins Strata (`GET /api/mos/device`).
#[derive(Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CoreDevice {
    pub enabled: bool,
    pub mos_id: String,
    pub lower_port: u16,
    pub upper_port: u16,
    pub plugins: Vec<CorePlugin>,
    /// Les plugins Strata connectés à la rédaction, avec leurs canaux.
    pub connectors: Vec<Connector>,
    /// Les autres appareils Strata qui suivent cette rédaction (dédiés, serveurs reliés).
    pub followers: Vec<Follower>,
}

/// Un appareil Strata qui suit cette rédaction : un appareil dédié d'un plugin de ce serveur, ou un
/// appareil d'un serveur relié (son Core, ou un dédié), avec ses plugins HTML5.
#[derive(Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Follower {
    pub name: String,
    pub mos_id: String,
    pub host: String,
    pub lower_port: u16,
    pub upper_port: u16,
    /// Le serveur relié d'où il est (vide : ce serveur).
    pub server_name: String,
    pub plugins: Vec<CorePlugin>,
}

/// Un plugin Strata connecté à la rédaction : ce qu'il fournit et ses canaux.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Connector {
    pub id: String,
    pub name: String,
    pub icon: String,
    /// `cg`, `video`, `audio`, `record`, `stream`…
    pub kind: String,
    pub running: bool,
    /// Son adresse pour la personne (`at`).
    pub base: String,
    /// Sa page de plugin HTML5.
    pub url: Option<String>,
    pub objects: bool,
    /// La rédaction peut lui réserver une place (une vidéo à fournir).
    pub create: bool,
    pub channels: Vec<Channel>,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Channel {
    pub id: String,
    pub name: String,
    /// `player`, `recorder`… (vide : selon le type du plugin).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kind: String,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct CorePlugin {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub url: String,
    pub running: bool,
}

/// Un appareil à qui parler.
#[derive(Clone, Debug, PartialEq)]
struct Target {
    name: String,
    mos_id: String,
    host: String,
    lower: u16,
    upper: u16,
    core: bool,
    /// Un appareil Strata (le Core, ou un qui nous suit) ; sinon un appareil des réglages.
    strata: bool,
    /// Ses plugins HTML5 (leur icône).
    icon: String,
    /// Les régies qu'il sert (réglage de l'appareil ; le Core : toutes).
    serves: String,
}

impl Target {
    fn serves(&self, room: &str) -> bool {
        Device {
            rooms: self.serves.clone(),
            ..Device::default()
        }
        .serves(room)
    }
}

/// L'état d'un appareil, montré dans le panneau.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeviceState {
    pub name: String,
    pub mos_id: String,
    pub core: bool,
    pub connected: bool,
    pub error: Option<String>,
    /// La dernière réponse (ms Unix).
    pub last_at: Option<u64>,
    pub objects: usize,
}

#[derive(Default)]
struct State {
    devices: Vec<DeviceState>,
    /// Les objets, par MOS ID d'appareil.
    objects: HashMap<String, Vec<MosObj>>,
    core: Option<CoreDevice>,
    listen_error: Option<String>,
    /// Les adresses des appareils des réglages : les seules, avec cette machine, à pouvoir nous
    /// parler.
    allowed: Vec<IpAddr>,
    /// Les appareils dont les objets sont à relire sans attendre.
    refresh: Vec<String>,
    /// Le Core vu depuis une adresse (`at`), gardé un instant.
    plugins: HashMap<String, (Instant, CoreDevice)>,
    /// La dernière relecture demandée par la bibliothèque.
    fresh_at: Option<Instant>,
}

pub struct Mos {
    state: Mutex<State>,
    settings: watch::Sender<u64>,
    /// Réveille les appareils (des objets à relire).
    wake: tokio::sync::Notify,
}

impl Default for Mos {
    fn default() -> Self {
        Mos {
            state: Mutex::default(),
            settings: watch::Sender::new(0),
            wake: tokio::sync::Notify::new(),
        }
    }
}

impl Mos {
    /// La bibliothèque s'ouvre : les objets de tous les appareils relus maintenant (au plus toutes
    /// les `OBJECTS_FRESH`).
    pub fn refresh_objects(&self) {
        {
            let mut st = self.state.lock().unwrap();
            if st.fresh_at.is_some_and(|t| t.elapsed() < OBJECTS_FRESH) {
                return;
            }
            st.fresh_at = Some(Instant::now());
            let ids: Vec<String> = st.devices.iter().map(|d| d.mos_id.clone()).collect();
            for id in ids {
                if !st.refresh.contains(&id) {
                    st.refresh.push(id);
                }
            }
        }
        self.wake.notify_waiters();
    }

    pub fn settings_changed(&self) {
        self.settings.send_modify(|n| *n += 1);
    }

    fn update(&self, mos_id: &str, f: impl Fn(&mut DeviceState)) {
        let mut st = self.state.lock().unwrap();
        for d in st.devices.iter_mut().filter(|d| d.mos_id == mos_id) {
            f(d);
        }
    }

    fn set_objects(&self, mos_id: &str, objs: Vec<MosObj>) {
        let n = objs.len();
        self.state
            .lock()
            .unwrap()
            .objects
            .insert(mos_id.to_string(), objs);
        self.update(mos_id, |d| d.objects = n);
    }

    fn upsert_object(&self, mos_id: &str, o: MosObj) {
        let n = {
            let mut st = self.state.lock().unwrap();
            let list = st.objects.entry(mos_id.to_string()).or_default();
            match list.iter_mut().find(|x| x.obj_id == o.obj_id) {
                Some(x) => *x = o,
                None => list.push(o),
            }
            list.len()
        };
        self.update(mos_id, |d| d.objects = n);
    }

    pub fn devices(&self) -> Vec<DeviceState> {
        self.state.lock().unwrap().devices.clone()
    }

    pub fn listen_error(&self) -> Option<String> {
        self.state.lock().unwrap().listen_error.clone()
    }

    pub fn core(&self) -> Option<CoreDevice> {
        self.state.lock().unwrap().core.clone()
    }

    /// Les objets des appareils (`q` : dans le nom, le groupe ou la description), avec l'élément
    /// `<item>` que chacun devient dans un sujet.
    pub fn objects(&self, device: Option<&str>, q: &str, max: usize) -> Value {
        let q = q.trim().to_lowercase();
        let st = self.state.lock().unwrap();
        let out: Vec<Value> = st
            .devices
            .iter()
            .filter(|d| device.is_none_or(|x| x == d.mos_id))
            .map(|d| {
                let list = st.objects.get(&d.mos_id).map(Vec::as_slice).unwrap_or(&[]);
                let found: Vec<Value> = list
                    .iter()
                    .filter(|o| {
                        q.is_empty()
                            || o.slug.to_lowercase().contains(&q)
                            || o.group.to_lowercase().contains(&q)
                            || o.description.to_lowercase().contains(&q)
                    })
                    .take(max)
                    .map(|o| {
                        let mut v = serde_json::to_value(o).unwrap_or_default();
                        v["xml"] = Value::String(proto::item_xml("", &o.item(&d.mos_id)));
                        v
                    })
                    .collect();
                serde_json::json!({ "mosId": d.mos_id, "name": d.name, "objects": found })
            })
            .collect();
        Value::Array(out)
    }

    /// Les plugins HTML5 des plugins Strata, à l'adresse où la personne les ouvre (`at`).
    pub fn core_plugins(&self, core_url: &str, at: &str) -> Vec<CorePlugin> {
        self.core_at(core_url, at).plugins
    }

    /// Le Core tel que la personne le voit : les adresses de ses plugins sont pour elle (`at`).
    pub fn core_at(&self, core_url: &str, at: &str) -> CoreDevice {
        if let Some((t, p)) = self.state.lock().unwrap().plugins.get(at) {
            if t.elapsed() < Duration::from_secs(30) {
                return p.clone();
            }
        }
        let got = fetch_core(core_url, Some(at));
        let mut st = self.state.lock().unwrap();
        match got {
            Some(p) => {
                if st.plugins.len() > 64 {
                    st.plugins.clear();
                }
                st.plugins
                    .insert(at.to_string(), (Instant::now(), p.clone()));
                p
            }
            None => st.core.clone().unwrap_or_default(),
        }
    }
}

/// `GET <Core>/api/mos/device` (bloquant, 2 s au plus).
fn fetch_core(core_url: &str, at: Option<&str>) -> Option<CoreDevice> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(2)))
        .build()
        .into();
    let mut req = agent
        .get(format!("{core_url}/api/mos/device"))
        .header("X-Strata-App", "newsroom");
    if let Some(at) = at.filter(|a| !a.is_empty()) {
        req = req.query("at", at);
    }
    req.call()
        .ok()
        .and_then(|mut r| r.body_mut().read_json::<CoreDevice>().ok())
}

/// `POST <Core>/api/mos/ncs` (bloquant, 2 s au plus) : notre NCS ID et notre port haut.
fn announce(core_url: &str, ncs_id: &str, upper_port: u16) -> bool {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(2)))
        .build()
        .into();
    agent
        .post(format!("{core_url}/api/mos/ncs"))
        .header("X-Strata-App", "newsroom")
        .send_json(serde_json::json!({ "ncsId": ncs_id, "upperPort": upper_port }))
        .is_ok()
}

/// Les appareils à qui parler : le Core (son MOS en marche, s'il nous suit), ceux qui nous
/// suivent, puis ceux des réglages. Un MOS ID déjà pris : le premier seul.
fn targets(set: &Settings, core: Option<&CoreDevice>) -> Vec<Target> {
    let mut out: Vec<Target> = Vec::new();
    if let Some(c) = core.filter(|c| c.enabled && !c.mos_id.is_empty()) {
        out.push(Target {
            name: "Core".into(),
            mos_id: c.mos_id.clone(),
            host: "127.0.0.1".into(),
            lower: c.lower_port,
            upper: c.upper_port,
            core: true,
            strata: true,
            icon: String::new(),
            serves: String::new(),
        });
    }
    for f in core.map(|c| c.followers.as_slice()).unwrap_or_default() {
        if f.mos_id.is_empty() || f.host.is_empty() || out.iter().any(|t| t.mos_id == f.mos_id) {
            if !f.mos_id.is_empty() {
                tracing::debug!(
                    "MOS: {} left out (MOS ID {} already taken)",
                    f.name,
                    f.mos_id
                );
            }
            continue;
        }
        out.push(Target {
            name: f.name.clone(),
            mos_id: f.mos_id.clone(),
            host: f.host.clone(),
            lower: f.lower_port,
            upper: f.upper_port,
            core: false,
            strata: true,
            icon: f
                .plugins
                .first()
                .map(|p| p.icon.clone())
                .unwrap_or_default(),
            serves: String::new(),
        });
    }
    for d in set
        .devices
        .iter()
        .filter(|d| d.enabled && !d.mos_id.is_empty() && !d.host.is_empty())
    {
        if out.iter().any(|t| t.mos_id == d.mos_id) {
            continue;
        }
        out.push(Target {
            name: if d.name.is_empty() {
                d.mos_id.clone()
            } else {
                d.name.clone()
            },
            mos_id: d.mos_id.clone(),
            host: d.host.clone(),
            lower: d.lower_port,
            upper: d.upper_port,
            core: false,
            strata: false,
            icon: String::new(),
            serves: d.rooms.clone(),
        });
    }
    out
}

/// Garde les liens : le Core relu toutes les 30 s, les réglages suivis ; un appareil changé est
/// relancé, l'écoute rouverte si ses ports changent.
/// L'écoute ouverte : ses ports et ses tâches.
type Listening = ((u16, u16), Vec<JoinHandle<()>>);

pub async fn run(app: Arc<App>) {
    let mut running: Vec<(Target, JoinHandle<()>)> = Vec::new();
    let mut listening: Option<Listening> = None;
    let mut changed = app.mos.settings.subscribe();
    loop {
        let url = app.core_url.clone();
        let core = tokio::task::spawn_blocking(move || fetch_core(&url, None))
            .await
            .ok()
            .flatten();
        app.mos.state.lock().unwrap().core = core.clone();
        let set = app.settings();
        if core.as_ref().is_some_and(|c| c.enabled) {
            // Le Core nous renvoie l'état des éléments : on lui dit où (à redire, il oublie).
            let (url, ncs, port) = (app.core_url.clone(), set.ncs_id.clone(), set.upper_port);
            let _ = tokio::task::spawn_blocking(move || announce(&url, &ncs, port)).await;
        }
        let mut allowed = Vec::new();
        // Ceux des réglages, et ceux qui nous suivent : seuls (avec cette machine) à nous parler.
        let hosts: Vec<String> = set
            .devices
            .iter()
            .filter(|d| d.enabled && !d.host.is_empty())
            .map(|d| d.host.clone())
            .chain(
                core.iter()
                    .flat_map(|c| c.followers.iter())
                    .map(|f| f.host.clone()),
            )
            .filter(|h| !h.is_empty())
            .collect();
        for host in hosts {
            let found = tokio::time::timeout(
                Duration::from_secs(3),
                tokio::net::lookup_host((host.as_str(), 0)),
            )
            .await;
            if let Ok(Ok(addrs)) = found {
                allowed.extend(addrs.map(|a| a.ip().to_canonical()));
            }
        }
        app.mos.state.lock().unwrap().allowed = allowed;
        let ports = (set.lower_port, set.upper_port);
        if listening.as_ref().is_none_or(|(p, _)| *p != ports) {
            if let Some((_, tasks)) = listening.take() {
                for t in tasks {
                    t.abort();
                    let _ = t.await;
                }
            }
            let mut tasks = Vec::new();
            let mut errors = Vec::new();
            for port in [ports.0, ports.1] {
                match TcpListener::bind(("0.0.0.0", port)).await {
                    Ok(l) => tasks.push(tokio::spawn(accept_loop(Arc::downgrade(&app), l))),
                    Err(e) => {
                        tracing::warn!("MOS: cannot listen on TCP port {port}: {e}");
                        errors.push(format!("TCP {port}: {e}"));
                    }
                }
            }
            app.mos.state.lock().unwrap().listen_error =
                (!errors.is_empty()).then(|| errors.join("; "));
            listening = Some((ports, tasks));
        }
        let want = targets(&set, core.as_ref());
        let same =
            want.len() == running.len() && want.iter().zip(&running).all(|(a, (b, _))| a == b);
        if !same {
            for (_, t) in running.drain(..) {
                t.abort();
            }
            {
                let mut st = app.mos.state.lock().unwrap();
                st.devices = want
                    .iter()
                    .map(|t| DeviceState {
                        name: t.name.clone(),
                        mos_id: t.mos_id.clone(),
                        core: t.core,
                        objects: st.objects.get(&t.mos_id).map_or(0, Vec::len),
                        ..DeviceState::default()
                    })
                    .collect();
                st.objects
                    .retain(|id, _| want.iter().any(|t| &t.mos_id == id));
            }
            for t in want {
                tracing::info!("MOS: device {} ({}) at {}", t.name, t.mos_id, t.host);
                let h = tokio::spawn(device_loop(app.clone(), t.clone(), set.ncs_id.clone()));
                running.push((t, h));
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(30)) => {}
            r = changed.changed() => {
                if r.is_err() {
                    return;
                }
                // Un NCS ID changé : tout est renvoyé sous le nouveau.
                for (_, t) in running.drain(..) {
                    t.abort();
                }
            }
        }
    }
}

// ---------- Un appareil ----------

#[derive(Clone, Copy)]
enum Port {
    Lower,
    Upper,
}

/// Les deux connexions vers un appareil, ouvertes à la demande.
struct Link {
    t: Target,
    ncs_id: String,
    lower: Option<TcpStream>,
    upper: Option<TcpStream>,
    id: u64,
}

impl Link {
    /// Envoie `body` et rend la réponse (un message complet), ou pourquoi il n'y en a pas.
    async fn request(&mut self, port: Port, body: &str) -> Result<String, String> {
        let (slot, p) = match port {
            Port::Lower => (&mut self.lower, self.t.lower),
            Port::Upper => (&mut self.upper, self.t.upper),
        };
        self.id += 1;
        let msg = proto::wrap(&self.t.mos_id, &self.ncs_id, self.id, body);
        for attempt in 0..2 {
            if slot.is_none() {
                match tokio::time::timeout(
                    Duration::from_secs(3),
                    TcpStream::connect((self.t.host.as_str(), p)),
                )
                .await
                {
                    Ok(Ok(c)) => *slot = Some(c),
                    Ok(Err(e)) => return Err(format!("{}:{p}: {e}", self.t.host)),
                    Err(_) => return Err(format!("{}:{p} does not answer", self.t.host)),
                }
            }
            let sock = slot.as_mut().expect("connected");
            let bytes = proto::encode(&msg, Encoding::Utf16Be);
            let answer = async {
                sock.write_all(&bytes).await?;
                let mut buf = Vec::new();
                let mut tmp = [0u8; 16 * 1024];
                loop {
                    let n = sock.read(&mut tmp).await?;
                    if n == 0 {
                        return Err(std::io::Error::other("closed"));
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(e) = proto::detect(&buf) {
                        if let Some(m) = proto::take_messages(&mut buf, e).into_iter().next() {
                            return Ok(m);
                        }
                    }
                    if buf.len() > MAX_MESSAGE {
                        return Err(std::io::Error::other("answer too large"));
                    }
                }
            };
            match tokio::time::timeout(ANSWER, answer).await {
                Ok(Ok(m)) => return Ok(m),
                Ok(Err(e)) if attempt == 0 => {
                    tracing::debug!("MOS {}: {e}, again", self.t.name);
                    *slot = None;
                }
                Ok(Err(e)) => {
                    *slot = None;
                    return Err(e.to_string());
                }
                Err(_) => {
                    *slot = None;
                    return Err(format!("{}:{p}: no answer", self.t.host));
                }
            }
        }
        Err("no answer".into())
    }
}

/// Un conducteur vu d'un appareil : son en-tête, ses sujets à l'antenne (id, `<story>` avec les
/// seuls éléments de cet appareil) et le sujet en cours.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RoView {
    id: String,
    /// `<roID>…<roSlug>…<roEdStart>…<roEdDur>…`
    head: String,
    stories: Vec<(String, String)>,
    /// Le sujet à l'antenne (vide : aucun).
    air: String,
    /// L'envoi en régie (son heure) : renvoyé, le conducteur part en entier.
    sent: u64,
}

/// Un sujet tel qu'un appareil le reçoit : ses seuls éléments, prêts à partir (`placeholder` :
/// une vidéo à fournir, sans objet).
#[derive(Clone, Debug, Default, PartialEq)]
struct StoryOut {
    id: String,
    slug: String,
    items: Vec<ItemOut>,
}

#[derive(Clone, Debug, Default, PartialEq)]
struct ItemOut {
    block: String,
    item: proto::MosItem,
    placeholder: bool,
}

/// Les pages du conducteur (« A01 ») : une lettre par séquence (A avant la première, puis B,
/// C…), un numéro par sujet remis à 01 à chaque séquence ; une séquence a sa lettre (« B »). Ni
/// les pauses, ni les jingles, ni ceux en préparation n'en ont.
pub fn pages(d: &Doc) -> HashMap<String, String> {
    let mut out = HashMap::new();
    // `used` : la lettre a déjà servi (un sujet, une séquence) ; une séquence en tête prend A.
    let (mut part, mut n, mut used) = (0u32, 0u32, false);
    let letter = |p: u32| char::from(b'A' + (p % 26) as u8);
    for s in d.ordered().into_iter().filter(|s| !s.prep) {
        if s.seq {
            if used {
                part += 1;
            }
            used = true;
            n = 0;
            out.insert(s.id.clone(), letter(part).to_string());
            continue;
        }
        if s.brk || s.jingle {
            continue;
        }
        n += 1;
        used = true;
        out.insert(s.id.clone(), format!("{}{n:02}", letter(part)));
    }
    out
}

/// `room` : les canaux (connecteur, canal) de la régie du conducteur, pour le Core seulement —
/// il les dit à ses plugins, et un élément sans canal prend celui de son connecteur.
#[cfg(test)]
pub fn ro_view(
    d: &Doc,
    mos_id: &str,
    room: Option<&[(String, String)]>,
    player: Option<&str>,
) -> RoView {
    assemble(
        d,
        ro_parts(d, mos_id, room, (player, None), d.rundown.gfx_pages),
    )
}

/// L'en-tête du conducteur et ses sujets à l'antenne, chacun avec ses seuls éléments pour cet
/// appareil. `players` : les lecteurs par défaut du Core, vidéo et son (un jingle son).
/// `gfx_pages` : une playlist Graphics par page.
fn ro_parts(
    d: &Doc,
    mos_id: &str,
    room: Option<&[(String, String)]>,
    (player, sound): (Option<&str>, Option<&str>),
    gfx_pages: bool,
) -> (String, Vec<StoryOut>) {
    let r = &d.rundown;
    let mut head = format!(
        "<roID>{}</roID><roSlug>{}</roSlug><roEdStart>{}T{}</roEdStart><roEdDur>{}</roEdDur>",
        esc(&r.id),
        esc(&format!("{} {}", r.name, r.day)),
        esc(&r.day),
        hms(r.start),
        hms(r.end.saturating_sub(r.start))
    );
    // Le Core (lui seul reçoit la régie) : une vidéo y va toujours à un lecteur, régie ou non.
    let to_core = room.is_some();
    let room = room.filter(|_| !r.room.is_empty());
    if let Some(channels) = room {
        let list: String = channels
            .iter()
            .map(|(c, id)| format!("<channel connector=\"{}\" id=\"{}\"/>", esc(c), esc(id)))
            .collect();
        head.push_str(&format!(
            "<mosExternalMetadata><mosScope>PLAYLIST</mosScope><mosSchema>urn:strata:room</mosSchema><mosPayload><room name=\"{}\">{list}</room></mosPayload></mosExternalMetadata>",
            esc(&r.room)
        ));
    }
    // Le canal de la régie pour un élément : celui du connecteur dont l'objet porte le préfixe.
    let channel_of = |obj_id: &str| {
        let (c, _) = obj_id.split_once(':')?;
        room?.iter().find(|(k, _)| k == c).map(|(_, id)| id.clone())
    };
    // Une playlist Graphics par page (« A01 TITRES ») : dite dans le payload de chaque habillage.
    let pages: HashMap<String, String> = if gfx_pages {
        pages(d)
            .into_iter()
            .map(|(id, page)| {
                let slug = d
                    .story(&id)
                    .map(|s| s.slug.to_uppercase())
                    .unwrap_or_default();
                (id, format!("{page} {slug}").trim().to_string())
            })
            .collect()
    } else {
        HashMap::new()
    };
    let with_page = |m: &proto::MosItem, page: Option<&String>| -> proto::MosItem {
        let mut m = m.clone();
        if let Some(p) = page.filter(|_| m.obj_id.starts_with("graphics:")) {
            for x in m.metadata.iter_mut() {
                if !x.payload.contains(" playlist=\"") {
                    x.payload = x.payload.replacen(
                        "<strata ",
                        &format!("<strata playlist=\"{}\" ", esc(p)),
                        1,
                    );
                }
            }
        }
        m
    };
    let mut stories = Vec::new();
    for s in d.ordered().into_iter().filter(|s| s.timed()) {
        let page = pages.get(&s.id);
        let mut items = Vec::new();
        for b in &s.blocks {
            let Some(m) = b.mos.as_ref() else { continue };
            // Une vidéo à fournir va au Core (Air la montre « non fournie ») : sans objet, avec sa
            // durée prévue, jusqu'à ce que le vrai élément la remplace (même itemID).
            let placeholder = if m.mos_id == mos_id {
                false
            } else if to_core && m.mos_id.is_empty() && m.kind == "VIDEO" {
                true
            } else {
                continue;
            };
            let mut m = if placeholder {
                with_page(&self::placeholder(m, mos_id), page)
            } else {
                with_page(m, page)
            };
            // Une vidéo va à un lecteur (sans choix : le premier de la régie), jamais au canal
            // du plugin d'où elle vient (LiveCut, MAM) ; le reste, au canal de son plugin.
            let to = if is_video(&m) {
                player.filter(|_| to_core).map(str::to_string)
            } else if s.jingle && m.kind == "AUDIO" {
                sound.or(player).filter(|_| to_core).map(str::to_string)
            } else if m.obj_id.starts_with("call:") {
                // Un invité Call sans canal attend (Call le place sur le canal voulu).
                None
            } else {
                channel_of(&m.obj_id)
            };
            if let Some(channel) = to.filter(|_| m.channel.is_empty()) {
                m.channel = channel;
            }
            items.push(ItemOut {
                block: b.id.clone(),
                item: m,
                placeholder,
            });
        }
        stories.push(StoryOut {
            id: s.id.clone(),
            slug: s.slug.clone(),
            items,
        });
    }
    (head, stories)
}

/// Le conducteur tel qu'il part : l'en-tête, chaque sujet (`<story>`) et le sujet à l'antenne.
fn assemble(d: &Doc, (head, parts): (String, Vec<StoryOut>)) -> RoView {
    let r = &d.rundown;
    let stories: Vec<(String, String)> = parts
        .into_iter()
        .map(|s| {
            let mut out = format!(
                "<story><storyID>{}</storyID><storySlug>{}</storySlug>",
                esc(&s.id),
                esc(&s.slug)
            );
            for i in &s.items {
                out.push_str(&proto::item_xml(&i.block, &i.item));
            }
            out.push_str("</story>");
            (s.id, out)
        })
        .collect();
    let air = r
        .air
        .as_ref()
        .map(|a| a.story.clone())
        .filter(|a| stories.iter().any(|(id, _)| id == a))
        .unwrap_or_default();
    RoView {
        id: r.id.clone(),
        head,
        stories,
        air,
        sent: r.sent_at,
    }
}

impl RoView {
    /// `roCreate` / `roReplace` / `roList` : le conducteur entier.
    fn body(&self, tag: &str) -> String {
        let stories: String = self.stories.iter().map(|(_, x)| x.as_str()).collect();
        format!("<{tag}>{}{stories}</{tag}>", self.head)
    }

    fn same_content(&self, o: &RoView) -> bool {
        self.head == o.head && self.stories == o.stories && self.sent == o.sent
    }
}

/// Une vidéo à fournir telle que le Core la reçoit : cet appareil, pas d'objet (`<objID/>` : Air
/// en fait une place « non fournie »), son titre, sa durée prévue, son lecteur et sa fin.
fn placeholder(m: &proto::MosItem, mos_id: &str) -> proto::MosItem {
    proto::MosItem {
        slug: m.slug.clone(),
        mos_id: mos_id.to_string(),
        channel: m.channel.clone(),
        dur: m.dur,
        tb: m.tb.max(1),
        metadata: m
            .metadata
            .iter()
            .filter(|x| x.schema == crate::model::AIR_SCHEMA)
            .cloned()
            .collect(),
        kind: m.kind.clone(),
        ..proto::MosItem::default()
    }
}

/// Un conducteur tel qu'un appareil le reçoit : avec sa régie et ses canaux pour le Core.
fn view_for(app: &App, d: &Doc, mos_id: &str) -> RoView {
    assemble(d, parts_for(app, d, mos_id))
}

/// Ce qu'un appareil reçoit d'un conducteur : sa régie et ses canaux pour le Core, ses seuls
/// éléments, les playlists Graphics de l'émission (sans réglage : celles du conducteur).
fn parts_for(app: &App, d: &Doc, mos_id: &str) -> (String, Vec<StoryOut>) {
    let core = app.mos.core().filter(|c| c.mos_id == mos_id);
    let channels = app.settings().room_channels(&d.rundown.room);
    let show = app.shows.get(&d.rundown.show).ok().flatten();
    let gfx_pages = show
        .as_ref()
        .and_then(|s| s.gfx_pages)
        .unwrap_or(d.rundown.gfx_pages);
    let player = core.as_ref().and_then(|_| default_player(app, d));
    let sound = core.as_ref().and_then(|_| default_sound(app, d));
    ro_parts(
        d,
        mos_id,
        core.is_some().then_some(channels.as_slice()),
        (player.as_deref(), sound.as_deref()),
        gfx_pages,
    )
}

/// Le lecteur du Core donné aux vidéos sans lecteur (régie, émission, sinon le premier).
fn default_player(app: &App, d: &Doc) -> Option<String> {
    let core = app.mos.core()?;
    let channels = app.settings().room_channels(&d.rundown.room);
    let players = app
        .shows
        .get(&d.rundown.show)
        .ok()
        .flatten()
        .map(|s| s.players)
        .unwrap_or_default();
    first_player(&core.connectors, &channels, &players)
}

/// Le lecteur son du Core donné aux jingles son sans lecteur (régie, sinon le premier).
fn default_sound(app: &App, d: &Doc) -> Option<String> {
    let core = app.mos.core()?;
    let channels = app.settings().room_channels(&d.rundown.room);
    first_sound(&core.connectors, &channels)
}

use crate::model::air_end;

/// La playlist Graphics dite dans le `<strata playlist="…">` d'un habillage.
fn gfx_playlist(m: &proto::MosItem) -> String {
    m.metadata
        .iter()
        .find_map(|x| {
            let i = x.payload.find("<strata")?;
            let rest = &x.payload[i..];
            let end = rest.find('>').unwrap_or(rest.len());
            let a = rest[..end].find(" playlist=\"")? + 11;
            let b = rest[a..end].find('"')? + a;
            Some(unesc(&rest[a..b]))
        })
        .unwrap_or_default()
}

fn unesc(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// Une vidéo (dite, ou d'un plugin vidéo, ou avec une copie vidéo).
fn is_video(m: &proto::MosItem) -> bool {
    m.kind == "VIDEO"
        || (m.kind.is_empty()
            && (m.obj_id.starts_with("air:")
                || m.obj_id.starts_with("livecut:")
                || !m.proxy.is_empty()))
}

/// Un plugin Strata qui joue les vidéos (Air…).
fn is_player(c: &Connector) -> bool {
    c.id == "recplay" || ["playout", "player", "playback"].contains(&c.kind.as_str())
}

/// Un canal qui joue les sons : celui d'un plugin de son (`audio`), ou le canal `audio` d'un
/// lecteur.
fn is_sound(c: &Connector, ch: &Channel) -> bool {
    (c.kind == "audio" && (ch.kind.is_empty() || ch.kind == "player"))
        || (is_player(c) && ch.kind == "audio")
}

/// Le lecteur son par défaut : le premier de la régie, sinon le premier (aucun : `None`).
pub fn first_sound(connectors: &[Connector], room: &[(String, String)]) -> Option<String> {
    let all: Vec<(&str, &str)> = connectors
        .iter()
        .flat_map(|c| {
            c.channels
                .iter()
                .filter(move |ch| is_sound(c, ch))
                .map(move |ch| (c.id.as_str(), ch.id.as_str()))
        })
        .collect();
    all.iter()
        .find(|(c, id)| room.iter().any(|(rc, rid)| rc == c && rid == id))
        .or(all.first())
        .map(|(_, id)| id.to_string())
}

/// Le lecteur par défaut : le premier de la régie, sinon de l'émission, sinon le premier.
pub fn first_player(
    connectors: &[Connector],
    room: &[(String, String)],
    show: &[String],
) -> Option<String> {
    let all: Vec<(&str, &str)> = connectors
        .iter()
        .filter(|c| is_player(c))
        .flat_map(|c| {
            c.channels
                .iter()
                .filter(|ch| ch.kind.is_empty() || ch.kind == "player")
                .map(move |ch| (c.id.as_str(), ch.id.as_str()))
        })
        .collect();
    let in_room = all
        .iter()
        .find(|(c, id)| room.iter().any(|(rc, rid)| rc == c && rid == id));
    let in_show = all
        .iter()
        .find(|(c, id)| show.iter().any(|k| *k == format!("{c}/{id}")));
    in_room
        .or(in_show)
        .or(all.first())
        .map(|(_, id)| id.to_string())
}

// ---------- Le récapitulatif de l'envoi ----------

/// Un élément dans le récapitulatif de l'envoi en régie.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewItem {
    pub story: String,
    /// Sa page (« A01 »).
    pub page: String,
    pub block: String,
    pub slug: String,
    pub obj_id: String,
    pub kind: String,
    pub secs: u32,
    /// Une vidéo à fournir : elle part « non fournie ».
    pub todo: bool,
    /// Le titre de son sujet.
    pub story_slug: String,
    /// Le canal qui le jouera (tel qu'il part) et son nom.
    pub channel: String,
    pub channel_name: String,
    /// La fin d'une vidéo dans Air (`NEXT`…, vide : aucune).
    pub end: String,
    /// Une vidéo lue sans son son.
    pub mute: bool,
    /// La playlist Graphics d'un habillage (vide : la seule du conducteur).
    pub playlist: String,
}

/// Un appareil (ou un plugin du Core) et ce qu'il recevra.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTarget {
    /// Son MOS ID, suivi du plugin pour le Core (`strata.mos/graphics`).
    pub key: String,
    pub name: String,
    pub mos_id: String,
    /// Un plugin Strata ; sinon un appareil MOS des réglages.
    pub plugin: bool,
    pub icon: String,
    pub ok: bool,
    /// Le lecteur donné aux vidéos qui n'en ont pas (Air).
    pub default_channel: String,
    pub items: Vec<PreviewItem>,
}

/// Ce que l'envoi en régie ferait, tiré de ce qui part vraiment aux appareils.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SendPreview {
    pub room: String,
    /// Les sujets qui partent (ni pauses, ni hors minutage, ni en préparation).
    pub stories: usize,
    /// Les éléments qui partent, tous appareils.
    pub items: usize,
    /// Les sujets pas validés : l'envoi est refusé.
    pub waiting: usize,
    pub targets: Vec<PreviewTarget>,
    /// Les éléments qui ne partent nulle part (directs, places sans appareil…).
    pub left: Vec<PreviewItem>,
}

/// Le récapitulatif de l'envoi de ce conducteur (vers `room`, sinon sa régie) : chaque appareil
/// qui le recevra et ses éléments, tels que [`ro_parts`] les fait partir.
pub fn send_preview(app: &App, d: &Doc, room: Option<String>) -> SendPreview {
    let mut d = d.clone();
    let waiting = d.unvalidated();
    let op = crate::model::Op::SendRoom {
        room: room.clone(),
        gfx_pages: None,
    };
    if d.apply(op, "").is_err() {
        // Pas encore envoyable (des sujets à valider) : vu comme s'il l'était.
        if let Some(r) = room {
            d.rundown.room = r.trim().chars().take(60).collect();
        }
        d.rundown.mos = true;
    }
    let set = app.settings();
    let core = app.mos.core();
    let states = app.mos.devices();
    let pg = pages(&d);
    let conns: Vec<Connector> = core
        .as_ref()
        .map(|c| c.connectors.clone())
        .unwrap_or_default();
    // Le nom d'un canal : chez le plugin du Core qui l'a (`prefer` d'abord), sinon son id.
    let channel_name = |id: &str, prefer: &str| -> String {
        if id.is_empty() {
            return String::new();
        }
        let pick = |c: &Connector| {
            c.channels.iter().find(|ch| ch.id == id).map(|ch| {
                if ch.name.is_empty() {
                    ch.id.clone()
                } else {
                    ch.name.clone()
                }
            })
        };
        conns
            .iter()
            .filter(|c| c.id == prefer)
            .chain(conns.iter())
            .find_map(pick)
            .unwrap_or_else(|| id.to_string())
    };
    let row = |story: &str, block: &str, m: &proto::MosItem, todo: bool| {
        let len = if m.ed_dur > 0 { m.ed_dur } else { m.dur };
        let tb = u64::from(m.tb);
        let jingle = d.story(story).is_some_and(|s| s.jingle);
        PreviewItem {
            story_slug: d.story(story).map(|s| s.slug.clone()).unwrap_or_default(),
            channel: m.channel.clone(),
            end: if is_video(m) || jingle {
                air_end(m)
            } else {
                String::new()
            },
            mute: is_video(m) && !crate::model::air_audio(m),
            playlist: if m.obj_id.starts_with("graphics:") {
                gfx_playlist(m)
            } else {
                String::new()
            },
            story: story.to_string(),
            page: pg.get(story).cloned().unwrap_or_default(),
            block: block.to_string(),
            slug: m.slug.clone(),
            obj_id: m.obj_id.clone(),
            kind: m.kind.clone(),
            secs: (len + tb / 2)
                .checked_div(tb)
                .map_or(0, |n| u32::try_from(n).unwrap_or(u32::MAX)),
            todo,
            ..PreviewItem::default()
        }
    };
    let player = default_player(app, &d).unwrap_or_default();
    let mut out = SendPreview {
        room: d.rundown.room.clone(),
        stories: d.on_air().len(),
        waiting,
        ..SendPreview::default()
    };
    let mut gone = std::collections::HashSet::new();
    for t in targets(&set, core.as_ref())
        .into_iter()
        .filter(|t| t.serves(&d.rundown.room))
    {
        let connected = states.iter().any(|x| x.mos_id == t.mos_id && x.connected);
        let (_, parts) = parts_for(app, &d, &t.mos_id);
        let items: Vec<(PreviewItem, &proto::MosItem)> = parts
            .iter()
            .flat_map(|s| {
                s.items
                    .iter()
                    .map(|i| (row(&s.id, &i.block, &i.item, i.placeholder), &i.item))
            })
            .collect();
        gone.extend(items.iter().map(|(i, _)| i.block.clone()));
        if !t.core {
            out.targets.push(PreviewTarget {
                key: t.mos_id.clone(),
                name: t.name.clone(),
                mos_id: t.mos_id.clone(),
                plugin: t.strata,
                icon: t.icon.clone(),
                ok: connected,
                default_channel: String::new(),
                items: items
                    .into_iter()
                    .map(|(mut i, _)| {
                        i.channel_name = i.channel.clone();
                        i
                    })
                    .collect(),
            });
            continue;
        }
        // Au Core, un plugin par élément : celui de son lecteur pour une vidéo, sinon celui de
        // son objet (`graphics:…`).
        let mut groups: Vec<PreviewTarget> = Vec::new();
        for (mut i, m) in items {
            let sound = m.kind == "AUDIO" && d.story(&i.story).is_some_and(|s| s.jingle);
            let by_player = (is_video(m) || sound)
                .then(|| {
                    conns.iter().find(|c| {
                        (is_player(c) || c.kind == "audio")
                            && c.channels.iter().any(|ch| ch.id == m.channel)
                    })
                })
                .flatten();
            let prefix = m.obj_id.split_once(':').map(|(c, _)| c).unwrap_or_default();
            let conn = by_player.or_else(|| conns.iter().find(|c| c.id == prefix));
            let cid = conn.map(|c| c.id.as_str()).unwrap_or_default();
            i.channel_name = channel_name(&i.channel, cid);
            let key = format!("{}/{cid}", t.mos_id);
            match groups.iter_mut().find(|g| g.key == key) {
                Some(g) => g.items.push(i),
                None => groups.push(PreviewTarget {
                    key,
                    name: conn.map_or_else(|| t.name.clone(), |c| c.name.clone()),
                    mos_id: t.mos_id.clone(),
                    plugin: true,
                    icon: conn.map(|c| c.icon.clone()).unwrap_or_default(),
                    ok: connected && conn.is_none_or(|c| c.running),
                    default_channel: if by_player.is_some() && !sound {
                        player.clone()
                    } else {
                        String::new()
                    },
                    items: vec![i],
                }),
            }
        }
        let rank = |g: &PreviewTarget| {
            conns
                .iter()
                .position(|c| g.key.ends_with(&format!("/{}", c.id)))
                .unwrap_or(usize::MAX)
        };
        groups.sort_by_key(rank);
        out.targets.extend(groups);
    }
    out.items = out.targets.iter().map(|t| t.items.len()).sum();
    for s in d.ordered().into_iter().filter(|s| s.timed()) {
        for b in &s.blocks {
            if let Some(m) = b.mos.as_ref().filter(|_| !gone.contains(&b.id)) {
                let mut r = row(&s.id, &b.id, m, m.mos_id.is_empty());
                r.channel_name = channel_name(&r.channel, "");
                out.left.push(r);
            }
        }
    }
    out
}

/// Les changements au plus envoyés un à un ; au-delà, le conducteur entier (`roReplace`).
const MAX_UNIT_CHANGES: usize = 12;

/// De ce que l'appareil a (`old`) à ce qu'il doit avoir (`new`), en changements seuls
/// (`roMetadataReplace`, `roElementAction` DELETE, INSERT, MOVE, REPLACE de sujets) : `None` s'il
/// en faut trop.
fn unit_changes(old: &RoView, new: &RoView) -> Option<Vec<String>> {
    if old.sent != new.sent {
        return None;
    }
    let mut out = Vec::new();
    if old.head != new.head {
        out.push(format!(
            "<roMetadataReplace>{}</roMetadataReplace>",
            new.head
        ));
    }
    let ro = esc(&new.id);
    let sid = |id: &str| format!("<storyID>{}</storyID>", esc(id));
    let action = |op: &str, target: Option<&str>, source: &str| {
        let target = target
            .map(|t| format!("<element_target>{}</element_target>", sid(t)))
            .unwrap_or_default();
        format!("<roElementAction operation=\"{op}\"><roID>{ro}</roID>{target}<element_source>{source}</element_source></roElementAction>")
    };
    let has = |l: &[(String, String)], id: &str| l.iter().any(|(i, _)| i == id);
    // Les sujets retirés.
    let gone: String = old
        .stories
        .iter()
        .filter(|(i, _)| !has(&new.stories, i))
        .map(|(i, _)| sid(i))
        .collect();
    if !gone.is_empty() {
        out.push(action("DELETE", None, &gone));
    }
    let mut cur: Vec<(String, String)> = old
        .stories
        .iter()
        .filter(|(i, _)| has(&new.stories, i))
        .cloned()
        .collect();
    // Les nouveaux, chacun avant celui qui le suit.
    for (k, (id, xml)) in new.stories.iter().enumerate() {
        if has(&cur, id) {
            continue;
        }
        let before = new.stories[k + 1..]
            .iter()
            .find(|(i, _)| has(&cur, i))
            .map(|(i, _)| i.clone())
            .unwrap_or_default();
        out.push(action("INSERT", Some(&before), xml));
        let at = cur
            .iter()
            .position(|(i, _)| *i == before)
            .unwrap_or(cur.len());
        cur.insert(at, (id.clone(), xml.clone()));
    }
    // L'ordre : le sujet déplacé seul s'il n'y en a qu'un, sinon de proche en proche.
    let want: Vec<&str> = new.stories.iter().map(|(i, _)| i.as_str()).collect();
    let mut order: Vec<&str> = cur.iter().map(|(i, _)| i.as_str()).collect();
    while order != want {
        if out.len() > MAX_UNIT_CHANGES {
            return None;
        }
        let k = (0..want.len()).find(|&k| order[k] != want[k])?;
        let x = order[k];
        let without = |l: &[&str], id: &str| -> Vec<String> {
            l.iter()
                .filter(|i| **i != id)
                .map(|i| i.to_string())
                .collect()
        };
        let (moved, before) = if without(&order, x) == without(&want, x) {
            let at = want.iter().position(|i| *i == x)?;
            (x, want.get(at + 1).copied().unwrap_or(""))
        } else {
            (want[k], x)
        };
        out.push(action("MOVE", Some(before), &sid(moved)));
        order.retain(|i| *i != moved);
        let at = order
            .iter()
            .position(|i| *i == before)
            .unwrap_or(order.len());
        order.insert(at, moved);
    }
    // Les sujets changés.
    for (id, xml) in &new.stories {
        if cur.iter().any(|(i, x)| i == id && x != xml) {
            out.push(action("REPLACE", Some(id), xml));
        }
    }
    (out.len() <= MAX_UNIT_CHANGES).then_some(out)
}

/// La position d'antenne : de `old` (sujet en cours ; vide : aucun) à `new`.
fn air_changes(ro_id: &str, old: &str, new: &str) -> Vec<String> {
    let ro = esc(ro_id);
    let ready =
        |v: &str| format!("<roReadyToAir><roID>{ro}</roID><roAir>{v}</roAir></roReadyToAir>");
    let ctrl = |story: &str, cmd: &str| {
        format!(
            "<roCtrl><roID>{ro}</roID><storyID>{}</storyID><itemID></itemID><command>{cmd}</command></roCtrl>",
            esc(story)
        )
    };
    let mut out = Vec::new();
    if old == new {
        return out;
    }
    if old.is_empty() {
        out.push(ready("READY"));
    }
    if new.is_empty() {
        out.push(ctrl(old, "STOP"));
        out.push(ready("NOT READY"));
    } else {
        out.push(ctrl(new, "EXECUTE"));
    }
    out
}

/// Le `roStatus` d'un `roAck` (« » : ce n'en est pas un).
fn ro_status(reply: &str) -> String {
    roxmltree::Document::parse(reply)
        .ok()
        .and_then(|d| {
            d.descendants()
                .find(|n| n.has_tag_name("roAck"))
                .map(|a| text(a, "roStatus"))
        })
        .unwrap_or_default()
}

async fn device_loop(app: Arc<App>, t: Target, ncs_id: String) {
    let mut link = Link {
        t: t.clone(),
        ncs_id,
        lower: None,
        upper: None,
        id: 0,
    };
    // Ce que l'appareil a reçu de nous, par conducteur.
    let mut sent: HashMap<String, RoView> = HashMap::new();
    // Un appareil Strata dit d'abord ce qu'il garde d'avant ; les autres ne le savent pas dire.
    let mut listed = !t.strata;
    let mut changed = app.hub.changed.subscribe();
    let mut objects_at: Option<Instant> = None;
    let mut beat_at = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    loop {
        {
            let mut st = app.mos.state.lock().unwrap();
            if st.refresh.contains(&t.mos_id) {
                st.refresh.retain(|x| *x != t.mos_id);
                objects_at = None;
            }
        }
        if objects_at.is_none_or(|t| t.elapsed() > OBJECTS_EVERY) {
            // Un appareil qui ne répond pas : redemandés au tour suivant, pas dans cinq minutes.
            objects_at = ask_objects(&app, &mut link).await.then(Instant::now);
        } else if beat_at.elapsed() > HEARTBEAT_EVERY {
            beat_at = Instant::now();
            let r = link.request(Port::Lower, &proto::heartbeat()).await;
            seen(&app, &t, r.as_ref().err().cloned());
        }
        if !listed {
            listed = held(&app, &mut link, &mut sent).await;
        }
        sync(&app, &mut link, &mut sent).await;
        tokio::select! {
            r = changed.changed() => {
                if r.is_err() {
                    return;
                }
                // Plusieurs frappes : un seul envoi.
                tokio::time::sleep(Duration::from_millis(400)).await;
                changed.borrow_and_update();
            }
            _ = tick.tick() => {}
            _ = app.mos.wake.notified() => {}
        }
    }
}

fn seen(app: &App, t: &Target, error: Option<String>) {
    let now = crate::now_ms();
    app.mos.update(&t.mos_id, |d| {
        d.connected = error.is_none();
        d.error = error.clone();
        if error.is_none() {
            d.last_at = Some(now);
        }
    });
}

/// Réserve une place chez un plugin Strata (`mosObjCreate` au Core, qui le lui demande) : l'objet
/// à remplir, que le montage livrera.
pub async fn reserve(
    app: &App,
    connector: &str,
    slug: &str,
    group: &str,
    secs: u32,
    by: &str,
    about: &str,
) -> Result<MosObj, String> {
    let set = app.settings();
    let core = app.mos.core();
    let t = targets(&set, core.as_ref())
        .into_iter()
        .find(|t| core.as_ref().is_some_and(|c| c.mos_id == t.mos_id))
        .ok_or("the Core's MOS device is off")?;
    let mut link = Link {
        t,
        ncs_id: set.ncs_id.clone(),
        lower: None,
        upper: None,
        id: crate::now_ms() % 1_000_000_000,
    };
    let body = format!(
        "<mosObjCreate><objSlug>{}</objSlug><objGroup>{}</objGroup><objType>VIDEO</objType><objTB>25</objTB><objDur>{}</objDur><createdBy>{}</createdBy><description>{}</description><mosExternalMetadata><mosScope>OBJECT</mosScope><mosSchema>urn:strata:connector</mosSchema><mosPayload><connector id=\"{}\"/></mosPayload></mosExternalMetadata></mosObjCreate>",
        esc(slug),
        esc(group),
        u64::from(secs) * 25,
        esc(by),
        esc(about),
        esc(connector)
    );
    let reply = link.request(Port::Lower, &body).await?;
    let doc = roxmltree::Document::parse(&reply).map_err(|e| e.to_string())?;
    let ack = doc
        .descendants()
        .find(|n| n.has_tag_name("mosAck"))
        .ok_or("no answer")?;
    if !text(ack, "status").eq_ignore_ascii_case("ACK") {
        return Err(text(ack, "statusDescription"));
    }
    let o = MosObj {
        obj_id: text(ack, "objID"),
        slug: slug.to_string(),
        group: group.to_string(),
        kind: "VIDEO".into(),
        dur: u64::from(secs) * 25,
        tb: 25,
        ..MosObj::default()
    };
    if o.obj_id.is_empty() {
        return Err("no object".into());
    }
    app.mos.upsert_object(&link.t.mos_id, o.clone());
    Ok(o)
}

/// `mosReqAll` : l'appareil répond la liste (le Core) ou l'envoie ensuite à notre port bas.
/// Demande ses objets à l'appareil ; faux s'il n'a pas répondu.
async fn ask_objects(app: &App, link: &mut Link) -> bool {
    let r = link
        .request(Port::Lower, "<mosReqAll><pause>0</pause></mosReqAll>")
        .await;
    match &r {
        Ok(reply) => {
            if let Ok(doc) = roxmltree::Document::parse(reply) {
                if let Some(list) = doc.descendants().find(|n| n.has_tag_name("mosListAll")) {
                    let objs: Vec<MosObj> = list
                        .children()
                        .filter(|c| c.has_tag_name("mosObj"))
                        .map(proto::parse_obj)
                        .filter(|o| !o.obj_id.is_empty())
                        .collect();
                    app.hub.mos_objects_seen(&link.t.mos_id, &objs);
                    app.mos.set_objects(&link.t.mos_id, objs);
                }
            }
        }
        Err(e) => tracing::debug!("MOS {}: objects: {e}", link.t.name),
    }
    let ok = r.is_ok();
    seen(app, &link.t, r.err());
    ok
}

/// Les conducteurs qu'un appareil Strata garde (`roReqAll`) sans qu'on les lui envoie encore :
/// supprimés pendant que Newsroom, ou son lien avec l'appareil, était coupé. Comptés comme
/// envoyés, ils lui sont retirés (`roDelete`) au premier envoi. Faux s'il n'a pas répondu.
async fn held(app: &App, link: &mut Link, sent: &mut HashMap<String, RoView>) -> bool {
    let reply = match link.request(Port::Upper, "<roReqAll/>").await {
        Ok(r) => r,
        Err(e) => {
            tracing::debug!("MOS {}: running orders held: {e}", link.t.name);
            return false;
        }
    };
    let mut docs = app.hub.mos_docs();
    docs.retain(|d| link.t.serves(&d.rundown.room));
    for id in ro_ids(&reply) {
        if !docs.iter().any(|d| d.rundown.id == id) && !sent.contains_key(&id) {
            tracing::info!("MOS {}: running order {id} no longer exists", link.t.name);
            sent.insert(id, RoView::default());
        }
    }
    true
}

/// Les roID d'un `roListAll`.
fn ro_ids(reply: &str) -> Vec<String> {
    let Ok(doc) = roxmltree::Document::parse(reply) else {
        return Vec::new();
    };
    doc.descendants()
        .filter(|n| n.has_tag_name("roListAll"))
        .flat_map(|l| l.children().filter(|c| c.has_tag_name("ro")))
        .map(|r| text(r, "roID"))
        .filter(|id| !id.is_empty())
        .collect()
}

/// Envoie à l'appareil ce qui a changé dans les conducteurs (un changement à la fois quand c'est
/// possible, le conducteur entier sinon), leur position d'antenne, et retire ceux qui ne partent
/// plus.
async fn sync(app: &App, link: &mut Link, sent: &mut HashMap<String, RoView>) {
    let mut docs = app.hub.mos_docs();
    docs.retain(|d| link.t.serves(&d.rundown.room));
    let mos_id = link.t.mos_id.clone();
    let mut error = None;
    let mut talked = false;
    let mut unreachable = false;
    for d in &docs {
        let view = view_for(app, d, &mos_id);
        let id = d.rundown.id.clone();
        if sent.get(&id).is_none_or(|old| !old.same_content(&view)) {
            talked = true;
            // Les changements seuls ; refusés (ou trop nombreux) : le conducteur entier.
            let mut ok = false;
            if let Some(msgs) = sent.get(&id).and_then(|old| unit_changes(old, &view)) {
                ok = true;
                for m in &msgs {
                    match link.request(Port::Upper, m).await {
                        Ok(reply) if ro_status(&reply).eq_ignore_ascii_case("OK") => {}
                        Ok(reply) => {
                            tracing::info!(
                                "MOS {}: change of {} refused ({}), sending it whole",
                                link.t.name,
                                d.rundown.name,
                                ro_status(&reply)
                            );
                            ok = false;
                            break;
                        }
                        Err(e) => {
                            error = Some(e);
                            unreachable = true;
                            ok = false;
                            break;
                        }
                    }
                }
            }
            if !ok && !unreachable {
                let first = !sent.contains_key(&id);
                for tag in if first {
                    &["roCreate", "roReplace"][..]
                } else {
                    &["roReplace", "roCreate"][..]
                } {
                    match link.request(Port::Upper, &view.body(tag)).await {
                        Ok(reply) => {
                            let st = ro_status(&reply);
                            if st.eq_ignore_ascii_case("OK") {
                                ok = true;
                                error = None;
                                break;
                            }
                            tracing::warn!(
                                "MOS {}: {tag} {} refused: {st}",
                                link.t.name,
                                d.rundown.name
                            );
                            error = Some(format!("{}: {st}", d.rundown.name));
                        }
                        Err(e) => {
                            error = Some(e);
                            unreachable = true;
                            break;
                        }
                    }
                }
            }
            if unreachable {
                // On ne sait plus ce qu'il a : tout lui sera renvoyé.
                sent.remove(&id);
                break;
            }
            if ok {
                tracing::debug!("MOS {}: running order {} sent", link.t.name, d.rundown.name);
                // La position d'antenne reste celle qu'il connaît.
                let air = sent.get(&id).map(|o| o.air.clone()).unwrap_or_default();
                let air = if view.stories.iter().any(|(i, _)| *i == air) {
                    air
                } else {
                    String::new()
                };
                sent.insert(
                    id.clone(),
                    RoView {
                        air,
                        ..view.clone()
                    },
                );
            }
        }
        // La position d'antenne (un appareil qui ne la prend pas la refuse : sans suite).
        if let Some(old) = sent.get(&id).filter(|o| o.air != view.air).cloned() {
            talked = true;
            for m in air_changes(&id, &old.air, &view.air) {
                if let Err(e) = link.request(Port::Upper, &m).await {
                    error = Some(e);
                    unreachable = true;
                    break;
                }
            }
            if unreachable {
                break;
            }
            if let Some(o) = sent.get_mut(&id) {
                o.air = view.air.clone();
            }
        }
    }
    if unreachable {
        seen(app, &link.t, error);
        return;
    }
    let gone: Vec<String> = sent
        .keys()
        .filter(|id| !docs.iter().any(|d| &d.rundown.id == *id))
        .cloned()
        .collect();
    for id in gone {
        talked = true;
        match link
            .request(
                Port::Upper,
                &format!("<roDelete><roID>{}</roID></roDelete>", esc(&id)),
            )
            .await
        {
            Ok(_) => {
                sent.remove(&id);
            }
            Err(e) => {
                error = Some(e);
                break;
            }
        }
    }
    if talked {
        seen(app, &link.t, error);
    }
}

// ---------- Ce que les appareils nous disent ----------

async fn accept_loop(weak: Weak<App>, listener: TcpListener) {
    let mut conns = tokio::task::JoinSet::new();
    loop {
        let Ok((sock, peer)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        };
        while conns.try_join_next().is_some() {}
        let Some(app) = weak.upgrade() else { return };
        let ip = peer.ip().to_canonical();
        let known = ip.is_loopback() || app.mos.state.lock().unwrap().allowed.contains(&ip);
        drop(app);
        if !known {
            tracing::warn!("MOS: {peer} refused (not a device of the settings)");
            continue;
        }
        if conns.len() >= 32 {
            tracing::warn!("MOS: {peer} refused (too many connections)");
            continue;
        }
        let weak = weak.clone();
        conns.spawn(async move {
            if let Err(e) = connection(weak, sock).await {
                tracing::debug!("MOS: connection {peer} closed: {e}");
            }
        });
    }
}

async fn connection(weak: Weak<App>, mut sock: TcpStream) -> std::io::Result<()> {
    let mut buf = Vec::new();
    let mut enc = None;
    let mut tmp = [0u8; 16 * 1024];
    loop {
        let n = sock.read(&mut tmp).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&tmp[..n]);
        if enc.is_none() {
            enc = proto::detect(&buf);
        }
        let Some(e) = enc else { continue };
        for msg in proto::take_messages(&mut buf, e) {
            let Some(app) = weak.upgrade() else {
                return Ok(());
            };
            let reply = tokio::task::spawn_blocking(move || handle(&app, &msg))
                .await
                .ok()
                .flatten();
            if let Some(r) = reply {
                sock.write_all(&proto::encode(&r, e)).await?;
            }
        }
        if buf.len() > MAX_MESSAGE {
            return Err(std::io::Error::other("message too large"));
        }
    }
}

/// Un message d'un appareil ; rend la réponse à envoyer sur la même connexion.
pub fn handle(app: &App, xml: &str) -> Option<String> {
    let doc = roxmltree::Document::parse(xml).ok()?;
    let root = doc.root_element();
    let mos_id = text(root, "mosID");
    let cmd = root.children().find(|c| {
        c.is_element() && !matches!(c.tag_name().name(), "mosID" | "ncsID" | "messageID")
    })?;
    let ro_id = text(cmd, "roID");
    let body = match cmd.tag_name().name() {
        "heartbeat" => proto::heartbeat(),
        "reqMachInfo" => proto::list_mach_info(),
        "roElementStat" => {
            let story = text(cmd, "storyID");
            let item = text(cmd, "itemID");
            let status = text(cmd, "status");
            let r = if item.is_empty() {
                Ok(())
            } else {
                app.hub
                    .mos_status(&ro_id, &story, &item, &status)
                    .map(|changed| {
                        // Prêt : sa durée réelle et ce qui s'en lit sont à relire chez l'appareil.
                        if changed && status.trim().eq_ignore_ascii_case("READY") {
                            app.mos.state.lock().unwrap().refresh.push(mos_id.clone());
                        }
                    })
            };
            proto::ro_ack(&ro_id, r.as_ref().map_or_else(|e| e.as_str(), |_| "OK"))
        }
        "roReq" => match app
            .hub
            .mos_docs()
            .into_iter()
            .find(|d| d.rundown.id == ro_id)
        {
            Some(d) => view_for(app, &d, &mos_id).body("roList"),
            None => proto::ro_ack(&ro_id, &format!("unknown running order {ro_id}")),
        },
        "roReqAll" => {
            let mut out = String::from("<roListAll>");
            for d in app.hub.mos_docs() {
                out.push_str(&format!(
                    "<ro><roID>{}</roID><roSlug>{}</roSlug></ro>",
                    esc(&d.rundown.id),
                    esc(&d.rundown.name)
                ));
            }
            out.push_str("</roListAll>");
            out
        }
        "mosObj" => {
            let o = proto::parse_obj(cmd);
            let id = o.obj_id.clone();
            if !id.is_empty() {
                app.mos.upsert_object(&mos_id, o);
            }
            proto::mos_ack(&id, true, "")
        }
        "mosListAll" => {
            let objs: Vec<MosObj> = cmd
                .children()
                .filter(|c| c.has_tag_name("mosObj"))
                .map(proto::parse_obj)
                .filter(|o| !o.obj_id.is_empty())
                .collect();
            app.mos.set_objects(&mos_id, objs);
            proto::mos_ack("", true, "")
        }
        "roAck" | "mosAck" | "listMachInfo" => return None,
        other => {
            tracing::info!("MOS: {other} from {mos_id} not supported");
            if ro_id.is_empty() {
                proto::mos_ack("", false, &format!("{other} not supported"))
            } else {
                proto::ro_ack(&ro_id, &format!("{other} not supported"))
            }
        }
    };
    let ncs = app.settings().ncs_id;
    Some(format!(
        "<mos><mosID>{}</mosID><ncsID>{}</ncsID><messageID>{}</messageID>{body}</mos>",
        esc(&mos_id),
        esc(&ncs),
        esc(&text(root, "messageID"))
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{hub::Hub, model::Op, store::Store, user::User};
    use proto::MosItem;
    use std::sync::RwLock;

    #[test]
    fn the_devices_that_follow_this_newsroom_are_targets() {
        let json = serde_json::json!({
            "enabled": true, "mosId": "strata.mos", "lowerPort": 10540, "upperPort": 10541,
            "followers": [
                {"name": "Strata Graphics", "mosId": "strata.graphics", "host": "127.0.0.1", "lowerPort": 10640, "upperPort": 10641,
                 "plugins": [{"id": "graphics", "name": "Strata Graphics", "icon": "layers", "url": "http://x/mos/plugin?mosID=strata.graphics", "running": true}]},
                {"name": "Strata Core · srv-a", "mosId": "srv-a.mos", "host": "srv-a.regie.fr", "lowerPort": 10540, "upperPort": 10541, "serverName": "srv-a"},
                {"name": "Strata Core · srv-b", "mosId": "strata.mos", "host": "srv-b.regie.fr", "lowerPort": 10540, "upperPort": 10541},
            ]
        });
        let core: CoreDevice = serde_json::from_value(json).unwrap();
        assert_eq!(core.followers[1].server_name, "srv-a");
        let set = Settings {
            devices: vec![Device {
                name: "Mimir".into(),
                mos_id: "srv-a.mos".into(),
                host: "10.0.0.5".into(),
                lower_port: 10540,
                upper_port: 10541,
                enabled: true,
                ..Device::default()
            }],
            ..Settings::default()
        };
        let t = targets(&set, Some(&core));
        let ids: Vec<(&str, &str)> = t
            .iter()
            .map(|t| (t.mos_id.as_str(), t.host.as_str()))
            .collect();
        // Le Core, les deux qui suivent (le MOS ID du Core redonné : laissé), puis les réglages
        // sans ce qui est déjà pris.
        assert_eq!(
            ids,
            [
                ("strata.mos", "127.0.0.1"),
                ("strata.graphics", "127.0.0.1"),
                ("srv-a.mos", "srv-a.regie.fr")
            ]
        );
        assert!(t[1..].iter().all(|t| !t.core));
        // Le Core qui suit une autre rédaction : ceux qui nous suivent restent.
        let other = CoreDevice {
            enabled: false,
            ..core
        };
        assert_eq!(targets(&Settings::default(), Some(&other)).len(), 3);
    }

    /// Un faux appareil MOS : il garde ce qu'il reçoit et répond comme un vrai.
    async fn fake_device(log: Arc<Mutex<Vec<String>>>) -> (u16, u16) {
        fake_device_holding(log, Vec::new()).await
    }

    /// Un faux appareil MOS qui garde déjà ces conducteurs (sa réponse à `roReqAll`).
    async fn fake_device_holding(log: Arc<Mutex<Vec<String>>>, held: Vec<String>) -> (u16, u16) {
        let held: String = held
            .iter()
            .map(|id| format!("<ro><roID>{}</roID><roSlug>{id}</roSlug></ro>", esc(id)))
            .collect();
        let mut ports = Vec::new();
        for _ in 0..2 {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            ports.push(l.local_addr().unwrap().port());
            let log = log.clone();
            let held = held.clone();
            tokio::spawn(async move {
                loop {
                    let Ok((mut c, _)) = l.accept().await else {
                        return;
                    };
                    let log = log.clone();
                    let held = held.clone();
                    tokio::spawn(async move {
                        let mut buf = Vec::new();
                        let mut tmp = [0u8; 8192];
                        loop {
                            let Ok(n) = c.read(&mut tmp).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            buf.extend_from_slice(&tmp[..n]);
                            let Some(e) = proto::detect(&buf) else {
                                continue;
                            };
                            for m in proto::take_messages(&mut buf, e) {
                                log.lock().unwrap().push(m.clone());
                                let body = if m.contains("<mosReqAll>") {
                                    "<mosListAll><mosObj><objID>clip-1</objID><objSlug>Gare Saint-Lazare</objSlug><objType>VIDEO</objType><objTB>25</objTB><objDur>1200</objDur><description>quais vides</description></mosObj></mosListAll>".to_string()
                                } else if m.contains("<heartbeat>") {
                                    proto::heartbeat()
                                } else if m.contains("<roReqAll/>") {
                                    format!("<roListAll>{held}</roListAll>")
                                } else {
                                    let ro = roxmltree::Document::parse(&m)
                                        .ok()
                                        .and_then(|d| {
                                            d.descendants()
                                                .find(|n| n.has_tag_name("roID"))
                                                .and_then(|n| n.text().map(str::to_string))
                                        })
                                        .unwrap_or_default();
                                    proto::ro_ack(&ro, "OK")
                                };
                                let r = proto::wrap("fake.mos", "strata.newsroom", 1, &body);
                                if c.write_all(&proto::encode(&r, e)).await.is_err() {
                                    return;
                                }
                            }
                        }
                    });
                }
            });
        }
        (ports[0], ports[1])
    }

    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    async fn until(what: &str, f: impl Fn() -> bool) {
        for _ in 0..100 {
            if f() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("waited for {what}");
    }

    #[tokio::test]
    async fn running_orders_go_to_the_devices_and_states_come_back() {
        let log = Arc::new(Mutex::new(Vec::<String>::new()));
        let (lower, upper) = fake_device(log.clone()).await;
        let dir = std::env::temp_dir().join(format!("newsroom-mos-{}", crate::model::new_id("")));
        std::fs::create_dir_all(&dir).unwrap();
        let set = Settings {
            lower_port: free_port(),
            upper_port: free_port(),
            devices: vec![crate::Device {
                rooms: String::new(),
                name: "Fake".into(),
                mos_id: "fake.mos".into(),
                host: "127.0.0.1".into(),
                lower_port: lower,
                upper_port: upper,
                enabled: true,
                plugin: String::new(),
            }],
            ..Settings::default()
        };
        let app = Arc::new(App {
            data_dir: dir,
            core_url: "http://127.0.0.1:1".into(),
            hub: Hub::new(Store::memory()),
            mos: Mos::default(),
            plans: crate::plan::Plans::memory(),
            people: crate::people::People::memory(),
            shows: crate::shows::Shows::memory(),
            wires: crate::wires::Wires::memory(),
            call: crate::call::Call::new("http://127.0.0.1:1"),
            settings: RwLock::new(set),
            shared: Mutex::new(None),
        });
        tokio::spawn(run(app.clone()));
        let me = User {
            id: "u1".into(),
            name: "ann".into(),
            rights: Some(
                ["newsroom.access", "newsroom.write", "newsroom.rundown"]
                    .map(String::from)
                    .to_vec(),
            ),
            ..User::default()
        };
        // Les objets de l'appareil.
        until("the objects", || {
            app.mos.devices().first().is_some_and(|d| d.objects == 1)
        })
        .await;
        let objs = app.mos.objects(None, "lazare", 10);
        let xml = objs[0]["objects"][0]["xml"].as_str().unwrap().to_string();
        assert!(
            xml.contains("<objID>clip-1</objID><mosID>fake.mos</mosID>"),
            "{xml}"
        );
        assert!(app.mos.devices()[0].connected);

        let rd = app
            .hub
            .create(
                &me,
                crate::hub::NewRundown {
                    room: String::new(),
                    show: String::new(),
                    presenters: Vec::new(),
                    name: "JT 13H".into(),
                    day: "2026-12-05".into(),
                    start: 46800,
                    end: 48600,
                    from: None,
                    template: false,
                    fresh: None,
                },
            )
            .unwrap();
        let r = app
            .hub
            .apply(
                &me,
                &rd.id,
                vec![Op::AddStory {
                    after: None,
                    brk: false,
                    seq: false,
                    slug: "GRÈVE".into(),
                    kind: String::new(),
                    presenter: String::new(),
                    plan: 60,
                    text: "Bonjour".into(),
                    on_air: Vec::new(),
                    crew: Vec::new(),
                    prep: false,
                }],
            )
            .unwrap();
        let story = r["created"][0].as_str().unwrap().to_string();
        let other = proto::item_xml(
            "",
            &MosItem {
                mos_id: "other.mos".into(),
                obj_id: "x".into(),
                ..MosItem::default()
            },
        );
        let r = app
            .hub
            .apply(
                &me,
                &rd.id,
                vec![
                    Op::AddMos {
                        story: story.clone(),
                        after: None,
                        xml: xml.clone(),
                        kind: String::new(),
                    },
                    Op::AddMos {
                        story: story.clone(),
                        after: None,
                        xml: other,
                        kind: String::new(),
                    },
                ],
            )
            .unwrap();
        let item = r["created"][0].as_str().unwrap().to_string();
        // Pas encore « MOS » : rien ne part.
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(!log.lock().unwrap().iter().any(|m| m.contains("<roCreate>")));
        app.hub
            .apply(
                &me,
                &rd.id,
                vec![Op::PatchRundown {
                    room: None,
                    name: None,
                    day: None,
                    start: None,
                    end: None,
                    mos: Some(true),
                    presenters: None,
                    show: None,
                }],
            )
            .unwrap();
        until("roCreate", || {
            log.lock().unwrap().iter().any(|m| m.contains("<roCreate>"))
        })
        .await;
        let sent = log
            .lock()
            .unwrap()
            .iter()
            .find(|m| m.contains("<roCreate>"))
            .cloned()
            .unwrap();
        assert!(sent.contains(&format!("<itemID>{item}</itemID>")), "{sent}");
        assert!(
            sent.contains("<storySlug>GRÈVE</storySlug>")
                && sent.contains("<roEdStart>2026-12-05T13:00:00</roEdStart>")
        );
        assert!(!sent.contains("other.mos"), "only the items of this device");
        assert!(sent.contains("<ncsID>strata.newsroom</ncsID>"));

        // L'appareil dit l'état de l'élément.
        let stat = format!("<mos><mosID>fake.mos</mosID><ncsID>strata.newsroom</ncsID><messageID>9</messageID><roElementStat element=\"ITEM\"><roID>{}</roID><storyID>{story}</storyID><itemID>{item}</itemID><status>PLAY</status></roElementStat></mos>", rd.id);
        let reply = handle(&app, &stat).unwrap();
        assert!(reply.contains("<roStatus>OK</roStatus>"), "{reply}");
        let d = app.hub.get(&rd.id).unwrap();
        let b = &d["stories"][0]["blocks"][1];
        assert_eq!(b["mos"]["status"], "PLAY");
        // Un état ne renvoie pas le conducteur.
        let n = log
            .lock()
            .unwrap()
            .iter()
            .filter(|m| m.contains("<roReplace>") || m.contains("<roCreate>"))
            .count();
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert_eq!(
            n,
            log.lock()
                .unwrap()
                .iter()
                .filter(|m| m.contains("<roReplace>") || m.contains("<roCreate>"))
                .count()
        );
        // Un changement : lui seul (roElementAction) ; l'antenne : roReadyToAir et roCtrl ; plus
        // « MOS » : roDelete.
        app.hub
            .apply(
                &me,
                &rd.id,
                vec![Op::PatchStory {
                    id: story.clone(),
                    fields: crate::model::StoryFields {
                        slug: Some("GRÈVE SNCF".into()),
                        ..Default::default()
                    },
                }],
            )
            .unwrap();
        until("roElementAction", || {
            log.lock().unwrap().iter().any(|m| {
                m.contains("<roElementAction operation=\"REPLACE\">") && m.contains("GRÈVE SNCF")
            })
        })
        .await;
        assert!(!log
            .lock()
            .unwrap()
            .iter()
            .any(|m| m.contains("<roReplace>")));
        let me_air = User {
            rights: Some(
                ["newsroom.access", "newsroom.air"]
                    .map(String::from)
                    .to_vec(),
            ),
            ..me.clone()
        };
        app.hub.apply(&me_air, &rd.id, vec![Op::AirStart]).unwrap();
        until("roCtrl", || {
            let l = log.lock().unwrap();
            l.iter().any(|m| m.contains("<roAir>READY</roAir>"))
                && l.iter().any(|m| {
                    m.contains(&format!("<storyID>{story}</storyID>"))
                        && m.contains("<command>EXECUTE</command>")
                })
        })
        .await;
        app.hub.apply(&me_air, &rd.id, vec![Op::AirStop]).unwrap();
        until("roCtrl STOP", || {
            let l = log.lock().unwrap();
            l.iter().any(|m| m.contains("<command>STOP</command>"))
                && l.iter().any(|m| m.contains("<roAir>NOT READY</roAir>"))
        })
        .await;
        app.hub
            .apply(
                &me,
                &rd.id,
                vec![Op::PatchRundown {
                    room: None,
                    name: None,
                    day: None,
                    start: None,
                    end: None,
                    mos: Some(false),
                    presenters: None,
                    show: None,
                }],
            )
            .unwrap();
        until("roDelete", || {
            log.lock().unwrap().iter().any(|m| m.contains("<roDelete>"))
        })
        .await;
        // Ce que l'appareil demande.
        assert!(handle(&app, "<mos><mosID>fake.mos</mosID><ncsID>x</ncsID><messageID>1</messageID><reqMachInfo/></mos>").unwrap().contains("<model>Strata Newsroom</model>"));
        assert!(handle(&app, "<mos><mosID>fake.mos</mosID><ncsID>x</ncsID><messageID>1</messageID><mosObj><objID>clip-2</objID><objSlug>Nouveau</objSlug></mosObj></mos>").unwrap().contains("<status>ACK</status>"));
        assert_eq!(app.mos.devices()[0].objects, 2);
    }

    /// Un conducteur supprimé pendant que Newsroom (ou son lien avec le Core) était coupé : le
    /// Core le garde ; au retour, il le lui retire (`roDelete`), et garde ceux qui existent.
    #[tokio::test]
    async fn running_orders_deleted_meanwhile_leave_the_core() {
        let app = test_app(Settings::default());
        let me = User {
            id: "u1".into(),
            name: "ann".into(),
            rights: Some(
                ["newsroom.access", "newsroom.write", "newsroom.rundown"]
                    .map(String::from)
                    .to_vec(),
            ),
            ..User::default()
        };
        let rd = app
            .hub
            .create(
                &me,
                crate::hub::NewRundown {
                    room: String::new(),
                    show: String::new(),
                    presenters: Vec::new(),
                    name: "JT 20H".into(),
                    day: "2026-12-08".into(),
                    start: 72000,
                    end: 73800,
                    from: None,
                    template: false,
                    fresh: None,
                },
            )
            .unwrap();
        app.hub
            .apply(
                &me,
                &rd.id,
                vec![Op::PatchRundown {
                    room: None,
                    name: None,
                    day: None,
                    start: None,
                    end: None,
                    mos: Some(true),
                    presenters: None,
                    show: None,
                }],
            )
            .unwrap();
        let log = Arc::new(Mutex::new(Vec::<String>::new()));
        let (lower, upper) =
            fake_device_holding(log.clone(), vec!["RO-DELETED".into(), rd.id.clone()]).await;
        let core = Target {
            name: "Core".into(),
            mos_id: "fake.mos".into(),
            host: "127.0.0.1".into(),
            lower,
            upper,
            core: true,
            strata: true,
            icon: String::new(),
            serves: String::new(),
        };
        let h = tokio::spawn(device_loop(app.clone(), core, "strata.newsroom".into()));
        let has = |s: &str| log.lock().unwrap().iter().any(|m| m.contains(s));
        until("roDelete of the deleted running order", || {
            has("<roDelete><roID>RO-DELETED</roID></roDelete>")
        })
        .await;
        until("roCreate", || has("<roCreate>")).await;
        assert!(!has(&format!("<roDelete><roID>{}</roID>", rd.id)));
        h.abort();
    }

    /// Applique des `roElementAction` de sujets à une liste, comme un appareil.
    fn play(list: &mut Vec<(String, String)>, msgs: &[String]) {
        for m in msgs {
            let doc = roxmltree::Document::parse(m).unwrap();
            let root = doc.root_element();
            if root.has_tag_name("roMetadataReplace") {
                continue;
            }
            let op = root.attribute("operation").unwrap();
            let target = root
                .children()
                .find(|c| c.has_tag_name("element_target"))
                .map(|t| text(t, "storyID"))
                .unwrap_or_default();
            let src = root
                .children()
                .find(|c| c.has_tag_name("element_source"))
                .unwrap();
            let ids: Vec<String> = src
                .children()
                .filter(|c| c.has_tag_name("storyID"))
                .map(|c| c.text().unwrap_or("").to_string())
                .collect();
            let stories: Vec<(String, String)> = src
                .children()
                .filter(|c| c.has_tag_name("story"))
                .map(|c| (text(c, "storyID"), m[c.range()].to_string()))
                .collect();
            let at = |l: &Vec<(String, String)>| {
                l.iter().position(|(i, _)| *i == target).unwrap_or(l.len())
            };
            match op {
                "DELETE" => list.retain(|(i, _)| !ids.contains(i)),
                "INSERT" => {
                    let k = at(list);
                    list.splice(k..k, stories);
                }
                "REPLACE" => {
                    let k = list.iter().position(|(i, _)| *i == target).unwrap();
                    list.splice(k..=k, stories);
                }
                "MOVE" => {
                    let moved: Vec<_> = ids
                        .iter()
                        .map(|i| list.remove(list.iter().position(|(x, _)| x == i).unwrap()))
                        .collect();
                    let k = at(list);
                    list.splice(k..k, moved);
                }
                other => panic!("{other}"),
            }
        }
    }

    #[test]
    fn the_first_player_of_the_room() {
        let ch = |id: &str, kind: &str| Channel {
            id: id.into(),
            name: String::new(),
            kind: kind.into(),
        };
        let c = vec![
            Connector {
                id: "graphics".into(),
                kind: "cg".into(),
                channels: vec![ch("pgm", "")],
                ..Default::default()
            },
            Connector {
                id: "air".into(),
                kind: "playout".into(),
                channels: vec![ch("A", "player"), ch("B", "player"), ch("E", "recorder")],
                ..Default::default()
            },
        ];
        let room = [
            ("air".to_string(), "E".to_string()),
            ("air".to_string(), "B".to_string()),
        ];
        assert_eq!(first_player(&c, &room, &[]).as_deref(), Some("B"));
        assert_eq!(
            first_player(&c, &[], &["air/B".into()]).as_deref(),
            Some("B")
        );
        assert_eq!(first_player(&c, &[], &[]).as_deref(), Some("A"));
        assert_eq!(first_player(&c[..1], &[], &[]), None);
    }

    #[test]
    fn sequences_set_the_page_letter() {
        let mut d = Doc::default();
        let st = |id: &str| crate::model::Story {
            id: id.into(),
            ..Default::default()
        };
        d.stories = vec![
            st("a1"),
            crate::model::Story {
                brk: true,
                ..st("pause")
            },
            st("a2"),
            crate::model::Story {
                seq: true,
                ..st("q1")
            },
            crate::model::Story {
                jingle: true,
                ..st("j")
            },
            st("b1"),
            crate::model::Story {
                prep: true,
                ..st("prep")
            },
            crate::model::Story {
                seq: true,
                ..st("q2")
            },
            st("c1"),
        ];
        d.rundown.order = d.stories.iter().map(|s| s.id.clone()).collect();
        let p = pages(&d);
        let at = |id: &str| p.get(id).cloned().unwrap_or_default();
        assert_eq!(
            ["a1", "pause", "a2", "q1", "j", "b1", "prep", "q2", "c1"].map(at),
            ["A01", "", "A02", "B", "", "B01", "", "C", "C01"]
        );
        // Une séquence en tête prend A.
        d.rundown.order.retain(|x| x != "a1" && x != "a2");
        let p = pages(&d);
        assert_eq!(
            (p["q1"].as_str(), p["b1"].as_str(), p["q2"].as_str()),
            ("A", "A01", "B")
        );
    }

    #[test]
    fn a_jingle_goes_to_a_player_and_a_sequence_never_leaves() {
        let mut d = Doc::default();
        d.rundown.id = "R".into();
        let jingle = |id: &str, kind: &str| crate::model::Story {
            id: id.into(),
            jingle: true,
            blocks: vec![crate::model::Block {
                id: format!("b{id}"),
                kind: "mos".into(),
                mos: Some(proto::MosItem {
                    mos_id: "strata.mos".into(),
                    obj_id: format!("air:{id}"),
                    kind: kind.into(),
                    ..Default::default()
                }),
                ..Default::default()
            }],
            ..Default::default()
        };
        d.stories = vec![
            crate::model::Story {
                id: "q".into(),
                seq: true,
                slug: "SPORT".into(),
                ..Default::default()
            },
            jingle("v", "VIDEO"),
            jingle("s", "AUDIO"),
        ];
        d.rundown.order = ["q", "v", "s"].map(String::from).to_vec();
        let ch: [(String, String); 0] = [];
        let (_, out) = ro_parts(&d, "strata.mos", Some(&ch), (Some("A"), Some("SON")), false);
        let got: Vec<(&str, &str)> = out
            .iter()
            .flat_map(|s| {
                s.items
                    .iter()
                    .map(move |i| (s.id.as_str(), i.item.channel.as_str()))
            })
            .collect();
        assert_eq!(got, [("v", "A"), ("s", "SON")]);
        // Sans lecteur de son : le lecteur vidéo.
        let (_, out) = ro_parts(&d, "strata.mos", Some(&ch), (Some("A"), None), false);
        assert_eq!(out[1].items[0].item.channel, "A");
    }

    #[test]
    fn the_core_gets_the_room_and_its_channels() {
        let mut d = Doc::default();
        d.rundown.id = "R".into();
        d.rundown.room = "Régie A".into();
        d.rundown.order = vec!["s".into()];
        d.stories.push(crate::model::Story {
            id: "s".into(),
            blocks: vec![crate::model::Block {
                id: "b".into(),
                kind: "mos".into(),
                mos: Some(proto::MosItem {
                    mos_id: "strata.mos".into(),
                    obj_id: "graphics:jt/lower".into(),
                    ..Default::default()
                }),
                ..Default::default()
            }],
            ..Default::default()
        });
        let ch = [
            ("graphics".to_string(), "pgm-a".to_string()),
            ("restream".to_string(), "p1".to_string()),
            ("livecut".to_string(), "lc1".to_string()),
        ];
        let v = ro_view(&d, "strata.mos", Some(&ch), Some("A"));
        assert!(v.head.contains(r#"<mosSchema>urn:strata:room</mosSchema><mosPayload><room name="Régie A"><channel connector="graphics" id="pgm-a"/><channel connector="restream" id="p1"/><channel connector="livecut" id="lc1"/></room>"#), "{}", v.head);
        assert!(v.stories[0].1.contains("<itemChannel>pgm-a</itemChannel>"));
        assert!(roxmltree::Document::parse(&v.body("roCreate")).is_ok());
        // Une vidéo sans lecteur : le lecteur par défaut.
        d.stories[0].blocks.push(crate::model::Block {
            id: "v".into(),
            kind: "mos".into(),
            mos: Some(proto::MosItem {
                mos_id: "strata.mos".into(),
                obj_id: "mam:clip-1".into(),
                kind: "VIDEO".into(),
                ..Default::default()
            }),
            ..Default::default()
        });
        let v = ro_view(&d, "strata.mos", Some(&ch), Some("A"));
        assert!(v.stories[0].1.contains("<itemChannel>A</itemChannel>"));
        // Une vidéo de LiveCut va au lecteur, pas au canal de LiveCut.
        d.stories[0]
            .blocks
            .last_mut()
            .unwrap()
            .mos
            .as_mut()
            .unwrap()
            .obj_id = "livecut:x".into();
        let v = ro_view(&d, "strata.mos", Some(&ch), Some("A"));
        assert!(
            v.stories[0].1.contains("<itemChannel>A</itemChannel>"),
            "{}",
            v.stories[0].1
        );
        assert!(!v.stories[0].1.contains("lc1"));
        // Un lecteur choisi est gardé.
        d.stories[0]
            .blocks
            .last_mut()
            .unwrap()
            .mos
            .as_mut()
            .unwrap()
            .channel = "B".into();
        let v = ro_view(&d, "strata.mos", Some(&ch), Some("A"));
        assert!(v.stories[0].1.contains("<itemChannel>B</itemChannel>"));
        // Un conducteur sans régie : la vidéo va quand même au lecteur par défaut.
        d.rundown.room.clear();
        d.stories[0]
            .blocks
            .last_mut()
            .unwrap()
            .mos
            .as_mut()
            .unwrap()
            .channel
            .clear();
        let v = ro_view(&d, "strata.mos", Some(&[]), Some("A"));
        assert!(!v.head.contains("room"));
        assert!(
            v.stories[0].1.contains("<itemChannel>A</itemChannel>"),
            "{}",
            v.stories[0].1
        );
        d.rundown.room = "Régie A".into();
        d.stories[0].blocks.pop();
        // Un autre appareil : ni régie, ni canal.
        let v = ro_view(&d, "strata.mos", None, None);
        assert!(!v.head.contains("room") && !v.stories[0].1.contains("itemChannel"));
        // Un appareil d'une régie ne reçoit que les conducteurs de celle-ci, ou sans régie.
        let dev = Device {
            rooms: "Régie B, régie a".into(),
            ..Default::default()
        };
        assert!(dev.serves("Régie A") && dev.serves("") && !dev.serves("Régie C"));
        assert!(Device::default().serves("Régie C"));
    }

    #[test]
    fn a_video_to_supply_goes_to_the_core_then_is_replaced() {
        let mut d = Doc::default();
        d.rundown.id = "R".into();
        let s = d
            .apply(
                Op::AddStory {
                    after: None,
                    brk: false,
                    seq: false,
                    slug: "GREVE".into(),
                    kind: String::new(),
                    presenter: String::new(),
                    plan: 60,
                    text: String::new(),
                    on_air: Vec::new(),
                    crew: Vec::new(),
                    prep: false,
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        let add = |d: &mut Doc, kind: &str| {
            d.apply(
                Op::AddElement {
                    story: s.clone(),
                    after: None,
                    kind: kind.into(),
                    slug: "ITW maire".into(),
                    secs: 25,
                    source: String::new(),
                    channel: String::new(),
                    end: "LOOP".into(),
                    audio: None,
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap()
        };
        let v = add(&mut d, "VIDEO");
        add(&mut d, "CG");
        // Au Core : la vidéo seule, son appareil, sans objet, sa durée prévue, le lecteur, sa fin.
        let view = ro_view(&d, "strata.mos", Some(&[]), Some("A"));
        let body = view.body("roCreate");
        println!("roCreate (placeholder): {body}");
        assert!(roxmltree::Document::parse(&body).is_ok());
        let item = format!(
            "<item><itemID>{v}</itemID><itemSlug>ITW maire</itemSlug><objID></objID><mosID>strata.mos</mosID><itemChannel>A</itemChannel><objDur>25</objDur><objTB>1</objTB><mosExternalMetadata><mosScope>PLAYLIST</mosScope><mosSchema>urn:strata:air</mosSchema><mosPayload><end>LOOP</end></mosPayload></mosExternalMetadata></item>"
        );
        assert!(body.contains(&item), "{body}");
        assert_eq!(body.matches("<item>").count(), 1);
        // Un autre appareil ne la reçoit pas.
        let other = ro_view(&d, "other.mos", None, None);
        assert!(!other.body("roCreate").contains("<item>"));
        // Remplacée par la vraie vidéo : même itemID, l'objet ; un REPLACE du sujet.
        d.apply(
            Op::ReplaceMos {
                story: s.clone(),
                block: v.clone(),
                xml: "<item><itemSlug>ITW maire</itemSlug><objID>livecut:c7</objID><mosID>strata.mos</mosID><objDur>750</objDur><objTB>25</objTB></item>".into(),
                kind: String::new(),
            },
            "a",
        )
        .unwrap();
        let after = ro_view(&d, "strata.mos", Some(&[]), Some("A"));
        let msgs = unit_changes(&view, &after).unwrap();
        println!("change (replaced): {msgs:?}");
        assert_eq!(msgs.len(), 1);
        assert!(msgs[0].contains("operation=\"REPLACE\""), "{}", msgs[0]);
        assert!(msgs[0].contains(&format!("<itemID>{v}</itemID>")));
        assert!(msgs[0].contains("<objID>livecut:c7</objID><mosID>strata.mos</mosID>"));
        assert!(msgs[0].contains("<end>LOOP</end>"));
    }

    #[test]
    fn trims_and_titles_replace_the_story() {
        let mut d = Doc::default();
        d.rundown.id = "R".into();
        let s = d
            .apply(
                Op::AddStory {
                    after: None,
                    brk: false,
                    seq: false,
                    slug: "CRUES".into(),
                    kind: String::new(),
                    presenter: String::new(),
                    plan: 60,
                    text: String::new(),
                    on_air: Vec::new(),
                    crew: Vec::new(),
                    prep: false,
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        let v = d
            .apply(
                Op::AddMos {
                    story: s.clone(),
                    after: None,
                    xml: "<item><itemSlug>DRONE</itemSlug><objID>livecut:c7</objID><mosID>strata.mos</mosID><objDur>1800</objDur><objTB>25</objTB></item>".into(),
                    kind: "VIDEO".into(),
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        let todo = d
            .apply(
                Op::AddElement {
                    story: s.clone(),
                    after: None,
                    kind: "VIDEO".into(),
                    slug: "ITW".into(),
                    secs: 20,
                    source: String::new(),
                    channel: String::new(),
                    end: String::new(),
                    audio: None,
                },
                "a",
            )
            .unwrap()
            .created
            .unwrap();
        let view = |d: &Doc| ro_view(d, "strata.mos", Some(&[]), Some("A"));
        let replaced = |a: &RoView, b: &RoView| {
            let msgs = unit_changes(a, b).unwrap();
            assert_eq!(msgs.len(), 1, "{msgs:?}");
            assert!(msgs[0].contains("operation=\"REPLACE\""), "{}", msgs[0]);
            msgs[0].clone()
        };
        // Les points d'entrée et de sortie.
        let v0 = view(&d);
        d.apply(
            Op::TrimMos {
                story: s.clone(),
                block: v.clone(),
                ed_start: 100,
                ed_dur: 1300,
            },
            "a",
        )
        .unwrap();
        let v1 = view(&d);
        assert!(replaced(&v0, &v1)
            .contains("<itemEdStart>100</itemEdStart><itemEdDur>1300</itemEdDur>"));
        // Le titre de l'élément rempli (son `<item>` renvoyé).
        d.apply(
            Op::ReplaceMos {
                story: s.clone(),
                block: v.clone(),
                xml: "<item><itemSlug>REDON vues de drone</itemSlug><objID>livecut:c7</objID><mosID>strata.mos</mosID><itemEdStart>100</itemEdStart><itemEdDur>1300</itemEdDur><objDur>1800</objDur><objTB>25</objTB></item>".into(),
                kind: "VIDEO".into(),
            },
            "a",
        )
        .unwrap();
        let v2 = view(&d);
        let m = replaced(&v1, &v2);
        assert!(
            m.contains("<itemSlug>REDON vues de drone</itemSlug>")
                && m.contains("<itemEdDur>1300</itemEdDur>")
        );
        // Le titre et la durée d'une vidéo à fournir.
        d.apply(
            Op::SetElement {
                story: s.clone(),
                block: todo.clone(),
                slug: "ITW maire".into(),
                secs: 25,
                source: String::new(),
                channel: String::new(),
                end: String::new(),
                audio: None,
            },
            "a",
        )
        .unwrap();
        let v3 = view(&d);
        let m = replaced(&v2, &v3);
        assert!(
            m.contains(&format!(
                "<itemID>{todo}</itemID><itemSlug>ITW maire</itemSlug>"
            )) && m.contains("<objDur>25</objDur>")
        );
    }

    #[test]
    fn unit_changes_lead_to_the_new_running_order() {
        let st = |id: &str, slug: &str| {
            (
                id.to_string(),
                format!("<story><storyID>{id}</storyID><storySlug>{slug}</storySlug></story>"),
            )
        };
        let view = |l: &[(&str, &str)]| RoView {
            id: "R".into(),
            head: "<roID>R</roID><roSlug>JT</roSlug>".into(),
            stories: l.iter().map(|(i, s)| st(i, s)).collect(),
            air: String::new(),
            sent: 0,
        };
        let base = view(&[("a", "A"), ("b", "B"), ("c", "C"), ("d", "D"), ("e", "E")]);
        let cases: Vec<(RoView, usize)> = vec![
            // Un titre changé : un REPLACE.
            (
                view(&[("a", "A"), ("b", "B2"), ("c", "C"), ("d", "D"), ("e", "E")]),
                1,
            ),
            // Un sujet glissé à la fin, ou au début : un MOVE.
            (
                view(&[("a", "A"), ("c", "C"), ("d", "D"), ("e", "E"), ("b", "B")]),
                1,
            ),
            (
                view(&[("e", "E"), ("a", "A"), ("b", "B"), ("c", "C"), ("d", "D")]),
                1,
            ),
            // Un sujet ajouté, un retiré.
            (
                view(&[
                    ("a", "A"),
                    ("x", "X"),
                    ("b", "B"),
                    ("c", "C"),
                    ("d", "D"),
                    ("e", "E"),
                ]),
                1,
            ),
            (view(&[("a", "A"), ("b", "B"), ("d", "D"), ("e", "E")]), 1),
            // Tout à la fois.
            (
                view(&[
                    ("d", "D"),
                    ("y", "Y"),
                    ("a", "A2"),
                    ("e", "E"),
                    ("b", "B"),
                    ("z", "Z"),
                ]),
                0,
            ),
            (view(&[]), 1),
        ];
        for (new, n) in cases {
            let msgs = unit_changes(&base, &new).expect("few changes");
            if n > 0 {
                assert_eq!(msgs.len(), n, "{msgs:?}");
            }
            let mut list = base.stories.clone();
            play(&mut list, &msgs);
            assert_eq!(list, new.stories, "{msgs:?}");
        }
        // L'en-tête seul.
        let renamed = RoView {
            head: "<roID>R</roID><roSlug>JT 20H</roSlug>".into(),
            ..base.clone()
        };
        let msgs = unit_changes(&base, &renamed).unwrap();
        assert!(msgs.len() == 1 && msgs[0].starts_with("<roMetadataReplace><roID>R</roID>"));
        // Trop de changements : le conducteur entier.
        let many: Vec<(String, String)> = (0..40).map(|i| st(&format!("s{i}"), "S")).collect();
        let shuffled: Vec<(String, String)> = many.iter().rev().cloned().collect();
        let (a, b) = (
            RoView {
                stories: many,
                ..base.clone()
            },
            RoView {
                stories: shuffled,
                ..base.clone()
            },
        );
        assert!(unit_changes(&a, &b).is_none());
        // L'antenne.
        assert_eq!(air_changes("R", "", "a").len(), 2);
        assert_eq!(air_changes("R", "a", "b").len(), 1);
        assert!(air_changes("R", "b", "")[0].contains("<command>STOP</command>"));
        assert!(air_changes("R", "a", "a").is_empty());
    }

    fn test_app(set: Settings) -> Arc<App> {
        let dir = std::env::temp_dir().join(format!("newsroom-mos-{}", crate::model::new_id("")));
        std::fs::create_dir_all(&dir).unwrap();
        Arc::new(App {
            data_dir: dir,
            core_url: "http://127.0.0.1:1".into(),
            hub: Hub::new(Store::memory()),
            mos: Mos::default(),
            plans: crate::plan::Plans::memory(),
            people: crate::people::People::memory(),
            shows: crate::shows::Shows::memory(),
            wires: crate::wires::Wires::memory(),
            call: crate::call::Call::new("http://127.0.0.1:1"),
            settings: RwLock::new(set),
            shared: Mutex::new(None),
        })
    }

    fn mos_block(id: &str, m: MosItem) -> crate::model::Block {
        crate::model::Block {
            id: id.into(),
            kind: "mos".into(),
            mos: Some(m),
            ..Default::default()
        }
    }

    /// Les itemID d'un conducteur tel qu'il part.
    fn item_ids(xml: &str) -> Vec<String> {
        let doc = roxmltree::Document::parse(xml).unwrap();
        doc.descendants()
            .filter(|n| n.has_tag_name("itemID"))
            .filter_map(|n| n.text().map(str::to_string))
            .collect()
    }

    #[test]
    fn the_send_preview_is_what_goes_to_each_device() {
        let dev = |name: &str, id: &str, rooms: &str| Device {
            name: name.into(),
            mos_id: id.into(),
            host: "10.0.0.9".into(),
            lower_port: 10540,
            upper_port: 10541,
            enabled: true,
            rooms: rooms.into(),
            ..Device::default()
        };
        let set = Settings {
            devices: vec![
                dev("Médias", "mam.mos", "Régie A"),
                dev("Prompteur B", "prompt.mos", "Régie B"),
            ],
            ..Settings::default()
        };
        let app = test_app(set);
        let core: CoreDevice = serde_json::from_value(serde_json::json!({
            "enabled": true, "mosId": "strata.mos", "lowerPort": 10540, "upperPort": 10541,
            "connectors": [
                {"id": "air", "name": "Air", "icon": "monitor-play", "kind": "playout", "running": true, "channels": [{"id": "A", "name": "Air A"}]},
                {"id": "graphics", "name": "Graphics", "icon": "layers", "kind": "cg", "running": true, "channels": [{"id": "pgm", "name": "PGM"}]},
            ]
        }))
        .unwrap();
        app.mos.state.lock().unwrap().core = Some(core);
        app.mos.state.lock().unwrap().devices = vec![DeviceState {
            mos_id: "strata.mos".into(),
            core: true,
            connected: true,
            ..DeviceState::default()
        }];
        let gfx = MosItem {
            slug: "Bandeau".into(),
            mos_id: "strata.mos".into(),
            obj_id: "graphics:jt/lower".into(),
            dur: 125,
            tb: 25,
            metadata: vec![proto::Metadata {
                scope: "PLAYLIST".into(),
                schema: "urn:strata:graphics".into(),
                payload: "<strata template=\"lower\"/>".into(),
            }],
            ..Default::default()
        };
        let mut d = Doc::default();
        d.rundown.id = "R".into();
        d.rundown.name = "JT".into();
        d.rundown.day = "2026-12-07".into();
        d.rundown.room = "Régie B".into();
        d.rundown.order = ["s1", "p", "s2", "f"].map(String::from).to_vec();
        let story = |id: &str, blocks: Vec<crate::model::Block>| crate::model::Story {
            id: id.into(),
            slug: id.to_uppercase(),
            status: "ok".into(),
            blocks,
            ..Default::default()
        };
        d.stories = vec![
            story(
                "s1",
                vec![
                    mos_block(
                        "v1",
                        MosItem {
                            slug: "Clip".into(),
                            mos_id: "strata.mos".into(),
                            obj_id: "livecut:c1".into(),
                            kind: "VIDEO".into(),
                            dur: 1500,
                            tb: 25,
                            metadata: vec![proto::Metadata {
                                scope: "PLAYLIST".into(),
                                schema: crate::model::AIR_SCHEMA.into(),
                                payload: "<end>CUE</end>".into(),
                            }],
                            ..Default::default()
                        },
                    ),
                    mos_block(
                        "todo",
                        MosItem {
                            slug: "ITW".into(),
                            kind: "VIDEO".into(),
                            dur: 750,
                            tb: 25,
                            ..Default::default()
                        },
                    ),
                    mos_block("g1", gfx.clone()),
                    mos_block(
                        "live",
                        MosItem {
                            slug: "Duplex".into(),
                            kind: "LIVE".into(),
                            ..Default::default()
                        },
                    ),
                ],
            ),
            crate::model::Story {
                id: "p".into(),
                seq: true,
                ..Default::default()
            },
            story(
                "s2",
                vec![
                    mos_block(
                        "m1",
                        MosItem {
                            slug: "Ambiance".into(),
                            mos_id: "mam.mos".into(),
                            obj_id: "a1".into(),
                            ..Default::default()
                        },
                    ),
                    mos_block(
                        "pr",
                        MosItem {
                            mos_id: "prompt.mos".into(),
                            obj_id: "x".into(),
                            ..Default::default()
                        },
                    ),
                ],
            ),
            crate::model::Story {
                float: true,
                ..story("f", vec![mos_block("fl", gfx.clone())])
            },
        ];
        d.rundown.gfx_pages = true;
        // Vers la régie A : le Core (Air, Graphics), les Médias ; pas le prompteur de la B.
        let p = send_preview(&app, &d, Some("Régie A".into()));
        assert_eq!((p.room.as_str(), p.stories, p.waiting), ("Régie A", 2, 0));
        let keys: Vec<&str> = p.targets.iter().map(|t| t.key.as_str()).collect();
        assert_eq!(keys, ["strata.mos/air", "strata.mos/graphics", "mam.mos"]);
        let blocks =
            |t: &PreviewTarget| t.items.iter().map(|i| i.block.clone()).collect::<Vec<_>>();
        assert_eq!(blocks(&p.targets[0]), ["v1", "todo"]);
        assert_eq!(
            (
                p.targets[0].items[0].secs,
                p.targets[0].items[0].page.as_str()
            ),
            (60, "A01")
        );
        assert!(p.targets[0].items[1].todo && !p.targets[0].items[0].todo);
        assert_eq!(blocks(&p.targets[1]), ["g1"]);
        assert!(p.targets[0].plugin && p.targets[0].ok && !p.targets[2].plugin && !p.targets[2].ok);
        assert_eq!(p.targets[2].items[0].page, "B01");
        // Le canal (tel qu'il part) et son nom, la fin dans Air, la playlist Graphics, le sujet.
        let v1 = &p.targets[0].items[0];
        assert_eq!(
            (
                v1.channel.as_str(),
                v1.channel_name.as_str(),
                v1.end.as_str()
            ),
            ("A", "Air A", "CUE")
        );
        assert_eq!(p.targets[0].default_channel, "A");
        assert_eq!(p.targets[0].items[1].channel, "A");
        assert_eq!(v1.story_slug, "S1");
        let g1 = &p.targets[1].items[0];
        assert_eq!((g1.playlist.as_str(), g1.end.as_str()), ("A01 S1", ""));
        assert!(p.targets[1].default_channel.is_empty());
        assert_eq!(p.items, 4);
        // Ne partent pas : le direct sans appareil, l'élément d'un appareil d'une autre régie ;
        // ni les pauses ni les sujets hors minutage n'y sont.
        let left: Vec<&str> = p.left.iter().map(|i| i.block.as_str()).collect();
        assert_eq!(left, ["live", "pr"]);
        // Ce que chaque appareil reçoit vraiment.
        let mut sent = d.clone();
        sent.rundown.room = "Régie A".into();
        for (mos_id, want) in [
            ("strata.mos", vec!["v1", "todo", "g1"]),
            ("mam.mos", vec!["m1"]),
        ] {
            let body = view_for(&app, &sent, mos_id).body("roCreate");
            let got = item_ids(&body);
            assert_eq!(got, want);
            // Le canal, la fin et la playlist montrés sont ceux qui partent.
            for i in p
                .targets
                .iter()
                .filter(|t| t.mos_id == mos_id)
                .flat_map(|t| &t.items)
            {
                if !i.channel.is_empty() {
                    assert!(body.contains(&format!("<itemChannel>{}</itemChannel>", i.channel)));
                }
                if !i.end.is_empty() {
                    assert!(
                        body.contains(&format!("&lt;end&gt;{}&lt;/end&gt;", i.end))
                            || body.contains(&format!("<end>{}</end>", i.end))
                    );
                }
                if !i.playlist.is_empty() {
                    assert!(body.contains(&format!("playlist=\"{}\"", i.playlist)));
                }
            }
            let shown: Vec<String> = p
                .targets
                .iter()
                .filter(|t| t.mos_id == mos_id)
                .flat_map(blocks)
                .collect();
            assert_eq!(shown, want);
        }
        // Des sujets à valider : le récapitulatif les compte.
        d.stories[0].status = "review".into();
        assert_eq!(send_preview(&app, &d, None).waiting, 1);
        // Sans Core : ses éléments ne partent pas.
        app.mos.state.lock().unwrap().core = None;
        let p = send_preview(&app, &d, Some("Régie A".into()));
        assert_eq!(p.targets.len(), 1);
        assert_eq!(p.left.len(), 5);
    }

    #[test]
    fn the_graphics_playlists_come_from_the_show() {
        let app = test_app(Settings::default());
        app.mos.state.lock().unwrap().core = Some(CoreDevice {
            enabled: true,
            mos_id: "strata.mos".into(),
            ..CoreDevice::default()
        });
        let mut d = Doc::default();
        d.rundown.id = "R".into();
        d.rundown.order = vec!["s".into()];
        d.stories.push(crate::model::Story {
            id: "s".into(),
            slug: "Titres".into(),
            blocks: vec![mos_block(
                "g",
                MosItem {
                    mos_id: "strata.mos".into(),
                    obj_id: "graphics:jt/lower".into(),
                    metadata: vec![proto::Metadata {
                        scope: "PLAYLIST".into(),
                        schema: "urn:strata:graphics".into(),
                        payload: "<strata template=\"lower\"/>".into(),
                    }],
                    ..Default::default()
                },
            )],
            ..Default::default()
        });
        let body = |d: &Doc| view_for(&app, d, "strata.mos").body("roCreate");
        // Sans émission : une seule playlist, sauf un conducteur d'avant qui en voulait par page.
        assert!(!body(&d).contains("playlist="));
        d.rundown.gfx_pages = true;
        assert!(body(&d).contains("playlist=\"A01 TITRES\""), "{}", body(&d));
        // L'émission sans réglage (d'avant) : ce que le conducteur avait gardé.
        let mut show = crate::shows::Show {
            id: "e1".into(),
            name: "JT".into(),
            ..Default::default()
        };
        app.shows.put(&show).unwrap();
        d.rundown.show = "e1".into();
        assert!(body(&d).contains("playlist="));
        // Le réglage de l'émission l'emporte.
        show.gfx_pages = Some(false);
        app.shows.put(&show).unwrap();
        assert!(!body(&d).contains("playlist="));
        show.gfx_pages = Some(true);
        app.shows.put(&show).unwrap();
        d.rundown.gfx_pages = false;
        assert!(body(&d).contains("playlist=\"A01 TITRES\""));
        // Une émission d'avant se relit, sans réglage.
        let old: crate::shows::Show = serde_json::from_str(r#"{"id":"e2","name":"JT"}"#).unwrap();
        assert_eq!(old.gfx_pages, None);
        let v = serde_json::to_value(&show).unwrap();
        assert_eq!(v["gfxPages"], true);
    }

    #[tokio::test]
    async fn the_send_preview_matches_the_running_order_sent() {
        let log = Arc::new(Mutex::new(Vec::<String>::new()));
        let (lower, upper) = fake_device(log.clone()).await;
        let set = Settings {
            lower_port: free_port(),
            upper_port: free_port(),
            devices: vec![crate::Device {
                name: "Fake".into(),
                mos_id: "fake.mos".into(),
                host: "127.0.0.1".into(),
                lower_port: lower,
                upper_port: upper,
                enabled: true,
                ..crate::Device::default()
            }],
            ..Settings::default()
        };
        let app = test_app(set);
        tokio::spawn(run(app.clone()));
        let me = User {
            id: "u1".into(),
            name: "ann".into(),
            rights: Some(
                [
                    "newsroom.access",
                    "newsroom.write",
                    "newsroom.rundown",
                    "newsroom.validate",
                ]
                .map(String::from)
                .to_vec(),
            ),
            ..User::default()
        };
        let rd = app
            .hub
            .create(
                &me,
                crate::hub::NewRundown {
                    room: String::new(),
                    show: String::new(),
                    presenters: Vec::new(),
                    name: "JT 13H".into(),
                    day: "2026-12-07".into(),
                    start: 46800,
                    end: 48600,
                    from: None,
                    template: false,
                    fresh: None,
                },
            )
            .unwrap();
        let add = |slug: &str| Op::AddStory {
            after: None,
            brk: false,
            seq: false,
            slug: slug.into(),
            kind: String::new(),
            presenter: String::new(),
            plan: 60,
            text: String::new(),
            on_air: Vec::new(),
            crew: Vec::new(),
            prep: false,
        };
        let r = app
            .hub
            .apply(&me, &rd.id, vec![add("UN"), add("DEUX")])
            .unwrap();
        let ids: Vec<String> = r["created"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let xml = |mos_id: &str, obj: &str| {
            proto::item_xml(
                "",
                &MosItem {
                    slug: obj.into(),
                    mos_id: mos_id.into(),
                    obj_id: obj.into(),
                    ..MosItem::default()
                },
            )
        };
        let mut ops = Vec::new();
        for (story, mos_id, obj) in [
            (&ids[0], "fake.mos", "clip-1"),
            (&ids[0], "other.mos", "x"),
            (&ids[1], "fake.mos", "clip-2"),
        ] {
            ops.push(Op::AddMos {
                story: story.clone(),
                after: None,
                xml: xml(mos_id, obj),
                kind: String::new(),
            });
        }
        app.hub.apply(&me, &rd.id, ops).unwrap();
        let validate = |id: &String| Op::PatchStory {
            id: id.clone(),
            fields: crate::model::StoryFields {
                status: Some("ok".into()),
                ..Default::default()
            },
        };
        app.hub
            .apply(&me, &rd.id, ids.iter().map(validate).collect())
            .unwrap();
        let p = send_preview(&app, &app.hub.doc(&rd.id).unwrap(), None);
        assert_eq!(p.waiting, 0);
        assert_eq!(p.targets.len(), 1);
        assert_eq!(p.left.len(), 1);
        app.hub
            .apply(
                &me,
                &rd.id,
                vec![Op::SendRoom {
                    room: None,
                    gfx_pages: None,
                }],
            )
            .unwrap();
        until("roCreate", || {
            log.lock().unwrap().iter().any(|m| m.contains("<roCreate>"))
        })
        .await;
        let sent = log
            .lock()
            .unwrap()
            .iter()
            .find(|m| m.contains("<roCreate>"))
            .cloned()
            .unwrap();
        let shown: Vec<String> = p.targets[0].items.iter().map(|i| i.block.clone()).collect();
        assert_eq!(item_ids(&sent), shown);
        assert_eq!(shown.len(), 2);
    }
}
