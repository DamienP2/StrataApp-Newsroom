//! Le protocole MOS 2.8.5 côté rédaction : le codage des messages (UCS-2 / UTF-16, UTF-8), leur
//! découpage, la lecture du XML et les messages qu'on écrit. Repris du Core (son service MOS),
//! dans l'autre sens : ici on est la rédaction (NCS).
use serde::{Deserialize, Serialize};

// ---------- Le codage, le découpage ----------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Encoding {
    Utf16Be,
    Utf16Le,
    Utf8,
}

pub fn detect(bytes: &[u8]) -> Option<Encoding> {
    match bytes {
        [0xfe, 0xff, ..] | [0, b'<', ..] => Some(Encoding::Utf16Be),
        [0xff, 0xfe, ..] | [b'<', 0, ..] => Some(Encoding::Utf16Le),
        [b'<', _, ..] | [0xef, 0xbb, ..] => Some(Encoding::Utf8),
        _ if bytes.len() < 2 => None,
        _ => Some(Encoding::Utf8),
    }
}

pub fn encode(s: &str, enc: Encoding) -> Vec<u8> {
    match enc {
        Encoding::Utf8 => s.as_bytes().to_vec(),
        Encoding::Utf16Be => s.encode_utf16().flat_map(|u| u.to_be_bytes()).collect(),
        Encoding::Utf16Le => s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect(),
    }
}

/// Sort de `buf` les messages `<mos>…</mos>` complets.
pub fn take_messages(buf: &mut Vec<u8>, enc: Encoding) -> Vec<String> {
    let end = encode("</mos>", enc);
    let mut out = Vec::new();
    loop {
        // UTF-16 : seulement sur des unités entières.
        let pos = buf
            .windows(end.len())
            .enumerate()
            .find(|(i, w)| *w == end.as_slice() && (enc == Encoding::Utf8 || i % 2 == 0))
            .map(|(i, _)| i);
        let Some(i) = pos else { break };
        let chunk: Vec<u8> = buf.drain(..i + end.len()).collect();
        let text = match enc {
            Encoding::Utf8 => String::from_utf8_lossy(&chunk).into_owned(),
            Encoding::Utf16Be | Encoding::Utf16Le => {
                let units: Vec<u16> = chunk
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|&b| {
                        if enc == Encoding::Utf16Be {
                            u16::from_be_bytes(b)
                        } else {
                            u16::from_le_bytes(b)
                        }
                    })
                    .collect();
                String::from_utf16_lossy(&units)
            }
        };
        let text = text.trim_start_matches('\u{feff}');
        if let Some(start) = text.find("<mos>").or_else(|| text.find("<mos ")) {
            out.push(text[start..].to_string());
        }
    }
    out
}

// ---------- Le XML ----------

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn child<'a, 'i>(n: roxmltree::Node<'a, 'i>, name: &str) -> Option<roxmltree::Node<'a, 'i>> {
    n.children().find(|c| c.has_tag_name(name))
}

/// Le texte d'un enfant (et de ses enfants), sans les espaces autour.
pub fn text(n: roxmltree::Node, name: &str) -> String {
    child(n, name)
        .map(|c| {
            c.descendants()
                .filter(|d| d.is_text())
                .filter_map(|d| d.text())
                .collect::<String>()
                .trim()
                .to_string()
        })
        .unwrap_or_default()
}

/// Le XML intérieur d'un élément (entre ses deux balises ; « » pour `<e/>`).
pub fn inner<'i>(n: roxmltree::Node<'_, 'i>) -> &'i str {
    let input = n.document().input_text();
    let all = n.range();
    let from = n
        .attributes()
        .map(|a| a.range().end)
        .max()
        .unwrap_or(all.start)
        .max(all.start);
    let Some(gt) = input[from..all.end].find('>') else {
        return "";
    };
    let open = from + gt + 1;
    if input[..open].ends_with("/>") {
        return "";
    }
    let close = input[open..all.end].rfind("</").map_or(open, |i| open + i);
    &input[open..close]
}

