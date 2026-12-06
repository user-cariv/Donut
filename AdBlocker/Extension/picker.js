// Donut Blocker - element picker. Injected on demand; click an element to hide it for good.
(() => {
  if (window.__donutPicker) {
    window.__donutPicker.stop();
    return;
  }

  const host = location.hostname.replace(/^www\./, "");
  const root = document.createElement("div");
  root.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  const shadow = root.attachShadow({ mode: "closed" });
  shadow.innerHTML = `
    <style>
      .box { position: fixed; pointer-events: none; border: 2px solid #ff9f0a; background: rgba(255,159,10,.22);
        border-radius: 4px; display: none; }
      .bar { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); pointer-events: auto;
        display: flex; align-items: center; gap: 10px; padding: 10px 12px 10px 16px; border-radius: 16px;
        background: rgba(18,18,22,.94); color: #fff; border: 1px solid rgba(255,255,255,.12);
        box-shadow: 0 18px 40px rgba(0,0,0,.5); font: 13px -apple-system, "Segoe UI", system-ui, sans-serif;
        max-width: 92vw; }
      .msg { max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: rgba(255,255,255,.75); }
      .msg b { color: #ffc861; font-weight: 600; }
      button { all: unset; cursor: pointer; padding: 7px 14px; border-radius: 999px; font-weight: 600; font-size: 12.5px;
        background: rgba(255,255,255,.12); color: #fff; }
      button:hover { background: rgba(255,255,255,.2); }
      button.go { background: linear-gradient(180deg, #ffc861, #ff9f0a); color: #2b1800; }
      button[hidden] { display: none; }
    </style>
    <div class="box"></div>
    <div class="bar">
      <span class="msg" id="msg">Click the element you want to hide</span>
      <button id="parent" hidden>Bigger</button>
      <button id="go" class="go" hidden>Hide it</button>
      <button id="cancel">Cancel</button>
    </div>`;
  const $ = (id) => shadow.getElementById(id);
  const box = shadow.querySelector(".box");
  document.documentElement.appendChild(root);

  let hover = null;
  let picked = null;

  const inUI = (e) => e.composedPath().includes(root) || e.target === root;

  function place(el) {
    if (!el) { box.style.display = "none"; return; }
    const r = el.getBoundingClientRect();
    box.style.cssText = `display:block;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;`;
  }

  function selectorFor(el) {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && n !== document.documentElement) {
      let part = n.tagName.toLowerCase();
      if (n.id && document.querySelectorAll("#" + CSS.escape(n.id)).length === 1) {
        part = "#" + CSS.escape(n.id);
      } else {
        const cls = [...n.classList]
          .filter((c) => /^[a-zA-Z][\w-]{2,30}$/.test(c) && !/\d{3,}/.test(c))
          .slice(0, 2);
        if (cls.length) part += "." + cls.map((c) => CSS.escape(c)).join(".");
        const p = n.parentElement;
        if (p) {
          const same = [...p.children].filter((c) => c.tagName === n.tagName);
          if (same.length > 1) part += `:nth-of-type(${same.indexOf(n) + 1})`;
        }
      }
      parts.unshift(part);
      const cand = parts.join(" > ");
      try {
        if (document.querySelectorAll(cand).length === 1) return cand;
      } catch (e) {}
      n = n.parentElement;
    }
    return parts.join(" > ");
  }

  function describe(el) {
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : "";
    return tag + (el.id ? "#" + el.id : cls);
  }

  function onMove(e) {
    if (picked || inUI(e)) return;
    hover = e.target;
    place(hover);
  }

  function onClick(e) {
    if (inUI(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    picked = e.target;
    choose();
  }

  function choose() {
    place(picked);
    $("msg").innerHTML = "Hide <b></b>?";
    $("msg").querySelector("b").textContent = describe(picked);
    $("go").hidden = false;
    $("parent").hidden = !(picked.parentElement && picked.parentElement !== document.body && picked.parentElement !== document.documentElement);
  }

  function block(e) {
    if (!inUI(e)) { e.preventDefault(); e.stopPropagation(); }
  }

  async function save() {
    if (!picked) return;
    const sel = selectorFor(picked);
    const data = await chrome.storage.local.get({ hidden: {} });
    const list = data.hidden[host] || [];
    if (!list.includes(sel)) list.push(sel);
    data.hidden[host] = list;
    await chrome.storage.local.set({ hidden: data.hidden });
    const st = document.createElement("style");
    st.textContent = sel + "{display:none!important}";
    document.documentElement.appendChild(st);
    stop();
  }

  function onKey(e) {
    if (e.key === "Escape") stop();
  }

  function stop() {
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("mousedown", block, true);
    document.removeEventListener("mouseup", block, true);
    document.removeEventListener("keydown", onKey, true);
    root.remove();
    delete window.__donutPicker;
  }

  $("go").addEventListener("click", save);
  $("cancel").addEventListener("click", stop);
  $("parent").addEventListener("click", () => {
    if (picked && picked.parentElement) { picked = picked.parentElement; choose(); }
  });

  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("mousedown", block, true);
  document.addEventListener("mouseup", block, true);
  document.addEventListener("keydown", onKey, true);

  window.__donutPicker = { stop };
})();
