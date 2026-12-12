//! Weather from Open-Meteo (free, no account or key). Only the city name / its coordinates are sent.
//! Warnings (rain, storms, strong wind, extreme heat, fog, snow) come from the next 24 h of the hourly forecast.
use crate::{db, AppState};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

#[derive(Serialize, Debug, PartialEq)]
pub struct Warning {
    pub kind: &'static str,
    pub at: String, // local "YYYY-MM-DDTHH:MM" of the first hour it applies
    pub text: String,
}

/// Scans hourly data (Open-Meteo shape) from `now_local` ("YYYY-MM-DDTHH:MM") for the next 24 hours.
pub fn warnings(hourly: &Value, now_local: &str) -> Vec<Warning> {
    let arr = |k: &str| hourly[k].as_array().cloned().unwrap_or_default();
    let (time, code, prob, gust, temp) = (arr("time"), arr("weather_code"), arr("precipitation_probability"), arr("wind_gusts_10m"), arr("temperature_2m"));
    let start = time.iter().position(|t| t.as_str().unwrap_or("") >= &now_local[..13.min(now_local.len())]).unwrap_or(0);
    let mut out: Vec<Warning> = Vec::new();
    let mut add = |kind: &'static str, at: &str, text: String| {
        if !out.iter().any(|w| w.kind == kind) {
            out.push(Warning { kind, at: at.to_string(), text });
        }
    };
    for i in start..(start + 24).min(time.len()) {
        let at = time[i].as_str().unwrap_or("");
        let hour = at.get(11..16).unwrap_or("");
        let day = if at.get(..10) == now_local.get(..10) { "today" } else { "tomorrow" };
        let c = code.get(i).and_then(Value::as_i64).unwrap_or(0);
        let p = prob.get(i).and_then(Value::as_i64).unwrap_or(0);
        let g = gust.get(i).and_then(Value::as_f64).unwrap_or(0.0);
        let t = temp.get(i).and_then(Value::as_f64).unwrap_or(0.0);
        if matches!(c, 95..=99) {
            add("storm", at, format!("Thunderstorm expected {day} around {hour}"));
        }
        if matches!(c, 51..=67 | 80..=82) || p >= 60 {
            add("rain", at, format!("Rain likely {day} from about {hour} ({p}% chance)"));
        }
        if matches!(c, 71..=77 | 85 | 86) {
            add("snow", at, format!("Snow expected {day} around {hour}"));
        }
        if g >= 60.0 {
            add("wind", at, format!("Strong wind gusts up to {g:.0} km/h {day} around {hour}"));
        }
        if t >= 40.0 {
            add("heat", at, format!("Extreme heat: {t:.0}Â°C {day} around {hour}"));
        }
        if matches!(c, 45 | 48) {
            add("fog", at, format!("Fog {day} around {hour}, take care on the road"));
        }
    }
    out
}

async fn get_json(st: &AppState, url: &str) -> Result<Value, String> {
    st.http
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Weather service unreachable: {}", e.without_url()))?
        .json()
        .await
        .map_err(|e| e.to_string())
}

fn place(c: &rusqlite::Connection) -> Option<(String, f64, f64)> {
    let name = db::setting(c, "weather_place")?;
    let lat = db::setting(c, "weather_lat")?.parse().ok()?;
    let lon = db::setting(c, "weather_lon")?.parse().ok()?;
    Some((name, lat, lon))
}

#[derive(Serialize)]
pub struct Report {
    place: String,
    forecast: Value,
    warnings: Vec<Warning>,
}

async fn fetch(app: &AppHandle) -> Result<Report, String> {
    let st = app.state::<AppState>();
    let (name, lat, lon) = place(&st.db.lock().unwrap()).ok_or("no_city")?;
    let url = format!(
        "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}\
         &current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day\
         &hourly=temperature_2m,precipitation_probability,weather_code,wind_gusts_10m\
         &daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset\
         &forecast_days=4&timezone=auto"
    );
    let forecast = get_json(&st, &url).await?;
    let now_local = forecast["current"]["time"].as_str().unwrap_or("").to_string();
    let warnings = warnings(&forecast["hourly"], &now_local);
    Ok(Report { place: name, forecast, warnings })
}

