use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::hash_map::RandomState,
    hash::BuildHasher,
    marker::PhantomData,
    ptr::null,
    rc::Rc,
    sync::mpsc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use windows::{
    core::{IUnknown, Interface, RuntimeType, PWSTR},
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as SessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackControls as PlaybackControls,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
        GlobalSystemMediaTransportControlsSessionTimelineProperties as TimelineProperties,
    },
    Win32::{
        Foundation::CloseHandle,
        Media::Audio::{
            eMultimedia, eRender, AudioSessionStateExpired, Endpoints::IAudioEndpointVolume,
            IAudioSessionControl2, IAudioSessionEnumerator, IAudioSessionManager2, IMMDevice,
            IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
        },
        System::{
            Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL},
            Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
        },
    },
};
use windows_future::IAsyncOperation;

const ASYNC_TIMEOUT: Duration = Duration::from_millis(400);
const TICKS_PER_MS: i64 = 10_000;
const UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
const PLAYER_ACTIONS: [&str; 5] = ["play", "pause", "previous", "next", "seek"];
const MAX_MIXER_APPS: usize = 48;

// COM must be initialized and uninitialized on the same worker thread.
struct Apartment(PhantomData<Rc<()>>);

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

#[derive(Default)]
pub struct Sources {
    pub player: bool,
    pub mixer: bool,
    pub cover: bool,
}

pub struct Media {
    manager: Option<SessionManager>,
    session: Option<(IUnknown, String)>,
    endpoint: Option<(String, String)>,
    nonce: u64,
    generation: u64,
    _apartment: Option<Apartment>,
}

