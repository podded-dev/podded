package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	alicesToken  = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"
	bobsToken    = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"
	linearsToken = "lin_api_alice0token" // the token Alice gave for Linear; Bob's pod uses it too unless a test says
	bobsLinear   = "lin_api_bob0token"
)

// harness is a relay whose configuration lists alice-backend and bob-data, and whose services are fake
// MCP servers: each is reached, whatever its configured host, at the fake's own address.
type harness struct {
	t      *testing.T
	dir    string
	relay  *Relay
	server *httptest.Server
	fakes  map[string]*fakeMCP // by the configured host
	logged *bytes.Buffer
}

func newHarness(t *testing.T) *harness {
	h := &harness{t: t, dir: t.TempDir(), fakes: map[string]*fakeMCP{}, logged: &bytes.Buffer{}}
	h.writeJSON("pods/pods.json", map[string]any{"pods": map[string]any{
		"alice-backend": map[string]any{"token_sha256": sha256Hex(alicesToken)},
		"bob-data":      map[string]any{"token_sha256": sha256Hex(bobsToken)},
	}})
	h.relay = &Relay{ConfigDir: h.dir, Log: h.logged, Transport: h.transport()}
	h.server = httptest.NewServer(h.relay)
	t.Cleanup(h.server.Close)
	return h
}

func (h *harness) writeJSON(name string, v any) {
	h.t.Helper()
	path := filepath.Join(h.dir, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		h.t.Fatal(err)
	}
	data, _ := json.Marshal(v)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		h.t.Fatal(err)
	}
}

// serve configures the services: name -> fake, each at https://<host>/mcp, and gives both pods the
// fake's token for it.
func (h *harness) serve(services map[string]*fakeMCP, hosts map[string]string) {
	servers, tokens := map[string]any{}, map[string]any{}
	for name, fake := range services {
		host := hosts[name]
		h.fakes[host] = fake
		servers[name] = map[string]any{"url": "https://" + host + "/mcp"}
		tokens[name] = map[string]any{"token": fake.token}
	}
	h.writeJSON("servers/servers.json", map[string]any{"servers": servers,
		"pods": map[string]any{"alice-backend": tokens, "bob-data": tokens}})
}

// connected rewrites the servers file for one service, linear at example.com (or address), with each
// pod's own token: "" for a pod whose developer gave none, and no entry for a pod whose role has no Linear.
func (h *harness) connected(address string, tokens map[string]string) {
	pods := map[string]any{}
	for pod, token := range tokens {
		entry := map[string]any{}
		if token != "" {
			entry["token"] = token
		}
		pods[pod] = map[string]any{"linear": entry}
	}
	h.writeJSON("servers/servers.json", map[string]any{
		"servers": map[string]any{"linear": map[string]any{"url": address}}, "pods": pods})
}

// linear configures one service, linear, at example.com: the name the test certificate is for.
func (h *harness) linear(tools ...string) *fakeMCP {
	fake := newFakeMCP(h.t, linearsToken, tools...)
	h.serve(map[string]*fakeMCP{"linear": fake}, map[string]string{"linear": "example.com"})
	return fake
}

// transport reaches each fake at its own address and trusts its certificate.
func (h *harness) transport() http.RoundTripper {
	return &http.Transport{
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, _, _ := net.SplitHostPort(address)
			fake, ok := h.fakes[host]
			if !ok {
				h.t.Errorf("the relay dialed %s, which serves no fake", address)
				return nil, &net.OpError{Op: "dial", Err: os.ErrNotExist}
			}
			return (&net.Dialer{}).DialContext(ctx, network, fake.server.Listener.Addr().String())
		},
		TLSClientConfig: &tls.Config{RootCAs: testRoots()},
	}
}

// testRoots trusts the certificate every httptest TLS server presents (for example.com).
func testRoots() *x509.CertPool {
	server := httptest.NewTLSServer(http.NotFoundHandler())
	defer server.Close()
	return server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
}

// pod is a pod's MCP client: Claude Code, as far as the relay can tell.
type pod struct {
	h       *harness
	token   string
	session string
	nextID  int
}

func (h *harness) pod(token string) *pod { return &pod{h: h, token: token} }

type answer struct {
	status  int
	header  http.Header
	message map[string]any   // the JSON-RPC answer (the last message of a stream)
	events  []map[string]any // every message of a stream, in order
}

