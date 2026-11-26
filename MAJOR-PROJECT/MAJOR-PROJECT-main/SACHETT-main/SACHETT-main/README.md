# Sachet

Sachet is a personal safety app for emergency contacts, SOS alerts, and location sharing.

## Run

Requires Node.js 22.5 or newer.

```sh
npm install
npm start
```

Open `http://localhost:3000`, create an account with your name, and add your emergency contacts. Use the Profile section to update your name or upload a PNG, JPEG, or WebP profile picture (up to 2 MB). The Profile section also lets you permanently delete your account and associated data after confirming your password. Sachet greets you by name and uses it in the default SOS text when no custom message is entered. Each account has its own profile, contacts, and alert history. Sign in with the same account on other devices to access that data.

## Hosting for multiple devices

Run one app instance on a host reachable by your users and keep its SQLite database file (`data/safety-app.sqlite`) on persistent storage. The server listens on all network interfaces by default; set `PORT` or `HOST` to override this. Use HTTPS for deployed use, and set `NODE_ENV=production` so session cookies are marked `Secure`. The app uses browser geolocation, which requires HTTPS on devices other than localhost.

To send SOS text messages, enter the Fast2SMS API key in the PowerShell window that starts the server. From the project folder:

```powershell
$secureKey = Read-Host "Fast2SMS API key" -AsSecureString
$env:FAST2SMS_API_KEY = [System.Net.NetworkCredential]::new("", $secureKey).Password
Remove-Variable secureKey
npm start
```

Keep that server window open while using the app. Tracking links are private bearer links and can be opened by trusted recipients without signing in.

When upgrading an existing database, its existing contacts and alerts are assigned to the first account registered after the upgrade.