impl Media {
    pub fn new() -> Self {
        let apartment = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }
            .ok()
            .map(|_| Apartment(PhantomData));
        Self {
            manager: None,
            session: None,
            endpoint: None,
            nonce: RandomState::new().hash_one(()),
            generation: 0,
            _apartment: apartment,
        }
    }

    pub fn snapshot(&mut self, sources: Sources) -> Value {
        let player = sources
            .player
            .then(|| self.player_snapshot(sources.cover))
            .flatten();
        let mixer = sources.mixer.then(|| self.mixer_snapshot()).flatten();
        json!({"player": player, "mixer": mixer})
    }

    pub fn execute(&mut self, action: &str, target: &str, value: Option<u64>) -> bool {
        if PLAYER_ACTIONS.contains(&action) {
            self.execute_player(action, target, value, false)
                .unwrap_or(false)
        } else {
            self.execute_mixer(action, target, value, None)
                .unwrap_or(false)
        }
    }

    pub fn execute_button(
        &mut self,
        action: &str,
        target: &str,
        step: u8,
        app: Option<&str>,
    ) -> bool {
        let (action, value) = match action {
            "mute" | "unmute" => ("mute", u64::from(action == "mute")),
            "volumeUp" | "volumeDown" => (action, u64::from(step)),
            _ => return false,
        };
        self.execute_mixer(action, target, Some(value), app)
            .unwrap_or(false)
    }

    fn next_id(&mut self, kind: &str) -> String {
        self.generation += 1;
        format!("{kind}-{:016x}-{:x}", self.nonce, self.generation)
    }

    fn current_session(&mut self) -> Option<(Session, String)> {
        self._apartment.as_ref()?;
        if self.manager.is_none() {
            self.manager = wait_for(SessionManager::RequestAsync().ok()?);
        }
        let session = self.manager.as_ref()?.GetCurrentSession();
        // A null current session arrives as an empty error with a successful HRESULT.
        if session.as_ref().is_err_and(|error| error.code().is_err()) {
            self.manager = None;
        }
        let Some((session, identity)) = session.ok().and_then(|session| {
            let identity = session.cast::<IUnknown>().ok()?;
            Some((session, identity))
        }) else {
            self.session = None;
            return None;
        };
        if let Some((current, id)) = &self.session {
            if current.as_raw() == identity.as_raw() {
                return Some((session, id.clone()));
            }
        }
        let id = self.next_id("player");
        self.session = Some((identity, id.clone()));
        Some((session, id))
    }

    fn player_snapshot(&mut self, cover: bool) -> Option<Value> {
        let (session, id) = self.current_session()?;
        let properties = session.TryGetMediaPropertiesAsync().ok().and_then(wait_for);
        let title = properties.as_ref().and_then(|info| info.Title().ok());
        let artist = properties.as_ref().and_then(|info| info.Artist().ok());
        let cover = if cover {
            properties
                .as_ref()
                .and_then(|info| read_cover(info.Thumbnail().ok()?))
        } else {
            None
        };
        let playback = session.GetPlaybackInfo().ok();
        let status = playback
            .as_ref()
            .and_then(|info| info.PlaybackStatus().ok());
        let playing = status == Some(PlaybackStatus::Playing);
        let rate = playback
            .as_ref()
            .and_then(|info| info.PlaybackRate().ok())
            .and_then(|rate| rate.Value().ok())
            .unwrap_or(1.0);
        let properties = session.GetTimelineProperties().ok();
        let timeline = properties.as_ref().and_then(Timeline::read);
        let controls = playback.and_then(|info| info.Controls().ok());
        let controls: Vec<_> = PLAYER_ACTIONS
            .into_iter()
            .filter(|action| {
                controls
                    .as_ref()
                    .is_some_and(|controls| supports(controls, action))
                    && (*action != "seek" || timeline.as_ref().is_some_and(Timeline::can_seek))
            })
            .collect();
        let position = timeline.as_ref().and_then(|timeline| {
            let properties = properties.as_ref()?;
            let mut position = properties.Position().ok()?.Duration;
            if playing {
                if let Ok(updated) = properties.LastUpdatedTime() {
                    position = advance_position(position, updated.UniversalTime, now_ticks(), rate);
                }
            }
            Some(timeline.position_ms(position))
        });
        Some(json!({
            "id": id,
            "title": title.map(|text| bounded_text(&text.to_string_lossy(), 256)).unwrap_or_default(),
            "artist": artist.map(|text| bounded_text(&text.to_string_lossy(), 256)).unwrap_or_default(),
            "playing": playing,
            "playbackKnown": status.is_some(),
            "cover": cover,
            "positionMs": position.unwrap_or(0),
            "durationMs": timeline.as_ref().map_or(0, Timeline::duration_ms),
            "controls": controls,
        }))
    }

    pub fn execute_player(
        &mut self,
        action: &str,
        target: &str,
        value: Option<u64>,
        toggle: bool,
    ) -> Option<bool> {
        if self.session.as_ref()?.1 != target {
            return None;
        }
        let (session, id) = self.current_session()?;
        let info = session.GetPlaybackInfo().ok()?;
        if toggle && (info.PlaybackStatus().ok()? == PlaybackStatus::Playing) != (action == "pause")
        {
            return None;
        }
        if id != target || !supports(&info.Controls().ok()?, action) {
            return None;
        }
        let operation = match action {
            "play" => session.TryPlayAsync(),
            "pause" => session.TryPauseAsync(),
            "previous" => session.TrySkipPreviousAsync(),
            "next" => session.TrySkipNextAsync(),
            "seek" => {
                let timeline = Timeline::read(&session.GetTimelineProperties().ok()?)?;
                session.TryChangePlaybackPositionAsync(timeline.seek_position(value?)?)
            }
            _ => return None,
        };
        wait_for(operation.ok()?)
    }

    fn current_endpoint(&mut self) -> Option<(IMMDevice, String)> {
        self._apartment.as_ref()?;
        let endpoint = default_output().and_then(|device| {
            let id = unsafe { task_string(device.GetId().ok()?) }?;
            Some((device, id))
        });
        let Some((device, identity)) = endpoint else {
            self.endpoint = None;
            return None;
        };
        if let Some((current, id)) = &self.endpoint {
            if *current == identity {
                return Some((device, id.clone()));
            }
        }
        let id = self.next_id("master");
        self.endpoint = Some((identity, id.clone()));
        Some((device, id))
    }

    fn mixer_snapshot(&mut self) -> Option<Value> {
        let (device, master_id) = self.current_endpoint()?;
        let master: IAudioEndpointVolume = unsafe { device.Activate(CLSCTX_ALL, None).ok()? };
        let master = json!({
            "id": master_id,
            "label": "Общая громкость",
            "volume": volume_percent(unsafe { master.GetMasterVolumeLevelScalar().ok()? }),
            "muted": unsafe { master.GetMute().ok()?.as_bool() },
        });
        let mut apps = Vec::new();
        let mut counts = std::collections::HashMap::new();
        if let Some(sessions) = audio_sessions(&device) {
            let count = unsafe { sessions.GetCount().unwrap_or_default() };
            for index in 0..count {
                if let Some((id, session, volume)) = audio_session(&sessions, index, &master_id) {
                    let label = audio_session_label(&session);
                    *counts.entry(label.to_lowercase()).or_insert(0) += 1;
                    if let Some((percent, muted)) = session_volume(&volume) {
                        apps.push((label, id, percent, muted));
                    }
                }
            }
        }
        apps.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let apps: Vec<_> = apps.into_iter().take(MAX_MIXER_APPS).map(|(label, id, volume, muted)| {
            json!({"id": id, "label": label, "volume": volume, "muted": muted, "ambiguous":counts[&label.to_lowercase()]>1})
        }).collect();
        Some(json!({"master": master, "apps": apps}))
    }

    fn execute_mixer(
        &mut self,
        action: &str,
        target: &str,
        value: Option<u64>,
        app: Option<&str>,
    ) -> Option<bool> {
        let value = value?;
        let (device, master_id) = self.current_endpoint()?;
        if target == master_id && app.is_none() {
            let master: IAudioEndpointVolume = unsafe { device.Activate(CLSCTX_ALL, None).ok()? };
            let change = MixerChange::from_current(action, value, || unsafe {
                master.GetMasterVolumeLevelScalar().ok().map(volume_percent)
            })?;
            return Some(
                unsafe {
                    match change {
                        MixerChange::Volume(level) => {
                            master.SetMasterVolumeLevelScalar(level, null())
                        }
                        MixerChange::Mute(muted) => master.SetMute(muted, null()),
                    }
                }
                .is_ok(),
            );
        }
        let sessions = audio_sessions(&device)?;
        let count = unsafe { sessions.GetCount().ok()? };
        let mut selected = None;
        // Enumerate again just before writing. The snapshot may be stale or truncated.
        let name = app.map(str::to_lowercase);
        for index in 0..count {
            let Some((id, session, volume)) = audio_session(&sessions, index, &master_id) else {
                continue;
            };
            if let Some(name) = &name {
                if audio_session_label(&session).to_lowercase() != *name {
                    continue;
                }
                if id != target {
                    return None;
                }
            }
            if id == target {
                selected = Some(volume);
                if name.is_none() {
                    break;
                }
            }
        }
        let volume = selected?;
        let change =
            MixerChange::from_current(action, value, || session_volume(&volume).map(|v| v.0))?;
        Some(
            unsafe {
                match change {
                    MixerChange::Volume(level) => volume.SetMasterVolume(level, null()),
                    MixerChange::Mute(muted) => volume.SetMute(muted, null()),
                }
            }
            .is_ok(),
        )
    }
}

