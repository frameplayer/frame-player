// The two pages the relay serves to a browser, and the fonts they are set in.
//
// `/j/<code>` is what a viewer's friend actually clicks. It exists because a
// bare `frameplayer://join/ABC123` (or Frame Player 2's `frameplayer2://`) cannot be sent through most chat
// applications — they linkify `https://` and leave an unknown scheme as text —
// and because somebody without the player has to land somewhere that says what
// this is rather than on a browser error.
//
// Deliberately not a redirect. A page that fires the custom scheme on load
// leaves a browser tab showing "cannot be opened" for anyone who does not have
// the player, and browsers increasingly refuse an automatic navigation to an
// unknown scheme anyway. A button that says what it will do is both honest and
// what actually works.
//
// The typeface comes from Google Fonts. The player embeds its own copy and this
// page could have too — 50 KB of woff2 in the binary — and that was the first
// version; it is deliberately not what shipped. The privacy argument that shapes
// the *relay* (hold nothing, learn nothing, forget in five minutes) is about the
// room and what is being watched in it. This is a public invitation page with a
// code on it, opened once, and treating a webfont request as the same class of
// exposure was privacy theatre with a maintenance cost attached: a second copy
// of a font to keep in step with the player's.
//
// There is still **no script and nothing else external** — no analytics, no
// tracking pixel, no framework. The page is HTML, inline CSS and one stylesheet
// link.
package main

import (
	_ "embed"
	"encoding/json"
	"html/template"
	"net/http"
	"strings"
	"time"

	"frameplayer/relay/internal/wire"
)

// The tab icon: the player's own viewfinder mark, from
// `src-tauri/icons/icon-master.svg`, with the comments and the 1024-canvas
// transform dropped so the paths sit in their own 24-grid.
//
// **SVG rather than a PNG, and one file rather than a set.** A favicon is asked
// for at 16, 32 and 64 depending on the browser, the tab bar and the display
// scale, and a vector answers all of them from the same bytes — which is the
// whole of the "what resolution" question.
//
// **One colour rather than a pair for light and dark.** The mark is a single
// mid-tone indigo on nothing at all: no tile, no background, so what sits behind
// it is the tab bar's own colour, and #6366f1 has enough contrast against both.
// A `prefers-color-scheme` block inside the SVG would be machinery for a problem
// this glyph does not have — the master file was drawn this way on purpose and
// says so.
//
// The `viewBox` is tighter than the master's: the ink spans 2.0–22.0 of the
// 24-grid, so starting at 1.2 with a 21.6 box leaves 0.8 of margin on every
// side — about 3.7 %, which is what the master intends and what keeps the glyph
// from shrinking to nothing inside a 16px tab.
//
// What this does not cover: Safari before 17, which ignores SVG favicons and
// falls back to `/favicon.ico`, and gets the browser's default mark. A 32px PNG
// beside this would close that, at the cost of a binary in the repository that
// has to be kept in step with the master by hand. Not worth it for a page
// opened once from a chat window.
//
//go:embed favicon.svg
var faviconSVG string

func (s *server) serveFavicon(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "image/svg+xml")
	// A brand mark changes with a rebrand, not with a release, and a browser
	// asks for it on every tab.
	w.Header().Set("Cache-Control", "public, max-age=604800")
	_, _ = w.Write([]byte(faviconSVG))
}

// ---- what the page says -----------------------------------------------------

// A page in one language. Two of them rather than a lookup per string: this is
// a dozen phrases on one page, and a table of keys would be more machinery than
// the thing it holds.
type pageText struct {
	Lang string
	// The product name, with the space that must never break.
	Brand   string
	Title   string
	Sub     string
	CodeCap string
	Open    string
	// The button for Frame Player 2, which has a scheme of its own.
	Open2    string
	Manual   string
	NoPlayer string
	Get      string
	Privacy  string
	// Shown instead of the invitation when the room is not there any more.
	GoneTitle string
	GoneSub   string
}

// The words are in page.json, beside the page itself, because the Worker relay
// (`services/cloudflare/relay`) serves the same page from the same two files.
//
// `\u00a0` is written out there rather than typed: a literal non-breaking space
// is invisible in the source and reads as an ordinary one to whoever edits it
// next. A product name split across two lines is the one break worth forbidding
// outright; everything else is left to `text-wrap: balance`.
//
//go:embed page.json
var pageJSON []byte

//go:embed page.html
var pageHTML string

var textRU, textEN = loadPageTexts()

func loadPageTexts() (ru, en pageText) {
	var all struct{ RU, EN pageText }
	if err := json.Unmarshal(pageJSON, &all); err != nil {
		panic("relay: page.json: " + err.Error())
	}
	return all.RU, all.EN
}

