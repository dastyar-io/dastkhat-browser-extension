// Dastkhat form autofill (content script)
// Offers the user's profiles on form fields, fills on an explicit click, and learns from forms the
// user submits. Recognition and learning rules live in shared/profiles.js.
//
// Safety rules:
//  - Nothing is written to a page without a real user click (isTrusted).
//  - The menu lives in a closed shadow root, so page scripts cannot read profile data from it.
//  - Only fields the user can see are filled, and the notice afterwards names them.
//  - Password, card and one-time-code fields are never filled or learned.
//  - Frames from another site are ignored.

(function () {
  try {
    // Throws in a cross-origin frame.
    if (window !== window.top && !window.top.location.href) return;
  } catch (err) {
    return;
  }

  const HOST = (location.hostname || (window !== window.top ? window.top.location.hostname : "")).replace(/^www\./, "");
  const FIELD_TYPES = new Set(["text", "email", "tel", "url", "number", "date", "search", ""]);
  const SUBMIT_RE = /ثبت|ارسال|ذخیره|ادامه|بعدی|تایید|تأیید|عضویت|submit|save|send|continue|next|register|sign ?up|confirm|checkout/i;
  const INCOGNITO = !!(chrome.extension && chrome.extension.inIncognitoContext);

  let data = profileNormalizeData(null);
  const touched = new WeakSet(); // fields the user typed in, or that we filled
  const typed = new WeakSet(); // fields the user typed in: never overwritten by "fill form"
  const usedProfile = new WeakMap(); // form root -> profile id
  const learnedHere = new Set(); // one count per value per page load
  let lastFill = null; // for undo

  profilesLoad((d) => { data = d; });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[PROFILES_KEY]) data = profileNormalizeData(changes[PROFILES_KEY].newValue);
  });

  const isOn = () => data.enabled && data.profiles.length > 0;

  // ---------------------------------------------------------------------
  // Reading the form
  // ---------------------------------------------------------------------

  function isField(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.tagName === "SELECT") return !el.multiple;
    if (el.tagName === "TEXTAREA") return true;
    return el.tagName === "INPUT" && FIELD_TYPES.has((el.getAttribute("type") || "").toLowerCase());
  }

  // Hidden fields are a known trick for harvesting more than the user meant to share.
  function isVisible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    if (r.bottom + window.scrollY <= 0 || (r.right <= 0 && document.documentElement.scrollWidth <= window.innerWidth)) return false;
    if (el.checkVisibility) return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const cs = getComputedStyle(el);
    return cs.visibility === "visible" && cs.opacity !== "0";
  }

  function textOf(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.textContent;
    const c = node.cloneNode(true);
    if (c.querySelectorAll) c.querySelectorAll("input,select,textarea,button,script,style").forEach((x) => x.remove());
    return c.textContent || "";
  }

  // Many sites have a visual label that isn't tied to the field: the text just before it.
  function nearbyText(el) {
    let cur = el;
    for (let depth = 0; depth < 3 && cur; depth++) {
      let prev = cur.previousSibling;
      while (prev) {
        if (prev.nodeType === 1 && (prev.matches("input,select,textarea") || prev.querySelector("input,select,textarea"))) return "";
        const t = textOf(prev).replace(/\s+/g, " ").trim();
        if (t) return t.length <= 60 ? t : "";
        prev = prev.previousSibling;
      }
      cur = cur.parentElement;
      if (!cur || cur.matches("form,body") || cur.querySelectorAll("input:not([type=hidden]),select,textarea").length > 1) return "";
    }
    return "";
  }

  function describe(el) {
    const root = el.getRootNode();
    const labels = Array.from(el.labels || []).map(textOf).join(" ");
    const ids = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
    const labelled = ids.map((id) => textOf(root.getElementById && root.getElementById(id))).join(" ");
    const label = labels.trim() || labelled.trim();
    const name = el.getAttribute("name") || "";
    return {
      type: el.tagName === "INPUT" ? el.getAttribute("type") || "text" : "text",
      autocomplete: el.getAttribute("autocomplete") || "",
      sources: [label, label ? "" : nearbyText(el), el.getAttribute("aria-label") || "", el.getAttribute("placeholder") || "", name, el.id || ""],
      sig: (name || el.id || profileCleanLabel(label)).slice(0, 80),
    };
  }

  function rootOf(el) {
    if (el.form) return el.form;
    const root = el.getRootNode();
    return el.closest("[role=form],[role=dialog],dialog") || (root === document ? document.body : root);
  }

  // [{ el, d, key?, custom?, label?, sensitive? }] for every usable field around `el`.
  function readForm(root) {
    const els = Array.from(root.elements || root.querySelectorAll("input,select,textarea")).filter(
      (el) => (isField(el) || el.type === "password") && isVisible(el) && (root.elements || rootOf(el) === root)
    );
    const ds = els.map(describe);
    const kinds = profileClassifyForm(ds, data.siteMap[HOST]);
    return els.map((el, i) => ({ el, d: ds[i], ...kinds[i] }));
  }

  const knownCount = (fields) => fields.filter((f) => f.key).length;

  // The profile value for a field; custom fields match on their label.
  function valueFor(profile, f) {
    if (f.sensitive) return "";
    if (f.key) return profilePick(profile, f.key, profileWantsPersian(f.d));
    if (f.custom) return profilePick(profile, PROFILE_CUSTOM_PREFIX + f.custom, null);
    return "";
  }

  // ---------------------------------------------------------------------
  // Filling
  // ---------------------------------------------------------------------

  const SYNONYMS = [
    ["ایران", "iran", "ir", "irn", "iran islamic republic of", "جمهوری اسلامی ایران"],
    ["مرد", "اقا", "male", "man", "m"],
    ["زن", "خانم", "female", "woman", "f"],
  ];

  function findOption(sel, value) {
    const v = profileNormText(value);
    const group = SYNONYMS.find((g) => g.includes(v)) || [v];
    const opts = Array.from(sel.options).filter((o) => !o.disabled);
    const exact = opts.find((o) => group.includes(profileNormText(o.textContent)) || (o.value && group.includes(profileNormText(o.value))));
    if (exact) return exact;
    if (v.length < 3) return null;
    const near = opts.filter((o) => {
      const t = profileNormText(o.textContent);
      return t.length >= 3 && ((" " + t + " ").includes(" " + v + " ") || (" " + v + " ").includes(" " + t + " "));
    });
    return near.length === 1 ? near[0] : null;
  }

  function setValue(el, value) {
    if (el.tagName === "SELECT") {
      const opt = findOption(el, value);
      if (!opt) return false;
      value = opt.value;
    } else {
      if (el.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      if (el.type === "number" && !/^-?\d+(\.\d+)?$/.test(value)) return false;
      if (el.type === "url" && !/^https?:\/\//i.test(value)) value = "https://" + value;
      if (el.maxLength > 0 && value.length > el.maxLength) {
        // «0912…» in a field that expects «912…»; anything else too long would be cut off, so skip it.
        const short = value.replace(/^(?:\+98|0098|0)(?=9\d{9}$)/, "");
        if (short.length > el.maxLength) return false;
        value = short;
      }
    }
    if (el.value === value) return false;
    write(el, value);
    return el.value === value;
  }

  // The native setter plus real events, so React/Vue/Angular forms notice the change.
  function write(el, value) {
    const proto = { SELECT: HTMLSelectElement, TEXTAREA: HTMLTextAreaElement }[el.tagName] || HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  function flash(el) {
    if (el.animate) el.animate([{ boxShadow: "0 0 0 3px rgba(227,66,52,.55)" }, { boxShadow: "0 0 0 3px rgba(227,66,52,0)" }], 1200);
  }

  function fillForm(root, profile) {
    const done = [];
    readForm(root).forEach((f) => {
      if (typed.has(f.el) && f.el.value) return;
      // A select showing its first option counts as empty; other prefilled fields are the site's own data.
      if (f.el.value && !touched.has(f.el) && f.el.tagName !== "SELECT") return;
      if (f.el.tagName === "SELECT" && f.el.selectedIndex > 0 && !touched.has(f.el)) return;
      const value = valueFor(profile, f);
      const before = f.el.value;
      if (!value || !setValue(f.el, value)) return;
      touched.add(f.el);
      flash(f.el);
      done.push({ el: f.el, before, label: f.key ? PROFILE_FIELDS[f.key] ? PROFILE_FIELDS[f.key].label : profileFieldLabel(profile, f.key) : f.label });
    });
    if (done.length) {
      usedProfile.set(root, profile.id);
      lastFill = done;
      profilesSend({ op: "used", id: profile.id, host: HOST });
    }
    return done;
  }

  function undoFill() {
    (lastFill || []).forEach(({ el, before }) => {
      if (!el.isConnected) return;
      write(el, before);
      touched.delete(el);
    });
    lastFill = null;
  }

  // ---------------------------------------------------------------------
  // Learning
  // ---------------------------------------------------------------------

  document.addEventListener("input", (e) => {
    if (!e.isTrusted) return;
    const el = e.composedPath()[0];
    if (isField(el)) { touched.add(el); typed.add(el); }
  }, true);

  document.addEventListener("submit", (e) => learnFrom(e.target), true);

  // Many forms are sent by script without a submit event, so a click on a "save" button counts too.
  document.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    const start = e.composedPath()[0];
    const btn = start && start.closest && start.closest("button,input[type=submit],input[type=button],[role=button]");
    if (!btn) return;
    const label = (btn.textContent || "") + " " + (btn.value || "") + " " + (btn.getAttribute("aria-label") || "");
    if (label.length < 60 && SUBMIT_RE.test(label)) learnFrom(rootOf(btn));
  }, true);

  function learnFrom(root) {
    if (!root || !root.querySelectorAll || INCOGNITO || !isOn() || !data.learn || data.blockedHosts.includes(HOST)) return;
    const fields = readForm(root);
    const known = knownCount(fields);
    const target = data.profiles.find((p) => p.id === usedProfile.get(root)) || profileDefault(data, HOST, fields.map((f) => f.key));
    const items = [];
    fields.forEach((f) => {
      if (f.sensitive || (!f.key && !f.custom)) return;
      const sel = f.el.tagName === "SELECT";
      // Styled dropdowns change the real <select> by script, so there a non-default choice counts.
      const chosen = sel && f.el.selectedIndex > 0 && !f.el.options[f.el.selectedIndex].defaultSelected;
      if (!touched.has(f.el) && !chosen) return;
      if (sel && !f.el.value) return;
      const value = (sel ? f.el.options[f.el.selectedIndex].textContent : f.el.value).trim();
      if (!value) return;

      if (!f.key) {
        // Unknown fields are kept only on forms that clearly ask for profile data, so chat boxes,
        // editors and admin tools aren't recorded.
        if (known < 2 || f.el.tagName === "TEXTAREA" || value.length > 120) return;
        // The user typed a value we already know: learn what this field means on this site.
        const same = value.length >= 5 && Object.keys(target.fields).find((k) => PROFILE_FIELDS[k] && profileValues(target, k).some((v) => profileSame(k, v.v, value)));
        if (same) {
          if (f.d.sig) profilesSend({ op: "map", host: HOST, sig: f.d.sig, key: same });
          return;
        }
      }
      const id = (f.key || f.custom) + "|" + value;
      if (learnedHere.has(id)) return;
      learnedHere.add(id);
      items.push({ key: f.key, custom: f.custom, label: f.label, value });
    });
    if (!items.length) return;
    profilesSend({ op: "learn", host: HOST, id: target.id, items }, (r) => {
      if (!r.learned || !r.learned.length) return;
      const names = Array.from(new Set(r.learned.map((l) => l.profile))).join("» و «");
      notice(`${r.learned.length.toLocaleString("fa-IR")} مورد تازه در «${names}» ذخیره شد`, r.learned.map((l) => l.label), "فراموش کن", () => {
        r.learned.forEach((l) => profilesSend({ op: "forget", id: l.id, key: l.key, value: l.value }));
      });
    });
  }

  // ---------------------------------------------------------------------
  // In-page UI
  // ---------------------------------------------------------------------

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .ui { font: 13px/1.6 "Dastkhat Bar FaNum", "Vazirmatn", Tahoma, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #f9fafb; }
    [hidden] { display: none !important; }
    button { all: unset; box-sizing: border-box; cursor: pointer; }
    button:focus-visible { outline: 2px solid #ff7b6e; outline-offset: -2px; }
    .icon { position: fixed; width: 24px; height: 24px; border-radius: 7px; background: #e34234; color: #fff; display: grid; place-items: center; box-shadow: 0 1px 4px rgba(0,0,0,.25); }
    .icon:hover { background: #c8372a; }
    svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
    .menu, .notice { position: fixed; background: #1f2937; border-radius: 12px; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
    .menu { width: 270px; max-width: calc(100vw - 16px); max-height: 340px; overflow-y: auto; padding: 6px; }
    .head { padding: 6px 10px 2px; font-size: 11.5px; color: #9ca3af; }
    .menu button { display: flex; align-items: center; gap: 9px; width: 100%; padding: 7px 10px; border-radius: 8px; }
    .menu button:hover, .menu button:focus-visible { background: #374151; }
    .t { flex: 1; min-width: 0; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .s { color: #9ca3af; font-size: 11.5px; flex: none; max-width: 96px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .foot { margin-top: 5px; padding-top: 5px; border-top: 1px solid #374151; color: #d1d5db; }
    .notice { inset-block-end: 20px; left: 50%; transform: translateX(-50%); max-width: min(440px, calc(100vw - 24px)); padding: 10px 14px; display: flex; align-items: center; gap: 14px; }
    .notice small { display: block; color: #9ca3af; font-size: 11.5px; }
    .notice button { flex: none; padding: 4px 12px; border-radius: 8px; background: #374151; font-weight: 600; }
    .notice button:hover { background: #4b5563; }`;
  const ICONS = {
    pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>',
    person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
    company: '<path d="M5 21V4h9v17M14 9h5v12M3 21h18"/><path d="M8 8h3M8 12h3M8 16h3"/>',
  };
  const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

  let ui = null;
  let current = null; // the focused field the icon belongs to

  function buildUi() {
    const host = document.createElement("div");
    host.className = "dastkhat-autofill";
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;z-index:2147483647!important;";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CSS}</style><div class="ui" dir="rtl">
      <button class="icon" type="button" title="پر کردن با دست‌خط" aria-label="پر کردن با دست‌خط" hidden>${svg("pen")}</button>
      <div class="menu" role="menu" hidden></div>
      <div class="notice" role="status" hidden></div></div>`;
    const q = (s) => shadow.querySelector(s);
    ui = { host, shadow, icon: q(".icon"), menu: q(".menu"), notice: q(".notice"), timer: 0 };

    // Keep focus in the page's field, and keep our clicks away from the page and from content.js.
    host.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
    ["mouseup", "click", "keyup"].forEach((t) => host.addEventListener(t, (e) => e.stopPropagation()));
    host.addEventListener("keydown", (e) => { e.stopPropagation(); menuKeys(e); });
    ui.icon.addEventListener("click", (e) => { if (genuine(e)) ui.menu.hidden ? openMenu() : closeMenu(); });
  }

  // A real click, on UI the page hasn't made invisible to trick the user into clicking.
  function genuine(e) {
    if (!e.isTrusted) return false;
    return [ui.host, document.documentElement].every((el) => Number(getComputedStyle(el).opacity) > 0.9);
  }

  function attachUi() {
    if (!ui) buildUi();
    // A modal <dialog> is painted above everything else, so the menu has to live inside it.
    const modal = current && current.el.closest("dialog[open]");
    const parent = modal || document.documentElement;
    if (ui.host.parentNode !== parent) parent.appendChild(ui.host);
  }

  function place() {
    if (!current) return;
    if (!current.el.isConnected || !isVisible(current.el)) return hideUi();
    const r = current.el.getBoundingClientRect();
    const rtl = getComputedStyle(current.el).direction === "rtl";
    const arrow = current.el.tagName === "SELECT" ? 22 : 0;
    ui.icon.style.top = Math.round(r.top + Math.min(r.height / 2 - 12, 8)) + "px";
    ui.icon.style.left = Math.round(rtl ? r.left + 5 + arrow : r.right - 29 - arrow) + "px";
    if (ui.menu.hidden) return;
    const h = ui.menu.offsetHeight;
    const w = ui.menu.offsetWidth;
    const below = r.bottom + 6 + h <= window.innerHeight || r.top < h + 14;
    ui.menu.style.top = Math.max(8, below ? r.bottom + 6 : r.top - h - 6) + "px";
    ui.menu.style.left = Math.max(8, Math.min(rtl ? r.right - w : r.left, window.innerWidth - w - 8)) + "px";
  }

  function hideUi() {
    current = null;
    if (!ui) return;
    ui.icon.hidden = true;
    ui.menu.hidden = true;
  }

  function closeMenu(refocus) {
    ui.menu.hidden = true;
    if (refocus && current) current.el.focus();
  }

  function onFocus(el) {
    if (!isOn() || !isField(el) || !isVisible(el)) return hideUi();
    const root = rootOf(el);
    const fields = readForm(root);
    const field = fields.find((f) => f.el === el);
    if (!field || field.sensitive) return hideUi();
    // Unknown fields get the icon only on forms that ask for profile data.
    if (!field.key && !(field.custom && knownCount(fields) >= 2)) return hideUi();
    if (!data.profiles.some((p) => fields.some((f) => valueFor(p, f)))) return hideUi();
    current = { el, root };
    attachUi();
    ui.icon.hidden = false;
    ui.menu.hidden = true;
    place();
  }

  function menuButton(text, side, icon, onClick, ltr) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    if (icon) b.innerHTML = svg(icon);
    const t = document.createElement("span");
    t.className = "t";
    t.dir = ltr ? "ltr" : "auto";
    t.textContent = text;
    t.title = text;
    b.appendChild(t);
    if (side) {
      const s = document.createElement("span");
      s.className = "s";
      s.textContent = side;
      b.appendChild(s);
    }
    b.addEventListener("click", (e) => { if (genuine(e)) onClick(); });
    return b;
  }

  function menuHead(text) {
    const h = document.createElement("div");
    h.className = "head";
    h.textContent = text;
    return h;
  }

  function openMenu() {
    const fields = readForm(current.root);
    const field = fields.find((f) => f.el === current.el);
    if (!field) return hideUi();
    const menu = ui.menu;
    menu.textContent = "";

    const first = profileDefault(data, HOST, fields.map((f) => f.key));
    const profiles = [first, ...data.profiles.filter((p) => p !== first)];

    const fillable = profiles.map((p) => ({ p, n: fields.filter((f) => valueFor(p, f)).length })).filter((x) => x.n);
    if (fillable.length) {
      menu.appendChild(menuHead("پر کردن فرم"));
      fillable.slice(0, 8).forEach(({ p, n }) =>
        menu.appendChild(menuButton(p.name, n.toLocaleString("fa-IR") + " فیلد", p.type, () => {
          const { root, el } = current;
          closeMenu();
          reportFill(fillForm(root, p), p);
          el.focus();
        }))
      );
    }

    // Values for this one field: its own kind, or everything known when we can't tell what it is.
    const key = field.key || (field.custom ? PROFILE_CUSTOM_PREFIX + field.custom : "");
    const seen = new Set();
    const values = [];
    const add = (p, k, v) => {
      if (!v || seen.has(v)) return;
      seen.add(v);
      values.push({ p, k, v });
    };
    profiles.forEach((p) => {
      add(p, key, valueFor(p, field));
      profileValues(p, key).forEach((e) => add(p, key, e.v));
    });
    const unknown = !values.length;
    if (unknown) profiles.slice(0, 2).forEach((p) => Object.keys(p.fields).forEach((k) => add(p, k, profilePick(p, k, null))));
    if (values.length) {
      menu.appendChild(menuHead(unknown ? "انتخاب مقدار برای این فیلد" : "فقط این فیلد"));
      values.slice(0, unknown ? 24 : 6).forEach(({ p, k, v }) => {
        const side = unknown ? profileFieldLabel(p, k) : profiles.length > 1 ? p.name : "";
        const ltr = !!(PROFILE_FIELDS[k] && PROFILE_FIELDS[k].ltr);
        menu.appendChild(menuButton(v, side, "", () => {
          const el = current.el;
          const before = el.value;
          closeMenu();
          if (setValue(el, v)) {
            touched.add(el);
            flash(el);
            lastFill = [{ el, before }];
          }
          if (unknown && field.d.sig) profilesSend({ op: "map", host: HOST, sig: field.d.sig, key: k });
          el.focus();
        }, ltr));
      });
    }

    const foot = document.createElement("div");
    foot.className = "foot";
    if (data.learn && HOST) {
      const blocked = data.blockedHosts.includes(HOST);
      foot.appendChild(menuButton(blocked ? "از سر گرفتن یادگیری در این سایت" : "در این سایت یاد نگیر", "", "", () => {
        profilesSend({ op: "block", host: HOST, on: !blocked });
        closeMenu();
      }));
    }
    foot.appendChild(menuButton("ویرایش پروفایل‌ها", "", "", () => {
      closeMenu();
      try { chrome.runtime.sendMessage({ type: "dastkhat_open_options", panel: "profiles" }); } catch (err) {}
    }));
    menu.appendChild(foot);

    menu.hidden = false;
    menu.scrollTop = 0;
    place();
  }

  function menuKeys(e) {
    if (ui.menu.hidden) return;
    const items = Array.from(ui.menu.querySelectorAll("button"));
    const i = items.indexOf(ui.shadow.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeMenu(true);
    }
  }

  function reportFill(done, profile) {
    if (!done.length) return notice("فیلد خالی‌ای برای پر کردن پیدا نشد", [], "", null);
    notice(`${done.length.toLocaleString("fa-IR")} فیلد با «${profile.name}» پر شد`, done.map((d) => d.label), "برگرداندن", undoFill);
  }

  function notice(text, labels, action, onAction) {
    attachUi();
    const box = ui.notice;
    box.textContent = "";
    const t = document.createElement("div");
    t.textContent = text;
    if (labels.length) {
      const s = document.createElement("small");
      s.textContent = Array.from(new Set(labels)).join("، ");
      t.appendChild(s);
    }
    box.appendChild(t);
    if (action) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = action;
      b.addEventListener("click", (e) => {
        if (!e.isTrusted) return;
        onAction();
        box.hidden = true;
      });
      box.appendChild(b);
    }
    box.hidden = false;
    clearTimeout(ui.timer);
    ui.timer = setTimeout(() => (box.hidden = true), 8000);
  }

  document.addEventListener("focusin", (e) => {
    const el = e.composedPath()[0];
    if (ui && el === ui.host) return;
    onFocus(el);
  });
  document.addEventListener("focusout", (e) => {
    if (ui && e.relatedTarget === ui.host) return;
    setTimeout(() => {
      const a = document.activeElement;
      if (current && a !== current.el && !(ui && a === ui.host) && !(a && a.shadowRoot)) hideUi();
    }, 0);
  });
  document.addEventListener("mousedown", (e) => {
    if (ui && !ui.menu.hidden && e.target !== ui.host) closeMenu();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (!current || !ui || !e.isTrusted) return;
    if (e.key === "Escape" && !ui.menu.hidden) closeMenu();
    if (e.altKey && e.key === "ArrowDown" && current.el.tagName !== "SELECT") {
      e.preventDefault();
      openMenu();
      const b = ui.menu.querySelector("button");
      if (b) b.focus();
    }
  }, true);
  window.addEventListener("scroll", () => current && place(), { capture: true, passive: true });
  window.addEventListener("resize", () => current && place());

  // ---------------------------------------------------------------------
  // Toolbar popup
  // ---------------------------------------------------------------------

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type !== "dastkhat_autofill_fill") return;
    const profile = data.enabled && data.profiles.find((p) => p.id === msg.profileId);
    let done = [];
    if (profile) {
      const roots = new Set(Array.from(document.querySelectorAll("input,select,textarea")).filter(isField).map(rootOf));
      // Fill the form that asks for the most known fields, not every newsletter box on the page.
      const best = Array.from(roots).map((root) => ({ root, n: readForm(root).filter((f) => valueFor(profile, f)).length })).sort((a, b) => b.n - a.n)[0];
      if (best && best.n) done = fillForm(best.root, profile);
    }
    if (done.length) reportFill(done, profile);
    // Only one frame may answer: one that filled something, else the top page after a short wait.
    if (done.length) sendResponse({ filled: done.length });
    else if (window === window.top) {
      setTimeout(() => sendResponse({ filled: 0 }), 200);
      return true;
    }
  });
})();
