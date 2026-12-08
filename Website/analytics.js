(() => {
  const link = document.querySelector('main a[href]');
  if (link) location.replace(link.href);
})();
