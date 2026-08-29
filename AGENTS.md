# pve-microvm Agent Notes

These notes capture the working process for developing, testing, and releasing `pve-microvm`. They are intentionally generic: replace hostnames, node IPs, storage names, VMIDs, and template IDs with values from your own Proxmox VE cluster.

## Project shape

`pve-microvm` is a [proxmod](https://github.com/CrunchyMonkies/proxmod) extension, shipped as a Debian package that adds QEMU `microvm` machine type support to Proxmox VE by:

* Installing `PVE::QemuServer::MicroVM` as a delegated command builder.
* Shipping six proxmod patch specs that edit PVE's `Machine.pm` and `QemuServer.pm` so `machine: microvm` is accepted and dispatched to the microVM builder.
* Registering `PVE::MicroVM::Proxmod` as a proxmod backend extension, which serves `/nodes/{node}/proxmod/microvm/`.
* Shipping a minimal kernel/initrd pair for direct kernel boot.
* Adding CLI helpers, template creation from OCI images, filesystem sharing, vsock support, and web UI integration.

**proxmod owns the invasive half.** The patch engine, the backups, the state DB, boot-time and post-upgrade convergence, revert-on-remove, the frontend injection point and the kill switch are all proxmod's. This package ships no maintainer scripts, no systemd unit, and nothing under `/usr/share/pve-manager`. `Depends: proxmod (>= 0.4.0)`.

Patching is still invasive by design, so every change must be reversible, idempotent, and tested against the current PVE `qemu-server` package.

### What must stay a patch, and why

Everything except the two `qemu-server` files goes through proxmod's runtime seams. Those two do not, and it is not a matter of effort:

* `Proxmod::API`'s `_wrapper` calls the original sub unconditionally. A `before` hook mutates arguments; an `after` hook inspects a result. Neither can *skip* the original — and skipping PVE's `config_to_command` is precisely what this package does.
* The `Machine.pm` regex is a `PVE::JSONSchema` format pattern, so it governs `machine:` validation in **every** process that parses a VM config — `pvestatd`, `pve-ha-lrm`, `vzdump`, `qmrestore` included. proxmod injects into `pvedaemon` and `pveproxy` only. Confining the regex to proxmod's reach recreates the `/dev/sda`-instead-of-`/dev/vda` hazard documented below.

The same reasoning is why the manifest names no `clis`: the edits are on disk, so `qm` and `pvesh` get the behaviour without loading proxmod.

## Git and release workflow

* Work on `main` unless explicitly creating a long-running branch.
* Do not rebase published history.
* Keep commits outcome-focused: one logical fix or feature per commit.
* For release builds, update `debian/changelog`, tag `vX.Y.Z`, push the commit and tag, then let GitHub Actions publish assets.
* Installation instructions should not hardcode package versions. Prefer commands that resolve the latest release asset dynamically.
* After a release asset is published, test on one non-critical node first before pushing to the rest of the cluster.

Typical release sequence:

```bash
# after committing changelog and code changes
git tag -a v0.3.X -m "v0.3.X — short release description"
git push
git push origin v0.3.X

# wait for GitHub release assets, then on a test PVE node:
curl -sLO $(curl -s https://api.github.com/repos/rcarmo/pve-microvm/releases/latest \
  | grep browser_download_url | grep '.deb' | cut -d'"' -f4)
dpkg -i pve-microvm_*.deb
apt-get install -f
```

## Development checks before committing

Run the checks that are meaningful in the current environment:

* Shell syntax for scripts:

```bash
tests/run-tests.sh
```

That runs everything checkable without a Proxmox host: shell and JS syntax, the patch-spec and manifest contracts, `perl -c` on the backend module against `tests/stubs/`, and the GUI/API/CLI contract. It skips the anchor-uniqueness check unless it can find a `qemu-server` source tree; point it at one with `PVE_MICROVM_UPSTREAM=/path/to/qemu-server/src`.

* Perl syntax for `MicroVM.pm` is best checked on a PVE host, not on a generic development machine, because it imports PVE Perl modules:

```bash
perl -c /usr/share/perl5/PVE/QemuServer/MicroVM.pm
perl -e 'use PVE::QemuServer; use PVE::QemuServer::MicroVM; print "OK\n"'
```

* Verify patch convergence is idempotent:

```bash
proxmodctl patch status
proxmodctl patch converge
proxmodctl patch converge     # must report changed=0 failed=0
proxmodctl patch status
```

The second `converge` must not duplicate imports or delegation blocks. proxmod fences inserted text with `proxmod:begin`/`proxmod:end` markers and refuses an anchor that does not appear exactly once, so a silent double-insert is not the failure mode it used to be — but check anyway.

## PVE node testing process

Use a staged rollout:

1. Pick a non-critical PVE node that has local storage and at least one disposable test VM/template.
2. Install the new `.deb`.
3. Restart `pvedaemon` and verify it still starts.
4. Create or restart a microVM.
5. Verify the QEMU command line uses `-M microvm` and virtio-only devices.
6. Verify the guest boots, mounts root as `/dev/vda`, has networking, and the QEMU guest agent responds if enabled.
7. Only then deploy to the remaining nodes.

Useful checks on a PVE node:

```bash
systemctl restart pvedaemon
systemctl is-active pvedaemon

qm config <vmid> | grep '^machine: microvm'
qm start <vmid>
PID=$(pgrep -f "kvm.*-id <vmid>")
tr '\0' '\n' < /proc/$PID/cmdline | grep -A1 '^-machine$'
tr '\0' '\n' < /proc/$PID/cmdline | grep -E 'virtio-blk|virtio-net|balloon|scsi-hd'

qm agent <vmid> ping
qm guest exec <vmid> -- bash -c 'hostname; df -h /; ip -brief addr'
```

Expected microVM signs:

* Machine line contains `microvm,x-option-roms=off,...,pcie=on`.
* Block devices are `virtio-blk-pci-non-transitional`, not `scsi-hd`.
* Network devices are virtio PCI devices.
* Root filesystem is mounted from `/dev/vda` for Linux guests.

## Testing existing microVM workloads

When upgrading a node that already runs microVMs:

* Record the VMIDs and expected services before stopping anything.
* Restart one microVM at a time unless the host itself must reboot.
* After restart, check the guest agent, root filesystem, and service health.
* For web services, test from both inside the guest and from the host/network.

Example pattern:

```bash
qm stop <vmid>; sleep 3; qm start <vmid>
sleep 15
qm agent <vmid> ping
qm guest exec <vmid> -- bash -c 'hostname; df -h /; systemctl --failed --no-pager'
```

For HTTP services:

```bash
IP=$(qm guest exec <vmid> -- bash -c 'hostname -I' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin).get("out-data","").split()[0])')
curl -I http://$IP:<port>/
```

## Auto-start and boot-order hazards

`onboot: 1` VMs expose ordering bugs. If PVE starts VMs before `pve-microvm` patches are active, `machine: microvm` may be rejected or stripped during config parsing/migration, and the VM can start as a standard PC. The disk will then appear as `/dev/sda` instead of `/dev/vda`, which looks like a lost root filesystem.

Required safeguards, all provided by proxmod:

* `proxmod-patch.service` must be enabled on every node.
* It must run before `pvedaemon.service` and `pve-guests.service`.
* Convergence must be idempotent.

Check:

```bash
systemctl is-enabled proxmod-patch.service
systemctl show proxmod-patch.service | grep -E 'Before=|After='
systemctl status proxmod-patch.service --no-pager
```

Expected ordering includes:

```text
Before=pvedaemon.service pve-guests.service
```

After any host reboot, verify at least one auto-started microVM actually launched as `microvm` and not `pc+pve0`/`q35`.

## Updating Proxmox VE packages safely

Avoid partial PVE upgrades. PVE Perl modules are tightly coupled, and mismatched versions can break `pvedaemon`, `qm`, and config parsing. Prefer full upgrades:

```bash
apt-get update
apt-get dist-upgrade
```

Then:

```bash
dpkg --configure -a
apt-get install -f
proxmodctl patch status
proxmodctl patch converge
systemctl restart pvedaemon pveproxy
```

Watch for these failure modes:

* `unknown file 'sdn/...cfg'` from `PVE::Cluster` usually means PVE package version skew.
* `parse_guest_agent` or similar Perl API errors usually mean `qemu-server` changed an internal function signature; update `MicroVM.pm` compatibility code.
* Duplicate `use PVE::QemuServer::MicroVM;` or duplicate delegation blocks mean patch idempotency regressed.

If a PVE package upgrade replaces patched files, proxmod's dpkg trigger and `proxmod-patch.service` should reconverge. Still verify explicitly:

```bash
grep -c 'PVE::QemuServer::MicroVM' /usr/share/perl5/PVE/QemuServer.pm   # exactly 1
perl -e 'use PVE::QemuServer; print "OK\n"'
proxmod-verify
```

A failed spec means an anchor no longer appears exactly once upstream. Re-derive it from the new source — do not loosen the anchor.

## Kernel and EFI partition maintenance

Kernel upgrades can fail if the EFI system partition is full, especially on small appliances. Symptoms include `No space left on device` while copying `initrd.img-*` into `/boot/efi/...`.

Check before/after upgrades:

```bash
df -h /boot /boot/efi
dpkg -l 'proxmox-kernel-*-pve-signed' | awk '/^ii/{print $2, $3}'
uname -r
```

Remove old kernels, keeping the currently running kernel and one known-good fallback:

```bash
apt-get remove proxmox-kernel-<old-version>-pve-signed
apt-get autoremove
```

If the bootloader selected an unwanted kernel, pin the intended version:

```bash
proxmox-boot-tool kernel pin <version>-pve
update-grub
```

Reboot only after `dpkg --configure -a` is clean and `/boot/efi` has enough free space.

## Memory management testing

Current memory features include:

* `free-page-reporting=on` on virtio-balloon.
* `deflate-on-oom=on` on virtio-balloon.
* PVE active ballooning via `balloon` config.
* Optional `virtio-mem-pci` with a memory backend.

Check a running VM command line:

```bash
PID=$(pgrep -f "kvm.*-id <vmid>")
tr '\0' '\n' < /proc/$PID/cmdline | grep balloon
```

Expected balloon flags:

```text
virtio-balloon-pci-non-transitional,id=balloon0,free-page-reporting=on,deflate-on-oom=on
```

QMP balloon query:

```bash
(echo '{"execute":"qmp_capabilities"}'; sleep 0.5; echo '{"execute":"query-balloon"}') \
  | socat - UNIX-CONNECT:/var/run/qemu-server/<vmid>.qmp
```

Inside a Linux guest, `dmesg` should show free page reporting if the kernel supports it:

```bash
dmesg | grep -i 'free page\|balloon'
```

`virtio-mem` is currently QMP/CLI-only; there is no PVE web UI control yet. Grow/shrink live by setting `requested-size` on the `vmem0` object. Avoid combining active ballooning and virtio-mem for the same VM unless specifically testing QEMU behaviour; the two mechanisms can fight over the same memory.

## Web UI changes

`ui/pve-microvm.js` installs to `/usr/share/proxmod/www/` and is loaded by proxmod's `loader.js`, which injects one `<script>` tag at render time. Nothing is written into `/usr/share/pve-manager`. Test it after package upgrades because PVE frontend internals can change.

Three constraints the file must keep:

* **No `'use strict'` anywhere.** ExtJS resolves `callParent` through `Function.caller`, which V8 reports as `null` for a strict caller; strictness is inherited by nested functions, so there is no per-method opt-out. The symptom is `Cannot read properties of null (reading 'apply')`.
* **No `Ext.onReady` for anything needing the viewport.** proxmod's script tag is injected immediately *before* pve-manager's own inline `Ext.onReady(... PVE.StdWorkspace ...)`, so our handler registers first and runs before the workspace exists. Override `PVE.StdWorkspace` instead.
* **Probe before overriding.** `Ext.ClassManager.get('PVE.x.Y')` first, then `Ext.define({override: ...})` with `callParent()` called first and our own work inside `Proxmod.guard(...)`. A renamed PVE class then degrades to a missing feature rather than an override stuck in `Ext.Loader`. Two classes this file used to target — `PVE.qemu.Summary` and `HardwareView.renderToolbar` — never existed.

Minimum checks:

* PVE web UI loads without JavaScript errors.
* `curl -sk https://localhost:8006/ | grep -c '/proxmod/loader.js'` returns 1, and `/proxmod/loader.js` lists `pve-microvm.js`. A 200 response containing only an inert comment means loader generation failed.
* Create µVM wizard opens, submits, and shows a task viewer.
* Machine type dropdown accepts `microvm`.
* The **MicroVM** node tab renders and reports the six specs applied.
* xterm.js console opens for serial console guests.

The wizard posts to `POST /nodes/{node}/proxmod/microvm/template`, which validates typed parameters and runs `pve-microvm-template` through an argv list. It must never build a shell command string — that was a browser-input-to-root-shell path, and `tests/run-tests.sh` now fails the build if the pattern comes back.

When adding wizard fields, also add the matching endpoint parameter, the matching `%flag` entry in `PVE::MicroVM::Proxmod`, and the matching CLI flag. The test suite checks all three line up.

## Recovery notes

If a microVM appears to have lost its filesystem after a reboot:

1. Check whether the VM started as standard PC instead of microVM:

```bash
PID=$(pgrep -f "kvm.*-id <vmid>")
tr '\0' '\n' < /proc/$PID/cmdline | grep -A1 '^-machine$'
tr '\0' '\n' < /proc/$PID/cmdline | grep -E 'scsi-hd|virtio-blk'
```

2. Check whether `machine: microvm` is still present:

```bash
grep '^machine:' /etc/pve/qemu-server/<vmid>.conf
```

3. Restore it if missing:

```bash
qm set <vmid> --machine microvm
proxmodctl patch converge
systemctl restart pvedaemon pveproxy
qm stop <vmid>; qm start <vmid>
```

The data is usually intact; the guest simply saw the root disk as a different device path.

## Documentation expectations

When behaviour changes, update docs in the same commit or immediately after:

* `README.md` for quick-start, feature list, and roadmap.
* `docs/installation.md` for install/update process.
* `docs/configuration.md` for VM config options.
* `docs/architecture.md` for command-line/device model changes.
* `docs/known-issues.md` or `docs/troubleshooting.md` for sharp edges and recovery steps.
* `docs/development.md` when the repository layout, the patch specs, or the extension manifest change.

Keep docs version-agnostic where possible. If a feature depends on a minimum release, state it in prose rather than embedding stale package filenames.
