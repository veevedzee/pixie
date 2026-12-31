//! Web apps (Outlook, WhatsApp) as Edge "app" windows: reuse the open one instead of opening another,
//! hide it when you leave its tab, and optionally dock it over Pixie as a borderless window owned by Pixie.
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use windows_sys::Win32::Foundation::{HWND, LPARAM};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// (url, word in the window title) per app id: 0 = Outlook, 1 = WhatsApp, 2 = Music, 3 = Moodle.
pub const APPS: [(&str, &str); 4] = [
    ("https://outlook.office.com/mail/", "Outlook"),
    ("https://web.whatsapp.com/", "WhatsApp"),
    ("", "Music"), // the service picked in Settings: see music_app()
    ("", "Moodle"), // address comes from the user's Moodle link: see moodle_home()
];

/// Music services for id 2: (saved name, also how Windows names its media session; url; window title word).
const MUSIC: [(&str, &str, &str); 3] = [
    ("anghami", "https://play.anghami.com/", "Anghami"),
    ("spotify", "https://open.spotify.com/", "Spotify"),
    ("applemusic", "https://music.apple.com/", "Apple Music"),
];

/// The music service picked in Settings (Anghami until changed).
pub fn music_app() -> (&'static str, &'static str, &'static str) {
    let saved = APP.get().and_then(|a| crate::db::setting(&a.state::<crate::AppState>().db.lock().unwrap(), "music_app"));
    MUSIC.into_iter().find(|m| Some(m.0) == saved.as_deref()).unwrap_or(MUSIC[0])
}

/// The music window closed last: it lingers for a moment, and must not be reused after switching service.
static CLOSED_MUSIC: AtomicIsize = AtomicIsize::new(0);

/// The window we launched per app (0 = none). Only these are ever hidden or docked, never a normal browser window.
static OURS: [AtomicIsize; 4] = [AtomicIsize::new(0), AtomicIsize::new(0), AtomicIsize::new(0), AtomicIsize::new(0)];
static DOCKED: [AtomicBool; 4] = [AtomicBool::new(false), AtomicBool::new(false), AtomicBool::new(false), AtomicBool::new(false)];
static SHOWN: [AtomicBool; 4] = [AtomicBool::new(false), AtomicBool::new(false), AtomicBool::new(false), AtomicBool::new(false)];
static RECT: Mutex<[(i32, i32, i32, i32); 4]> = Mutex::new([(0, 0, 0, 0); 4]);
/// Size of one corner step of the pixel frame, in px.
static STEP: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

fn id_ok(id: usize) -> Result<usize, String> {
    if id < APPS.len() { Ok(id) } else { Err("unknown app".into()) }
}

fn alive(h: isize) -> bool {
    h != 0 && unsafe { IsWindow(h as HWND) } != 0
}

fn text(h: HWND, class: bool) -> String {
    let mut b = [0u16; 256];
    let n = unsafe { if class { GetClassNameW(h, b.as_mut_ptr(), 256) } else { GetWindowTextW(h, b.as_mut_ptr(), 256) } };
    String::from_utf16_lossy(&b[..n.max(0) as usize])
}

/// Visible top-level Edge/Chromium windows whose title contains `word` ("" = all of them).
fn windows_titled(word: &str) -> Vec<isize> {
    struct Ctx<'a>(&'a str, Vec<isize>);
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> i32 {
        let c = unsafe { &mut *(l as *mut Ctx) };
        if unsafe { IsWindowVisible(h) } != 0 && text(h, true) == "Chrome_WidgetWin_1" && text(h, false).contains(c.0) {
            c.1.push(h as isize);
        }
        1
    }
    let mut c = Ctx(word, Vec::new());
    unsafe { EnumWindows(Some(cb), &mut c as *mut _ as LPARAM) };
    c.1
}

fn edge() -> Option<std::path::PathBuf> {
    ["ProgramFiles(x86)", "ProgramFiles"]
        .iter()
        .filter_map(|v| std::env::var(v).ok())
        .map(|p| std::path::Path::new(&p).join(r"Microsoft\Edge\Application\msedge.exe"))
        .find(|p| p.exists())
}

/// Edge names normal browser windows "Page - Microsoft Edge"; app windows (--app) carry only the page title.
fn is_app_title(title: &str) -> bool {
    !title.is_empty() && !title.trim_end().ends_with("Edge")
}

