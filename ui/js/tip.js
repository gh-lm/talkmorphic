// The house tooltip: one fixed speech bubble on <body>, shared by
(() => {
  const tip = document.createElement("div");
  tip.id = "tipBubble";
  tip.hidden = true;
  document.body.appendChild(tip);

  const take = (el) => {
    if (el.nodeType !== 1 || el.tagName === "IFRAME" || !el.hasAttribute("title")) return;
    if (!el.dataset.tip) el.dataset.tip = el.getAttribute("title");
    el.removeAttribute("title");
  };
  const sweep = (root) => { take(root); if (root.querySelectorAll) root.querySelectorAll("[title]").forEach(take); };
  sweep(document.body);
  new MutationObserver((list) => {
    for (const m of list) { if (m.type === "attributes") take(m.target); else m.addedNodes.forEach(sweep); }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });

  const TIPPED = "[data-tip], button[aria-label], a[aria-label], [role=button][aria-label]";
  const words = (t) => t.toLowerCase().replace(/\b(the|a|an|my|your)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
  const tipOf = (el) => {
    if (el.dataset.tip) return el.dataset.tip;
    const label = (el.getAttribute("aria-label") || "").trim();
    return words(label) === words(el.textContent) ? "" : label;
  };

  let fadeTimer = null;
  const linger = (text) => Math.max(2000, text.split(/\s+/).length * 280);

  let tipFor = null;
  let timedNow = false;
  const watch = new MutationObserver(() => { if (tipFor) show(tipFor, timedNow); });

  function show(el, timed) {
    if (document.body.classList.contains("no-tips")) return hide();
    if (!el.isConnected) return hide();
    const text = tipOf(el);
    if (!text) return hide();
    if (tipFor !== el) {
      watch.disconnect();
      watch.observe(el, { attributes: true, attributeFilter: ["data-tip", "aria-label"] });
    }
    tipFor = el;
    timedNow = timed;
    tip.textContent = "";
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1) {
      const ul = document.createElement("ul");
      for (const l of lines) {
        const li = document.createElement("li");
        li.textContent = l;
        ul.appendChild(li);
      }
      tip.appendChild(ul);
    } else {
      tip.textContent = text;
    }
    tip.hidden = false;
    tip.classList.remove("fading");
    clearTimeout(fadeTimer);
    if (timed) fadeTimer = setTimeout(() => {
      tip.classList.add("fading");
      fadeTimer = setTimeout(hide, 300);
    }, linger(text));
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const TAIL = 12;
    let x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    let y = r.top - h - TAIL - 4;
    const below = y < 4;
    if (below) y = Math.min(r.bottom + TAIL + 4, window.innerHeight - h - 8);
    tip.classList.toggle("below", below);
    const ax = Math.max(10, Math.min(r.left + r.width / 2 - x - TAIL / 2, w - TAIL - 10));
    tip.classList.toggle("tail-right", ax > w / 2);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
    tip.style.setProperty("--tail-x", `${ax}px`);
  }

  function hide() {
    clearTimeout(fadeTimer);
    tip.classList.remove("fading");
    tip.hidden = true;
    tipFor = null;
    watch.disconnect();
  }

  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest?.(TIPPED);
    if (el && el === tipFor) return;
    el ? show(el, e.pointerType === "touch") : hide();
  });
  document.addEventListener("pointerout", (e) => {
    if (tipFor && e.pointerType !== "touch" && tipFor.contains(e.target) && !tipFor.contains(e.relatedTarget)) hide();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && tipFor) hide(); });
  document.addEventListener("pointerdown", (e) => {
    if (tipFor && !tipFor.contains(e.target)) hide();
  });
  document.addEventListener("focusin", (e) => {
    const el = e.target.closest?.(TIPPED);
    if (el && el.matches(":focus-visible")) show(el, false);
  });
  document.addEventListener("focusout", () => { if (tipFor) hide(); });
  window.addEventListener("scroll", () => hide(), true);
})();
