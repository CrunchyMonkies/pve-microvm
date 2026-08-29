# Installation

`pve-microvm` is a [proxmod](https://github.com/CrunchyMonkies/proxmod)
extension. proxmod must be installed first — `apt` enforces this through
`Depends: proxmod (>= 0.4.0)`, so an install without it will refuse rather than
half-succeed.

```bash
apt install ./proxmod_*_all.deb
proxmod-verify                 # exits 0
```

## From GitHub Release

Download the latest `.deb` from the [releases page](https://github.com/rcarmo/pve-microvm/releases):

```bash
# Download and install the latest release
curl -sLO $(curl -s https://api.github.com/repos/rcarmo/pve-microvm/releases/latest | grep browser_download_url | grep '.deb' | cut -d'"' -f4)
dpkg -i pve-microvm_*.deb
apt-get install -f   # resolve any missing dependencies
```

## From source

```bash
git clone https://github.com/rcarmo/pve-microvm.git
cd pve-microvm
dpkg-buildpackage -us -uc -b
dpkg -i ../pve-microvm_*_all.deb
```

## Manual (development)

```bash
make install DESTDIR=/
proxmodctl patch converge      # apply the six microvm patch specs
systemctl restart pvedaemon pveproxy
```

A `dpkg`-installed package needs neither step: writing into
`/usr/share/proxmod/patches/` and `/usr/share/proxmod/extensions.d/` fires
proxmod's own triggers, which converge the patches and restart the daemons.
`make install` writes the same files but fires no trigger.

## Verify

```bash
proxmodctl patch status
# Expected: the six 70-microvm-* through 75-microvm-* specs, all applied

proxmodctl list
# Expected: microvm 0.4.0

qm create 999 --machine microvm --memory 128 --name test-microvm
qm destroy 999
```

The node's **MicroVM** tab in the web interface reports the same thing, and
`GET /nodes/{node}/proxmod/microvm/status` is where both read from.

## Uninstall

```bash
apt remove pve-microvm
```

proxmod reverts the six patches on `remove` and restores the original
`qemu-server` files from its checksummed backups; it deliberately does *not*
revert on `upgrade`. No VMs or data are affected. Confirm with:

```bash
dpkg -V qemu-server            # silent
```

## Requirements

**Minimum: Proxmox VE 9.0+** (Debian Trixie). PVE 8.x is not supported.

| Component | Version | Tested | Notes |
|---|---|---|---|
| **Proxmox VE** | 9.0+ | 9.1.7, 9.1.9 | Debian Trixie based |
| **`qemu-server`** | 9.1.x | 9.1.6, 9.1.8 | Patched via proxmod's patch engine |
| **`proxmod`** | 0.4.0+ | 0.4.0 | Extension framework; required |
| **`pve-qemu-kvm`** | 10.x | 10.1.2 | QEMU with microvm support |
| **`pve-ha-manager`** | 5.x | 5.1.3, 5.2.0 | HA relocate tested |
| **Host kernel** | 6.14+ | 6.17.13-2-pve, 6.17.13-3-pve | PVE 9 default |

### Tested nodes

| Node | CPU | RAM | Notes |
|---|---|---|---|
| **z83ii** | Intel Atom x5-Z8350 @ 1.44 GHz | 2 GB | Low-end stability testing |
| **borg** | Intel Core i7-12700 @ 4.9 GHz, 20 cores | 128 GB | Performance reference |

### Dependencies

- `proxmod` 0.4.0+ — the extension framework this package plugs into
- `skopeo` — OCI image pulling
- `umoci` — OCI image unpacking
- `qemu-utils` — disk conversion
- KVM — `/dev/kvm` available
