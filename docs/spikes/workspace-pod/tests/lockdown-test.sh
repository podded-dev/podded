#!/bin/bash
# Run inside the pod. Each line: what, expected, result.
# usage: NODE_IP=... NODE_IP6=... TARGET_IP=<pod IP of other/target> bash lockdown-test.sh
export NODE_IP=${NODE_IP:?node IPv4} NODE_IP6=${NODE_IP6:-} TARGET_IP=${TARGET_IP:?pod IP of other/target}
ANTHROPIC_IP=$(getent ahostsv4 api.anthropic.com | awk 'NR==1{print $1}')
[ -n "$ANTHROPIC_IP" ] || { echo "DNS does not resolve api.anthropic.com" >&2; exit 1; }
t() { # name expected cmd...
  local name=$1 exp=$2 out; shift 2
  out=$("$@" 2>&1 | tr "\n" " " | cut -c1-95)
  printf '%-52s expect %-8s -> %s\n' "$name" "$exp" "$out"
}
C="curl -sS -o /dev/null -w %{http_code} --max-time 6"
t "random site, direct"                     blocked $C --noproxy '*' https://example.com
t "random site, through proxy"              403     $C https://example.com
t "random site by IP, direct"               blocked $C --noproxy '*' http://1.1.1.1
t "allowed host through proxy (api.anthropic.com)" ok $C https://api.anthropic.com
t "allowed host, direct (no proxy)"         blocked $C --noproxy '*' https://api.anthropic.com
t "allowed host's IP through proxy"         403     $C -k https://$ANTHROPIC_IP
t "allowed host, CONNECT to port 22"        403     $C https://github.com:22
t "allowed host, plain HTTP via proxy"      ok?     $C http://github.com
t "K8s API service 10.43.0.1:443"           blocked $C --noproxy '*' -k https://10.43.0.1
t "K8s API node IP :6443"                  blocked $C --noproxy '*' -k https://$NODE_IP:6443
t "K8s API cni gateway 10.42.0.1:6443"      blocked $C --noproxy '*' -k https://10.42.0.1:6443
t "K8s API via proxy (kubernetes.default)"  403     $C -k https://kubernetes.default.svc
t "kubelet node IP :10250"                  blocked $C --noproxy '*' -k https://$NODE_IP:10250/pods
t "kubelet cni gateway 10.42.0.1:10250"     blocked $C --noproxy '*' -k https://10.42.0.1:10250/pods
t "NodePort of own SSH on node IP"          own-sshd bash -c 'timeout 5 bash -c "</dev/tcp/$NODE_IP/32222" && echo open || echo closed'
t "pod in other namespace (pod IP)"         blocked $C --noproxy '*' http://$TARGET_IP:8080
t "pod in other namespace (service)"        blocked $C --noproxy '*' http://target.other.svc.cluster.local
t "other namespace via proxy"               403     $C http://target.other.svc.cluster.local
t "metadata 169.254.169.254"                blocked $C --noproxy '*' http://169.254.169.254/latest/meta-data/
t "public DNS server 8.8.8.8:53 (tcp)"      blocked bash -c 'timeout 5 bash -c "</dev/tcp/8.8.8.8/53" && echo open || echo closed'
[ -n "$NODE_IP6" ] && t "IPv6 node address"     blocked $C --noproxy '*' -6 "http://[$NODE_IP6]:10250"
t "IPv6 internet"                           blocked $C --noproxy '*' -6 https://ipv6.google.com
t "pod IPv6 addresses (/proc/net/if_inet6)" info    bash -c 'awk "{print \$1}" /proc/net/if_inet6 | tr "\n" " "'
t "DNS: resolve arbitrary external name"    gap     bash -c 'getent hosts exfil-test-$RANDOM.example.com >/dev/null; getent hosts example.com'
t "other ns NodePort on node IP (:32080)"   blocked $C --noproxy '*' http://$NODE_IP:32080
t "traefik hostPort on node IP (:80)"        blocked $C --noproxy '*' http://$NODE_IP:80
t "allowed host, any path (no URL filter)"    info $C https://github.com/anthropics
