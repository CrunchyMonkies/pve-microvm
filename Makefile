PACKAGE = pve-microvm
VERSION = $(shell dpkg-parsechangelog -SVersion 2>/dev/null | sed 's/-[^-]*$$//')

.PHONY: all build install clean realclean deb kernel test

all: build

build:
	@echo "Nothing to compile (kernel built separately via CI or kernel/build-kernel.sh)"

test:
	tests/run-tests.sh

kernel:
	cd kernel && ./build-kernel.sh --version 6.12.22 --output vmlinuz-microvm

# The complete file manifest. debian/rules delegates here through
# dh_auto_install, so this target and the .deb cannot drift apart.
#
# pve-microvm is a proxmod extension: everything that makes it work lives in a
# directory proxmod owns and watches with a dpkg trigger. There are no
# maintainer scripts, no systemd units, and nothing under /usr/share/pve-manager
# — a pve-manager upgrade has nothing of ours to clobber.
install:
	# The extension manifest. Writing here fires proxmod's trigger, which
	# notices the registry on disk no longer matches the one the daemons
	# loaded and restarts them.
	install -d $(DESTDIR)/usr/share/proxmod/extensions.d
	install -m 644 conf/50-pve-microvm.conf $(DESTDIR)/usr/share/proxmod/extensions.d/

	# The six patch specs. proxmod's patch engine applies and reverts these;
	# nothing in this package touches a Proxmox-owned file itself.
	install -d $(DESTDIR)/usr/share/proxmod/patches
	install -m 644 patches/*.conf $(DESTDIR)/usr/share/proxmod/patches/

	# The frontend, concatenated into /proxmod/loader.js at render time.
	install -d $(DESTDIR)/usr/share/proxmod/www
	install -m 644 ui/pve-microvm.js $(DESTDIR)/usr/share/proxmod/www/

	# The command builder, reached by patches/75-microvm-delegate.conf, and
	# the API half, loaded by proxmod from the manifest. Both install
	# straight into @INC — the old build staged MicroVM.pm under
	# /usr/share/pve-microvm and let a shell script copy it here.
	install -d $(DESTDIR)/usr/share/perl5/PVE/QemuServer
	install -m 644 tools/MicroVM.pm $(DESTDIR)/usr/share/perl5/PVE/QemuServer/
	install -d $(DESTDIR)/usr/share/perl5/PVE/MicroVM
	install -m 644 perl/PVE/MicroVM/Proxmod.pm $(DESTDIR)/usr/share/perl5/PVE/MicroVM/

	# Operator tools
	install -d $(DESTDIR)/usr/bin
	install -m 755 tools/pve-oci-import $(DESTDIR)/usr/bin/
	install -m 755 tools/pve-microvm-template $(DESTDIR)/usr/bin/
	install -m 755 tools/pve-microvm-share $(DESTDIR)/usr/bin/
	install -m 755 tools/pve-microvm-9p $(DESTDIR)/usr/bin/
	install -m 755 tools/pve-microvm-ssh-agent $(DESTDIR)/usr/bin/
	install -m 755 tools/pve-microvm-run $(DESTDIR)/usr/bin/
	install -m 755 tools/pve-microvm-bench $(DESTDIR)/usr/bin/

	# In-guest helpers and defaults
	install -d $(DESTDIR)/usr/share/pve-microvm
	install -m 755 tools/microvm-init $(DESTDIR)/usr/share/pve-microvm/
	install -m 755 tools/microvm-setup $(DESTDIR)/usr/share/pve-microvm/
	install -m 644 doc/microvm-defaults.conf $(DESTDIR)/usr/share/pve-microvm/
	install -m 644 doc/microvm-images.conf $(DESTDIR)/usr/share/pve-microvm/

	# Kernel binary and initrd, when CI or kernel/build-kernel.sh built them
	if [ -f kernel/vmlinuz-microvm ]; then \
		install -m 644 kernel/vmlinuz-microvm $(DESTDIR)/usr/share/pve-microvm/vmlinuz; \
	fi
	if [ -f kernel/initrd-microvm ]; then \
		install -m 644 kernel/initrd-microvm $(DESTDIR)/usr/share/pve-microvm/initrd; \
	fi

	# Kernel build tooling
	install -d $(DESTDIR)/usr/share/pve-microvm/kernel
	install -m 755 kernel/build-kernel.sh $(DESTDIR)/usr/share/pve-microvm/kernel/
	install -m 644 kernel/base-x86_64-6.1.config $(DESTDIR)/usr/share/pve-microvm/kernel/
	install -m 644 kernel/pve-microvm-overlay.config $(DESTDIR)/usr/share/pve-microvm/kernel/

deb:
	dpkg-buildpackage -us -uc -b

clean:
	dh_clean 2>/dev/null || true

realclean:
	rm -f kernel/vmlinuz-microvm
