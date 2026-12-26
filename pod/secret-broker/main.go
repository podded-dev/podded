// Command secret-broker is Podded's secret broker (ADR 17): it swaps application secrets'
// placeholders for their values in the requests that routed pods send to bound hosts. It listens on
// 3129 for the egress proxy, reads its configuration from /etc/secret-broker (see config.go), logs
// one line per request on stdout and anything else on stderr. `secret-broker stats` prints the running
// broker's counts of each secret's use (stats.go).
package main

import (
	"fmt"
	"net"
	"os"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "stats" {
		if err := printStats(StatsAddress, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, "secret broker stats:", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) != 1 {
		fmt.Fprintln(os.Stderr, "usage: secret-broker (no argument: its configuration is in /etc/secret-broker)\n"+
			"       secret-broker stats (each secret's use by pod, as JSON, from the running broker)")
		os.Exit(2)
	}
	listener, err := net.Listen("tcp", ":3129")
	if err != nil {
		fmt.Fprintln(os.Stderr, "secret broker:", err)
		os.Exit(1)
	}
	stats, err := net.Listen("tcp", StatsAddress)
	if err != nil {
		fmt.Fprintln(os.Stderr, "secret broker:", err)
		os.Exit(1)
	}
	fmt.Fprintln(os.Stderr, "secret broker: listening on :3129")
	broker := &Broker{ConfigDir: "/etc/secret-broker", Log: os.Stdout}
	go func() {
		fmt.Fprintln(os.Stderr, "secret broker: stats:", broker.ServeStats(stats))
		os.Exit(1)
	}()
	err = broker.Serve(listener)
	fmt.Fprintln(os.Stderr, "secret broker:", err)
	os.Exit(1)
}
