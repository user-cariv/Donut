// Donut Blocker - anti-adblock bypass (runs in the page's own context).
// Best effort: makes common "are ads blocked?" checks come back clean.
(() => {
  try {
    window.canRunAds = true;
    window.adsbygoogle = window.adsbygoogle || [];

    const noop = function () { return this; };
    const stubInstance = {
      onDetected: noop,
      onNotDetected(cb) { try { if (typeof cb === "function") setTimeout(cb, 0); } catch (e) {} return this; },
      check() { return true; },
      setOption: noop,
      on(detected, cb) { try { if (!detected && typeof cb === "function") setTimeout(cb, 0); } catch (e) {} return this; },
      emitEvent: noop,
      clearEvent: noop,
      _options: {}
    };
    const Stub = function () { return stubInstance; };
    window.BlockAdBlock = window.BlockAdBlock || Stub;
    window.FuckAdBlock = window.FuckAdBlock || Stub;
    window.blockAdBlock = window.blockAdBlock || stubInstance;
    window.fuckAdBlock = window.fuckAdBlock || stubInstance;

    // Bait elements: report a normal size so "ad was hidden" checks don't trip.
    const BAIT = /(^|\s)(adsbox|ad-placement|pub_300x250m?|pub_728x90|text-ads?|textAd|text_ads?|ad-banner|ads-banner|adBanner|banner_ad|ad_banner|ad-unit|ad_unit|adsbygoogle|doubleclick|ad-slot|advert|AdSense)(\s|$)/i;
    for (const prop of ["offsetHeight", "offsetWidth", "clientHeight", "clientWidth"]) {
      for (const proto of [HTMLElement.prototype, Element.prototype]) {
        const d = Object.getOwnPropertyDescriptor(proto, prop);
        if (!d || !d.get) continue;
        Object.defineProperty(proto, prop, {
          configurable: true,
          enumerable: d.enumerable,
          get() {
            const v = d.get.call(this);
            if (v === 0 && typeof this.className === "string" && BAIT.test(this.className)) return 1;
            return v;
          }
        });
        break;
      }
    }
  } catch (e) {}
})();
