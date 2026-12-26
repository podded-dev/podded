package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// How the broker counts each secret's use (ADR 17 §8, #302): per secret and pod, how many requests it
// sent with the secret's value, how many it refused for that secret's placeholder, and when it last
// sent the value. Names, counts and times only, in memory: they start again from zero when the broker
// restarts, and `since` says when they started. The agent reads them with `secret-broker stats`, which
// asks the broker on the loopback address only, where nothing outside its own pod can reach.

// StatsAddress is where the broker answers `secret-broker stats`: its pod's loopback only.
const StatsAddress = "127.0.0.1:3130"

// Stats is what `secret-broker stats` prints.
type Stats struct {
	Since   time.Time           `json:"since"`
	Secrets map[string][]PodUse `json:"secrets"`
}

// PodUse is one pod's use of one secret. LastUsed is null while the value was never sent for it.
type PodUse struct {
	Pod      string     `json:"pod"`
	Injected int64      `json:"injected"`
	Refused  int64      `json:"refused"`
	LastUsed *time.Time `json:"last_used"`
}

type useKey struct{ secret, pod string }

type usage struct {
	mu    sync.Mutex
	since time.Time
	uses  map[useKey]*PodUse
}

func (b *Broker) counts() *usage {
	b.usageOnce.Do(func() {
		b.usage = &usage{since: time.Now().UTC().Truncate(time.Second), uses: map[useKey]*PodUse{}}
	})
	return b.usage
}

// count records what one request did: the value of each of `names` sent (outcome sent), or the
// placeholder of the one secret refused. A refusal of no secret ("-") counts nowhere.
func (u *usage) count(pod, outcome string, names []string) {
	if outcome != "sent" && outcome != "refused_placeholder" {
		return
	}
	now := time.Now().UTC().Truncate(time.Second)
	u.mu.Lock()
	defer u.mu.Unlock()
	for _, name := range names {
		if name == "-" {
			continue
		}
		use := u.uses[useKey{name, pod}]
		if use == nil {
			use = &PodUse{Pod: pod}
			u.uses[useKey{name, pod}] = use
		}
		if outcome == "sent" {
			use.Injected++
			use.LastUsed = &now
		} else {
			use.Refused++
		}
	}
}

func (u *usage) snapshot() Stats {
	u.mu.Lock()
	defer u.mu.Unlock()
	stats := Stats{Since: u.since, Secrets: map[string][]PodUse{}}
	for key, use := range u.uses {
		stats.Secrets[key.secret] = append(stats.Secrets[key.secret], *use)
	}
	for _, uses := range stats.Secrets {
		slices.SortFunc(uses, func(a, b PodUse) int { return strings.Compare(a.Pod, b.Pod) })
	}
	return stats
}

// ServeStats answers `secret-broker stats` on listener, which must be the loopback address only.
func (b *Broker) ServeStats(listener net.Listener) error {
	counts := b.counts()
	server := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != "/stats" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(counts.snapshot())
		}),
		ReadHeaderTimeout: 10 * time.Second,
	}
	return server.Serve(listener)
}

// printStats asks the broker at addr for its counts and prints them as JSON on out.
func printStats(addr string, out io.Writer) error {
	client := &http.Client{Timeout: 10 * time.Second}
	res, err := client.Get("http://" + addr + "/stats")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("the broker answered %s", res.Status)
	}
	_, err = io.Copy(out, res.Body)
	return err
}
