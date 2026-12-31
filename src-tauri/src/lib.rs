mod backup;
mod db;
mod update;
mod moodle_sync;
mod outlook;
mod plan;
mod ticker;
mod focus;
mod weather;
mod media;
mod mini;
mod notify;
#[cfg(windows)]
mod outlook_win;

use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
    pub http: reqwest::Client,
    pub cancel: CancellationToken,
}

// Credential Manager name kept from the app's old name (UniDash) so saved secrets still resolve.
const SERVICE: &str = "UniDash";
const THEMES: [&str; 3] = ["pumpkin", "glass", "slate"];

pub fn secret_get(key: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, key).ok()?.get_password().ok()
}
pub fn secret_set(key: &str, value: &str) -> Result<(), String> {
    keyring::Entry::new(SERVICE, key)
        .and_then(|e| e.set_password(value))
        .map_err(|e| format!("Couldn't save to Windows Credential Manager: {e}"))
}
pub fn secret_del(key: &str) {
    if let Ok(e) = keyring::Entry::new(SERVICE, key) {
        let _ = e.delete_credential();
    }
}

fn setting(app: &AppHandle, key: &str) -> Option<String> {
    db::setting(&app.state::<AppState>().db.lock().unwrap(), key)
}

fn apply_effect(w: &WebviewWindow, theme: &str, reduce: bool) {
    #[cfg(windows)]
    {
        use window_vibrancy::*;
        let _ = clear_mica(w);
        let _ = clear_acrylic(w);
        // Acrylic, not Mica: Mica only tints with the wallpaper, Acrylic shows what's behind the window.
        if theme == "glass" && !reduce && apply_acrylic(w, Some((10, 12, 20, 40))).is_err() {
            let _ = apply_mica(w, Some(true));
        }
    }
}

/// Builds the window from scratch (it is destroyed on close to free WebView2 memory).
pub(crate) fn open_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let theme = setting(app, "theme").filter(|t| THEMES.contains(&t.as_str())).unwrap_or("pumpkin".into());
    let reduce = setting(app, "reduce_transparency").as_deref() == Some("1");
    let borderless = setting(app, "borderless").as_deref() == Some("1");
    // Set before first paint so there is no theme flash (index.html must not hard-code these).
    // Applied now, again once the <html> element is parsed, and read by app.js (window.__BOOT).
    let goto = PENDING_TAB.lock().unwrap().take().unwrap_or("");
    let init = format!(
        "window.__BOOT={{theme:'{theme}',reduce:'{}',borderless:'{}',goto:'{goto}'}};\
         const __b=()=>document.documentElement&&Object.assign(document.documentElement.dataset,window.__BOOT);\
         __b();document.addEventListener('readystatechange',__b);",
        reduce as u8, borderless as u8
    );
    match WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Pixie")
        .inner_size(1200.0, 800.0)
        .min_inner_size(800.0, 560.0)
        // See-through only for Liquid Glass: a transparent window makes Windows recompose it on
        // every animation frame, which costs GPU time on the other themes for nothing.
        .transparent(theme == "glass" && !reduce)
        .decorations(!borderless)
        .initialization_script(init)
        .build()
    {
        Ok(w) => {
            if let Some((p, z, max)) = REBUILD_AT.lock().unwrap().take() {
                let _ = w.set_position(p);
                let _ = if max { w.maximize() } else { w.set_size(z) };
            }
            let _ = db::put_setting(&app.state::<AppState>().db.lock().unwrap(), "window_glass", if theme == "glass" && !reduce { "1" } else { "0" });
            apply_effect(&w, &theme, reduce);
            let app2 = app.clone();
            w.on_window_event(move |e| {
                #[cfg(windows)]
                match e {
                    tauri::WindowEvent::CloseRequested { .. } => {
                        // The hidden mini player window means this is never the "last window",
                        // so honour "keep running in the tray: off" here.
                        if setting(&app2, "close_to_tray").as_deref() == Some("0") {
                            app2.exit(0);
                        } else {
                            outlook_win::close_docked();
                            mini::release(&app2);
                        }
                    }
                    // Pixie came to the front: lift its docked apps and mini player right away
                    tauri::WindowEvent::Focused(true) => mini::restack(&app2),
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                        outlook_win::follow(&app2);
                        mini::refresh(&app2);
                    }
                    tauri::WindowEvent::Destroyed => {
                        let app3 = app2.clone();
                        // the main window is gone now: hide or re-place the mini player
                        mini::refresh_soon(&app3);
                    }
                    _ => {}
                }
            });
        }
        Err(e) => eprintln!("window build failed: {e}"),
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { moodle_sync::sync_if_stale(&app, 300).await });
}

/// A notification was clicked while Pixie had no window: the tab to open once it's built.
static PENDING_TAB: Mutex<Option<&'static str>> = Mutex::new(None);

