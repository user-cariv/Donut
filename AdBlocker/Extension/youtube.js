// Donut Blocker - YouTube ad handling.
// Hides ad slots, auto-clicks "Skip", and fast-forwards unskippable ads.
(async () => {
  const s = await chrome.storage.local.get({ enabled: true, youtube: true, whitelist: [] });
  if (!s.enabled || !s.youtube) return;

  const host = location.hostname.replace(/^www\./, "");
  if ((s.whitelist || []).some((d) => host === d || host.endsWith("." + d))) return;

  const hide = [
    "#player-ads",
    "#masthead-ad",
    "ytd-ad-slot-renderer",
    "ytd-in-feed-ad-layout-renderer",
    "ytd-banner-promo-renderer",
    "ytd-promoted-sparkles-web-renderer",
    "ytd-display-ad-renderer",
    "ytd-companion-slot-renderer",
    "ytd-statement-banner-renderer",
    ".ytp-ad-overlay-container",
    ".ytp-ad-overlay-slot"
  ];
  const style = document.createElement("style");
  style.id = "donut-blocker-youtube";
  style.textContent = hide.join(",\n") + " { display: none !important; }";
  (document.head || document.documentElement).appendChild(style);

  const SKIP =
    ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button";
  const CLOSE = ".ytp-ad-overlay-close-button, .ytp-ad-overlay-close-container";

  let saved = null;

  setInterval(() => {
    const player = document.querySelector(".html5-video-player");
    const video = player && player.querySelector("video");
    if (!player || !video) return;

    const adShowing =
      player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting");

    if (adShowing) {
      if (!saved) saved = { muted: video.muted, rate: video.playbackRate };
      video.muted = true;
      video.playbackRate = 16;
      if (isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.1) {
        try {
          video.currentTime = video.duration;
        } catch (e) {}
      }
      document.querySelectorAll(SKIP).forEach((b) => b.click());
    } else if (saved) {
      video.muted = saved.muted;
      video.playbackRate = saved.rate;
      saved = null;
    }

    document.querySelectorAll(CLOSE).forEach((b) => b.click());
  }, 250);
})();
