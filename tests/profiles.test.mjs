// Run with: npm test
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../src/shared/profiles.js", import.meta.url), "utf8");
const api = vm.runInNewContext(
  src + "\n({ profileClassifyForm, profileWantsPersian, profileApply, profilePick, profileDefault, profileLearnable, profileSame })",
  {}
);
const plain = (x) => JSON.parse(JSON.stringify(x));

const kinds = (labels, map) =>
  plain(api.profileClassifyForm(labels.map((l) => (typeof l === "string" ? { sources: [l] } : l)), map)).map(
    (r) => (r.sensitive ? "SENSITIVE" : r.key || (r.custom ? "custom" : "-"))
  );

function setup(...types) {
  let data = {};
  let now = 1000;
  const run = (op) => {
    const r = api.profileApply(data, op, ++now);
    data = plain(r.data);
    return plain(r.result);
  };
  const ids = types.map((type) => run({ op: "create", type }).id);
  const get = (id) => data.profiles.find((p) => p.id === id);
  const vals = (id, key) => (get(id).fields[key] || []).map((e) => e.v);
  return { run, ids, get, vals, data: () => data };
}

test("recognizes Persian labels", () => {
  assert.deepEqual(
    kinds(["نام *", "نام خانوادگی:", "شماره‌ی موبایل", "آدرس ايميل", "کد پستی", "استان", "شهر", "نشانی", "نام پدر", "کد ملی"]),
    ["firstName", "lastName", "mobile", "email", "postalCode", "province", "city", "address", "fatherName", "nationalCode"]
  );
  assert.deepEqual(
    kinds(["نام شرکت", "شناسه ملی", "شماره ثبت", "کد اقتصادی", "ایمیل شرکت", "تلفن شرکت", "آدرس سایت", "نام مدیرعامل", "عنوان شغلی"]),
    ["companyName", "companyId", "regNo", "economicCode", "email", "phone", "website", "ceoName", "jobTitle"]
  );
});

test("recognizes English labels and attribute names", () => {
  assert.deepEqual(
    kinds(["First name", "txtLastName", "Company", "VAT number", "ZIP code", "date_of_birth", "phoneNumber"]),
    ["firstName", "lastName", "companyName", "economicCode", "postalCode", "birthDate", "phone"]
  );
  assert.deepEqual(kinds([{ autocomplete: "shipping given-name", sources: ["x"] }, { type: "tel", sources: [] }]), ["firstName", "phone"]);
});

test("a bare name is a full name unless the last name is asked separately", () => {
  assert.deepEqual(kinds(["نام", "ایمیل"]), ["fullName", "email"]);
  assert.deepEqual(kinds(["Name", "Surname"]), ["firstName", "lastName"]);
});

test("never touches secrets or free text", () => {
  assert.deepEqual(
    kinds(["رمز عبور", "شماره کارت", "CVV2", "کد تأیید", "Card number", "Passport", { autocomplete: "cc-name", sources: ["Name"] }, { type: "password", sources: ["ایمیل"] }]),
    Array(8).fill("SENSITIVE")
  );
  assert.deepEqual(kinds(["جستجو", "نام کاربری", "متن پیام", "کد تخفیف", "Username", "مبلغ"]), Array(6).fill("-"));
  assert.deepEqual(kinds(["نام محصول", "نام مدرسه", "Passenger notes"]), ["custom", "custom", "-"]);
  // A site correction cannot override the secret check.
  assert.deepEqual(kinds([{ sig: "a", sources: ["رمز"] }], { a: "email" }), ["SENSITIVE"]);
});

test("rejects bad or secret values", () => {
  assert.equal(api.profileLearnable("email", "ali@"), false);
  assert.equal(api.profileLearnable("c:شماره", "4111 1111 1111 1111"), false);
  assert.equal(api.profileLearnable("c:شماره", "IR062960000000100324200001"), false);
  assert.equal(api.profileLearnable("nationalCode", "0012345679"), false);
  assert.equal(api.profileLearnable("mobile", "۰۹۱۲۱۲۳۴۵۶۷"), true);
});

