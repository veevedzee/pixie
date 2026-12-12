//! Uni email via Microsoft Graph (auth code + PKCE, device-code fallback), with an IMAP XOAUTH2 fallback.
use crate::{db, moodle_sync::html_to_text, secret_del, secret_get, secret_set, AppState};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use futures_util::TryStreamExt;
use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const GRAPH_SCOPE: &str = "openid profile offline_access https://graph.microsoft.com/Mail.Read";
const IMAP_SCOPE: &str = "offline_access https://outlook.office.com/IMAP.AccessAsUser.All";
const REFRESH_KEY: &str = "ms_refresh_token";
pub const OUTLOOK_WEB: &str = "https://outlook.office.com/mail/";

#[derive(Serialize)]
pub struct Email {
    from_name: String,
    from_address: String,
    subject: String,
    received: i64,
    is_read: bool,
    preview: String,
    link: String,
}

fn es(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn rand_b64(n: usize) -> String {
    let bytes: Vec<u8> = (0..n).map(|_| rand::random::<u8>()).collect();
    URL_SAFE_NO_PAD.encode(bytes)
}

fn config(st: &AppState) -> Result<(String, String), String> {
    let c = st.db.lock().unwrap();
    let cid = db::setting(&c, "ms_client_id").unwrap_or_default().trim().to_string();
    if cid.is_empty() {
        return Err("Enter a Client ID first (see docs/azure-setup.md).".into());
    }
    let tenant = db::setting(&c, "ms_tenant_id").map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    Ok((cid, tenant.unwrap_or_else(|| "organizations".into())))
}

fn authority(tenant: &str) -> String {
    format!("https://login.microsoftonline.com/{tenant}/oauth2/v2.0")
}

/// Turn an Entra error into something the Settings page can act on.
fn explain(v: &Value) -> String {
    let desc = v["error_description"].as_str().or(v["error"].as_str()).unwrap_or("Unknown error");
    let first = desc.lines().next().unwrap_or(desc);
    if ["AADSTS65001", "AADSTS90094", "AADSTS90093", "AADSTS50105", "AADSTS65004"].iter().any(|c| desc.contains(c)) {
        format!("consent_blocked: {first}")
    } else if v["error"] == "invalid_grant" {
        format!("signed_out: {first}")
    } else {
        first.to_string()
    }
}

async fn token_request(st: &AppState, tenant: &str, form: &[(&str, &str)]) -> Result<Value, String> {
    st.http
        .post(format!("{}/token", authority(tenant)))
        .form(form)
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e.without_url()))?
        .json::<Value>()
        .await
        .map_err(es)
}

fn store_tokens(st: &AppState, v: &Value) -> Result<String, String> {
    if let Some(rt) = v["refresh_token"].as_str() {
        secret_set(REFRESH_KEY, rt)?;
    }
    if let Some(account) = v["id_token"]
        .as_str()
        .and_then(|t| t.split('.').nth(1))
        .and_then(|p| URL_SAFE_NO_PAD.decode(p.trim_end_matches('=')).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|claims| claims["preferred_username"].as_str().map(String::from))
    {
        let _ = db::put_setting(&st.db.lock().unwrap(), "ms_account", &account);
    }
    v["access_token"].as_str().map(String::from).ok_or_else(|| explain(v))
}

async fn access_token(st: &AppState, scope: &str) -> Result<String, String> {
    let (cid, tenant) = config(st)?;
    let rt = secret_get(REFRESH_KEY).ok_or("signed_out")?;
    let v = token_request(
        st,
        &tenant,
        &[("client_id", &cid), ("grant_type", "refresh_token"), ("refresh_token", &rt), ("scope", scope)],
    )
    .await?;
    store_tokens(st, &v)
}

