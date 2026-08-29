#!/usr/bin/env bash
# pve-microvm local/CI test suite
#
# These tests deliberately avoid requiring a live Proxmox VE host.  Runtime PVE
# behaviours are checked with mocks or static contract tests; live-node checks
# remain documented in AGENTS.md.

set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

PASS=0
FAIL=0
SKIP=0

log() { printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
ok() { printf '\033[32mOK\033[0m   %s\n' "$*"; PASS=$((PASS + 1)); }
not_ok() { printf '\033[31mFAIL\033[0m %s\n' "$*"; FAIL=$((FAIL + 1)); }
skip() { printf '\033[33mSKIP\033[0m %s (%s)\n' "$1" "$2"; SKIP=$((SKIP + 1)); }

run_test() {
    local name="$1"; shift
    if "$@"; then
        ok "$name"
    else
        not_ok "$name"
    fi
}

assert_file_contains() {
    local file="$1" pattern="$2"
    grep -Eq "$pattern" "$file"
}

assert_file_not_contains() {
    local file="$1" pattern="$2"
    ! grep -Eq "$pattern" "$file"
}

test_template_rootfs_helpers() {
    local tmp host_resolv
    tmp=$(mktemp -d)
    host_resolv=$(cat /etc/resolv.conf 2>/dev/null || true)
    # shellcheck disable=SC1091
    PVE_MICROVM_TEST_HELPERS_ONLY=1 source tools/pve-microvm-template

    mkdir -p "$tmp/empty/etc"
    : > "$tmp/empty/etc/resolv.conf"
    ensure_rootfs_resolver "$tmp/empty"
    [ -s "$tmp/empty/etc/resolv.conf" ] || { rm -rf "$tmp"; return 1; }

    mkdir -p "$tmp/dangling/etc"
    ln -s /run/systemd/resolve/stub-resolv.conf "$tmp/dangling/etc/resolv.conf"
    ensure_rootfs_resolver "$tmp/dangling"
    [ -f "$tmp/dangling/etc/resolv.conf" ] \
        && [ ! -L "$tmp/dangling/etc/resolv.conf" ] \
        && [ -s "$tmp/dangling/etc/resolv.conf" ] || { rm -rf "$tmp"; return 1; }

    mkdir -p "$tmp/alma/etc"
    printf 'ID="almalinux"\nID_LIKE="rhel centos fedora"\n' > "$tmp/alma/etc/os-release"
    is_enterprise_linux_rootfs "$tmp/alma" \
        && [ "$(rpm_base_packages "$tmp/alma")" = "iproute NetworkManager systemd cloud-init util-linux" ] \
        || { rm -rf "$tmp"; return 1; }

    mkdir -p "$tmp/photon/etc"
    printf 'ID=photon\n' > "$tmp/photon/etc/os-release"
    ! is_enterprise_linux_rootfs "$tmp/photon" \
        && [ "$(rpm_base_packages "$tmp/photon")" = "iproute dhcp-client systemd cloud-init util-linux" ] \
        || { rm -rf "$tmp"; return 1; }

    rm -rf "$tmp"
}

log "Shell syntax"
for script in \
    tools/pve-microvm-template \
    tools/pve-oci-import \
    tools/pve-microvm-run \
    tools/pve-microvm-bench \
    tools/pve-microvm-9p \
    tools/pve-microvm-share \
    tools/pve-microvm-ssh-agent \
    kernel/build-kernel.sh; do
    [ -f "$script" ] || continue
    run_test "bash -n $script" bash -n "$script"
done

log "pve-microvm-template argument parser"
mock_dir=$(mktemp -d)
tmp_out=$(mktemp)
tmp_err=$(mktemp)
cleanup_parser() { rm -rf "$mock_dir" "$tmp_out" "$tmp_err"; }
trap cleanup_parser EXIT

cat > "$mock_dir/qm" <<'MOCKQM'
#!/bin/sh
case "$1" in
  config)
    # Pretend the template already exists so pve-microvm-template exits after
    # parsing and validation, before any destructive/create path.
    exit 0
    ;;
  list)
    printf 'VMID NAME STATUS MEM PID\n'
    exit 0
    ;;
  *)
    echo "MOCK qm $*" >&2
    exit 0
    ;;
