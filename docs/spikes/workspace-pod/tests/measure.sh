#!/bin/bash
# On the VM: sample `kubectl top` for the pod every 5 s while a command runs in the pod.
# usage: measure.sh <label> <seconds-if-idle | "load">
# The load builds ~/dashboard.tgz (`git archive -o dashboard.tgz HEAD dashboard`, copied into the pod's
# home) in /tmp, not on the PVC.
set -u
[ $# -eq 2 ] || { echo "usage: $0 <label> <seconds | load>" >&2; exit 2; }
K="sudo k3s kubectl -n ws-spike"
pod=$($K get pod -l app=pod -o name | head -1)
pod=${pod#pod/}
[ -n "$pod" ] || { echo "no pod with label app=pod in ws-spike" >&2; exit 1; }
samples="/tmp/top-$1.txt"; : > "$samples"
sample() { $K top pod "$pod" --no-headers 2>/dev/null | awk '{print $2, $3}' >> "$samples"; }
if [ "$2" = load ]; then
  $K exec "$pod" -c pod -- bash -lc 'export HTTPS_PROXY=http://egress-proxy.egress-proxy.svc.cluster.local:8888 HTTP_PROXY=$HTTPS_PROXY; cd /tmp && rm -rf dash && mkdir dash && tar xzf /home/dev/dashboard.tgz -C dash && cd dash/dashboard && start=$(date +%s) && npm ci --no-audit --no-fund --loglevel=error >/tmp/npm.log 2>&1; echo "npm ci exit $? in $(( $(date +%s)-start ))s"; start=$(date +%s); NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_SUPABASE_URL=http://localhost NEXT_PUBLIC_SUPABASE_ANON_KEY=x npx next build >/tmp/build.log 2>&1; echo "next build exit $? in $(( $(date +%s)-start ))s"' > "/tmp/load-$1.out" 2>&1 &
  job=$!
  while kill -0 $job 2>/dev/null; do sample; sleep 5; done
  cat "/tmp/load-$1.out"
else
  end=$(( $(date +%s) + $2 )); while [ $(date +%s) -lt $end ]; do sample; sleep 5; done
fi
echo "$1: $(wc -l < "$samples") samples; CPU(m) min/max, MEM(Mi) min/max:"
awk '{c=$1+0; m=$2+0; if(NR==1||c<cmin)cmin=c; if(c>cmax)cmax=c; if(NR==1||m<mmin)mmin=m; if(m>mmax)mmax=m} END{print "  cpu " cmin "m / " cmax "m   mem " mmin "Mi / " mmax "Mi"}' "$samples"
