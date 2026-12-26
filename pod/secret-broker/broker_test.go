package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// The tests drive the broker as the egress proxy and a pod do: a CONNECT with the pod's own proxy
// credentials, then HTTPS requests in the tunnel, trusting the bound host's authority only. Upstreams
// are httptest servers that the broker reaches by name.

const boundHost = "api.bound.test"

type testSecret struct {
	name, placeholder, value string
	hosts                    []string
}

var stripeKey = testSecret{"STRIPE_KEY", "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s", "sk_test_51Hx9realvalue", []string{boundHost}}

// One request as an upstream received it.
type received struct {
	method, host, uri string
	header            http.Header
	body              string
}

type world struct {
	t         *testing.T
	dir       string
	addr      string
	statsAddr string // where `secret-broker stats` asks the broker for its counts
	log       *logLines
	public    *testAuthority // what the broker verifies upstreams against, as it would public authorities
	podRoots  *x509.CertPool // the per-host authorities, as the pods trust them
	mu        sync.Mutex
	upstreams map[string]string // "host:443": the httptest server's address
	values    []string          // the values of the secrets written, which no refusal may hold
}

func newWorld(t *testing.T) *world {
	t.Helper()
	w := &world{t: t, dir: t.TempDir(), log: &logLines{}, public: newAuthority(t, "Public test authority", ""),
		podRoots: x509.NewCertPool(), upstreams: map[string]string{}}
	for _, sub := range []string{"pods", "values", "authorities"} {
		if err := os.Mkdir(filepath.Join(w.dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	roots := x509.NewCertPool()
	roots.AddCert(w.public.cert)
	b := &Broker{ConfigDir: w.dir, UpstreamRoots: roots, Dial: w.dial, Log: w.log}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go b.Serve(listener)
	w.addr = listener.Addr().String()
	stats, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { stats.Close() })
	go b.ServeStats(stats)
	w.statsAddr = stats.Addr().String()
	return w
}

// stats is what `secret-broker stats` prints, read back.
func (w *world) stats() Stats {
	w.t.Helper()
	var out strings.Builder
	if err := printStats(w.statsAddr, &out); err != nil {
		w.t.Fatal(err)
	}
	var stats Stats
	if err := json.Unmarshal([]byte(out.String()), &stats); err != nil {
		w.t.Fatalf("stats are not JSON: %v: %q", err, out.String())
	}
	return stats
}

func (w *world) dial(ctx context.Context, network, address string) (net.Conn, error) {
	w.mu.Lock()
	target, ok := w.upstreams[address]
	w.mu.Unlock()
	if !ok {
		return nil, &net.DNSError{Err: "no such host", Name: address, IsNotFound: true}
	}
	return (&net.Dialer{}).DialContext(ctx, network, target)
}

func (w *world) writeJSON(path string, v any) {
	w.t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		w.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(w.dir, path), data, 0o644); err != nil {
		w.t.Fatal(err)
	}
}

// pods writes which secrets each pod's role holds; each pod's token is "token-of-<id>".
func (w *world) pods(holds map[string][]string) {
	pods := map[string]any{}
	for id, names := range holds {
		pods[id] = map[string]any{"token_sha256": sha256Hex("token-of-" + id), "secrets": names}
	}
	w.writeJSON("pods/pods.json", map[string]any{"pods": pods})
}

// secrets writes the applied secrets: each one's placeholder, value and the hosts it applies to.
func (w *world) secrets(secrets ...testSecret) {
	all := map[string]any{}
	for _, s := range secrets {
		all[s.name] = map[string]any{"placeholder": s.placeholder, "value": s.value, "hosts": s.hosts}
		w.values = append(w.values, s.value)
	}
	w.writeJSON("values/values.json", map[string]any{"secrets": all})
}

// bind makes the host's authority, as the agent does, and the pods trust it.
func (w *world) bind(host string) {
	w.t.Helper()
	a := newAuthority(w.t, "Podded secret broker: "+host, host)
	key, err := x509.MarshalPKCS8PrivateKey(a.key)
	if err != nil {
		w.t.Fatal(err)
	}
	base := filepath.Join(w.dir, "authorities", host)
	writePEM(w.t, base+".crt", "CERTIFICATE", a.cert.Raw)
	writePEM(w.t, base+".key", "PRIVATE KEY", key)
	w.podRoots.AddCert(a.cert)
}

// upstream starts a server for host that records what it receives. Its certificate comes from the
// public authority, or from one the broker does not trust.
func (w *world) upstream(host string, trusted bool, handler http.HandlerFunc) <-chan received {
	w.t.Helper()
	got := make(chan received, 10)
	issuer := w.public
	if !trusted {
		issuer = newAuthority(w.t, "Untrusted authority", "")
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got <- received{r.Method, r.Host, r.RequestURI, r.Header.Clone(), string(body)}
		if handler != nil {
			handler(rw, r)
			return
		}
		io.WriteString(rw, "upstream "+r.Host)
	}))
	server.EnableHTTP2 = true
	server.TLS = &tls.Config{Certificates: []tls.Certificate{issuer.issue(w.t, host)}}
	server.StartTLS()
	w.t.Cleanup(server.Close)
	w.mu.Lock()
	w.upstreams[host+":443"] = server.Listener.Addr().String()
	w.mu.Unlock()
	return got
}