esac
MOCKQM
chmod +x "$mock_dir/qm"

parser_ok() {
    PATH="$mock_dir:$PATH" ./tools/pve-microvm-template "$@" >"$tmp_out" 2>"$tmp_err"
}

parser_fail() {
    if PATH="$mock_dir:$PATH" ./tools/pve-microvm-template "$@" >"$tmp_out" 2>"$tmp_err"; then
        printf 'expected failure, got success\nstdout:\n%s\nstderr:\n%s\n' "$(cat "$tmp_out")" "$(cat "$tmp_err")" >&2
        return 1
    fi
    grep -q 'ERROR:' "$tmp_err"
}

run_test "GUI command shape parses" parser_ok \
    --image nginx:1.30.2 --vmid 105 --name microvm --storage local-lvm \
    --memory 256 --disk-size 2G --profile standard --cores 1

run_test "bridge space form parses" parser_ok --bridge vmbr1
run_test "bridge equals form parses" parser_ok --bridge=vmbr1

run_test "equals form parses" parser_ok \
    --image=nginx:1.30.2 --vmid=105 --name=microvm --storage=local-lvm \
    --memory=256 --disk-size=2G --profile=standard --cores=1 --bridge=vmbr1

run_test "profile flags parse" parser_ok --profile full --no-docker --no-ssh --no-agent
run_test "list action parses" parser_ok --list

run_test "missing --image value fails cleanly" parser_fail --image
run_test "missing --vmid value fails cleanly" parser_fail --vmid --name x
run_test "missing --name value fails cleanly" parser_fail --name
run_test "missing --storage value fails cleanly" parser_fail --storage --memory 256
run_test "missing --disk-size value fails cleanly" parser_fail --disk-size
run_test "missing --memory value fails cleanly" parser_fail --memory
run_test "missing --memory before next option fails cleanly" parser_fail --memory --cores 1
run_test "missing --cores value fails cleanly" parser_fail --cores
run_test "missing --bridge value fails cleanly" parser_fail --bridge
run_test "missing --bridge before next option fails cleanly" parser_fail --bridge --cores 1
run_test "missing --profile value fails cleanly" parser_fail --profile
run_test "empty --memory= fails cleanly" parser_fail --memory=
run_test "empty --cores= fails cleanly" parser_fail --cores=
run_test "nonnumeric memory fails" parser_fail --memory nope --cores 1
run_test "zero memory fails" parser_fail --memory 0 --cores 1
run_test "nonnumeric cores fails" parser_fail --memory 256 --cores nope
run_test "zero cores fails" parser_fail --memory 256 --cores 0
run_test "unknown argument fails" parser_fail --bogus
run_test "unknown profile fails" parser_fail --profile enormous

log "GUI/API/CLI contract"
run_test "the wizard posts to a path the backend registers" python3 - <<'PY'
from pathlib import Path
import re
ui = Path('ui/pve-microvm.js').read_text()
backend = Path('perl/PVE/MicroVM/Proxmod.pm').read_text()

registered = set(re.findall(r"path => '([^']*)'", backend))
called = set(re.findall(r"Proxmod\.api\.(?:get|post|put)\(EXT, '([^']+)'", ui))
if not called:
    raise SystemExit('the frontend makes no API calls at all')
missing = sorted(called - registered)
if missing:
    raise SystemExit(f'the frontend calls unregistered paths: {missing}')
PY

run_test "the endpoint's flags are accepted by pve-microvm-template" python3 - <<'PY'
from pathlib import Path
import re
backend = Path('perl/PVE/MicroVM/Proxmod.pm').read_text()
script = Path('tools/pve-microvm-template').read_text()

# The %flag table is the only place the endpoint names a command-line flag.
table = backend[backend.index('my %flag = ('):]
table = table[:table.index(');')]
api_flags = set(re.findall(r"'--([a-z0-9-]+)'", table))
if not api_flags:
    raise SystemExit('no flags found in the endpoint %flag table')

