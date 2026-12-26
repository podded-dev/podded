package main

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// The relay's configuration, written by the agent (agent/mcp_relay.py, ADRs 19 and 20) into two Secrets of
// the relay's namespace, each mounted under ConfigDir:
//
//	pods/pods.json        {"pods": {"<pod id>": {"token_sha256": "<hex>"}}}
//	servers/servers.json  {"servers": {"linear": {"url": "https://mcp.linear.app/mcp"}},
//	                       "pods": {"<pod id>": {"linear": {"token": "…",
//	                           "tools": {"default": "allow", "except": ["delete_issue"]}}}}}
//
// The pods are the settings' pods, each known by the sha256 of its own token. The servers are the MCP
// servers of the catalog a pod's role names: only their hosts are ever reached. Each pod has the servers
// of its role, each with the MCP token that pod's own developer gave, or with none while they gave none: the
// relay then says to connect it. A server is only ever called for a pod with that pod's developer's token.
// `tools` is the rule of the pod's role for that server's tools (ADR 21): each one allowed or blocked, the
// ones in `except` the opposite of `default`; without it every tool is allowed.
// (Two tokens meet here: the pod's own, which only names the pod to the relay, and its developer's MCP
// tokens, one per server, which the services know.) Both files are read
// again for every request, so a new pod, a deleted one or a replaced token applies as soon as Kubernetes
// updates the mount. With no servers file the relay knows no server.

type podEntry struct {
	TokenSHA256 string `json:"token_sha256"`
}

// serverEntry is a server as one pod reaches it: its address, the MCP token that pod's developer gave for
// it ("" while they gave none), and the rule of the pod's role for its tools (nil: every tool is allowed).
type serverEntry struct {
	URL   string
	Token string
	Rules *toolRules
}

// toolRules says which of a server's tools a role's pods may use (ADR 21): every tool when allowByDefault,
// none otherwise, but for the ones in except. A tool the server adds later follows the default.
type toolRules struct {
	allowByDefault bool
	except         map[string]bool
}

// allows says whether tool, under the server's own name for it, may be listed and called.
func (r *toolRules) allows(tool string) bool {
	if r == nil {
		return true
	}
	return r.allowByDefault != r.except[tool]
}

// podServer is what the servers file holds for one pod and server.
type podServer struct {
	token string // its developer's MCP token, "" for none
	rules *toolRules
}

type config struct {
	pods      map[string]podEntry
	addresses map[string]string               // server name -> its address
	servers   map[string]map[string]podServer // pod id -> server name -> its token and its role's rule
}

