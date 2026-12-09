<p align="center">
  <img src="docs/images/banner.png" alt="Talkmorphic, a podcast recording studio you host yourself" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.2.0-ff5721?style=flat-square&labelColor=1c1c1f" alt="Version 0.2.0" />
  <img src="https://img.shields.io/badge/licence-AGPL%20v3-7fd99a?style=flat-square&labelColor=1c1c1f" alt="AGPL v3 or later" />
  <img src="https://img.shields.io/badge/image-ghcr.io-5eb6ff?style=flat-square&labelColor=1c1c1f" alt="Image on ghcr.io" />
  <img src="https://img.shields.io/badge/dependencies-none-c2c2cc?style=flat-square&labelColor=1c1c1f" alt="No runtime dependencies" />
</p>

Talkmorphic is a podcast recording studio that runs in the browser and on a server you own. Hosts join by a link, with no account and no app. Every voice is recorded in that person's own browser and sent up as a finished file lined up with the take, so a dropped connection never costs a word.

It is one Node 22 process with no npm dependencies, and a small relay for strict networks. The server keeps the files and hands them back. It never decodes, mixes or converts a recording, and nothing phones home.

<p align="center">
  <img src="docs/images/studio.png" alt="The studio room with Tom Curd and Wendy Rind on screen in columns and the recording controls on the right" width="100%" />
</p>

## How it works

<p align="center">
  <img src="docs/images/how-it-works.png" alt="Three steps: your own server, hosts join by link, finished files" width="100%" />
</p>

## Quick start

On a Linux server with Docker:

```bash
mkdir talkmorphic && cd talkmorphic
curl -fsSLO https://raw.githubusercontent.com/gh-lm/talkmorphic/main/docker-compose.yml
```

```bash
docker compose up -d
docker compose logs talkmorphic
```

Open the setup link printed in the log. It works once, for a day, and asks for an email and a password. A restart prints a new link while the studio has no owner.

The one thing that trips people up is HTTPS. Browsers only open a camera or a microphone over HTTPS, and the compose file listens on `127.0.0.1:3000` only, so put a web server with HTTPS in front of it. With Caddy that is one block in its Caddyfile:

```
studio.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

To update, pull the new image and start it again:

```bash
docker compose pull && docker compose up -d
```

To build from source instead, clone the repository and replace the `image:` line in `docker-compose.yml` with `build: .`.

### Without Docker

Node 22 or later, and ffmpeg if you want YouTube:

```bash
PORT=3000 DATA_DIR=./data node server.js
```

### The relay

Two browsers in a room talk straight to each other. When a strict office, hotel or phone network stands in the way, the relay in the compose file (coturn) passes the call on. Talkmorphic writes the relay's settings into `data/turn` on every start and gives each room short-lived passwords for it, so there is nothing to set up. Open these on the server's firewall:

- 3478, UDP and TCP
- 49160 to 49189, UDP

The relay finds the hosts at the studio's own address. Behind a home router, put the router's public IP under Settings, Address, forward the same ports to the server, and restart the relay with `docker compose restart relay`. Without Docker, start coturn with `-c data/turn/turnserver.conf`. The relay is on until Settings, Options turns it off.

### Locked out

On the server, make a one-time link back in. It works once, for fifteen minutes, and lets you set a new password. It also removes every passkey, the authenticator and the recovery codes, so the next sign-in must add a new second step:

```bash
docker compose exec talkmorphic node server.js sign-in-link
```

## Rooms and recording

A new studio lays out a demo called The Cheese Podcast, with two cartoon hosts already in the room and one finished recording, so there is something to try before a real guest joins. A main host link, a host link anybody can share, a producer link, and a link per host by name open the room. The room holds eleven people: the main host and ten others.

A co-host carries on recording if the main host drops out. If the main host is not back within two minutes and nobody has taken over, the studio stops the take itself and keeps the files that reached it. Chapters are marked during the take and downloaded with it.

Stop takes two presses: the first turns the button to Press Again for four seconds. Closing or reloading the main host's tab mid-take asks first, and a running take shows at the top of Recordings with a Stop of its own. Leave puts the camera and microphone down and the link keeps working, so a person can step out or come back after a crash. End, beside Leave for the main host, sends everybody out and switches the room off. Every link keeps working, and End is refused while a take runs or a file of the last one is still on its way up.

<p align="center">
  <img src="docs/images/recordings.png" alt="The Recordings page listing the demo take with a video of everyone, a mix and one file per voice" width="100%" />
</p>

## Recordings

Each voice is its own file, starting at 0:00 of the take however late somebody joined or however often they left. A microphone that drops out is filled with silence of the right length, and the seconds it missed are said beside the file. Files come as OGG, or as MP3 or WAV made in your own browser.

The main host's browser also draws and encodes the video of everyone in the layout on screen, and makes a mix of the whole session. The video is MP4 (H.264) where that browser can make it, WebM where it cannot, and MKV on request. Recordings stay on your server until you delete them.

## Going live

A watch page with a chat, a view-only address for OBS, and streaming to YouTube. For YouTube the host's browser sends H.264 it has already encoded and ffmpeg copies it through, converting only the sound. A browser that cannot make H.264 is told so.

<p align="center">
  <img src="docs/images/going-live.png" alt="The Going Live page with the watch address, the OBS address, YouTube settings and the chat filter" width="100%" />
</p>

## Languages

The studio, the host pages and the watch page come in 20 languages. The language box at the top of every page switches it for that browser, and the owner's choice is kept with the account.

<p align="center">
  <img src="docs/images/languages.png" alt="The language box open on the Recordings page, listing 20 languages with their flags" width="100%" />
</p>

## What it does

- Rooms by link, up to eleven people with the main host
- A file per voice, as OGG, or as MP3 or WAV made in your own browser
- A video of everyone in a grid, spotlight or columns layout, with screen share, a backdrop and name banners
- A mix of the whole session
- Chapters marked during the take
- A watch page with a chat and a chat filter, a view-only address for OBS, and streaming to YouTube
- A co-host who takes over if the main host drops out
- Sound bites, video clips, backdrops and ad banners kept in the studio
- A backup you download, sealed with a passphrase you type, and one made every night at 03:00 with the last seven kept, sealed with the studio's key
- Sign in with a passkey, or with a password and an authenticator code or a recovery code
- 20 languages
- No analytics, no tracking and no update check

Planned: guests can sign up for the live chat, so a name is theirs from one session to the next.

## Settings

Most settings are on the Settings page of the studio. These environment variables are read when the server starts.

| Name | Required | Default | What it does |
|---|---|---|---|
| `DATA_DIR` | No | `./data`, or `/data` in the image | Where the store, the recordings, the key, the relay's settings and the nightly backups are kept |
| `PORT` | No | `3000` | The port the server listens on |
| `BIND` | No | `0.0.0.0` | The address the server listens on. The compose file publishes it on `127.0.0.1` only |
| `TALKMORPHIC_KEY` | No | A key made on first start and kept in `data/key` | 32 random bytes in base64 that seal the store. Set it to keep the key outside the data folder |
| `TALKMORPHIC_HOSTED` | No | Unset | `1` for a studio run on someone else's behalf. The first link is then made with `node server.js setup-link <email>` instead of printed in the log |
| `TALKMORPHIC_ORIGIN` | Only with `TALKMORPHIC_HOSTED` | None | The one address a hosted studio lives at, for example `https://name.example.com` |
| `TALKMORPHIC_STORAGE_GB` | No | No cap | A whole number from 1 to 10000: the most the kept files may use, in GB |
| `TALKMORPHIC_TRIAL_GB_PAID` | No | None | A whole number from 1 to 10000: the size of a paid studio, shown beside the cap |