// client is what a pod has: the broker as its proxy, with the pod's id and token, and trust in the
// per-host authorities only.
func (w *world) client(pod, token string, http2 bool) *http.Client {
	proxy := &url.URL{Scheme: "http", User: url.UserPassword(pod, token), Host: w.addr}
	return &http.Client{
		Transport: &http.Transport{Proxy: http.ProxyURL(proxy), ForceAttemptHTTP2: http2,
			TLSClientConfig: &tls.Config{RootCAs: w.podRoots}},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Timeout:       10 * time.Second,
	}
}

func (w *world) do(client *http.Client, method, target string, header map[string]string, body string) (*http.Response, string, error) {
	w.t.Helper()
	req, err := http.NewRequest(method, target, strings.NewReader(body))
	if err != nil {
		w.t.Fatal(err)
	}
	if body == "" {
		req.Body = nil
	}
	for name, value := range header {
		req.Header.Set(name, value)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	return res, string(data), err
}

// wantLog waits for the broker's log to hold exactly these lines (without their time), in order.
func (w *world) wantLog(want ...string) {
	w.t.Helper()
	var got []string
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		got = w.log.withoutTime(w.t)
		if strings.Join(got, "\n") == strings.Join(want, "\n") {
			return
		}
	}
	w.t.Fatalf("log:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
}

func expect(t *testing.T, what string, got, want any) {
	t.Helper()
	if got != want {
		t.Fatalf("%s: got %#v, want %#v", what, got, want)
	}
}

func noneReceived(t *testing.T, got <-chan received) {
	t.Helper()
	select {
	case r := <-got:
		t.Fatalf("the upstream received %s %s", r.method, r.uri)
	case <-time.After(100 * time.Millisecond):
	}
}

type logLines struct {
	mu   sync.Mutex
	text strings.Builder
}

func (l *logLines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.text.Write(p)
}

var logTime = regexp.MustCompile(`^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ $`)

func (l *logLines) withoutTime(t *testing.T) []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	var lines []string
	scanner := bufio.NewScanner(strings.NewReader(l.text.String()))
	for scanner.Scan() {
		when, rest, _ := strings.Cut(scanner.Text(), " ")
		if !logTime.MatchString(when + " ") {
			t.Fatalf("a log line does not start with its UTC time: %q", scanner.Text())
		}
		lines = append(lines, rest)
	}
	return lines
}

type testAuthority struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
}

// newAuthority makes a self-signed authority; constrained to a host, as ADR 17 §3 makes them.
func newAuthority(t *testing.T, name, host string) *testAuthority {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		IsCA: true, BasicConstraintsValid: true, MaxPathLenZero: true,
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
	}
	if host != "" {
		template.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		template.PermittedDNSDomainsCritical = true
		template.PermittedDNSDomains = []string{host}
		template.ExcludedDNSDomains = []string{"." + host}
		template.ExcludedIPRanges = []*net.IPNet{{IP: net.IPv4zero.To4(), Mask: net.CIDRMask(0, 32)},
			{IP: net.IPv6zero, Mask: net.CIDRMask(0, 128)}}
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return &testAuthority{cert, key}
}