parser_flags = set(re.findall(r"--([a-z0-9-]+)(?:\)|=\*)", script))
missing = sorted(api_flags - parser_flags)
if missing:
    raise SystemExit(f'the endpoint emits unsupported flags: {missing}')
PY

run_test "the wizard no longer builds a shell command" python3 - <<'PY'
from pathlib import Path
ui = Path('ui/pve-microvm.js').read_text()
# The old dialog concatenated form values into a pve-microvm-template command
# line and opened it in a root xterm.js console. Both halves must stay gone
# from the code; the comments are free to explain what was removed and why.
code = [l for l in ui.splitlines() if not l.strip().startswith('//')]
for banned in ("pve-microvm-template", "window.open", "console: 'shell'", "xtermjs: 1"):
    hit = [l.strip() for l in code if banned in l]
    if hit:
        raise SystemExit(f'the frontend still contains {banned!r}: {hit[0]}')
PY

log "Memory-management command builder contracts"
run_test "balloon enables free page reporting" assert_file_contains tools/MicroVM.pm 'free-page-reporting=on'
run_test "balloon enables deflate-on-oom" assert_file_contains tools/MicroVM.pm 'deflate-on-oom=on'
run_test "virtio-mem backend exists" assert_file_contains tools/MicroVM.pm 'memory-backend-ram,id=vmem0'
run_test "virtio-mem device exists" assert_file_contains tools/MicroVM.pm 'virtio-mem-pci,id=vmem0,memdev=vmem0'
run_test "virtio-mem starts with requested-size=0" assert_file_contains tools/MicroVM.pm 'requested-size=0'
run_test "no stale balloon_target assignment" assert_file_not_contains tools/MicroVM.pm 'my \$balloon_target'
run_test "microVM command includes qmeventd socket" assert_file_contains tools/MicroVM.pm 'path=/var/run/qmeventd\.sock'
run_test "microVM command includes qmp-event monitor" assert_file_contains tools/MicroVM.pm 'chardev=qmp-event,mode=control'
run_test "qmeventd supports QEMU 9.2 reconnect-ms" assert_file_contains tools/MicroVM.pm 'reconnect-ms=5000'
run_test "qmeventd keeps older QEMU reconnect fallback" assert_file_contains tools/MicroVM.pm 'reconnect=5'

# Drive format detection.  PVE::Storage has no volume_format(); calling it dies,
# and because the call sits in an eval the failure is silent, leaving format=raw
# on a qcow2 volume -- the guest then sees the qcow2 header instead of its
# filesystem and root never mounts.  The format is field 6 of parse_volname(),
# which is what qemu-server's own checked_volume_format() returns.
run_test "drive format is not read from the nonexistent PVE::Storage::volume_format" \
    assert_file_not_contains tools/MicroVM.pm 'PVE::Storage::volume_format'
run_test "drive format comes from parse_volname field 6" \
    assert_file_contains tools/MicroVM.pm 'PVE::Storage::parse_volname\(\$storecfg, \$volid\)\)\[6\]'
run_test "drive format fallback to raw is not silent" \
    assert_file_contains tools/MicroVM.pm 'cannot determine format of'
run_test "apt templates install dbus for guest shutdown" assert_file_contains tools/pve-microvm-template 'PKGS=.*dbus'
run_test "template repairs empty and dangling resolv.conf" test_template_rootfs_helpers
run_test "template package transactions fail closed" assert_file_not_contains tools/pve-microvm-template '(apt-get|apk|dnf|microdnf|tdnf|yum).*install.*\|\| true'
run_test "Enterprise Linux uses NetworkManager" assert_file_contains tools/pve-microvm-template 'systemctl enable NetworkManager\.service'
run_test "Enterprise Linux installs full util-linux" assert_file_contains tools/pve-microvm-template 'NetworkManager systemd cloud-init util-linux'
run_test "templates use packaged guest-agent service" bash -c "[ \"\$(grep -c 'systemctl unmask qemu-guest-agent.service' tools/pve-microvm-template)\" -eq 2 ]"
run_test "templates do not create competing guest agent" assert_file_not_contains tools/pve-microvm-template 'ExecStart=.*qemu-ga.*vport1p1|systemctl mask qemu-guest-agent.service'
run_test "special templates do not hardcode vmbr0" assert_file_not_contains tools/pve-microvm-template 'bridge=vmbr0'

