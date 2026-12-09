# Security policy

Talkmorphic is made by one small company, not a team with a security desk. This page says what to expect, so nobody is promised something that is not true.

## Supported versions

Only the latest version is supported. A fix goes into the next image, and you update to get it.

| Version | Supported |
|---|---|
| 0.1.x | Yes |
| Anything older | No |

## Reporting a vulnerability

Do not put the details of a security problem in a public issue. A public report tells everyone, including people running a copy that has not been fixed.

Use GitHub's private vulnerability reporting on this repository: open the Security tab, then choose Report a vulnerability. Only the maintainer can see what you send.

## What to expect

Reports are read in whatever time is free outside other work. This is best effort, not a service agreement.

- Acknowledgement: within a few days is the aim.
- A fix or a way round it: depends on how serious it is and how subtle. Something simple and serious may be fixed the same day.

## Scope

This covers Talkmorphic itself: the Node program, its pages and the Dockerfile and compose file in this repository. It does not cover:

- The relay (coturn) or Node itself. Report those to their own projects.
- Your own set-up: the web server and HTTPS in front of it, the firewall, and the host system.

## What is already in place

So a report can focus on what is new, the [Security section of the README](README.md#security) lists what is built in: a sealed store, scrypt password hashing, a required second step (a passkey or an authenticator, with one-time recovery codes), sealed backups, paced sign-in, a strict Content-Security-Policy, and a locked-down container.