func (a *testAuthority) issue(t *testing.T, host string) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: host},
		DNSNames: []string{host}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, a.cert, &key.PublicKey, a.key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

func writePEM(t *testing.T, path, kind string, der []byte) {
	t.Helper()
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestAPlaceholderInAHeaderReachesItsBoundHostAsItsValue(t *testing.T) {
	for _, http2 := range []bool{false, true} {
		t.Run(map[bool]string{false: "HTTP/1.1", true: "HTTP/2"}[http2], func(t *testing.T) {
			w := newWorld(t)
			w.bind(boundHost)
			w.secrets(stripeKey)
			w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
			got := w.upstream(boundHost, true, nil)

			res, body, err := w.do(w.client("pod-a", "token-of-pod-a", http2), "GET", "https://"+boundHost+"/v1/charges",
				map[string]string{"Authorization": "Bearer " + stripeKey.placeholder}, "")
			if err != nil {
				t.Fatal(err)
			}
			expect(t, "status", res.StatusCode, 200)
			expect(t, "body", body, "upstream "+boundHost)
			expect(t, "protocol to the broker", res.ProtoMajor, map[bool]int{false: 1, true: 2}[http2])
			r := <-got
			expect(t, "Authorization upstream", r.header.Get("Authorization"), "Bearer "+stripeKey.value)
			w.wantLog("pod=pod-a host=api.bound.test method=GET secret=STRIPE_KEY outcome=sent status=200")
		})
	}
}

func TestARequestWithoutPlaceholderIsSentAsItIs(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	got := w.upstream(boundHost, true, nil)

	// The pod's own credential for the host, forwarding headers it set itself, a query Go would
	// otherwise clean (the semicolon) and a body.
	res, _, err := w.do(w.client("pod-a", "token-of-pod-a", false), "POST", "https://"+boundHost+"/v1/x?a=1;b=2",
		map[string]string{"Authorization": "Bearer its-own-key", "X-Forwarded-For": "10.0.0.7", "Forwarded": "for=10.0.0.7"},
		"name=value")
	if err != nil {
		t.Fatal(err)
	}
	expect(t, "status", res.StatusCode, 200)
	r := <-got
	expect(t, "method", r.method, "POST")
	expect(t, "request target", r.uri, "/v1/x?a=1;b=2")
	expect(t, "Host", r.host, boundHost)
	expect(t, "body", r.body, "name=value")
	expect(t, "Authorization", r.header.Get("Authorization"), "Bearer its-own-key")
	expect(t, "X-Forwarded-For", r.header.Get("X-Forwarded-For"), "10.0.0.7")
	expect(t, "Forwarded", r.header.Get("Forwarded"), "for=10.0.0.7")
	for _, added := range []string{"Via", "X-Forwarded-Host", "X-Forwarded-Proto"} {
		expect(t, added, r.header.Get(added), "")
	}
	w.wantLog("pod=pod-a host=api.bound.test method=POST secret=- outcome=sent status=200")
}

func TestAStreamedResponseArrivesAsItIsSent(t *testing.T) {
	for _, http2 := range []bool{false, true} {
		t.Run(map[bool]string{false: "HTTP/1.1", true: "HTTP/2"}[http2], func(t *testing.T) {
			w := newWorld(t)
			w.bind(boundHost)
			w.secrets(stripeKey)
			w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
			// The second event is sent only once the pod has the first: a broker that held the
			// answer back would never let it through.
			firstArrived := make(chan struct{})
			w.upstream(boundHost, true, func(rw http.ResponseWriter, r *http.Request) {
				rw.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(rw, "data: first\n\n")
				rw.(http.Flusher).Flush()
				select {
				case <-firstArrived:
					io.WriteString(rw, "data: second\n\n")
				case <-time.After(5 * time.Second):
				}
			})

			req, _ := http.NewRequest("GET", "https://"+boundHost+"/v1/events", nil)
			req.Header.Set("Authorization", "Bearer "+stripeKey.placeholder)
			res, err := w.client("pod-a", "token-of-pod-a", http2).Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			events := bufio.NewReader(res.Body)
			first, err := events.ReadString('\n')
			if err != nil {
				t.Fatal(err)
			}
			expect(t, "first event", first, "data: first\n")
			close(firstArrived)
			rest, _ := io.ReadAll(events)
			expect(t, "the rest", string(rest), "\ndata: second\n\n")
			w.wantLog("pod=pod-a host=api.bound.test method=GET secret=STRIPE_KEY outcome=sent status=200")
		})
	}
}

func TestAHostWhoseCertificateDoesNotVerifyIsSentNothing(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	got := w.upstream(boundHost, false, nil)

	res, body, err := w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/v1/charges",
		map[string]string{"Authorization": "Bearer " + stripeKey.placeholder}, "")
	if err != nil {
		t.Fatal(err)
	}
	expect(t, "status", res.StatusCode, 502)
	if !strings.Contains(body, "the certificate of api.bound.test does not verify") || !strings.Contains(body, "Nothing was sent") {
		t.Fatalf("the refusal does not say why: %q", body)
	}
	if strings.Contains(body, stripeKey.value) {
		t.Fatal("the refusal holds the value")
	}
	noneReceived(t, got)
	w.wantLog("pod=pod-a host=api.bound.test method=GET secret=STRIPE_KEY outcome=host_unverified status=502")
}

