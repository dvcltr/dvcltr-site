# Secure browser-based media sharing with SFTPGo and Caddy

A sanitized implementation runbook for deploying browser-based, read-only file delivery on a Proxmox homelab.

**Reference architecture:** Proxmox VE, unprivileged Debian LXC, SFTPGo, Caddy, HTTPS, read-only media storage  
**Audience:** A server owner working with Hermes Agent or another careful administrator  
**Last reviewed:** 2026-11-29

> This is a reference architecture, not a script to run blindly. Replace every placeholder, inspect the live environment first, and confirm the installed SFTPGo and Caddy versions before changing configuration. Never copy credentials, network addresses, container IDs, or filesystem paths from another deployment.

## 1. What this deployment is for

This design gives approved users two ways to download selected files:

1. Sign in to the SFTPGo WebClient with an individual account.
2. Open an HTTPS share link that can have a password, expiration date, source-IP restriction, and download limit.

Recipients use a normal browser. They do not need Tailscale, an SFTP client, a VPN profile, or inbound access to their own network.

Despite the product name, this reference deployment disables the SFTP listener. The only public protocol is HTTPS over TCP 443.

## 2. Security goals

- Isolate the public service from the hypervisor and media automation services.
- Mount the source media read-only at the operating-system boundary.
- Give users only `list` and `download` permissions.
- Show only explicitly approved folders through SFTPGo virtual folders.
- Put Caddy in front of SFTPGo for HTTPS and route filtering.
- Keep WebAdmin off the public hostname.
- Do not expose SSH, SFTP, SMB, NFS, Proxmox, or media automation services.
- Require temporary passwords to be changed before file access.
- Verify the complete public download path and reboot recovery.

## 3. What this design does not guarantee

No internet-facing service is risk-free. This design reduces exposure and limits impact, but it does not protect against:

- A compromised recipient device or browser.
- A recipient forwarding a downloaded file.
- A leaked share link or reused password.
- Vulnerabilities in unpatched software.
- Malicious files already present in the source library.
- Availability problems caused by ISP outages, dynamic public IP changes, storage failure, or denial-of-service traffic.

HTTPS protects data in transit. It does not control a file after the recipient downloads it.

## 4. Reference data flow

```text
Recipient browser
└── DNS lookup for <PUBLIC_HOSTNAME>
    └── Outbound TCP 443
        └── TLS 1.2 or TLS 1.3
            └── Caddy in an isolated guest
                └── HTTP over 127.0.0.1
                    └── SFTPGo WebClient/share handler
                        └── Read-only media mount
                            ├── Approved folder A
                            └── Approved folder B
```

TLS ends at Caddy. The decrypted proxy hop stays on loopback inside the same guest and does not cross another network.

## 5. Planning worksheet

Fill this in before making changes:

```text
Proxmox host:                  <PROXMOX_HOST>
Container ID:                  <CTID>
Container hostname:            <CONTAINER_HOSTNAME>
Debian template:               <DEBIAN_TEMPLATE>
Root-disk storage:             <ROOT_STORAGE>
Host media source:             <HOST_MEDIA_PATH>
Guest media mount:             /srv/media
Approved source folder A:      <HOST_MEDIA_PATH>/<FOLDER_A>
Approved source folder B:      <HOST_MEDIA_PATH>/<FOLDER_B>
Public hostname:               <PUBLIC_HOSTNAME>
DNS provider:                  <DNS_PROVIDER>
Container LAN address:         <CONTAINER_LAN_IP>
Management interface address:  <MANAGEMENT_LAN_IP>:8081
Internet-facing port:          TCP 443 only
Router/NAT layers:             <ONE_OR_MORE>
Public IP type:                <STATIC_OR_DYNAMIC>
Backup target:                 <BACKUP_TARGET>
```

Answer these questions as well:

- Is the media path already backed up?
- Can an unprivileged container read the source directories?
- Are there symbolic links beneath folders that may be shared?
- Does the ISP use carrier-grade NAT?
- Is there more than one router between the server and the internet?
- Who should receive accounts, and which folders should each account see?
- Should users create share links, or should only an owner account create them?
- How will the public DNS record be updated if the public IP changes?

## 6. Safety gates

Stop and get explicit approval before:

- Creating or deleting a guest.
- Changing a storage mount.
- Modifying DNS.
- Adding a router port-forward.
- Enabling a public listener.
- Creating real user accounts.
- Rebooting a production guest.

