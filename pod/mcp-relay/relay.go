package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// The relay is one MCP server, `podded`, to every pod (ADR 19): it gathers the tools of the MCP servers of
// the pod's role, each named after its server (linear__list_issues), and sends each call to its server
// with the token that pod's own developer gave (ADR 20), never another pod's. A tool the pod's role blocks
// (ADR 21) is neither listed nor called. It speaks the Streamable
// HTTP transport both ways: the pod's session is the relay's own, and the relay keeps one session with
// each server per pod session.

const (
	maxRequest        = 4 << 20  // what a pod may send in one message
	maxAnswer         = 16 << 20 // what the relay reads of a server's answer it has to change (tools/list)
	maxSessions       = 4096     // of all pods
	maxSessionsPerPod = 64       // a pod opening more evicts its own oldest, never another pod's
	sessionIdle       = 24 * time.Hour
	toolSeparator     = "__"
	connectTool       = "connect_account" // the one tool of a server the pod's developer gave no token for
	maxToolPages      = 50
	askTimeout        = 60 * time.Second
	closingTimeout    = 10 * time.Second
)

// The protocol versions the relay speaks, newest first: Claude Code's is used when it is one of them.
var protocolVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

// Relay serves /mcp to the pods. ConfigDir holds its configuration (config.go); Log gets one line per
// call or refusal; Transport reaches the servers (nil: HTTPS to public addresses only, publicTransport).
type Relay struct {
	ConfigDir string
	Log       io.Writer
	Transport http.RoundTripper

	once     sync.Once
	client   *http.Client
	mu       sync.Mutex
	sessions map[string]*session
}

// session is a pod's MCP session with the relay, and the relay's session with each server for it.
type session struct {
	pod     string
	version string
	used    time.Time

	mu       sync.Mutex
	upstream map[string]*upstreamSession // by server name
}

type upstreamSession struct {
	key     string // the server's address and token it was opened with: a replaced token opens another
	id      string // the server's Mcp-Session-Id, "" when it gave none
	version string
	ready   bool // initialized: later requests carry Mcp-Protocol-Version
}

// message is a JSON-RPC message, its fields kept as they came.
type message map[string]json.RawMessage

func (m message) method() string {
	var method string
	json.Unmarshal(m["method"], &method)
	return method
}

