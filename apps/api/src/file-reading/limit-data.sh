# ADR-0025 §8: how the API starts the reading child on Linux (run-child.ts). It runs this file as
#   /bin/sh limit-data.sh <kilobytes> <node> <node arguments...>
# and never through `sh -c`: the commands are only the three lines below, and every value reaches them as a positional
# parameter, so none of them can become shell code.
#
# 1. Set the kernel limit on the private memory the child may commit (RLIMIT_DATA, in kilobytes), so that one large
#    allocation fails inside the child instead of filling the container. If it cannot be set, exit 78
#    (EXIT_OWN_FAILURE in child-host.ts): POII's own failure, so no file is read without the limit.
# 2. Become Node through `env -i`, which empties the environment: the API starts this shell with none, but a shell
#    exports variables of its own (PWD, SHLVL), and the child must start with no environment at all.
ulimit -d "$1" || exit 78
shift
exec /usr/bin/env -i "$@"
