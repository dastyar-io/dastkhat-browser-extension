# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.6.0] - 2026-12-25

### Added
- Form autofill with person and company profiles. It recognizes Persian and English fields, fills a form in one click, and learns from the forms you submit. Off until you create a profile.
- Unit tests for the autofill rules (`npm test`).

### Fixed
- YouTube captions no longer flash the default font before the chosen font is applied.

### Added
- Google, YouTube, Telegram, Instagram and X are enabled by default (Arena was already listed).

### Changed
- Reorganized the source into `src/` (by feature) and `assets/`; the build output is unchanged.
- Shortened the manifest description to fit the 132-character store limit.

### Added
- Persian README, architecture notes, third-party notices and community files.

## [0.4.0]

- First public open-source release.
- Cross-browser builds for Chrome, Edge and Firefox (`npm run build`).
- Commercial fonts removed from public builds; open-source fonts only.