/// Returns the window we own, launching Edge and waiting for its new window if needed.
fn ensure(id: usize) -> Result<isize, String> {
    // One launch at a time: two quick dock requests must not open two windows.
    static LAUNCH: Mutex<()> = Mutex::new(());
    let guard = LAUNCH.lock().unwrap_or_else(|e| e.into_inner());
    let h = OURS[id].load(Ordering::SeqCst);
    if alive(h) {
        return Ok(h);
    }
    if id == 2 {
        // a service that was just switched off needs a moment to close
        for _ in 0..20 {
            if !alive(CLOSED_MUSIC.load(Ordering::SeqCst)) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        // Reuse an Anghami that's already open: first the window playing the song Windows says
        // Anghami is playing (Anghami puts it in its window title), else Pixie's own instance.
        let playing = || {
            if music_app().0 != "anghami" {
                return None;
            }
            let (title, artist) = crate::media::anghami_song()?;
            edge_windows_any_titled(&title).into_iter().find(|w| is_edge(*w as HWND) && (artist.is_empty() || text(*w as HWND, false).contains(&artist)))
        };
        if let Some(h) = playing().or_else(|| anghami_windows().first().copied()).filter(|h| *h != CLOSED_MUSIC.load(Ordering::SeqCst)) {
            OURS[id].store(h, Ordering::SeqCst);
            remember(id, h);
            return Ok(h);
        }
    }
    let (url, word) = if id == 2 { let m = music_app(); (m.1, m.2) } else { APPS[id] };
    let home;
    let url = if id == 3 {
        home = moodle_home().ok_or("Add your Moodle calendar link in Settings first")?;
        home.as_str()
    } else {
        url
    };
    // Spot the new window by "wasn't there before", not by title: while signed out
    // the title is "Sign in to your account", not "Outlook".
    let before = windows_titled("");
    let edge = edge().ok_or("Microsoft Edge not found")?;
    let mut cmd = std::process::Command::new(edge);
    if id == 2 {
        // Anghami gets its own Edge instance with background throttling off. Edge slows down the
        // timers of hidden windows (Pixie hides it on other tabs), which starves the web player's
        // audio buffer and makes songs jump back a few seconds. Flags only apply to a separate
        // instance, hence the separate profile folder (sign in to Anghami once there).
        // Kept in Pixie's data folder: the install folder (LOCALAPPDATA\Pixie) is cleared by every
        // update, which would sign you out of Anghami each time.
        let local = std::path::PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_default());
        let dir = local.join("com.unidash.desktop").join("anghami-edge");
        let old = local.join("Pixie").join("anghami-edge");
        if !dir.exists() && old.exists() {
            let _ = std::fs::create_dir_all(local.join("com.unidash.desktop"));
            let _ = std::fs::rename(&old, &dir); // move an existing sign-in over
        }
        cmd.arg(format!("--user-data-dir={}", dir.display())).args([
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--no-first-run",
        ]);
    }
    cmd.arg(format!("--app={url}")).spawn().map_err(|e| e.to_string())?;
    for _ in 0..100 {
        std::thread::sleep(std::time::Duration::from_millis(150));
        if let Some(n) = windows_titled("").into_iter().find(|w| {
            // not a browser window, another program, or one of Edge's own popups that opened at the same moment
            // shortcut: another Edge web app opened in the same second still matches, compare its app id if that ever happens
            !before.contains(w) && is_app_title(&text(*w as HWND, false)) && is_edge(*w as HWND) && unsafe { GetWindow(*w as HWND, GW_OWNER) }.is_null()
        }) {
            if id == 2 && music_app().1 != url {
                // the service was switched while this one was starting: close it and open the right one
                CLOSED_MUSIC.store(n, Ordering::SeqCst);
                unsafe { PostMessageW(n as HWND, WM_CLOSE, 0, 0) };
                drop(guard);
                return ensure(id);
            }
            OURS[id].store(n, Ordering::SeqCst);
            remember(id, n);
            return Ok(n);
        }
    }
    Err(format!("{word} window didn't appear"))
}

fn focus(h: isize) {
    unsafe {
        ShowWindow(h as HWND, if IsIconic(h as HWND) != 0 { SW_RESTORE } else { SW_SHOW });
        SetForegroundWindow(h as HWND);
    }
}

/// Separate-window mode: bring back our window (even if hidden), else any open one, else launch one.
pub fn open_separate(id: usize) -> Result<(), String> {
    let id = id_ok(id)?;
    undock(id);
    let h = OURS[id].load(Ordering::SeqCst);
    let existing = if alive(h) { Some(h) } else { windows_titled(if id == 2 { music_app().2 } else { APPS[id].1 }).into_iter().next() };
    focus(match existing {
        Some(h) => h,
        None => ensure(id)?,
    });
    Ok(())
}

