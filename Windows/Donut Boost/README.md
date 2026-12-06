# ⚡ Donut Boost — Windows Multi-Connection Speed Bonding Downloader

**Donut Boost** is a high-performance Windows desktop application designed to bond multiple internet connections (Home Wi-Fi + multiple 4G/5G mobile phones via USB Tethering) into a single aggregated high-speed download pipeline.

---

## 🚀 How It Works

Traditional applications route all traffic through a single default gateway. **Donut Boost** bypasses this by using **Multi-Socket Network Interface Binding**:

1. **Hardware Discovery:** Detects every active network card on Windows (Wi-Fi, Ethernet, and phone USB tethering adapters like NDIS/RNDIS).
2. **Dedicated Sockets:** Every chunk request binds directly to a specific physical adapter's local IP using `Socket.Bind(new IPEndPoint(adapterIp, 0))`.
3. **Dynamic Parallel Slicing:** When downloading a large file (games, videos, ISOs, zip archives), the file is divided into byte-range chunks. 
4. **Auto-Balancing:** Faster connections (e.g. 500 Mbps Jio 5G) finish chunks faster and automatically pull more work from the queue, while 300 Mbps Wi-Fi pulls concurrently.

### 📊 Theoretical Throughput:
| Connection | Typical Speed |
|---|---|
| Home Wi-Fi / Fiber | ~300 Mbps |
| Phone 1 (Jio Unlimited 5G USB Tethering) | ~500 Mbps |
| Phone 2 (5G USB Tethering) | ~500 Mbps |
| **Combined Donut Boost Speed** | **~1.3 Gbps (1300 Mbps!)** |

---

## 🔌 How to Use

1. **Connect to your Home Wi-Fi.**
2. **Plug in Phone 1 via USB:** On Android, go to **Settings → Hotspot & Tethering → Turn ON "USB Tethering"**.
3. **Plug in Phone 2 via USB:** Turn on **USB Tethering**.
4. Open **`DonutBoost.exe`** (located in `publish/win-x64/` or run from Visual Studio / `dotnet run`).
5. Notice all your connections appear in the **"Bonded Internet Connections"** panel on the right.
6. Paste any download URL and click **⚡ BOOST DOWNLOAD**!

---

## 🛠️ Features
- **Live Speedometer:** Circular real-time gauge displaying combined throughput in Mbps / Gbps.
- **Bandwidth Speed Limiter:** Real-time rate throttling with presets (Unlimited, 50 Mbps, 100 Mbps, 200 Mbps) or custom Mbps caps adjustable on the fly mid-download.
- **Per-Adapter Metrics:** See real-time bandwidth contribution of each phone and Wi-Fi connection.
- **Mid-Download Switching:** Dedicated ON/OFF toggles allow disabling or enabling adapters mid-stream without resetting progress.
- **Resilient Recovery:** If a phone gets disconnected during a download, in-flight chunks are recovered and seamlessly redirected to the remaining active connections.
- **Steam download monitor:** The main gauge shows Steam’s download rate and units when available. Recent Steam log samples are labeled separately. The gauge returns to total adapter receive traffic when Steam’s rate is unavailable. Other launchers use the total network gauge.
- **System Proxy Safety:** Automatic registry proxy cleanup on application close, exit, or crash to ensure Windows network settings are never left modified.
- **Update alerts:** Background checks show one notification-area alert per new app version while Donut Boost is running. Click the alert to reopen the app; enable **Open tray at Windows sign-in** to keep checks running in the background.
- **Native Windows WPF:** Built on .NET 8 for fast, smooth performance and low CPU/RAM usage.

System Merge starts automatically with Donut Boost after Windows administrator approval. It shares new connections across usable links for Windows apps, including game launchers and Unity Hub editor and module downloads. A newly available link that passes its reachability check can learn from a small share of ordinary new connections. IPv4 and IPv6 keep separate performance estimates. Faster links with spare capacity get more work as their performance becomes known. Setting a Wi-Fi speed limit also enables routing on a single working Wi-Fi link so the cap can apply. The System Log records routing status changes, and the notification area shows current status.

Choose **Exit Donut Boost** in the notification area to return to Windows routing. The helper renews its active-only tunnel routes every ten seconds. Those routes have a 35-second lifetime after the last successful renewal. The notification area menu shows traffic, received data, successful TCP failovers, and public-endpoint probe latency by link. The System Log shows separate IPv4 and IPv6 download and upload rates for traffic handled by System Merge. New UDP flows prefer responsive uplinks. When a link's IPv4 probe latency rises under load, System Merge can pace bulk traffic on that link while honoring any stricter configured speed limit.

## Torrent downloads

