CC ?= cc
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Werror -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE
LDFLAGS ?= -Wl,-z,relro,-z,now -pie

.PHONY: all clean
all: bin/axyron-compute-start-gate

bin/axyron-compute-start-gate: native/linux-start-gate.c
	mkdir -p bin
	$(CC) $(CFLAGS) $< -o $@ $(LDFLAGS)

clean:
	rm -f bin/axyron-compute-start-gate
