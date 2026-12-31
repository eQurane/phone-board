//! Small, optional images from the Discord CDN. No OAuth headers, arbitrary URLs,
//! on-disk files or remote WebView resources.
use super::{Call, Status, Worker};
use crate::discord_panel::{contains, Part};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Client};
use serde_json::Value;
use std::{collections::HashMap, time::Duration};

const MAX_IMAGE: usize = 2048;

pub(super) fn hash(user: &Value) -> Option<String> {
    let avatar = user["avatar"].as_str()?;
    let hex = avatar.strip_prefix("a_").unwrap_or(avatar);
    (hex.len() == 32 && hex.bytes().all(|c| c.is_ascii_hexdigit())).then(|| avatar.into())
}

#[derive(Default)]
pub(super) struct Cache(HashMap<String, Option<String>>);

impl Cache {
    pub(super) fn clear(&mut self) {
        self.0.clear();
    }

    pub(super) fn attach(&self, call: &Call, state: &mut Value) {
        let find = |id: &str, hash: Option<&str>| self.0.get(&format!("{id}/{}", hash?))?.as_ref();
        if let Some(id) = &call.identity.id {
            if let Some(image) = find(id, call.identity.avatar.as_deref()) {
                state["avatar"] = Value::String(image.clone());
            }
        }
        if let Some(members) = state["members"].as_array_mut() {
            for (json, member) in members.iter_mut().zip(&call.members) {
                if let Some(image) = find(member.id(), member.avatar.as_deref()) {
                    json["avatar"] = Value::String(image.clone());
                }
            }
        }
    }

    fn next(&mut self, call: &Call, profile: bool, members: bool) -> Option<String> {
        let mut keys = Vec::new();
        if profile {
            if let (Some(id), Some(hash)) = (&call.identity.id, &call.identity.avatar) {
                keys.push(format!("{id}/{hash}"));
            }
        }
        if members {
            keys.extend(
                call.members
                    .iter()
                    .filter_map(|m| Some(format!("{}/{}", m.id(), m.avatar.as_ref()?))),
            );
        }
        self.0.retain(|key, _| keys.contains(key));
        keys.into_iter().find(|k| !self.0.contains_key(k))
    }
}

async fn download(client: &Client, key: &str) -> Option<String> {
    let url = format!("https://cdn.discordapp.com/avatars/{key}.webp?size=64");
    let mut response = client.get(url).send().await.ok()?.error_for_status().ok()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > MAX_IMAGE {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12)? != b"WEBP" {
        return None;
    }
    Some(format!("data:image/webp;base64,{}", STANDARD.encode(bytes)))
}

impl Worker<'_> {
    pub(super) async fn load_avatars(&self) {
        let mut client = None;
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let key = {
                let Ok(mut data) = self.data().await else {
                    return;
                };
                match data.discord.snapshot.status {
                    Status::Disabled | Status::Denied | Status::Error => return,
                    Status::Connected if data.active() => {}
                    _ => continue,
                }
                let wanted = |part| {
                    data.panel_layout().all_cards().any(|c| {
                        contains(c, part)
                            && (data
                                .last_editor
                                .is_some_and(|t| t.elapsed() < Duration::from_secs(4))
                                || data
                                    .viewport
                                    .as_ref()
                                    .is_some_and(|v| v.visible && v.cards.contains(&c.id)))
                    })
                };
                let profile = wanted(Part::Profile);
                let members = wanted(Part::Members);
                if !profile && !members {
                    continue;
                }
                let discord = &mut data.discord;
                discord
                    .avatars
                    .next(&discord.snapshot.voice.call, profile, members)
            };
            let Some(key) = key else { continue };
            let http = client.get_or_insert_with(|| {
                Client::builder()
                    .https_only(true)
                    .redirect(Policy::none())
                    .timeout(Duration::from_secs(4))
                    .build()
                    .ok()
            });
            let Some(http) = http else { return };
            let image = download(http, &key).await;
            let Ok(mut data) = self.data().await else {
                return;
            };
            if data.discord.snapshot.status == Status::Connected {
                data.discord.avatars.0.insert(key, image);
            }
        }
    }
}

#[test]
fn accepts_only_discord_avatar_hashes() {
    use serde_json::json;
    for valid in [
        "a_0123456789abcdef0123456789abcdef",
        "0123456789abcdef0123456789abcdef",
    ] {
        assert_eq!(hash(&json!({"avatar":valid})).as_deref(), Some(valid));
    }
    for bad in [
        "../other",
        "https://example.org",
        "a_",
        "0123456789abcdef0123456789abcde/",
    ] {
        assert_eq!(hash(&json!({"avatar":bad})), None);
    }
}
