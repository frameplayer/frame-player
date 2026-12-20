// The rules of a room, as a recording for the other implementation.
//
// `services/cloudflare/relay/room.ts` is room.go in TypeScript, and two
// implementations of forty rules stay equal only if something compares them.
// This plays random evenings into a room (people arriving, dropping, coming
// back, stalling, with the clock jumping to either side of every deadline) and
// writes down what it said to whom; `vectors.test.ts` plays the same evenings
// into the other room and expects the same words. The frames are the same for
// `Validate`.
//
// Nothing is committed: `bun run test:vectors` in services/cloudflare makes the
// recording and reads it back. Without RELAY_VECTORS this test does nothing.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"testing"
	"time"

	"frameplayer/relay/internal/wire"
)

type vecStep struct {
	Op     string          `json:"op"`
	Conn   int             `json:"conn"`
	At     int64           `json:"at"`
	Caps   []string        `json:"caps,omitempty"`
	Resume string          `json:"resume,omitempty"` // whose token
	Msg    *wire.ClientMsg `json:"msg,omitempty"`
	Err    string          `json:"err,omitempty"`
	// What every connection was sent, in order, as `[conn, message]`.
	Out  []vecOut `json:"out"`
	Kill []int    `json:"kill,omitempty"`
}

type vecOut struct {
	Conn int             `json:"conn"`
	Msg  json.RawMessage `json:"msg"`
}

type vecFrame struct {
	Raw string          `json:"raw"`
	Err string          `json:"err,omitempty"`
	Msg *wire.ClientMsg `json:"msg,omitempty"`
}

type vecPage struct {
	Lang    string `json:"lang"`
	Version string `json:"version"`
	Gone    bool   `json:"gone"`
	Body    string `json:"body"`
}

// The invitation page in every way it comes out. The Worker renders the same
// page.html with an engine of its own that knows a value and an `if`, so a
// template that starts using anything else has to fail here.
func pageVectors(t *testing.T) (pages []vecPage) {
	for _, text := range []pageText{textRU, textEN} {
		for _, version := range []string{"", "2"} {
			for _, gone := range []bool{false, true} {
				var b bytes.Buffer
				first, second := openLinks(text, "ABC123", version)
				err := joinPage.Execute(&b, joinPageData{
					pageText: text, Code: "ABC123", First: first, Second: second,
					Download: defaultDownloadPage, Gone: gone,
				})
				if err != nil {
					t.Fatal(err)
				}
				pages = append(pages, vecPage{text.Lang, version, gone, b.String()})
			}
		}
	}
	return pages
}