/// Opens Pixie on a tab (from a notification click). A new window picks the tab up at startup.
pub(crate) fn open_tab(app: &AppHandle, tab: &'static str) {
    use tauri::Emitter;
    if app.get_webview_window("main").is_some() {
        open_window(app);
        let _ = app.emit_to("main", "goto", tab);
    } else {
        *PENDING_TAB.lock().unwrap() = Some(tab);
        open_window(app);
    }
}

/// Where the window was when it was rebuilt for a theme change, so the new one opens in the same place.
/// (position, inner size, maximized)
static REBUILD_AT: Mutex<Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>, bool)>> = Mutex::new(None);

/// Theme changed. Switching to or from Liquid Glass changes whether the window is see-through,
/// which only takes effect on a new window, so the window is rebuilt (same place, same tab state lost).
#[tauri::command]
async fn set_window_effect(app: AppHandle, window: WebviewWindow, theme: String, reduce: bool) {
    let want = theme == "glass" && !reduce;
    let had = window.label() == "main" && setting(&app, "window_glass").as_deref() == Some("1");
    if window.label() == "main" && want != had {
        let _ = db::put_setting(&app.state::<AppState>().db.lock().unwrap(), "window_glass", if want { "1" } else { "0" });
        if let (Ok(p), Ok(z)) = (window.outer_position(), window.inner_size()) {
            // inner size, because that's what set_size() sets: the outer one made the window grow each time
            *REBUILD_AT.lock().unwrap() = Some((p, z, window.is_maximized().unwrap_or(false)));
        }
        let a = app.clone();
        let _ = app.run_on_main_thread(move || mini::release(&a));
        let _ = window.destroy();
        // give the old window time to go away, or open_window would find and reuse it
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        let a = app.clone();
        let _ = app.run_on_main_thread(move || open_window(&a));
        return;
    }
    apply_effect(&window, &theme, reduce);
}

/// Borderless mode: hide the Windows title bar; the page draws its own.
#[tauri::command]
fn set_borderless(window: WebviewWindow, st: tauri::State<AppState>, on: bool) -> Result<(), String> {
    window.set_decorations(!on).map_err(|e| e.to_string())?;
    db::put_setting(&st.db.lock().unwrap(), "borderless", if on { "1" } else { "0" }).map_err(|e| e.to_string())
}

#[tauri::command]
fn window_action(window: WebviewWindow, action: String) -> Result<(), String> {
    match action.as_str() {
        "minimize" => window.minimize(),
        "maximize" => if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() },
        "close" => window.close(),
        "drag" => window.start_dragging(),
        _ => return Err("unknown action".into()),
    }
    .map_err(|e| e.to_string())
}