/// Shows our window borderless over Pixie's tab area (not a child window: a reparented Chromium
/// window stops painting; restack() keeps it above Pixie).
pub fn dock(app: &AppHandle, id: usize, x: i32, y: i32, w: i32, h: i32, step: i32) -> Result<(), String> {
    let id = id_ok(id)?;
    STEP.store(step.clamp(0, 32), Ordering::SeqCst);
    RECT.lock().unwrap()[id] = (x, y, w, h);
    SHOWN[id].store(true, Ordering::SeqCst);
    let o = ensure(id)? as HWND;
    // Styles are left alone (Chromium mis-lays out its content when they change); the title bar is clipped instead.
    if !DOCKED[id].swap(true, Ordering::SeqCst) {
        set_in_alt_tab(o, false);
        // no Windows 11 outline around the docked app (it drew a line over Pixie's edge)
        use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE};
        let none: u32 = DWMWA_COLOR_NONE;
        unsafe { DwmSetWindowAttribute(o, DWMWA_BORDER_COLOR as u32, &none as *const u32 as _, 4) };
    }
    unsafe { ShowWindow(o, SW_RESTORE) };
    // Window moves run on the main thread (calling them from here can deadlock with it).
    let on_main = |app: &AppHandle| {
        let a = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = reposition(&a);
        });
    };
    on_main(app);
    // Edge restores its own saved bounds just after a hidden window is shown; apply ours again.
    let app = app.clone();
    std::thread::spawn(move || {
        for ms in [250, 700] {
            std::thread::sleep(std::time::Duration::from_millis(ms));
            on_main(&app);
        }
    });
    Ok(())
}

/// Pixie moved or resized: bring the docked app along. When Pixie is only just coming back from the
/// taskbar its docked app is still hidden; out_of_place() shows it once Pixie is up, so it doesn't
/// hang in the air over Pixie's opening animation.
pub fn follow(app: &AppHandle) {
    let minimized = app.get_webview_window("main").is_some_and(|w| w.is_minimized().unwrap_or(false));
    if minimized || shown_docked().is_none_or(|d| unsafe { IsWindowVisible(d as HWND) } != 0) {
        let _ = reposition(app);
    }
}

/// Is the shown docked app missing, or not where Pixie put it? Edge goes back to its own saved size
/// after it was hidden for a while. Checked four times a second.
pub fn out_of_place(app: &AppHandle) -> bool {
    static MISSING: AtomicBool = AtomicBool::new(false);
    static TRIES: Mutex<([i32; 8], u32)> = Mutex::new(([0; 8], 0));
    let (Some(d), Some(win)) = (shown_docked(), app.get_webview_window("main")) else { return false };
    if win.is_minimized().unwrap_or(true) || !win.is_visible().unwrap_or(false) {
        return false;
    }
    if unsafe { IsWindowVisible(d as HWND) } == 0 {
        return MISSING.swap(true, Ordering::SeqCst); // on the second look, when Pixie's animation is over
    }
    MISSING.store(false, Ordering::SeqCst);
    let Some(id) = OURS.iter().position(|o| o.load(Ordering::SeqCst) == d) else { return false };
    let Ok(p) = place(&win, d as HWND, id) else { return false };
    let mut r = windows_sys::Win32::Foundation::RECT { left: 0, top: 0, right: 0, bottom: 0 };
    if unsafe { GetWindowRect(d as HWND, &mut r) } == 0 {
        return false;
    }
    let is = [r.left, r.top, r.right - r.left, r.bottom - r.top];
    keep_trying(&mut TRIES.lock().unwrap(), is, p.outer)
}

/// Not where it should be, and still worth moving: a size Edge refuses is left alone after a few tries.
fn keep_trying(tries: &mut ([i32; 8], u32), is: [i32; 4], want: [i32; 4]) -> bool {
    let now = [is[0], is[1], is[2], is[3], want[0], want[1], want[2], want[3]];
    *tries = if is != want && tries.0 == now { (now, tries.1 + 1) } else { (now, 0) };
    is != want && tries.1 < 5
}

/// Where a docked window goes: its outer rect (x, y, w, h) on screen, and the part of it that shows.
struct Place {
    outer: [i32; 4],
    left: i32,
    cap: i32,
    w: i32,
    h: i32,
}

fn place(win: &tauri::WebviewWindow, d: HWND, id: usize) -> Result<Place, String> {
    let origin = win.inner_position().map_err(|e| e.to_string())?;
    let floor = work_bottom(win.hwnd().map_err(|e| e.to_string())?.0 as HWND);
    let edge_cap = (32.0 * win.scale_factor().unwrap_or(1.0)) as i32;
    let (x, y, w, h) = RECT.lock().unwrap()[id];
    // never reach under the taskbar, even if Pixie itself does
    let h = h.min(floor - origin.y - y);
    let (w, h) = (w.max(50), h.max(50));
    // Trim the window's frame so only its content shows. Apps with a native frame (the
    // Anghami app) report it as non-client area; Edge draws its title bar inside the client
    // area, so it gets a fixed 32 px trim instead.
    let (left, ft, fr, fb) = frame_insets(d);
    // Best: start exactly where the web page starts (below Edge's title bar), so no strip of it shows.
    let cap = if ft < 5 { page_top(d).filter(|t| (5..200).contains(t)).unwrap_or(edge_cap) } else { ft };
    Ok(Place { outer: [origin.x + x - left, origin.y + y - cap, w + left + fr, h + cap + fb], left, cap, w, h })
}

