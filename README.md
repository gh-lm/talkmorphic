# Talkmorphic

A recording studio that runs in the browser. Hosts join by a link, with no account and no app. Every voice is recorded in that person's own browser and sent up as a finished file, lined up with the take, so a dropped connection never costs a word. The main host's browser draws and encodes the video of everyone. The server keeps the files and hands them back; it never decodes, mixes or converts a recording.

It runs on one server that you own, as one Node process with no dependencies.

## What it does

- **Rooms by link.** A main host link, a host link anybody can share, a producer link, and a link per host by name. Up to ten voices with the main host.
- **A file per voice**, as OGG, or as MP3 or WAV made in your own browser, each starting at 0:00 of the take however late somebody joined or however often they left. A microphone that drops out is filled with silence of the right length, and the seconds it missed are said beside the file.
- **A video of everyone**, as MP4 (H.264), WebM VP8, VP9 or AV1, drawn in the main host's browser in the layout on screen: grid, spotlight, columns, screen share, a backdrop, name banners, the session's logo.
- **A mix** of the whole session, made in the main host's browser.
- **Chapters**, marked during the take and downloaded with it.
- **Going live** on a watch page with a chat, a view-only address for OBS, and streaming to YouTube.
- **A co-host** who carries on recording if the main host drops out.

Recordings stay on your server until you delete them.

## Install

On a Linux server with Docker:

```bash
mkdir talkmorphic && cd talkmorphic
curl -fsSLO https://raw.githubusercontent.com/gh-lm/talkmorphic/main/docker-compose.yml
docker compose up -d
```

It listens on port 3000 of the machine itself. Put a web server with HTTPS in front of it, because browsers only open a camera or a microphone over HTTPS. With Caddy that is one line in its Caddyfile:

```
studio.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Then open the link printed in the container log (`docker compose logs talkmorphic`). It works once, for a day, and gives the email and the password. A restart prints a new link while the studio still has no owner. Under Account you can turn on an authenticator, so a code is asked for as well, and add passkeys. Settings, Options switches passkeys and the relay.

In Docker the data lives in the folder `/opt/talkmorphic/data`; to keep it elsewhere, change that path in `docker-compose.yml`. It holds the store, sealed with a key kept beside it in `data/key`, and the recordings. To keep the key somewhere else, set `TALKMORPHIC_KEY` to 32 random bytes in base64.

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

Two browsers in a room talk straight to each other. When a strict office, hotel or phone network stands in the way, the relay in the compose file (coturn) passes the call on. Talkmorphic writes its settings into `data/turn` on every start and hands each room short-lived passwords for it, so there is nothing to set up. Open these on the server's firewall:

- 3478, UDP and TCP
- 49160 to 49189, UDP

The relay finds the hosts at the studio's own address. Behind a home router, put the router's public IP under Settings, Address, forward the same ports to the server, and restart the relay with `docker compose restart relay`.

Running without Docker, start coturn with `-c data/turn/turnserver.conf`. The relay is on until Settings, Options turns it off.

### Locked out

On the server, make a one-time link back in. It works once, for fifteen minutes, lets you set a new password, and turns the authenticator off:

```bash
docker compose exec talkmorphic node server.js sign-in-link
```

## What the server does

Hands out the pages, relays a few small messages so browsers can find each other, keeps each finished file, and serves them back. The one piece of media work it does is passing the main host's picture on to YouTube: the browser sends H.264 it has already encoded, and ffmpeg copies it through, converting only the sound. A browser that cannot make H.264 is told so.

Nothing phones home. There is no analytics, no tracking and no update check.

## Roadmap

- Guests can sign up for the live chat, so a name is theirs from one session to the next.

## Tests

```bash
npm test
```

The tests use Node's own runner. The ones that drive a real browser need Playwright, which is not a dependency of the program: point `NODE_PATH` at a Playwright install's `node_modules` and `PLAYWRIGHT_BROWSERS_PATH` at its browsers. Without it they are skipped.

## License

GNU Affero General Public License v3, in `LICENSE`. What is in this repository that we did not write is listed in `NOTICE.md`.
