# Development

## Repository structure

```
pve-microvm/
├── Makefile
├── README.md
├── RELEASE_NOTES.md
├── LICENSE
├── conf/
│   └── 50-pve-microvm.conf           # proxmod extension manifest
├── patches/                          # proxmod patch specs (all enabled: 1)
│   ├── 70-microvm-machine-pattern.conf
│   ├── 71-microvm-base-type.conf
│   ├── 72-microvm-machine-flags.conf
│   ├── 73-microvm-no-pve-version.conf
│   ├── 74-microvm-use-module.conf
│   └── 75-microvm-delegate.conf
├── perl/PVE/MicroVM/
│   └── Proxmod.pm                    # Backend extension + REST endpoints
├── debian/                           # Debian packaging (no maintainer scripts)
│   ├── changelog
│   ├── control
│   └── rules
├── tests/
│   ├── run-tests.sh
│   └── stubs/                        # PVE stubs for `perl -c`
├── docs/                             # Documentation
│   ├── pve-microvm-demo.gif
│   ├── installation.md
│   ├── usage.md
│   ├── architecture.md
│   ├── configuration.md
│   ├── known-issues.md
│   ├── limitations.md
│   ├── troubleshooting.md
│   └── development.md
├── doc/                              # Config templates
│   ├── microvm-defaults.conf
│   └── microvm-images.conf
├── kernel/                           # Kernel build
│   ├── pve-microvm-6.12.config       # Overlay on defconfig
│   ├── build-kernel.sh               # Automated build
│   └── README.md
├── tools/                            # Runtime tools
│   ├── MicroVM.pm                    # Perl module
│   ├── microvm-init                  # Init for minimal images
│   ├── microvm-setup                 # First-boot package installer
│   ├── pve-microvm-template          # Template creator
│   ├── pve-oci-import                # OCI importer
│   ├── pve-microvm-share             # virtiofs share manager
│   ├── pve-microvm-9p               # 9p share manager (no daemon)
│   ├── pve-microvm-ssh-agent         # SSH agent forwarder
│   ├── pve-microvm-run               # Ephemeral VM runner
│   └── pve-microvm-bench             # Boot time benchmarking
├── ui/
│   └── pve-microvm.js                # proxmod frontend asset
└── .github/workflows/
    ├── ci.yml                        # Build on push/PR
    └── build.yml                     # Release on tag
```

## Building

```bash
# Run the test suite (no Proxmox needed)
tests/run-tests.sh

# Build .deb (without kernel)
dpkg-buildpackage -us -uc -b

# Build kernel + initrd
cd kernel && ./build-kernel.sh

# Full release (done by CI on tag push)
git tag -a v0.X.Y -m "..." && git push origin v0.X.Y
```

## Testing locally

The frontend asset is served by proxmod straight off disk, so a UI-only change
needs no daemon restart — copy and reload the browser:

```bash
scp ui/pve-microvm.js root@pve:/usr/share/proxmod/www/pve-microvm.js
```

The Perl module is loaded into running daemons, so it does:

```bash
scp tools/MicroVM.pm root@pve:/usr/share/perl5/PVE/QemuServer/MicroVM.pm
scp perl/PVE/MicroVM/Proxmod.pm root@pve:/usr/share/perl5/PVE/MicroVM/Proxmod.pm
ssh root@pve systemctl restart pvedaemon pveproxy
ssh root@pve qm create 999 --machine microvm --memory 128
ssh root@pve qm destroy 999
```

A changed patch spec needs a converge:

```bash
scp patches/*.conf root@pve:/usr/share/proxmod/patches/
ssh root@pve proxmodctl patch converge
```

## When a PVE upgrade breaks a patch

Every spec's `anchor` is a literal substring that must appear **exactly once**
in the target file. When `proxmodctl patch converge` reports a failure, an
upgrade moved or reworded one. Re-derive it from the new upstream source and
update the spec — do not loosen the anchor to make it match again.

`tests/run-tests.sh` checks anchor uniqueness against a real `qemu-server`
source tree when it can find one, and skips that check otherwise. Point it at
one explicitly:

```bash
PVE_MICROVM_UPSTREAM=/path/to/qemu-server/src tests/run-tests.sh
```

On a PVE node, `/usr/share/perl5` is found automatically.

## Key source references

- `tools/MicroVM.pm` — QEMU command generation, device selection, config validation
- `perl/PVE/MicroVM/Proxmod.pm` — proxmod backend extension and REST endpoints
- `patches/*.conf` — the six proxmod patch specs
- `conf/50-pve-microvm.conf` — the extension manifest; its `version` must match
  `Proxmod.pm`'s `$VERSION` and `debian/changelog`, and the test suite enforces it
- `ui/pve-microvm.js` — ExtJS overrides, loaded via proxmod
- `kernel/build-kernel.sh` — defconfig + overlay + module + initrd build
- `kernel/pve-microvm-6.12.config` — kernel config overlay

## References

- [QEMU microvm docs](https://www.qemu.org/docs/master/system/i386/microvm.html)
- [Proxmox `qemu-server` source](https://git.proxmox.com/git/qemu-server.git)
- [Proxmox `pve-manager` source](https://git.proxmox.com/git/pve-manager.git)
- [virtio-mmio specification](https://docs.oasis-open.org/virtio/virtio/v1.2/virtio-v1.2.html)
- [proxmod](https://github.com/CrunchyMonkies/proxmod) — the extension
  framework; see its `docs/backend-extensions.md`, `docs/frontend-extensions.md`
  and `docs/patching.md`
