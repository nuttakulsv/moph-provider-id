package mophid

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"testing"
)

var (
	ctx  = context.Background()
	mock string
)

// The same mock server that the TypeScript tests use. It needs Node 24.
func TestMain(m *testing.M) {
	cmd := exec.Command("node", "-e", `import('../src/mock.ts').then(m => m.startMock(0)).then(m => console.log(m.url))`)
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err == nil {
		err = cmd.Start()
	}
	if err != nil {
		panic(err)
	}
	line, _ := bufio.NewReader(out).ReadString('\n')
	mock = strings.TrimSpace(line)
	code := m.Run()
	_ = cmd.Process.Kill()
	os.Exit(code)
}

func client(t *testing.T, change func(*Config)) *Client {
	t.Helper()
	c := Config{HealthClientID: "h", HealthClientSecret: "s", ProviderClientID: "p", ProviderSecretKey: "k", RedirectURI: "https://example.com/callback", Environment: Environment{mock, mock}}
	if change != nil {
		change(&c)
	}
	out, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// visit picks someone on the mock's page and returns the query of the callback.
func visit(t *testing.T, to, person string) url.Values {
	t.Helper()
	h := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := h.Get(to + "&mock_person=" + person)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	u, err := res.Location()
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}

func login(t *testing.T, c *Client, person string) (*Provider, error) {
	to, state := c.Login()
	return c.Callback(ctx, visit(t, to, person), state)
}

func TestProvider(t *testing.T) {
	p, err := login(t, client(t, nil), "0")
	if err != nil {
		t.Fatal(err)
	}
	if p.ProviderID != "0000000000001" || p.TitleTh != "นายแพทย์" || len(p.Organizations) != 2 || p.Organizations[1].Hcode != "00002" || p.Organizations[0].IsDirector || p.Organizations[0].LicenseExpires != "" {
		t.Errorf("%+v", p)
	}
	p, err = login(t, client(t, func(c *Config) { c.Permissions, c.PositionType, c.MophTokens = true, true, true }), "0")
	if err != nil {
		t.Fatal(err)
	}
	if a, b := p.Organizations[0], p.Organizations[1]; a.IsHRAdmin || !a.IsDirector || !b.IsHRAdmin || b.IsDirector || a.PositionType != "แพทย์" || a.TokenIDP != "mock-idp-token" {
		t.Errorf("%+v", p)
	}
}

func TestRefusals(t *testing.T) {
	want := func(err, target error) {
		t.Helper()
		if !errors.Is(err, target) {
			t.Errorf("got %v, want %v", err, target)
		}
	}
	c := client(t, nil)
	_, err := login(t, c, "2")
	want(err, ErrNotProvider)
	_, err = login(t, c, "deny")
	want(err, ErrDenied)
	_, err = login(t, client(t, func(c *Config) { c.HealthClientSecret = "wrong" }), "0")
	want(err, ErrCode)
	_, err = login(t, client(t, func(c *Config) { c.ProviderSecretKey = "wrong" }), "0")
	want(err, ErrConfig)

	to, state := c.Login()
	q := visit(t, to, "0")
	for _, s := range []string{"other", ""} {
		_, err = c.Callback(ctx, q, s)
		want(err, ErrState)
	}
	_, err = c.Callback(ctx, url.Values{"code": {"x"}, "state": {""}}, "")
	want(err, ErrState)
	if _, err = c.Callback(ctx, q, state); err != nil {
		t.Error(err)
	}
	_, err = c.Callback(ctx, q, state)
	want(err, ErrCode)
	_, err = client(t, func(c *Config) { c.RedirectURI = "https://example.com/other" }).Callback(ctx, visit(t, to, "0"), state)
	want(err, ErrConfig)
}

func TestStrangeAnswers(t *testing.T) {
	status, body := 200, ""
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		fmt.Fprint(w, body)
	}))
	defer s.Close()
	c := client(t, func(c *Config) { c.Environment = Environment{s.URL, s.URL} })
	for _, a := range []struct {
		status int
		body   string
	}{{200, "<html>"}, {200, `{"data":{}}`}, {200, "null"}, {500, "oops"}, {200, `{"data":{"access_token":"t"}}`}} {
		status, body = a.status, a.body
		if _, err := c.Callback(ctx, url.Values{"code": {"c"}, "state": {"s"}}, "s"); !errors.Is(err, ErrUnavailable) {
			t.Errorf("%s: %v", body, err)
		}
	}
}

func TestSettings(t *testing.T) {
	if _, err := New(Config{HealthClientID: "h", HealthClientSecret: "s", ProviderClientID: "p", ProviderSecretKey: "k", RedirectURI: "https://e.com", Environment: Environment{"http://e.com", "http://e.com"}}); !errors.Is(err, ErrConfig) {
		t.Error(err)
	}
	if _, err := New(Config{}); !errors.Is(err, ErrConfig) {
		t.Error(err)
	}
	c := client(t, func(c *Config) { c.ProviderSecretKey = "topsecret" })
	if s := fmt.Sprintf("%v %+v %#v", c, c, c); strings.Contains(s, "topsecret") {
		t.Error(s)
	}
}