log "Kernel config contracts"
run_test "kernel build merges PVE overlay" assert_file_contains kernel/build-kernel.sh 'pve-microvm-overlay\.config'
run_test "kernel verifies TUN survives olddefconfig" assert_file_contains kernel/build-kernel.sh 'CONFIG_TUN'
run_test "kernel enables TUN/TAP" assert_file_contains kernel/pve-microvm-overlay.config '^CONFIG_TUN=y$'
run_test "kernel enables netfilter advanced" assert_file_contains kernel/pve-microvm-overlay.config '^CONFIG_NETFILTER_ADVANCED=y$'
run_test "kernel enables nftables inet family" assert_file_contains kernel/pve-microvm-overlay.config '^CONFIG_NF_TABLES_INET=y$'
run_test "kernel enables nft NAT" assert_file_contains kernel/pve-microvm-overlay.config '^CONFIG_NFT_NAT=y$'
run_test "kernel enables nft masquerade" assert_file_contains kernel/pve-microvm-overlay.config '^CONFIG_NFT_MASQ=y$'
run_test "kernel enables IPv6 NAT" assert_file_contains kernel/pve-microvm-overlay.config '^CONFIG_IP6_NF_NAT=y$'
run_test "kernel enables bridge netfilter" assert_file_contains kernel/pve-microvm-overlay.config '^CONFIG_BRIDGE_NETFILTER=y$'

log "proxmod extension contracts"
run_test "the extension manifest is well-formed and version-locked" python3 - <<'PY'
from pathlib import Path
import json, re, subprocess

raw = Path('conf/50-pve-microvm.conf').read_text()
body = '\n'.join(l for l in raw.splitlines() if not l.lstrip().startswith('//'))
m = json.loads(body)

if m['id'] != 'microvm':
    raise SystemExit(f"manifest id is {m['id']!r}, not 'microvm'")

# Registry::fingerprint() hashes this version, and the fingerprint is what
# tells proxmod's trigger to restart the daemons. A release that ships new
# Perl under an unchanged version leaves the old code running in pvedaemon.
changelog = subprocess.run(['dpkg-parsechangelog', '-SVersion'],
                           capture_output=True, text=True, check=True).stdout.strip()
upstream = changelog.rsplit('-', 1)[0]
if m['version'] != upstream:
    raise SystemExit(f"manifest version {m['version']!r} != changelog {upstream!r}")

backend = Path('perl/PVE/MicroVM/Proxmod.pm').read_text()
mod_version = re.search(r"our \$VERSION = '([^']+)'", backend).group(1)
if mod_version != upstream:
    raise SystemExit(f'Proxmod.pm $VERSION {mod_version!r} != changelog {upstream!r}')

if m['backend']['module'] != 'PVE::MicroVM::Proxmod':
    raise SystemExit('manifest names the wrong backend module')

# Register in only one daemon and the other answers 501: pveproxy has to find
# the method in its own tree before it can decide to proxy it.
if sorted(m['backend']['daemons']) != ['pvedaemon', 'pveproxy']:
    raise SystemExit(f"manifest daemons are {m['backend']['daemons']!r}")

# Nothing needs a seam in qm/pct/pvesh: the patches are on disk, so every
# process gets the behaviour without loading proxmod.
if 'clis' in m.get('backend', {}):
    raise SystemExit('manifest declares CLIs; the patches make that unnecessary')

if m['frontend']['assets'] != ['pve-microvm.js']:
    raise SystemExit(f"manifest assets are {m['frontend']['assets']!r}")
PY

run_test "every patch spec is well-formed and enabled" python3 - <<'PY'
from pathlib import Path
import json

specs = sorted(Path('patches').glob('*.conf'))
if len(specs) != 6:
    raise SystemExit(f'expected 6 patch specs, found {len(specs)}')

