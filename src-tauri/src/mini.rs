//! The mini player is its own small window, so it can sit above docked Outlook/WhatsApp and stay
//! on the desktop when Pixie is minimized or closed to the tray.
//! - attached (default): pinned to Pixie's bottom-right corner, above Pixie and its docked apps,
//!   shown on every tab except Music while something plays;
//!   tabs with a docked app show the song in their own strip, so it hides there in both modes;
//! - desktop: always on top, drag it anywhere (position remembered), stays when Pixie is hidden.
use crate::{db, AppState};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// (music active, current main-window tab)
static STATE: Mutex<(bool, String)> = Mutex::new((false, String::new()));
/// The current tab has a docked app (whose strip shows the song) / Pixie is the app in front.
static DOCKED: AtomicBool = AtomicBool::new(false);
static FRONT: AtomicBool = AtomicBool::new(false);
pub const NATIVE: (f64, f64) = (170.0, 54.0); // skin size in pixel-art pixels
const PET_ROOM: f64 = 26.0; // headroom above the skin for the pet (keep in sync with mini.js)

/// Extra height on top when a desktop pet lives on the player.
fn room(app: &AppHandle) -> f64 {
    let where_ = setting(app, "pets_where").unwrap_or_else(|| if setting(app, "pets_mini").as_deref() == Some("0") { "app".into() } else { "both".into() });
    let on = setting(app, "pets_on").as_deref() != Some("0") && where_ != "app";
    if on { PET_ROOM } else { 0.0 }
}

fn setting(app: &AppHandle, k: &str) -> Option<String> {
    db::setting(&app.state::<AppState>().db.lock().unwrap(), k)
}
pub fn desktop_mode(app: &AppHandle) -> bool {
    setting(app, "mini_desktop").as_deref() == Some("1")
}
fn scale(app: &AppHandle) -> f64 {
    setting(app, "mini_scale").and_then(|v| v.parse().ok()).filter(|s: &f64| (1.0..=4.0).contains(s)).unwrap_or(2.0)
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(w) = app.get_webview_window("mini") {
        return Some(w);
    }
    let s = scale(app);
    let w = WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("mini.html".into()))
        .title("Pixie mini player")
        .inner_size(NATIVE.0 * s, NATIVE.1 * s)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .ok()?;
    let app2 = app.clone();
    w.on_window_event(move |e| {
        if let tauri::WindowEvent::Moved(p) = e {
            if desktop_mode(&app2) {
                let c = app2.state::<AppState>();
                let c = c.db.lock().unwrap();
                let _ = db::put_setting(&c, "mini_pos", &format!("{},{}", p.x, p.y));
            }
        }
    });
    Some(w)
}

#[cfg(windows)]
fn hwnd(w: &WebviewWindow) -> isize {
    w.hwnd().map(|h| h.0 as isize).unwrap_or(0)
}

/// Tabs with a docked app show the song in their own strip, so the mini player stays away there;
/// on the desktop it comes back as soon as another app is in front.
fn should_show(music: bool, desktop: bool, main_ok: bool, music_tab: bool, docked: bool, front: bool) -> bool {
    music && if desktop { !(main_ok && docked && front) } else { main_ok && !music_tab && !docked }
}

/// Whether the mini player belongs on screen right now, before the F8 switch.
fn wanted(app: &AppHandle) -> bool {
    let (music, view) = STATE.lock().unwrap().clone();
    let main_ok = app.get_webview_window("main").is_some_and(|m| m.is_visible().unwrap_or(false) && !m.is_minimized().unwrap_or(true));
    should_show(music, desktop_mode(app), main_ok, view == "anghami", DOCKED.load(Ordering::SeqCst), FRONT.load(Ordering::SeqCst))
}

/// F8: hide or bring back the mini player. Ignored when it wouldn't be on screen anyway, so a
/// stray press can't switch it off without you seeing it.
fn toggle(app: &AppHandle) {
    if wanted(app) {
        let off = setting(app, "mini_off").as_deref() == Some("1");
        let _ = db::put_setting(&app.state::<AppState>().db.lock().unwrap(), "mini_off", if off { "0" } else { "1" });
        refresh(app);
    }
}

/// Listens for F8 in every app (the mini player can be on the desktop while Pixie isn't in front).
#[cfg(windows)]
fn watch_key(app: AppHandle) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, MOD_NOREPEAT, VK_F8};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};
    std::thread::spawn(move || unsafe {
        if RegisterHotKey(std::ptr::null_mut(), 1, MOD_NOREPEAT, VK_F8 as u32) == 0 {
            eprintln!("F8 is already used by another program");
            return;
        }
        let mut m: MSG = std::mem::zeroed();
        while GetMessageW(&mut m, std::ptr::null_mut(), 0, 0) > 0 {
            if m.message == WM_HOTKEY {
                let a = app.clone();
                let _ = app.run_on_main_thread(move || toggle(&a));
            }
        }
    });
}

