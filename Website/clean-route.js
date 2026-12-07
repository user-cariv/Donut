(() => {
  if (!location.pathname.endsWith(".html")) return;
  const destination = new URL(document.currentScript.dataset.cleanPath, location.href);
  destination.search = location.search;
  destination.hash = location.hash;
  location.replace(destination);
})();