/// Re-applies the last tab rect to every shown docked window (after Pixie moves or resizes).
pub fn reposition(app: &AppHandle) -> Result<(), String> {
    let win = app.get_webview_window("main").ok_or("no window")?;
    if win.is_minimized().unwrap_or(false) {
        hide_shown_docked();
        return Ok(());
    }
    for id in 0..APPS.len() {
        let d = OURS[id].load(Ordering::SeqCst);
        if !alive(d) || !DOCKED[id].load(Ordering::SeqCst) || !SHOWN[id].load(Ordering::SeqCst) {
            continue;
        }
        let Place { outer: [x, y, full_w, full_h], left, cap, w, h } = place(&win, d as HWND, id)?;
        unsafe {
            if IsIconic(d as HWND) != 0 {
                ShowWindowAsync(d as HWND, SW_SHOWNOACTIVATE); // minimized on its own (Win+D): moving it does nothing until it's back
            }
            // No owner link to Pixie: a cross-process owner joins both apps' input queues, so a busy
            // Edge would freeze Pixie. Stacking above Pixie is done by restack() instead.
            // ASYNCWINDOWPOS: don't wait for Edge to process the move.
            SetWindowPos(d as HWND, std::ptr::null_mut(), x, y, full_w, full_h, SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOZORDER | SWP_ASYNCWINDOWPOS);
            draw_frame(d as HWND, false);
            windows_sys::Win32::Graphics::Gdi::SetWindowRgn(d as HWND, stepped_region(left, cap, w, h), 1);
        }
    }
    Ok(())
}

/// Whether Windows itself paints the window's frame and Mica backdrop (Edge turns that on). Both
/// ignore our clip, so left on they draw a title bar strip above the docked app and fill the cut corners.
fn draw_frame(h: HWND, on: bool) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMNCRP_DISABLED, DWMNCRP_USEWINDOWSTYLE, DWMSBT_MAINWINDOW, DWMSBT_NONE, DWMWA_NCRENDERING_POLICY, DWMWA_SYSTEMBACKDROP_TYPE};
    let (policy, backdrop) = if on { (DWMNCRP_USEWINDOWSTYLE, DWMSBT_MAINWINDOW) } else { (DWMNCRP_DISABLED, DWMSBT_NONE) };
    unsafe {
        DwmSetWindowAttribute(h, DWMWA_NCRENDERING_POLICY as u32, &policy as *const _ as _, 4);
        DwmSetWindowAttribute(h, DWMWA_SYSTEMBACKDROP_TYPE as u32, &backdrop as *const _ as _, 4);
    }
}

/// A rectangle whose corners are cut in three square steps, matching the frame drawn in styles.css.
unsafe fn stepped_region(x: i32, y: i32, w: i32, h: i32) -> windows_sys::Win32::Graphics::Gdi::HRGN {
    use windows_sys::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, RGN_OR};
    let s = STEP.load(Ordering::SeqCst);
    unsafe {
        let all = CreateRectRgn(x + 3 * s, y, x + w - 3 * s, y + h);
        for i in 1..=3 {
            let part = CreateRectRgn(x + (3 - i) * s, y + i * s, x + w - (3 - i) * s, y + h - i * s);
            CombineRgn(all, all, part, RGN_OR);
            DeleteObject(part);
        }
        all
    }
}

/// Bottom of the usable screen area (above the taskbar) on the monitor a window is on.
fn work_bottom(h: HWND) -> i32 {
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    let mut m: MONITORINFO = unsafe { std::mem::zeroed() };
    m.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    if unsafe { GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut m) } != 0 { m.rcWork.bottom } else { i32::MAX / 2 }
}

/// Chromium can drop our clip, or turn the Windows-drawn frame back on, when it redraws its own frame.
pub fn clip_lost() -> bool {
    use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, GetWindowRgn, RGN_ERROR};
    let Some(d) = shown_docked() else { return false };
    unsafe {
        let rgn = CreateRectRgn(0, 0, 0, 0);
        let lost = GetWindowRgn(d as HWND, rgn) == RGN_ERROR as i32;
        DeleteObject(rgn);
        use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMSBT_NONE, DWMWA_NCRENDERING_ENABLED, DWMWA_SYSTEMBACKDROP_TYPE};
        let (mut frame, mut backdrop) = (0i32, DWMSBT_NONE);
        DwmGetWindowAttribute(d as HWND, DWMWA_NCRENDERING_ENABLED as u32, &mut frame as *mut i32 as _, 4);
        DwmGetWindowAttribute(d as HWND, DWMWA_SYSTEMBACKDROP_TYPE as u32, &mut backdrop as *mut _ as _, 4);
        (lost || frame != 0 || backdrop != DWMSBT_NONE) && IsWindowVisible(d as HWND) != 0
    }
}

