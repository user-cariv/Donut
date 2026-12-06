# Donut Blocker

Ad, tracker and YouTube ad blocker for current Chrome, Microsoft Edge, and Brave releases (Chromium, Manifest V3).

## Install (developer mode)

1. Unzip `donut-blocker.zip`.
2. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the `donut-blocker` folder.
5. Pin the donut icon to the toolbar.

## What it does

- **Ads**: blocks ad networks with declarativeNetRequest rules (`rules/ads.json`).
- **Trackers**: blocks analytics and tracking scripts (`rules/trackers.json`).
- **YouTube ads**: hides ad slots, clicks Skip, and fast-forwards unskippable ads (`youtube.js`).
- **Clean pages**: hides leftover ad spaces (`content.js`).
- **Per-site pause** and a master on/off switch in the popup.

## Notes

- The all-time and today counters need the extension loaded unpacked, because Chrome only
  reports individual rule matches to unpacked extensions. The "blocked on this page" number and
  the toolbar badge work in all cases.
- YouTube changes its player often, so `youtube.js` may need small updates over time.
- To add more domains, append entries to the JSON files in `rules/` with a unique `id`.
- The ad rules block known pop-up destinations when they open in a tab. Ordinary page navigation continues to work.
- On the reported HDHub4u domain, Donut also intercepts scripted blank and off-site pop-ups while Ads protection is on.
- To use Donut AdBlocker in Chrome Incognito, Edge InPrivate, or Brave private windows, enable the browser’s private-window permission for the extension.

## Updates

- **Web Store install**: Chrome and Edge update the extension automatically. Donut Blocker also
  checks every 6 hours and shows a "Restart" banner in the popup.
- **Direct install**: the popup checks the official download feed at install and periodically afterward.
  When it offers an update, unzip the new download into the same extension folder and click **Reload**
  in Chrome, Edge, or Brave. Keeping the folder in place preserves extension settings. The Pages build
  publishes the archive and feed using the version in `manifest.json`.

To uninstall a direct installation, choose **Remove** in the browser’s extension settings, delete the
extracted folder, and refresh any open pages.

## v1.1 features

- **Element picker** (Alt+Shift+E, popup button, or right-click): click anything to hide it for good.
- **Filter lists**: EasyList and EasyPrivacy, refreshed daily (Settings > Filter lists).
- **Cookie banners and popups**, **anti-adblock bypass**, **social widgets**, **clean links**
  (utm_/fbclid/gclid stripped) and optional **fingerprint protection**.
- **Pause** for 5 minutes, 1 hour or 8 hours; Alt+Shift+D toggles protection.
- **Settings page**: stats dashboard, allowed sites, custom block rules, hidden elements, sync.