func TestVectors(t *testing.T) {
	path := os.Getenv("RELAY_VECTORS")
	if path == "" {
		t.Skip("RELAY_VECTORS is not set")
	}
	var out struct {
		Rooms  [][]vecStep `json:"rooms"`
		Frames []vecFrame  `json:"frames"`
		Pages  []vecPage   `json:"pages"`
	}
	for seed := int64(0); len(out.Rooms) < 1500; seed++ {
		steps := playEvening(t, seed)
		// Two members expiring in one sweep go in map order, which is not an
		// order: an evening that comes out differently proves nothing.
		first, _ := json.Marshal(steps)
		stable := true
		for range 24 {
			again, _ := json.Marshal(playEvening(t, seed))
			if stable = bytes.Equal(first, again); !stable {
				break
			}
		}
		if stable {
			out.Rooms = append(out.Rooms, steps)
		}
	}
	out.Frames = frameVectors()
	out.Pages = pageVectors(t)
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

func playEvening(t *testing.T, seed int64) []vecStep {
	rng := rand.New(rand.NewSource(seed))
	pick := func(xs ...string) string { return xs[rng.Intn(len(xs))] }
	ms := int64(1_000_000)
	r := newRoom("ABC123", time.UnixMilli(ms))
	h := testHub()

	var conns []*client
	killed := map[int]bool{}
	tokens := map[string]string{} // member → token
	var steps []vecStep

	contents := []string{`{"kind":"url","url":"a"}`, `{"kind":"url","url":"b"}`, `{"kind":"torrent","index":3}`, `null`}
	for range 12 + rng.Intn(40) {
		switch n := rng.Intn(20); {
		case n < 9:
			ms += int64(rng.Intn(3000))
		case n < 13:
			ms += int64(rng.Intn(20000))
		case n < 16:
			ms += 44990 + int64(rng.Intn(20))
		case n < 18:
			ms += 119990 + int64(rng.Intn(20))
		case n < 19:
			ms += 299990 + int64(rng.Intn(20))
		}
		now := time.UnixMilli(ms)
		step := vecStep{At: ms, Conn: -1}
		var err error
		var welcome *wire.Welcome

		op := rng.Intn(100)
		if len(conns) == 0 || op < 14 {
			i := len(conns)
			c := testClient(h, fmt.Sprintf("name%d", i))
			c.id = fmt.Sprintf("m%d", i)
			c.out = make(chan []byte, 4096)
			c.cancel = func() { killed[i] = true }
			c.caps = nil
			if rng.Intn(4) > 0 {
				c.caps = []string{"resume", "torrent"}
			}
			if rng.Intn(3) > 0 {
				c.app = "fp1/1.0"
			}
			conns = append(conns, c)
			step.Op, step.Conn, step.Caps = "join", i, c.caps
			token := ""
			if i > 0 && rng.Intn(2) == 0 {
				step.Resume = fmt.Sprintf("m%d", rng.Intn(i))
				token = tokens[step.Resume]
			}
			step.Msg = &wire.ClientMsg{T: "hello", Name: c.nameStr, App: c.app}
			maxMembers := 16
			w, jerr := r.join(c, maxMembers, now, token)
			err = jerr
			if jerr == nil {
				welcome = &w
				tokens[w.Me] = w.Resume
				w.Resume = "token of " + w.Me
				r.welcomed(c)
			}
		} else {
			i := rng.Intn(len(conns))
			// Mostly somebody recent, who is likely to still be here.
			if len(conns) > 4 && rng.Intn(4) > 0 {
				i = len(conns) - 1 - rng.Intn(4)
			}
			c := conns[i]
			step.Conn = i
			other := fmt.Sprintf("m%d", rng.Intn(len(conns)))
			flag := func() *bool {
				if rng.Intn(2) == 0 {
					return nil
				}
				b := rng.Intn(2) == 0
				return &b
			}
			m := &wire.ClientMsg{}
			switch {
			case op < 20:
				step.Op = "leave"
				r.leave(c, now)
			case op < 34:
				step.Op = "drop"
				r.drop(c, now)
			case op < 50:
				step.Op, step.Msg = "timeline", m
				m.Timeline = &wire.Timeline{
					Content:  json.RawMessage(pick(contents...)),
					Tracks:   json.RawMessage(pick(`null`, `{"audio":{"lang":"ru"}}`)),
					Paused:   rng.Intn(3) == 0,
					Position: float64(rng.Intn(100000)) / 8,
					Speed:    []float64{1, 1, 1.5, 0.5}[rng.Intn(4)],
				}
				next := *m.Timeline
				if string(next.Content) == "null" {
					next.Content = nil
				}
				if string(next.Tracks) == "null" {
					next.Tracks = nil
				}
				err = r.setTimeline(c.id, next, now, c)
			case op < 78:
				step.Op, step.Msg = "ready", m
				ready := rng.Intn(2) == 0
				m.Ready = &ready
				m.Reason = pick("", "", "loading", "no-peers")
				m.Link = pick("", "", "good", "poor")
				m.Progress = float64(rng.Intn(4))
				r.setReady(c.id, ready, m.Reason, m.Link, m.Progress, now, c)
			case op < 83:
				step.Op, step.Msg = "wait", m
				m.ID = other
				err = r.keepWaiting(c.id, other, now, c)
			case op < 88:
				step.Op, step.Msg = "host", m
				m.To = other
				err = r.transferHost(c.id, other, now, c)
			case op < 92:
				step.Op, step.Msg = "mode", m
				m.HostOnly, m.ShareAudio, m.ShareSubs = flag(), flag(), flag()
				err = r.setMode(c.id, m, now, c)
			case op < 96:
				step.Op, step.Msg = "signal", m
				m.To = pick("", other)
				m.Data = "said"
				r.signal(c.id, m.To, m.Data, c)
			default:
				step.Op = "tick"
				r.tick(now)
			}
		}
		if err != nil {
			step.Err = err.Error()
		}
		step.Out = []vecOut{}
		if welcome != nil {
			raw, _ := json.Marshal(welcome)
			step.Out = append(step.Out, vecOut{step.Conn, raw})
		}
		for i, c := range conns {
			for len(c.out) > 0 {
				step.Out = append(step.Out, vecOut{i, <-c.out})
			}
		}
		for i := range conns {
			if killed[i] {
				step.Kill = append(step.Kill, i)
				delete(killed, i)
			}
		}
		steps = append(steps, step)
	}
	return steps
}

func frameVectors() []vecFrame {
	long := string(bytes.Repeat([]byte("я"), 40))
	raws := []string{
		``, `null`, `[]`, `"x"`, `3`, `{`, `{}`, `{"t":null}`, `{"t":5}`, `{"t":"nope"}`,
		`{"t":"ping"}`, `{"t":"ping","c":12}`, `{"t":"ping","c":1.5}`, `{"t":"ping","c":"12"}`, `{"t":"ping","c":null}`,
		`{"t":"ping","unknown":{"a":[1]}}`, `{"t":"ping","caps":7}`, `{"t":"ping","caps":[1]}`, `{"t":"ping","caps":[null]}`,
		`{"t":"ping","timeline":5}`, `{"t":"ping","timeline":null}`, `{"t":"ping","timeline":[]}`, `{"t":"bye"}`,
		`{"t":"hello"}`, `{"t":"hello","ver":2}`, `{"t":"hello","ver":1}`, `{"t":"hello","ver":"1"}`,
		`{"t":"hello","ver":1,"room":" abc-12o "}`, `{"t":"hello","ver":1,"room":"ABCDEU"}`, `{"t":"hello","ver":1,"room":"abc"}`,
		`{"t":"hello","ver":1,"room":"   "}`, `{"t":"hello","ver":1,"room":"il0o1a"}`, `{"t":"hello","ver":1,"room":"абвгде"}`,
		`{"t":"hello","ver":1,"room":"\u00a0ABC123\u0085"}`, `{"t":"hello","ver":1,"room":"ß12345"}`,
		`{"t":"hello","ver":1,"name":"  Ann\u0007\n  "}`, `{"t":"hello","ver":1,"name":"` + long + `","app":"` + long + `"}`,
		`{"t":"hello","ver":1,"name":"😀😀 \ud800x"}`, `{"t":"hello","ver":1,"name":5}`, `{"t":"hello","ver":1,"name":"\ufeffz\ufeff"}`,
		`{"t":"hello","ver":1,"caps":["a","", "  ","` + long + `","b","c","d","e","f","g","h"]}`,
		`{"t":"hello","ver":1,"resume":"` + string(bytes.Repeat([]byte("A"), 64)) + `"}`, `{"t":"hello","ver":1,"resume":"` + string(bytes.Repeat([]byte("A"), 65)) + `"}`,
		`{"t":"hello","ver":1,"recreate":true}`, `{"t":"hello","ver":1,"recreate":1}`,
		`{"t":"timeline"}`, `{"t":"timeline","timeline":{}}`, `{"t":"timeline","timeline":{"speed":1}}`,
		`{"t":"timeline","timeline":{"content":null,"tracks":null,"paused":true,"position":0,"speed":0.25}}`,
		`{"t":"timeline","timeline":{"speed":0.2}}`, `{"t":"timeline","timeline":{"speed":4}}`, `{"t":"timeline","timeline":{"speed":4.01}}`,
		`{"t":"timeline","timeline":{"speed":1,"position":-1}}`, `{"t":"timeline","timeline":{"speed":1,"position":86400}}`,
		`{"t":"timeline","timeline":{"speed":1,"position":86401}}`, `{"t":"timeline","timeline":{"speed":1,"position":"5"}}`,
		`{"t":"timeline","timeline":{"speed":1,"paused":"no"}}`, `{"t":"timeline","timeline":{"speed":1,"at":1.5}}`,
		`{"t":"timeline","timeline":{"speed":1,"by":4}}`, `{"t":"timeline","timeline":{"speed":1,"content":[1,"two"],"tracks":false}}`,
		`{"t":"timeline","timeline":{"speed":1,"content":"` + string(bytes.Repeat([]byte("a"), 4094)) + `"}}`,
		`{"t":"timeline","timeline":{"speed":1,"content":"` + string(bytes.Repeat([]byte("a"), 4095)) + `"}}`,
		`{"t":"timeline","timeline":{"speed":1,"tracks":"` + string(bytes.Repeat([]byte("я"), 2048)) + `"}}`,
		`{"t":"ready"}`, `{"t":"ready","ready":null}`, `{"t":"ready","ready":0}`, `{"t":"ready","ready":false}`,
		`{"t":"ready","ready":true,"reason":"` + long + `","link":"` + long + `","progress":-4}`, `{"t":"ready","ready":false,"progress":0.5}`,
		`{"t":"ready","ready":false,"progress":"5"}`,
		`{"t":"wait"}`, `{"t":"wait","id":"m1"}`, `{"t":"wait","id":"12345678901234567890"}`, `{"t":"wait","id":"123456789012345678901"}`,
		`{"t":"host"}`, `{"t":"host","to":"m1"}`, `{"t":"host","to":7}`,
		`{"t":"signal"}`, `{"t":"signal","data":""}`, `{"t":"signal","data":"x"}`, `{"t":"signal","to":"m1","data":"x"}`,
		`{"t":"signal","to":7,"data":"x"}`, `{"t":"signal","data":{"a":1}}`, `{"t":"signal","to":"123456789012345678901","data":"x"}`,
		`{"t":"signal","data":"` + string(bytes.Repeat([]byte("я"), 1536)) + `"}`, `{"t":"signal","data":"` + string(bytes.Repeat([]byte("я"), 1537)) + `"}`,
		`{"t":"mode"}`, `{"t":"mode","hostOnly":null}`, `{"t":"mode","hostOnly":false}`, `{"t":"mode","shareSubs":true}`, `{"t":"mode","shareAudio":"yes"}`,
	}
	var out []vecFrame
	for _, raw := range raws {
		f := vecFrame{Raw: raw}
		var m wire.ClientMsg
		if json.Unmarshal([]byte(raw), &m) != nil {
			f.Err = wire.ErrBadMessage.Error()
		} else if err := m.Validate(); err != nil {
			f.Err = err.Error()
		} else {
			f.Msg = &m
		}
		out = append(out, f)
	}
	return out
}
