#define _GNU_SOURCE
#include <elf.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/memfd.h>
#include <linux/openat2.h>
#include <openssl/evp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <limits.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <unistd.h>

#ifndef MFD_EXEC
#define MFD_EXEC 0x0010U
#endif
#ifndef F_SEAL_EXEC
#define F_SEAL_EXEC 0x0020
#endif

#include "trusted-helper-digest.h"

#ifndef AXYRON_COMPUTE_INSTALL_DIR
#error "AXYRON_COMPUTE_INSTALL_DIR must be fixed at package build time"
#endif

#define HELPER_NAME "axyron-compute-start-gate"
#define MAX_HELPER_BYTES (16U * 1024U * 1024U)

static void fail(const char *reason) {
    dprintf(STDERR_FILENO, "axyron_compute_bootstrap: %s\n", reason);
}

static int root_owned_directory(int fd) {
    struct stat st;
    return fstat(fd, &st) == 0 && S_ISDIR(st.st_mode) && st.st_uid == 0
        && (st.st_mode & (S_IWGRP | S_IWOTH)) == 0;
}

/* Walk every absolute path component; no writable ancestor may replace it. */
static int open_root_owned_directory_path(const char *absolute_path) {
    if (!absolute_path || absolute_path[0] != '/') { errno = EINVAL; return -1; }
    char *path = strdup(absolute_path);
    if (!path) return -1;
    int current = open("/", O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (current < 0) { free(path); return -1; }
    if (!root_owned_directory(current)) {
        close(current); free(path); errno = EPERM; return -1;
    }

    int components = 0;
    char *save = NULL;
    for (char *part = strtok_r(path, "/", &save); part;
         part = strtok_r(NULL, "/", &save)) {
        if (strcmp(part, ".") == 0 || strcmp(part, "..") == 0) {
            close(current); free(path); errno = EINVAL; return -1;
        }
        struct open_how how = {
            .flags = O_PATH | O_DIRECTORY | O_CLOEXEC,
            .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS
        };
        int next = (int)syscall(SYS_openat2, current, part, &how, sizeof(how));
        if (next < 0) {
            int saved = errno;
            close(current); free(path); errno = saved; return -1;
        }
        if (!root_owned_directory(next)) {
            close(next); close(current); free(path); errno = EPERM; return -1;
        }
        close(current);
        current = next;
        components++;
    }
    free(path);
    if (components == 0) { close(current); errno = EINVAL; return -1; }
    return current;
}

static int open_install_dir(void) {
    return open_root_owned_directory_path(AXYRON_COMPUTE_INSTALL_DIR);
}

static int validate_host_identity_map(const char *map_path) {
    int fd = open(map_path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return -1;
    char buffer[256];
    ssize_t count;
    do {
        count = read(fd, buffer, sizeof(buffer) - 1);
    } while (count < 0 && errno == EINTR);
    close(fd);
    if (count <= 0 || (size_t)count >= sizeof(buffer) - 1) {
        errno = EINVAL;
        return -1;
    }
    buffer[count] = '\0';
    unsigned long long inside = 0, outside = 0, length = 0;
    if (sscanf(buffer, "%llu %llu %llu", &inside, &outside, &length) != 3
        || inside != 0 || outside != 0 || length < 1) {
        errno = EPERM;
        return -1;
    }
    return 0;
}

static int validate_host_user_namespace(void) {
    if (validate_host_identity_map("/proc/self/uid_map") != 0) return -1;
    if (validate_host_identity_map("/proc/self/gid_map") != 0) return -1;
    return 0;
}

static int validate_launcher_identity(void) {
    int self = open("/proc/self/exe", O_PATH | O_CLOEXEC);
    if (self < 0) return -1;
    struct stat st;
    int valid = fstat(self, &st) == 0 && S_ISREG(st.st_mode)
        && st.st_uid == 0 && st.st_nlink > 0
        && (st.st_mode & (S_IWGRP | S_IWOTH)) == 0
        && (st.st_mode & (S_IXUSR | S_IXGRP | S_IXOTH)) != 0;
    close(self);
    if (!valid) { errno = EPERM; return -1; }

    char executable_path[PATH_MAX];
    ssize_t length = readlink("/proc/self/exe", executable_path, sizeof(executable_path) - 1);
    if (length <= 0 || (size_t)length >= sizeof(executable_path) - 1) {
        errno = ENAMETOOLONG;
        return -1;
    }
    executable_path[length] = '\0';
    char *separator = strrchr(executable_path, '/');
    if (!separator) { errno = EINVAL; return -1; }
    if (separator == executable_path) separator[1] = '\0';
    else *separator = '\0';

    int parent = open_root_owned_directory_path(executable_path);
    if (parent < 0) return -1;
    close(parent);
    return 0;
}

static int open_helper(int dirfd) {
    struct open_how how = {
        .flags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK,
        .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS
    };
    return (int)syscall(SYS_openat2, dirfd, HELPER_NAME, &how, sizeof(how));
}

static int valid_owner_mode(const struct stat *st, int directory) {
    if (directory ? !S_ISDIR(st->st_mode) : !S_ISREG(st->st_mode)) return 0;
    if (st->st_uid != 0) return 0;
    if ((st->st_mode & (S_IWGRP | S_IWOTH)) != 0) return 0;
    if (!directory && (st->st_mode & (S_IXUSR | S_IXGRP | S_IXOTH)) == 0) return 0;
    return 1;
}

static int copy_hash_to_sealed_memfd(int source, const struct stat *initial, int *output) {
    int target = (int)syscall(SYS_memfd_create, "axyron-compute-helper",
                              MFD_CLOEXEC | MFD_ALLOW_SEALING | MFD_EXEC);
    if (target < 0) return -1;

    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    if (!ctx || EVP_DigestInit_ex(ctx, EVP_sha256(), NULL) != 1) {
        EVP_MD_CTX_free(ctx);
        close(target);
        errno = EIO;
        return -1;
    }

    unsigned char buffer[65536];
    off_t offset = 0;
    int ok = 1;
    while (offset < initial->st_size) {
        size_t wanted = (size_t)(initial->st_size - offset);
        if (wanted > sizeof(buffer)) wanted = sizeof(buffer);
        ssize_t count = pread(source, buffer, wanted, offset);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) { ok = 0; break; }

        if (EVP_DigestUpdate(ctx, buffer, (size_t)count) != 1) { ok = 0; break; }
        size_t written = 0;
        while (written < (size_t)count) {
            ssize_t n = write(target, buffer + written, (size_t)count - written);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) { ok = 0; break; }
            written += (size_t)n;
        }
        if (!ok) break;
        offset += count;
    }

    unsigned char digest[EVP_MAX_MD_SIZE];
    unsigned int digest_len = 0;
    if (ok && (offset != initial->st_size
        || EVP_DigestFinal_ex(ctx, digest, &digest_len) != 1
        || digest_len != 32
        || CRYPTO_memcmp(digest, axyron_trusted_helper_sha256, 32) != 0)) {
        ok = 0;
        errno = EKEYREJECTED;
    }
    EVP_MD_CTX_free(ctx);

    struct stat after;
    if (ok && (fstat(source, &after) != 0
        || after.st_dev != initial->st_dev || after.st_ino != initial->st_ino
        || after.st_size != initial->st_size || after.st_mtim.tv_sec != initial->st_mtim.tv_sec
        || after.st_mtim.tv_nsec != initial->st_mtim.tv_nsec
        || after.st_ctim.tv_sec != initial->st_ctim.tv_sec
        || after.st_ctim.tv_nsec != initial->st_ctim.tv_nsec)) {
        ok = 0;
        errno = ESTALE;
    }

    struct stat copied;
    if (ok && (fstat(target, &copied) != 0 || copied.st_size != initial->st_size)) {
        ok = 0;
        errno = EIO;
    }

    if (ok && fchmod(target, 0555) != 0) ok = 0;
    if (ok) {
        int seals = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL | F_SEAL_EXEC;
        if (fcntl(target, F_ADD_SEALS, seals) != 0) ok = 0;
    }
    if (!ok) {
        int saved = errno ? errno : EIO;
        close(target);
        errno = saved;
        return -1;
    }

    *output = target;
    return 0;
}