/// Un contenu de `mosPayload` qui se lit comme du XML : tel quel ; sinon, en texte.
fn payload(p: &str) -> String {
    if roxmltree::Document::parse(&format!("<mosPayload>{p}</mosPayload>")).is_ok() {
        p.to_string()
    } else {
        esc(p)
    }
}

/// L'heure au format MOS (UTC) : `AAAA-MM-JJTHH:MM:SS`.
pub fn mos_time() -> String {
    let secs = crate::now_ms() / 1000;
    let (days, rem) = ((secs / 86400) as i64, secs % 86400);
    // Jours depuis 1970 → date (H. Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    )
}

/// `HH:MM:SS` d'une durée en secondes.
pub fn hms(s: u32) -> String {
    format!("{:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

// ---------- Les éléments ----------

/// Un bloc `mosExternalMetadata`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Metadata {
    pub scope: String,
    pub schema: String,
    /// Le XML intérieur de `mosPayload`.
    pub payload: String,
}

/// Un élément MOS d'un sujet (`<item>`) : ce qu'un appareil joue. Son `itemID` est l'identifiant
/// du morceau qui le porte.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MosItem {
    pub slug: String,
    /// L'appareil qui le joue.
    pub mos_id: String,
    pub obj_id: String,
    pub channel: String,
    #[serde(rename = "abstract")]
    pub abstract_: String,
    /// Sa durée en images, à `tb` images par seconde.
    pub dur: u64,
    pub tb: u32,
    pub metadata: Vec<Metadata>,
    /// Son état dit par l'appareil (`READY`, `PLAY`…).
    pub status: String,
    /// Un élément à fournir (sans appareil) : `VIDEO`, `CG`, `LIVE` ou `AUDIO`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kind: String,
    /// Ses points d'entrée et de durée choisis ici (`itemEdStart`, `itemEdDur`), à `tb` par
    /// seconde (0 : l'objet entier).
    #[serde(skip_serializing_if = "is_zero")]
    pub ed_start: u64,
    #[serde(skip_serializing_if = "is_zero")]
    pub ed_dur: u64,
    /// Ce qui se lit dans la page (MP4, avec le son) et son image : une adresse, ou un chemin
    /// chez le plugin Strata de l'objet.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub proxy: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub thumb: String,
    /// Un direct : la source du Core qui le porte (sa clé).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub source: String,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// `<objPaths>` : ce qui se lit (le premier `objProxyPath` qui n'est pas une image) et l'image.
pub fn paths(n: roxmltree::Node) -> (String, String) {
    let (mut proxy, mut thumb) = (String::new(), String::new());
    for p in n
        .children()
        .filter(|c| c.has_tag_name("objPaths"))
        .flat_map(|c| c.children())
        .filter(|c| c.has_tag_name("objProxyPath"))
    {
        let url = p.text().unwrap_or("").trim().to_string();
        let tech = p
            .attribute("techDescription")
            .unwrap_or("")
            .to_ascii_uppercase();
        let lower = url.to_ascii_lowercase();
        let picture = ["JPEG", "JPG", "PNG"].iter().any(|t| tech.contains(t))
            || [".jpg", ".jpeg", ".png"]
                .iter()
                .any(|e| lower.split('?').next().unwrap_or("").ends_with(e));
        if url.is_empty() || url.len() > 2000 {
            continue;
        }
        if picture {
            if thumb.is_empty() {
                thumb = url;
            }
        } else if proxy.is_empty() {
            proxy = url;
        }
    }
    (proxy, thumb)
}

fn paths_xml(proxy: &str, thumb: &str) -> String {
    let one = |p: &str, tech: &str| {
        if p.is_empty() {
            String::new()
        } else {
            format!(
                "<objProxyPath techDescription=\"{tech}\">{}</objProxyPath>",
                esc(p)
            )
        }
    };
    let inner = one(proxy, "MP4") + &one(thumb, "JPEG");
    if inner.is_empty() {
        inner
    } else {
        format!("<objPaths>{inner}</objPaths>")
    }
}

impl MosItem {
    /// Sa durée en secondes : celle choisie (entrée et sortie), sinon celle de l'objet.
    pub fn secs(&self) -> u32 {
        let d = if self.ed_dur > 0 {
            self.ed_dur
        } else {
            self.dur
        };
        (d / u64::from(self.tb.max(1))) as u32
    }
}

/// Lit un `<item>` (seul, ou dans `<mos><ncsItem>…`, comme un plugin HTML5 l'envoie).
pub fn parse_item(xml: &str) -> Result<MosItem, String> {
    let doc = roxmltree::Document::parse(xml.trim()).map_err(|e| format!("not MOS XML: {e}"))?;
    let item = doc
        .descendants()
        .find(|n| n.has_tag_name("item"))
        .ok_or("no <item> in this MOS XML")?;
    let (proxy, thumb) = paths(item);
    let it = MosItem {
        slug: text(item, "itemSlug"),
        mos_id: text(item, "mosID"),
        obj_id: text(item, "objID"),
        channel: text(item, "itemChannel"),
        abstract_: text(item, "mosAbstract"),
        dur: text(item, "objDur").parse().unwrap_or(0),
        tb: text(item, "objTB").parse().unwrap_or(25),
        metadata: item
            .children()
            .filter(|c| c.has_tag_name("mosExternalMetadata"))
            .map(|m| Metadata {
                scope: text(m, "mosScope"),
                schema: text(m, "mosSchema"),
                payload: child(m, "mosPayload")
                    .map(|p| inner(p).to_string())
                    .unwrap_or_default(),
            })
            .collect(),
        status: String::new(),
        kind: String::new(),
        ed_start: text(item, "itemEdStart").parse().unwrap_or(0),
        ed_dur: text(item, "itemEdDur").parse().unwrap_or(0),
        proxy,
        thumb,
        source: String::new(),
    };
    if it.mos_id.is_empty() || it.obj_id.is_empty() {
        return Err("a MOS item needs its mosID and objID".into());
    }
    Ok(it)
}

/// `<item>` d'un élément, avec son identifiant.
pub fn item_xml(id: &str, i: &MosItem) -> String {
    let mut out = format!(
        "<item><itemID>{}</itemID><itemSlug>{}</itemSlug><objID>{}</objID><mosID>{}</mosID>",
        esc(id),
        esc(&i.slug),
        esc(&i.obj_id),
        esc(&i.mos_id)
    );
    if !i.abstract_.is_empty() {
        out.push_str(&format!("<mosAbstract>{}</mosAbstract>", esc(&i.abstract_)));
    }
    out.push_str(&paths_xml(&i.proxy, &i.thumb));
    if !i.channel.is_empty() {
        out.push_str(&format!("<itemChannel>{}</itemChannel>", esc(&i.channel)));
    }
    if i.ed_dur > 0 {
        out.push_str(&format!(
            "<itemEdStart>{}</itemEdStart><itemEdDur>{}</itemEdDur>",
            i.ed_start, i.ed_dur
        ));
    }
    if i.dur > 0 {
        out.push_str(&format!(
            "<objDur>{}</objDur><objTB>{}</objTB>",
            i.dur,
            i.tb.max(1)
        ));
    }
    for m in &i.metadata {
        out.push_str(&format!(
            "<mosExternalMetadata><mosScope>{}</mosScope><mosSchema>{}</mosSchema><mosPayload>{}</mosPayload></mosExternalMetadata>",
            esc(if m.scope.is_empty() { "PLAYLIST" } else { &m.scope }),
            esc(&m.schema),
            payload(&m.payload)
        ));
    }
    out.push_str("</item>");
    out
}

/// Un message complet : l'enveloppe `<mos>` autour de `body`.
pub fn wrap(mos_id: &str, ncs_id: &str, message_id: u64, body: &str) -> String {
    format!(
        "<mos><mosID>{}</mosID><ncsID>{}</ncsID><messageID>{message_id}</messageID>{body}</mos>",
        esc(mos_id),
        esc(ncs_id)
    )
}

pub fn heartbeat() -> String {
    format!("<heartbeat><time>{}</time></heartbeat>", mos_time())
}

pub fn ro_ack(ro_id: &str, status: &str) -> String {
    format!(
        "<roAck><roID>{}</roID><roStatus>{}</roStatus></roAck>",
        esc(ro_id),
        esc(status)
    )
}

pub fn mos_ack(obj_id: &str, ok: bool, why: &str) -> String {
    format!(
        "<mosAck><objID>{}</objID><objRev>0</objRev><status>{}</status><statusDescription>{}</statusDescription></mosAck>",
        esc(obj_id),
        if ok { "ACK" } else { "NACK" },
        esc(why)
    )
}

/// listMachInfo de la rédaction.
pub fn list_mach_info() -> String {
    format!(
        "<listMachInfo><manufacturer>Strata</manufacturer><model>Strata Newsroom</model><hwRev></hwRev><swRev>{}</swRev><DOM></DOM><SN>newsroom</SN><ID>newsroom</ID><time>{}</time><mosRev>2.8.5</mosRev><supportedProfiles deviceType=\"NCS\"><mosProfile number=\"0\">YES</mosProfile><mosProfile number=\"1\">YES</mosProfile><mosProfile number=\"2\">YES</mosProfile></supportedProfiles></listMachInfo>",
        env!("CARGO_PKG_VERSION"),
        mos_time()
    )
}

/// Un objet d'un appareil (`<mosObj>`), tel qu'on le montre et le met dans un sujet.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MosObj {
    pub obj_id: String,
    pub slug: String,
    pub group: String,
    /// `STILL`, `AUDIO`, `VIDEO`.
    pub kind: String,
    pub dur: u64,
    pub tb: u32,
    pub description: String,
    pub metadata: Vec<Metadata>,
    /// Ce qui se lit dans la page, et son image.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub proxy: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub thumb: String,
    /// `false` : une place réservée, pas encore remplie (`objAir` NOT READY).
    pub ready: bool,
}