fn read_cover(
    reference: windows::Storage::Streams::IRandomAccessStreamReference,
) -> Option<String> {
    use base64::Engine;
    use windows::Storage::Streams::DataReader;
    let stream = wait_for(reference.OpenReadAsync().ok()?)?;
    // Leave room for JSON, base64 expansion and the mixer in the Android event.
    let size = stream.Size().ok()?;
    if !(1..=192 * 1024).contains(&size) {
        return None;
    }
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).ok()?).ok()?;
    if wait_for(reader.LoadAsync(size as u32).ok()?)? != size as u32 {
        return None;
    }
    let mut bytes = vec![0; size as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    let format = match bytes.as_slice() {
        [0xff, 0xd8, 0xff, ..] => "jpeg",
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => "png",
        [82, 73, 70, 70, _, _, _, _, 87, 69, 66, 80, ..] => "webp",
        _ => return None,
    };
    Some(format!(
        "data:image/{format};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

fn wait_for<T: RuntimeType + 'static>(operation: IAsyncOperation<T>) -> Option<T> {
    // Keep WinRT results, including non-Send cover streams, on the media thread.
    let (send, receive) = mpsc::sync_channel(1);
    operation
        .SetCompleted(&windows_future::AsyncOperationCompletedHandler::new(
            move |_, _| {
                let _ = send.send(());
                Ok(())
            },
        ))
        .ok()?;
    match receive.recv_timeout(ASYNC_TIMEOUT) {
        Ok(()) => operation.GetResults().ok(),
        Err(_) => {
            let _ = operation.Cancel();
            None
        }
    }
}

fn supports(controls: &PlaybackControls, action: &str) -> bool {
    match action {
        "play" => controls.IsPlayEnabled(),
        "pause" => controls.IsPauseEnabled(),
        "previous" => controls.IsPreviousEnabled(),
        "next" => controls.IsNextEnabled(),
        "seek" => controls.IsPlaybackPositionEnabled(),
        _ => return false,
    }
    .unwrap_or(false)
}

struct Timeline {
    start: i64,
    end: i64,
    min_seek: i64,
    max_seek: i64,
}

impl Timeline {
    fn read(properties: &TimelineProperties) -> Option<Self> {
        let start = properties.StartTime().ok()?.Duration;
        let end = properties.EndTime().ok()?.Duration.max(start);
        let min_seek = properties
            .MinSeekTime()
            .map_or(end, |time| time.Duration.max(start));
        let max_seek = properties
            .MaxSeekTime()
            .map_or(start, |time| time.Duration.min(end));
        Some(Self {
            start,
            end,
            min_seek,
            max_seek,
        })
    }

    fn duration_ms(&self) -> i64 {
        self.end.saturating_sub(self.start) / TICKS_PER_MS
    }

    fn position_ms(&self, position: i64) -> i64 {
        position
            .clamp(self.start, self.end)
            .saturating_sub(self.start)
            / TICKS_PER_MS
    }

    fn can_seek(&self) -> bool {
        self.min_seek < self.max_seek && self.duration_ms() > 0
    }

    fn seek_position(&self, position_ms: u64) -> Option<i64> {
        if !self.can_seek() || position_ms > self.duration_ms() as u64 {
            return None;
        }
        let ticks = i64::try_from(position_ms).ok()?.checked_mul(TICKS_PER_MS)?;
        let position = self.start.checked_add(ticks)?;
        (self.min_seek..=self.max_seek)
            .contains(&position)
            .then_some(position)
    }
}

fn now_ticks() -> i64 {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let ticks = i64::try_from(elapsed.as_nanos() / 100).unwrap_or(i64::MAX);
    ticks.saturating_add(UNIX_EPOCH_TICKS)
}

fn advance_position(position: i64, updated: i64, now: i64, rate: f64) -> i64 {
    if updated <= 0 || updated >= now || !rate.is_finite() {
        return position;
    }
    position.saturating_add(((now - updated) as f64 * rate) as i64)
}

fn default_output() -> Option<IMMDevice> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        enumerator
            .GetDefaultAudioEndpoint(eRender, eMultimedia)
            .ok()
    }
}

