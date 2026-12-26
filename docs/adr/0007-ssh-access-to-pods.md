# 7. SSH access to a pod: one node port per pod, a host key made by the agent

Status: accepted (ticket #151, after spike #144)

## Context

The **developer key** is the only way into a pod (`CONTEXT.md`). The pod's sshd already takes only
the keys of the pod's settings, from a ConfigMap the agent writes: no password, no root, only the user
`dev` (`pod/base/sshd_config`). What was missing: a stable address on the developer's network, a host
key whose fingerprint does not change on restart, and a way for the developer to know both without
asking someone with access to the machine. The dashboard never connects to the machine (ADR 1), so
the agent has to report them.

## Decision

1. **One NodePort Service per pod**, as in the spike, with `externalTrafficPolicy: Local` so the pod
   sees the developer's address. Kubernetes picks the port when the Service is first applied and
   keeps it on every later apply, so the port is stable for the pod's life. The pod's NetworkPolicy
   lets SSH in from anywhere but the pod network.
   Not chosen: one SSH entry point that routes by user name (a jump host or `sshpiper`). It would
   give one port for every pod, but it is one more component that sees every session, and it would
   have to hold the developer keys of every pod. The port per pod is plain Kubernetes. Revisit if
   the node port range (30000-32767) or a firewall becomes the limit.
2. **The agent makes each pod's host key** (ed25519, with `ssh-keygen` on the machine) the first
   time it applies the pod, and keeps it in the Secret `pod-<id>-host-key`. It never makes it again
   while that Secret exists, and deletes it with the pod. The Deployment mounts it read-only at
   `/etc/pod-host-key`, and the entrypoint copies it to a file only `dev` can read, since the
   kubelet makes the mount group-readable (`fsGroup`) and sshd refuses such a key. So the
   fingerprint survives a restart, a new node or a new home volume, and the agent knows it without
   reading anything from the pod, which the developer controls. The key is in the developer's reach
   (sshd runs as them): it proves the pod to the developer, nothing more.
   Not chosen: a key made in the pod's home (the spike's way). The fingerprint would then only be
   known from inside the pod, and reading it means `kubectl exec` or the pod's logs.
3. **Contract 2 reports it per pod**: `ssh: {host, port, fingerprint}` or `null` (`contract/README.md`).
   `host` is the machine's address on its network (the default route's IPv4 address, as for the chat
   address in ADR 4), `port` the pod's node port, `fingerprint` the host key's SHA256 fingerprint as
   `ssh` prints it. Null until Kubernetes has given the port, or when the machine has no address
   others can reach.
4. **The dashboard keeps the latest pods** with the installation (`installations.pods`) and shows,
   for each one, `ssh -p <port> dev@<host>`, an `~/.ssh/config` entry for editors (VS Code
   Remote-SSH, Orca) and the fingerprint. As for the chat address, it keeps the SSH details only for
   a host of a local network, so a stolen agent key cannot send developers to another machine.

## Consequences

- The installer requires `ssh-keygen` in workspace mode (package `openssh-client`, present on Ubuntu
  server images). Without it, every pod fails with "The pod's SSH host key could not be made."
- Deleting the Secret by hand gives the pod a new host key at the next poll: developers then see a
  host key warning, and the dashboard shows the new fingerprint.
- A machine reached through another address than its default route's (NAT, a public IP, a DNS name)
  shows an address that developers cannot use. An override belongs with the domain work (#117).
- An editor that installs its server in the pod (VS Code Remote-SSH) downloads it from its own
  hosts: the role must allow them in its egress allowlist (ADR 6), or the editor fails after the SSH
  login.
- The pod list in the dashboard (#153) builds on `installations.pods`.
