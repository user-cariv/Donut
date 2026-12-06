// Donut Blocker - page cleanup: hides leftover ads, cookie banners, anti-adblock walls,
// social widgets, filter-list selectors and elements the user picked.
(async () => {
  const s = await chrome.storage.local.get({
    enabled: true, cosmetic: true, cookies: true, antiadblock: true, social: false,
    whitelist: [], pauseUntil: 0, hidden: {}, lists: {}, listCosmetic: null
  });

  const host = location.hostname.replace(/^www\./, "");
  const suffixes = [];
  const parts = host.split(".");
  for (let i = 0; i < Math.max(1, parts.length - 1); i++) suffixes.push(parts.slice(i).join("."));

  // Elements the user hid with the picker always apply on their site.
  const picked = [];
  for (const h of suffixes) if (s.hidden && s.hidden[h]) picked.push(...s.hidden[h]);

  const off =
    !s.enabled ||
    s.pauseUntil > Date.now() ||
    (s.whitelist || []).some((d) => host === d || host.endsWith("." + d));

  const BASE = [
    "ins.adsbygoogle", ".adsbygoogle", '[id^="google_ads_iframe"]', '[id^="div-gpt-ad"]',
    '[id*="google_ads"]', "[data-ad-slot]", "[data-google-query-id]",
    'iframe[src*="doubleclick.net"]', 'iframe[src*="googlesyndication.com"]', 'iframe[src*="adnxs.com"]',
    'a[href*="doubleclick.net/"]', 'a[href*="googleadservices.com/pagead"]',
    ".ad-slot", ".ad-banner", ".advert", ".sponsored-ad",
    "#taboola-below-article", '[id^="taboola-"]', ".taboola", ".OUTBRAIN", ".outbrain-widget"
  ];

  const COOKIE = [
    "#onetrust-banner-sdk", "#onetrust-consent-sdk", ".onetrust-pc-dark-filter",
    "#CybotCookiebotDialog", "#CybotCookiebotDialogBodyUnderlay",
    ".cc-window", ".cc-banner", ".cc-revoke", "#cookie-banner", "#cookieBanner", ".cookie-banner",
    ".cookie-notice", "#cookie-notice", ".cookie-consent", "#cookie-consent", "#cookieConsent",
    "#cookie-law-info-bar", "#cmpbox", "#cmpwrapper", ".fc-consent-root", ".qc-cmp2-container",
    "#truste-consent-track", ".evidon-banner", ".osano-cm-window", "#didomi-host", "#usercentrics-root",
    ".termsfeed-com---nb", "#gdpr-cookie-notice", ".gdpr-banner", "#CookieBanner", ".cookie-popup",
    ".newsletter-popup", ".newsletter-modal", ".modal-newsletter", ".popup-newsletter",
    '[class*="newsletter-popup"]', '[id*="newsletter-popup"]'
  ];

  const AAB = [".fc-ab-root", ".fc-dialog-overlay", '[id^="sp_message_container"]', ".adblock-wall",
    ".adblock-notice", "#adblock-notice", ".adblock-modal", "#adblockerPopup", ".ab-detected"];

  const SOCIAL = [".fb-like", ".fb-share-button", ".fb-page", ".twitter-share-button", ".twitter-follow-button",
    ".addthis_toolbox", ".a2a_kit", ".sharethis-inline-share-buttons",
    'iframe[src*="facebook.com/plugins"]', 'iframe[src*="platform.twitter.com"]'];

  const sel = [];
  if (!off) {
    if (s.cosmetic) {
      sel.push(...BASE);
      const lc = s.listCosmetic;
      if (lc && (s.lists.easylist || s.lists.easyprivacy)) {
        sel.push(...(lc.generic || []));
        for (const h of suffixes) if (lc.hosts && lc.hosts[h]) sel.push(...lc.hosts[h]);
      }
    }
    if (s.cookies) sel.push(...COOKIE);
    if (s.antiadblock) sel.push(...AAB);
    if (s.social) sel.push(...SOCIAL);
  }
  sel.push(...picked);

  if (sel.length) {
    // One rule per selector so a single invalid selector can't break the others.
    const style = document.createElement("style");
    style.id = "donut-blocker-cosmetic";
    // Selectors can come from downloaded lists or synced settings, so refuse anything that could break
    // out of the rule (braces, comments, line breaks) and inject other CSS.
    const safe = (x) => typeof x === "string" && x.length > 0 && x.length < 400 && !/[{}\r\n]|\/\*|\*\//.test(x);
    style.textContent = sel.filter(safe).map((x) => x + "{display:none!important}").join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  if (off || !(s.cookies || s.antiadblock)) return;

  // Cookie walls and adblock walls often lock page scrolling; give it back.
  const REJECT = ["#onetrust-reject-all-handler", "#CybotCookiebotDialogBodyButtonDecline",
    "#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll"];
  const WALLS = [...(s.cookies ? COOKIE : []), ...(s.antiadblock ? AAB : [])].join(",");
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    try {
      if (s.cookies) {
        for (const r of REJECT) {
          const b = document.querySelector(r);
          if (b) { b.click(); break; }
        }
      }
      if (WALLS && document.querySelector(WALLS) && !document.getElementById("donut-blocker-scroll")) {
        const st = document.createElement("style");
        st.id = "donut-blocker-scroll";
        st.textContent = "html,body{overflow:auto!important}";
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (e) {}
    if (tries >= 10) clearInterval(timer);
  }, 700);
})();
