---
title: "Secure media sharing with SFTPGo and Caddy"
date: 2026-11-29
project: "Secure Media Sharing"
summary: "Deployed an isolated browser-based download service with read-only media storage, account-scoped virtual folders, automatic HTTPS, and revocable share links."
tags: ["SFTPGo", "Caddy", "Proxmox", "LXC", "HTTPS", "Least privilege", "Homelab"]
draft: false
---

I built a browser-based media delivery service for people who should not need a VPN or dedicated file-transfer client. Recipients can sign in through a normal HTTPS page or use a revocable share link, while the underlying library remains read-only and unrelated homelab services remain private.

No private addresses, account names, credentials, or authentication material are included in these notes.

[Download the sanitized SFTPGo implementation runbook](/downloads/SFTPGO_SECURE_MEDIA_SHARING_RUNBOOK.md) for the deployment procedure, verification checklist, and a companion prompt that another Hermes Agent can adapt to its own server.

## Design goals

- Let recipients download through an ordinary web browser.
- Keep the media library read-only from the sharing service.
- Expose only the routes needed for sign-in, browsing, and share downloads.
- Keep administration on the local network.
- Give each account only the folders and operations it needs.
- Support expiring, password-protected, download-limited, and revocable links.
- Recover automatically after a container or host restart.

## Final architecture

```text
Internet
└── HTTPS / TCP 443
    └── Caddy reverse proxy
        └── SFTPGo WebClient and share routes

Proxmox
└── Unprivileged Debian LXC
    ├── Caddy
    ├── SFTPGo
    ├── Local-only administrative interface
    └── Read-only media bind mount
        ├── Movies
        └── TV Shows
```

SFTPGo runs in a dedicated container rather than beside the media automation services. The container receives the media library through a read-only bind mount, so application permissions are reinforced at the filesystem boundary.

## Narrowing the public surface

Caddy is the only public listener. It terminates HTTPS and proxies a small allowlist of paths required for the WebClient, user operations, public shares, static assets, and health checks. Administrative and unrelated API routes are not forwarded.

Direct SFTP access is disabled because the project is specifically designed for browser delivery. This removes a protocol that recipients do not need and keeps the user experience to a familiar HTTPS page.

Publishing required tracing the real network path. The homelab sits behind two router layers, so TCP 443 had to be forwarded through both. The inner router appeared in the upstream device list under an incorrect device label; matching its current WAN address and MAC address identified the correct forwarding target.

## What protocol a recipient actually uses

The product name can be confusing: SFTPGo supports SFTP, but this deployment does not ask recipients to use SFTP or SSH. Its SFTP listener is disabled. The public service uses HTTPS over outbound TCP 443, the standard browser transport also used by webmail, banking sites, and other encrypted web services.

```text
Recipient's browser
└── DNS lookup for the download hostname
    └── Outbound TCP 443 connection
        └── TLS 1.2 or TLS 1.3 to Caddy
            └── HTTP proxy connection over container loopback
                └── SFTPGo reads the approved file from read-only storage
```

TLS ends at Caddy. The decrypted proxy hop uses loopback inside the same container and does not cross another network. The recipient does not install a client, join a VPN, expose a local port, change a router rule, or accept an inbound connection. The browser initiates the connection and receives the file in the normal HTTPS response. This does not create a route into the recipient's home or work network, and it does not give the server access to other devices on that network. As with any website, the service can see the public IP address that made the request.

## Security controls by layer

The setup does not depend on one setting to make it safe. Each layer limits what the next layer can reach or change.

### Network boundary

- The routers forward only public TCP 443 to the download service.
- The SFTPGo web backend listens on container loopback rather than a public interface.
- SSH, the SFTP protocol, the Proxmox interface, media automation services, and file-sharing protocols are not forwarded.
- The SFTPGo administrative route is not included in the public reverse-proxy allowlist and returns 404 from the public hostname.

### Transport and browser protections

- Caddy serves a publicly trusted certificate and renews it automatically.
- Live protocol checks accepted TLS 1.2 and TLS 1.3 and rejected TLS 1.1.
- HTTP Strict Transport Security tells a returning browser to keep using HTTPS.
- The login session cookie is marked `Secure`, `HttpOnly`, and `SameSite=Strict`. JavaScript cannot read an `HttpOnly` cookie, `Secure` prevents it from being sent over plain HTTP, and strict same-site handling reduces cross-site request exposure.
- `X-Content-Type-Options: nosniff` and a `no-referrer` policy reduce browser content-sniffing and referrer-data leakage.

### Identity and authorization

- A new user starts with a temporary password and must replace it before directory access is allowed.
- SFTPGo stores a password hash rather than a recoverable plaintext password.
- The media account receives only `list` and `download` permissions.
- Virtual folders expose Movies and TV Shows without presenting the rest of the mounted library.
- Public links can be given an expiration time, password, download limit, and revocation point without granting access to the full account.

### Storage and service isolation

- The media dataset is mounted read-only inside the container. The application cannot upload, rename, delete, or alter those files even if an account permission is configured too broadly later.
- SFTPGo and Caddy run in a dedicated unprivileged LXC rather than alongside the media automation services.
- The reverse proxy forwards only the WebClient, selected user operations, static assets, health check, and public-share paths needed by the service.

## Account-scoped folders

The first account could see the complete mounted library. I replaced that broad root with an empty account home and two SFTPGo virtual folders:

```text
User root
├── Movies   → read-only Movies directory
└── TV Shows → read-only TV Shows directory
```

This presents a clean two-folder interface and hides books, downloads, music, staging directories, and other unrelated paths. The account retains only list and download permissions. A temporary password is used for enrollment, and SFTPGo requires the user to choose a new password before allowing directory access.

## What these controls do not promise

HTTPS protects a file while it crosses the network, but it cannot control the file after the recipient downloads it. A compromised recipient device, a forwarded file, a reused password, or a public link shared with someone else remains outside the server's control. Password-protected links should use a different delivery channel for the password when the material is sensitive.

Recipients should use a unique password, avoid signing in on shared computers, and sign out when finished. If a password or link is exposed, the account password can be reset and the share can be revoked. The service is intentionally reachable from the internet, so routine patching, certificate renewal, access review, and log monitoring remain part of operating it safely.

## Verification

The deployment was tested at the application, network, and storage layers:

- Public DNS resolved to the expected service endpoint.
- Caddy obtained and served a trusted certificate with a valid chain.
- TLS 1.2 and TLS 1.3 connections succeeded; a TLS 1.1 connection was rejected.
- The login response included HSTS, `nosniff`, `no-referrer`, and a session cookie marked `Secure`, `HttpOnly`, and `SameSite=Strict`.
- A temporary share was created and downloaded through the public HTTPS path.
- The downloaded file matched the source by size and SHA-256 hash.
- The public administrator route returned a deliberate 404.
- A disposable account confirmed that only Movies and TV Shows appeared at the virtual root.
- The disposable account and temporary share were removed after testing.
- SFTPGo and Caddy returned after a complete container reboot.
- The media mount remained read-only after restart.
- SFTPGo remained on loopback behind the proxy rather than becoming a second public listener.

## Result

Recipients now get a login page or a download link. They do not get VPN access, a filesystem shell, or a view of the rest of the library. Underneath that small interface are the controls I wanted from the start: container isolation, a read-only mount, limited account permissions, virtual folders, a narrow reverse proxy, and automatic HTTPS.