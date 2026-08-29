# Architecture

`pve-microvm` is a [proxmod](https://github.com/CrunchyMonkies/proxmod)
extension. proxmod owns the two things that used to be hand-rolled here: the
patch engine that edits Proxmox-owned files, and the injection point that loads
the web-interface asset. This package ships specs, a Perl module, an API
handler and a `.js` file — and no maintainer scripts, no systemd unit, and
nothing under `/usr/share/pve-manager`.

## How it works

```
qm create 900 --machine microvm ...
         │
         ▼
PVE::QemuServer::Machine (Machine.pm) [PATCHED]
  ─ regex accepts 'microvm'
  ─ machine_base_type() → 'microvm'
  ─ get_vm_machine() → 'microvm' (no +pve0 suffix)
         │
         ▼
PVE::QemuServer (QemuServer.pm) [PATCHED]
  ─ config_to_command() detects microvm
  ─ delegates to MicroVM module
         │
         ▼
PVE::QemuServer::MicroVM (MicroVM.pm) [NEW]
  ─ validates config
  ─ generates QEMU command with PCIe devices
         │
         ▼
/usr/bin/qemu-system-x86_64
  -M microvm,...,pcie=on,acpi=on
  -kernel vmlinuz -initrd initrd
  -device virtio-blk-pci-non-transitional
  -device virtio-net-pci-non-transitional
  -device virtio-serial-pci-non-transitional
  -device virtio-balloon-pci-non-transitional
  -device vhost-vsock-pci-non-transitional
```

## Boot flow

1. QEMU loads kernel + initrd directly (no BIOS/UEFI)
2. Initrd `/init` loads virtio modules (blk, net, console, balloon)
3. Initrd mounts devtmpfs in new root, mounts `/dev/vda`
4. `switch_root` to real rootfs, systemd takes over
5. systemd-networkd brings up eth0 (DHCP via cloud-init)
6. Guest agent starts on `/dev/vport1p1`
7. Serial console via custom `microvm-console.service`

## Device transport

microvm with `pcie=on` uses PCI non-transitional devices:

| Device | QEMU type | Guest sees |
|---|---|---|
| Block | `virtio-blk-pci-non-transitional` | `/dev/vda` |
| Network | `virtio-net-pci-non-transitional` | `eth0` |
| Serial/Agent | `virtio-serial-pci-non-transitional` | `/dev/vport1p1` |
| Balloon | `virtio-balloon-pci-non-transitional` | memory reporting |
| vsock | `vhost-vsock-pci-non-transitional` | `/dev/vsock` (CID=VMID+1000) |
| virtiofs | `vhost-user-fs-pci` | `mount -t virtiofs shared /mnt` |
| Console | ISA serial (`isa-serial=on`) | `/dev/ttyS0` |

## Storage support

All PVE storage backends work:

| Storage | Path QEMU sees | Format |
|---|---|---|
| LVM / LVM-thin | `/dev/<vg>/vm-<vmid>-disk-0` | raw |
| ZFS | `/dev/zvol/<pool>/vm-<vmid>-disk-0` | raw |
| Ceph/RBD | `rbd:<pool>/vm-<vmid>-disk-0` | rbd |
| NFS/CIFS | `/mnt/pve/<store>/images/<vmid>/...` | qcow2/raw |
| Local dir | `/var/lib/vz/images/<vmid>/...` | qcow2/raw |

## Patch management

Six specs in `/usr/share/proxmod/patches/`, applied by proxmod's patch engine:

| Spec | Target | What it does |
|---|---|---|
| `70-microvm-machine-pattern` | `Machine.pm` | widens the `machine:` format regex to accept `microvm` |
| `71-microvm-base-type` | `Machine.pm` | `machine_base_type()` returns `microvm` |
| `72-microvm-machine-flags` | `Machine.pm` | registers the `microvm` entry in the machine-flags table |
| `73-microvm-no-pve-version` | `Machine.pm` | suppresses the `+pveN` suffix for microvm |
| `74-microvm-use-module` | `QemuServer.pm` | `use PVE::QemuServer::MicroVM` |
| `75-microvm-delegate` | `QemuServer.pm` | `config_to_command()` delegates to that module |

```bash
proxmodctl patch status      # per-spec state
proxmodctl patch converge    # apply what is missing; idempotent
proxmodctl patch revert-all  # restore originals
```

- Anchors are **literal substrings that must appear exactly once**. A PVE
  upgrade that moves one makes the spec fail loudly instead of silently
  no-opping.
- Inserted blocks are fenced with `proxmod:begin`/`proxmod:end` markers, so a
  revert can remove them surgically when the checksummed backup no longer
  matches the file on disk.
- Originals are backed up under `/var/lib/proxmod/backups`, tracked in
  `/var/lib/proxmod/patches.state`.
- proxmod's dpkg trigger reconverges after a `qemu-server` upgrade, and
  `proxmod-patch.service` reconverges at boot, before `pvedaemon` and
  `pve-guests` — so an `onboot: 1` microVM cannot start against unpatched
  files.
- **Revert happens on `remove`, never on `upgrade`.**

### Why these stay patches

`Proxmod::API`'s runtime seams cannot express them. A `before` hook can mutate
arguments and an `after` hook can inspect a result, but neither can *skip* the
original — `_wrapper` calls it unconditionally — and `config_to_command`'s whole
job here is to not run PVE's version.

The `Machine.pm` regex is a `PVE::JSONSchema` format pattern, so it governs
`machine:` validation in **every** process that parses a VM config, including
`pvestatd`, `pve-ha-lrm`, `vzdump` and `qmrestore`. proxmod injects into
`pvedaemon` and `pveproxy` only. Confining the regex to proxmod's reach would
let those other processes strip `machine: microvm` — the VM would start as a
standard PC and its root would appear at `/dev/sda` instead of `/dev/vda`.

## API

Registered under `/nodes/{node}/proxmod/microvm/` by
`PVE::MicroVM::Proxmod`, in both `pvedaemon` and `pveproxy`:

| Method | Path | Permission | |
|---|---|---|---|
| `GET` | `` | `all` | index |
| `GET` | `status` | `Sys.Audit` on `/nodes/{node}` | patch + module state |
| `POST` | `template` | `Sys.Modify` on `/nodes/{node}` **and** `VM.Allocate` on `/vms` | builds a template; forks a worker, returns a UPID |

`POST template` takes typed, validated parameters and invokes
`pve-microvm-template` through `PVE::Tools::run_command` with an **argv list**.
It replaces a wizard that string-built a shell command in the browser and ran it
in a console window.

`pvesh` cannot see these endpoints — it builds its own API tree in its own
process, which proxmod never enters. Test over HTTP.

## Web UI integration

`/usr/share/proxmod/www/pve-microvm.js`, loaded by proxmod's `loader.js`
after `pvemanagerlib.js` and before any `Ext.onReady` handler runs:

- Adds `microvm` to the machine type dropdown
- Hides unsupported fields in create wizard and hardware view
- Filters USB/PCI/BIOS/EFI/TPM rows from hardware panel
- Disables unsupported "Add hardware" menu items
- Shows ⚡ bolt icon for microvm-tagged VMs
- Adds "⚡ Clone microvm" context menu on templates
- Adds a **MicroVM** node tab reporting patch and module state
- Provides the Create µVM wizard, which posts to the `template` endpoint and
  opens a task viewer on the returned UPID

Styles are registered through `Proxmod.ui.addStyle('microvm', …)`; proxmod
serves `.js` only, so there is no separate stylesheet. The file is deliberately
**not** in strict mode — ExtJS resolves `callParent` through `Function.caller`,
which V8 reports as `null` for a strict caller.

## Test infrastructure

| Node | CPU | RAM | Role |
|---|---|---|---|
| **z83ii** | Intel Atom x5-Z8350, 4 cores @ 1.44 GHz | 2 GB | Stability testing on worst-case hardware |
| **borg** | Intel Core i7-12700, 20 cores @ 4.9 GHz | 128 GB | Performance reference and multi-node testing |

Both nodes run PVE 9.1.7–9.1.9 with QEMU 10.1.2 and kernel 6.17.13-2-pve.
The z83ii is deliberately used as the primary test node — if microvms
work well on a 2 GB Atom, they'll work anywhere.
