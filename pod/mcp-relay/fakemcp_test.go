package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
)

// fakeMCP is a remote MCP server speaking the Streamable HTTP transport, as Linear's does: it gives a
// session at initialize, wants it on every later request, and answers a request with JSON or, when
// stream is set, with an event stream. It records every request it receives.
type fakeMCP struct {
	t      *testing.T
	server *httptest.Server
	token  string   // the Authorization it accepts: "Bearer " + token
	also   []string // other people's tokens it accepts too
	tools  []string

	mu       sync.Mutex
	received []received
	sessions map[string]bool
	next     int
	stream   bool // answer requests as server-sent events
	pageSize int  // tools/list gives at most this many tools per page (0: all)
	redirect string
}

type received struct {
	Method        string // the HTTP method
	RPC           string // the JSON-RPC method, if any
	Authorization string
	Session       string
	Protocol      string
	Body          map[string]any
}

func newFakeMCP(t *testing.T, token string, tools ...string) *fakeMCP {
	f := &fakeMCP{t: t, token: token, tools: tools, sessions: map[string]bool{}}
	f.server = httptest.NewTLSServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeMCP) requests() []received {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]received(nil), f.received...)
}

// rpcs gives the JSON-RPC methods received, in order.
func (f *fakeMCP) rpcs() []string {
	var methods []string
	for _, r := range f.requests() {
		if r.RPC != "" {
			methods = append(methods, r.RPC)
		} else {
			methods = append(methods, r.Method)
		}
	}
	return methods
}

// expire forgets every session, as a server that restarted.
func (f *fakeMCP) expire() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sessions = map[string]bool{}
}

func (f *fakeMCP) serve(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if r.Method == http.MethodPost {
		data, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(data, &body); err != nil {
			f.t.Errorf("the fake MCP server got a body that is not a JSON object: %q", data)
		}
	}
	rpc, _ := body["method"].(string)
	f.mu.Lock()
	f.received = append(f.received, received{Method: r.Method, RPC: rpc, Authorization: r.Header.Get("Authorization"),
		Session: r.Header.Get("Mcp-Session-Id"), Protocol: r.Header.Get("Mcp-Protocol-Version"), Body: body})
	stream, pageSize, redirect := f.stream, f.pageSize, f.redirect
	f.mu.Unlock()

	if redirect != "" {
		http.Redirect(w, r, redirect, http.StatusTemporaryRedirect)
		return
	}
	if bearer := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "); bearer != f.token && !slices.Contains(f.also, bearer) {
		w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource"`)
		http.Error(w, `{"error":"invalid_token"}`, http.StatusUnauthorized)
		return
	}
	if r.Method == http.MethodDelete {
		f.mu.Lock()
		delete(f.sessions, r.Header.Get("Mcp-Session-Id"))
		f.mu.Unlock()
		w.WriteHeader(http.StatusOK)
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if rpc == "initialize" {
		f.mu.Lock()
		f.next++
		session := fmt.Sprintf("upstream-%d", f.next)
		f.sessions[session] = true
		f.mu.Unlock()
		params, _ := body["params"].(map[string]any)
		w.Header().Set("Mcp-Session-Id", session)
		f.answer(w, stream, nil, body["id"], map[string]any{
			"protocolVersion": params["protocolVersion"],
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "fake", "version": "1"},
		})
		return
	}
	f.mu.Lock()
	known := f.sessions[r.Header.Get("Mcp-Session-Id")]
	f.mu.Unlock()
	if !known {
		http.Error(w, "unknown session", http.StatusNotFound)
		return
	}
	if _, isRequest := body["id"]; !isRequest {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	params, _ := body["params"].(map[string]any)
	switch rpc {
	case "tools/list":
		start := 0
		if cursor, ok := params["cursor"].(string); ok {
			fmt.Sscanf(cursor, "page-%d", &start)
		}
		end := len(f.tools)
		if pageSize > 0 && start+pageSize < end {
			end = start + pageSize
		}
		var tools []any
		for _, name := range f.tools[start:end] {
			tools = append(tools, map[string]any{"name": name, "description": "the fake's " + name,
				"inputSchema": map[string]any{"type": "object"}})
		}
		result := map[string]any{"tools": tools}
		if end < len(f.tools) {
			result["nextCursor"] = fmt.Sprintf("page-%d", end)
		}
		f.answer(w, stream, nil, body["id"], result)
	case "tools/call":
		name, _ := params["name"].(string)
		arguments, _ := json.Marshal(params["arguments"])
		var progress []any
		if meta, ok := params["_meta"].(map[string]any); ok && meta["progressToken"] != nil {
			progress = append(progress, map[string]any{"jsonrpc": "2.0", "method": "notifications/progress",
				"params": map[string]any{"progressToken": meta["progressToken"], "progress": 1}})
		}
		f.answer(w, stream, progress, body["id"], map[string]any{
			"content": []any{map[string]any{"type": "text", "text": fmt.Sprintf("%s called with %s", name, arguments)}},
		})
	default:
		f.answer(w, false, nil, body["id"], nil)
	}
}

// answer gives the response to request id: as one JSON object, or as an event stream that first carries
// the notifications in before. A nil result answers "method not found".
func (f *fakeMCP) answer(w http.ResponseWriter, stream bool, before []any, id any, result any) {
	message := map[string]any{"jsonrpc": "2.0", "id": id}
	if result == nil {
		message["error"] = map[string]any{"code": -32601, "message": "Method not found"}
	} else {
		message["result"] = result
	}
	if !stream {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(message)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
	for _, event := range append(before, message) {
		data, _ := json.Marshal(event)
		// Split over two data lines, as a server may: the client joins them with a newline.
		text := string(data)
		half := strings.Index(text, ",")
		fmt.Fprintf(w, "event: message\ndata: %s\ndata: %s\n\n", text[:half+1], text[half+1:])
		w.(http.Flusher).Flush()
	}
}