/// Outlook (id 0) or WhatsApp (id 1) on the web as an Edge "app" window (Edge's sign-in, the
/// site's own notifications). An already-open window is reused. Falls back to the default browser.
#[tauri::command]
async fn web_open(app: AppHandle, id: usize) -> Result<(), String> {
    #[cfg(windows)]
    if outlook_win::open_separate(id).is_ok() {
        return Ok(());
    }
    let url = match id {
        1 => "https://web.whatsapp.com/".to_string(),
        #[cfg(windows)]
        2 => outlook_win::music_app().1.to_string(),
        #[cfg(windows)]
        3 => outlook_win::moodle_home().ok_or("Add your Moodle calendar link in Settings first")?,
        _ => outlook::OUTLOOK_WEB.to_string(),
    };
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Docks the app window over its Pixie tab (physical pixels, client area).
#[tauri::command]
async fn web_dock(app: AppHandle, id: usize, x: i32, y: i32, w: i32, h: i32, step: i32) -> Result<(), String> {
    #[cfg(windows)]
    return outlook_win::dock(&app, id, x, y, w, h, step);
    #[cfg(not(windows))]
    Err("Windows only".into())
}

/// Leaving a tab. mode (the setting): "hide" = keep running in the background, "close" = quit it,
/// "keep" = leave separate windows open. Docked windows are always at least hidden.
#[tauri::command]
fn web_hide(id: usize, mode: String) {
    #[cfg(windows)]
    match mode.as_str() {
        "close" => outlook_win::close(id),
        "hide" => outlook_win::hide(id),
        _ => outlook_win::hide_docked(id),
    }
}


#[tauri::command]
fn test_notification(app: AppHandle) -> Result<(), String> {
    notify::show(&app, "Pixie notifications work", "Click a notification like this one and Pixie opens on the tab it's about.", "settings")
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, st: tauri::State<AppState>, enabled: bool) -> Result<(), String> {
    let al = app.autolaunch();
    if enabled { al.enable() } else { al.disable() }.map_err(|e| e.to_string())?;
    db::put_setting(&st.db.lock().unwrap(), "autostart", if enabled { "1" } else { "0" }).map_err(|e| e.to_string())
}

/// Only Microsoft/Outlook pages may be opened from the UI.
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let ok = reqwest::Url::parse(&url).ok().is_some_and(|u| {
        u.scheme() == "https"
            && u.host_str().is_some_and(|h| {
                ["outlook.office.com", "outlook.office365.com", "outlook.live.com", "portal.azure.com", "microsoft.com/devicelogin"]
                    .iter()
                    .any(|a| h == *a)
                    || h == "microsoft.com"
                    || h.ends_with(".microsoft.com")
            })
    });
    if !ok {
        return Err("Blocked link".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // reqwest and IMAP share rustls with the ring provider (no aws-lc build needed).
    let _ = tokio_rustls::rustls::crypto::ring::default_provider().install_default();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| open_window(app)))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = db::open(&dir.join("unidash.db"))?;
            let http = reqwest::Client::builder().user_agent(concat!("Pixie/", env!("CARGO_PKG_VERSION"))).timeout(std::time::Duration::from_secs(30)).build()?;
            app.manage(AppState { db: Mutex::new(conn), http, cancel: CancellationToken::new() });
            let h = app.handle();
            backup::auto_backup(h);

            // Autostart is on by default; re-register each launch so the path tracks the installed exe.
            if !cfg!(debug_assertions) && setting(h, "autostart").as_deref() != Some("0") {
                let _ = h.autolaunch().enable();
            }

            let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
            let mail = MenuItem::with_id(app, "outlook", "Open Outlook", true, None::<&str>)?;
            let wa = MenuItem::with_id(app, "whatsapp", "Open WhatsApp", true, None::<&str>)?;
            let close_web = MenuItem::with_id(app, "close_web", "Close Outlook and WhatsApp", true, None::<&str>)?;
            let music = MenuItem::with_id(app, "music", "Play / pause music", true, None::<&str>)?;
            let skip = MenuItem::with_id(app, "skip", "Next song", true, None::<&str>)?;
            let sync = MenuItem::with_id(app, "sync", "Sync now", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().expect("icon"))
                .tooltip("Pixie")
                .menu(&Menu::with_items(app, &[&open, &mail, &wa, &close_web, &music, &skip, &sync, &quit])?)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => open_window(app),
                    "outlook" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move { let _ = web_open(app, 0).await; });
                    }
                    "music" | "skip" => {
                        let action = if e.id.as_ref() == "music" { "toggle" } else { "next" }.to_string();
                        tauri::async_runtime::spawn(async move { let _ = media::media_control(action).await; });
                    }
                    "close_web" => {
                        #[cfg(windows)]
                        for id in 0..2 {
                            outlook_win::close(id);
                        }
                    }
                    "whatsapp" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move { let _ = web_open(app, 1).await; });
                    }
                    "sync" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = moodle_sync::sync(&app).await;
                            moodle_sync::notify_due(&app);
                        });
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        open_window(tray.app_handle());
                    }
                })
                .build(app)?;

            if !std::env::args().any(|a| a == "--minimized") {
                open_window(h);
            }
            tauri::async_runtime::spawn(moodle_sync::background_loop(h.clone()));
            tauri::async_runtime::spawn(ticker::run(h.clone()));
            focus::resume_on_launch(h);
            #[cfg(windows)]
            outlook_win::init(h);
            mini::start(h);
            tauri::async_runtime::spawn(weather::background_loop(h.clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db::list_events,
            db::create_event,
            db::update_event,
            db::delete_event,
            db::set_done,
            db::list_subtasks,
            db::subtask_counts,
            db::add_subtask,
            db::set_subtask,
            db::delete_subtask,
            ticker::test_briefing,
            plan::study_plan,
            focus::focus_get,
            focus::focus_sessions,
            focus::focus_delete,
            weather::weather_get,
            media::media_now,
            media::media_control,
            media::media_cover,
            mini::mini_report,
            mini::mini_view,
            mini::mini_refresh,
            mini::mini_shape,
            weather::weather_set_city,
            focus::focus_action,
            db::get_setting,
            db::set_setting,
            moodle_sync::moodle_status,
            moodle_sync::set_moodle_url,
            moodle_sync::sync_now,
            outlook::ms_sign_in,
            outlook::ms_device_start,
            outlook::ms_device_poll,
            outlook::ms_sign_out,
            outlook::ms_signed_in,
            outlook::get_recent_emails,
            set_window_effect,
            set_borderless,
            window_action,
            test_notification,
            web_open,
            web_dock,
            web_hide,
            get_autostart,
            set_autostart,
            open_external,
            backup::backup_export,
            backup::backup_import,
            update::update_check,
            update::update_install,
            update::app_version,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Pixie");

    app.run(|app, event| match event {
        // Last window closed (code is None): stay in the tray unless the user turned that off.
        RunEvent::ExitRequested { code: None, api, .. } => {
            if setting(app, "close_to_tray").as_deref() != Some("0") {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            app.state::<AppState>().cancel.cancel();
            media::pause_on_quit();
            #[cfg(windows)]
            outlook_win::close_all();
        }
        _ => {}
    });
}