func TestAHostThatCannotBeReached(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})

	res, body, err := w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/", nil, "")
	if err != nil {
		t.Fatal(err)
	}
	expect(t, "status", res.StatusCode, 502)
	if !strings.Contains(body, "could not reach api.bound.test") {
		t.Fatalf("the refusal does not say why: %q", body)
	}
	w.wantLog("pod=pod-a host=api.bound.test method=GET secret=- outcome=host_unreachable status=502")
}

func TestAToolThatDoesNotTrustTheBrokerIsLogged(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	got := w.upstream(boundHost, true, nil)
	untrusted := "pod=pod-a host=api.bound.test method=CONNECT secret=- outcome=broker_untrusted status=200"

	// A pod's tool that reads only the system's authorities, not the pods' bundle.
	client := w.client("pod-a", "token-of-pod-a", false)
	client.Transport.(*http.Transport).TLSClientConfig.RootCAs = x509.NewCertPool()
	_, _, err := w.do(client, "GET", "https://"+boundHost+"/", map[string]string{"Authorization": "Bearer " + stripeKey.placeholder}, "")
	if err == nil {
		t.Fatal("a tool that does not trust the bound host's authority got an answer")
	}
	noneReceived(t, got)
	w.wantLog(untrusted)

	// A tunnel closed before any handshake (a probe, a client that gave up) is not a tool's distrust.
	conn, err := net.Dial("tcp", w.addr)
	if err != nil {
		t.Fatal(err)
	}
	io.WriteString(conn, "CONNECT "+boundHost+":443 HTTP/1.1\r\nHost: "+boundHost+":443\r\nProxy-Authorization: Basic "+
		base64.StdEncoding.EncodeToString([]byte("pod-a:token-of-pod-a"))+"\r\n\r\n")
	if res, err := http.ReadResponse(bufio.NewReader(conn), nil); err != nil || res.StatusCode != 200 {
		t.Fatalf("CONNECT: %v %v", res, err)
	}
	conn.Close()
	time.Sleep(100 * time.Millisecond)
	w.wantLog(untrusted)

	// OpenSSL's clients (curl, Node.js, Python, git) refuse it in TLS 1.3 with an alert sent in the clear.
	curl, err := exec.LookPath("curl")
	if err != nil {
		t.Skip("no curl to play an OpenSSL client")
	}
	other := filepath.Join(t.TempDir(), "other.pem")
	writePEM(t, other, "CERTIFICATE", newAuthority(t, "Another authority", "").cert.Raw)
	out, err := exec.Command(curl, "-sS", "--max-time", "5", "--tlsv1.3", "--cacert", other, "--proxy",
		"http://pod-a:token-of-pod-a@"+w.addr, "-H", "Authorization: Bearer "+stripeKey.placeholder, "https://"+boundHost+"/").CombinedOutput()
	// 60: the peer's certificate did not verify, whatever words this curl's version prints with it.
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 60 {
		t.Fatalf("curl, trusting another authority: %v %s", err, out)
	}
	noneReceived(t, got)
	w.wantLog(untrusted, untrusted)
}