#[tauri::command]
pub async fn ms_sign_in(app: AppHandle, st: State<'_, AppState>) -> Result<String, String> {
    let (cid, tenant) = config(&st)?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(es)?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(es)?.port());
    let verifier = rand_b64(48);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = rand_b64(16);
    let url = Url::parse_with_params(
        &format!("{}/authorize", authority(&tenant)),
        &[
            ("client_id", cid.as_str()),
            ("response_type", "code"),
            ("redirect_uri", &redirect),
            ("response_mode", "query"),
            ("scope", GRAPH_SCOPE),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
            ("prompt", "select_account"),
        ],
    )
    .map_err(es)?;
    app.opener().open_url(url.as_str(), None::<&str>).map_err(es)?;

    // Wait for the browser to hit the loopback redirect (ignore stray connections like favicon/preconnect).
    let params = tokio::time::timeout(Duration::from_secs(300), async {
        loop {
            let (mut sock, _) = listener.accept().await.map_err(es)?;
            let mut buf = vec![0u8; 16384];
            let n = match tokio::time::timeout(Duration::from_secs(5), sock.read(&mut buf)).await {
                Ok(Ok(n)) => n,
                _ => continue,
            };
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let path = req.split_whitespace().nth(1).unwrap_or("/");
            let u = Url::parse(&format!("http://127.0.0.1{path}")).map_err(es)?;
            let q: std::collections::HashMap<String, String> = u.query_pairs().into_owned().collect();
            if !q.contains_key("code") && !q.contains_key("error") {
                let _ = sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                continue;
            }
            let body = "<!doctype html><meta charset=utf-8><title>Pixie</title><body style=\"font:16px Segoe UI,sans-serif;padding:3rem\">Done. You can close this tab and go back to Pixie.";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            return Ok::<_, String>(q);
        }
    })
    .await
    .map_err(|_| "Sign-in timed out. Try again, or use the device code option.".to_string())??;

    if params.contains_key("error") {
        return Err(explain(&serde_json::json!({
            "error": params.get("error"),
            "error_description": params.get("error_description"),
        })));
    }
    if params.get("state") != Some(&state) {
        return Err("Sign-in response didn't match this request. Try again.".into());
    }
    let code = &params["code"];
    let v = token_request(
        &st,
        &tenant,
        &[
            ("client_id", &cid),
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
            ("scope", GRAPH_SCOPE),
        ],
    )
    .await?;
    store_tokens(&st, &v)?;
    Ok(db::setting(&st.db.lock().unwrap(), "ms_account").unwrap_or_default())
}

/// Device code flow, step 1: returns user_code, verification_uri, device_code, interval, message.
#[tauri::command]
pub async fn ms_device_start(st: State<'_, AppState>) -> Result<Value, String> {
    let (cid, tenant) = config(&st)?;
    let v: Value = st
        .http
        .post(format!("{}/devicecode", authority(&tenant)))
        .form(&[("client_id", cid.as_str()), ("scope", GRAPH_SCOPE)])
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e.without_url()))?
        .json()
        .await
        .map_err(es)?;
    if v["device_code"].is_string() { Ok(v) } else { Err(explain(&v)) }
}

/// Device code flow, step 2: poll until the user finishes in the browser.
#[tauri::command]
pub async fn ms_device_poll(st: State<'_, AppState>, device_code: String, interval: u64) -> Result<String, String> {
    let (cid, tenant) = config(&st)?;
    let mut wait = interval.clamp(1, 30);
    let deadline = std::time::Instant::now() + Duration::from_secs(900);
    while std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_secs(wait)).await;
        let v = token_request(
            &st,
            &tenant,
            &[
                ("client_id", cid.as_str()),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("device_code", &device_code),
            ],
        )
        .await?;
        match v["error"].as_str() {
            Some("authorization_pending") => {}
            Some("slow_down") => wait += 5,
            Some(_) => return Err(explain(&v)),
            None => {
                store_tokens(&st, &v)?;
                return Ok(db::setting(&st.db.lock().unwrap(), "ms_account").unwrap_or_default());
            }
        }
    }
    Err("The code expired. Start again.".into())
}

#[tauri::command]
pub fn ms_sign_out(st: State<AppState>) -> Result<(), String> {
    secret_del(REFRESH_KEY);
    db::put_setting(&st.db.lock().unwrap(), "ms_account", "").map_err(es)
}

#[tauri::command]
pub fn ms_signed_in() -> bool {
    secret_get(REFRESH_KEY).is_some()
}

