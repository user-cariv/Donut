const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const nav = document.querySelector(".nav");
const updateScrollDepth = () => {
  const y = window.scrollY;
  nav.classList.toggle("is-scrolled", y > 32);
  if (!reduceMotion) {
    document.documentElement.style.setProperty("--ambient-one-y", `${y * 0.08}px`);
    document.documentElement.style.setProperty("--ambient-two-y", `${y * -0.05}px`);
  }
};
window.addEventListener("scroll", updateScrollDepth, { passive: true });
updateScrollDepth();

document.querySelectorAll("a[href]").forEach((link) => {
  if (!link.hash || link.origin !== location.origin || link.pathname !== location.pathname) return;
  link.addEventListener("click", (event) => {
    const target = document.getElementById(link.hash.slice(1));
    if (!target) return;
    event.preventDefault();
    target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    link.blur();
  });
});


document.querySelectorAll(".format-tile").forEach((tile) => {
  tile.addEventListener("click", () => {
    document.querySelectorAll(".format-tile").forEach((item) => item.classList.remove("is-selected"));
    tile.classList.add("is-selected");
    document.querySelector("#selected-format").textContent = tile.dataset.format;
    document.querySelector("#format-description").textContent = tile.dataset.description;
  });
});

if (!reduceMotion && "IntersectionObserver" in window) {
  const revealItems = document.querySelectorAll(".section, .proof, .download-panel");
  revealItems.forEach((item) => item.classList.add("reveal"));
  const observer = new IntersectionObserver((entries, currentObserver) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add("is-visible");
      currentObserver.unobserve(entry.target);
    });
  }, { threshold: 0.12 });
  revealItems.forEach((item) => observer.observe(item));

  document.querySelectorAll(".steps .glass-card, .use-grid .use-card, .format-grid .format-tile").forEach((item, index) => {
    item.style.setProperty("--reveal-delay", `${Math.min(index * 70, 280)}ms`);
  });
}

document.querySelectorAll("img[data-fallback]").forEach((image) => {
  image.addEventListener("error", () => {
    image.src = image.dataset.fallback;
    image.alt = "Donut Converts logo";
  }, { once: true });
});

if (!reduceMotion) {
  const art = document.querySelector(".hero-art");
  window.addEventListener("pointermove", (event) => {
    const x = (event.clientX / window.innerWidth - 0.5) * 10;
    const y = (event.clientY / window.innerHeight - 0.5) * 10;
    art.style.transform = `translate(${x}px, ${y}px)`;
  }, { passive: true });
}
