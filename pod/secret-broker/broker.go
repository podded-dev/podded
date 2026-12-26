package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Broker is the secret broker (ADR 17). The egress proxy sends it a routed pod's CONNECT to a bound
// host, with the pod's own credentials; the broker decrypts the tunnel with a leaf from that host's
// authority, swaps placeholders for values in each request's headers, and sends the request on in a
// new TLS connection to the real host, verified against public authorities.
type Broker struct {
	// ConfigDir holds the pods, the values and the authorities (see config.go).
	ConfigDir string
	// UpstreamRoots verify the real hosts; nil is the image's public authorities.
	UpstreamRoots *x509.CertPool
	// Dial opens connections to the real hosts; nil is a plain dialer.
	Dial func(ctx context.Context, network, address string) (net.Conn, error)
	// Log gets one line per request to a bound host (stdout).
	Log io.Writer

	logMu     sync.Mutex
	leaves    leafCache
	proxy     *httputil.ReverseProxy
	usageOnce sync.Once
	usage     *usage // each secret's use by pod (stats.go)
}

// Serve accepts the egress proxy's CONNECTs on listener until it is closed.
func (b *Broker) Serve(listener net.Listener) error {
	b.proxy = b.newProxy()
	b.counts() // counting starts now
	tunnels := &tunnelListener{conns: make(chan net.Conn), closed: make(chan struct{}), addr: listener.Addr()}
	defer tunnels.Close()
	inner := &http.Server{
		Handler: http.HandlerFunc(b.forward),
		// Every connection this server gets is a tunnel's, which connect made.
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, tunnelKey{}, c.(*tls.Conn).NetConn().(*tunnelConn).tunnel)
		},
		// Newer curl checks the leaf once the handshake is over, then drops the tunnel at once, without
		// a request. A client that closes a spare connection does so later, when it has been idle.
		ConnState: func(c net.Conn, state http.ConnState) {
			raw := c.(*tls.Conn).NetConn().(*tunnelConn)
			switch state {
			case http.StateActive:
				raw.served.Store(true)
			case http.StateClosed:
				if !raw.served.Load() && time.Since(raw.decrypted) < 10*time.Second {
					b.logUntrusted(raw.tunnel.pod, raw.tunnel.host)
				}
			}
		},
	}
	go inner.Serve(tunnels)
	outer := &http.Server{
		Handler:           http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { b.connect(w, r, tunnels) }),
		ReadHeaderTimeout: 30 * time.Second,
	}
	return outer.Serve(listener)
}

// A tunnel: the pod it is for, and the bound host it was opened to.
type tunnel struct{ pod, host string }

type tunnelKey struct{}

// tunnelOf is the tunnel a request inside one came through.
func tunnelOf(r *http.Request) tunnel { return r.Context().Value(tunnelKey{}).(tunnel) }

// The start of every refusal's text.
const blocked = "Blocked by Podded's secret broker: "

