# Capri iOS + Hub

- `hub/` is the Capri Hub server (web app, push notifications, phone calls). Deploy it on any HTTPS host.
- The rest is a Capacitor wrapper that loads your Hub inside a native iOS app. GitHub Actions builds the signed `.ipa` on a macOS runner.

## 1. Repository secrets (Settings > Secrets and variables > Actions)

| Secret | Value |
|---|---|
| `P12_BASE64` | base64 of your signing certificate (.p12) |
| `P12_PASSWORD` | the .p12 password |
| `PROVISION_BASE64` | base64 of the .mobileprovision (App ID must have Push Notifications on) |
| `TEAM_ID` | your 10-character Apple Team ID |
| `BUNDLE_ID` | your App ID, e.g. `com.yourname.caprihub` |
| `HUB_URL` | your deployed Hub URL, e.g. `https://capri-hub.onrender.com` |

Optional repository variable `EXPORT_METHOD`: `development` (default), `ad-hoc`, `app-store-connect`, or `enterprise`, matching your profile type.

## 2. Hub server environment variables

`RELAY_TOKEN`, `VAPID_PUBLIC`, `VAPID_PRIVATE` (web push), and for the iOS app:
`APNS_KEY` (contents of your .p8 push key, newlines as `\n`), `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` (same as `BUNDLE_ID`),
`APNS_ENV` = `sandbox` for a development profile, `production` otherwise.
Calls (optional): `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM`, `ALLOWED_TO`, `PUBLIC_URL`, `ELEVEN_KEY`, `ELEVEN_VOICE`.
Set `DATA_DIR` to a persistent folder so linked devices survive restarts.

The .p8 key (Apple Developer > Keys, with Apple Push Notifications enabled) goes on the **server**, not in GitHub.

## 3. Build

Actions tab > "Build Capri iOS" > Run workflow. Download the `Capri-ipa` artifact when it finishes.
Install on your device with your usual tool (Xcode Devices window, Apple Configurator, AltStore, Sideloadly).

## 4. Link the phone

Open the app, enter the Hub token, tap Enable notifications.

## Voice lines (open / close)

The app says a greeting when opened and a goodbye when it goes to the background (default: "What's up, choomba?" / "Bye bye, choomba.").
- Set `ELEVEN_KEY` and `ELEVEN_VOICE` on the server and it voices the lines with that ElevenLabs voice (generated once, then cached).
- Change the wording with `GREETING_LINE` and `FAREWELL_LINE`.
- Or use your own recordings: put `greeting.mp3` and `farewell.mp3` in `DATA_DIR/voice/custom/`.
- Without any of these, the phone's built-in voice reads the lines.
- Turn it off with the "Voice greetings" checkbox in the app.
