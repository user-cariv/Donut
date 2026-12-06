# Code Signing Policy

Donut Convert's Windows installer is unsigned, as are the Windows installers
for Donut Boost and Donut Island. GitHub Actions builds Donut Convert from
tagged source and publishes the installer to GitHub Releases. The in-app
updater checks the downloaded installer's SHA-256 against GitHub's release
asset digest before opening it.

## Privacy

The privacy statement below describes the apps' observed behavior:

- **Donut Convert for Windows/macOS/Android:** Conversion happens locally.
  The Android app loads bundled web assets and requests camera, media, network,
  and file access for conversion features. It does not intentionally upload
  converted files to a Donut server.
- **Donut Island:** Runs locally on macOS. It reads notification and calendar
  information and requests Accessibility and Calendar permissions to display
  island/menu-bar information. It does not intentionally transmit that data.
- **Donut Boost:** Uses `HttpClient`, raw TCP sockets, and a local loopback
  HTTP/HTTPS proxy to bond configured network adapters and accelerate downloads.
  It downloads the user-selected URL, binds traffic to selected adapters, stores
  license/trial state locally, and identifies the local PC for bound licenses.
  It opens the Donut website.
- **Optional usage statistics:** Donut apps and browser extensions can send a daily
  activity check-in after you enable **Usage statistics**. It includes a random
  installation ID, product, platform, and version. It does not include your
  Donut account, filenames, conversion results, visited URLs, or blocked domains.
  The same setting lets you turn reporting off.
- Download buttons on Donut’s product pages report aggregate click counts.
  Browsers sending Global Privacy Control or Do Not Track are excluded from that count.
- The website is hosted by GitHub Pages and GitHub may process ordinary request
  logs. Downloaded release assets are hosted by GitHub Releases.

This document describes the intended repository behavior and "needs checking"
against future releases.
