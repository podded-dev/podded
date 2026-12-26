#!/bin/sh
# Start sshd as the developer user. The home directory is on the PVC, so the host key is generated
# once and survives a restart (the developer's known_hosts stays valid).
set -eu

state=/home/dev/.pod
mkdir -p "$state"
chmod 0755 /home/dev
chmod 0700 "$state"
if [ ! -f "$state/ssh_host_ed25519_key" ]; then
  ssh-keygen -q -t ed25519 -N '' -f "$state/ssh_host_ed25519_key"
fi
# fsGroup can make the volume group-writable (kubelet), and sshd then refuses its own host key.
chmod 0600 "$state/ssh_host_ed25519_key"

exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config.pod
