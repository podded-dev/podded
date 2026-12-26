package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"sync/atomic"
	"syscall"
	"time"
)

// The relay as a client of each MCP server: the MCP token of the pod's developer on every request, the relay's own
// session with the server for each pod session, and nothing else of the pod's request.

// refusedError is a server's answer that is not one: its HTTP status.
type refusedError struct{ status int }

func (e *refusedError) Error() string { return fmt.Sprintf("it answered HTTP %d", e.status) }

var requestCount atomic.Int64 // the relay's own requests, for their ids

func (r *Relay) httpClient() *http.Client {
	r.once.Do(func() {
		transport := r.Transport
		if transport == nil {
			transport = publicTransport()
		}
		r.client = &http.Client{
			Transport: transport,
			// A redirect is never followed: the token goes to the server's own address only.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	})
	return r.client
}

// publicTransport reaches public addresses over HTTPS, verified against the image's authorities, and
// never the cluster, the machine or its network, whatever a name resolves to (the namespace's
// NetworkPolicy refuses those too). No proxy: the relay is outside the pods, and reaches its hosts itself.
func publicTransport() *http.Transport {
	dialer := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second, Control: publicOnly}
	return &http.Transport{
		Proxy:               nil,
		DialContext:         dialer.DialContext,
		TLSClientConfig:     &tls.Config{MinVersion: tls.VersionTLS12},
		ForceAttemptHTTP2:   true,
		TLSHandshakeTimeout: 30 * time.Second,
		IdleConnTimeout:     90 * time.Second,
	}
}

var sharedAddressSpace = netip.MustParsePrefix("100.64.0.0/10")

func publicOnly(network, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return err
	}
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || sharedAddressSpace.Contains(ip) {
		return fmt.Errorf("%s is not a public address", ip)
	}
	return nil
}

func serverKey(server serverEntry) string { return sha256Hex(server.URL + "\n" + server.Token) }

func setHeaders(request *http.Request, server serverEntry, upstream *upstreamSession) {
	request.Header.Set("Authorization", "Bearer "+server.Token)
	if upstream.id != "" {
		request.Header.Set("Mcp-Session-Id", upstream.id)
	}
	if upstream.ready {
		request.Header.Set("Mcp-Protocol-Version", upstream.version)
	}
}

func (r *Relay) postUpstream(ctx context.Context, server serverEntry, upstream *upstreamSession, msg any) (*http.Response, error) {
	body, err := json.Marshal(msg)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	setHeaders(request, server, upstream)
	return r.httpClient().Do(request)
}

// send sends msg to the server for the pod session s, opening the relay's session with the server
// first if it has none. A session the server no longer knows (404) is opened again, once.
func (r *Relay) send(ctx context.Context, s *session, name string, server serverEntry, msg any) (*http.Response, error) {
	for attempt := 0; ; attempt++ {
		upstream, err := r.upstream(ctx, s, name, server)
		if err != nil {
			return nil, err
		}
		response, err := r.postUpstream(ctx, server, upstream, msg)
		if err != nil {
			return nil, err
		}
		if response.StatusCode != http.StatusNotFound || upstream.id == "" || attempt > 0 {
			return response, nil
		}
		response.Body.Close()
		s.mu.Lock()
		if s.upstream[name] == upstream {
			delete(s.upstream, name)
		}
		s.mu.Unlock()
	}
}

// upstream gives the relay's session with the server for s, opened now if it has none.
func (r *Relay) upstream(ctx context.Context, s *session, name string, server serverEntry) (*upstreamSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := serverKey(server)
	if existing := s.upstream[name]; existing != nil && existing.key == key {
		return existing, nil
	}
	opened, err := r.open(ctx, server, s.version)
	if err != nil {
		return nil, err
	}
	opened.key = key
	s.upstream[name] = opened
	return opened, nil
}

// open initializes a session with the server. The relay offers no capability of a client (no sampling,
// no elicitation, no roots): the server then asks nothing back, and a request it sends can only be about
// what the relay forwards.
func (r *Relay) open(ctx context.Context, server serverEntry, version string) (*upstreamSession, error) {
	id := relayID()
	response, err := r.postUpstream(ctx, server, &upstreamSession{}, map[string]any{"jsonrpc": "2.0", "id": id,
		"method": "initialize", "params": map[string]any{"protocolVersion": version, "capabilities": map[string]any{},
			"clientInfo": map[string]any{"name": "podded-mcp-relay", "version": "1"}}})
	if err != nil {
		return nil, err
	}
	answer, err := readAnswer(response, id)
	if err != nil {
		return nil, err
	}
	var result struct {
		ProtocolVersion string `json:"protocolVersion"`
	}
	if err := json.Unmarshal(answer, &result); err != nil || !slices.Contains(protocolVersions, result.ProtocolVersion) {
		return nil, fmt.Errorf("it speaks protocol version %q, which the relay does not", result.ProtocolVersion)
	}
	opened := &upstreamSession{id: response.Header.Get("Mcp-Session-Id"), version: result.ProtocolVersion, ready: true}
	notified, err := r.postUpstream(ctx, server, opened, map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"})
	if err != nil {
		return nil, err
	}
	notified.Body.Close()
	if notified.StatusCode/100 != 2 {
		return nil, &refusedError{notified.StatusCode}
	}
	return opened, nil
}

// ask sends a request of the relay's own to the server and gives its result.
func (r *Relay) ask(ctx context.Context, s *session, name string, server serverEntry, method string, params any) (json.RawMessage, error) {
	id := relayID()
	response, err := r.send(ctx, s, name, server, map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	if err != nil {
		return nil, err
	}
	return readAnswer(response, id)
}

// relayID is the id of a request the relay sends itself: a string, never one of Claude Code's numbers.
func relayID() string { return fmt.Sprintf("podded-relay-%d", requestCount.Add(1)) }

// rpcAnswer is a JSON-RPC answer: its result or its error.
type rpcAnswer struct {
	ID     json.RawMessage `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// readAnswer reads the answer to request id, JSON or an event stream, and gives its result. It closes
// the response.
func readAnswer(response *http.Response, id string) (json.RawMessage, error) {
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, &refusedError{response.StatusCode}
	}
	want, _ := json.Marshal(id)
	var found *rpcAnswer
	matches := func(data []byte) bool {
		candidate := &rpcAnswer{}
		if json.Unmarshal(data, candidate) != nil || !bytes.Equal(candidate.ID, want) ||
			(candidate.Result == nil && candidate.Error == nil) {
			return false
		}
		found = candidate
		return true
	}
	body := io.LimitReader(response.Body, maxAnswer)
	switch mediaType(response.Header.Get("Content-Type")) {
	case "application/json":
		data, err := io.ReadAll(body)
		if err != nil {
			return nil, err
		}
		matches(data)
	case "text/event-stream":
		if err := scanEvents(body, matches); err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("its answer is neither JSON nor an event stream")
	}
	switch {
	case found == nil:
		return nil, errors.New("it never answered")
	case found.Error != nil:
		return nil, fmt.Errorf("it answered error %d: %s", found.Error.Code, found.Error.Message)
	}
	return found.Result, nil
}

// scanEvents reads server-sent events and gives each one's data to each, until each says it is done or
// the stream ends.
func scanEvents(body io.Reader, each func(data []byte) bool) error {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 64<<10), maxAnswer)
	var data [][]byte
	dispatch := func() bool {
		if data == nil {
			return false
		}
		done := each(bytes.Join(data, []byte("\n")))
		data = nil
		return done
	}
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			if dispatch() {
				return nil
			}
			continue
		}
		if value, ok := bytes.CutPrefix(line, []byte("data:")); ok {
			data = append(data, bytes.Clone(bytes.TrimPrefix(value, []byte(" "))))
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	dispatch()
	return nil
}
