(() => {
  const defaults = { enabled: true, ads: true, whitelist: [], pauseUntil: 0 };
  let settings;

  function sendPolicy() {
    const host = location.hostname;
    const allowed = Array.isArray(settings.whitelist) &&
      settings.whitelist.some((domain) => host === domain || host.endsWith("." + domain));
    window.dispatchEvent(new CustomEvent("donut-popup-policy", {
      detail: { enabled: settings.enabled && settings.ads && !allowed, pauseUntil: settings.pauseUntil }
    }));
  }

  chrome.storage.local.get(defaults).then((initial) => {
    settings = initial;
    sendPolicy();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      for (const key of Object.keys(defaults)) {
        if (key in changes) settings[key] = changes[key].newValue ?? defaults[key];
      }
      sendPolicy();
    });
  });
})();