func sha256Hex(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func readStrict(path string, v any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(v); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

var (
	// A server's name prefixes its tools' (linear__list_issues): never an underscore, so the prefix is
	// always where a tool's name is cut (SERVER_NAME_PATTERN in agent/mcp_relay.py).
	serverNamePattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,22}$`)
	// A pod's id, as the settings name it (Contract 1).
	podIDPattern = regexp.MustCompile(`^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$`)
	// A token goes into a request header: printable, with no space (ADR 16).
	tokenPattern = regexp.MustCompile(`^[\x21-\x7e]+$`)
	// A tool's name as its server gives it, in a role's rule (Contract 1, `mcpTools`).
	toolNamePattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)
	// The egress hosts' rule (HOSTNAME_PATTERN in agent/sealed_secrets.py): never an IP address.
	hostPattern = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
)

// readConfig reads the pods and the servers from dir. A pods file that cannot be used is an error: the relay
// then knows no pod. A servers file that cannot be used leaves it no server, never no pod: a pod it refused
// would get a 401, which Claude Code takes for a server that wants a login.
func readConfig(dir string) (*config, error) {
	var pods struct {
		Pods map[string]podEntry `json:"pods"`
	}
	if err := readStrict(filepath.Join(dir, "pods", "pods.json"), &pods); err != nil {
		return nil, err
	}
	cfg := &config{pods: pods.Pods}
	if err := cfg.readServers(filepath.Join(dir, "servers", "servers.json")); err != nil {
		fmt.Fprintln(os.Stderr, "mcp relay: its servers are not used:", err)
		cfg.addresses, cfg.servers = nil, nil
	}
	return cfg, nil
}

// readServers reads the servers file, none when there is no file (no pod's role names an MCP server). A
// file that is not valid is not used, in part or at all.
func (c *config) readServers(path string) error {
	var file struct {
		Servers map[string]struct {
			URL string `json:"url"`
		} `json:"servers"`
		Pods map[string]map[string]struct {
			Token string `json:"token"`
			Tools *struct {
				Default string   `json:"default"`
				Except  []string `json:"except"`
			} `json:"tools"`
		} `json:"pods"`
	}
	if err := readStrict(path, &file); errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	c.addresses, c.servers = map[string]string{}, map[string]map[string]podServer{}
	for name, server := range file.Servers {
		if !serverNamePattern.MatchString(name) {
			return fmt.Errorf("%q is not a server's name", name)
		}
		if why := urlRefusal(server.URL); why != "" {
			return fmt.Errorf("the address of %s %s", name, why)
		}
		c.addresses[name] = server.URL
	}
	for pod, servers := range file.Pods {
		if !podIDPattern.MatchString(pod) {
			return fmt.Errorf("%q is not a pod's id", pod)
		}
		c.servers[pod] = map[string]podServer{}
		for name, entry := range servers {
			if _, known := c.addresses[name]; !known {
				return fmt.Errorf("the pod %s names the server %q, which has no address", pod, name)
			}
			if entry.Token != "" && (len(entry.Token) > 4096 || !tokenPattern.MatchString(entry.Token)) {
				return fmt.Errorf("the token of %s for %s is not 1 to 4096 printable characters without space", pod, name)
			}
			var rules *toolRules
			if entry.Tools != nil {
				// A rule that cannot be read is never taken for "every tool is allowed": the file is not used.
				if entry.Tools.Default != "allow" && entry.Tools.Default != "block" {
					return fmt.Errorf("the rule of %s for the tools of %s has no default, allow or block", pod, name)
				}
				rules = &toolRules{allowByDefault: entry.Tools.Default == "allow", except: map[string]bool{}}
				for _, tool := range entry.Tools.Except {
					if !toolNamePattern.MatchString(tool) {
						return fmt.Errorf("the rule of %s for the tools of %s names %q, which is not a tool's name", pod, name, tool)
					}
					rules.except[tool] = true
				}
			}
			c.servers[pod][name] = podServer{token: entry.Token, rules: rules}
		}
	}
	return nil
}

// serversOf gives the servers of pod's role, each with the MCP token of that pod's developer, never
// another pod's, and its role's rule for the server's tools.
func (c *config) serversOf(pod string) map[string]serverEntry {
	servers := map[string]serverEntry{}
	for name, entry := range c.servers[pod] {
		servers[name] = serverEntry{URL: c.addresses[name], Token: entry.token, Rules: entry.rules}
	}
	return servers
}

// urlRefusal says why address is not one the relay may reach, or "": HTTPS on its default port, to a
// hostname, with no credentials, query or fragment.
func urlRefusal(address string) string {
	u, err := url.Parse(address)
	switch {
	case err != nil:
		return "is not an address"
	case u.Scheme != "https":
		return "is not https://"
	case u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "":
		return "has credentials, a query or a fragment"
	case u.Port() != "":
		return "names a port: only 443 is reached"
	case !hostPattern.MatchString(u.Hostname()) || len(u.Hostname()) > 253:
		return "is not to a lowercase hostname"
	}
	return ""
}

// authenticate gives the pod whose token the Authorization header carries ("Bearer <token>"), or "".
func (c *config) authenticate(header string) string {
	scheme, token, _ := strings.Cut(header, " ")
	if !strings.EqualFold(scheme, "Bearer") || token == "" {
		return ""
	}
	digest := []byte(sha256Hex(strings.TrimSpace(token)))
	found := ""
	// Every pod is compared, in constant time: how long it takes says nothing of which one matched.
	for id, entry := range c.pods {
		if subtle.ConstantTimeCompare(digest, []byte(entry.TokenSHA256)) == 1 {
			found = id
		}
	}
	return found
}

// sortedNames gives the servers' names, sorted.
func sortedNames(servers map[string]serverEntry) []string {
	names := make([]string, 0, len(servers))
	for name := range servers {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}