// connect sends a CONNECT as the egress proxy would, and returns the broker's answer.
func (w *world) connect(target, credentials string) (int, string) {
	w.t.Helper()
	conn, err := net.Dial("tcp", w.addr)
	if err != nil {
		w.t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	request := "CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n"
	if credentials != "" {
		request += "Proxy-Authorization: Basic " + base64.StdEncoding.EncodeToString([]byte(credentials)) + "\r\n"
	}
	io.WriteString(conn, request+"\r\n")
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		w.t.Fatal(err)
	}
	if res.StatusCode == 200 {
		return 200, ""
	}
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(body)
}

func TestOnlyARoutedPodsOwnCredentialsAreAccepted(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	w.upstream(boundHost, true, nil)

	for _, credentials := range []string{"pod-a:token-of-pod-b", "pod-b:token-of-pod-b", ""} {
		status, body := w.connect(boundHost+":443", credentials)
		expect(t, "status with "+credentials, status, 407)
		if !strings.Contains(body, "not the credentials of a pod") {
			t.Fatalf("the refusal does not say why: %q", body)
		}
	}
	w.wantLog("pod=pod-a host=api.bound.test method=CONNECT secret=- outcome=bad_credentials status=407",
		"pod=- host=api.bound.test method=CONNECT secret=- outcome=bad_credentials status=407",
		"pod=- host=api.bound.test method=CONNECT secret=- outcome=bad_credentials status=407")
}

func TestOnlyTheBoundHostsOfThePodsSecretsAreDecrypted(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.bind("api.other.test")
	other := testSecret{"OTHER_KEY", "podded_placeholder_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "other-value", []string{"api.other.test"}}
	w.secrets(stripeKey, other)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}, "pod-b": {"OTHER_KEY"}})

	for _, target := range []string{"api.other.test:443", "api.unbound.test:443", boundHost + ":8443"} {
		status, body := w.connect(target, "pod-a:token-of-pod-a")
		expect(t, "status for "+target, status, 403)
		if !strings.Contains(body, "no application secret this pod's role holds is bound to") {
			t.Fatalf("the refusal does not say why: %q", body)
		}
	}
	w.wantLog("pod=pod-a host=api.other.test method=CONNECT secret=- outcome=refused_host status=403",
		"pod=pod-a host=api.unbound.test method=CONNECT secret=- outcome=refused_host status=403",
		"pod=pod-a host=api.bound.test method=CONNECT secret=- outcome=refused_host status=403")
}