/// Hides our window (docked or not). It keeps running in the background, off the taskbar,
/// and comes back from its tab or the tray menu.
pub fn hide(id: usize) {
    let Ok(id) = id_ok(id) else { return };
    SHOWN[id].store(false, Ordering::SeqCst);
    let d = OURS[id].load(Ordering::SeqCst);
    if alive(d) {
        unsafe { ShowWindow(d as HWND, SW_HIDE) };
    }
}

/// Docked windows hide with their tab whatever the setting; separate ones only when asked.
pub fn hide_docked(id: usize) {
    if id < APPS.len() && DOCKED[id].load(Ordering::SeqCst) {
        hide(id);
    }
}

/// Gives a docked window back to the desktop as a normal (hidden) window.
fn undock(id: usize) {
    SHOWN[id].store(false, Ordering::SeqCst);
    let d = OURS[id].load(Ordering::SeqCst);
    if !DOCKED[id].swap(false, Ordering::SeqCst) || !alive(d) {
        return;
    }
    let dh = d as HWND;
    draw_frame(dh, true);
    blank_link_popup(d, false);
    unsafe {
        ShowWindow(dh, SW_HIDE);
        SetWindowLongPtrW(dh, GWLP_HWNDPARENT, 0);
        windows_sys::Win32::Graphics::Gdi::SetWindowRgn(dh, std::ptr::null_mut(), 0);
        SetWindowPos(dh, HWND_NOTOPMOST, 100, 100, 1100, 750, SWP_FRAMECHANGED | SWP_ASYNCWINDOWPOS);
    }
    set_in_alt_tab(dh, true);
}

/// Docked apps are part of Pixie, so they're kept out of Alt+Tab and the taskbar (otherwise
/// Alt+Tab brings up e.g. Outlook alone instead of Pixie). A tool window is left out of both.
/// The window is hidden while its style changes, which is when Windows re-reads it.
fn set_in_alt_tab(h: HWND, show: bool) {
    unsafe {
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let want = if show {
            (ex & !(WS_EX_TOOLWINDOW as isize)) | WS_EX_APPWINDOW as isize
        } else {
            (ex | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize)
        };
        if want != ex {
            let visible = IsWindowVisible(h) != 0;
            if visible {
                ShowWindow(h, SW_HIDE);
            }
            SetWindowLongPtrW(h, GWL_EXSTYLE, want);
            if visible {
                ShowWindow(h, SW_SHOWNOACTIVATE);
            }
        }
    }
}

/// Pixie's window is closing to the tray: close docked Outlook/WhatsApp, but only hide Anghami
/// so the music keeps playing (it comes back from the Music tab; quitting Pixie closes it).
pub fn close_docked() {
    for id in 0..APPS.len() {
        let d = OURS[id].load(Ordering::SeqCst);
        if DOCKED[id].load(Ordering::SeqCst) && alive(d) {
            if id == 2 { hide(id) } else { close(id) }
        }
    }
}

/// Closes our window for good (the Edge app window quits; next open starts fresh but stays signed in).
pub fn close(id: usize) {
    let Ok(id) = id_ok(id) else { return };
    SHOWN[id].store(false, Ordering::SeqCst);
    DOCKED[id].store(false, Ordering::SeqCst);
    let d = OURS[id].swap(0, Ordering::SeqCst);
    if id == 2 {
        CLOSED_MUSIC.store(d, Ordering::SeqCst);
    }
    if alive(d) {
        // Chromium ignores WM_CLOSE while the window is owned by Pixie; release it first.
        unsafe {
            SetWindowLongPtrW(d as HWND, GWLP_HWNDPARENT, 0);
            PostMessageW(d as HWND, WM_CLOSE, 0, 0);
        }
    }
}

/// Pixie is quitting: close every window it opened (Outlook, WhatsApp, and Anghami so the music stops).
pub fn close_all() {
    for id in 0..APPS.len() {
        close(id);
    }
    // any other window of Pixie's Anghami instance (e.g. from an earlier session)
    for h in anghami_windows() {
        unsafe { PostMessageW(h as HWND, WM_CLOSE, 0, 0) };
    }
}

/// Is this window one of our Outlook / WhatsApp / Anghami windows?
pub fn is_ours(h: isize) -> bool {
    h != 0 && OURS.iter().any(|o| o.load(Ordering::SeqCst) == h)
}

/// The app handle, so launched windows can be remembered across restarts.
static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