// The language to answer in, from `Accept-Language`.
//
// Deliberately crude: this page has two languages and one decision, so a full
// quality-value negotiation would be a parser for a choice with two outcomes.
// The first tag that names either wins, which is what a browser's ordering
// already means — and anything else gets English, because a link is forwarded
// far more often than it is generated.
func pageTextFor(header string) pageText {
	for _, part := range strings.Split(header, ",") {
		tag, _, _ := strings.Cut(strings.TrimSpace(part), ";")
		tag = strings.ToLower(strings.TrimSpace(tag))
		switch {
		case tag == "ru" || strings.HasPrefix(tag, "ru-"):
			return textRU
		case tag == "en" || strings.HasPrefix(tag, "en-"):
			return textEN
		}
	}
	return textEN
}

// Which installer to offer, from the User-Agent.
//
// A direct download rather than a page, when the operator has configured one:
// somebody who has just been sent an invitation wants the player, not a release
// list.
//
// Either way the link opens in a new tab. A direct installer would not have
// taken this one with it — a browser navigating to something it cannot render
// downloads it and stays put — but the default is a *page*, and that does
// navigate away. The code has to still be there when they come back, because
// coming back is the entire point of the page.
func (s *server) downloadFor(ua string) string {
	ua = strings.ToLower(ua)
	switch {
	case strings.Contains(ua, "windows") && s.cfg.DownloadWin != "":
		return s.cfg.DownloadWin
	case (strings.Contains(ua, "mac os") || strings.Contains(ua, "macos")) && s.cfg.DownloadMac != "":
		return s.cfg.DownloadMac
	}
	return s.cfg.DownloadPage
}

// One way to open the room: a player's scheme and its button's words.
//
// `Href` is a `template.URL`: html/template lets through a scheme it does not
// know only when the scheme is written in the template itself, and replaces a
// value naming one with `#ZgotmplZ`. Marking it safe is sound here because the
// scheme is one of two constants and the code has been through
// `wire.NormalizeCode`, which leaves six characters of the code alphabet.
type openLink struct {
	Href  template.URL
	Label string
}

// The two players, each with its own scheme: `frameplayer://` is version 1's,
// `frameplayer2://` version 2's, and neither opens the other. An invitation
// version 2 copies carries `?v=2`; the player that made the link is offered
// first, as the filled button, and the other under it. A link without the
// parameter is version 1's, as every link was before.
func openLinks(t pageText, code, version string) (first, second openLink) {
	v1 := openLink{Href: template.URL("frameplayer://join/" + code), Label: t.Open}
	v2 := openLink{Href: template.URL("frameplayer2://join/" + code), Label: t.Open2}
	if version == "2" {
		return v2, v1
	}
	return v1, v2
}

type joinPageData struct {
	pageText
	Code string
	// The player that made the link, then the other one.
	First, Second openLink
	Download      string
	// The code is well-formed but no room answers to it.
	Gone bool
}

var joinPage = template.Must(template.New("join").Parse(pageHTML))

func (s *server) serveJoinPage(w http.ResponseWriter, r *http.Request) {
	code := wire.NormalizeCode(r.PathValue("code"))
	if code == "" {
		http.Error(w, "not a room code", http.StatusNotFound)
		return
	}
	// Whether the room exists **is** reported, and the first version of this
	// page was wrong not to. The argument for staying silent was that a link is
	// normally sent before anyone has opened the player — but the code is issued
	// by the relay when the room is created, so by the time a link exists the
	// room does too. The only way to arrive at a code that answers to nothing is
	// that the room has since ended, and saying so is a true and useful answer:
	// the alternative is a page that hands somebody a code which then fails
	// inside the player with nothing to explain it.
	//
	// What the silence really bought was that this page could not be used as an
	// oracle for walking the code space, and that is bought properly below: past
	// the probe budget the check is simply not made and the invitation renders as
	// it always did. A script gets thirty truths and then noise; a person
	// refreshing a page never notices there was a limit.
	gone := false
	if s.hub.allowProbe(s.addrOf(r), time.Now()) {
		_, err := s.hub.get(code)
		gone = err != nil
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	// The page varies by language, so a shared cache must not hand a Russian
	// copy to an English reader.
	w.Header().Set("Vary", "Accept-Language, User-Agent")
	text := pageTextFor(r.Header.Get("Accept-Language"))
	first, second := openLinks(text, code, r.URL.Query().Get("v"))
	_ = joinPage.Execute(w, joinPageData{
		pageText: text,
		Code:     code,
		First:    first,
		Second:   second,
		Download: s.downloadFor(r.Header.Get("User-Agent")),
		Gone:     gone,
	})
}

func (s *server) serveIndex(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	var b strings.Builder
	b.WriteString("Frame Player watch-together relay.\n\n")
	b.WriteString("Rooms are held in memory, nothing is written to disk, and no media\n")
	b.WriteString("passes through here — only the shared timeline.\n\n")
	if s.cfg.PublicURL != "" {
		b.WriteString("Point the player at: " + s.cfg.PublicURL + "\n")
	}
	_, _ = w.Write([]byte(b.String()))
}
