package main

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// The broker's configuration, written by the agent (ADR 17 §2, §3, §7) into three Secrets of the
// broker's namespace, each mounted under ConfigDir:
//
//	pods/pods.json          {"pods": {"<pod id>": {"token_sha256": "<hex>", "secrets": ["STRIPE_KEY"]}}}
//	values/values.json      {"secrets": {"STRIPE_KEY": {"placeholder": "podded_placeholder_…",
//	                                                    "value": "…", "hosts": ["api.stripe.com"]}}}
//	authorities/<host>.crt  each bound host's authority (PEM), and <host>.key its private key
//
// The pods are the routed pods: the sha256 of each one's proxy token and the secrets its role holds.
// The values are the secrets the machine applied, each with the hosts it applies to (in both its
// sealed list and the settings). Both are read again for every tunnel and every request, so a
// replaced value or a removed secret applies as soon as Kubernetes updates the mount.

type podEntry struct {
	TokenSHA256 string   `json:"token_sha256"`
	Secrets     []string `json:"secrets"`
}

type secretEntry struct {
	Placeholder string   `json:"placeholder"`
	Value       string   `json:"value"`
	Hosts       []string `json:"hosts"`
}

type config struct {
	pods    map[string]podEntry
	secrets map[string]secretEntry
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

// readConfig reads the pods and the values from dir.
func readConfig(dir string) (*config, error) {
	var pods struct {
		Pods map[string]podEntry `json:"pods"`
	}
	var values struct {
		Secrets map[string]secretEntry `json:"secrets"`
	}
	if err := readStrict(filepath.Join(dir, "pods", "pods.json"), &pods); err != nil {
		return nil, err
	}
	if err := readStrict(filepath.Join(dir, "values", "values.json"), &values); err != nil {
		return nil, err
	}
	placeholders := map[string]bool{}
	for name, secret := range values.Secrets {
		// The environment variable's name (ADR 17 §6); it is logged as it is.
		if !namePattern.MatchString(name) {
			return nil, fmt.Errorf("%q is not a secret's name", name)
		}
		if placeholders[secret.Placeholder] {
			return nil, fmt.Errorf("the placeholder of %s is another secret's too", name)
		}
		placeholders[secret.Placeholder] = true
		// A value is printable with no space (ADR 16), so it can neither add a header line nor end one.
		if len(secret.Value) > 4096 || !valuePattern.MatchString(secret.Value) {
			return nil, fmt.Errorf("the value of %s is not 1 to 4096 printable characters without space", name)
		}
		if !placeholderPattern.MatchString(secret.Placeholder) {
			return nil, fmt.Errorf("the placeholder of %s is not podded_placeholder_ and 32 of a-z 2-7", name)
		}
		for _, host := range secret.Hosts {
			// Also the name of its authority's files.
			if len(host) > 253 || !hostPattern.MatchString(host) {
				return nil, fmt.Errorf("%s is bound to %q, which is not a lowercase hostname", name, host)
			}
		}
	}
	return &config{pods: pods.Pods, secrets: values.Secrets}, nil
}

var (
	namePattern        = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	valuePattern       = regexp.MustCompile(`^[\x21-\x7e]+$`)
	placeholderPattern = regexp.MustCompile(`^podded_placeholder_[a-z2-7]{32}$`)
	// The egress hosts' rule (HOSTNAME_PATTERN in agent/private_ai_agent.py): never an IP address.
	hostPattern = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
)

// config reads the configuration again. One that cannot be read or is not valid is not used, in
// part or at all: the broker then knows no pod, and decrypts nothing.
func (b *Broker) config() *config {
	cfg, err := readConfig(b.ConfigDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "secret broker: its configuration is not used:", err)
		return &config{}
	}
	return cfg
}

// authenticate checks a Proxy-Authorization header: Basic, with a routed pod's id and its token. It
// returns the pod's id when it is a routed pod, even when the token is wrong.
func (c *config) authenticate(header string) (pod string, ok bool) {
	scheme, encoded, _ := strings.Cut(header, " ")
	if !strings.EqualFold(scheme, "Basic") {
		return "", false
	}
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
	if err != nil {
		return "", false
	}
	id, token, _ := strings.Cut(string(decoded), ":")
	entry, known := c.pods[id]
	if !known {
		return "", false
	}
	return id, subtle.ConstantTimeCompare([]byte(sha256Hex(token)), []byte(entry.TokenSHA256)) == 1
}

// routes says whether host is bound to a secret the pod's role holds: the only hosts the broker
// decrypts for that pod.
func (c *config) routes(t tunnel) bool {
	for _, name := range c.pods[t.pod].Secrets {
		if c.binds(name, t.host) {
			return true
		}
	}
	return false
}

// binds says whether the secret was applied and applies to host.
func (c *config) binds(name, host string) bool {
	secret, ok := c.secrets[name]
	return ok && slices.Contains(secret.Hosts, host)
}

const placeholderPrefix = "podded_placeholder_"

// A refused placeholder: the secret it is of ("-" when none), and what the pod is told.
type refusal struct{ secret, text string }

// swap replaces, in every request header value, each placeholder by its value. Every occurrence of
// the prefix must be the whole placeholder of a secret that the pod's role holds and that applies to
// host; anything else refuses the whole request, and nothing is changed. Header names are not looked
// at. It returns the names of the secrets swapped in.
func (c *config) swap(header http.Header, t tunnel) ([]string, *refusal) {
	names, refused := c.placeholdersIn(header, t)
	if refused != nil {
		return nil, refused
	}
	for _, values := range header {
		for i := range values {
			for _, name := range names {
				values[i] = strings.ReplaceAll(values[i], c.secrets[name].Placeholder, c.secrets[name].Value)
			}
		}
	}
	return names, nil
}

func (c *config) placeholdersIn(header http.Header, t tunnel) ([]string, *refusal) {
	byPlaceholder := map[string]string{}
	for name, secret := range c.secrets {
		byPlaceholder[secret.Placeholder] = name
	}
	var names []string
	for _, values := range header {
		for _, value := range values {
			for rest := value; ; {
				start := strings.Index(rest, placeholderPrefix)
				if start < 0 {
					break
				}
				// The occurrence runs to the end of the word, so that a truncated or lengthened
				// placeholder is never taken for another.
				end := start + len(placeholderPrefix)
				for end < len(rest) && isWordByte(rest[end]) {
					end++
				}
				found := rest[start:end]
				rest = rest[end:]
				name, known := byPlaceholder[found]
				switch {
				case !known:
					return nil, &refusal{"-", "a header holds something that starts like a placeholder but is not the " +
						"whole placeholder of an application secret this machine has. Send the variable's value as it is."}
				case !slices.Contains(c.pods[t.pod].Secrets, name):
					return nil, &refusal{name, fmt.Sprintf("this pod's role does not hold %s, so its placeholder is "+
						"never swapped in a request to %s. Ask an admin to give the secret to this pod's role.",
						name, t.host)}
				case !c.binds(name, t.host):
					return nil, &refusal{name, fmt.Sprintf("%s is not bound to %s: its value is only sent to its "+
						"bound hosts. Ask an admin to bind it to this host.", name, t.host)}
				}
				if !slices.Contains(names, name) {
					names = append(names, name)
				}
			}
		}
	}
	slices.Sort(names)
	return names, nil
}

func isWordByte(b byte) bool {
	return 'a' <= b && b <= 'z' || 'A' <= b && b <= 'Z' || '0' <= b && b <= '9' || b == '_'
}