fn remember(id: usize, h: isize) {
    if let Some(app) = APP.get() {
        let st = app.state::<crate::AppState>();
        let c = st.db.lock().unwrap();
        let _ = crate::db::put_setting(&c, &format!("web_hwnd_{id}"), &h.to_string());
        if id == 2 {
            // Anghami runs in its own Edge instance: remember that process, so Pixie can find its
            // window again after a restart even if the window handle changed.
            let _ = crate::db::put_setting(&c, "anghami_pid", &window_pid(h as HWND).to_string());
        }
    }
}

fn window_pid(h: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, &mut pid) };
    pid
}

/// Anghami's app windows: titled top-level windows of Pixie's dedicated Anghami Edge process.
fn anghami_windows() -> Vec<isize> {
    let Some(pid) = APP.get().and_then(|a| crate::db::setting(&a.state::<crate::AppState>().db.lock().unwrap(), "anghami_pid")).and_then(|v| v.parse::<u32>().ok()) else {
        return Vec::new();
    };
    struct Ctx(u32, Vec<isize>);
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> i32 {
        let c = unsafe { &mut *(l as *mut Ctx) };
        let style = unsafe { GetWindowLongPtrW(h, GWL_STYLE) } as u32;
        if window_pid(h) == c.0 && text(h, true) == "Chrome_WidgetWin_1" && style & WS_CAPTION != 0 && !text(h, false).is_empty() {
            c.1.push(h as isize);
        }
        1
    }
    let mut c = Ctx(pid, Vec::new());
    unsafe { EnumWindows(Some(cb), &mut c as *mut _ as LPARAM) };
    // the process id could have been reused by another program: only trust Edge
    c.1.into_iter().filter(|h| is_edge(*h as HWND)).collect()
}

/// On start: take back Outlook / WhatsApp / Anghami windows a previous Pixie opened but couldn't
/// close (e.g. it was force-closed). Without this a hidden Anghami keeps playing with no way to
/// reach it; adopted, the Music tab shows it again and Quit closes it.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let st = app.state::<crate::AppState>();
    let c = st.db.lock().unwrap();
    for id in 0..APPS.len() {
        let Some(h) = crate::db::setting(&c, &format!("web_hwnd_{id}")).and_then(|v| v.parse::<isize>().ok()) else { continue };
        // Must still be an Edge window AND look like one of ours: hidden, or still clipped the way
        // Pixie docks it. (A reused handle on a normal browser window is neither, so it's left alone.)
        let ours_looking = unsafe {
            use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, GetWindowRgn, ERROR};
            let rgn = CreateRectRgn(0, 0, 0, 0);
            let clipped = GetWindowRgn(h as HWND, rgn) != ERROR as i32;
            DeleteObject(rgn);
            IsWindowVisible(h as HWND) == 0 || clipped
        };
        if alive(h) && text(h as HWND, true) == "Chrome_WidgetWin_1" && ours_looking && is_edge(h as HWND) {
            OURS[id].store(h, Ordering::SeqCst);
            draw_frame(h as HWND, true);
            unsafe {
                SetWindowLongPtrW(h as HWND, GWLP_HWNDPARENT, 0);
                windows_sys::Win32::Graphics::Gdi::SetWindowRgn(h as HWND, std::ptr::null_mut(), 0);
                let ex = GetWindowLongPtrW(h as HWND, GWL_EXSTYLE);
                SetWindowLongPtrW(h as HWND, GWL_EXSTYLE, (ex & !(WS_EX_TOOLWINDOW as isize)) | WS_EX_APPWINDOW as isize);
                // left over from a crash: not on top any more, tucked away (Anghami keeps playing)
                SetWindowPos(h as HWND, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_HIDEWINDOW | SWP_ASYNCWINDOWPOS);
            }
        }
    }
}

/// Pixie minimized: hide docked windows (they're no longer owned, so they don't follow it).
pub fn hide_shown_docked() {
    for id in 0..APPS.len() {
        let d = OURS[id].load(Ordering::SeqCst);
        if alive(d) && DOCKED[id].load(Ordering::SeqCst) && SHOWN[id].load(Ordering::SeqCst) {
            unsafe { ShowWindow(d as HWND, SW_HIDE) };
        }
    }
}

