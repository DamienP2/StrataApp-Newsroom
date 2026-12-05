//! Newsroom, rédaction MOS (NCS) : elle envoie ses conducteurs aux appareils MOS (`roCreate`,
//! `roReplace`, `roDelete` sur leur port haut), leur demande leurs objets (`mosReqAll` sur leur
//! port bas) et écoute ce qu'ils lui disent (l'état des éléments `roElementStat`, les objets
//! `mosObj` / `mosListAll`, `heartbeat`) sur ses propres ports.
//!
//! Le premier appareil est le Core (son service MOS, `GET /api/mos/device`) : ce qu'il reçoit,
//! les plugins Strata le jouent (Graphics…). Les autres (serveurs vidéo, MAM, prompteur) sont
//! dans les réglages. Seuls les conducteurs marqués « MOS » partent, sans les pauses ni les sujets
//! hors minutage ; à chaque appareil, ses seuls éléments.
pub mod proto;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    hash::{Hash, Hasher},
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    task::JoinHandle,
};

use crate::{model::Doc, App, Settings};
use proto::{esc, hms, text, Encoding, MosObj};

/// Un message au plus (une liste d'objets de MAM peut être longue).
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
/// La réponse d'un appareil.
const ANSWER: Duration = Duration::from_secs(5);
/// Les objets d'un appareil sont redemandés.
const OBJECTS_EVERY: Duration = Duration::from_secs(300);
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
    /// Les plugins du Core vus depuis une adresse (`at`), gardés un instant.
    plugins: HashMap<String, (Instant, Vec<CorePlugin>)>,
}

pub struct Mos {
    state: Mutex<State>,
    settings: watch::Sender<u64>,
}

impl Default for Mos {
    fn default() -> Self {
        Mos {
            state: Mutex::default(),
            settings: watch::Sender::new(0),
        }
    }
}