seen = set()
for path in specs:
    raw = path.read_text()
    body = '\n'.join(l for l in raw.splitlines() if not l.lstrip().startswith('//'))
    try:
        spec = json.loads(body)
    except Exception as e:
        raise SystemExit(f'{path}: not valid JSON once comments are stripped: {e}')

    for key in ('id', 'description', 'enabled', 'target', 'anchor', 'position', 'text'):
        if key not in spec:
            raise SystemExit(f'{path}: missing {key!r}')

    if spec['id'] in seen:
        raise SystemExit(f'{path}: duplicate id {spec["id"]!r}')
    seen.add(spec['id'])

    # 70-microvm-machine-pattern.conf must declare id microvm-machine-pattern.
    expected_id = path.stem.split('-', 1)[1]
    if spec['id'] != expected_id:
        raise SystemExit(f'{path}: id {spec["id"]!r} does not match filename')

    # proxmod defaults specs to disabled so that a spec cannot start patching
    # a host through the omission of a field. An explicit 1 is a declaration.
    if spec['enabled'] != 1:
        raise SystemExit(f'{path}: enabled is {spec["enabled"]!r}, not 1')

    if not spec['target'].startswith('/usr/share/perl5/PVE/'):
        raise SystemExit(f'{path}: target {spec["target"]!r} is outside @PATCH_ROOTS')

    if spec['position'] not in ('before', 'after', 'replace'):
        raise SystemExit(f'{path}: position {spec["position"]!r} is not valid')

    # Proxmod::Patch::_block_re consumes the close marker's trailing newline,
    # so an anchor without one glues two lines together on revert.
    if not spec['anchor'].endswith('\n'):
        raise SystemExit(f'{path}: anchor does not end with a newline')
    if not spec['text'].endswith('\n'):
        raise SystemExit(f'{path}: text does not end with a newline')

    if spec['comment'] != 'perl':
        raise SystemExit(f'{path}: comment style is {spec.get("comment")!r}, not perl')
PY

run_test "the backend's patch table matches the shipped specs" python3 - <<'PY'
from pathlib import Path
import json, re

shipped = {}
for path in sorted(Path('patches').glob('*.conf')):
    body = '\n'.join(l for l in path.read_text().splitlines()
                     if not l.lstrip().startswith('//'))
    spec = json.loads(body)
    shipped[spec['id']] = spec['target']

backend = Path('perl/PVE/MicroVM/Proxmod.pm').read_text()
table = backend[backend.index('my $PATCHES = ['):]
table = table[:table.index('];')]
declared = dict(re.findall(r"id => '([^']+)',\s*target => '([^']+)'", table))

if declared != shipped:
    raise SystemExit(f'backend table {declared} != shipped specs {shipped}')
PY

run_test "every API method declares permissions" python3 - <<'PY'
from pathlib import Path
backend = Path('perl/PVE/MicroVM/Proxmod.pm').read_text()
# Proxmod::API::_check_permissions dies without this key, and it dies at
# request time rather than at registration time.
chunks = backend.split('$api->add_method(')[1:]
if not chunks:
    raise SystemExit('no add_method calls found')
for i, chunk in enumerate(chunks):
    if 'permissions =>' not in chunk.split('$api->add_method(')[0]:
        raise SystemExit(f'add_method call #{i + 1} has no permissions key')
PY

run_test "the backend module compiles" \
    perl -c -Iperl -Itests/stubs perl/PVE/MicroVM/Proxmod.pm

run_test "the package ships no maintainer scripts or systemd units" python3 - <<'PY'
from pathlib import Path

# An extension's whole install is writing into directories proxmod already
# watches with a dpkg trigger, so there is nothing for a maintainer script to
# do -- and a postinst that restarts pvedaemon is precisely what proxmod exists
# to stop every extension reinventing.
strays = sorted(f.name for f in Path('debian').iterdir()
                if f.suffix in ('.postinst', '.prerm', '.postrm', '.triggers',
                                '.service', '.install', '.links'))
if strays:
    raise SystemExit(f'debian/ still carries maintainer machinery: {strays}')