Do not continue if the source path is writable from the proposed guest when the requirement is read-only.

## 7. Inventory the environment

Run read-only discovery first. Example Proxmox checks:

```bash
pveversion
pct list
pvesm status
ip -brief address
ip route
findmnt <HOST_MEDIA_PATH>
stat -c '%U:%G %a %n' <HOST_MEDIA_PATH>
```

Inspect the first two directory levels without printing filenames unnecessarily:

```bash
find <HOST_MEDIA_PATH> -mindepth 1 -maxdepth 2 -type d -printf '%p\n'
```

Choose an unused container ID and confirm the source directories exist exactly as written. Do not guess capitalization or rename media folders as part of this project.

## 8. Create an isolated guest

A small deployment generally needs modest resources. Start conservatively and adjust from observed use:

```text
Guest type:  Unprivileged LXC
CPU:         2 cores
Memory:      1 GiB
Swap:        512 MiB
Root disk:   8 GiB or larger
Network:     LAN bridge with firewall enabled
Startup:     Enabled
OS:          Supported Debian release
```

Example `pct` structure:

```bash
pct create <CTID> <DEBIAN_TEMPLATE> \
  --hostname <CONTAINER_HOSTNAME> \
  --unprivileged 1 \
  --cores 2 \
  --memory 1024 \
  --swap 512 \
  --rootfs <ROOT_STORAGE>:8 \
  --net0 name=eth0,bridge=<BRIDGE>,ip=dhcp,firewall=1 \
  --onboot 1
```

The exact template identifier, storage syntax, bridge, addressing, and feature flags depend on the host. Inspect them instead of copying this command unchanged.

## 9. Add the read-only media mount

Proxmox mount points support `ro=1`. A typical bind-mount structure is:

```bash
pct set <CTID> -mp0 <HOST_MEDIA_PATH>,mp=/srv/media,ro=1,backup=0
```

Before using `backup=0`, confirm that the source dataset has its own backup policy. A bind mount is not automatically protected by a container-root backup.

Start the guest and verify all three layers:

```bash
pct start <CTID>
pct exec <CTID> -- findmnt /srv/media
pct exec <CTID> -- test -r /srv/media
pct exec <CTID> -- sh -c 'test ! -w /srv/media'
```

Expected result:

- The mount exists.
- Approved folders are readable.
- The mount options include `ro`.
- A write test fails.

Do not "fix" read access by making the media tree world-writable. Resolve UID/GID mapping or carefully grant read and traverse permissions instead.

## 10. Install SFTPGo from its maintained package repository

Inside a supported Debian or Ubuntu guest, follow the current official instructions rather than an old blog post. At the time this runbook was reviewed, the maintained APT flow was:

```bash
apt update
apt install -y ca-certificates curl gnupg lsb-release
curl -sS https://oss.sftpgo.com/apt/gpg.key \
  | gpg --dearmor -o /usr/share/keyrings/sftpgo-archive-keyring.gpg
CODENAME=$(lsb_release -c -s)
printf 'deb [signed-by=/usr/share/keyrings/sftpgo-archive-keyring.gpg] https://oss.sftpgo.com/apt %s main\n' "$CODENAME" \
  > /etc/apt/sources.list.d/sftpgo.list
apt update
apt install -y sftpgo
systemctl enable --now sftpgo
```

Why this matters:

- The package runs under the dedicated unprivileged `sftpgo` service account.
- Package updates can be managed through APT.
- The signing key is stored in a dedicated keyring instead of using the deprecated global APT trust store.

Verify the service account can read the approved folders but cannot write them:

```bash
runuser -u sftpgo -- test -r /srv/media/<FOLDER_A>
runuser -u sftpgo -- test ! -w /srv/media/<FOLDER_A>
```

## 11. Complete initial setup privately

Do not expose the initial administrator-creation screen to the internet. Until an administrator exists, anyone who can reach that setup page may be able to create the first administrator unless an installation code or another control is configured.

Complete initial setup from the LAN, through an SSH tunnel, or after binding the service to loopback. Generate a unique administrator password and store it in a password manager.

After setup:

- Create a non-administrator owner account for browsing and creating shares.
- Do not use the administrator account for ordinary downloads.
- Change or remove every temporary credential.
- Consider WebClient TOTP for users who need stronger authentication.

## 12. Harden the SFTPGo service boundary