fn audio_sessions(device: &IMMDevice) -> Option<IAudioSessionEnumerator> {
    unsafe {
        let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).ok()?;
        manager.GetSessionEnumerator().ok()
    }
}

fn audio_session(
    sessions: &IAudioSessionEnumerator,
    index: i32,
    master_id: &str,
) -> Option<(String, IAudioSessionControl2, ISimpleAudioVolume)> {
    unsafe {
        let session: IAudioSessionControl2 = sessions.GetSession(index).ok()?.cast().ok()?;
        if session.GetState().ok()? == AudioSessionStateExpired {
            return None;
        }
        let instance_id = task_string(session.GetSessionInstanceIdentifier().ok()?)?;
        let id = audio_session_id(master_id, &instance_id);
        let volume = session.cast().ok()?;
        Some((id, session, volume))
    }
}

fn audio_session_id(master_id: &str, instance_id: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(master_id);
    hash.update([0]);
    hash.update(instance_id);
    format!("session-{}", hex::encode(hash.finalize()))
}

fn audio_session_label(session: &IAudioSessionControl2) -> String {
    unsafe {
        if session.IsSystemSoundsSession().0 == 0 {
            return "Системные звуки".into();
        }
        session
            .GetProcessId()
            .ok()
            .and_then(process_label)
            .unwrap_or_else(|| "Приложение".into())
    }
}