Paste a BitTorrent magnet link into the download field, or use **Torrent / NZB** to choose a `.torrent` file. An HTTP(S) link ending in `.torrent` also works. **Combine connections for torrent peers** assigns outgoing TCP peers to enabled adapters and closes their connections when an adapter is switched off. Tracker and DHT discovery may use the Windows route. Clear the option before starting for the original Windows routing, incoming peers, and HTTP web seeds. Donut Boost shows verified progress and stops the torrent when it completes.

## Usenet downloads

Choose a local `.nzb` file using **Torrent / NZB**, enter your provider's TLS hostname, port and credentials, then select **Download**. Donut opens parallel NNTP connections across your enabled adapters, checks yEnc article CRCs and file coverage, and publishes the files into a new folder after verification. Provider credentials stay in the running app. The downloader retrieves yEnc attachments and leaves archive extraction and PAR recovery to separate tools.

## Downloads

To save a YouTube video you have permission to download, send its link to Donut Boost and choose **Download**. Donut Boost retrieves yt-dlp and Deno from their official releases and verifies them before use. It checks your selected adapters for a direct stream with video and audio together and downloads through those adapters with your limits. If YouTube rejects a temporary stream URL, Donut Boost refreshes it once and resumes from saved bytes when the server confirms the same file.

Use **Download** to start a direct link, magnet link, torrent file, or NZB. After a restart, submit the same direct link with the same destination folder. If the server supports byte ranges and provides an unchanged strong ETag, Donut Boost resumes from its saved checkpoint in the partial file. It may download some later chunks again. Retrying a torrent rechecks its partial data.

Use **Overall Mbps limit** to share a speed cap across Donut Boost transfers. Set **Mbps limit** on any adapter to cap that connection separately. Set **MB per transfer** to stop using an adapter after Donut Boost reads that amount through it. If another eligible adapter remains, ranged transfers can continue on it. These saved limits apply to direct downloads and bonded torrent peers, and measure traffic read by Donut Boost. Enter **0** to clear a cap.

Set **MB per day** to share a data budget across that adapter’s transfers until local midnight. Donut Boost saves usage across restarts and applies the stricter of the daily and per-transfer limits.

The direct downloader adjusts parallelism and range sizes using measured throughput. Slower links receive shorter requests when a faster link is available. It backs off after repeated slow writes and delays requests on links that receive HTTP 429 or 503. Split downloads require byte ranges and a strong ETag that matches across requests. Without that validator, Donut Boost uses one stream. Incomplete files use a `.donutpart` filename. The System Log records elapsed time, per-link payload, range reassignments, failed requests, and time workers spent waiting for response headers, reading the network, and writing to disk.

## Compare throughput and recovery

On one Windows test PC, connect two independent uplinks and run only one product at a time. Record product versions, adapter and ISP details, and any configured speed or data limits. Repeat each run at least three times and alternate the order of products.

1. Run each uplink alone to establish baseline throughput and latency. In Donut and Plexo, download the same large range-capable file and verify its SHA-256. Record completion time and per-link received bytes. Compare Donut System Merge and NetMerge using the same parallel workload, such as multiple simultaneous downloads from the same server.
2. While that workload runs, measure median and 95th-percentile RTT plus missed probes to the same endpoint. Measure the idle baseline using the same endpoint and interval.
3. In separate runs, unplug a tether and force-stop the routing helper while both uplinks are still connected. Record the time until a new internet request succeeds, whether the download finishes, and access to a LAN host and any test VPN before and after recovery. Verify **Exit Donut Boost** restores Windows routing. A new request and an existing flow can recover differently.

## Send links from Chrome or Edge

Click **Browser extension** in Donut Boost, then double-click **Open Chrome Extensions** in File Explorer. Turn on **Developer mode**, click **Load unpacked**, and select **Select this folder to unpack in chrome extension**. In Edge, open `edge://extensions` and select the same folder. After updating Donut Boost, use **Reload** on the extension card or **Reload extension** in the toolbar popup to load the new files.

Right-click a file link, photo, video, audio, or magnet link and choose **Send to Donut Boost**. You can also paste a link into the pinned extension. Review the link in Donut Boost and press **Download** to start. The handoff sends the URL. Media available only inside a browser tab needs the site's download option.

Regular browser downloads stay in Chrome or Edge. The **Send to Donut Boost** menu has no minimum file size for supported links.

For a direct HTTPS file that requires a signed-in session, paste the file link in the popup and choose **Send with browser sign-in**. Grant access to the specific site when prompted. Donut Boost uses the matching cookies in memory for that transfer and blocks redirects for that request. Links that require redirects, private browsing, or browser-specific authentication should be downloaded in the browser.