Back up the installed configuration before editing it:

```bash
cp -a /etc/sftpgo/sftpgo.json /etc/sftpgo/sftpgo.json.before-public-proxy
```

Use the installed version's configuration reference and OpenAPI schema. Field names can change between releases. The intended end state is:

```text
SFTP listener:            disabled
FTP/WebDAV listeners:     disabled unless explicitly required
HTTP listener:            127.0.0.1:<SFTPGO_HTTP_PORT>
Trusted reverse proxy:    127.0.0.1 only
Public base URL:          https://<PUBLIC_HOSTNAME>
Allowed Host values:      public hostname plus the LAN management host
Forwarded client IP:      accepted only from the trusted loopback proxy
WebClient:                enabled
WebAdmin:                 reachable only through the LAN management route
OpenAPI rendering:        disabled publicly
```

For SFTPGo releases using binding objects, setting the SFTP binding port to `0` disables the listener. Confirm this against the installed documentation and verify with `ss`; do not assume a configuration write succeeded.

Restart and inspect:

```bash
systemctl restart sftpgo
systemctl --no-pager --full status sftpgo
ss -lntp
```

The SFTPGo HTTP listener should appear only on loopback. There should be no listening SFTP port if browser-only access was selected.

## 13. Install and configure Caddy

Install Caddy from a trusted package source supported by the guest:

```bash
apt update
apt install -y caddy
systemctl enable caddy
```

Use a path allowlist instead of proxying the entire SFTPGo interface publicly. This reference Caddyfile is intentionally narrow:

```caddy
{
    admin 127.0.0.1:2019
}

# LAN-only management endpoint. Never forward this port at the router.
http://<MANAGEMENT_LAN_IP>:8081 {
    reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
}

<PUBLIC_HOSTNAME> {
    encode zstd gzip

    @root path /
    redir @root /web/client/login 302

    handle /web/client* {
        reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
    }

    handle /static* {
        reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
    }

    handle /api/v2/user* {
        reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
    }

    handle /api/v2/shares* {
        reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
    }

    handle /api/v2/version {
        reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
    }

    handle /s/* {
        reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
    }

    handle /healthz {
        reverse_proxy 127.0.0.1:<SFTPGO_HTTP_PORT>
    }

    handle {
        respond "Not found" 404
    }

    header {
        Strict-Transport-Security "max-age=31536000"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
    }
}
```

Important:

- Confirm required paths against the installed SFTPGo version and browser network activity.
- Do not add `/web/admin*` or administrator API paths to the public allowlist.
- Avoid duplicating security headers if SFTPGo already emits them; inspect the final response.
- Do not use `tls_insecure_skip_verify` for an HTTPS upstream. A same-guest loopback HTTP upstream is simpler and does not leave the guest.

Validate before reload:

```bash
caddy fmt --overwrite /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
systemctl --no-pager --full status caddy
```

## 14. Configure account-scoped virtual folders

Do not use the entire media mount as a user's home if the user should see only selected directories.

Create an empty private home on the guest root filesystem:

```bash
install -d -o sftpgo -g sftpgo -m 0755 /var/lib/sftpgo/homes/<USER>
```

Create SFTPGo virtual-folder definitions:

```text
Virtual folder name:  <USER>-folder-a
Mapped path:          /srv/media/<FOLDER_A>
User-visible path:    /<DISPLAY_NAME_A>

Virtual folder name:  <USER>-folder-b
Mapped path:          /srv/media/<FOLDER_B>
User-visible path:    /<DISPLAY_NAME_B>
```

Configure the user:

```text
Home directory:            /var/lib/sftpgo/homes/<USER>
Root permissions:          list, download
Virtual folders:           only the approved mappings
Temporary password:        generated randomly
Require password change:   enabled
Upload/delete/rename:       not granted
```

After changing an existing user, disconnect active sessions so the new authorization state is loaded on the next login.

Keep mapped paths administratively controlled. Leave symbolic-link creation disabled unless it is genuinely required. Existing symbolic links beneath a shared path need separate review because a share may dereference them.

## 15. Configure shares carefully

A share link is a bearer capability unless it also requires a password. Anyone who receives an unprotected link can use it within the configured limits.

For sensitive material:

- Set an expiration date.
- Set a download limit.
- Add a strong share password.
- Send the password through a different channel from the link.
- Restrict source IP only when the recipient has a stable address and understands the limitation.
- Revoke the share when it is no longer needed.