/// Edge shows a link's address in a small click-through window at the bottom left while you hover it.
/// It reuses that one window, so an empty clip keeps it invisible; `blank: false` brings it back.
pub fn blank_link_popup(docked: isize, blank: bool) {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, GetWindowRgn, SetWindowRgn, NULLREGION};
    struct Ctx(isize, RECT, bool);
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> i32 {
        unsafe {
            let c = &*(l as *const Ctx);
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            let popup = GetWindow(h, GW_OWNER) as isize == c.0
                && GetWindowLongPtrW(h, GWL_EXSTYLE) & WS_EX_TRANSPARENT as isize != 0
                && GetWindowRect(h, &mut r) != 0
                && (r.left - c.1.left).abs() <= 24
                && (r.bottom - c.1.bottom).abs() <= 24;
            if popup {
                let rgn = CreateRectRgn(0, 0, 0, 0);
                let blanked = GetWindowRgn(h, rgn) == NULLREGION as i32;
                if c.2 && !blanked {
                    SetWindowRgn(h, rgn, 1); // Windows owns rgn from here
                } else {
                    DeleteObject(rgn);
                    if !c.2 {
                        SetWindowRgn(h, std::ptr::null_mut(), 1);
                    }
                }
            }
        }
        1
    }
    unsafe {
        let mut c = Ctx(docked, std::mem::zeroed(), blank);
        if GetWindowRect(docked as HWND, &mut c.1) != 0 {
            let thread = GetWindowThreadProcessId(docked as HWND, std::ptr::null_mut());
            EnumThreadWindows(thread, Some(cb), &mut c as *mut _ as LPARAM);
        }
    }
}

/// Keeps the docked app's link popup blank: Edge drops the clip whenever it resizes the popup, so
/// react to its show and resize events too. Main thread only (events arrive on the hooking thread).
pub fn watch_link_popup(docked: isize) {
    use std::sync::atomic::AtomicU32;
    use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    static THREAD: AtomicU32 = AtomicU32::new(0);
    static HOOK: AtomicIsize = AtomicIsize::new(0);
    unsafe extern "system" fn changed(_: HWINEVENTHOOK, _: u32, h: HWND, object: i32, _: i32, _: u32, _: u32) {
        if object == OBJID_WINDOW {
            if let Some(d) = shown_docked().filter(|d| unsafe { GetWindow(h, GW_OWNER) } as isize == *d) {
                blank_link_popup(d, true);
            }
        }
    }
    unsafe {
        let mut pid = 0;
        let thread = GetWindowThreadProcessId(docked as HWND, &mut pid);
        if thread != 0 && THREAD.swap(thread, Ordering::SeqCst) != thread {
            let hook = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_LOCATIONCHANGE, std::ptr::null_mut(), Some(changed), pid, thread, WINEVENT_OUTOFCONTEXT);
            let old = HOOK.swap(hook as isize, Ordering::SeqCst);
            if old != 0 {
                UnhookWinEvent(old as HWINEVENTHOOK);
            }
        }
    }
    blank_link_popup(docked, true);
}

/// Is this window the shown docked app, or one of its own menus or dialogs?
pub fn is_docked_front(h: isize) -> bool {
    h != 0 && shown_docked().is_some_and(|d| d == h || unsafe { GetAncestor(h as HWND, GA_ROOTOWNER) } as isize == d)
}

/// The docked window currently shown over Pixie, if any.
pub fn shown_docked() -> Option<isize> {
    (0..APPS.len()).map(|id| OURS[id].load(Ordering::SeqCst)).zip(0..APPS.len()).find_map(|(d, id)| {
        (alive(d) && DOCKED[id].load(Ordering::SeqCst) && SHOWN[id].load(Ordering::SeqCst)).then_some(d)
    })
}