func (r *Relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.URL.Path != "/mcp" {
		http.NotFound(w, req)
		return
	}
	cfg, err := readConfig(r.ConfigDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "mcp relay: its configuration is not used:", err)
		cfg = &config{}
	}
	pod := cfg.authenticate(req.Header.Get("Authorization"))
	if pod == "" {
		r.logLine("refused", "-", "-", "-", "unknown_pod")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusUnauthorized)
		io.WriteString(w, "Podded's MCP relay: this is not the token of a pod of this machine.\n")
		return
	}
	switch req.Method {
	case http.MethodPost:
		r.post(w, req, cfg, pod)
	case http.MethodDelete:
		r.end(w, req, cfg, pod)
	default:
		// No stream for messages the server starts: the relay starts none.
		w.Header().Set("Allow", "POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (r *Relay) post(w http.ResponseWriter, req *http.Request, cfg *config, pod string) {
	if mediaType(req.Header.Get("Content-Type")) != "application/json" {
		w.WriteHeader(http.StatusUnsupportedMediaType)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, maxRequest))
	if err != nil {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}
	if trimmed := bytes.TrimSpace(body); len(trimmed) > 0 && trimmed[0] == '[' {
		writeError(w, http.StatusBadRequest, nil, -32600, "Batches are not supported.")
		return
	}
	var msg message
	if err := json.Unmarshal(body, &msg); err != nil || msg == nil {
		writeError(w, http.StatusBadRequest, nil, -32700, "Parse error.")
		return
	}
	method := msg.method()
	if method == "" {
		// An answer to a request the relay never sent: it asks the pod nothing.
		w.WriteHeader(http.StatusAccepted)
		return
	}
	if method == "initialize" {
		r.initialize(w, msg, pod)
		return
	}
	id := req.Header.Get("Mcp-Session-Id")
	if id == "" {
		writeError(w, http.StatusBadRequest, msg["id"], -32600, "No Mcp-Session-Id: initialize first.")
		return
	}
	s := r.session(id, pod)
	if s == nil {
		// Unknown, ended, or another pod's: the client starts a new session.
		writeError(w, http.StatusNotFound, msg["id"], -32001, "Session not found.")
		return
	}
	if _, request := msg["id"]; !request {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	switch method {
	case "ping":
		writeResult(w, msg["id"], map[string]any{})
	case "tools/list":
		r.listTools(w, req.Context(), cfg, s, msg)
	case "tools/call":
		r.callTool(w, req.Context(), cfg, s, msg)
	default:
		writeError(w, http.StatusOK, msg["id"], -32601, "Method not found: Podded's MCP relay gives tools only.")
	}
}

func (r *Relay) initialize(w http.ResponseWriter, msg message, pod string) {
	var params struct {
		ProtocolVersion string `json:"protocolVersion"`
	}
	json.Unmarshal(msg["params"], &params)
	version := protocolVersions[0]
	if slices.Contains(protocolVersions, params.ProtocolVersion) {
		version = params.ProtocolVersion
	}
	w.Header().Set("Mcp-Session-Id", r.newSession(pod, version))
	writeResult(w, msg["id"], map[string]any{
		"protocolVersion": version,
		"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
		"serverInfo":      map[string]any{"name": "podded", "title": "Podded MCP relay", "version": "1"},
		"instructions": "The team's services, through Podded's MCP relay: each tool's name starts with its " +
			"service's, such as linear__.",
	})
}

func (r *Relay) listTools(w http.ResponseWriter, ctx context.Context, cfg *config, s *session, msg message) {
	tools := []json.RawMessage{}
	servers := cfg.serversOf(s.pod)
	for _, name := range sortedNames(servers) {
		if servers[name].Token == "" {
			// One tool that says what to do, in place of the server's own, which need a token to be listed.
			tool, _ := json.Marshal(map[string]any{"name": name + toolSeparator + connectTool,
				"description": notConnected(name, s.pod), "inputSchema": map[string]any{"type": "object"}})
			tools = append(tools, tool)
			continue
		}
		found, err := r.serverTools(ctx, s, name, servers[name])
		if err != nil {
			// The other servers' tools are still listed.
			fmt.Fprintf(os.Stderr, "mcp relay: could not list the tools of %s for %s: %v\n", name, s.pod, err)
			r.logLine("list", s.pod, name, "-", outcomeOf(err))
			continue
		}
		tools = append(tools, found...)
	}
	writeResult(w, msg["id"], map[string]any{"tools": tools})
}

// notConnected says, to the developer and to the model, how the pod gets its own token for a server.
func notConnected(server, pod string) string {
	return fmt.Sprintf("%s is not connected for this pod: its developer has not given their own %s token yet. "+
		"Ask an administrator of this Podded installation for a connect link for the pod %s, open it and paste "+
		"your own token there: it is sealed in your browser and never enters the pod. Then start a new session.",
		server, server, pod)
}

// serverTools gives the tools of a server that the pod's role allows, each named after the server, from
// every page of them.
func (r *Relay) serverTools(ctx context.Context, s *session, name string, server serverEntry) ([]json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, askTimeout)
	defer cancel()
	var tools []json.RawMessage
	var cursor string
	for page := 0; page < maxToolPages; page++ {
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		raw, err := r.ask(ctx, s, name, server, "tools/list", params)
		if err != nil {
			return nil, err
		}
		var result struct {
			Tools      []map[string]json.RawMessage `json:"tools"`
			NextCursor string                       `json:"nextCursor"`
		}
		if err := json.Unmarshal(raw, &result); err != nil {
			return nil, fmt.Errorf("its tools are not a list: %w", err)
		}
		for _, tool := range result.Tools {
			var bare string
			if err := json.Unmarshal(tool["name"], &bare); err != nil || bare == "" {
				continue
			}
			if !server.Rules.allows(bare) {
				// Blocked for the pod's role: the agent never sees it.
				continue
			}
			tool["name"], _ = json.Marshal(name + toolSeparator + bare)
			renamed, _ := json.Marshal(tool)
			tools = append(tools, renamed)
		}
		if result.NextCursor == "" {
			return tools, nil
		}
		cursor = result.NextCursor
	}
	return tools, nil
}