func (b *Broker) connect(w http.ResponseWriter, r *http.Request, tunnels *tunnelListener) {
	if r.Method != http.MethodConnect {
		refuse(w, http.StatusMethodNotAllowed, "Podded's secret broker only opens tunnels (CONNECT), for the egress proxy.")
		return
	}
	cfg := b.config()
	host, port, _ := net.SplitHostPort(r.Host)
	host = strings.ToLower(host)
	pod, ok := cfg.authenticate(r.Header.Get("Proxy-Authorization"))
	if !ok {
		w.Header().Set("Proxy-Authenticate", `Basic realm="podded secret broker"`)
		b.refuseConnect(w, pod, host, "bad_credentials", http.StatusProxyAuthRequired,
			blocked+"these are not the credentials of a pod that holds an application secret.")
		return
	}
	// Only a host bound to a secret the pod's role holds, so that a routing mistake in the egress
	// proxy cannot make the broker decrypt anything else.
	if port != "443" || !cfg.routes(tunnel{pod, host}) {
		b.refuseConnect(w, pod, host, "refused_host", http.StatusForbidden, fmt.Sprintf(blocked+
			"no application secret this pod's role holds is bound to %s, on port 443.", host))
		return
	}
	leaf, err := b.leaves.get(b.ConfigDir, host)
	if err != nil {
		fmt.Fprintln(os.Stderr, "secret broker:", err)
		b.refuseConnect(w, pod, host, "refused_host", http.StatusForbidden, fmt.Sprintf(blocked+
			"it has no certificate authority for %s yet. The agent makes it with the secret: try again in a minute.", host))
		return
	}
	conn, buffered, err := http.NewResponseController(w).Hijack()
	if err != nil {
		return
	}
	if _, err := io.WriteString(conn, "HTTP/1.1 200 Connection established\r\n\r\n"); err != nil {
		conn.Close()
		return
	}
	reader := io.Reader(conn)
	if n := buffered.Reader.Buffered(); n > 0 {
		early, _ := buffered.Reader.Peek(n)
		reader = io.MultiReader(bytes.NewReader(bytes.Clone(early)), conn)
	}
	raw := &tunnelConn{Conn: conn, reader: reader, tunnel: tunnel{pod, host}, handshaking: true}
	decrypted := tls.Server(raw, &tls.Config{
		Certificates: []tls.Certificate{*leaf}, NextProtos: []string{"h2", "http/1.1"}, MinVersion: tls.VersionTLS12,
	})
	// The handshake here rather than in the server that reads the requests, so that a tool which does
	// not trust the bound host's authority is a log line: it gets a certificate error, never an answer.
	decrypted.SetDeadline(time.Now().Add(30 * time.Second))
	if err := decrypted.Handshake(); err != nil {
		if untrusted(err, raw.last) {
			b.logUntrusted(pod, host)
		} else if !errors.Is(err, io.EOF) {
			fmt.Fprintf(os.Stderr, "secret broker: TLS handshake with pod %s for %s: %v\n", field(pod), host, err)
		}
		decrypted.Close()
		return
	}
	decrypted.SetDeadline(time.Time{})
	raw.handshaking, raw.decrypted = false, time.Now()
	tunnels.add(decrypted)
}

// logUntrusted logs a tool in the pod that refused the leaf: it sent nothing, and the tunnel's line
// says so, with a hint on stderr.
func (b *Broker) logUntrusted(pod, host string) {
	b.logLine(pod, host, http.MethodConnect, "-", "broker_untrusted", http.StatusOK)
	fmt.Fprintf(os.Stderr, "secret broker: a tool in pod %s does not trust the certificate for %s, so nothing "+
		"was sent. It must read the pod's trust bundle, ~/.pod/trust.pem: the docs' Troubleshooting entry "+
		"\"Certificate errors on a bound host\" gives the variable each tool reads.\n",
		field(pod), field(host))
}

// The alerts a TLS client sends when it does not trust the certificate it got, by code (RFC 8446 §6.2),
// with Go's text for them.
var distrustAlerts = map[byte]string{42: "bad certificate", 43: "unsupported certificate", 44: "revoked certificate",
	45: "expired certificate", 46: "unknown certificate", 48: "unknown certificate authority"}

// untrusted tells whether a handshake failed because the pod's client refused the broker's leaf: Go
// reads the client's alert, or, when OpenSSL sends it in the clear in TLS 1.3 (before it encrypts
// anything), fails to decrypt it. `last` is what the client sent last: then that alert's record.
func untrusted(err error, last []byte) bool {
	var remote *net.OpError
	if errors.As(err, &remote) && remote.Op == "remote error" {
		for _, text := range distrustAlerts {
			if remote.Err.Error() == "tls: "+text {
				return true
			}
		}
		return false
	}
	// A record: type alert (21), version 3.x, length 2; then level fatal (2) and the alert's code.
	if len(last) == 7 && last[0] == 21 && last[1] == 3 && last[3] == 0 && last[4] == 2 && last[5] == 2 {
		_, ok := distrustAlerts[last[6]]
		return ok
	}
	return false
}

