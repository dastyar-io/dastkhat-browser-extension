# Store listing copy (Chrome Web Store, Edge Add-ons, AMO)

The package name and summary below are already in `src/manifest.json`. Chrome shows that name on the store card and on `chrome://extensions`. The toolbar tooltip stays `Dastkhat` (`action.default_title`).

**Name (40 / 45):** Dastkhat | دستخط — فونت فارسی و راست‌چین
**Category:** Accessibility (Chrome/Edge) · Language Support (AMO)
**Summary (71 / 132):** فونت فارسی و راست‌چین هر سایت، هایلایت و بازنویسی. ساده، روی همین صفحه.

**Description** (paste into the store dashboard; the manifest only carries the summary):

```
دستخط وب را برای خواندن و نوشتن فارسی مرتب می‌کند.

• راست‌چین و فونت فارسی، روی همین صفحه یا سایت‌هایی که انتخاب می‌کنید
• هایلایت متن، که دفعه بعد سر جایش است
• بازنویسی، ترجمه، خلاصه و نگارش روی متن انتخاب‌شده، با کلید خودتان
• پر کردن فرم با پروفایل شخصی یا شرکت، که از فرم‌های خودتان کامل‌تر می‌شود و فقط در مرورگر می‌ماند
• بدون حساب و بدون آمارگیری. کد باز است.

Dastkhat makes any page comfortable in Persian: RTL and a Persian font, highlights that stay, rewrite or translate on the text you select, and form filling from profiles that stay in your browser. You bring your own API key. No account, no analytics.

Source: https://github.com/dastyar-io/dastkhat-browser-extension
```

## Screenshots

Five frames, 1280×800. Generate them with `python3 store/tools/screenshots/build.py`. Upload in this order. The first frame is the one search results show.

1. `1-persian-mode.png` — before/after, «هر صفحه‌ای، خوانا و راست‌چین»
2. `2-one-switch.png` — one switch for this site
3. `3-highlight-rewrite.png` — highlight and rewrite on a selection
4. `4-any-site.png` — not only chatbots
5. `5-private.png` — your key, no account

## Dashboard edits (not in the zip)

Chrome Web Store → the item → Store listing:

1. **Category:** Accessibility. Leave the package name as uploaded. Do not type a longer title over it.
2. **Description:** paste the block above. Do not add a changelog or a request for stars.
3. **Language:** add Persian (`fa`) as a listing language if the dashboard offers it, with the same Persian description. Keep English as the second block already inside the description.
4. **Screenshots:** delete old ones, upload the five PNGs from `store/screenshots/` in the order above.
5. **Privacy:** Website content is collected only when the user runs an AI action, sent only to the provider they configured, not sold, not used for unrelated purposes. Link `PRIVACY.md`.
6. Leave the promotional tile empty until a 440×280 tile exists. A weak tile is worse than none.

## Permission justifications (paste into the store forms)
- **storage:** saves settings, highlights, autofill profiles and the user's AI provider config locally.
- **activeTab:** lets the popup read/toggle Persian mode on the current tab.
- **favicon (Chromium only):** shows site icons in the settings page.
- **Host access `<all_urls>`:** content script must run on any site to apply RTL/fonts/highlights and fill forms; background worker calls the AI endpoint the user configures (arbitrary user-chosen host).
- **Remote code:** none. All code and fonts are bundled.
- **Data usage:** selected text is sent only to the user-configured AI provider on explicit click. Declare "Website content" collection, not sold, not used for unrelated purposes; link PRIVACY.md. Autofill profiles (names, contact details) are stored on the device only and never transmitted by the extension; check whether the store form also wants "Personally identifiable information" declared.

## Required assets (you must create)
- Screenshots: 1280×800 (min 1, up to 5) · Small promo tile 440×280 (Chrome) · Marquee 1400×560 (optional)
- Icon 128×128: already in `assets/icons/`.

## Submission steps
1. `npm run build`
2. Chrome: https://chrome.google.com/webstore/devconsole → upload `dist/dastkhat-<ver>-chrome.zip` ($5 one-time developer fee).
3. Edge: https://partner.microsoft.com/dashboard/microsoftedge → upload `dist/dastkhat-<ver>-edge.zip`.
4. Firefox: https://addons.mozilla.org/developers/ → upload `dist/dastkhat-<ver>-firefox.zip`; when asked for source, upload `dist/dastkhat-<ver>-source.zip` and note "run `npm run build`" (no minification, so source equals package).