static int validate_native_elf(int fd) {
    unsigned char header[EI_NIDENT];
    if (pread(fd, header, sizeof(header), 0) != (ssize_t)sizeof(header)) return -1;
    if (memcmp(header, ELFMAG, SELFMAG) != 0 || header[EI_CLASS] != ELFCLASS64
        || header[EI_DATA] != ELFDATA2LSB || header[EI_VERSION] != EV_CURRENT
        || (header[EI_OSABI] != ELFOSABI_NONE && header[EI_OSABI] != ELFOSABI_LINUX)
        || header[EI_ABIVERSION] != 0) {
        errno = ENOEXEC;
        return -1;
    }

#if defined(__x86_64__)
    const uint16_t expected_machine = EM_X86_64;
#elif defined(__aarch64__)
    const uint16_t expected_machine = EM_AARCH64;
#else
#error "Unsupported bootstrap launcher architecture"
#endif

    Elf64_Ehdr elf;
    struct stat binary_info;
    if (fstat(fd, &binary_info) != 0
        || pread(fd, &elf, sizeof(elf), 0) != (ssize_t)sizeof(elf)
        || elf.e_ehsize != sizeof(Elf64_Ehdr)
        || elf.e_machine != expected_machine || elf.e_version != EV_CURRENT
        || (elf.e_type != ET_EXEC && elf.e_type != ET_DYN)
        || elf.e_phentsize != sizeof(Elf64_Phdr) || elf.e_phnum == 0
        || elf.e_phnum > 1024 || elf.e_phoff > (uint64_t)binary_info.st_size
        || elf.e_phnum > ((uint64_t)binary_info.st_size - elf.e_phoff) / sizeof(Elf64_Phdr)) {
        errno = ENOEXEC;
        return -1;
    }
    return 0;
}

