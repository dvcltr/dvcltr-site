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

## Account-scoped folders

The first account could see the complete mounted library. I replaced that broad root with an empty account home and two SFTPGo virtual folders:

```text
User root
├── Movies   → read-only Movies directory
└── TV Shows → read-only TV Shows directory
```

This presents a clean two-folder interface and hides books, downloads, music, staging directories, and other unrelated paths. The account retains only list and download permissions. A temporary password is used for enrollment, and SFTPGo requires the user to choose a new password before allowing directory access.

## Verification

The deployment was tested at the application, network, and storage layers:

- Public DNS resolved to the expected service endpoint.
- Caddy obtained and served a trusted certificate automatically.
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