func (r *Relay) callTool(w http.ResponseWriter, ctx context.Context, cfg *config, s *session, msg message) {
	var params map[string]json.RawMessage
	var full string
	if json.Unmarshal(msg["params"], &params) != nil || json.Unmarshal(params["name"], &full) != nil {
		writeError(w, http.StatusOK, msg["id"], -32602, "Invalid params: a tool's name is needed.")
		return
	}
	name, tool, _ := strings.Cut(full, toolSeparator)
	server, known := cfg.serversOf(s.pod)[name]
	if !known || tool == "" {
		r.logLine("call", s.pod, name, tool, "unknown_tool")
		writeError(w, http.StatusOK, msg["id"], -32602, fmt.Sprintf("Unknown tool: %s.", full))
		return
	}
	if server.Token == "" {
		// Never called without the MCP token of this pod's own developer: not with another pod's, and not
		// with none.
		r.logCall(s.pod, name, tool, "no_token", 0)
		writeToolError(w, msg["id"], notConnected(name, s.pod))
		return
	}
	if !server.Rules.allows(tool) {
		// Whether or not the service has such a tool: it is not asked.
		r.logCall(s.pod, name, tool, "blocked", 0)
		writeToolError(w, msg["id"], fmt.Sprintf("The tool %s of %s is blocked for this pod's role: an administrator "+
			"of this Podded installation decided its agents do not use it. Do not try another way to do the same "+
			"thing; tell the developer, who can ask an administrator to allow it in the role's settings.", tool, name))
		return
	}
	params["name"], _ = json.Marshal(tool)
	forwarded := message{}
	for key, value := range msg {
		forwarded[key] = value
	}
	forwarded["params"], _ = json.Marshal(params)
	response, err := r.send(ctx, s, name, server, forwarded)
	if err == nil && (response.StatusCode != http.StatusOK || !streamable(response)) {
		response.Body.Close()
		err = &refusedError{response.StatusCode}
	}
	switch {
	case err != nil && outcomeOf(err) == "token_refused":
		r.logCall(s.pod, name, tool, "failed", statusOf(err))
		writeToolError(w, msg["id"], fmt.Sprintf("%s refused the %s token this pod's developer gave (%v): it may "+
			"have been revoked or have expired. They give a new one through a new connect link for the pod %s: ask "+
			"an administrator of this Podded installation for one.", name, name, err, s.pod))
	case err != nil:
		r.logCall(s.pod, name, tool, "failed", statusOf(err))
		writeToolError(w, msg["id"], fmt.Sprintf("Podded's MCP relay could not call %s: %v.", name, err))
	default:
		defer response.Body.Close()
		// Allowed: sent, and answered by the service. Whether the tool itself then failed is in the answer,
		// which the relay does not read.
		r.logCall(s.pod, name, tool, "allowed", response.StatusCode)
		// The server's answer goes to the pod as it comes, its events as they come.
		w.Header().Set("Content-Type", response.Header.Get("Content-Type"))
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		copyFlushing(w, response.Body)
	}
}

// end ends the pod's session, and the relay's sessions with the servers for it.
func (r *Relay) end(w http.ResponseWriter, req *http.Request, cfg *config, pod string) {
	r.mu.Lock()
	s := r.sessions[req.Header.Get("Mcp-Session-Id")]
	if s == nil || s.pod != pod {
		r.mu.Unlock()
		w.WriteHeader(http.StatusNotFound)
		return
	}
	delete(r.sessions, req.Header.Get("Mcp-Session-Id"))
	r.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	servers := cfg.serversOf(pod)
	for name, upstream := range s.upstream {
		server, known := servers[name]
		if known && upstream.id != "" && upstream.key == serverKey(server) {
			go r.closeUpstream(server, upstream)
		}
	}
	w.WriteHeader(http.StatusOK)
}

func (r *Relay) closeUpstream(server serverEntry, upstream *upstreamSession) {
	ctx, cancel := context.WithTimeout(context.Background(), closingTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodDelete, server.URL, nil)
	if err != nil {
		return
	}
	setHeaders(request, server, upstream)
	if response, err := r.httpClient().Do(request); err == nil {
		response.Body.Close()
	}
}

// ---------------------------------------------------------------------------------------- sessions

func (r *Relay) newSession(pod, version string) string {
	random := make([]byte, 16)
	rand.Read(random)
	id := hex.EncodeToString(random)
	now := time.Now()
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.sessions == nil {
		r.sessions = map[string]*session{}
	}
	for key, s := range r.sessions {
		if now.Sub(s.used) > sessionIdle {
			delete(r.sessions, key)
		}
	}
	r.evictOldest(func(s *session) bool { return s.pod == pod }, maxSessionsPerPod)
	r.evictOldest(func(*session) bool { return true }, maxSessions)
	r.sessions[id] = &session{pod: pod, version: version, used: now, upstream: map[string]*upstreamSession{}}
	return id
}

