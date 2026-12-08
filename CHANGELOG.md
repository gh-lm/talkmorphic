# Changelog

## Unreleased

- A language switch with 20 languages: Čeština, Dansk, Deutsch, Ελληνικά, English, Español, Suomi, Français, Bahasa Indonesia, Italiano, 日本語, 한국어, Norsk bokmål, Nederlands, Polski, Português, Română, Svenska, Türkçe and 简体中文. Every page has a language box with flags.
- The Cheese Podcast demo has new voices for Tom Curd and Wendy Rind, and a take of 3 minutes 24 seconds.
- The demo is now called The Cheese Podcast, not Cheese Talk. Deleting the demo clears either title.
- The licence text is now in the Docker image.
- A README with pictures, a security policy and this changelog.

## 0.1.0 (2026-12-08)

- Every install is claimed through a one-time setup link printed in the container log.
- Adding a passkey or changing the authenticator asks for the password and the current code.
- The passkey and relay switches are on the Settings page, and passkeys are on by default.
- Hosted studios: a `setup-link` command, a storage cap, and trial and paid sizes.
- A new Cheese Podcast demo with Tom Curd and Wendy Rind and a cartoon video.
- The tests run before the image is built, and the build steps are pinned by checksum.
- Personal names are out of the code comments, and some wording is fixed.

## 2026-11-30

- The first commit: the browser recording studio as a program of its own. Rooms by link, a file per voice, a video of everyone, a mix, chapters, a co-host, going live with a chat, OBS and YouTube, and a relay for strict networks.