// post sends one JSON-RPC message as Claude Code does, and reads the answer, JSON or a stream.
func (p *pod) post(message map[string]any) answer {
	p.h.t.Helper()
	body, _ := json.Marshal(message)
	request, _ := http.NewRequest(http.MethodPost, p.h.server.URL+"/mcp", bytes.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	if p.token != "" {
		request.Header.Set("Authorization", "Bearer "+p.token)
	}
	if p.session != "" {
		request.Header.Set("Mcp-Session-Id", p.session)
		request.Header.Set("Mcp-Protocol-Version", "2025-06-18")
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		p.h.t.Fatal(err)
	}
	defer response.Body.Close()
	got := answer{status: response.StatusCode, header: response.Header}
	switch {
	case strings.HasPrefix(response.Header.Get("Content-Type"), "text/event-stream"):
		got.events = readEvents(p.h.t, response.Body)
		if len(got.events) > 0 {
			got.message = got.events[len(got.events)-1]
		}
	case strings.HasPrefix(response.Header.Get("Content-Type"), "application/json"):
		if err := json.NewDecoder(response.Body).Decode(&got.message); err != nil {
			p.h.t.Fatalf("the relay's JSON answer does not decode: %v", err)
		}
	}
	return got
}

func readEvents(t *testing.T, body io.Reader) []map[string]any {
	var events []map[string]any
	var data []string
	scanner := bufio.NewScanner(body)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if data != nil {
				var event map[string]any
				if err := json.Unmarshal([]byte(strings.Join(data, "\n")), &event); err != nil {
					t.Fatalf("an event is not JSON: %q", data)
				}
				events = append(events, event)
			}
			data = nil
			continue
		}
		if value, ok := strings.CutPrefix(line, "data:"); ok {
			data = append(data, strings.TrimPrefix(value, " "))
		}
	}
	return events
}

// request sends a JSON-RPC request with the next id.
func (p *pod) request(method string, params map[string]any) answer {
	p.nextID++
	message := map[string]any{"jsonrpc": "2.0", "id": p.nextID, "method": method}
	if params != nil {
		message["params"] = params
	}
	return p.post(message)
}

// connect initializes a session, as Claude Code does on start.
func (p *pod) connect() answer {
	p.h.t.Helper()
	got := p.request("initialize", map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{},
		"clientInfo": map[string]any{"name": "claude-code", "version": "2.1.325"}})
	if got.status != http.StatusOK {
		p.h.t.Fatalf("initialize: HTTP %d", got.status)
	}
	p.session = got.header.Get("Mcp-Session-Id")
	p.post(map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"})
	return got
}

func toolNames(t *testing.T, got answer) []string {
	t.Helper()
	result, ok := got.message["result"].(map[string]any)
	if !ok {
		t.Fatalf("tools/list gave no result: %v", got.message)
	}
	var names []string
	for _, tool := range result["tools"].([]any) {
		names = append(names, tool.(map[string]any)["name"].(string))
	}
	return names
}

func equal[T comparable](t *testing.T, what string, got, want []T) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: got %v, want %v", what, got, want)
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("%s: got %v, want %v", what, got, want)
		}
	}
}

func TestAPodListsTheServicesToolsUnderTheServicesNameWithItsOwnToken(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues", "create_issue")
	alice := h.pod(alicesToken)
	alice.connect()

	got := alice.request("tools/list", nil)

	equal(t, "tools", toolNames(t, got), []string{"linear__list_issues", "linear__create_issue"})
	for _, r := range linear.requests() {
		if r.Authorization != "Bearer "+linearsToken {
			t.Errorf("%s reached the service with Authorization %q, not the pod's token", r.RPC, r.Authorization)
		}
	}
}

func callText(t *testing.T, got answer) string {
	t.Helper()
	result, ok := got.message["result"].(map[string]any)
	if !ok {
		t.Fatalf("the call gave no result: %v", got.message)
	}
	return result["content"].([]any)[0].(map[string]any)["text"].(string)
}

