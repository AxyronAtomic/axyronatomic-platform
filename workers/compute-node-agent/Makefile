CC ?= cc
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Werror
LDFLAGS ?=

# Keep mandatory hardening flags separate so environment-provided CFLAGS or
# LDFLAGS cannot silently replace the baseline protections.
HARDENING_CFLAGS := -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -fno-common
HARDENING_LDFLAGS := -Wl,-z,relro,-z,now -pie

# Set this to the final, fixed per-user or system installation directory when
# packaging. The launcher does not read an install path from argv or env.
AXYRON_COMPUTE_INSTALL_DIR ?= /usr/local/lib/axyron-compute-node-agent
OPENSSL_CFLAGS ?= $(shell pkg-config --cflags openssl)
OPENSSL_LIBS ?= $(shell pkg-config --libs openssl)

.PHONY: all clean bootstrap
all: bin/axyron-compute-start-gate

bin/axyron-compute-start-gate: native/linux-start-gate.c
	mkdir -p bin
	$(CC) $(CFLAGS) $(HARDENING_CFLAGS) $< -o $@ $(LDFLAGS) $(HARDENING_LDFLAGS)

bin/trusted-helper-digest.h: bin/axyron-compute-start-gate
	printf '%s\n' '#include <stddef.h>' '#include <openssl/crypto.h>' 'static const unsigned char axyron_trusted_helper_sha256[32] = {'$$(sha256sum $< | cut -c1-64 | sed 's/../0x&,/g')'};' > $@

bin/axyron-compute-bootstrap: native/linux-trusted-bootstrap.c bin/trusted-helper-digest.h
	$(CC) $(CFLAGS) $(HARDENING_CFLAGS) $(OPENSSL_CFLAGS) -Ibin -DAXYRON_COMPUTE_INSTALL_DIR='"$(AXYRON_COMPUTE_INSTALL_DIR)"' $< -o $@ $(LDFLAGS) $(HARDENING_LDFLAGS) $(OPENSSL_LIBS)

bootstrap: bin/axyron-compute-bootstrap

clean:
	rm -f bin/axyron-compute-start-gate bin/axyron-compute-bootstrap bin/trusted-helper-digest.h
