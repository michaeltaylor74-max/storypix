# Mac signing and notarisation

The Mac build signs and notarises itself when the repository has the five secrets
below. Without them it builds exactly as before (unsigned, with the "Open Anyway" step).

## What the Apple Developer account holder does (once)

1. **Certificate.** On a Mac, open Keychain Access → Certificate Assistant →
   *Request a Certificate From a Certificate Authority* → save to disk.
   At developer.apple.com → Certificates → **+** → **Developer ID Application**,
   upload that request, download the certificate and double-click it.
   In Keychain Access → *My Certificates*, right-click it → **Export** as a `.p12`
   file and give it a password.
2. **Notarisation key.** At appstoreconnect.apple.com → Users and Access →
   Integrations → App Store Connect API → **+**, with **Developer** access.
   Download the `.p8` file (only possible once) and note the **Key ID** and **Issuer ID**.
3. Send the `.p12`, its password, the `.p8`, the Key ID and the Issuer ID privately
   (not by plain email if it can be avoided).

## Secrets to add on GitHub

Repository → Settings → Secrets and variables → Actions → *New repository secret*:

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE` | the `.p12` file as base64 text (see below) |
| `APPLE_CERTIFICATE_PASSWORD` | the `.p12` password |
| `APPLE_API_KEY` | the Key ID (10 characters) |
| `APPLE_API_ISSUER` | the Issuer ID (looks like `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`) |
| `APPLE_API_KEY_P8` | the whole text of the `.p8` file, including the BEGIN/END lines |

Base64 of the `.p12`, copied to the clipboard:

- Windows PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\cert.p12")) | Set-Clipboard`
- Mac Terminal: `base64 -i cert.p12 | pbcopy`

Delete the `.p12` and `.p8` files once the secrets are saved.

## What the build then does

1. Loads the certificate into a throw-away keychain on GitHub's Mac.
2. Tauri signs ffmpeg, ffprobe and StoryPix (hardened runtime), sends the app to
   Apple for notarisation and staples the result.
3. The disk image is notarised and stapled as well.
4. The build fails unless Gatekeeper (`spctl`) accepts both the app and the disk image.
5. The keychain and key file are deleted.

The certificate lasts five years. Anyone who can change this repository's workflow
could sign software in the certificate owner's name, so keep write access to yourself.
