#define _GNU_SOURCE
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

/*
 * Minimal Linux start-gate primitive.
 *
 * It creates one inert child and stops it before any workload code can run.
 * This helper deliberately has NO release command and NO exec path. The only
 * accepted controller input is "A" (abort); EOF and every other input abort.
 * It is groundwork for cgroup attachment, not a workload executor/sandbox.
 */

static int reap_child(pid_t child) {
    if (kill(child, SIGKILL) < 0 && errno != ESRCH) {
        perror("kill(SIGKILL)");
        return 1;
    }
    int status = 0;
    while (waitpid(child, &status, 0) < 0) {
        if (errno == EINTR) continue;
        if (errno == ECHILD) return 0;
        perror("waitpid");
        return 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    (void)argv;
    if (argc != 1) {
        fputs("usage: axyron-compute-start-gate\n", stderr);
        return 64;
    }

    pid_t expected_parent = getpid();
    pid_t child = fork();
    if (child < 0) {
        perror("fork");
        return 70;
    }

    if (child == 0) {
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) < 0) _exit(120);
        /* Compare with the parent's pre-fork PID to close the PDEATHSIG race. */
        if (getppid() != expected_parent) _exit(121);
        if (raise(SIGSTOP) != 0) _exit(122);
        /* A stray SIGCONT must never turn this inert child into a workload. */
        _exit(123);
    }

    int status = 0;
    pid_t waited;
    do {
        waited = waitpid(child, &status, WUNTRACED);
    } while (waited < 0 && errno == EINTR);

    if (waited != child || !WIFSTOPPED(status) || WSTOPSIG(status) != SIGSTOP) {
        (void)reap_child(child);
        fputs("start_gate_child_not_stopped\n", stderr);
        return 71;
    }

    if (printf("{\"state\":\"stopped\",\"pid\":%ld,\"parentPid\":%ld,\"releaseSupported\":false}\n",
               (long)child, (long)getpid()) < 0 || fflush(stdout) != 0) {
        (void)reap_child(child);
        return 74;
    }

    unsigned char command = 0;
    ssize_t bytes_read;
    do {
        bytes_read = read(STDIN_FILENO, &command, sizeof(command));
    } while (bytes_read < 0 && errno == EINTR);

    /*
     * Only the single-byte abort protocol or EOF is accepted. Any read error
     * also takes the abort path; no input can release or execute the child.
     */
    int result = reap_child(child);
    if (result != 0) return 75;
    puts("{\"state\":\"aborted\",\"released\":false}");
    return 0;
}