// refused sends one request in a tunnel to the bound host and expects a 403 that says why.
func (w *world) refused(req *http.Request, why string) {
	w.t.Helper()
	res, err := w.client("pod-a", "token-of-pod-a", false).Do(req)
	if err != nil {
		w.t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	expect(w.t, "status", res.StatusCode, 403)
	if !strings.Contains(string(body), why) {
		w.t.Fatalf("the refusal does not say %q: %q", why, body)
	}
	for _, value := range w.values {
		if strings.Contains(string(body), value) {
			w.t.Fatal("the refusal holds a value")
		}
	}
}

func TestARequestForAnotherHostInTheTunnelIsRefused(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	got := w.upstream(boundHost, true, nil)

	// A shared front end (a CDN) would deliver it to the site the Host names.
	req, _ := http.NewRequest("GET", "https://"+boundHost+"/", nil)
	req.Host = "attacker.test"
	req.Header.Set("Authorization", "Bearer "+stripeKey.placeholder)
	w.refused(req, "this connection is for api.bound.test, not attacker.test")
	noneReceived(t, got)
	w.wantLog("pod=pod-a host=api.bound.test method=GET secret=- outcome=refused_host status=403")
}

func TestTraceIsRefused(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	got := w.upstream(boundHost, true, nil)

	// A server may read a method in any case.
	for _, method := range []string{"TRACE", "TRACK", "trace"} {
		req, _ := http.NewRequest(method, "https://"+boundHost+"/", nil)
		req.Header.Set("Authorization", "Bearer "+stripeKey.placeholder)
		w.refused(req, method+" is never sent to a bound host")
	}
	noneReceived(t, got)
	w.wantLog("pod=pod-a host=api.bound.test method=TRACE secret=- outcome=refused_method status=403",
		"pod=pod-a host=api.bound.test method=TRACK secret=- outcome=refused_method status=403",
		"pod=pod-a host=api.bound.test method=trace secret=- outcome=refused_method status=403")
}

func TestAPlaceholderInThePathOrQueryIsRefused(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	got := w.upstream(boundHost, true, nil)

	// As sent, or %-encoded, even beside an escape that is not one.
	for _, target := range []string{"/v1/" + stripeKey.placeholder, "/v1?key=" + stripeKey.placeholder,
		"/v1?key=podded%5Fplaceholder%5Fk3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s",
		"/v1?bad=%zz&key=%70odded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s"} {
		req, _ := http.NewRequest("GET", "https://"+boundHost+"/", nil)
		req.URL.Opaque = target
		w.refused(req, "a placeholder is swapped in request headers only")
	}
	noneReceived(t, got)
	line := "pod=pod-a host=api.bound.test method=GET secret=- outcome=refused_in_url status=403"
	w.wantLog(line, line, line, line)
}

func TestOnlyTheWholePlaceholderOfASecretHeldAndBoundHereIsSwapped(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.bind("api.other.test")
	notHeld := testSecret{"OTHER_KEY", "podded_placeholder_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "other-value", []string{boundHost}}
	elsewhere := testSecret{"ELSEWHERE_KEY", "podded_placeholder_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "elsewhere-value", []string{"api.other.test"}}
	w.secrets(stripeKey, notHeld, elsewhere)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY", "ELSEWHERE_KEY"}, "pod-b": {"OTHER_KEY"}})
	got := w.upstream(boundHost, true, nil)

	unknown := "the whole placeholder of an application secret"
	for _, c := range []struct{ header, why string }{
		{"Bearer " + notHeld.placeholder,
			"this pod's role does not hold OTHER_KEY, so its placeholder is never swapped in a request to api.bound.test"},
		{"Bearer " + elsewhere.placeholder, "ELSEWHERE_KEY is not bound to api.bound.test"},
		{"Bearer " + stripeKey.placeholder[:len(stripeKey.placeholder)-1], unknown},
		{"Bearer " + stripeKey.placeholder + "x", unknown},
		{"Bearer podded_placeholder_cccccccccccccccccccccccccccccccc", unknown},
	} {
		req, _ := http.NewRequest("GET", "https://"+boundHost+"/", nil)
		req.Header.Set("Authorization", c.header)
		w.refused(req, c.why)
	}
	// One refused placeholder refuses the whole request, even with a good one beside it.
	req, _ := http.NewRequest("GET", "https://"+boundHost+"/", nil)
	req.Header.Set("Authorization", "Bearer "+stripeKey.placeholder)
	req.Header.Set("X-Other", notHeld.placeholder)
	w.refused(req, "this pod's role does not hold OTHER_KEY")
	noneReceived(t, got)

	// Several placeholders in one value, and in several headers: each one is swapped.
	res, _, err := w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/",
		map[string]string{"Authorization": stripeKey.placeholder + ":" + stripeKey.placeholder, "X-Key": stripeKey.placeholder}, "")
	if err != nil {
		t.Fatal(err)
	}
	expect(t, "status", res.StatusCode, 200)
	r := <-got
	expect(t, "Authorization", r.header.Get("Authorization"), stripeKey.value+":"+stripeKey.value)
	expect(t, "X-Key", r.header.Get("X-Key"), stripeKey.value)

	refused := "pod=pod-a host=api.bound.test method=GET secret=%s outcome=refused_placeholder status=403"
	w.wantLog(fmt.Sprintf(refused, "OTHER_KEY"), fmt.Sprintf(refused, "ELSEWHERE_KEY"), fmt.Sprintf(refused, "-"),
		fmt.Sprintf(refused, "-"), fmt.Sprintf(refused, "-"), fmt.Sprintf(refused, "OTHER_KEY"),
		"pod=pod-a host=api.bound.test method=GET secret=STRIPE_KEY outcome=sent status=200")
}

func TestAReplacedValueIsSentAtOnceAndARemovedSecretNoMore(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	got := w.upstream(boundHost, true, nil)
	// One client: its requests share one tunnel.
	client := w.client("pod-a", "token-of-pod-a", false)
	header := map[string]string{"Authorization": stripeKey.placeholder}

	w.do(client, "GET", "https://"+boundHost+"/", header, "")
	expect(t, "first value", (<-got).header.Get("Authorization"), stripeKey.value)
	replaced := stripeKey
	replaced.value = "sk_test_replaced"
	w.secrets(replaced)
	w.do(client, "GET", "https://"+boundHost+"/", header, "")
	expect(t, "replaced value", (<-got).header.Get("Authorization"), "sk_test_replaced")
	w.secrets()
	res, _, _ := w.do(client, "GET", "https://"+boundHost+"/", header, "")
	expect(t, "status once removed", res.StatusCode, 403)
	noneReceived(t, got)
}

func TestAConnectionThatSendsNothingIsNotLogged(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	w.upstream(boundHost, true, nil)

	// The egress proxy's probes of its peer.
	for range 3 {
		conn, err := net.Dial("tcp", w.addr)
		if err != nil {
			t.Fatal(err)
		}
		conn.Close()
	}
	w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/", nil, "")
	w.wantLog("pod=pod-a host=api.bound.test method=GET secret=- outcome=sent status=200")
}

func TestAHostWithoutItsAuthorityIsNotDecrypted(t *testing.T) {
	w := newWorld(t)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})

	status, body := w.connect(boundHost+":443", "pod-a:token-of-pod-a")
	expect(t, "status", status, 403)
	if !strings.Contains(body, "no certificate authority for api.bound.test") {
		t.Fatalf("the refusal does not say why: %q", body)
	}
	w.wantLog("pod=pod-a host=api.bound.test method=CONNECT secret=- outcome=refused_host status=403")
}