test("learns, then switches after two uses in a row", () => {
  const { run, ids: [id], vals } = setup("person");
  const learn = (value) => run({ op: "learn", host: "a.ir", items: [{ key: "city", value }] }).learned.length;
  assert.equal(learn("تهران"), 1);
  assert.equal(learn("شیراز"), 1);
  assert.deepEqual(vals(id, "city"), ["تهران", "شیراز"]);
  learn("تهران");
  learn("شیراز");
  assert.deepEqual(vals(id, "city"), ["تهران", "شیراز"]);
  learn("شیراز");
  assert.deepEqual(vals(id, "city"), ["شیراز", "تهران"]);
});

test("a value typed in Settings is not replaced by learning", () => {
  const { run, ids: [id], vals } = setup("person");
  run({ op: "set", id, key: "email", value: "me@a.ir" });
  for (let i = 0; i < 4; i++) run({ op: "learn", host: "a.ir", items: [{ key: "email", value: "other@a.ir" }] });
  assert.deepEqual(vals(id, "email"), ["me@a.ir", "other@a.ir"]);
});

test("the same number in another format is not a new value", () => {
  const { run, ids: [id], vals } = setup("person");
  run({ op: "learn", host: "a.ir", items: [{ key: "phone", value: "۰۹۱۲ ۱۲۳ ۴۵۶۷" }] });
  run({ op: "learn", host: "a.ir", items: [{ key: "mobile", value: "+989121234567" }] });
  assert.deepEqual(vals(id, "mobile"), ["09121234567"]);
  assert.deepEqual(vals(id, "phone"), []);
});

test("keeps Persian and Latin spellings side by side", () => {
  const { run, ids: [id], get } = setup("person");
  run({ op: "learn", host: "a.ir", items: [{ key: "firstName", value: "علی" }, { key: "lastName", value: "کریمی" }] });
  run({ op: "learn", host: "b.com", items: [{ key: "firstName", value: "Ali" }, { key: "lastName", value: "Karimi" }] });
  assert.equal(api.profilePick(get(id), "fullName", true), "علی کریمی");
  assert.equal(api.profilePick(get(id), "fullName", false), "Ali Karimi");
  assert.equal(api.profileWantsPersian({ sources: ["نام (انگلیسی)"] }), false);
});

test("company and person data stay apart", () => {
  const { run, ids: [person, company], vals, data } = setup("person", "company");
  const items = [{ key: "regNo", value: "12345" }, { key: "companyName", value: "دستیار" }];
  assert.equal(api.profileDefault(data(), "x.ir", ["regNo"]).id, company);
  run({ op: "learn", host: "x.ir", items });
  assert.deepEqual(vals(company, "regNo"), ["12345"]);
  // Even when the person profile was chosen, a registration number goes to the only company.
  run({ op: "learn", id: person, host: "x.ir", items: [{ key: "regNo", value: "777" }] });
  assert.deepEqual(vals(person, "regNo"), []);
  assert.deepEqual(vals(company, "regNo"), ["12345", "777"]);
});

test("respects the switches and blocked sites", () => {
  const { run, ids: [id], vals } = setup("person");
  const items = [{ key: "city", value: "یزد" }];
  run({ op: "block", host: "a.ir", on: true });
  run({ op: "learn", host: "a.ir", items });
  run({ op: "flags", learn: false });
  run({ op: "learn", host: "b.ir", items });
  assert.deepEqual(vals(id, "city"), []);
});

test("learns nothing before the user creates a profile", () => {
  const { run, data } = setup();
  run({ op: "learn", host: "a.ir", items: [{ key: "city", value: "یزد" }] });
  assert.deepEqual(data().profiles, []);
});

test("custom fields are learned, listed and removable", () => {
  const { run, ids: [id], get } = setup("person");
  run({ op: "learn", host: "a.ir", items: [{ custom: "نام مدرسه", label: "نام مدرسه", value: "البرز" }] });
  assert.equal(get(id).labels["c:نام مدرسه"], "نام مدرسه");
  run({ op: "forget", id, key: "c:نام مدرسه", value: "البرز" });
  assert.deepEqual([get(id).fields, get(id).labels], [{}, {}]);
  assert.equal(run({ op: "set", id, key: "c:", label: "رمز عبور", value: "x" }).error, "label");
});

test("removing a profile clears its references", () => {
  const { run, ids: [a, b], data } = setup("person", "company");
  run({ op: "used", id: a, host: "a.ir" });
  run({ op: "remove", id: a });
  assert.equal(data().activeId, b);
  assert.deepEqual(data().siteProfile, {});
});
