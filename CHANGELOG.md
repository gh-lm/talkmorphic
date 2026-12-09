# Changelog

## 0.2.0 (2026-12-09)

- A studio upgraded from an earlier version with no passkey and no authenticator asks for one at the next sign-in, so whoever holds the password adds the first second step.
- A take is no longer lost to one press of Stop or a closed tab. The first press turns the Stop button to Press Again for four seconds, in a clear style. Closing or reloading the main host's tab mid-take shows the browser's own leave-page warning, and never at any other time.
- If the main host has been gone for two minutes and no co-host has taken over, the studio stops the take itself, keeps the files that arrived and logs one line.
- A running take shows at the top of Recordings with a Stop button that ends it the same way.
- A new End button beside Leave, for the main host. It puts everybody out and switches the room off, with every guest and co-host link still working. It is refused, in red words, while a take runs or a file of a finished take is still on its way up. Everyone else sees Room Ended, and the host goes back to Room.
- Report a Mistake under the language box now opens talkmorphic.com/translate for that language, in the same tab, in place of a GitHub issue.
- The 20 languages now work in the Docker image. The translations were left out of it, so every page stayed in English.
- A second step is now required of the owner. A password alone never signs in: setup cannot finish, and the studio cannot be used, until a passkey or an authenticator is added. An owner already set up with neither is sent to add one straight after the password.
- Adding the first second step shows 10 one-time recovery codes, once. Each works once in place of a code at sign-in, and new codes on Account void the old ones.
- The authenticator can be turned off, and the last passkey removed, only while another second step remains. Passkeys cannot be switched off in Settings without the authenticator.
- On the sign-in page the passkey button comes first.
- The `sign-in-link` command now also removes the passkeys, the authenticator and the recovery codes, so a new second step is forced at the next sign-in.
- Every backup is sealed before it is written. A downloaded backup needs a passphrase typed twice, and restoring asks for it; the download is now a form post, not an address. Nightly backups are sealed with the studio's key. The file format is now TMBK2, in 64 KiB chunks, so a wrong key, a changed byte, a missing or reordered chunk or a cut file is refused with a message.
- Backups made before this change (TMBK1, unsealed) can still be restored, and are never written again. Nightly backups kept from before are sealed at the next start.
- A new `/health` address answers as soon as the studio starts, so the relay no longer waits for the owner to be set up.
- Every answer from the studio carries Strict-Transport-Security, so a browser that reached it over HTTPS keeps to HTTPS.

## 0.1.0 (2026-12-08)

The first release.

- A language switch with 20 languages: Čeština, Dansk, Deutsch, Ελληνικά, English, Español, Suomi, Français, Bahasa Indonesia, Italiano, 日本語, 한국어, Norsk bokmål, Nederlands, Polski, Português, Română, Svenska, Türkçe and 简体中文. Every page has a language box with flags.
- The Cheese Podcast demo has new voices for Tom Curd and Wendy Rind, and a take of 3 minutes 24 seconds.
- The demo is now called The Cheese Podcast, not Cheese Talk. Deleting the demo clears either title.
- The licence text is now in the Docker image.
- A README with pictures, a security policy and this changelog.
- Every install is claimed through a one-time setup link printed in the container log.
- Adding a passkey or changing the authenticator asks for the password and the current code.
- The passkey and relay switches are on the Settings page, and passkeys are on by default.
- Hosted studios: a `setup-link` command, a storage cap, and trial and paid sizes.
- A new Cheese Podcast demo with Tom Curd and Wendy Rind and a cartoon video.
- The tests run before the image is built, and the build steps are pinned by checksum.

## 2026-11-30

- The first commit: the browser recording studio as a program of its own. Rooms by link, a file per voice, a video of everyone, a mix, chapters, a co-host, going live with a chat, OBS and YouTube, and a relay for strict networks.