#[tauri::command]
pub async fn get_recent_emails(st: State<'_, AppState>, limit: usize) -> Result<Vec<Email>, String> {
    let limit = limit.clamp(1, 50);
    let token = access_token(&st, GRAPH_SCOPE).await?;
    let url = Url::parse_with_params(
        "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages",
        &[
            ("$top", limit.to_string().as_str()),
            ("$select", "from,subject,receivedDateTime,isRead,bodyPreview,webLink"),
            ("$orderby", "receivedDateTime desc"),
        ],
    )
    .map_err(es)?;
    let resp = st
        .http
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e.without_url()))?;
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        // Graph Mail.Read blocked by the tenant: try IMAP with the same sign-in.
        return imap_fetch(&st, limit).await.map_err(|e| format!("Graph access was refused and IMAP failed too: {e}"));
    }
    let v: Value = resp.error_for_status().map_err(|e| e.without_url().to_string())?.json().await.map_err(es)?;
    Ok(v["value"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or_default()
        .iter()
        .map(|m| Email {
            from_name: m["from"]["emailAddress"]["name"].as_str().unwrap_or("").into(),
            from_address: m["from"]["emailAddress"]["address"].as_str().unwrap_or("").into(),
            subject: m["subject"].as_str().unwrap_or("(no subject)").into(),
            received: m["receivedDateTime"]
                .as_str()
                .and_then(|d| chrono::DateTime::parse_from_rfc3339(d).ok())
                .map(|d| d.timestamp())
                .unwrap_or(0),
            is_read: m["isRead"].as_bool().unwrap_or(true),
            preview: m["bodyPreview"].as_str().unwrap_or("").chars().take(200).collect(),
            link: m["webLink"].as_str().filter(|l| l.starts_with("https://")).unwrap_or(OUTLOOK_WEB).into(),
        })
        .collect())
}

struct XOAuth2(String);
impl async_imap::Authenticator for &XOAuth2 {
    type Response = String;
    fn process(&mut self, _: &[u8]) -> String {
        self.0.clone()
    }
}

async fn imap_fetch(st: &AppState, limit: usize) -> Result<Vec<Email>, String> {
    use tokio_rustls::rustls::{pki_types::ServerName, ClientConfig, RootCertStore};
    let user = db::setting(&st.db.lock().unwrap(), "ms_account").filter(|a| !a.is_empty()).ok_or("signed_out")?;
    let token = access_token(st, IMAP_SCOPE).await?;
    let host = "outlook.office365.com";
    let roots = RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    let tls = tokio_rustls::TlsConnector::from(Arc::new(
        ClientConfig::builder().with_root_certificates(roots).with_no_client_auth(),
    ));
    let tcp = tokio::net::TcpStream::connect((host, 993)).await.map_err(es)?;
    let stream = tls.connect(ServerName::try_from(host).map_err(es)?, tcp).await.map_err(es)?;
    let mut client = async_imap::Client::new(stream);
    client.read_response().await.map_err(es)?; // server greeting
    let auth = XOAuth2(format!("user={user}\x01auth=Bearer {token}\x01\x01"));
    let mut s = client.authenticate("XOAUTH2", &auth).await.map_err(|(e, _)| e.to_string())?;
    let exists = s.select("INBOX").await.map_err(es)?.exists;
    let mut out = Vec::new();
    if exists > 0 {
        let from = exists.saturating_sub(limit as u32 - 1).max(1);
        let msgs: Vec<_> = s
            .fetch(format!("{from}:{exists}"), "(FLAGS INTERNALDATE ENVELOPE BODY.PEEK[TEXT]<0.2000>)")
            .await
            .map_err(es)?
            .try_collect()
            .await
            .map_err(es)?;
        let txt = |b: Option<&std::borrow::Cow<[u8]>>| b.map(|b| String::from_utf8_lossy(b).to_string()).unwrap_or_default();
        for m in msgs.iter().rev() {
            let env = m.envelope();
            let addr = env.and_then(|e| e.from.as_ref()).and_then(|f| f.first());
            // shortcut: RFC 2047 encoded subjects and multipart bodies are shown raw-ish; Graph is the main path.
            let body = m.text().map(|b| html_to_text(&String::from_utf8_lossy(b))).unwrap_or_default();
            out.push(Email {
                from_name: txt(addr.and_then(|a| a.name.as_ref())),
                from_address: format!(
                    "{}@{}",
                    txt(addr.and_then(|a| a.mailbox.as_ref())),
                    txt(addr.and_then(|a| a.host.as_ref()))
                ),
                subject: txt(env.and_then(|e| e.subject.as_ref())),
                received: m.internal_date().map(|d| d.timestamp()).unwrap_or(0),
                is_read: m.flags().any(|f| matches!(f, async_imap::types::Flag::Seen)),
                preview: body.chars().take(200).collect(),
                link: OUTLOOK_WEB.into(),
            });
        }
    }
    let _ = s.logout().await;
    Ok(out)
}
