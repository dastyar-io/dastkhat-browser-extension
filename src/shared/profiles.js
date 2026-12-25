// Autofill profiles: field catalog, field recognition, and the learning rules.
// Pure logic with no DOM and no storage access, so it can run in the content script,
// the background worker, the popup, the settings page and the tests.
//
// Stored shape (chrome.storage.local, key PROFILES_KEY):
//   {
//     enabled, learn,            // switches
//     activeId,                  // default profile
//     profiles: [{ id, type: "person" | "company", name, usedAt,
//                  fields: { [key]: [{ v, s, t, host, pinned }] },   // first value = the one used
//                  labels: { [customKey]: "label as seen on the page" } }],
//     siteProfile: { [host]: profileId },          // last profile used on a site
//     siteMap: { [host]: { [fieldSignature]: key } },  // corrections learned per site
//     blockedHosts: [host]                         // never learn here
//   }
const PROFILES_KEY = "dastkhat_profiles";
const PROFILE_MAX_VALUES = 6; // per field
const PROFILE_MAX_CUSTOM = 60; // unrecognized-but-labelled fields per profile
const PROFILE_CUSTOM_PREFIX = "c:";

// only:   the profile type the field belongs to (absent = both).
// manual: never learned from pages; the user types it in Settings.
// script: has separate Persian and Latin spellings; the form's language picks one.
// ltr:    codes and numbers, stored and filled with Latin digits.
const PROFILE_FIELDS = {
  firstName: { label: "نام", script: true },
  lastName: { label: "نام خانوادگی", script: true },
  fullName: { label: "نام و نام خانوادگی", script: true },
  fatherName: { label: "نام پدر", script: true, only: "person" },
  nationalCode: { label: "کد ملی", ltr: true, manual: true, only: "person" },
  birthDate: { label: "تاریخ تولد", ltr: true, only: "person" },
  gender: { label: "جنسیت", only: "person" },
  companyName: { label: "نام شرکت", script: true },
  companyId: { label: "شناسه ملی شرکت", ltr: true, only: "company" },
  regNo: { label: "شماره ثبت", ltr: true, only: "company" },
  economicCode: { label: "کد اقتصادی", ltr: true, only: "company" },
  ceoName: { label: "نام مدیرعامل", script: true, only: "company" },
  jobTitle: { label: "سمت", script: true },
  email: { label: "ایمیل", ltr: true },
  mobile: { label: "موبایل", ltr: true },
  phone: { label: "تلفن", ltr: true },
  fax: { label: "فکس", ltr: true },
  website: { label: "وب‌سایت", ltr: true },
  country: { label: "کشور", script: true },
  province: { label: "استان", script: true },
  city: { label: "شهر", script: true },
  address: { label: "نشانی", script: true },
  postalCode: { label: "کد پستی", ltr: true },
  iban: { label: "شماره شبا", ltr: true, manual: true },
};

// Order in which the settings page lists the fields of each profile type.
const PROFILE_LAYOUT = {
  person: ["firstName", "lastName", "fatherName", "nationalCode", "birthDate", "gender", "email", "mobile", "phone", "companyName", "jobTitle", "website", "country", "province", "city", "postalCode", "address", "iban"],
  company: ["companyName", "companyId", "regNo", "economicCode", "ceoName", "email", "phone", "mobile", "fax", "website", "country", "province", "city", "postalCode", "address", "iban", "fullName", "jobTitle"],
};

// ---------------------------------------------------------------------------
// Text normalization
// ---------------------------------------------------------------------------