Shares follow the state of the account that created them. Disabling or deleting that account affects its shares.

## 16. DNS and router publication

Create an `A` record for `<PUBLIC_HOSTNAME>` pointing to the current public IPv4 address. Add an `AAAA` record only if IPv6 is intentionally configured and firewalled.

Before forwarding a port, trace the route:

```bash
ip route
traceroute -n -m 5 1.1.1.1
```

If more than one private gateway appears, the network is behind double NAT. Either:

- Forward TCP 443 through every NAT layer, or
- Put the upstream gateway into a carefully planned bridge/passthrough configuration.

For a double-forward design:

```text
Internet TCP 443
→ upstream router:443
→ inner router WAN address:443
→ SFTPGo/Caddy guest:443
```

Identify an inner router by its upstream WAN IP and MAC address, not only by the device name shown in an ISP app. Randomized or locally administered MAC addresses may be labeled incorrectly.

Do not forward:

```text
22    SSH
80    HTTP, unless intentionally required for ACME/redirects
2022  SFTP examples
8080  SFTPGo backend
8081  LAN management proxy
8006  Proxmox
SMB, NFS, media automation, or database ports
```

Caddy can complete TLS-ALPN validation over 443 in many configurations. If HTTP validation or redirects require port 80, evaluate and document that exposure rather than opening it automatically.

If the ISP address is dynamic, configure a supported DNS update method and alert when the public record no longer matches.

## 17. Verification checklist

Test from outside the LAN when possible. A LAN test can be misleading if router hairpin behavior differs from real internet traffic.

### DNS and TCP

```bash
dig +short <PUBLIC_HOSTNAME> A
timeout 10 bash -c '</dev/tcp/<PUBLIC_HOSTNAME>/443'
```

### Certificate and TLS

```bash
echo | openssl s_client \
  -connect <PUBLIC_HOSTNAME>:443 \
  -servername <PUBLIC_HOSTNAME> 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates

echo | openssl s_client \
  -connect <PUBLIC_HOSTNAME>:443 \
  -servername <PUBLIC_HOSTNAME> \
  -tls1_2 2>/dev/null | grep -E 'Protocol|Cipher|Verify return code'

echo | openssl s_client \
  -connect <PUBLIC_HOSTNAME>:443 \
  -servername <PUBLIC_HOSTNAME> \
  -tls1_3 2>/dev/null | grep -E 'Protocol|Cipher|Verify return code'
```

Confirm obsolete TLS is rejected if that is the intended policy.

### Public route isolation

```bash
curl -fsSI https://<PUBLIC_HOSTNAME>/web/client/login
curl -sS -o /dev/null -w '%{http_code}\n' \
  https://<PUBLIC_HOSTNAME>/web/admin/login
```

Expected:

- WebClient returns 200.
- Public WebAdmin returns 404.
- HSTS and `nosniff` are present.
- Session cookies are `Secure`, `HttpOnly`, and `SameSite=Strict`.

### Listener and mount state

```bash
ss -lntp
findmnt /srv/media
systemctl is-enabled sftpgo caddy
systemctl is-active sftpgo caddy
```

Expected:

- Caddy owns the intended HTTPS listener.
- SFTPGo HTTP is loopback-only.
- No SFTP listener exists in browser-only mode.
- The media mount includes `ro`.
- Both services are enabled and active.

### Authorization

Use a disposable test user configured like a real recipient:

- Root shows only approved virtual folders.
- Directory listing works.
- Download works.
- Upload fails.
- Rename fails.
- Delete fails.
- Unapproved folders are not visible.
- Temporary credentials require a password change before directory access.

Delete the disposable user afterward.

### Public share integrity

1. Select a small, non-sensitive test file.
2. Calculate its source SHA-256 hash.
3. Create a short-lived test share.
4. Download it over the public HTTPS URL.
5. Compare size and SHA-256 hash.
6. Delete the test share.
7. Confirm the deleted share no longer works.

Do not use a made-up success result. Record the real HTTP status, byte count, and hash comparison.

### Reboot survival

Reboot the guest only after approval:

```bash
pct reboot <CTID>
```

After reboot, repeat:

- Service status
- Listener inspection
- Read-only mount inspection
- WebClient HTTPS request
- Public administrator 404 check

## 18. Operations and maintenance

At minimum:

