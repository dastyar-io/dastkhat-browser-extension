# Architecture

Dastkhat is a dependency-free Manifest V3 extension written in plain JavaScript. There is no bundler: `scripts/build.mjs` copies files from `src/` and `assets/` into a flat package per browser under `dist/`.

## Components

| Path | Role |
| --- | --- |
| `src/background/background.js` | Service worker. Calls the provider you picked in Settings directly (Anthropic `/v1/messages`, or any OpenAI-compatible `/chat/completions`) using the key stored in `chrome.storage.local`. |
| `src/content/content.js`, `content.css` | Highlighting, the selection toolbar, live Persian detection in text fields (a character-ratio check on the Persian Unicode block), and applying `direction: rtl`, `text-align: right` and the chosen font to elements or fields that cross the Persian-text threshold, not the whole page. |
| `src/content/autofill.js` | Form autofill: the in-field button and menu, filling, and collecting submitted values. |
| `src/popup/` | Toolbar popup: toggle Persian mode and fill the form on the current tab. |
| `src/options/` | Settings page: fonts, auto-enabled domains, AI providers, highlights, autofill profiles (`profiles-panel.js`). |
| `src/shared/` | `providers.js` (provider presets), `defaults.js` (default settings), `fonts.js` (font catalog), `profiles.js` (autofill field recognition and learning rules; pure logic, tested in `tests/`). |
| `assets/fonts/` | Bundled fonts. Proprietary faces are flagged `proprietary: true` in `fonts.js` and stripped from every public build. |

## Build output

`npm run build` produces `dist/<target>/` plus `dist/dastkhat-<version>-<target>.zip` for `chrome`, `edge` and `firefox`, and a source archive. The Firefox build swaps in a background-scripts manifest and Gecko settings, and drops the Chromium-only `favicon` permission.

## Security notes

API keys are stored unencrypted in the extension's local storage of your own browser profile and sent only to the endpoint you configure. This is normal for a personal-use extension; do not share a profile with a key saved in it. Autofill profiles are stored the same way.

## Autofill

Profiles live under `dastkhat_profiles` in `chrome.storage.local`, apart from the settings. All writes go through one queue in the background worker, so tabs and frames cannot overwrite each other.

- **Recognition:** the `autocomplete` attribute, then the label, nearby text, placeholder, name and id, matched against Persian and English rules. Corrections are remembered per site.
- **Learning:** a new value is stored as an alternative. Submitting it twice in a row makes it the main value, unless the main value was typed in Settings. Persian and Latin spellings are kept side by side.
- **Safety:** filling needs a real click, the menu is in a closed shadow root, and hidden fields are skipped. Password, card and one-time-code fields are never filled or learned; national ID and IBAN are never learned.

## Known limitations

- Autofill ignores forms inside frames from another site, and dropdowns that are not real `<select>` elements.
- Highlight restore can fail if the page text changed since saving, or if the same text appears several times (only the first match is restored).
- Persian detection is a simple heuristic, so short or mixed-language text can be misclassified.
- AI responses are not streamed yet; the panel shows a placeholder until the full reply arrives.