func TestAConfigurationThatIsNotValidIsNotUsed(t *testing.T) {
	with := func(change func(s *testSecret)) []testSecret {
		bad := stripeKey
		change(&bad)
		return []testSecret{bad}
	}
	twin := stripeKey
	twin.name = "STRIPE_KEY_COPY"
	for what, secrets := range map[string][]testSecret{
		"a value with a space":          with(func(s *testSecret) { s.value = "sk test" }),
		"a value with a line break":     with(func(s *testSecret) { s.value = "sk\r\nX-Injected: 1" }),
		"a placeholder of another form": with(func(s *testSecret) { s.placeholder = "podded_placeholder_short" }),
		"a host that is not one":        with(func(s *testSecret) { s.hosts = []string{"../api.bound.test"} }),
		"a name that is not one":        with(func(s *testSecret) { s.name = "STRIPE KEY" }),
		"a placeholder given twice":     {stripeKey, twin},
	} {
		t.Run(what, func(t *testing.T) {
			w := newWorld(t)
			w.bind(boundHost)
			w.secrets(secrets...)
			w.pods(map[string][]string{"pod-a": {"STRIPE_KEY", "STRIPE KEY"}})
			got := w.upstream(boundHost, true, nil)

			status, _ := w.connect(boundHost+":443", "pod-a:token-of-pod-a")
			expect(t, "status", status, 407)
			noneReceived(t, got)
		})
	}
}

func TestTheBrokerOnlyOpensTunnels(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	w.upstream(boundHost, true, nil)

	// A plain-HTTP proxy request, with the pod's own credentials.
	req, _ := http.NewRequest("GET", "http://"+w.addr+"/", nil)
	req.Header.Set("Proxy-Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("pod-a:token-of-pod-a")))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	expect(t, "status", res.StatusCode, 405)
	w.wantLog()
}

func TestTheLeafNamesTheBoundHostOnlyForSevenDaysAndFollowsItsAuthority(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	w.secrets(stripeKey)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}})
	w.upstream(boundHost, true, nil)
	leaf := func() *x509.Certificate {
		t.Helper()
		// A new client, so a new tunnel and a new handshake.
		res, _, err := w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/", nil, "")
		if err != nil {
			t.Fatal(err)
		}
		return res.TLS.PeerCertificates[0]
	}

	first := leaf()
	expect(t, "names", strings.Join(first.DNSNames, ","), boundHost)
	expect(t, "lifetime", first.NotAfter.Sub(first.NotBefore), 7*24*time.Hour)
	if since := time.Since(first.NotBefore); since < 59*time.Minute || since > 61*time.Minute {
		t.Fatalf("the leaf is valid from %s ago, not one hour", since)
	}
	if key, ok := first.PublicKey.(*ecdsa.PublicKey); !ok || key.Curve != elliptic.P256() {
		t.Fatalf("the leaf's key is %T, not P-256", first.PublicKey)
	}
	expect(t, "the same leaf for the next tunnel", string(leaf().Raw), string(first.Raw))

	// The agent makes the host's authority again (its Secret was lost): the next tunnel's leaf is the
	// new authority's, which the pods trust once they restart.
	w.bind(boundHost)
	if string(leaf().AuthorityKeyId) == string(first.AuthorityKeyId) {
		t.Fatal("the leaf still comes from the authority that was replaced")
	}
}

