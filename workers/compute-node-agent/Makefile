CC ?= cc
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Werror
LDFLAGS ?=

# Keep mandatory hardening flags separate so environment-provided CFLAGS or
# LDFLAGS cannot silently replace the baseline protections.
HARDENING_CFLAGS := -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -fno-common
HARDENING_LDFLAGS := -Wl,-z,relro,-z,now -pie

# Set this to the final fixed system directory. Every path component, the
# launcher, and the helper must be root-owned and not group/world-writable.
AXYRON_COMPUTE_INSTALL_DIR ?= /usr/local/lib/axyron-compute-node-agent
OPENSSL_CFLAGS ?= $(shell pkg-config --cflags openssl)
OPENSSL_LIBS ?= $(shell pkg-config --libs openssl)

.PHONY: all clean bootstrap package-deb FORCE
FORCE:
all: bin/axyron-compute-start-gate

bin/axyron-compute-start-gate: native/linux-start-gate.c
	mkdir -p bin
	$(CC) $(CFLAGS) $(HARDENING_CFLAGS) $< -o $@ $(LDFLAGS) $(HARDENING_LDFLAGS)

bin/trusted-helper-digest.h: bin/axyron-compute-start-gate
	printf '%s\n' '#include <stddef.h>' '#include <openssl/crypto.h>' 'static const unsigned char axyron_trusted_helper_sha256[32] = {'$$(sha256sum $< | cut -c1-64 | sed 's/../0x&,/g')'};' > $@

bin/axyron-compute-bootstrap: native/linux-trusted-bootstrap.c bin/trusted-helper-digest.h
	$(CC) $(CFLAGS) $(HARDENING_CFLAGS) $(OPENSSL_CFLAGS) -Ibin -DAXYRON_COMPUTE_INSTALL_DIR='"$(AXYRON_COMPUTE_INSTALL_DIR)"' $< -o $@ $(LDFLAGS) $(HARDENING_LDFLAGS) $(OPENSSL_LIBS)

bootstrap: bin/axyron-compute-bootstrap

PACKAGE_VERSION ?= 0.1.0
PACKAGE_ARCH ?= $(shell dpkg --print-architecture)
DEB_ROOT := build/deb-root
DEB_OUTPUT := build/axyron-compute-node-agent_$(PACKAGE_VERSION)_$(PACKAGE_ARCH).deb
override SYSTEM_INSTALL_DIR := /usr/lib/axyron-compute-node-agent

bin/axyron-compute-bootstrap-deb: native/linux-trusted-bootstrap.c bin/trusted-helper-digest.h FORCE
	$(CC) $(CFLAGS) $(HARDENING_CFLAGS) $(OPENSSL_CFLAGS) -Ibin -DAXYRON_COMPUTE_INSTALL_DIR='"$(SYSTEM_INSTALL_DIR)"' $< -o $@ $(LDFLAGS) $(HARDENING_LDFLAGS) $(OPENSSL_LIBS)

package-deb: bin/axyron-compute-bootstrap-deb bin/axyron-compute-start-gate
	command -v dpkg-deb >/dev/null 2>&1
	command -v md5sum >/dev/null 2>&1
	command -v find >/dev/null 2>&1
	command -v sort >/dev/null 2>&1
	command -v xargs >/dev/null 2>&1
	mkdir -p build
	rm -rf $(DEB_ROOT)
	install -D -m 0755 bin/axyron-compute-bootstrap-deb $(DEB_ROOT)$(SYSTEM_INSTALL_DIR)/axyron-compute-bootstrap
	install -D -m 0755 bin/axyron-compute-start-gate $(DEB_ROOT)$(SYSTEM_INSTALL_DIR)/axyron-compute-start-gate
	install -D -m 0644 package.json $(DEB_ROOT)$(SYSTEM_INSTALL_DIR)/package.json
	install -d -m 0755 $(DEB_ROOT)$(SYSTEM_INSTALL_DIR)/src
	install -m 0644 src/*.mjs $(DEB_ROOT)$(SYSTEM_INSTALL_DIR)/src/
	install -D -m 0755 packaging/debian/axyron-compute-node-agent $(DEB_ROOT)/usr/bin/axyron-compute-node-agent
	install -d -m 0755 $(DEB_ROOT)/DEBIAN
	sed -e 's/@VERSION@/$(PACKAGE_VERSION)/g' -e 's/@ARCH@/$(PACKAGE_ARCH)/g' packaging/debian/control.in > $(DEB_ROOT)/DEBIAN/control
	cd $(DEB_ROOT) && find usr -type f -print0 | sort -z | xargs -0 -r md5sum > DEBIAN/md5sums
	dpkg-deb --build --root-owner-group $(DEB_ROOT) $(DEB_OUTPUT)
	@echo "Built unsigned Debian package: $(DEB_OUTPUT)"
	@echo "Install only from an authenticated AXYRON apt repository after package signing and release verification."

clean:
	rm -f bin/axyron-compute-start-gate bin/axyron-compute-bootstrap bin/axyron-compute-bootstrap-deb bin/trusted-helper-digest.h
	rm -rf build/deb-root