# Comments may discuss these paths; install commands may not name them.
for name in ('Makefile', 'debian/rules'):
    code = [l for l in Path(name).read_text().splitlines()
            if not l.strip().startswith('#')]
    for banned in ('usr/share/pve-manager', 'systemd/system', 'dh_installsystemd'):
        hit = [l.strip() for l in code if banned in l]
        if hit:
            raise SystemExit(f'{name} still references {banned!r}: {hit[0]}')

# The Makefile is the file manifest; debian/rules must delegate to it rather
# than keeping a second, drifting copy.
rules = Path('debian/rules').read_text()
if 'override_dh_auto_install' in rules:
    raise SystemExit('debian/rules overrides dh_auto_install instead of using the Makefile')
PY

# Anchor uniqueness is the check that tells you a Proxmox upgrade moved one.
# It needs the real upstream sources: the installed copies on a PVE node, or a
# qemu-server checkout named by PVE_MICROVM_UPSTREAM. proxmod vendors one, so a
# sibling checkout is used automatically.
UPSTREAM="${PVE_MICROVM_UPSTREAM:-}"
if [ -z "$UPSTREAM" ] && [ -f /usr/share/perl5/PVE/QemuServer.pm ]; then
    UPSTREAM=/usr/share/perl5
fi
if [ -z "$UPSTREAM" ] && [ -f ../proxmod/docs/third_party/qemu-server/src/PVE/QemuServer.pm ]; then
    UPSTREAM=$(cd ../proxmod/docs/third_party/qemu-server/src && pwd)
fi

if [ -n "$UPSTREAM" ]; then
    run_test "every anchor appears exactly once upstream ($UPSTREAM)" \
        env UPSTREAM="$UPSTREAM" python3 - <<'PY'
from pathlib import Path
import json, os

root = Path(os.environ['UPSTREAM'])
cache = {}
for path in sorted(Path('patches').glob('*.conf')):
    body = '\n'.join(l for l in path.read_text().splitlines()
                     if not l.lstrip().startswith('//'))
    spec = json.loads(body)

    # /usr/share/perl5/PVE/QemuServer.pm -> <root>/PVE/QemuServer.pm
    rel = spec['target'].split('/perl5/', 1)[1]
    target = root / rel
    if target not in cache:
        cache[target] = target.read_text()

    n = cache[target].count(spec['anchor'])
    if n != 1:
        raise SystemExit(
            f'{path.name}: anchor appears {n} times in {target}, expected 1')
PY
else
    skip "every anchor appears exactly once upstream" \
        "no qemu-server source; set PVE_MICROVM_UPSTREAM"
fi

log "Web interface contracts"
if command -v node >/dev/null 2>&1; then
    run_test "the frontend parses" node --check ui/pve-microvm.js
else
    skip "the frontend parses" "node is not installed"
fi

run_test "the frontend is not in strict mode" python3 - <<'PY'
from pathlib import Path
ui = Path('ui/pve-microvm.js').read_text()
# ExtJS resolves callParent through Function.caller, which V8 reports as null
# for a strict caller, so a strict override throws on its first callParent.
# The directive must not appear at all -- not even inside a comment, because
# that is what this test can actually see.
if 'use strict' in ui:
    raise SystemExit("the frontend mentions 'use strict'")
PY

run_test "the frontend does not set its own itemId" python3 - <<'PY'
from pathlib import Path
ui = Path('ui/pve-microvm.js').read_text()
# proxmod generates proxmod-microvm[-<id>], which is unique by construction.
# insertNodes throws 'itemId already exists' from inside initComponent, which
# would blank the whole panel.
for line in ui.splitlines():
    stripped = line.strip()
    if stripped.startswith('//'):
        continue
    if 'itemId:' in stripped and "itemId: 'console'" not in stripped:
        raise SystemExit(f'the frontend sets an itemId: {stripped}')
PY

run_test "the frontend guards on Proxmod being present" \
    assert_file_contains ui/pve-microvm.js "typeof Proxmod === 'undefined'"

run_test "the frontend does not poll for the PVE framework" python3 - <<'PY'
from pathlib import Path
ui = Path('ui/pve-microvm.js').read_text()
# proxmod guarantees the load point: after pvemanagerlib.js and before any
# Ext.onReady handler has run. There is nothing left to wait for.
for banned in ('setInterval', 'setTimeout'):
    if banned in ui:
        raise SystemExit(f'the frontend still calls {banned}')