/// Keep the shown docked window above Pixie while Pixie is in front, and let other apps cover
/// it otherwise. Never waits on Edge.
pub fn restack(pixie_front: bool, pixie: isize) {
    let Some(d) = shown_docked() else { return };
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
    unsafe {
        if pixie_front {
            SetWindowPos(d as HWND, HWND_TOPMOST, 0, 0, 0, 0, flags);
        } else if GetWindowLongPtrW(d as HWND, GWL_EXSTYLE) & WS_EX_TOPMOST as isize != 0 {
            // Another app came forward (Alt+Tab, taskbar). NOTOPMOST alone would leave it above that
            // app, so tuck it in right above Pixie instead: whatever covers Pixie covers it too.
            SetWindowPos(d as HWND, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
            let above = GetWindow(pixie as HWND, GW_HWNDPREV);
            let after = if above.is_null() || above as isize == d { HWND_TOP } else { above };
            SetWindowPos(d as HWND, after, 0, 0, 0, 0, flags);
        }
    }
}

/// Pixels from the window's top to the web page inside it (Chromium's page child window).
fn page_top(h: HWND) -> Option<i32> {
    use windows_sys::Win32::Foundation::RECT;
    struct Ctx(i32);
    unsafe extern "system" fn cb(c: HWND, l: LPARAM) -> i32 {
        if text(c, true) == "Chrome_RenderWidgetHostHWND" {
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if unsafe { GetWindowRect(c, &mut r) } != 0 && r.bottom - r.top > 100 {
                let ctx = unsafe { &mut *(l as *mut Ctx) };
                ctx.0 = ctx.0.min(r.top);
                return 0;
            }
        }
        1
    }
    let mut wr = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    if unsafe { GetWindowRect(h, &mut wr) } == 0 {
        return None;
    }
    let mut c = Ctx(i32::MAX);
    unsafe { EnumChildWindows(h, Some(cb), &mut c as *mut _ as LPARAM) };
    (c.0 != i32::MAX).then(|| c.0 - wr.top)
}

/// Distance from the window's outer edges to its client area (left, top, right, bottom), in px.
/// Reads window state only, so it never waits on the other app.
fn frame_insets(h: HWND) -> (i32, i32, i32, i32) {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::ClientToScreen;
    let mut wr = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    let mut cr = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    let mut tl = POINT { x: 0, y: 0 };
    unsafe {
        if GetWindowRect(h, &mut wr) == 0 || GetClientRect(h, &mut cr) == 0 || ClientToScreen(h, &mut tl) == 0 {
            return (0, 0, 0, 0);
        }
    }
    let (l, t) = (tl.x - wr.left, tl.y - wr.top);
    let r = (wr.right - wr.left) - l - (cr.right - cr.left);
    let b = (wr.bottom - wr.top) - t - (cr.bottom - cr.top);
    (l.max(0), t.max(0), r.max(0), b.max(0))
}


/// Is this window owned by Microsoft Edge (the only browser Pixie opens its apps in)?
fn is_edge(h: HWND) -> bool {
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, &mut pid) };
    let p = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if p.is_null() {
        return false;
    }
    let mut buf = [0u16; 512];
    let mut n = buf.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(p, 0, buf.as_mut_ptr(), &mut n) } != 0;
    unsafe { windows_sys::Win32::Foundation::CloseHandle(p) };
    ok && String::from_utf16_lossy(&buf[..n as usize]).to_lowercase().ends_with("\\msedge.exe")
}

/// "My courses" on the user's Moodle site, built from the host of their saved calendar link
/// (only the host is used; the private token in that link never leaves the secret store).
pub fn moodle_home() -> Option<String> {
    let link = crate::secret_get("moodle_url")?;
    let u = reqwest::Url::parse(&link).ok()?;
    Some(format!("https://{}/my/courses.php", u.host_str()?))
}

/// Top-level Edge/Chromium windows whose title contains `word`, hidden ones included.
fn edge_windows_any_titled(word: &str) -> Vec<isize> {
    struct Ctx<'a>(&'a str, Vec<isize>);
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> i32 {
        let c = unsafe { &mut *(l as *mut Ctx) };
        let style = unsafe { GetWindowLongPtrW(h, GWL_STYLE) } as u32;
        if text(h, true) == "Chrome_WidgetWin_1" && style & WS_CAPTION != 0 && text(h, false).contains(c.0) {
            c.1.push(h as isize);
        }
        1
    }
    let mut c = Ctx(word, Vec::new());
    unsafe { EnumWindows(Some(cb), &mut c as *mut _ as LPARAM) };
    c.1
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Graphics::Gdi::{DeleteObject, PtInRegion};

    #[test]
    fn normal_browser_windows_are_not_apps() {
        assert!(is_app_title("open.spotify.com_/"));
        assert!(is_app_title("Mail - Outlook"));
        assert!(!is_app_title("New tab - Personal - Microsoft\u{200b} Edge"));
        assert!(!is_app_title(""));
    }

    #[test]
    fn a_moved_docked_app_is_put_back_but_not_forever() {
        let (right, wrong) = ([10, 20, 800, 600], [0, 0, 1100, 750]);
        let mut t = ([0; 8], 0);
        assert!(!keep_trying(&mut t, right, right));
        assert_eq!((0..10).filter(|_| keep_trying(&mut t, wrong, right)).count(), 5);
        assert!(!keep_trying(&mut t, right, right));
        assert!(keep_trying(&mut t, wrong, right), "a later jump is fixed again");
    }

    #[test]
    fn corners_are_cut_in_steps() {
        STEP.store(5, Ordering::SeqCst);
        unsafe {
            let r = stepped_region(10, 20, 200, 100);
            let inside = |x: i32, y: i32| PtInRegion(r, 10 + x, 20 + y) != 0;
            for (x, y) in [(15, 0), (10, 5), (5, 10), (0, 15), (199, 50), (100, 99), (184, 0), (0, 84)] {
                assert!(inside(x, y), "{x},{y} should show");
            }
            for (x, y) in [(14, 0), (9, 5), (4, 10), (0, 14), (185, 0), (0, 85), (199, 99), (200, 50)] {
                assert!(!inside(x, y), "{x},{y} should be cut");
            }
            DeleteObject(r);
        }
    }
}