#[tauri::command]
pub async fn weather_get(app: AppHandle) -> Result<Report, String> {
    fetch(&app).await
}

/// Looks the city up and saves it. Returns the resolved name, e.g. "Giza, Egypt".
#[tauri::command]
pub async fn weather_set_city(app: AppHandle, city: String) -> Result<String, String> {
    let city = city.trim();
    if city.is_empty() || city.len() > 80 {
        return Err("Enter a city name".into());
    }
    let st = app.state::<AppState>();
    let url = reqwest::Url::parse_with_params("https://geocoding-api.open-meteo.com/v1/search", &[("name", city), ("count", "1"), ("language", "en")])
        .map_err(|e| e.to_string())?;
    let r = get_json(&st, url.as_str()).await?;
    let hit = r["results"].get(0).ok_or_else(|| format!("Couldn't find \"{city}\""))?;
    let name = [hit["name"].as_str(), hit["country"].as_str()].into_iter().flatten().collect::<Vec<_>>().join(", ");
    let c = st.db.lock().unwrap();
    for (k, v) in [("weather_place", name.clone()), ("weather_lat", hit["latitude"].to_string()), ("weather_lon", hit["longitude"].to_string())] {
        db::put_setting(&c, k, &v).map_err(|e| e.to_string())?;
    }
    Ok(name)
}

/// Hourly: one notification per kind of warning per day.
pub async fn background_loop(app: AppHandle) {
    let cancel = app.state::<AppState>().cancel.clone();
    loop {
        let on = db::setting(&app.state::<AppState>().db.lock().unwrap(), "weather_alerts").as_deref() != Some("0");
        if on {
            if let Ok(rep) = fetch(&app).await {
                let st = app.state::<AppState>();
                for w in rep.warnings {
                    let key = format!("{}@{}", w.kind, &w.at[..10.min(w.at.len())]);
                    let sent = db::setting(&st.db.lock().unwrap(), "weather_sent").unwrap_or_default();
                    if sent.split(',').any(|k| k == key) {
                        continue;
                    }
                    if app.notification().builder().title(format!("Weather warning: {}", rep.place)).body(&w.text).show().is_ok() {
                        // keep only the most recent keys
                        let mut keys: Vec<&str> = sent.split(',').filter(|k| !k.is_empty()).collect();
                        keys.push(&key);
                        let keep = keys[keys.len().saturating_sub(20)..].join(",");
                        let _ = db::put_setting(&st.db.lock().unwrap(), "weather_sent", &keep);
                    }
                }
            }
        }
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(3600)) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_rain_storm_wind_once_each() {
        let hourly = json!({
            "time": ["2026-11-25T13:00", "2026-11-25T14:00", "2026-11-25T15:00", "2026-11-26T09:00"],
            "weather_code": [0, 61, 95, 63],
            "precipitation_probability": [0, 70, 80, 90],
            "wind_gusts_10m": [10, 20, 65, 30],
            "temperature_2m": [25, 22, 21, 19]
        });
        let w = warnings(&hourly, "2026-11-25T13:30");
        let kinds: Vec<_> = w.iter().map(|w| w.kind).collect();
        assert_eq!(kinds, ["rain", "storm", "wind"]);
        assert!(w[0].text.contains("today") && w[0].text.contains("14:00"));
        assert!(warnings(&json!({"time": ["2026-11-25T13:00"], "weather_code": [0]}), "2026-11-25T13:00").is_empty());
    }
}

/// One line for the morning briefing, e.g. "Giza: 24° / 14°, rain likely" (None if no city set).
pub async fn summary(app: &AppHandle) -> Option<String> {
    let rep = fetch(app).await.ok()?;
    let d = &rep.forecast["daily"];
    let hi = d["temperature_2m_max"][0].as_f64()?;
    let lo = d["temperature_2m_min"][0].as_f64()?;
    let rain = d["precipitation_probability_max"][0].as_i64().unwrap_or(0);
    let city = rep.place.split(',').next().unwrap_or("").trim().to_string();
    let mut s = format!("{city}: {hi:.0}° / {lo:.0}°");
    if rain >= 50 {
        s.push_str(&format!(", {rain}% chance of rain"));
    }
    if let Some(w) = rep.warnings.first() {
        s.push_str(&format!(" ({})", w.text));
    }
    Some(s)
}
