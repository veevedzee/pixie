# Azure app registration (for the Outlook inbox)

Pixie reads your uni mail through Microsoft Graph. Microsoft requires an app registration for that. It's free and takes about five minutes. One registration works for you and your friends.

1. Go to <https://portal.azure.com> → **Microsoft Entra ID** → **App registrations** → **New registration**.
   - If your uni account can't create registrations, use a personal Microsoft account (free Azure sign-up) instead. The app still signs in with your uni account.
2. Fill in:
   - **Name:** Pixie
   - **Supported account types:** *Accounts in any organizational directory (Any Microsoft Entra ID tenant – Multitenant)*
   - **Redirect URI:** platform **Public client/native (mobile & desktop)**, value `http://127.0.0.1`
     (Entra ignores the port for loopback addresses, so Pixie can use any free port.)
3. Click **Register**. Copy the **Application (client) ID**.
4. **Authentication** → under *Advanced settings*, set **Allow public client flows** to **Yes** (needed for the device-code fallback). Save.
5. **API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated**:
   - `Mail.Read`, `offline_access`, `openid`, `profile`
   - Optional, for the IMAP fallback: **APIs my organization uses** → *Office 365 Exchange Online* → Delegated → `IMAP.AccessAsUser.All`
6. Do **not** create a client secret. Pixie is a public client and uses PKCE.

## In Pixie

Settings → Outlook:

- **Client ID:** the Application (client) ID from step 3.
- **Tenant ID:** leave blank (uses `organizations`), or paste your uni's tenant ID / domain (for example `myuni.ac.uk`).
- Click **Sign in with Microsoft**. If the browser can't reach Pixie afterwards (loopback blocked), use **Use a device code instead**.

## If it says your university blocks this app

Many universities only allow apps an admin has approved (errors `AADSTS65001` or `AADSTS90094`). You can't get around that yourself; ask IT to grant consent for the client ID, or keep using **Open Outlook on the web**. Note that IMAP doesn't get around this either: Microsoft turned off password IMAP, so IMAP needs the same OAuth consent.
