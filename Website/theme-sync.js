(() => {
  const themeKey = "donut-theme";
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  const savedTheme = () => {
    try {
      const saved = localStorage.getItem(themeKey);
      if (saved === "dark" || saved === "light" || saved === "auto") return saved;

      // Carry forward the old Donut Island preference into the shared setting.
      const islandSaved = localStorage.getItem("di_theme");
      if (islandSaved === "dark" || islandSaved === "light") {
        localStorage.setItem(themeKey, islandSaved);
        return islandSaved;
      }
    } catch (_) {}
    return null;
  };

  const applyTheme = (theme) => {
    const dark = theme === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    document.body.classList.toggle("dark-mode", dark);
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
      themeColor.content = themeColor.getAttribute(dark ? "data-theme-dark" : "data-theme-light") || (dark ? "#080808" : "#ffffff");
    }
    window.dispatchEvent(new Event("donut-theme-change"));
  };

  let preference = savedTheme();
  const syncFromPreference = () => applyTheme(preference === "dark" || preference === "light"
    ? preference : (media.matches ? "dark" : "light"));
  const setPreference = (value) => {
    if (value !== "dark" && value !== "light" && value !== "auto") return;
    preference = value;
    try { localStorage.setItem(themeKey, value); } catch (_) {}
    syncFromPreference();
  };
  const syncFromStorage = () => {
    preference = savedTheme();
    syncFromPreference();
  };
  window.DonutTheme = { getPreference: () => preference || "auto", hasPreference: () => preference !== null, setPreference };
  syncFromPreference();

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".hub-theme-toggle, .theme-toggle, #theme")) return;
    setPreference(document.body.classList.contains("dark-mode") ? "light" : "dark");
  });

  window.addEventListener("storage", (event) => {
    if (event.key === themeKey || event.key === null) syncFromStorage();
  });

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) syncFromStorage();
  });

  const handleSystemThemeChange = () => {
    if (!preference || preference === "auto") syncFromPreference();
  };
  if (media.addEventListener) media.addEventListener("change", handleSystemThemeChange);
  else media.addListener?.(handleSystemThemeChange);
})();