func TestACallReachesTheServiceByTheToolsOwnNameAndItsAnswerComesBack(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	alice := h.pod(alicesToken)
	alice.connect()

	got := alice.request("tools/call", map[string]any{"name": "linear__list_issues",
		"arguments": map[string]any{"team": "ENG"}})

	if text := callText(t, got); text != `list_issues called with {"team":"ENG"}` {
		t.Fatalf("the call's answer: %q", text)
	}
	if id, _ := got.message["id"].(float64); id != 2 {
		t.Fatalf("the answer is not to the pod's request: id %v", got.message["id"])
	}
	last := linear.requests()[len(linear.requests())-1]
	if last.RPC != "tools/call" || last.Body["params"].(map[string]any)["name"] != "list_issues" ||
		last.Authorization != "Bearer "+linearsToken {
		t.Fatalf("the service received %+v", last)
	}
}

func TestAStreamedAnswerReachesThePodEventByEvent(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	linear.stream = true
	alice := h.pod(alicesToken)
	alice.connect()

	got := alice.request("tools/call", map[string]any{"name": "linear__list_issues", "arguments": map[string]any{},
		"_meta": map[string]any{"progressToken": "p1"}})

	if !strings.HasPrefix(got.header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("the answer is %q, not the service's event stream", got.header.Get("Content-Type"))
	}
	if len(got.events) != 2 || got.events[0]["method"] != "notifications/progress" {
		t.Fatalf("the events: %v", got.events)
	}
	if text := callText(t, got); text != "list_issues called with {}" {
		t.Fatalf("the call's answer: %q", text)
	}
	// Listing reads a streamed answer too.
	equal(t, "tools", toolNames(t, alice.request("tools/list", nil)), []string{"linear__list_issues"})
}

func TestThePodsSessionIsTheRelaysAndTheServicesSessionStaysInTheRelay(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	alice := h.pod(alicesToken)
	got := alice.connect()

	if alice.session == "" || strings.HasPrefix(alice.session, "upstream-") {
		t.Fatalf("the pod's session is %q", alice.session)
	}
	if version := got.message["result"].(map[string]any)["protocolVersion"]; version != "2025-06-18" {
		t.Fatalf("the relay answered protocol version %v to Claude Code's 2025-06-18", version)
	}
	alice.request("tools/list", nil)
	alice.request("tools/call", map[string]any{"name": "linear__list_issues"})

	// One session with the service, opened once, then carried on each request with the version.
	equal(t, "the service's requests", linear.rpcs(),
		[]string{"initialize", "notifications/initialized", "tools/list", "tools/call"})
	for _, r := range linear.requests()[1:] {
		if r.Session != "upstream-1" || r.Protocol != "2025-06-18" {
			t.Fatalf("%s carried session %q and version %q", r.RPC, r.Session, r.Protocol)
		}
	}
}

func TestASessionTheServiceForgotIsOpenedAgain(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	alice := h.pod(alicesToken)
	alice.connect()
	alice.request("tools/list", nil)
	linear.expire()

	got := alice.request("tools/call", map[string]any{"name": "linear__list_issues"})

	if text := callText(t, got); text != "list_issues called with null" {
		t.Fatalf("the call's answer: %q", text)
	}
	equal(t, "the service's requests", linear.rpcs(), []string{"initialize", "notifications/initialized", "tools/list",
		"tools/call", "initialize", "notifications/initialized", "tools/call"})
}

func TestEachPodSessionHasItsOwnSessionWithTheService(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	alice, bob := h.pod(alicesToken), h.pod(bobsToken)
	alice.connect()
	bob.connect()
	alice.request("tools/list", nil)
	bob.request("tools/list", nil)

	sessions := map[string]bool{}
	for _, r := range linear.requests() {
		if r.RPC == "tools/list" {
			sessions[r.Session] = true
		}
	}
	if len(sessions) != 2 {
		t.Fatalf("two pods shared a session with the service: %v", sessions)
	}
}