// evictOldest forgets the least recently used of the sessions that match until fewer than limit match. The
// services' sessions are not ended: each service expires its own.
func (r *Relay) evictOldest(matches func(*session) bool, limit int) {
	for {
		count, oldest := 0, ""
		for key, s := range r.sessions {
			if !matches(s) {
				continue
			}
			count++
			if oldest == "" || s.used.Before(r.sessions[oldest].used) {
				oldest = key
			}
		}
		if count < limit {
			return
		}
		delete(r.sessions, oldest)
	}
}

// session gives the pod's session id, or nil when it is unknown, idle too long or another pod's.
func (r *Relay) session(id, pod string) *session {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := r.sessions[id]
	if s == nil || s.pod != pod || time.Since(s.used) > sessionIdle {
		return nil
	}
	s.used = time.Now()
	return s
}

// ------------------------------------------------------------------------------------- answering

func writeResult(w http.ResponseWriter, id json.RawMessage, result any) {
	writeMessage(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": idOrNull(id), "result": result})
}

func writeError(w http.ResponseWriter, status int, id json.RawMessage, code int, text string) {
	writeMessage(w, status, map[string]any{"jsonrpc": "2.0", "id": idOrNull(id),
		"error": map[string]any{"code": code, "message": text}})
}

// writeToolError answers a call with a tool's error, which the model reads, rather than a protocol one.
func writeToolError(w http.ResponseWriter, id json.RawMessage, text string) {
	writeResult(w, id, map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}, "isError": true})
}

func writeMessage(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func idOrNull(id json.RawMessage) json.RawMessage {
	if id == nil {
		return json.RawMessage("null")
	}
	return id
}

// streamable says whether a server's answer is one the pod reads: JSON or an event stream.
func streamable(response *http.Response) bool {
	kind := mediaType(response.Header.Get("Content-Type"))
	return kind == "application/json" || kind == "text/event-stream"
}

func mediaType(header string) string {
	kind, _, err := mime.ParseMediaType(header)
	if err != nil {
		return ""
	}
	return kind
}

func copyFlushing(w http.ResponseWriter, body io.Reader) {
	flusher := http.NewResponseController(w)
	buffer := make([]byte, 32<<10)
	for {
		n, err := body.Read(buffer)
		if n > 0 {
			if _, werr := w.Write(buffer[:n]); werr != nil {
				return
			}
			flusher.Flush()
		}
		if err != nil {
			return
		}
	}
}

// ---------------------------------------------------------------------------------------- logging

// A log line's pod, server and tool come from the configuration or the request: anything but a name is
// logged as "-". Never an argument, a result or a token.
var logField = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

func field(text string) string {
	if !logField.MatchString(text) {
		return "-"
	}
	return text
}

func (r *Relay) logLine(what, pod, server, tool, outcome string) {
	if r.Log == nil {
		return
	}
	fmt.Fprintf(r.Log, "%s pod=%s server=%s tool=%s outcome=%s\n", what, field(pod), field(server), field(tool), outcome)
}

// logCall logs a call to a tool of a server of the pod's role: what the machine's audit log records of it
// (agent/audit_log.py, kind `mcp`). outcome is allowed, blocked (by the role's rule), no_token (the pod's
// developer gave none) or failed; status is the service's HTTP status, 0 ("-") when it was not asked or
// did not answer.
func (r *Relay) logCall(pod, server, tool, outcome string, status int) {
	if r.Log == nil {
		return
	}
	code := "-"
	if status != 0 {
		code = fmt.Sprintf("%03d", status)
	}
	fmt.Fprintf(r.Log, "call pod=%s server=%s tool=%s outcome=%s status=%s\n", field(pod), field(server), field(tool), outcome, code)
}

// statusOf gives the HTTP status a server refused with, 0 when it did not answer.
func statusOf(err error) int {
	var refused *refusedError
	if errors.As(err, &refused) {
		return refused.status
	}
	return 0
}

func outcomeOf(err error) string {
	var refused *refusedError
	if errors.As(err, &refused) {
		if refused.status == http.StatusUnauthorized || refused.status == http.StatusForbidden {
			return "token_refused"
		}
		return "server_error"
	}
	return "unreachable"
}