/// A window with a cut-out shape gets an old-style title bar painted over it by Windows whenever it's
/// clicked or loses focus. The mini player has no title bar, so that painting is swallowed here.
#[cfg(windows)]
unsafe extern "system" fn no_title_bar(h: windows_sys::Win32::Foundation::HWND, msg: u32, w: usize, l: isize, _: usize, _: usize) -> isize {
    use windows_sys::Win32::UI::{Shell::DefSubclassProc, WindowsAndMessaging::{WM_NCACTIVATE, WM_NCPAINT}};
    match msg {
        WM_NCPAINT | 0xAE | 0xAF => 0, // 0xAE, 0xAF: Windows' own unnamed "draw the caption / frame" messages
        WM_NCACTIVATE => unsafe { DefSubclassProc(h, msg, w, -1) }, // -1: change focus without repainting the bar
        _ => unsafe { DefSubclassProc(h, msg, w, l) },
    }
}

/// From the mini window: the parts of it that hold something (left, top, right, bottom in px).
/// The rest is cut out, so clicks above the player reach what's behind it.
#[tauri::command]
pub fn mini_shape(window: WebviewWindow, parts: Vec<[i32; 4]>) {
    #[cfg(windows)]
    if window.label() == "mini" {
        use windows_sys::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_OR};
        unsafe {
            // (adding it again changes nothing)
            windows_sys::Win32::UI::Shell::SetWindowSubclass(hwnd(&window) as _, Some(no_title_bar), 1, 0);
            let all = CreateRectRgn(0, 0, 0, 0);
            for [l, t, r, b] in parts {
                let part = CreateRectRgn(l, t, r, b);
                CombineRgn(all, all, part, RGN_OR);
                DeleteObject(part);
            }
            SetWindowRgn(hwnd(&window) as _, all, 1); // Windows owns the region from here
        }
    }
}

/// Recomputes whether/where the mini player shows. Cheap; called on every relevant change.
pub fn refresh(app: &AppHandle) {
    let desktop = desktop_mode(app);
    let main = app.get_webview_window("main");
    let show = wanted(app) && setting(app, "mini_off").as_deref() != Some("1");
    let Some(mini) = app.get_webview_window("mini") else { return };
    if !show {
        // Hidden the same way it's shown below: mini.hide() does nothing, because Tauri doesn't know it was shown.
        #[cfg(windows)]
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(hwnd(&mini) as _, windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE);
        }
        #[cfg(not(windows))]
        let _ = mini.hide();
        return;
    }
    let s = scale(app);
    let _ = mini.set_size(LogicalSize::new(NATIVE.0 * s, (NATIVE.1 + room(app)) * s));
    let size = mini.outer_size().unwrap_or_default();
    #[cfg(windows)]
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    if desktop {
        #[cfg(windows)]
        unsafe {
            SetWindowLongPtrW(hwnd(&mini) as _, GWLP_HWNDPARENT, 0);
        }
        let _ = mini.set_always_on_top(true);
        let pos = setting(app, "mini_pos").and_then(|v| {
            let (x, y) = v.split_once(',')?;
            Some(PhysicalPosition::new(x.parse::<i32>().ok()?, y.parse::<i32>().ok()?))
        });
        let pos = pos.or_else(|| {
            let m = mini.primary_monitor().ok().flatten()?;
            let (mp, ms) = (m.position(), m.size());
            let sf = m.scale_factor();
            Some(PhysicalPosition::new(
                mp.x + ms.width as i32 - size.width as i32 - (24.0 * sf) as i32,
                mp.y + ms.height as i32 - size.height as i32 - (72.0 * sf) as i32,
            ))
        });
        if let Some(p) = pos {
            let _ = mini.set_position(p);
        }
    } else if let Some(m) = &main {
        let _ = mini.set_always_on_top(false);
        #[cfg(windows)]
        unsafe {
            SetWindowLongPtrW(hwnd(&mini) as _, GWLP_HWNDPARENT, hwnd(m));
        }
        if let (Ok(p), Ok(sz)) = (m.inner_position(), m.inner_size()) {
            let sf = m.scale_factor().unwrap_or(1.0);
            let _ = mini.set_position(PhysicalPosition::new(
                p.x + sz.width as i32 - size.width as i32 - (18.0 * sf) as i32,
                p.y + sz.height as i32 - size.height as i32 - (18.0 * sf) as i32,
            ));
        }
    }
    // show without stealing focus
    #[cfg(windows)]
    unsafe {
        ShowWindow(hwnd(&mini) as _, SW_SHOWNOACTIVATE);
    }
    #[cfg(not(windows))]
    let _ = mini.show();
}

/// Pixie's window is about to be destroyed: unlink the attached mini player, or Windows destroys it too.
pub fn release(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(mini) = app.get_webview_window("mini") {
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        unsafe { SetWindowLongPtrW(hwnd(&mini) as _, GWLP_HWNDPARENT, 0) };
    }
}

