//! Now playing + controls through Windows' media controls (the same ones the volume flyout uses).
//! The music service runs as an Edge app window; Edge reports what it plays to Windows, Pixie reads it here.
use serde::Serialize;

#[derive(Serialize, Default, Clone)]
pub struct NowPlaying {
    pub found: bool,
    pub title: String,
    pub artist: String,
    pub playing: bool,
    pub position: f64, // seconds
    pub duration: f64, // seconds
    pub source: String,
}

#[cfg(windows)]
mod imp {
    use super::NowPlaying;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };

    /// Prefers a session of the picked music service, then any Edge session (the docked music window is Edge).
    fn pick() -> windows::core::Result<Option<Session>> {
        // created once: asking Windows for a new manager on every poll is the expensive part
        static MGR: std::sync::OnceLock<Manager> = std::sync::OnceLock::new();
        let mgr = match MGR.get() {
            Some(m) => m.clone(),
            None => {
                let m = Manager::RequestAsync()?.get()?;
                MGR.get_or_init(|| m).clone()
            }
        };
        let service = crate::outlook_win::music_app().0;
        let sessions = mgr.GetSessions()?;
        let mut edge = None;
        for s in sessions {
            let id = s.SourceAppUserModelId().map(|h| h.to_string().to_lowercase()).unwrap_or_default();
            if id.contains(service) {
                return Ok(Some(s));
            }
            if id.contains("msedge") && edge.is_none() {
                edge = Some(s);
            }
        }
        Ok(edge)
    }

    const TICKS: f64 = 10_000_000.0; // TimeSpan / DateTime units are 100 ns

    pub fn now() -> windows::core::Result<NowPlaying> {
        let Some(s) = pick()? else { return Ok(NowPlaying::default()) };
        let props = s.TryGetMediaPropertiesAsync()?.get()?;
        let playing = s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing;
        let tl = s.GetTimelineProperties()?;
        let mut position = tl.Position()?.Duration as f64 / TICKS;
        let duration = (tl.EndTime()?.Duration - tl.StartTime()?.Duration) as f64 / TICKS;
        // The reported position is from the last update; move it forward while playing.
        if playing {
            let updated = tl.LastUpdatedTime()?.UniversalTime as f64 / TICKS; // seconds since 1601
            let unix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0);
            let since = unix + 11_644_473_600.0 - updated;
            if (0.0..3600.0).contains(&since) {
                position += since;
            }
        }
        Ok(NowPlaying {
            found: true,
            title: props.Title()?.to_string(),
            artist: props.Artist()?.to_string(),
            playing,
            position: if duration > 0.0 { position.min(duration) } else { position },
            duration,
            source: s.SourceAppUserModelId()?.to_string(),
        })
    }

    /// Album art of the current song as a data: URL (None when the app gives none).
    pub fn cover() -> windows::core::Result<Option<String>> {
        use base64::Engine;
        use windows::Storage::Streams::DataReader;
        let Some(s) = pick()? else { return Ok(None) };
        let props = s.TryGetMediaPropertiesAsync()?.get()?;
        let Ok(thumb) = props.Thumbnail() else { return Ok(None) };
        let stream = thumb.OpenReadAsync()?.get()?;
        let size = stream.Size()? as u32;
        if size == 0 || size > 8_000_000 {
            return Ok(None);
        }
        let reader = DataReader::CreateDataReader(&stream)?;
        reader.LoadAsync(size)?.get()?;
        let mut buf = vec![0u8; size as usize];
        reader.ReadBytes(&mut buf)?;
        let mime = stream.ContentType().map(|t| t.to_string()).ok().filter(|t| t.starts_with("image/")).unwrap_or_else(|| "image/png".into());
        Ok(Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(buf))))
    }

    /// Pauses Anghami if it's what's playing (used when Pixie quits).
    pub fn pause_anghami() -> windows::core::Result<()> {
        if let Some(s) = pick()? {
            if s.SourceAppUserModelId()?.to_string().to_lowercase().contains("anghami") {
                s.TryPauseAsync()?.get()?;
            }
        }
        Ok(())
    }

    /// (title, artist) of the song Anghami is playing in some Edge window, if any.
    pub fn anghami_song() -> windows::core::Result<Option<(String, String)>> {
        let Some(s) = pick()? else { return Ok(None) };
        if !s.SourceAppUserModelId()?.to_string().to_lowercase().contains("anghami") {
            return Ok(None);
        }
        let p = s.TryGetMediaPropertiesAsync()?.get()?;
        Ok(Some((p.Title()?.to_string(), p.Artist()?.to_string())))
    }

    pub fn control(action: &str) -> windows::core::Result<bool> {
        let Some(s) = pick()? else { return Ok(false) };
        match action {
            "toggle" => s.TryTogglePlayPauseAsync()?.get(),
            "next" => s.TrySkipNextAsync()?.get(),
            "prev" => s.TrySkipPreviousAsync()?.get(),
            _ => Ok(false),
        }
    }
}

#[tauri::command]
pub async fn media_now() -> Result<NowPlaying, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(|| imp::now().map_err(|e| e.message().to_string()))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Ok(NowPlaying::default())
}

/// action: toggle | next | prev
#[tauri::command]
pub async fn media_control(action: String) -> Result<bool, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || imp::control(&action).map_err(|e| e.message().to_string()))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Err("Windows only".into())
}

#[tauri::command]
pub async fn media_cover() -> Result<Option<String>, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(|| imp::cover().map_err(|e| e.message().to_string()))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Ok(None)
}

/// Pixie is quitting: stop Anghami's music (its app keeps running in its own tray otherwise).
pub fn pause_on_quit() {
    #[cfg(windows)]
    let _ = imp::pause_anghami();
}

/// The song Anghami is playing right now (used to find which window is Anghami).
pub fn anghami_song() -> Option<(String, String)> {
    #[cfg(windows)]
    return imp::anghami_song().ok().flatten().filter(|(t, _)| !t.is_empty());
    #[cfg(not(windows))]
    None
}
