# Donut Blocker for Windows

System-wide ad and tracker blocking for Windows 10/11. It blocks ads in **every app**, not just the
browser: Chrome, Edge, Spotify, games, launchers, anything that looks up a domain name.

## How it works

Donut Blocker runs a small DNS server on your PC (`127.0.0.1:53`) and points your active Wi-Fi/Ethernet
adapters at it. When an app asks for a known ad or tracker domain, Donut Blocker answers with a dead end
(`0.0.0.0`), so the ad never loads. Every other lookup is passed on to your normal DNS (or Cloudflare,
Google or Quad9 if you choose). Closing the app, turning protection off or uninstalling puts your
original DNS settings back.

- **Block lists:** a built-in list, plus StevenBlack hosts and AdGuard DNS filter (refreshed daily).
- **Allow / block lists of your own** on the Block lists page.
- **Stats:** blocked today and all time, lookups handled, a live "just blocked" feed.
- **Tray icon:** closing the window keeps protection running; right-click the tray icon for on/off and exit.
- **Start with Windows** without a UAC prompt each time (uses an elevated scheduled task; only for the
  installed copy in Program Files, so a program can't swap the file for its own).
- **In-app updates:** see below.

## Build it

You need the [.NET 8 SDK](https://dotnet.microsoft.com/download) on Windows. For the installer, also
[Inno Setup 6](https://jrsoftware.org/isinfo.php).

```powershell
cd Windows
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

This publishes a single self-contained `publish\DonutBlocker.exe` and, if Inno Setup is installed,
`installer-output\Donut Blocker Setup.exe`.

For a quick test run: `dotnet run --project DonutBlocker` from an **administrator** terminal.

> **Status:** this code was written without a .NET compiler available, so it has not been compiled or run
> yet. If the first build reports an error, send me the message and I'll fix it.

## In-app updates

1. Host `windows-update.json` somewhere public (a GitHub "raw" link works) and put its address in
   `DonutBlocker\Services\UpdateService.cs` (`UpdateUrl`).
2. To ship a new version: raise `<Version>` in `DonutBlocker.csproj` and `AppVersion` in `installer.iss`, run
   `build.ps1`, upload the new `Donut Blocker Setup.exe`, then raise `version` and set `download` in your
   hosted `windows-update.json`.
3. `build.ps1` prints the installer's **SHA-256**; put it in `windows-update.json` as `sha256`. The installer
   runs with administrator rights, so the app **refuses** any update that isn't served over HTTPS or whose
   hash doesn't match. Ideally also code-sign the installer.
4. Every installed copy checks at start and every 6 hours, shows an "Update available" banner, downloads the
   installer, verifies it and installs it in place. Nobody has to download it again by hand.

## If the internet stops working

Windows keeps using Donut Blocker's DNS until it's put back. That normally happens automatically (switching
off, closing, shutting down, restarting the app after a crash). If it ever doesn't:

- open Donut Blocker > Settings > **Restore my DNS**, or
- right-click **Fix Internet.bat** > Run as administrator.

## Good to know

- **Needs administrator rights** to change DNS. The app asks once when it starts.
- **Secure DNS in browsers** (Chrome/Edge "Use secure DNS", Firefox "DNS over HTTPS") skips Windows DNS, so
  turn it off in the browser for system-wide blocking to apply there.
- **Video ads inside YouTube, Twitch and similar** come from the same servers as the videos, so DNS blocking
  can't remove them. Use the Donut Blocker browser extension for those.
- **VPNs** that set their own DNS can bypass Donut Blocker while connected.
- Very large DNS answers that need TCP aren't handled yet; Windows retries and it's rare in practice.
