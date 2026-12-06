(() => {
  const status = document.createElement("p");
  status.className = "product-download-toast";
  status.setAttribute("role", "status");
  status.hidden = true;
  document.body.append(status);

  let dismissTimer;
  document.addEventListener("click", (event) => {
    const download = event.target.closest("a.product-download-row, a.download-choice");
    if (!download || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    clearTimeout(dismissTimer);
    status.hidden = false;
    status.textContent = "Your Donut download is starting\u2026";
    dismissTimer = setTimeout(() => {
      status.textContent = "";
      status.hidden = true;
    }, 3200);
  });
})();