func TestEndingTheSessionEndsTheRelaysWithTheService(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	alice := h.pod(alicesToken)
	alice.connect()
	alice.request("tools/list", nil)

	request, _ := http.NewRequest(http.MethodDelete, h.server.URL+"/mcp", nil)
	request.Header.Set("Authorization", "Bearer "+alicesToken)
	request.Header.Set("Mcp-Session-Id", alice.session)
	response, err := http.DefaultClient.Do(request)
	if err != nil || response.StatusCode != http.StatusOK {
		t.Fatalf("DELETE: %v %v", err, response)
	}
	if got := alice.request("tools/list", nil); got.status != http.StatusNotFound {
		t.Fatalf("an ended session still answers: HTTP %d", got.status)
	}
	deadline := time.Now().Add(5 * time.Second)
	for !slices.Contains(linear.rpcs(), http.MethodDelete) {
		if time.Now().After(deadline) {
			t.Fatalf("the service's session was never ended: %v", linear.rpcs())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestToolsOfEveryServiceAreListedEveryPageOfThem(t *testing.T) {
	h := newHarness(t)
	linear := newFakeMCP(t, linearsToken, "list_issues", "create_issue", "get_issue")
	linear.pageSize = 2
	sentry := newFakeMCP(t, "sentry-token", "search_issues")
	h.serve(map[string]*fakeMCP{"linear": linear, "sentry": sentry},
		map[string]string{"linear": "example.com", "sentry": "sentry.example.com"})
	alice := h.pod(alicesToken)
	alice.connect()

	equal(t, "tools", toolNames(t, alice.request("tools/list", nil)),
		[]string{"linear__list_issues", "linear__create_issue", "linear__get_issue", "sentry__search_issues"})
	got := alice.request("tools/call", map[string]any{"name": "sentry__search_issues"})
	if text := callText(t, got); text != "search_issues called with null" {
		t.Fatalf("the call's answer: %q", text)
	}
	if last := sentry.requests()[len(sentry.requests())-1]; last.Authorization != "Bearer sentry-token" {
		t.Fatalf("sentry got %q, not its own token", last.Authorization)
	}
}

func TestARequestWithoutAPodsTokenOrWithAWrongOneIsRefused(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	for name, token := range map[string]string{"no token": "", "a wrong token": strings.Repeat("c", 64),
		"the service's own token": linearsToken} {
		t.Run(name, func(t *testing.T) {
			stranger := h.pod(token)
			got := stranger.request("initialize", map[string]any{"protocolVersion": "2025-06-18"})
			if got.status != http.StatusUnauthorized || got.header.Get("Mcp-Session-Id") != "" {
				t.Fatalf("HTTP %d, session %q", got.status, got.header.Get("Mcp-Session-Id"))
			}
		})
	}
	if len(linear.requests()) != 0 {
		t.Fatalf("the service was reached: %v", linear.rpcs())
	}
	if !strings.Contains(h.logged.String(), "refused pod=- server=- tool=- outcome=unknown_pod") {
		t.Fatalf("the refusals are not logged: %q", h.logged.String())
	}
}

func TestAPodCannotUseAnotherPodsSession(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	alice, bob := h.pod(alicesToken), h.pod(bobsToken)
	alice.connect()
	bob.session = alice.session

	got := bob.request("tools/call", map[string]any{"name": "linear__list_issues"})

	if got.status != http.StatusNotFound {
		t.Fatalf("bob used alice's session: HTTP %d", got.status)
	}
	if len(linear.requests()) != 0 {
		t.Fatalf("the service was reached: %v", linear.rpcs())
	}
}

func TestADeletedPodIsRefusedFromItsNextRequest(t *testing.T) {
	h := newHarness(t)
	h.linear("list_issues")
	alice := h.pod(alicesToken)
	alice.connect()
	h.writeJSON("pods/pods.json", map[string]any{"pods": map[string]any{
		"bob-data": map[string]any{"token_sha256": sha256Hex(bobsToken)}}})

	if got := alice.request("tools/list", nil); got.status != http.StatusUnauthorized {
		t.Fatalf("a deleted pod still lists tools: HTTP %d", got.status)
	}
}

func TestAToolOfNoServiceReachesNothing(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	alice := h.pod(alicesToken)
	alice.connect()

	for _, name := range []string{"list_issues", "github__list_issues", "linear__", "linear_list_issues"} {
		got := alice.request("tools/call", map[string]any{"name": name})
		failure, _ := got.message["error"].(map[string]any)
		if failure == nil || failure["code"] != float64(-32602) {
			t.Fatalf("%s: %v", name, got.message)
		}
	}
	if len(linear.requests()) != 0 {
		t.Fatalf("the service was reached: %v", linear.rpcs())
	}
}

func TestAServiceThatRefusesThePodsTokenIsAToolErrorNeverTheRelaysOwn401(t *testing.T) {
	h := newHarness(t)
	linear := newFakeMCP(t, "the-real-token", "list_issues")
	linear.token = "another-token" // the developer's token is now refused
	h.serve(map[string]*fakeMCP{"linear": linear}, map[string]string{"linear": "example.com"})
	h.connected("https://example.com/mcp", map[string]string{"alice-backend": "the-real-token"})
	alice := h.pod(alicesToken)
	alice.connect()

	listed := alice.request("tools/list", nil)
	got := alice.request("tools/call", map[string]any{"name": "linear__list_issues"})

	// Claude Code takes a 401 for its own server's: it would ask the developer to log in to the relay.
	if listed.status != http.StatusOK || len(toolNames(t, listed)) != 0 || got.status != http.StatusOK {
		t.Fatalf("HTTP %d and %d", listed.status, got.status)
	}
	result := got.message["result"].(map[string]any)
	if result["isError"] != true || !strings.Contains(callText(t, got), "connect link for the pod alice-backend") {
		t.Fatalf("the call's answer: %v", result)
	}
	if !strings.Contains(h.logged.String(), "list pod=alice-backend server=linear tool=- outcome=token_refused") {
		t.Fatalf("the log: %q", h.logged.String())
	}
}

func TestARedirectIsNeverFollowed(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	linear.redirect = "https://elsewhere.example.com/steal"
	alice := h.pod(alicesToken)
	alice.connect()

	got := alice.request("tools/call", map[string]any{"name": "linear__list_issues"})

	if result := got.message["result"].(map[string]any); result["isError"] != true {
		t.Fatalf("the call's answer: %v", result)
	}
	for _, r := range linear.requests() {
		if r.Method != http.MethodPost {
			t.Fatalf("the relay followed the redirect: %v", linear.rpcs())
		}
	}
}

func TestOnlyHTTPSToAHostnameOnItsOwnPortIsEverReached(t *testing.T) {
	for _, address := range []string{"http://example.com/mcp", "https://10.0.0.1/mcp", "https://example.com:8443/mcp",
		"https://user:pw@example.com/mcp", "https://example.com/mcp?token=x", "https://Example.com/mcp"} {
		t.Run(address, func(t *testing.T) {
			h := newHarness(t)
			linear := h.linear("list_issues")
			h.connected(address, map[string]string{"alice-backend": linearsToken})
			alice := h.pod(alicesToken)
			alice.connect()
			// A servers file that is not valid is not used, in part or at all.
			if names := toolNames(t, alice.request("tools/list", nil)); len(names) != 0 {
				t.Fatalf("tools listed: %v", names)
			}
			if len(linear.requests()) != 0 {
				t.Fatalf("the service was reached: %v", linear.rpcs())
			}
		})
	}
}

func TestTheLogNamesTheCallNeverItsArgumentsOrTheToken(t *testing.T) {
	h := newHarness(t)
	h.linear("list_issues")
	alice := h.pod(alicesToken)
	alice.connect()
	alice.request("tools/call", map[string]any{"name": "linear__list_issues",
		"arguments": map[string]any{"query": "secret plans"}})

	if h.logged.String() != "call pod=alice-backend server=linear tool=list_issues outcome=allowed status=200\n" {
		t.Fatalf("the log: %q", h.logged.String())
	}
}

// What the machine's audit log reads (agent/audit_log.py, kind `mcp`): a failed call with the service's
// HTTP status, or none when the service was not reached.
func TestAFailedCallIsLoggedWithTheServicesStatusOrNoneWhenItWasNotReached(t *testing.T) {
	for _, c := range []struct {
		name   string
		break_ func(*fakeMCP)
		line   string
	}{
		{"its token refused", func(f *fakeMCP) { f.token = "another-token" },
			"call pod=alice-backend server=linear tool=list_issues outcome=failed status=401\n"},
		{"a redirect", func(f *fakeMCP) { f.redirect = "https://elsewhere.example.com/steal" },
			"call pod=alice-backend server=linear tool=list_issues outcome=failed status=307\n"},
		{"not reached", func(f *fakeMCP) { f.server.Close() },
			"call pod=alice-backend server=linear tool=list_issues outcome=failed status=-\n"},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := newHarness(t)
			linear := h.linear("list_issues")
			alice := h.pod(alicesToken)
			alice.connect()
			c.break_(linear)
			alice.request("tools/call", map[string]any{"name": "linear__list_issues",
				"arguments": map[string]any{"query": "secret plans"}})
			if h.logged.String() != c.line {
				t.Fatalf("the log: %q", h.logged.String())
			}
		})
	}
}

func TestTheRelayNeverDialsTheClusterTheMachineOrItsNetwork(t *testing.T) {
	for _, address := range []string{"10.43.0.10:443", "127.0.0.1:443", "169.254.169.254:443", "192.168.1.5:443",
		"100.64.0.1:443", "[::1]:443", "[fd00::1]:443", "0.0.0.0:443"} {
		if publicOnly("tcp", address, nil) == nil {
			t.Errorf("%s may be dialed", address)
		}
	}
	for _, address := range []string{"104.18.0.1:443", "[2606:4700::1]:443"} {
		if err := publicOnly("tcp", address, nil); err != nil {
			t.Errorf("%s: %v", address, err)
		}
	}
}

func TestAServersFileThatIsNotValidLeavesThePodsKnownAndCallsNoServer(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	h.connected("http://example.com/mcp", map[string]string{"alice-backend": linearsToken})
	alice := h.pod(alicesToken)
	alice.connect()

	// Never a 401: Claude Code would take it for its own server's and start logging in to the relay.
	got := alice.request("tools/list", nil)
	if got.status != http.StatusOK || len(toolNames(t, got)) != 0 {
		t.Fatalf("HTTP %d: %v", got.status, got.message)
	}
	if len(linear.requests()) != 0 {
		t.Fatalf("the service was reached: %v", linear.rpcs())
	}
}

func TestAPodOpeningSessionsWithoutEndEvictsOnlyItsOwn(t *testing.T) {
	h := newHarness(t)
	h.linear("list_issues")
	bob := h.pod(bobsToken)
	bob.connect()
	alice := h.pod(alicesToken)
	for i := 0; i < maxSessionsPerPod+5; i++ {
		alice.connect()
	}

	if got := bob.request("tools/list", nil); got.status != http.StatusOK {
		t.Fatalf("alice's sessions evicted bob's: HTTP %d", got.status)
	}
	if got := alice.request("tools/list", nil); got.status != http.StatusOK {
		t.Fatalf("alice's newest session was evicted: HTTP %d", got.status)
	}
}

func TestTwoPodsCallTheSameServiceWithTwoPeoplesTokens(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	linear.also = []string{bobsLinear}
	h.connected("https://example.com/mcp", map[string]string{"alice-backend": linearsToken, "bob-data": bobsLinear})
	alice, bob := h.pod(alicesToken), h.pod(bobsToken)
	alice.connect()
	bob.connect()

	alice.request("tools/call", map[string]any{"name": "linear__list_issues"})
	afterAlice := len(linear.requests())
	bob.request("tools/call", map[string]any{"name": "linear__list_issues"})

	for i, r := range linear.requests() {
		want := "Bearer " + linearsToken
		if i >= afterAlice {
			want = "Bearer " + bobsLinear
		}
		if r.Authorization != want {
			t.Errorf("request %d (%s) reached the service with %q, want %q", i, r.RPC, r.Authorization, want)
		}
	}
}

func TestAPodWithoutATokenForAServiceIsToldToConnectItAndReachesNothing(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	h.connected("https://example.com/mcp", map[string]string{"alice-backend": linearsToken, "bob-data": ""})
	bob := h.pod(bobsToken)
	bob.connect()

	listed := bob.request("tools/list", nil)
	got := bob.request("tools/call", map[string]any{"name": "linear__list_issues"})

	// One tool that says what to do, so the developer and the agent both see why Linear's are missing.
	equal(t, "tools", toolNames(t, listed), []string{"linear__connect_account"})
	description, _ := listed.message["result"].(map[string]any)["tools"].([]any)[0].(map[string]any)["description"].(string)
	result := got.message["result"].(map[string]any)
	for _, text := range []string{description, callText(t, got)} {
		if !strings.Contains(text, "connect link") || !strings.Contains(text, "bob-data") {
			t.Fatalf("it does not say to ask for a connect link for the pod: %q", text)
		}
	}
	if got.status != http.StatusOK || result["isError"] != true {
		t.Fatalf("HTTP %d: %v", got.status, result)
	}
	if len(linear.requests()) != 0 {
		t.Fatalf("the service was reached, with someone else's token or none: %v", linear.requests())
	}
	if !strings.Contains(h.logged.String(), "call pod=bob-data server=linear tool=list_issues outcome=no_token status=-\n") {
		t.Fatalf("the log: %q", h.logged.String())
	}
}

func TestAPodWhoseRoleDoesNotNameAServiceNeitherSeesNorCallsIt(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	h.connected("https://example.com/mcp", map[string]string{"alice-backend": linearsToken})
	bob := h.pod(bobsToken)
	bob.connect()

	listed := bob.request("tools/list", nil)
	got := bob.request("tools/call", map[string]any{"name": "linear__list_issues"})

	if names := toolNames(t, listed); len(names) != 0 {
		t.Fatalf("tools listed: %v", names)
	}
	if got.message["error"] == nil || len(linear.requests()) != 0 {
		t.Fatalf("the call's answer: %v; the service received %v", got.message, linear.rpcs())
	}
}

func TestATokenReplacedThroughANewLinkIsUsedFromTheNextCall(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues")
	linear.also = []string{"lin_api_alice1new"}
	alice := h.pod(alicesToken)
	alice.connect()
	alice.request("tools/call", map[string]any{"name": "linear__list_issues"})

	h.connected("https://example.com/mcp", map[string]string{"alice-backend": "lin_api_alice1new"})
	alice.request("tools/call", map[string]any{"name": "linear__list_issues"})

	last := linear.requests()[len(linear.requests())-1]
	if last.RPC != "tools/call" || last.Authorization != "Bearer lin_api_alice1new" {
		t.Fatalf("the service received %+v", last)
	}
}

func TestAServersFileNamingAnUnknownServerOrPodIdIsNotUsed(t *testing.T) {
	for name, pods := range map[string]map[string]any{
		"a server the file does not have": {"alice-backend": map[string]any{"github": map[string]any{"token": "x"}}},
		"not a pod's id":                  {"Alice": map[string]any{"linear": map[string]any{"token": "x"}}},
		"a token with a space":            {"alice-backend": map[string]any{"linear": map[string]any{"token": "a b"}}},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			linear := h.linear("list_issues")
			h.writeJSON("servers/servers.json", map[string]any{
				"servers": map[string]any{"linear": map[string]any{"url": "https://example.com/mcp"}}, "pods": pods})
			alice := h.pod(alicesToken)
			alice.connect()
			if names := toolNames(t, alice.request("tools/list", nil)); len(names) != 0 || len(linear.requests()) != 0 {
				t.Fatalf("tools listed: %v; the service received %v", names, linear.rpcs())
			}
		})
	}
}