/// All mini-window work runs on the main thread. Calling window APIs from background threads
/// makes them wait on the main thread, which can deadlock while it waits on them.
pub fn refresh_soon(app: &AppHandle) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || refresh(&a));
}

/// Attached mode: keep the mini player above Pixie's docked apps (separate windows) while Pixie
/// or one of them is in front, and let other apps cover it otherwise.
#[cfg(windows)]
pub fn restack(app: &AppHandle) {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let Some(main) = app.get_webview_window("main") else { return };
    let mini = app.get_webview_window("mini");
    let fg = unsafe { GetForegroundWindow() } as isize;
    // Pixie counts as "in front" only when its own window or a docked app is: touching the mini
    // player must not lift the docked app (e.g. Anghami) over your other windows.
    let pixie_front = fg == hwnd(&main) || crate::outlook_win::is_ours(fg);
    // (nothing is in front for a moment while Windows switches apps: keep the last answer)
    let front = if fg == 0 { FRONT.load(Ordering::SeqCst) } else { fg == hwnd(&main) || crate::outlook_win::is_docked_front(fg) };
    if FRONT.swap(front, Ordering::SeqCst) != front {
        if front && fg != 0 && fg != hwnd(&main) {
            // the docked app was clicked while other windows covered Pixie: bring Pixie up under it
            unsafe { SetWindowPos(hwnd(&main) as _, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
        }
        if desktop_mode(app) && DOCKED.load(Ordering::SeqCst) {
            refresh(app);
        }
    }
    if let Some(d) = crate::outlook_win::shown_docked() {
        crate::outlook_win::watch_link_popup(d);
    }
    if crate::outlook_win::clip_lost() || crate::outlook_win::out_of_place(app) {
        let _ = crate::outlook_win::reposition(app);
    }
    let mini_front = mini.as_ref().is_some_and(|m| fg == hwnd(m));
    // docked Outlook / WhatsApp / Anghami above Pixie, then the mini player above them
    if !mini_front {
        crate::outlook_win::restack(pixie_front, hwnd(&main)); // leave it as it is while the mini player has focus
    }
    if let Some(mini) = mini {
        if !desktop_mode(app) && mini.is_visible().unwrap_or(false) {
            let after = if pixie_front || mini_front { HWND_TOPMOST } else { HWND_NOTOPMOST };
            unsafe { SetWindowPos(hwnd(&mini) as _, after, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
        }
    }
}

pub async fn keep_on_top(app: AppHandle) {
    let cancel = app.state::<AppState>().cancel.clone();
    loop {
        #[cfg(windows)]
        {
            let a = app.clone();
            let _ = app.run_on_main_thread(move || restack(&a));
        }
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => {}
        }
    }
}

/// From the mini window: is something playing (or recently paused)?
#[tauri::command]
pub async fn mini_report(app: AppHandle, music: bool) {
    let changed = {
        let mut st = STATE.lock().unwrap();
        let c = st.0 != music;
        st.0 = music;
        c
    };
    if changed {
        refresh_soon(&app);
    }
}

/// From the main window: which tab is showing. Not async: quick tab clicks must arrive in order.
#[tauri::command]
pub fn mini_view(app: AppHandle, view: String, docked: bool) {
    STATE.lock().unwrap().1 = view;
    DOCKED.store(docked, Ordering::SeqCst);
    refresh_soon(&app);
}

/// Settings changed (scale, mode, theme, colours): re-place it and tell it to redraw.
#[tauri::command]
pub async fn mini_refresh(app: AppHandle) {
    refresh_soon(&app);
    let _ = app.emit("mini-style", ());
}

/// Starts the (hidden) mini window so it can watch for music, and the on-top keeper.
pub fn start(app: &AppHandle) {
    let a = app.clone();
    tauri::async_runtime::spawn(async move {
        // Created a few seconds after launch: building two WebView2 windows at the same moment
        // (main + mini) can hang the app on start.
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        let _ = window(&a);
        refresh_soon(&a);
    });
    tauri::async_runtime::spawn(keep_on_top(app.clone()));
    #[cfg(windows)]
    watch_key(app.clone());
}

#[cfg(test)]
mod tests {
    use super::should_show;

    #[test]
    fn stays_away_from_docked_tabs() {
        // (music, desktop, main_ok, music_tab, docked, front)
        assert!(!should_show(true, true, true, true, true, true)); // docked tab, Pixie in front
        assert!(should_show(true, true, true, true, true, false)); // another app in front
        assert!(should_show(true, true, true, false, false, true)); // calendar
        assert!(should_show(true, true, false, true, true, true)); // Pixie minimized or in the tray
        assert!(!should_show(true, false, true, false, true, false)); // attached to Pixie: never on docked tabs
        assert!(should_show(true, false, true, false, false, true));
        assert!(!should_show(false, true, true, false, false, false)); // no music
    }
}
