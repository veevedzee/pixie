//! Windows notifications that open Pixie on the right tab when clicked.
//! (tauri-plugin-notification can't report clicks on Windows, so the toast is shown directly.)
use tauri::AppHandle;

/// Shows a notification; clicking it opens Pixie on `tab` (a view name: today, calendar, schedule, focus, weather, settings).
pub fn show(app: &AppHandle, title: &str, body: &str, tab: &'static str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri_winrt_notification::Toast;
        // installed builds are registered under the app identifier; dev builds borrow PowerShell's
        let id = if cfg!(debug_assertions) { Toast::POWERSHELL_APP_ID.to_string() } else { app.config().identifier.clone() };
        let a = app.clone();
        Toast::new(&id)
            .title(title)
            .text1(body)
            .on_activated(move |_| {
                let a2 = a.clone();
                let _ = a.run_on_main_thread(move || crate::open_tab(&a2, tab)); // window work belongs on the main thread
                Ok(())
            })
            .show()
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_notification::NotificationExt;
        let _ = tab;
        app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
    }
}