A wrong value for the hosted, storage or paid-size settings stops the server from starting. The three hosted settings are for people running studios for others. A self-hosted install leaves them unset.

## Where your data lives

In Docker everything is in `/opt/talkmorphic/data` on the server; to keep it elsewhere, change that path in both places in `docker-compose.yml`. It holds the store, the recordings (`files`), the key, the relay's settings (`turn`) and the nightly backups (`backups`). The store is sealed with a key kept beside it in `data/key`. The nightly backups hold the session's details, links, chat and uploads, not the recordings, and are sealed with the same key. A nightly backup opens only with that key, so to move one to another server keep a copy of `data/key` (or `TALKMORPHIC_KEY`), or download a backup with a passphrase instead.

## Security

- The store is sealed with AES-256-GCM. Passwords are hashed with scrypt.
- A password alone never signs in. Setup cannot finish, and the studio cannot be used, until a passkey or an authenticator is added, and an owner who has neither is asked to add one straight after the password. A passkey signs in on its own; otherwise the password is asked for with an authenticator code or a recovery code.
- Adding the first second step shows 10 one-time recovery codes, once. Only their hashes are kept, each works once, and new codes made on Account void the old ones.
- The authenticator can be turned off, and the last passkey removed, only while another second step remains.
- Adding a passkey or changing the authenticator asks for the password and the current code.
- Every backup is sealed before it is written, in chunks, with AES-256-GCM, so a truncated, reordered or changed file is refused. A downloaded backup is sealed with a passphrase you type (scrypt, then a key of its own for each file), and restoring asks for it. Nightly backups are sealed with the studio's key. No plain copy is ever written, not even a temporary one. Backups made before sealing can still be restored, but are never written again, and nightly backups kept from before are sealed at the next start.
- Password guesses and room links are paced, so a flood from one address is turned away.
- Every page carries a Content-Security-Policy that allows scripts, styles and fonts from the studio only, and refuses to be framed.
- The container runs as an unprivileged user, with a read-only filesystem, no added privileges, and a memory, CPU and process limit.
- Nothing is sent to anyone else. The studio makes no outside calls of its own, apart from YouTube if you set it up.
- The server relays small messages and keeps files. It does not decode a recording.

To report a problem privately, see [SECURITY.md](SECURITY.md).

## Building it yourself

```bash
git clone https://github.com/gh-lm/talkmorphic.git
cd talkmorphic
PORT=3000 DATA_DIR=./data node server.js
```

Run the tests with:

```bash
npm test
```

The tests use Node's own runner. The ones that drive a real browser need Playwright, which is not a dependency of the program: point `NODE_PATH` at a Playwright install's `node_modules` and `PLAYWRIGHT_BROWSERS_PATH` at its browsers. Without it they are skipped. `TM_TEST_MEMORY` sets the memory ceiling for the test run and defaults to `6G`.

Comments are stripped from the published code to keep it lean.

## Licence

Copyright Lightmorphic Ltd. Talkmorphic is released under the GNU Affero General Public License, version 3 or later, in [LICENSE](LICENSE). Everything in this repository falls under it, apart from the bundled material listed in [NOTICE.md](NOTICE.md).

The history of changes is in [CHANGELOG.md](CHANGELOG.md), how to report a security problem is in [SECURITY.md](SECURITY.md), and how to contribute is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Disclaimer

Talkmorphic is provided as it is, without any warranty. You are responsible for keeping your server, your backups and your guests' recordings safe, and for asking people before you record them.