func (b *Broker) refuseConnect(w http.ResponseWriter, pod, host, outcome string, status int, text string) {
	refuse(w, status, text)
	b.logLine(pod, host, http.MethodConnect, "-", outcome, status)
}

// What one request becomes in the log and the counts: the secrets swapped in (or the one refused), and
// its outcome.
type logEntry struct {
	names   []string
	outcome string
}

// secrets is the log line's `secret`: their names, or "-".
func (e *logEntry) secrets() string {
	if len(e.names) == 0 {
		return "-"
	}
	return strings.Join(e.names, ",")
}

type entryKey struct{}

func (b *Broker) forward(w http.ResponseWriter, r *http.Request) {
	t := tunnelOf(r)
	recorder := &statusRecorder{ResponseWriter: w}
	entry := &logEntry{outcome: "sent"}
	// Deferred: a stream the upstream breaks ends the handler with a panic (http.ErrAbortHandler).
	defer func() {
		b.logLine(t.pod, t.host, r.Method, entry.secrets(), entry.outcome, recorder.status())
		b.counts().count(t.pod, entry.outcome, entry.names)
	}()

	switch {
	// A server that answers them sends the request back, headers included. Some read a method in any case.
	case strings.EqualFold(r.Method, "TRACE") || strings.EqualFold(r.Method, "TRACK"):
		entry.outcome = "refused_method"
		refuse(recorder, http.StatusForbidden, fmt.Sprintf(blocked+"%s is never sent to a bound host, "+
			"since the answer would hold the request's headers.", field(r.Method)))
		return
	// Otherwise a shared front end (a CDN) could deliver a request with the value to another site.
	case !strings.EqualFold(r.Host, t.host) && !strings.EqualFold(r.Host, t.host+":443"):
		entry.outcome = "refused_host"
		refuse(recorder, http.StatusForbidden, fmt.Sprintf(blocked+"this connection is for %s, not %s. "+
			"Open a connection to each host you send requests to.", t.host, field(r.Host)))
		return
	case placeholderInURL(r):
		entry.outcome = "refused_in_url"
		refuse(recorder, http.StatusForbidden, blocked+"a placeholder is swapped in request headers only "+
			"(such as Authorization), never in the path or the query string. Send it in a header.")
		return
	}

	names, refused := b.config().swap(r.Header, t)
	if refused != nil {
		entry.names, entry.outcome = []string{refused.secret}, "refused_placeholder"
		refuse(recorder, http.StatusForbidden, blocked+refused.text)
		return
	}
	entry.names = names
	b.proxy.ServeHTTP(recorder, r.WithContext(context.WithValue(r.Context(), entryKey{}, entry)))
}

// placeholderInURL finds the placeholder prefix in the request's target, as sent or with each of its
// %-escapes decoded (one that is not an escape stays as it is, as a lenient server would read it).
func placeholderInURL(r *http.Request) bool {
	target := r.RequestURI
	var decoded strings.Builder
	for i := 0; i < len(target); i++ {
		if target[i] == '%' && i+2 < len(target) {
			if b, err := hex.DecodeString(target[i+1 : i+3]); err == nil {
				decoded.WriteByte(b[0])
				i += 2
				continue
			}
		}
		decoded.WriteByte(target[i])
	}
	return strings.Contains(target, placeholderPrefix) || strings.Contains(decoded.String(), placeholderPrefix)
}

func (b *Broker) newProxy() *httputil.ReverseProxy {
	dial := b.Dial
	if dial == nil {
		dial = (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	}
	return &httputil.ReverseProxy{
		// The request goes on as the pod sent it: ReverseProxy drops the forwarding headers a client
		// set and the query parameters it cannot parse, so both are put back. It adds no header.
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "https"
			pr.Out.URL.Host = tunnelOf(pr.In).host
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
			for _, name := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"} {
				if values, ok := pr.In.Header[name]; ok {
					pr.Out.Header[name] = values
				}
			}
		},
		Transport: &http.Transport{
			DialContext:     dial,
			TLSClientConfig: &tls.Config{RootCAs: b.UpstreamRoots, MinVersion: tls.VersionTLS12},
			// Without it the transport would ask for gzip and unpack the answer: the request and the
			// response would not be the pod's and the host's.
			DisableCompression:  true,
			ForceAttemptHTTP2:   true,
			TLSHandshakeTimeout: 30 * time.Second,
			IdleConnTimeout:     90 * time.Second,
		},
		// Each write is passed on as it comes: server-sent events, streamed answers.
		FlushInterval: -1,
		ErrorHandler:  b.upstreamError,
	}
}

