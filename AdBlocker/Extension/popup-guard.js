(() => {
  const site = "hdhub4u.cl";
  const originalOpen = window.open;
  let enabled = true;
  let pauseUntil = 0;

  window.addEventListener("donut-popup-policy", ({ detail }) => {
    if (!detail || typeof detail.enabled !== "boolean" || typeof detail.pauseUntil !== "number") return;
    enabled = detail.enabled;
    pauseUntil = detail.pauseUntil;
  });

  function createsNewContext(target) {
    const name = String(target || "_blank");
    if (name.toLowerCase() === "_blank") return true;
    return !["_self", "_parent", "_top"].includes(name.toLowerCase()) && name !== window.name;
  }

  function blockPopup(url, target) {
    if (!enabled || pauseUntil > Date.now() || !createsNewContext(target)) return false;
    if (!url || !String(url).trim()) return true;
    try {
      const destination = new URL(url, document.baseURI);
      return !["http:", "https:"].includes(destination.protocol) ||
        (destination.hostname !== site && !destination.hostname.endsWith("." + site));
    } catch {
      return true;
    }
  }

  window.open = function (url, target) {
    return blockPopup(url, target) ? null : Reflect.apply(originalOpen, this, arguments);
  };

  document.addEventListener("click", (event) => {
    // Real link clicks retain the browser's normal behavior.
    if (event.isTrusted) return;
    const anchor = event.composedPath().find((element) => element instanceof HTMLAnchorElement && element.hasAttribute("href"));
    const target = anchor?.getAttribute("target") || document.querySelector("base[target]")?.target;
    if (anchor && target && blockPopup(anchor.href, target)) event.preventDefault();
  }, true);
})();
