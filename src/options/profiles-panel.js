// Settings page: autofill profiles. Every edit goes to the background worker (profilesSend);
// the page redraws from storage, so changes learned in other tabs show up here too.
(function () {
  const ICONS = {
    person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
    company: '<path d="M5 21V4h9v17M14 9h5v12M3 21h18"/><path d="M8 8h3M8 12h3M8 16h3"/>',
  };
  let data = profileNormalizeData(null);
  let openId = "";

  const el = (tag, className, text) => {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  };
  const opened = () => data.profiles.find((p) => p.id === openId);

  function saved() {
    const status = $("status");
    status.textContent = "ذخیره شد";
    status.classList.add("show");
    clearTimeout(status._t);
    status._t = setTimeout(() => status.classList.remove("show"), 1400);
  }

  function fieldRow(p, key) {
    const f = PROFILE_FIELDS[key] || {};
    const [main, ...others] = profileValues(p, key);
    const row = el("div", "pf-field" + (key === "address" ? " wide" : ""));
    row.dataset.key = key;

    const label = el("label", "lbl", profileFieldLabel(p, key));
    const input = el("input");
    input.type = "text";
    input.id = "pf-" + key;
    input.autocomplete = "off";
    input.dir = f.ltr ? "ltr" : "auto";
    input.value = main ? main.v : "";
    label.htmlFor = input.id;
    input.addEventListener("change", () => profilesSend({ op: "set", id: p.id, key, value: input.value }, saved));
    row.append(label, input);

    if (main && main.host) row.appendChild(el("div", "pf-src", "یادگرفته از " + main.host));
    if (others.length) {
      const alts = el("div", "pf-alts");
      others.forEach((o) => {
        const chip = el("span", "pf-alt");
        const use = el("button", "", o.v);
        use.type = "button";
        use.dir = f.ltr ? "ltr" : "auto";
        use.title = "انتخاب به‌عنوان مقدار اصلی" + (o.host ? " (یادگرفته از " + o.host + ")" : "");
        use.addEventListener("click", () => profilesSend({ op: "promote", id: p.id, key, value: o.v }, saved));
        const del = el("button", "", "✕");
        del.type = "button";
        del.setAttribute("aria-label", "حذف " + o.v);
        del.addEventListener("click", () => profilesSend({ op: "forget", id: p.id, key, value: o.v }, saved));
        chip.append(use, del);
        alts.appendChild(chip);
      });
      row.appendChild(alts);
    }
    return row;
  }

  // Redraws row by row and leaves the row being edited alone, so typing is never interrupted.
  function renderFields(p) {
    const grid = $("pfFields");
    if (grid.dataset.id !== p.id) {
      grid.textContent = "";
      grid.dataset.id = p.id;
    }
    const layout = PROFILE_LAYOUT[p.type] || PROFILE_LAYOUT.person;
    const keys = [...layout, ...Object.keys(p.fields).filter((k) => !layout.includes(k))];
    const rows = new Map(Array.from(grid.children).map((r) => [r.dataset.key, r]));
    rows.forEach((row, key) => { if (!keys.includes(key)) row.remove(); });
    keys.forEach((key) => {
      const old = rows.get(key);
      if (old && old.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
      const row = fieldRow(p, key);
      if (old) old.replaceWith(row);
      else grid.appendChild(row);
    });
  }

  function render() {
    if (!opened()) openId = data.activeId || (data.profiles[0] ? data.profiles[0].id : "");
    const p = opened();
    $("pfEmpty").hidden = !!p;
    $("pfMain").hidden = !p;
    $("pfEnabled").checked = data.enabled;
    $("pfLearn").checked = data.learn;

    $("pfBlocked").hidden = !data.blockedHosts.length;
    const blocked = $("pfBlockedList");
    blocked.textContent = "";
    data.blockedHosts.forEach((host) => {
      const chip = el("span", "chip", host);
      const x = el("button", "", "✕");
      x.type = "button";
      x.setAttribute("aria-label", "حذف " + host);
      x.addEventListener("click", () => profilesSend({ op: "block", host, on: false }, saved));
      chip.appendChild(x);
      blocked.appendChild(chip);
    });
    if (!p) return;

    const tabs = $("pfTabs");
    tabs.textContent = "";
    data.profiles.forEach((x) => {
      const b = el("button", "pf-tab");
      b.type = "button";
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[x.type] || ICONS.person}</svg>`;
      b.appendChild(el("span", "", x.name));
      b.setAttribute("aria-pressed", String(x.id === openId));
      b.addEventListener("click", () => { openId = x.id; $("pfStatus").textContent = ""; render(); });
      tabs.appendChild(b);
    });

    if (document.activeElement !== $("pfName")) $("pfName").value = p.name;
    $("pfActive").checked = data.activeId === p.id;
    renderFields(p);
  }

  document.querySelectorAll(".pf-add").forEach((b) =>
    b.addEventListener("click", () =>
      profilesSend({ op: "create", type: b.dataset.type }, (r) => {
        if (!r.id) return;
        openId = r.id;
        profilesLoad((d) => {
          data = d;
          render();
          $("pfName").focus();
          $("pfName").select();
        });
      })
    )
  );
  $("pfName").addEventListener("change", (e) => {
    if (!e.target.value.trim()) return render();
    profilesSend({ op: "rename", id: openId, name: e.target.value }, saved);
  });
  $("pfActive").addEventListener("change", () => profilesSend({ op: "activate", id: openId }, saved));
  $("pfDelete").addEventListener("click", () => {
    const p = opened();
    if (p && confirm(`پروفایل «${p.name}» و همه‌ی اطلاعاتش حذف شود؟ این کار برگشت‌پذیر نیست.`)) profilesSend({ op: "remove", id: p.id }, saved);
  });
  $("pfEnabled").addEventListener("change", (e) => profilesSend({ op: "flags", enabled: e.target.checked }, saved));
  $("pfLearn").addEventListener("change", (e) => profilesSend({ op: "flags", learn: e.target.checked }, saved));
  $("pfCustom").addEventListener("submit", (e) => {
    e.preventDefault();
    const label = $("pfCustomLabel").value.trim();
    const value = $("pfCustomValue").value.trim();
    if (!label || !value) {
      $("pfStatus").textContent = "عنوان و مقدار فیلد را بنویسید.";
      return;
    }
    profilesSend({ op: "set", id: openId, key: PROFILE_CUSTOM_PREFIX, label, value }, (r) => {
      if (r.error) {
        $("pfStatus").textContent = "این عنوان پذیرفته نمی‌شود. رمز، کارت بانکی و کد یکبارمصرف در پروفایل ذخیره نمی‌شود.";
        return;
      }
      $("pfStatus").textContent = "";
      e.target.reset();
      saved();
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[PROFILES_KEY]) return;
    data = profileNormalizeData(changes[PROFILES_KEY].newValue);
    render();
  });
  // The last edited row was skipped while it had focus; catch it up afterwards.
  $("pfFields").addEventListener("focusout", () => setTimeout(() => opened() && renderFields(opened()), 150));
  window.addEventListener("hashchange", () => showPanel(location.hash.slice(1)));

  profilesLoad((d) => { data = d; render(); });
})();