pub fn parse_obj(n: roxmltree::Node) -> MosObj {
    let (proxy, thumb) = paths(n);
    MosObj {
        proxy,
        thumb,
        ready: !text(n, "objAir").eq_ignore_ascii_case("NOT READY"),
        obj_id: text(n, "objID"),
        slug: text(n, "objSlug"),
        group: text(n, "objGroup"),
        kind: text(n, "objType"),
        dur: text(n, "objDur").parse().unwrap_or(0),
        tb: text(n, "objTB").parse().unwrap_or(25),
        description: text(n, "description"),
        metadata: n
            .children()
            .filter(|c| c.has_tag_name("mosExternalMetadata"))
            .map(|m| Metadata {
                scope: text(m, "mosScope"),
                schema: text(m, "mosSchema"),
                payload: child(m, "mosPayload")
                    .map(|p| inner(p).to_string())
                    .unwrap_or_default(),
            })
            .collect(),
    }
}

impl MosObj {
    /// L'élément qu'il devient dans un sujet.
    pub fn item(&self, mos_id: &str) -> MosItem {
        MosItem {
            slug: self.slug.clone(),
            mos_id: mos_id.to_string(),
            obj_id: self.obj_id.clone(),
            channel: String::new(),
            abstract_: self.description.clone(),
            dur: self.dur,
            tb: self.tb,
            metadata: self.metadata.clone(),
            proxy: self.proxy.clone(),
            thumb: self.thumb.clone(),
            ..MosItem::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NCS_ITEM: &str = r#"<mos><ncsItem><item><itemSlug>Lower third – Ada</itemSlug><objID>graphics:demo/lt</objID><mosID>strata.mos</mosID><mosAbstract>Lower third: Ada</mosAbstract><objDur>125</objDur><objTB>25</objTB><mosExternalMetadata><mosScope>PLAYLIST</mosScope><mosSchema>https://stratagraphics.io/mos/v1</mosSchema><mosPayload><strata project="demo" template="lt"><field key="name">Ada &amp; co</field></strata></mosPayload></mosExternalMetadata></item></ncsItem></mos>"#;

    #[test]
    fn a_video_with_its_paths_and_its_points() {
        let xml = r#"<mosObj><objID>livecut:p1</objID><objSlug>Grève</objSlug><objType>VIDEO</objType><objTB>25</objTB><objDur>2500</objDur><objAir>NOT READY</objAir><objPaths><objProxyPath techDescription="MP4">/api/clips/c1/download?inline=1</objProxyPath><objProxyPath techDescription="JPEG">/api/clips/c1/thumb.jpg</objProxyPath></objPaths></mosObj>"#;
        let doc = roxmltree::Document::parse(xml).unwrap();
        let o = parse_obj(doc.root_element());
        assert!(!o.ready);
        assert_eq!(
            (o.proxy.as_str(), o.thumb.as_str()),
            ("/api/clips/c1/download?inline=1", "/api/clips/c1/thumb.jpg")
        );
        let mut i = o.item("strata.mos");
        assert_eq!(i.secs(), 100);
        i.ed_start = 250;
        i.ed_dur = 1000;
        assert_eq!(i.secs(), 40);
        let x = item_xml("b1", &i);
        assert!(
            x.contains("<itemEdStart>250</itemEdStart><itemEdDur>1000</itemEdDur>"),
            "{x}"
        );
        let back = parse_item(&x).unwrap();
        assert_eq!(
            (
                back.ed_start,
                back.ed_dur,
                back.proxy.as_str(),
                back.thumb.as_str()
            ),
            (250, 1000, i.proxy.as_str(), i.thumb.as_str())
        );
    }

    #[test]
    fn an_item_from_a_plugin_and_back() {
        let i = parse_item(NCS_ITEM).unwrap();
        assert_eq!(
            (i.mos_id.as_str(), i.obj_id.as_str(), i.secs()),
            ("strata.mos", "graphics:demo/lt", 5)
        );
        assert_eq!(
            i.metadata[0].payload,
            r#"<strata project="demo" template="lt"><field key="name">Ada &amp; co</field></strata>"#
        );
        let x = item_xml("b1", &i);
        assert!(
            x.starts_with("<item><itemID>b1</itemID><itemSlug>Lower third – Ada</itemSlug>"),
            "{x}"
        );
        assert_eq!(parse_item(&x).unwrap(), i, "read back the same");
        assert!(
            parse_item("<item><itemSlug>x</itemSlug></item>").is_err(),
            "mosID and objID are needed"
        );
        assert!(parse_item("not xml").is_err());
    }

    #[test]
    fn utf16_messages_are_cut() {
        let m = wrap("strata.mos", "strata.newsroom", 3, &heartbeat());
        let mut buf = encode(&format!("{m}{m}<mos><mosID>"), Encoding::Utf16Be);
        assert_eq!(detect(&buf), Some(Encoding::Utf16Be));
        let got = take_messages(&mut buf, Encoding::Utf16Be);
        assert_eq!(got, vec![m.clone(), m]);
        assert!(!buf.is_empty(), "the rest waits");
    }

    #[test]
    fn mos_time_is_iso() {
        let t = mos_time();
        assert_eq!(t.len(), 19);
        assert!(t.starts_with("20") && t.as_bytes()[10] == b'T');
        assert_eq!(hms(3725), "01:02:05");
    }
}
