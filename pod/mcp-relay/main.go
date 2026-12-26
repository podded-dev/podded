// Command mcp-relay is Podded's MCP relay (ADR 19): the one MCP server, `podded`, of every pod. It gives
// each pod the tools of the MCP servers of its role, named after their server (linear__list_issues), and
// calls them with the token that pod's own developer gave (ADR 20), which never enters a pod. It listens
// on 8000 for the pods, reads its configuration from /etc/mcp-relay (see config.go), logs one line per
// call or refusal on stdout and anything else on stderr.
package main

import (
	"fmt"
	"net/http"
	"os"
	"time"
)

func main() {
	if len(os.Args) != 1 {
		fmt.Fprintln(os.Stderr, "usage: mcp-relay (no argument: its configuration is in /etc/mcp-relay)")
		os.Exit(2)
	}
	server := &http.Server{
		Addr:              ":8000",
		Handler:           &Relay{ConfigDir: "/etc/mcp-relay", Log: os.Stdout},
		ReadHeaderTimeout: 30 * time.Second,
		// No write timeout: a tool's answer streams for as long as the service takes.
		IdleTimeout: 5 * time.Minute,
	}
	fmt.Fprintln(os.Stderr, "mcp relay: listening on :8000")
	err := server.ListenAndServe()
	fmt.Fprintln(os.Stderr, "mcp relay:", err)
	os.Exit(1)
}