func (b *Broker) upstreamError(w http.ResponseWriter, r *http.Request, err error) {
	entry := r.Context().Value(entryKey{}).(*logEntry)
	host := tunnelOf(r).host
	var unverified *tls.CertificateVerificationError
	if errors.As(err, &unverified) {
		entry.outcome = "host_unverified"
		refuse(w, http.StatusBadGateway, fmt.Sprintf("Podded's secret broker did not send this request: "+
			"the certificate of %s does not verify against public authorities (%v). Nothing was sent.", host, unverified.Err))
		return
	}
	entry.outcome = "host_unreachable"
	refuse(w, http.StatusBadGateway, fmt.Sprintf("Podded's secret broker could not reach %s: %v", host, err))
}

// refuse answers with a short text saying what was wrong, and never a value.
func refuse(w http.ResponseWriter, status int, text string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	io.WriteString(w, text+"\n")
}

// The pod, the host and the method of a log line come from the request: anything but a name, a host
// or a method is logged as "-". The secrets' names are the configuration's, which readConfig checks.
var logField = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,253}$`)

func field(text string) string {
	if !logField.MatchString(text) {
		return "-"
	}
	return text
}

// logLine writes one request's line (ADR 17 §8). Never a header, a path, a query string or a body.
func (b *Broker) logLine(pod, host, method, secrets, outcome string, status int) {
	line := fmt.Sprintf("%s pod=%s host=%s method=%s secret=%s outcome=%s status=%d\n",
		time.Now().UTC().Format("2006-01-02T15:04:05Z"), field(pod), field(host), field(method), secrets, outcome, status)
	b.logMu.Lock()
	defer b.logMu.Unlock()
	io.WriteString(b.Log, line)
}

// statusRecorder keeps the status the pod got, for the log line. Flush and Unwrap keep streaming and
// upgrades working through it.
type statusRecorder struct {
	http.ResponseWriter
	code int
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.code == 0 && (code >= 200 || code == http.StatusSwitchingProtocols) {
		s.code = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(p []byte) (int, error) {
	if s.code == 0 {
		s.code = http.StatusOK
	}
	return s.ResponseWriter.Write(p)
}

func (s *statusRecorder) Flush() {
	if flusher, ok := s.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func (s *statusRecorder) status() int {
	if s.code == 0 {
		return http.StatusOK
	}
	return s.code
}

// tunnelConn is a hijacked CONNECT: what the proxy sent early is read first. During the handshake it
// keeps the last 7 bytes the pod sent: an alert's record, when the pod's client refuses the leaf. Then
// it holds when the handshake ended and whether a request came, for the server's ConnState.
type tunnelConn struct {
	net.Conn
	reader      io.Reader
	tunnel      tunnel
	handshaking bool
	last        []byte
	decrypted   time.Time
	served      atomic.Bool
}

func (c *tunnelConn) Read(p []byte) (int, error) {
	n, err := c.reader.Read(p)
	if c.handshaking && n > 0 {
		c.last = append(c.last, p[:n]...)
		c.last = c.last[max(0, len(c.last)-7):]
	}
	return n, err
}

// tunnelListener hands the decrypted tunnels to the server that reads their requests.
type tunnelListener struct {
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
	addr   net.Addr
}

func (l *tunnelListener) Accept() (net.Conn, error) {
	select {
	case conn := <-l.conns:
		return conn, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *tunnelListener) add(conn net.Conn) {
	select {
	case l.conns <- conn:
	case <-l.closed:
		conn.Close()
	}
}

func (l *tunnelListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}

func (l *tunnelListener) Addr() net.Addr { return l.addr }