const PROFILE_FA_RE = /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function profileLatinDigits(s) {
  return String(s == null ? "" : s)
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

// "شماره‌ی تلفن*:" -> "شماره ی تلفن"; "txtFirstName" -> "txt first name"
function profileNormText(s) {
  return profileLatinDigits(s)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/ي|ى/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const PROFILE_FILLER = new Set(
  "txt input field frm form the your enter please required optional لطفا وارد کنید نمایید را خود شما خودتان اجباری اختیاری الزامی انگلیسی لاتین english latin فارسی persian ctl00".split(" ")
);

function profileCleanLabel(s) {
  return profileNormText(s).split(" ").filter((w) => w && !PROFILE_FILLER.has(w)).join(" ");
}

// ---------------------------------------------------------------------------
// Field recognition
// ---------------------------------------------------------------------------

// Whole-word match on normalized text (JS \b does not understand Persian letters).
function profileWords(alternatives) {
  return new RegExp("(?:^| )(?:" + alternatives + ")(?= |$)");
}

// Never filled, never learned.
const PROFILE_SENSITIVE = profileWords(
  "pass ?words?|passwd|pwd|pass|passcode|passphrase|رمز|گذرواژه|پسورد|پین|pin|otp|one time|verification|verify code|کد تایید|کد فعال ?سازی|کد یکبار مصرف|captcha|کپچا|کد امنیتی|تصویر امنیتی|security (?:code|question|answer)|cvv2?|cvc2?|csc|card ?(?:number|num|no|holder)|credit ?card|debit ?card|cc ?(?:number|num|exp|csc|name)|شماره کارت|کارت بانکی|انقضا|expiry|expiration|exp (?:month|year|date)|secret|token|api key|private key|seed phrase|ssn|social security|passport|گذرنامه|پاسپورت"
);

// Not profile data: free text, search, credentials, order details.
const PROFILE_IGNORE = profileWords(
  "search|query|q|جستجو|جست و جو|user ?name|login|نام کاربری|شناسه کاربری|comments?|message|msg|body|subject|notes?|description|bio|پیام|متن|نظر|دیدگاه|توضیح|توضیحات|موضوع|یادداشت|عنوان|درباره|coupon|promo|discount|voucher|کد تخفیف|کد معرف|referral|amount|price|qty|quantity|مبلغ|قیمت|تعداد|مقدار|country code|dial code|area code|کد کشور|کد شهر|پیش شماره|ip address|mac address|url slug|slug|tags?|برچسب|فایل|file"
);

// Order matters: «ایمیل شرکت» is an email and «نشانی سایت» a website, so specific kinds come first.
const PROFILE_RULES = [
  ["email", "e ?mail|email address|ایمیل|پست الکترونیک|پست الکترونیکی|رایانامه"],
  ["website", "web ?site|web ?page|home ?page|site url|site|url|وب ?سایت|سایت|وبگاه|تارنما|نشانی اینترنتی|ادرس اینترنتی"],
  ["fax", "fax|فکس|نمابر|دورنگار"],
  ["companyId", "شناسه ملی|company national id|legal id"],
  ["regNo", "شماره ثبت(?: شرکت)?(?! شده| نام)|registration (?:no|number)|company number|reg ?(?:no|number)"],
  ["economicCode", "کد اقتصادی|شماره اقتصادی|شناسه مالیاتی|economic ?(?:code|number|no)|vat(?: ?(?:id|number|no))?|tax ?(?:id|number|no|code)"],
  ["nationalCode", "کد ملی|شماره ملی|کدملی|national ?(?:code|id|number|no)|melli ?code|code ?melli"],
  ["iban", "شبا|شماره شبا|iban|sheba"],
  ["postalCode", "کد ?پستی|postal ?code|post ?code|zip(?: ?code)?|postal"],
  ["mobile", "موبایل|تلفن همراه|شماره همراه|همراه|گوشی|mobile(?: ?(?:number|no|phone))?|cell ?phone|cell"],
  ["phone", "تلفن(?: ثابت)?|شماره تماس|تماس|tel|telephone|phone ?(?:number|no)?|landline"],
  ["birthDate", "تاریخ تولد|تولد|birth ?(?:date|day)|date of birth|dob|bday"],
  ["province", "استان|province|state|region"],
  ["city", "شهر|شهرستان|city|town"],
  ["country", "کشور|country"],
  ["address", "نشانی|ادرس|address(?: ?(?:line)? ?1)?|street(?: address)?"],
  ["ceoName", "(?:نام )?(?:و نام خانوادگی )?مدیر ?عامل|ceo(?: name)?|managing director"],
  ["jobTitle", "سمت|سمت شغلی|عنوان شغلی|شغل|job ?title|job|position|occupation|role"],
  ["fatherName", "نام پدر|father ?s? ?name|father"],
  ["fullName", "نام و ?نام خانوادگی|نام و نشان|نام کامل|full ?name|first and last name|contact name|contact person|نام رابط"],
  ["lastName", "نام خانوادگی|نام فامیل|فامیلی|فامیل|last ?name|lname|surname|family ?name"],
  ["firstName", "نام کوچک|first ?name|fname|given ?name|forename"],
  ["companyName", "(?:نام )?(?:شرکت|سازمان|موسسه|کسب و کار|محل کار)|company(?: ?name)?|organi[sz]ation(?: ?name)?|business ?name|legal ?name|employer"],
  ["gender", "جنسیت|gender|sex"],
].map(([key, alt]) => [key, profileWords(alt)]);

const PROFILE_AUTOCOMPLETE = {
  "given-name": "firstName", "family-name": "lastName", name: "fullName", email: "email",
  tel: "phone", "tel-national": "phone", organization: "companyName", "organization-title": "jobTitle",
  "street-address": "address", "address-line1": "address", "address-level1": "province", "address-level2": "city",
  "postal-code": "postalCode", country: "country", "country-name": "country", bday: "birthDate", sex: "gender", url: "website",
};

// Field descriptor: { type, autocomplete, sources: [label, nearby text, aria-label, placeholder, name, id] }
// Returns { key } for a known field, { custom: "clean label", label } for a labelled unknown one,
// { sensitive: true } or {} otherwise.
function profileClassifyField(d) {
  const type = (d.type || "text").toLowerCase();
  const sources = (d.sources || []).map(profileCleanLabel);
  const ac = String(d.autocomplete || "").toLowerCase().split(/\s+/).filter((t) => t && t !== "webauthn").pop() || "";
  if (type === "password" || /^cc-|password|one-time-code/.test(ac)) return { sensitive: true };
  if (sources.some((s) => PROFILE_SENSITIVE.test(s))) return { sensitive: true };
  if (PROFILE_AUTOCOMPLETE[ac]) return { key: PROFILE_AUTOCOMPLETE[ac] };

  for (const s of sources) {
    if (!s) continue;
    if (PROFILE_IGNORE.test(s)) {
      // «عنوان شغلی» contains an ignored word but is a real field.
      if (!/(?:^| )(?:عنوان شغلی|job ?title)(?: |$)/.test(s)) return {};
    }
    const rule = PROFILE_RULES.find(([, re]) => re.test(s));
    if (rule) return { key: rule[0] };
    if (s === "نام" || s === "name") return { key: "name?" }; // settled by profileClassifyForm
  }
  if (type === "email") return { key: "email" };
  if (type === "tel") return { key: "phone" };
  if (type === "url") return { key: "website" };

  // Only text a person would read counts as a custom label, not name/id attributes.
  const i = sources.slice(0, 4).findIndex((s) => s.length >= 2 && s.length <= 50 && /\p{L}/u.test(s));
  if (i !== -1) return { custom: sources[i], label: String(d.sources[i]).replace(/[*:：]+/g, " ").replace(/\s+/g, " ").trim() };
  return {};
}

// Classifies all fields of one form together. siteMap holds this site's learned corrections.
function profileClassifyForm(descriptors, siteMap) {
  const out = descriptors.map((d) => {
    const r = profileClassifyField(d);
    const fixed = siteMap && d.sig ? siteMap[d.sig] : null;
    return fixed && !r.sensitive ? { key: fixed } : r;
  });
  // A bare «نام» is a first name only when the form asks for the last name separately.
  const hasLast = out.some((r) => r.key === "lastName");
  out.forEach((r) => {
    if (r.key === "name?") r.key = hasLast ? "firstName" : "fullName";
  });
  return out;
}

// Which spelling a field wants: true = Persian, false = Latin, null = unknown.
function profileWantsPersian(d) {
  const text = (d.sources || []).slice(0, 4).join(" ");
  if (/انگلیسی|لاتین|\benglish\b|\blatin\b/i.test(text)) return false;
  if (PROFILE_FA_RE.test(text)) return true;
  return /[a-z]/i.test(text) ? false : null;
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

function profileCleanValue(key, value) {
  let v = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  const f = PROFILE_FIELDS[key];
  if (f && f.ltr) v = profileLatinDigits(v);
  if (key === "email") v = v.toLowerCase();
  if (key === "iban") v = v.replace(/\s/g, "").toUpperCase();
  return v;
}

// Some forms take an Iranian mobile as «912…» or «+98912…»; keep the form that works everywhere, «0912…».
function profileMobile(value) {
  const m = profileLatinDigits(value).replace(/[\s()-]/g, "").match(/^(?:\+?98|0098|0)?(9\d{9})$/);
  return m ? "0" + m[1] : value;
}

// Two spellings of the same value compare equal: ۰۹۱۲… / +98912…, ي/ی, extra spaces.
function profileSame(key, a, b) {
  const n = (x) => {
    if (key === "mobile" || key === "phone" || key === "fax") {
      return profileLatinDigits(x).replace(/\D/g, "").replace(/^(?:0098|98(?=\d{10}$)|0)/, "");
    }
    if (key === "email" || key === "website") return String(x).trim().toLowerCase().replace(/\/+$/, "");
    return profileNormText(x);
  };
  return n(a) === n(b);
}

function profileLooksLikeCard(v) {
  const d = profileLatinDigits(v).replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

// Is this value good enough to be learned from a page?
function profileLearnable(key, value) {
  const v = profileCleanValue(key, value);
  if (!v || v.length > 300) return false;
  if (PROFILE_FIELDS[key] && PROFILE_FIELDS[key].manual) return false;
  if (profileLooksLikeCard(v) || /^ir\d{24}$/i.test(v.replace(/\s/g, ""))) return false;
  const digits = v.replace(/\D/g, "").length;
  switch (key) {
    case "email": return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
    case "mobile": case "phone": case "fax": return /^[+\d\s().-]+$/.test(v) && digits >= 5 && digits <= 15;
    case "website": return /^(?:https?:\/\/)?[^\s/]+\.[^\s]{2,}$/i.test(v);
    case "postalCode": return v.length <= 12 && digits >= 3;
    case "companyId": case "regNo": case "economicCode": return digits >= 2;
    case "firstName": case "lastName": case "fullName": case "fatherName": case "ceoName": return /\p{L}{2}/u.test(v) && !/\d/.test(v) && v.length <= 80;
    default: return v.length >= 2 || key === "gender";
  }
}

function profileValues(profile, key) {
  return (profile && profile.fields && profile.fields[key]) || [];
}

// Best value of a profile for a field, or "". Falls back to values that can be derived.
function profilePick(profile, key, wantsPersian) {
  const best = (k) => {
    const list = profileValues(profile, k);
    if (!list.length) return "";
    const f = PROFILE_FIELDS[k];
    if (f && f.script && wantsPersian != null) {
      const hit = list.find((e) => PROFILE_FA_RE.test(e.v) === wantsPersian);
      if (hit) return hit.v;
    }
    return list[0].v;
  };
  const own = best(key);
  if (own) return own;
  if (key === "fullName") return [best("firstName"), best("lastName")].filter(Boolean).join(" ");
  if (key === "firstName" || key === "lastName") {
    // Only an unambiguous two-word name is split («محمد رضا کریمی» is not).
    const parts = best("fullName").split(" ");
    return parts.length === 2 ? parts[key === "firstName" ? 0 : 1] : "";
  }
  if (key === "phone") return best("mobile");
  return "";
}

function profileFieldLabel(profile, key) {
  if (PROFILE_FIELDS[key]) return PROFILE_FIELDS[key].label;
  return (profile && profile.labels && profile.labels[key]) || key.slice(PROFILE_CUSTOM_PREFIX.length);
}

// ---------------------------------------------------------------------------
// Choosing a profile
// ---------------------------------------------------------------------------

// The profile to offer first for a form with these field keys.
function profileDefault(data, host, keys) {
  const list = data.profiles;
  const byId = (id) => list.find((p) => p.id === id);
  const remembered = byId(data.siteProfile[host]);
  if (remembered) return remembered;
  const active = byId(data.activeId) || list[0] || null;
  const wanted = ["company", "person"].find((t) => (keys || []).some((k) => PROFILE_FIELDS[k] && PROFILE_FIELDS[k].only === t));
  if (!active || !wanted || active.type === wanted) return active;
  return list.filter((p) => p.type === wanted).sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0))[0] || active;
}

// Where a learned value goes: a company's registration number never lands in a person's profile.
// When it isn't clear which other profile is meant, nothing is learned.
function profileRoute(data, key, target) {
  const only = PROFILE_FIELDS[key] && PROFILE_FIELDS[key].only;
  if (!only || !target || target.type === only) return target;
  const others = data.profiles.filter((p) => p.type === only);
  return others.length === 1 ? others[0] : null;
}

// ---------------------------------------------------------------------------
// Changes. Every write goes through profileApply in the background worker.
// ---------------------------------------------------------------------------

function profileNormalizeData(raw) {
  const d = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: d.enabled !== false,
    learn: d.learn !== false,
    activeId: d.activeId || "",
    profiles: (Array.isArray(d.profiles) ? d.profiles : []).map((p) => ({ ...p, fields: p.fields || {}, labels: p.labels || {} })),
    siteProfile: d.siteProfile || {},
    siteMap: d.siteMap || {},
    blockedHosts: Array.isArray(d.blockedHosts) ? d.blockedHosts : [],
  };
}

// Adds a value seen on a page. A new value starts as an alternative; using it twice in a row makes
// it the main one, unless the user typed the main one in Settings (pinned).
function profileLearnValue(profile, key, value, host, now) {
  const v = profileCleanValue(key, value);
  const list = (profile.fields[key] = profileValues(profile, key).slice());
  const isFa = (x) => PROFILE_FA_RE.test(x);
  const rival = (e) => !(PROFILE_FIELDS[key] && PROFILE_FIELDS[key].script) || isFa(e.v) === isFa(v);

  let entry = list.find((e) => profileSame(key, e.v, v));
  const isNew = !entry;
  if (isNew) {
    entry = { v, s: 0, t: now, host };
    list.push(entry);
  }
  list.forEach((e) => { if (e !== entry && rival(e)) e.s = 0; });
  entry.s = (entry.s || 0) + 1;
  entry.t = now;

  const main = list.find((e) => rival(e));
  if (main !== entry && !main.pinned && entry.s >= 2) {
    list.splice(list.indexOf(entry), 1);
    list.splice(list.indexOf(main), 0, entry);
  }
  while (list.length > PROFILE_MAX_VALUES) {
    // Drop the longest-unused alternative; never the main, pinned or just-seen value.
    const old = list.slice(1).filter((e) => e !== entry && !e.pinned).sort((a, b) => a.t - b.t)[0];
    if (!old) break;
    list.splice(list.indexOf(old), 1);
  }
  return isNew;
}

const PROFILE_BAD_KEY = /^(?:__proto__|constructor|prototype)$/;

// Applies one operation to a copy of the data. Returns { data, result }.
function profileApply(raw, op, now) {
  const data = profileNormalizeData(JSON.parse(JSON.stringify(raw || {})));
  const p = data.profiles.find((x) => x.id === op.id);
  const host = PROFILE_BAD_KEY.test(op.host || "") ? "" : op.host || "";
  let result = {};

  switch (op.op) {
    case "create": {
      const type = op.type === "company" ? "company" : "person";
      const id = "pf_" + now.toString(36) + Math.random().toString(36).slice(2, 7);
      const base = type === "company" ? "شرکت من" : "من";
      const names = new Set(data.profiles.map((x) => x.name));
      let name = String(op.name || "").trim() || base;
      for (let i = 2; names.has(name); i++) name = base + " " + i.toLocaleString("fa-IR");
      data.profiles.push({ id, type, name, usedAt: 0, fields: {}, labels: {} });
      if (!data.activeId) data.activeId = id;
      result = { id };
      break;
    }
    case "rename":
      if (p && String(op.name || "").trim()) p.name = String(op.name).trim().slice(0, 60);
      break;
    case "remove":
      data.profiles = data.profiles.filter((x) => x.id !== op.id);
      if (data.activeId === op.id) data.activeId = data.profiles[0] ? data.profiles[0].id : "";
      Object.keys(data.siteProfile).forEach((h) => { if (data.siteProfile[h] === op.id) delete data.siteProfile[h]; });
      break;
    case "activate":
      if (p) data.activeId = p.id;
      break;
    case "flags":
      if (typeof op.enabled === "boolean") data.enabled = op.enabled;
      if (typeof op.learn === "boolean") data.learn = op.learn;
      break;
    case "set": {
      // Typed in Settings: replaces the main value and pins it.
      if (!p || !op.key) break;
      let key = op.key;
      if (key === PROFILE_CUSTOM_PREFIX) {
        const clean = profileCleanLabel(op.label);
        if (!clean || PROFILE_SENSITIVE.test(clean)) { result = { error: "label" }; break; }
        key += clean;
        p.labels[key] = String(op.label).trim();
      }
      const v = profileCleanValue(key, op.value);
      const rest = profileValues(p, key).slice(1).filter((e) => !profileSame(key, e.v, v));
      const list = v ? [{ v, s: 1, t: now, host: "", pinned: true }, ...rest] : rest;
      if (list.length) p.fields[key] = list;
      else { delete p.fields[key]; delete p.labels[key]; }
      break;
    }
    case "promote":
    case "forget": {
      if (!p) break;
      const list = profileValues(p, op.key).slice();
      const i = list.findIndex((e) => e.v === op.value);
      if (i === -1) break;
      const [entry] = list.splice(i, 1);
      if (op.op === "promote") list.unshift({ ...entry, pinned: true });
      if (list.length) p.fields[op.key] = list;
      else { delete p.fields[op.key]; delete p.labels[op.key]; }
      break;
    }
    case "block":
      if (!host) break;
      data.blockedHosts = data.blockedHosts.filter((h) => h !== host);
      if (op.on) data.blockedHosts.push(host);
      break;
    case "used":
      if (!p || !host) break;
      data.siteProfile[host] = p.id;
      p.usedAt = now;
      break;
    case "map":
      // The user picked a value for a field we got wrong or did not know: remember it for this site.
      if (!host || !op.sig || PROFILE_BAD_KEY.test(op.sig)) break;
      data.siteMap[host] = { ...data.siteMap[host], [op.sig]: op.key };
      break;
    case "learn": {
      result = { learned: [] };
      if (!data.enabled || !data.learn || data.blockedHosts.includes(host)) break;
      const target = p || profileDefault(data, host, (op.items || []).map((it) => it.key));
      (op.items || []).slice(0, 80).forEach((it) => {
        let key = it.key;
        const custom = !key && it.custom;
        if (custom) key = PROFILE_CUSTOM_PREFIX + it.custom;
        if (!key || !(PROFILE_FIELDS[key] || key.startsWith(PROFILE_CUSTOM_PREFIX))) return;
        // A mobile number typed into a generic phone field is still a mobile number.
        if (key === "phone" && /^(?:\+?98|0098|0)?9\d{9}$/.test(profileLatinDigits(it.value).replace(/[\s()-]/g, ""))) key = "mobile";
        const value = key === "mobile" ? profileMobile(it.value) : it.value;
        if (!profileLearnable(key, value)) return;
        const dest = profileRoute(data, key, target);
        if (!dest) return;
        if (!profileValues(dest, key).length) {
          const derived = profilePick(dest, key, PROFILE_FA_RE.test(value));
          if (derived && profileSame(key, derived, value)) return;
          if (custom && Object.keys(dest.labels).length >= PROFILE_MAX_CUSTOM) return;
        }
        if (custom && !dest.labels[key]) dest.labels[key] = String(it.label || it.custom).slice(0, 60);
        if (profileLearnValue(dest, key, value, host, now)) {
          result.learned.push({ id: dest.id, profile: dest.name, key, label: profileFieldLabel(dest, key), value: profileCleanValue(key, value) });
        }
      });
      break;
    }
  }
  return { data, result };
}

// ---------------------------------------------------------------------------
// Extension glue
// ---------------------------------------------------------------------------

function profilesLoad(callback) {
  chrome.storage.local.get([PROFILES_KEY], (r) => callback(profileNormalizeData(r && r[PROFILES_KEY])));
}

function profilesSend(op, callback) {
  try {
    chrome.runtime.sendMessage({ type: "dastkhat_profiles", op }, (resp) => {
      if (chrome.runtime.lastError) resp = null;
      if (callback) callback(resp || {});
    });
  } catch (err) {
    // The extension was updated while this page stayed open; a reload fixes it.
    if (callback) callback({});
  }
}
