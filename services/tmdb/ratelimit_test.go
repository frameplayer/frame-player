package main

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func TestLimiterSpendsTheBurstThenRefillsAtTheRate(t *testing.T) {
	l := newLimiter(2, 3)
	now := time.Unix(1_700_000_000, 0)
	for i := 0; i < 3; i++ {
		if !l.allow("192.0.2.1", now) {
			t.Fatalf("request %d of the burst refused", i+1)
		}
	}
	if l.allow("192.0.2.1", now) {
		t.Fatal("a request past the burst was let through")
	}
	// Another client is not charged for the first one's requests.
	if !l.allow("192.0.2.2", now) {
		t.Fatal("a second client was refused for the first one's burst")
	}
	// Half a second at 2/s is one request again, and no more.
	now = now.Add(500 * time.Millisecond)
	if !l.allow("192.0.2.1", now) {
		t.Fatal("the bucket did not refill")
	}
	if l.allow("192.0.2.1", now) {
		t.Fatal("the bucket refilled more than the rate allows")
	}
	// A long pause refills to the burst, never past it.
	now = now.Add(time.Hour)
	for i := 0; i < 3; i++ {
		if !l.allow("192.0.2.1", now) {
			t.Fatalf("request %d after a pause refused", i+1)
		}
	}
	if l.allow("192.0.2.1", now) {
		t.Fatal("a pause refilled the bucket past its burst")
	}
}

func TestLimiterForgetsFullBucketsWhenCrowded(t *testing.T) {
	l := newLimiter(1, 1)
	now := time.Unix(1_700_000_000, 0)
	for i := 0; i < maxTracked; i++ {
		l.allow("198.51.100."+strconv.Itoa(i), now)
	}
	// An hour later every bucket is full again, so a new address prunes them all.
	l.allow("203.0.113.9", now.Add(time.Hour))
	if n := l.tracked(); n != 1 {
		t.Fatalf("tracked %d addresses after the prune, want 1", n)
	}
}

func TestClientAddrTrustsTheHeaderOnlyWhenTold(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/3/search/movie", nil)
	r.RemoteAddr = "127.0.0.1:41234"
	r.Header.Set("X-Forwarded-For", "203.0.113.7, 10.0.0.1")
	if got := clientAddr(r, false); got != "127.0.0.1" {
		t.Fatalf("untrusted: %q", got)
	}
	if got := clientAddr(r, true); got != "203.0.113.7" {
		t.Fatalf("trusted: %q", got)
	}
	r.Header.Del("X-Forwarded-For")
	if got := clientAddr(r, true); got != "127.0.0.1" {
		t.Fatalf("trusted without the header: %q", got)
	}
}

// End to end through the JSON route: a client over its budget is answered 429
// before anything is sent upstream, and an answer from the cache is never charged.
func TestServeJSONRefusesAClientOverItsBudget(t *testing.T) {
	upstream := 0
	tmdb := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		upstream++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":[]}`))
	}))
	defer tmdb.Close()

	s := &server{
		key:    "k",
		json:   newJSONCache(100),
		client: tmdb.Client(),
		slots:  make(chan struct{}, 4),
		limit:  newLimiter(0.0001, 2),
	}
	// Point the upstream at the test server by rewriting the request's host.
	s.client.Transport = rewriteTo(tmdb.URL)

	ask := func(path, addr string) int {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.RemoteAddr = addr + ":5000"
		w := httptest.NewRecorder()
		s.serveJSON(w, r)
		return w.Code
	}
	if c := ask("/3/search/movie?query=a", "192.0.2.10"); c != http.StatusOK {
		t.Fatalf("first miss: %d", c)
	}
	if c := ask("/3/search/movie?query=b", "192.0.2.10"); c != http.StatusOK {
		t.Fatalf("second miss: %d", c)
	}
	if c := ask("/3/search/movie?query=c", "192.0.2.10"); c != http.StatusTooManyRequests {
		t.Fatalf("third miss over the budget: %d", c)
	}
	// A cached answer costs TMDB nothing and is served to a client over its budget.
	if c := ask("/3/search/movie?query=a", "192.0.2.10"); c != http.StatusOK {
		t.Fatalf("cached answer over the budget: %d", c)
	}
	// Another client has its own budget.
	if c := ask("/3/search/movie?query=d", "192.0.2.11"); c != http.StatusOK {
		t.Fatalf("another client: %d", c)
	}
	if upstream != 3 {
		t.Fatalf("upstream asked %d times, want 3", upstream)
	}
	if s.limited.Load() != 1 {
		t.Fatalf("limited counted %d, want 1", s.limited.Load())
	}
}

type rewrite struct {
	base string
	next http.RoundTripper
}

func (rw rewrite) RoundTrip(r *http.Request) (*http.Response, error) {
	u := *r.URL
	target, _ := http.NewRequest(r.Method, rw.base+u.Path+"?"+u.RawQuery, nil)
	target = target.WithContext(r.Context())
	return rw.next.RoundTrip(target)
}

func rewriteTo(base string) http.RoundTripper {
	return rewrite{base: base, next: http.DefaultTransport}
}