int main(int argc, char **argv) {
    (void)argv;
    if (argc != 1) {
        fail("arguments_not_supported");
        return 64;
    }

    if (validate_host_user_namespace() != 0) {
        fail("unmapped_or_rootless_user_namespace_not_supported");
        return 68;
    }

    if (validate_launcher_identity() != 0) {
        fail("launcher_must_be_root_owned_and_not_group_or_world_writable");
        return 69;
    }

    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
        fail("no_new_privs_unavailable");
        return 70;
    }

    int dirfd = open_install_dir();
    if (dirfd < 0) {
        fail(errno == ENOSYS ? "openat2_required" : "install_directory_open_failed");
        return 71;
    }

    struct stat directory_info;
    if (fstat(dirfd, &directory_info) != 0 || !valid_owner_mode(&directory_info, 1)) {
        close(dirfd);
        fail("install_directory_owner_or_mode_invalid");
        return 72;
    }

    int source = open_helper(dirfd);
    close(dirfd);
    if (source < 0) {
        fail(errno == ENOSYS ? "openat2_required" : "helper_open_failed");
        return 73;
    }

    struct stat source_info;
    if (fstat(source, &source_info) != 0 || !valid_owner_mode(&source_info, 0)
        || source_info.st_size < 1 || source_info.st_size > MAX_HELPER_BYTES) {
        close(source);
        fail("helper_metadata_invalid");
        return 74;
    }

    int executable = -1;
    if (copy_hash_to_sealed_memfd(source, &source_info, &executable) != 0) {
        close(source);
        fail(errno == EKEYREJECTED ? "helper_digest_mismatch" : "helper_copy_or_seal_failed");
        return 75;
    }
    close(source);

    if (validate_native_elf(executable) != 0) {
        close(executable);
        fail("helper_must_be_native_elf_for_this_architecture");
        return 76;
    }

    umask(077);
    if (chdir("/") != 0) {
        close(executable);
        fail("controlled_working_directory_unavailable");
        return 77;
    }
    if (executable != 3) {
        if (dup3(executable, 3, O_CLOEXEC) < 0) {
            close(executable);
            fail("verified_descriptor_duplication_failed");
            return 77;
        }
        close(executable);
        executable = 3;
    }
#ifdef SYS_close_range
    if (syscall(SYS_close_range, 4U, UINT_MAX, 0U) != 0) {
        close(executable);
        fail("close_range_required_to_remove_inherited_descriptors");
        return 77;
    }
#else
    close(executable);
    fail("close_range_syscall_unavailable");
    return 77;
#endif
    char *const helper_argv[] = { (char *)HELPER_NAME, NULL };
    char *const helper_env[] = { (char *)"PATH=/usr/bin:/bin", (char *)"LANG=C", NULL };
    syscall(SYS_execveat, executable, "", helper_argv, helper_env, AT_EMPTY_PATH);

    int saved = errno;
    close(executable);
    errno = saved;
    fail("descriptor_bound_exec_failed");
    return 77;
}
