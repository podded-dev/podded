# shellcheck shell=sh
# Login shells: /etc/profile resets PATH, so put back the language versions' shims (#356), the pod's
# tools and the developer's own bin.
PATH="/usr/local/lib/podded/shims:/opt/tools/bin:$HOME/.local/bin:$PATH:$HOME/.local/share/mise/shims"
export PATH
