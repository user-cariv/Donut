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
- **Browser extension:** the installer bundles the Chromium extension for current Chrome, Edge, and Brave releases in `browser-extension\` beside the app. On Home, choose **Open Chrome extensions** or click a browser link to open the shortcut folder in File Explorer, then double-click the browser's `.url` file. Turn on Developer mode and choose **Load unpacked**. **Open extension folder** opens the app directory (default: `C:\Program Files\Donut Blocker`); select its `browser-extension\` subfolder (default: `C:\Program Files\Donut Blocker\browser-extension`). App updates refresh these files and notify when the extension version changes; open the extension popup and choose **Reload**.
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

This publishes a self-contained app in `publish\` and, if Inno Setup is installed,
`installer-output\Install Donut Blocker.exe`.

For a quick test run: `dotnet run --project DonutBlocker` from an **administrator** terminal.

## In-app updates

Set `<Version>` in `DonutBlocker.csproj` for each release. GitHub Pages builds the installer from this version
and publishes the package and its SHA-256 in the official Windows update feed. An installed copy checks three
seconds after startup and every minute afterward. When an update is found, the tray shows one notification for that version; click
it to reopen Donut Blocker. When you choose **Update now**, the app verifies the installer, restores DNS,
and restarts after the in-place upgrade.

Uninstall from Windows Settings. The uninstaller stops the app, restores the recorded DNS settings before
removing files, unregisters the startup task, and removes its local settings and update cache.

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
