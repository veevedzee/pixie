<p align="center"><img src="docs/banner.png" alt="Pixie: your uni life in one window. Five pixel foxes study, read, nap and drink coffee under a crescent moon." width="100%"></p>

# Pixie

A local-first Windows desktop app for uni life. Moodle deadlines, your timetable, a study timer, Outlook, WhatsApp and music, all in one window, with a pixel-art fox for company.

Built with [Tauri 2](https://tauri.app) (Rust) and plain HTML, CSS and JavaScript. No account, no server, no tracking: your data stays in one file on your PC.

[![Pixie in 20 seconds (click for the video with sound)](docs/pixie-demo.gif)](docs/pixie-demo.mp4)

![Pixie's Today tab: the current class, the rest of the day with planned study hours, what's due soon and the study plan](docs/screenshots/today.png)

| Calendar | Grades: what you need on the final |
|---|---|
| ![Month calendar with deadlines, classes and the Up next list](docs/screenshots/calendar.png) | ![Grades tab with coursework marks and the final mark needed for each letter](docs/screenshots/grades.png) |

| Weekly schedule | Focus: study timer, tests and history |
|---|---|
| ![Week schedule](docs/screenshots/schedule.png) | ![Focus tab](docs/screenshots/focus.png) |

![Settings, Tabs section: turn off the tabs you don't use](docs/screenshots/settings.png)

<sub>Screenshots use made-up courses and events.</sub>

## Features

- **Today**: your current and next class, what's due soon, the weather and today's study plan on one page.
- **Automatic study plan**: Pixie finds free hours before each deadline and test, and reminds you when it's time to study.
- **Calendar** with month, week and agenda views. Syncs your Moodle deadlines and lets you add your own events, with checklists inside events.
- **Quick add**: type `ECE212 quiz thu 10am` and it becomes an event.
- **Schedule**: your weekly class timetable.
- **Focus**: a study timer with history, weekly chart, streaks and time per course, an exam countdown, and an "Add a test" card.
- **Grades**: type your coursework mark out of 60 and see what you need on the final (out of 40) for each grade, plus GPA and attendance.
- **Inbox, WhatsApp, Courses and Music** tabs that dock Outlook on the web, WhatsApp Web, Moodle and your music app (Anghami, Spotify or Apple Music) inside Pixie (as Microsoft Edge app windows).
- **Mini player** for what's playing, with play/pause/skip. F8 hides it or brings it back.
- **Weather** with rain and storm alerts (Open-Meteo, no key needed).
- **Morning briefing**: one notification with today's classes, what's due and the weather.
- **Notifications** for new Moodle items, deadlines (3 days, 24 hours and 3 hours ahead) and classes.
- **Three themes** (Pumpkin Harvest, Liquid Glass, Minimal Slate), **Fox mode**, and desktop pets.
- Turn off any tab you don't use in **Settings → Tabs**.
- Lives in the system tray and can start with Windows.

## Try it in your browser

**[Open the web demo](https://veevedzee.github.io/pixie/)**: Today page, study plan, calendar, schedule, grades, quick add, checklists, study timer and history, test countdowns, weather, themes, Fox mode and pets, on a computer or phone.

It's a demo. Your events are saved only in that browser (no account, nothing uploaded), and it starts with a made-up example week. Moodle sync, Outlook, WhatsApp, music apps, the mini player, the tray and Windows notifications are only in the Windows app. The web demo is built from the same `src/` frontend by `web/build.py`, with `web/backend.js` standing in for the Rust backend.

## Install

Download `Pixie-setup.exe` from the [Releases](../../releases) page and run it.

The build is not code-signed, so Windows SmartScreen may warn you: click **More info → Run anyway**.

## Setup

1. **Moodle:** in Moodle open *Calendar → Export calendar*, choose *All events* and *Recent and upcoming*, copy the calendar URL, then paste it in **Settings → Calendar** and press *Test & sync now*.
2. **Outlook / WhatsApp / Music:** open their tab and sign in once inside the window. Pixie keeps you signed in. Choose Anghami, Spotify or Apple Music in **Settings → Web apps**.
3. Optional: the in-app email preview needs an Azure app registration your university approves. See [docs/azure-setup.md](docs/azure-setup.md).

## Privacy

- Events, settings and study history are stored in `%APPDATA%\com.unidash.desktop\unidash.db`. Back it up by copying that file while Pixie is closed.
- Your Moodle link and Microsoft sign-in are stored in **Windows Credential Manager**, never in the database or the code.
- Pixie only talks to your Moodle, Microsoft (if you sign in), Open-Meteo for weather, and the web apps you open.

## Build from source

Requirements:

1. Rust with the MSVC toolchain: <https://rustup.rs>
2. Visual Studio Build Tools with **Desktop development with C++**
3. WebView2 runtime (already on Windows 10/11)
4. `cargo install tauri-cli --version "^2" --locked`

> The project path must not contain an apostrophe: Windows' resource compiler fails on it.

```powershell
cd src-tauri
cargo tauri dev      # run in development
cargo test           # tests (Moodle sync uses tests/fixtures/moodle.ics)
cargo tauri build    # installers in src-tauri/target/release/bundle/
```

## Project layout

```
src/                  frontend (HTML/CSS/JS, no build step)
  app.js              tabs, calendar, focus, settings
  fox.js, pets.js     Fox mode and desktop pets
  mini.html, mini.js  mini player window
  quickadd.js         quick-add parser
src-tauri/src/
  lib.rs              tray, window, commands
  db.rs               SQLite schema and migrations
  moodle_sync.rs      Moodle calendar sync and notifications
  outlook_win.rs      docking Edge app windows into Pixie
  media.rs            now playing via Windows media controls
  focus.rs            study timer and history
  plan.rs             automatic study plan and deadline reminders
  weather.rs          weather and alerts
  outlook.rs          Microsoft Graph sign-in (optional)
docs/                 Azure setup, banner.py and the scripts that draw the pixel art
tests/fixtures/       sample Moodle calendar
```

## Licence

[MIT](LICENSE). Pixie is not affiliated with Moodle, Microsoft, WhatsApp, Anghami, Spotify or Apple.

Demo video music: "Happy Beats / Business Moves Vol. 9" by Sascha Ende ([ende.app](https://ende.app/en)), CC BY 4.0.
