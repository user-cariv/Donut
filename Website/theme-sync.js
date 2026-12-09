(() => {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const channel = "BroadcastChannel" in window ? new BroadcastChannel("donut-theme-live") : null;

  try {
    localStorage.removeItem("donut-theme");
    localStorage.removeItem("di_theme");
  } catch (_) {}

  let preference = null;

  const applyTheme = (theme) => {
    const dark = theme === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    document.body?.classList.toggle("dark-mode", dark);
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
      themeColor.content = themeColor.getAttribute(dark ? "data-theme-dark" : "data-theme-light") || (dark ? "#080808" : "#ffffff");
    }
    window.dispatchEvent(new Event("donut-theme-change"));
  };

  const syncFromPreference = () => applyTheme(preference === "dark" || preference === "light"
    ? preference : (media.matches ? "dark" : "light"));

  const applyAccountTheme = (value) => {
    const normalized = value === "dark" || value === "light" || value === "auto" ? value : null;
    if (preference === normalized) return;
    preference = normalized;
    syncFromPreference();
  };

  const setPreference = (value, { persist = true, broadcast = true } = {}) => {
    if (value !== "dark" && value !== "light" && value !== "auto") return;
    preference = value;
    syncFromPreference();
    if (broadcast && channel) {
      try { channel.postMessage({ type: "theme", value }); } catch (_) {}
    }
    if (persist) {
      window.dispatchEvent(new CustomEvent("donut-theme-user-change", { detail: { theme: value } }));
    }
  };

  window.DonutTheme = {
    getPreference: () => preference || "auto",
    hasPreference: () => preference !== null,
    setPreference: (value) => setPreference(value),
    applyAccountTheme,
  };
  syncFromPreference();

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".hub-theme-toggle, .theme-toggle, #theme")) return;
    setPreference(document.body.classList.contains("dark-mode") ? "light" : "dark");
  });

  if (channel) {
    channel.addEventListener("message", (event) => {
      if (event.data?.type === "theme") {
        setPreference(event.data.value, { persist: false, broadcast: false });
      }
    });
  }

  const handleSystemThemeChange = () => {
    if (!preference || preference === "auto") syncFromPreference();
  };
  if (media.addEventListener) media.addEventListener("change", handleSystemThemeChange);
  else media.addListener?.(handleSystemThemeChange);
})();
