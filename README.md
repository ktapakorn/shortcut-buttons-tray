# RCW Shortcut Buttons

Separate tray app. Does not touch `port-monitor-tray`.

```powershell
npm install
npm run dev
npm run dist
```

Copy `dist\RCW Shortcut Buttons Setup 0.1.0.exe` to other Windows PCs and run it. Those PCs do not need Node.

## Online updates

Installed tills check [GitHub Releases](https://github.com/ktapakorn/shortcut-buttons-tray/releases) on launch, or from the tray item **Check for updates…**. A newer installer downloads and installs when the app quits. Panel position is kept; the button recipes are replaced with the ones in that build. The packed-notice button asks for a bill or pickup number, marks the order packed, and notifies the customer's LINE chat when one is linked. Sign in once from Settings. The password is not saved.

The repo must be **public** (`ktapakorn/shortcut-buttons-tray`).

### Publish from this PC

1. Create the public GitHub repo if it does not exist.
2. This build PC is already signed in with GitHub CLI (`gh`). Later releases:

```powershell
$env:GH_TOKEN = (gh auth token)
npm run release
```

3. Bump `version` in `package.json` first.
4. Confirm the Release has `latest.yml` and `RCW Shortcut Buttons Setup x.y.z.exe`.

`npm run dist` still builds a local installer and does not upload.

### First time on each till

PCs that already have an older install without the updater will not check GitHub. Install the updater-enabled Setup.exe once (from this PC or from the Release page). After that they update online.