fn process_label(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut path = vec![0; 32_768];
        let mut len = path.len() as u32;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        result.ok()?;
        let path = String::from_utf16_lossy(&path[..len as usize]);
        let label = path.rsplit(['\\', '/']).next()?;
        (!label.is_empty()).then(|| bounded_text(label, 96))
    }
}

fn bounded_text(text: &str, max_chars: usize) -> String {
    text.chars()
        .filter(|character| !character.is_control())
        .take(max_chars)
        .collect()
}

// Core Audio returns these strings in memory owned by the caller.
unsafe fn task_string(value: PWSTR) -> Option<String> {
    if value.is_null() {
        return None;
    }
    let result = value.to_string().ok();
    CoTaskMemFree(Some(value.0.cast()));
    result.filter(|value| !value.is_empty())
}

fn session_volume(volume: &ISimpleAudioVolume) -> Option<(u8, bool)> {
    unsafe {
        Some((
            volume_percent(volume.GetMasterVolume().ok()?),
            volume.GetMute().ok()?.as_bool(),
        ))
    }
}

fn volume_percent(volume: f32) -> u8 {
    (volume.clamp(0.0, 1.0) * 100.0).round() as u8
}

enum MixerChange {
    Volume(f32),
    Mute(bool),
}

impl MixerChange {
    fn from_current(
        action: &str,
        value: u64,
        current: impl FnOnce() -> Option<u8>,
    ) -> Option<Self> {
        if matches!(action, "volumeUp" | "volumeDown") && (1..=100).contains(&value) {
            let level = u64::from(current()?);
            let next = if action == "volumeUp" {
                (level + value).min(100)
            } else {
                level.saturating_sub(value)
            };
            return Self::parse("volume", next);
        }
        Self::parse(action, value)
    }
    fn parse(action: &str, value: u64) -> Option<Self> {
        match (action, value) {
            ("volume", 0..=100) => Some(Self::Volume(value as f32 / 100.0)),
            ("mute", 0..=1) => Some(Self::Mute(value == 1)),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::{
        Media::Audio::{
            IAudioClient, IAudioSessionControl, AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_NOPERSIST,
        },
        System::Com::CoCreateGuid,
    };

    #[test]
    #[ignore = "requires a Windows default audio render endpoint"]
    fn mixer_controls_an_isolated_ephemeral_session() {
        let mut media = Media::new();
        let (device, master_id) = media.current_endpoint().expect("default audio endpoint");
        // Initialize a unique nonpersistent session without starting its stream.
        let (instance_id, volume, _client) = unsafe {
            let client: IAudioClient = device.Activate(CLSCTX_ALL, None).unwrap();
            let guid = CoCreateGuid().unwrap();
            let format = client.GetMixFormat().unwrap();
            let result = client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_NOPERSIST,
                0,
                0,
                format,
                Some(&guid),
            );
            CoTaskMemFree(Some(format.cast()));
            result.unwrap();
            let control: IAudioSessionControl = client.GetService().unwrap();
            let control: IAudioSessionControl2 = control.cast().unwrap();
            let instance = task_string(control.GetSessionInstanceIdentifier().unwrap()).unwrap();
            let volume: ISimpleAudioVolume = client.GetService().unwrap();
            (instance, volume, client)
        };
        let id = audio_session_id(&master_id, &instance_id);
        let snapshot = media.snapshot(Sources {
            mixer: true,
            ..Default::default()
        });
        assert!(snapshot["mixer"]["apps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|app| app["id"] == id));
        assert!(media.execute("volume", &id, Some(37)));
        assert!(media.execute("mute", &id, Some(1)));
        assert_eq!(session_volume(&volume), Some((37, true)));
        assert!(media.execute("mute", &id, Some(0)));
        assert_eq!(session_volume(&volume), Some((37, false)));
        let exe = process_label(std::process::id()).unwrap();
        if std::env::var_os("PHONEBOARD_TEST_LIVE_AUDIO").is_some() {
            let acceptance =
                std::env::var("PHONEBOARD_TEST_LIVE_AUDIO").as_deref() == Ok("acceptance");
            let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap();
            let result = std::process::Command::new("node")
                .current_dir(root)
                .env("PHONEBOARD_TEST_MIXER", &exe)
                .arg("tests/smoke.mjs")
                .args(if acceptance {
                    &["--acceptance"][..]
                } else {
                    &["--live", "--audio"][..]
                })
                .status()
                .unwrap();
            assert!(result.success());
            assert_eq!(
                session_volume(&volume),
                Some((if acceptance { 47 } else { 42 }, false))
            );
            assert!(media.execute("volume", &id, Some(37)));
        }
        assert!(!media.execute_button("mute", &id, 5, Some("unrelated.exe")));
        assert_eq!(session_volume(&volume), Some((37, false)));
        assert!(media.execute_button("mute", &id, 5, Some(&exe)));
        assert!(media.execute_button("unmute", &id, 5, Some(&exe)));
        for (action, step, expected) in [
            ("volumeUp", 1, 38),
            ("volumeDown", 5, 33),
            ("volumeUp", 100, 100),
            ("volumeUp", 5, 100),
            ("volumeDown", 100, 0),
            ("volumeDown", 1, 0),
        ] {
            assert!(media.execute_button(action, &id, step, Some(&exe)));
            assert_eq!(session_volume(&volume), Some((expected, false)));
        }
        assert!(!media.execute_button("volumeUp", "gone", 5, Some(&exe)));
        assert_eq!(session_volume(&volume), Some((0, false)));
    }

    #[test]
    fn relative_volume_uses_current_level_and_caps_both_ends() {
        for (action, step, level, expected) in [
            ("volumeUp", 1, 0, 0.01),
            ("volumeDown", 5, 34, 0.29),
            ("volumeUp", 100, 80, 1.0),
            ("volumeDown", 100, 80, 0.0),
        ] {
            assert!(
                matches!(MixerChange::from_current(action,step,||Some(level)),Some(MixerChange::Volume(v)) if v == expected)
            );
        }
        assert!(MixerChange::from_current("volumeUp", 5, || None).is_none());
    }

    #[test]
    fn timeline_is_relative_to_start_and_seek_checks_the_native_range() {
        let timeline = Timeline {
            start: 20_000,
            end: 120_000,
            min_seek: 30_000,
            max_seek: 100_000,
        };
        assert_eq!(timeline.duration_ms(), 10);
        assert_eq!(timeline.position_ms(45_000), 2);
        assert_eq!(timeline.position_ms(150_000), 10);
        assert_eq!(timeline.seek_position(1), Some(30_000));
        assert_eq!(timeline.seek_position(8), Some(100_000));
        assert_eq!(timeline.seek_position(0), None);
        assert_eq!(timeline.seek_position(9), None);
        assert_eq!(timeline.seek_position(u64::MAX), None);
    }

    #[test]
    fn playback_position_uses_the_last_update_and_rate() {
        assert_eq!(advance_position(40_000, 10_000, 20_000, 1.5), 55_000);
        assert_eq!(advance_position(40_000, 0, 20_000, 1.0), 40_000);
        assert_eq!(advance_position(40_000, 20_000, 10_000, 1.0), 40_000);
    }

    #[test]
    fn session_ids_are_opaque_and_scoped_to_each_endpoint_generation() {
        let instance = r"C:\path\app.exe%!b{session}";
        let id = audio_session_id("master-1", instance);
        assert_eq!(id, audio_session_id("master-1", instance));
        assert_ne!(id, audio_session_id("master-2", instance));
        assert_ne!(id, audio_session_id("master-1", "other"));
        assert!(id.len() <= 80 && id.bytes().all(|byte| byte.is_ascii_graphic()));
        assert!(!id.contains("app.exe"));
    }

    #[test]
    fn mixer_units_enforce_command_bounds_and_round_reported_volume() {
        assert!(
            matches!(MixerChange::parse("volume", 75), Some(MixerChange::Volume(level)) if level == 0.75)
        );
        assert!(matches!(
            MixerChange::parse("mute", 0),
            Some(MixerChange::Mute(false))
        ));
        assert!(matches!(
            MixerChange::parse("mute", 1),
            Some(MixerChange::Mute(true))
        ));
        assert!(MixerChange::parse("volume", 101).is_none());
        assert!(MixerChange::parse("mute", 2).is_none());
        assert_eq!(volume_percent(0.754), 75);
        assert_eq!(volume_percent(0.756), 76);
    }
}
