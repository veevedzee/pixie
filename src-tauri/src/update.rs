//! Updates from GitHub Releases (tauri-plugin-updater). Downloads are checked against the
//! public key in tauri.conf.json, so only builds signed with Pixie's private key install.
use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize)]
pub struct Available {
    version: String,
    current: String,
    notes: String,
}

/// Is a newer version out? None = up to date.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<Available>, String> {
    // offline, or no release published yet: say so plainly instead of a raw HTTP error
    let u = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|_| "Couldn't reach GitHub. Check your internet connection and try again.".to_string())?;
    Ok(u.map(|u| Available { version: u.version.clone(), current: u.current_version.clone(), notes: u.body.clone().unwrap_or_default() }))
}

/// Downloads, verifies and installs the new version, then Pixie restarts.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let Some(u) = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())? else {
        return Err("Pixie is already up to date.".into());
    };
    u.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}