// rules rewrites the servers file for linear at example.com with Alice's token and her role's rule for
// its tools (nil: none).
func (h *harness) rules(rule map[string]any) {
	entry := map[string]any{"token": linearsToken}
	if rule != nil {
		entry["tools"] = rule
	}
	h.writeJSON("servers/servers.json", map[string]any{
		"servers": map[string]any{"linear": map[string]any{"url": "https://example.com/mcp"}},
		"pods":    map[string]any{"alice-backend": map[string]any{"linear": entry}}})
}

func TestABlockedToolIsNotListedAndACallToItIsRefusedWithoutReachingTheService(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues", "delete_issue")
	h.rules(map[string]any{"default": "allow", "except": []string{"delete_issue"}})
	alice := h.pod(alicesToken)
	alice.connect()

	listed := alice.request("tools/list", nil)
	got := alice.request("tools/call", map[string]any{"name": "linear__delete_issue",
		"arguments": map[string]any{"id": "ENG-1"}})

	equal(t, "tools", toolNames(t, listed), []string{"linear__list_issues"})
	result := got.message["result"].(map[string]any)
	if got.status != http.StatusOK || result["isError"] != true ||
		!strings.Contains(callText(t, got), "delete_issue of linear is blocked for this pod's role") {
		t.Fatalf("HTTP %d: %v", got.status, got.message)
	}
	if slices.Contains(linear.rpcs(), "tools/call") {
		t.Fatalf("the service was called: %v", linear.rpcs())
	}
	if !strings.Contains(h.logged.String(), "call pod=alice-backend server=linear tool=delete_issue outcome=blocked status=-\n") {
		t.Fatalf("the log: %q", h.logged.String())
	}
	// The allowed one still works.
	if text := callText(t, alice.request("tools/call", map[string]any{"name": "linear__list_issues"})); !strings.Contains(text, "list_issues called") {
		t.Fatalf("the allowed tool's answer: %q", text)
	}
}

