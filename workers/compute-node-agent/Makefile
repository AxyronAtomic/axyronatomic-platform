CC ?= cc
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Werror
LDFLAGS ?=

# Keep mandatory hardening flags separate so environment-provided CFLAGS or
# LDFLAGS cannot silently replace the baseline protections.
HARDENING_CFLAGS := -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -fno-common
HARDENING_LDFLAGS := -Wl,-z,relro,-z,now -pie

.PHONY: all clean
all: bin/axyron-compute-start-gate

bin/axyron-compute-start-gate: native/linux-start-gate.c
	mkdir -p bin
	$(CC) $(CFLAGS) $(HARDENING_CFLAGS) $< -o $@ $(LDFLAGS) $(HARDENING_LDFLAGS)

clean:
	rm -f bin/axyron-compute-start-gate