- Apply Debian, SFTPGo, and Caddy security updates on a planned schedule.
- Back up SFTPGo configuration and its data provider.
- Back up the Caddyfile and persistent certificate data as appropriate.
- Back up the media dataset separately from the container root disk.
- Review accounts and shares periodically.
- Disable unused accounts promptly.
- Monitor failed logins, certificate renewal, disk space, service health, and public DNS drift.
- Re-run the external checks after upgrades or network changes.
- Test restoration, not only backup creation.

Do not publish configuration dumps containing hashes, API tokens, private addresses, session cookies, or personal filenames.

## 19. Rollback plan

Before publication, keep a known-good backup of:

```text
/etc/sftpgo/sftpgo.json
/etc/caddy/Caddyfile
SFTPGo data-provider files or database
Container configuration
DNS record state
Router forwarding state
```

A safe rollback sequence is:

1. Remove or disable the router forward.
2. Confirm TCP 443 is no longer reachable publicly.
3. Restore the previous Caddy and SFTPGo configuration.
4. Restart services and verify LAN-only operation.
5. Restore DNS if the hostname should no longer point to the service.

Removing public exposure first limits risk while the internal configuration is being repaired.

## 20. Prompt for Hermes Agent

Save this runbook in the project directory and give Hermes the following prompt:

```text
Read SFTPGO_SECURE_MEDIA_SHARING_RUNBOOK.md and help me deploy an equivalent
secure media-sharing service on my own server.

Treat the document as a reference architecture, not as commands to copy
blindly. Do not reuse example IP addresses, usernames, paths, domains,
container IDs, or network assumptions.

First inventory my environment and determine:

- virtualization platform and available resources
- media storage location and filesystem permissions
- desired public hostname and DNS provider
- router and NAT layout, including possible double NAT or carrier-grade NAT
- approved folders for each user
- browser-only HTTPS versus a genuine requirement for SFTP
- public-IP stability, backup coverage, and recovery requirements

Before deployment, show me the proposed architecture and every
internet-facing service. Use an unprivileged container or similarly isolated
guest, mount media read-only, and expose only HTTPS unless I explicitly
approve another protocol.

Keep administration private. Do not expose Proxmox, SSH, SFTPGo WebAdmin,
SMB, NFS, media automation services, databases, or unrelated API routes.

Generate credentials locally. Never copy credentials from the runbook or
print passwords, tokens, cookies, or private keys into logs. Require temporary
user passwords to be changed before file access.

Ask for explicit approval before creating or deleting guests, changing
storage mounts, modifying DNS, adding router forwards, enabling public
exposure, creating real user accounts, or rebooting production systems.

After deployment, verify with real output:

- trusted HTTPS certificate and valid chain
- TLS 1.2 and TLS 1.3 support and obsolete TLS rejection
- public WebAdmin path blocked
- direct SFTP disabled if browser-only access was selected
- SFTPGo backend private or loopback-only
- media storage read-only
- users see only approved virtual folders
- upload, rename, and delete operations rejected
- temporary password change enforced
- temporary share downloads successfully and matches the source hash
- test accounts and shares removed
- services and read-only mounts survive a reboot

Document the final configuration without publishing secrets, private
addresses, personal filenames, or authentication material. If any check fails,
stop, explain the failure, and repair it before claiming the deployment is
complete.
```

## 21. Official references

Review current documentation before deployment:

- SFTPGo installation: https://docs.sftpgo.com/latest/installation/
- SFTPGo WebAdmin and WebClient: https://docs.sftpgo.com/latest/web-interfaces/
- SFTPGo virtual folders: https://docs.sftpgo.com/latest/virtual-folders/
- SFTPGo configuration: https://docs.sftpgo.com/latest/config-file/
- Caddy automatic HTTPS: https://caddyserver.com/docs/automatic-https
- Caddy `reverse_proxy`: https://caddyserver.com/docs/caddyfile/directives/reverse_proxy
- Caddy `handle`: https://caddyserver.com/docs/caddyfile/directives/handle
- Proxmox container toolkit: https://pve.proxmox.com/pve-docs/chapter-pct.html
- Proxmox `pct` reference: https://pve.proxmox.com/pve-docs/pct.1.html

---

This file is intentionally sanitized. It contains no deployment credentials, account names, private addresses, public IP addresses, MAC addresses, media filenames, API tokens, session cookies, or SSH keys.