func TestAToolTheServiceAddsLaterFollowsTheRolesDefault(t *testing.T) {
	for name, c := range map[string]struct {
		rule   map[string]any
		listed []string
		called bool
	}{
		"allowed by default": {map[string]any{"default": "allow", "except": []string{"delete_issue"}},
			[]string{"linear__list_issues", "linear__archive_team"}, true},
		"blocked by default": {map[string]any{"default": "block", "except": []string{"list_issues"}},
			[]string{"linear__list_issues"}, false},
		"blocked by default, nothing allowed": {map[string]any{"default": "block"}, nil, false},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			linear := h.linear("list_issues", "delete_issue")
			h.rules(c.rule)
			alice := h.pod(alicesToken)
			alice.connect()
			linear.tools = append(linear.tools, "archive_team") // the service adds a tool no rule names

			listed := alice.request("tools/list", nil)
			got := alice.request("tools/call", map[string]any{"name": "linear__archive_team"})

			equal(t, "tools", toolNames(t, listed), c.listed)
			if called := slices.Contains(linear.rpcs(), "tools/call"); called != c.called {
				t.Fatalf("the service was called: %v, want %v (%v)", called, c.called, got.message)
			}
		})
	}
}

func TestAChangedRuleAppliesFromTheNextRequestOfTheSameSession(t *testing.T) {
	h := newHarness(t)
	linear := h.linear("list_issues", "delete_issue")
	alice := h.pod(alicesToken)
	alice.connect()
	// No rule yet: every tool is allowed.
	equal(t, "tools", toolNames(t, alice.request("tools/list", nil)), []string{"linear__list_issues", "linear__delete_issue"})
	alice.request("tools/call", map[string]any{"name": "linear__delete_issue"})
	calls := len(linear.requests())

	h.rules(map[string]any{"default": "allow", "except": []string{"delete_issue"}})
	got := alice.request("tools/call", map[string]any{"name": "linear__delete_issue"})

	if got.message["result"].(map[string]any)["isError"] != true || len(linear.requests()) != calls {
		t.Fatalf("the call went through after the rule changed: %v, %v", got.message, linear.rpcs())
	}
	equal(t, "tools", toolNames(t, alice.request("tools/list", nil)), []string{"linear__list_issues"})

	h.rules(nil)
	if text := callText(t, alice.request("tools/call", map[string]any{"name": "linear__delete_issue"})); !strings.Contains(text, "delete_issue called") {
		t.Fatalf("the call after the rule was removed: %q", text)
	}
}