func TestTheBrokerCountsEachSecretsUseByPod(t *testing.T) {
	w := newWorld(t)
	w.bind(boundHost)
	notHeld := testSecret{"OTHER_KEY", "podded_placeholder_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "other-value", []string{boundHost}}
	w.secrets(stripeKey, notHeld)
	w.pods(map[string][]string{"pod-a": {"STRIPE_KEY"}, "pod-b": {"STRIPE_KEY", "OTHER_KEY"}})
	got := w.upstream(boundHost, true, nil)
	before := time.Now().UTC().Truncate(time.Second)

	empty := w.stats()
	if empty.Since.Before(before.Add(-time.Minute)) || empty.Since.After(time.Now()) {
		t.Fatalf("since: %v, not when the broker started", empty.Since)
	}
	expect(t, "secrets before any request", len(empty.Secrets), 0)

	header := map[string]string{"Authorization": "Bearer " + stripeKey.placeholder}
	for range 2 {
		w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/", header, "")
		<-got
	}
	w.do(w.client("pod-b", "token-of-pod-b", true), "POST", "https://"+boundHost+"/", header, "{}")
	<-got
	// A refused placeholder counts against the secret it is of; one of no secret, and a request with
	// no placeholder, count nowhere.
	w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/",
		map[string]string{"Authorization": "Bearer " + notHeld.placeholder}, "")
	w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/",
		map[string]string{"Authorization": "Bearer podded_placeholder_cccccccccccccccccccccccccccccccc"}, "")
	w.do(w.client("pod-a", "token-of-pod-a", false), "GET", "https://"+boundHost+"/", nil, "")
	<-got

	stats := w.stats()
	expect(t, "since", stats.Since, empty.Since)
	used := func(name, pod string) PodUse {
		for _, use := range stats.Secrets[name] {
			if use.Pod == pod {
				return use
			}
		}
		t.Fatalf("no use of %s by %s in %+v", name, pod, stats.Secrets)
		return PodUse{}
	}
	expect(t, "secrets", len(stats.Secrets), 2)
	expect(t, "pods of STRIPE_KEY", len(stats.Secrets["STRIPE_KEY"]), 2)
	expect(t, "first pod listed", stats.Secrets["STRIPE_KEY"][0].Pod, "pod-a")
	for _, pod := range []string{"pod-a", "pod-b"} {
		use := used("STRIPE_KEY", pod)
		if use.LastUsed == nil || use.LastUsed.Before(before) || use.LastUsed.After(time.Now()) {
			t.Fatalf("last used by %s: %v", pod, use.LastUsed)
		}
	}
	expect(t, "injected for pod-a", used("STRIPE_KEY", "pod-a").Injected, int64(2))
	expect(t, "refused for pod-a", used("STRIPE_KEY", "pod-a").Refused, int64(0))
	expect(t, "injected for pod-b", used("STRIPE_KEY", "pod-b").Injected, int64(1))
	refused := used("OTHER_KEY", "pod-a")
	expect(t, "refused OTHER_KEY", refused.Refused, int64(1))
	expect(t, "injected OTHER_KEY", refused.Injected, int64(0))
	if refused.LastUsed != nil {
		t.Fatalf("a secret never injected has a last use: %v", refused.LastUsed)
	}
	for _, value := range w.values {
		if strings.Contains(fmt.Sprint(stats), value) {
			t.Fatal("the stats hold a value")
		}
	}
}