PY

log "Documentation contracts"
run_test "README install snippet is version-agnostic" assert_file_not_contains README.md 'pve-microvm_0\.[0-9]+\.[0-9]+-[0-9]+_all\.deb'
run_test "installation docs are version-agnostic" assert_file_not_contains docs/installation.md 'pve-microvm_0\.[0-9]+\.[0-9]+-[0-9]+_all\.deb|releases/download/v0\.[0-9]+'
run_test "README roadmap table rows have two columns" python3 - <<'PY'
from pathlib import Path
bad=[]
for i,line in enumerate(Path('README.md').read_text().splitlines(), 1):
    if line.startswith('|') and '|' in line[1:]:
        cells=[c.strip() for c in line.strip().strip('|').split('|')]
        # Only enforce the roadmap table: it has Feature/Priority header.
        if 'Feature' in cells and 'Priority' in cells:
            in_table=True
        if '~~Memory management' in line and len(cells) != 2:
            bad.append((i, len(cells), line))
if bad:
    raise SystemExit(bad)
PY
run_test "AGENTS.md avoids local cluster IP literals" assert_file_not_contains AGENTS.md '192\.168\.1\.'
run_test "AGENTS.md documents PVE dist-upgrade process" assert_file_contains AGENTS.md 'apt-get dist-upgrade'
run_test "AGENTS.md documents EFI kernel maintenance" assert_file_contains AGENTS.md 'EFI partition|/boot/efi'
run_test "docs do not reference tooling this package no longer ships" python3 - <<'PY'
# The bespoke patcher, its early-boot unit and the unlinked stylesheet were all
# deleted when the package became a proxmod extension. Docs that still tell an
# operator to run them are worse than no docs: the command simply is not there.
import re
from pathlib import Path
GONE = re.compile(
    r'pve-microvm-patch'
    r'|pve-microvm-early'
    r'|pve-microvm\.css'
    r'|index\.html\.tpl'
    r'|/usr/share/pve-microvm/\.applied'
    r'|/usr/share/pve-manager/(?:js|css)/pve-microvm'
)
# One deliberate exception: prose that says a path is *not* written any more.
ALLOW = ('nothing under', 'not.*any more', 'no longer')
bad = []
for md in sorted(Path('.').glob('*.md')) + sorted(Path('docs').glob('*.md')):
    for n, line in enumerate(md.read_text().splitlines(), 1):
        if GONE.search(line) and not any(re.search(a, line) for a in ALLOW):
            bad.append(f'{md}:{n}: {line.strip()}')
if bad:
    raise SystemExit('stale tooling referenced in docs:\n' + '\n'.join(bad))
PY
run_test "docs point at proxmod for patch management" python3 - <<'PY'
from pathlib import Path
for md, needle in (
    ('docs/installation.md', 'proxmodctl patch'),
    ('docs/troubleshooting.md', 'proxmodctl patch converge'),
    ('docs/architecture.md', 'proxmodctl patch'),
    ('AGENTS.md', 'proxmodctl patch converge'),
):
    text = Path(md).read_text()
    if needle not in text:
        raise SystemExit(f'{md} does not mention `{needle}`')
PY

log "GitHub latest release command shape"
run_test "latest release API exposes a .deb asset" python3 - <<'PY'
# This is intentionally network-free in CI/local tests: validate the documented
# command shape rather than calling GitHub on every test run.
from pathlib import Path
text = Path('docs/installation.md').read_text() + '\n' + Path('README.md').read_text()
required = [
    'https://api.github.com/repos/rcarmo/pve-microvm/releases/latest',
    'browser_download_url',
    "grep '.deb'",
    'dpkg -i pve-microvm_*.deb',
]
missing = [s for s in required if s not in text]
if missing:
    raise SystemExit(f'missing latest-release install fragments: {missing}')
PY

log "Summary"
printf 'Passed: %d\nFailed: %d\nSkipped: %d\n' "$PASS" "$FAIL" "$SKIP"
[ "$FAIL" -eq 0 ]