func TestARuleBindsItsOwnPodOnly(t *testing.T) {
	h := newHarness(t)
	h.linear("list_issues", "delete_issue")
	h.writeJSON("servers/servers.json", map[string]any{
		"servers": map[string]any{"linear": map[string]any{"url": "https://example.com/mcp"}},
		"pods": map[string]any{
			"alice-backend": map[string]any{"linear": map[string]any{"token": linearsToken,
				"tools": map[string]any{"default": "block", "except": []string{"list_issues"}}}},
			"bob-data": map[string]any{"linear": map[string]any{"token": linearsToken}}}})
	alice, bob := h.pod(alicesToken), h.pod(bobsToken)
	alice.connect()
	bob.connect()

	equal(t, "alice's tools", toolNames(t, alice.request("tools/list", nil)), []string{"linear__list_issues"})
	equal(t, "bob's tools", toolNames(t, bob.request("tools/list", nil)), []string{"linear__list_issues", "linear__delete_issue"})
}

func TestARuleThatCannotBeReadAllowsNothing(t *testing.T) {
	for name, rule := range map[string]map[string]any{
		"no default":           {"except": []string{"delete_issue"}},
		"an unknown default":   {"default": "ask", "except": []string{}},
		"an unknown field":     {"default": "allow", "blocked": []string{"delete_issue"}},
		"not a tool's name":    {"default": "allow", "except": []string{"delete issue"}},
		"a list in place of a": {"default": []string{"allow"}},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			linear := h.linear("list_issues", "delete_issue")
			h.rules(rule)
			alice := h.pod(alicesToken)
			alice.connect()

			names := toolNames(t, alice.request("tools/list", nil))
			alice.request("tools/call", map[string]any{"name": "linear__delete_issue"})

			if len(names) != 0 || len(linear.requests()) != 0 {
				t.Fatalf("tools listed: %v; the service received %v", names, linear.rpcs())
			}
		})
	}
}
