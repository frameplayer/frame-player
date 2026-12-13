package main

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// A budget per client address for the requests that reach TMDB.
//
// TMDB's ~50 requests a second are per *IP*, and every player shares this
// service's one address, so a single client asking fast enough — a script, or a
// player looking up covers for a long list at once — could spend the whole of it
// and leave everybody else's catalog answering 429. Only a cache miss is counted:
// an answer from the cache costs TMDB nothing, and a client reading what others
// already asked for is no load worth refusing.
//
// The figures leave one client a fraction of the ceiling: a burst big enough for
// a catalog page and a home screen's covers at once, and a sustained rate well
// under what the whole service may ask for.
const (
	clientRate  = 8.0  // upstream requests a second, sustained
	clientBurst = 40.0 // and at once
	// Above this many tracked addresses the full buckets are dropped: a full
	// bucket is what a new one would be, so forgetting it changes nothing.
	maxTracked = 10000
)

type bucket struct {
	tokens float64
	last   time.Time
}

type limiter struct {
	mu      sync.Mutex
	rate    float64
	burst   float64
	buckets map[string]*bucket
}

func newLimiter(rate, burst float64) *limiter {
	return &limiter{rate: rate, burst: burst, buckets: map[string]*bucket{}}
}

// Whether `addr` may make one more upstream request at `now`.
func (l *limiter) allow(addr string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.buckets[addr]
	if !ok {
		if len(l.buckets) >= maxTracked {
			l.prune(now)
		}
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[addr] = b
	}
	b.tokens += now.Sub(b.last).Seconds() * l.rate
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// Drop every bucket that would be full by now. Called with the lock held.
func (l *limiter) prune(now time.Time) {
	for addr, b := range l.buckets {
		if b.tokens+now.Sub(b.last).Seconds()*l.rate >= l.burst {
			delete(l.buckets, addr)
		}
	}
}

func (l *limiter) tracked() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}

// The address a client is counted by.
//
// `X-Forwarded-For` is honoured only when the operator says the service stands
// behind a TLS terminator (`TMDB_TRUST_PROXY`), as the relay does: a header
// anyone can set is otherwise a way to be somebody else, which for a budget means
// having none. The address is used for the count and nothing else — it is never
// logged and never kept past its bucket.
func clientAddr(r *http.Request, trustProxy bool) string {
	if trustProxy {
		if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
			if i := strings.Index(fwd, ","); i >= 0 {
				fwd = fwd[:i]
			}
			if fwd = strings.TrimSpace(fwd); fwd != "" {
				// A copy: the substring would keep the whole header alive as a bucket's key.
				return strings.Clone(fwd)
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// Refuse an upstream request over the client's budget with 429. True when the
// caller may go on.
func (s *server) admit(w http.ResponseWriter, r *http.Request) bool {
	if s.limit == nil || s.limit.allow(clientAddr(r, s.trustProxy), time.Now()) {
		return true
	}
	s.limited.Add(1)
	w.Header().Set("Retry-After", "1")
	http.Error(w, "too many requests", http.StatusTooManyRequests)
	return false
}
