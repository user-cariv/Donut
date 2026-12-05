# WinIsland setup

## Runtime prerequisite
The Windows app requires the **.NET 8 Windows Desktop Runtime (x64)**. Install the
Windows Desktop Runtime from [Microsoft's .NET 8 downloads](https://dotnet.microsoft.com/en-us/download/dotnet/8.0)
before launching the app. The SDK and standard .NET Runtime are not substitutes.

## Install and updates
Build `installer.iss` after publishing the framework-dependent `win-x64` app. The installer
registers Donut Island for notification access, starts it at sign-in in the system tray,
and creates no desktop or Start menu shortcut. Developer Mode must be enabled for
Windows notification access.

On startup, the app checks the Windows update manifest attached to release `v1.0.16`.
For a new version, push a tag named `island-vMAJOR.MINOR.PATCH`; the
`build-donut-island-windows.yml` workflow builds the installer, publishes a versioned
installer and checksum, then updates the stable installer and update manifest assets.
The installed app downloads and verifies the new installer, exits, and restarts after
the update. Uninstall from Windows Apps or Control Panel to remove the app and its
`%APPDATA%\WinIsland` data.

## 1. Media controls
The island uses Windows media sessions. Spotify and supported audio/video in Chrome,
Edge, and other compatible players can provide track details, playback buttons, and
seek controls. Seek is enabled only when the player reports that timeline seeking is
supported. Local MP3/MP4 files work when opened in a player that publishes a Windows
media session.

Scroll over the island to adjust the active media app's volume. This changes that
app's Windows audio session, not the system-wide output volume. If Windows does not
expose a matching audio session, the island reports that app volume is unavailable.
Apps or websites that do not publish a Windows media session cannot be controlled
generically.

## 2. Phone Link calls + messages
1. Windows Settings > System > For developers > turn **Developer Mode** ON.
2. Open Phone Link, pair your phone, and in Phone Link settings turn **Notifications** ON.
   On Android also allow notification access for the "Link to Windows" app.
3. Windows Settings > System > Notifications: make sure notifications are on
   and Do Not Disturb / Focus is off, or no toast reaches the island.
4. In this folder run:
       powershell -ExecutionPolicy Bypass -File register.ps1
   This builds the app and gives it a package identity (required by Windows to read notifications).
5. Run the app from:  bin\Debug\net8.0-windows10.0.19041.0\WinIsland.exe
   Its tray icon appears in the notification area (possibly under Show hidden icons).
   Right-click it to show or quit Donut Island; double-click to show it.
6. If asked, allow notification access (Settings > Privacy & security > Notifications).

Note: the island shows who is calling / the message text. Answering or declining a call
from the island is not possible; Windows gives apps no way to do that.

## 3. Google Calendar
1. Go to https://console.cloud.google.com and create a project.
2. APIs & Services > Library > enable **Google Calendar API**.
3. APIs & Services > OAuth consent screen > External > fill the basics, then under
   **Test users** add your own Gmail address.
4. APIs & Services > Credentials > Create credentials > **OAuth client ID** >
   Application type **Desktop app**. Download the JSON.
5. Rename it `credentials.json` and put it in this folder (next to WinIsland.csproj).
6. Run register.ps1 again (or `dotnet build`) so it is copied next to the exe.
7. First launch opens a browser to sign in to Google. After that it remembers you.

The island then shows your next event at the bottom of the expanded view and pops a
banner 5 minutes before it starts.
