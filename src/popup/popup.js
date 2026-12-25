const STORAGE_KEY = "dastkhat_highlights";
const $ = (id) => document.getElementById(id);
const fa = (n) => Number(n).toLocaleString("fa-IR");

function getPageKey(url) {
  return url.split("#")[0];
}

// ---------- Theme + settings (shared with the dashboard) ----------
function applyTheme(choice) {
  const dark = choice === "dark" || (choice === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

function loadSettingsUi() {
  dastkhatGetSettings((s) => {
    applyTheme(s.dashboardTheme || "light");
    const color = /^#[0-9a-f]{6}$/i.test(s.highlightColor || "") ? s.highlightColor : "#ffe066";
    document.documentElement.style.setProperty("--hl", color);
  });
}

// ---------- Highlights ----------
function render(pageKey) {
  chrome.storage.local.get([STORAGE_KEY], (result) => {
    const all = result[STORAGE_KEY] || {};
    const entries = all[pageKey] || [];
    const list = $("list");
    list.innerHTML = "";
    $("count").textContent = fa(entries.length);
    $("clearBtn").hidden = entries.length === 0;

    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4l6 6-8 8-6-6z"/><path d="M4 20h6"/></svg><p>هنوز هایلایتی در این صفحه نیست.</p>';
      list.appendChild(empty);
      return;
    }

    entries.forEach((entry) => {
      const item = document.createElement("div");
      item.className = "item";

      const text = document.createElement("div");
      text.className = "t";
      text.dir = "auto";
      text.textContent = entry.text;

      const btn = document.createElement("button");
      btn.title = "حذف";
      btn.setAttribute("aria-label", "حذف هایلایت");
      btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      btn.addEventListener("click", () => {
        all[pageKey] = entries.filter((e) => e.id !== entry.id);
        chrome.storage.local.set({ [STORAGE_KEY]: all }, () => render(pageKey));
      });

      item.append(text, btn);
      list.appendChild(item);
    });
  });
}

// ---------- Autofill ----------
const PROFILE_ICONS = {
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  company: '<path d="M5 21V4h9v17M14 9h5v12M3 21h18"/><path d="M8 8h3M8 12h3M8 16h3"/>',
};

function openProfiles() {
  chrome.tabs.create({ url: chrome.runtime.getURL("options.html#profiles") });
  window.close();
}

function renderFill(tab, host, available) {
  profilesLoad((data) => {
    const list = $("fillList");
    list.textContent = "";
    $("fillMsg").textContent = "";
    $("fillLearnRow").hidden = !(data.enabled && data.learn && data.profiles.length && host && available);
    $("fillLearn").checked = !data.blockedHosts.includes(host);
    if (!data.profiles.length) {
      $("fillMsg").textContent = "برای پر کردن خودکار فرم‌ها، اول یک پروفایل شخصی یا شرکت بسازید.";
      return;
    }
    if (!data.enabled) {
      $("fillMsg").textContent = "پر کردن فرم در تنظیمات خاموش است.";
      return;
    }
    const first = profileDefault(data, host, []);
    [first, ...data.profiles.filter((p) => p !== first)].forEach((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.disabled = !available;
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${PROFILE_ICONS[p.type] || PROFILE_ICONS.person}</svg>`;
      const name = document.createElement("span");
      name.textContent = p.name;
      b.appendChild(name);
      b.addEventListener("click", () => {
        chrome.tabs.sendMessage(tab.id, { type: "dastkhat_autofill_fill", profileId: p.id }, (r) => {
          const n = !chrome.runtime.lastError && r ? r.filled : 0;
          $("fillMsg").textContent = n ? `${fa(n)} فیلد پر شد.` : "در این صفحه فیلد خالی‌ای برای این پروفایل پیدا نشد.";
        });
      });
      list.appendChild(b);
    });
  });
}

$("fillEdit").addEventListener("click", openProfiles);

$("settingsLink").addEventListener("click", () => chrome.runtime.openOptionsPage());

loadSettingsUi();

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs[0];
  if (!tab) return;
  const pageKey = getPageKey(tab.url || "");
  const faSwitch = $("faSwitch");

  let host = "";
  try {
    host = new URL(tab.url).hostname.replace(/^www\./, "");
  } catch (e) {}
  const site = $("siteName");
  site.textContent = host || "این صفحه";

  render(pageKey);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[STORAGE_KEY]) render(pageKey);
  });

  $("clearBtn").addEventListener("click", () => {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      const all = result[STORAGE_KEY] || {};
      delete all[pageKey];
      chrome.storage.local.set({ [STORAGE_KEY]: all }, () => render(pageKey));
    });
  });

  $("fillLearn").addEventListener("change", (e) => profilesSend({ op: "block", host, on: !e.target.checked }));

  chrome.tabs.sendMessage(tab.id, { type: "dastkhat_get_state" }, (resp) => {
    renderFill(tab, host, !chrome.runtime.lastError);
    if (chrome.runtime.lastError) {
      // Content script not present on this page (e.g. chrome:// pages).
      faSwitch.disabled = true;
      site.classList.add("fa");
      site.dir = "rtl";
      site.textContent = "در این صفحه در دسترس نیست";
      return;
    }
    faSwitch.checked = !!(resp && resp.active);
  });
  faSwitch.addEventListener("change", () => {
    chrome.tabs.sendMessage(tab.id, { type: "dastkhat_toggle_persian" }, () => {
      if (chrome.runtime.lastError) return;
    });
  });
});