impl Mos {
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
        if let Some((t, p)) = self.state.lock().unwrap().plugins.get(at) {
            if t.elapsed() < Duration::from_secs(30) {
                return p.clone();
            }
        }
        let got = fetch_core(core_url, Some(at)).map(|c| c.plugins);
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
            None => st
                .core
                .as_ref()
                .map(|c| c.plugins.clone())
                .unwrap_or_default(),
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

/// Les appareils à qui parler : le Core (son MOS en marche), puis ceux des réglages.
fn targets(set: &Settings, core: Option<&CoreDevice>) -> Vec<Target> {
    let mut out = Vec::new();
    if let Some(c) = core.filter(|c| c.enabled && !c.mos_id.is_empty()) {
        out.push(Target {
            name: "Core".into(),
            mos_id: c.mos_id.clone(),
            host: "127.0.0.1".into(),
            lower: c.lower_port,
            upper: c.upper_port,
            core: true,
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

/// `roCreate` / `roReplace` / `roList` d'un conducteur pour un appareil : ses sujets à l'antenne
/// et, dans chacun, les éléments de cet appareil.
pub fn ro_body(tag: &str, d: &Doc, mos_id: &str) -> String {
    let r = &d.rundown;
    let mut out = format!(
        "<{tag}><roID>{}</roID><roSlug>{}</roSlug><roEdStart>{}T{}</roEdStart><roEdDur>{}</roEdDur>",
        esc(&r.id),
        esc(&format!("{} {}", r.name, r.day)),
        esc(&r.day),
        hms(r.start),
        hms(r.end.saturating_sub(r.start))
    );
    for s in d.ordered().into_iter().filter(|s| s.timed()) {
        out.push_str(&format!(
            "<story><storyID>{}</storyID><storySlug>{}</storySlug>",
            esc(&s.id),
            esc(&s.slug)
        ));
        for b in &s.blocks {
            if let Some(m) = b.mos.as_ref().filter(|m| m.mos_id == mos_id) {
                out.push_str(&proto::item_xml(&b.id, m));
            }
        }
        out.push_str("</story>");
    }
    out.push_str(&format!("</{tag}>"));
    out
}

fn hash(s: &str) -> u64 {
    let mut h = DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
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
    // Ce que l'appareil a reçu de nous : conducteur → empreinte.
    let mut sent: HashMap<String, u64> = HashMap::new();
    let mut changed = app.hub.changed.subscribe();
    let mut objects_at: Option<Instant> = None;
    let mut beat_at = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    loop {
        if objects_at.is_none_or(|t| t.elapsed() > OBJECTS_EVERY) {
            objects_at = Some(Instant::now());
            ask_objects(&app, &mut link).await;
        } else if beat_at.elapsed() > HEARTBEAT_EVERY {
            beat_at = Instant::now();
            let r = link.request(Port::Lower, &proto::heartbeat()).await;
            seen(&app, &t, r.as_ref().err().cloned());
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

/// `mosReqAll` : l'appareil répond la liste (le Core) ou l'envoie ensuite à notre port bas.
async fn ask_objects(app: &App, link: &mut Link) {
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
                    app.mos.set_objects(&link.t.mos_id, objs);
                }
            }
        }
        Err(e) => tracing::debug!("MOS {}: objects: {e}", link.t.name),
    }
    seen(app, &link.t, r.err());
}

/// Envoie à l'appareil les conducteurs qui ont changé, retire ceux qui ne partent plus.
async fn sync(app: &App, link: &mut Link, sent: &mut HashMap<String, u64>) {
    let docs = app.hub.mos_docs();
    let mos_id = link.t.mos_id.clone();
    let mut error = None;
    let mut talked = false;
    let mut unreachable = false;
    for d in &docs {
        let h = hash(&ro_body("ro", d, &mos_id));
        if sent.get(&d.rundown.id) == Some(&h) {
            continue;
        }
        let first = !sent.contains_key(&d.rundown.id);
        let mut ok = false;
        for tag in if first {
            &["roCreate", "roReplace"][..]
        } else {
            &["roReplace", "roCreate"][..]
        } {
            talked = true;
            match link.request(Port::Upper, &ro_body(tag, d, &mos_id)).await {
                Ok(reply) => {
                    let st = ro_status(&reply);
                    if st.eq_ignore_ascii_case("OK") {
                        ok = true;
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
        if ok {
            tracing::info!("MOS {}: running order {} sent", link.t.name, d.rundown.name);
            sent.insert(d.rundown.id.clone(), h);
        }
        if unreachable {
            break;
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
                app.hub.mos_status(&ro_id, &story, &item, &status)
            };
            proto::ro_ack(&ro_id, r.as_ref().map_or_else(|e| e.as_str(), |_| "OK"))
        }
        "roReq" => match app
            .hub
            .mos_docs()
            .into_iter()
            .find(|d| d.rundown.id == ro_id)
        {
            Some(d) => ro_body("roList", &d, &mos_id),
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

    /// Un faux appareil MOS : il garde ce qu'il reçoit et répond comme un vrai.
    async fn fake_device(log: Arc<Mutex<Vec<String>>>) -> (u16, u16) {
        let mut ports = Vec::new();
        for _ in 0..2 {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            ports.push(l.local_addr().unwrap().port());
            let log = log.clone();
            tokio::spawn(async move {
                loop {
                    let Ok((mut c, _)) = l.accept().await else {
                        return;
                    };
                    let log = log.clone();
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
                name: "Fake".into(),
                mos_id: "fake.mos".into(),
                host: "127.0.0.1".into(),
                lower_port: lower,
                upper_port: upper,
                enabled: true,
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
            wires: crate::wires::Wires::memory(),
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
                    name: "JT 13H".into(),
                    day: "2026-12-05".into(),
                    start: 46800,
                    end: 48600,
                    from: None,
                    template: false,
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
                    slug: "GRÈVE".into(),
                    kind: String::new(),
                    presenter: String::new(),
                    plan: 60,
                    text: "Bonjour".into(),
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
                    },
                    Op::AddMos {
                        story: story.clone(),
                        after: None,
                        xml: other,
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
                    name: None,
                    day: None,
                    start: None,
                    end: None,
                    mos: Some(true),
                    presenter: None,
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
        // Un changement : roReplace ; plus « MOS » : roDelete.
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
        until("roReplace", || {
            log.lock()
                .unwrap()
                .iter()
                .any(|m| m.contains("<roReplace>") && m.contains("GRÈVE SNCF"))
        })
        .await;
        app.hub
            .apply(
                &me,
                &rd.id,
                vec![Op::PatchRundown {
                    name: None,
                    day: None,
                    start: None,
                    end: None,
                    mos: Some(false),
                    presenter: None,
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
}
