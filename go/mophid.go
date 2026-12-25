// Package mophid logs health workers in with Health ID and Provider ID of the Thai Ministry of Public Health.
package mophid

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Environment holds the addresses of the two systems.
type Environment struct{ HealthID, ProviderID string }

var (
	Production = Environment{"https://moph.id.th", "https://provider.id.th"}
	// UAT is the test system of the ministry. It has its own client IDs.
	UAT = Environment{"https://uat-moph.id.th", "https://uat-provider.id.th"}
	// Mock is what "npm run mock" starts.
	Mock = Environment{"http://localhost:9600", "http://localhost:9600"}
)

// Test for these with errors.Is.
var (
	ErrDenied      = errors.New("the user cancelled")
	ErrState       = errors.New("the callback does not belong to this login")
	ErrCode        = errors.New("the code is wrong, used or expired")
	ErrNotProvider = errors.New("not registered as a health worker")
	ErrConfig      = errors.New("a client ID, secret or address is wrong")
	ErrUnavailable = errors.New("no usable answer from the ministry")
)

// Config comes from two registrations: Health ID handles the login, Provider ID knows who works where.
type Config struct {
	HealthClientID, HealthClientSecret  string
	ProviderClientID, ProviderSecretKey string
	RedirectURI                         string      // must match the registered URI character for character
	Environment                         Environment // empty means Production

	// Extra data to ask for. You may need permission for it.
	Permissions, PositionType, MophTokens bool
}

// Organization is a workplace.
type Organization struct {
	Hcode                                    string // the five digit code of the hospital or health office
	NameTh, NameEn                           string
	Position, Affiliation, Expertise         string
	LicenseID, LicenseExpires                string // LicenseExpires is as sent by the ministry, empty if there is none
	BusinessID, TaxID                        string
	Province, District, SubDistrict, ZipCode string
	PositionType                             string // only with Config.PositionType
	IsHRAdmin, IsDirector                    bool   // only with Config.Permissions
	TokenIDP, TokenFDH, TokenPCU             string // only with Config.MophTokens, treat them like passwords
}

// Provider is a health worker. Someone can work at more than one place.
type Provider struct {
	AccountID, ProviderID   string
	HashCID                 string // the citizen ID, hashed by the ministry
	TitleTh, NameTh, NameEn string
	FirstnameTh, LastnameTh string
	FirstnameEn, LastnameEn string
	Organizations           []Organization
}

// Client is safe for concurrent use.
type Client struct {
	HTTP *http.Client
	c    Config
}

var printable = regexp.MustCompile(`^[\x21-\x7e]+$`)

func New(c Config) (*Client, error) {
	for name, v := range map[string]string{
		"HealthClientID": c.HealthClientID, "HealthClientSecret": c.HealthClientSecret,
		"ProviderClientID": c.ProviderClientID, "ProviderSecretKey": c.ProviderSecretKey, "RedirectURI": c.RedirectURI,
	} {
		if !printable.MatchString(v) {
			return nil, fmt.Errorf("%w: %s is missing, or has spaces or line breaks in it", ErrConfig, name)
		}
	}
	if c.Environment == (Environment{}) {
		c.Environment = Production
	}
	for _, p := range []*string{&c.Environment.HealthID, &c.Environment.ProviderID} {
		u, err := url.Parse(*p)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Hostname() != "localhost" && u.Hostname() != "127.0.0.1") {
			return nil, fmt.Errorf("%w: the environment must use https", ErrConfig)
		}
		*p = strings.TrimRight(*p, "/")
	}
	return &Client{c: c, HTTP: &http.Client{
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("unexpected redirect") },
	}}, nil
}

// String keeps the secrets out of logs.
func (c *Client) String() string { return "mophid.Client(" + c.c.Environment.HealthID + ")" }

// GoString does the same for %#v.
func (c *Client) GoString() string { return c.String() }

// Login returns where to redirect the visitor. Keep state in their session until the callback.
func (c *Client) Login() (to, state string) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err) // without randomness a login is not safe
	}
	state = base64.RawURLEncoding.EncodeToString(b)
	q := url.Values{"client_id": {c.c.HealthClientID}, "redirect_uri": {c.c.RedirectURI}, "response_type": {"code"}, "state": {state}}
	return c.c.Environment.HealthID + "/oauth/redirect?" + q.Encode(), state
}

// Callback takes the query of the callback URL, and the state from Login.
func (c *Client) Callback(ctx context.Context, q url.Values, state string) (*Provider, error) {
	if state == "" || subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(state)) != 1 {
		return nil, ErrState
	}
	if e := q.Get("error"); e != "" {
		return nil, fmt.Errorf("%w: %s", ErrDenied, e)
	}
	if q.Get("code") == "" {
		return nil, fmt.Errorf("%w: the callback has none", ErrCode)
	}

	var health, provider struct {
		AccessToken string `json:"access_token"`
	}
	form := url.Values{
		"grant_type": {"authorization_code"}, "code": {q.Get("code")}, "redirect_uri": {c.c.RedirectURI},
		"client_id": {c.c.HealthClientID}, "client_secret": {c.c.HealthClientSecret},
	}
	err := c.call(ctx, "POST", c.c.Environment.HealthID+"/api/v1/token", form.Encode(), http.Header{"Content-Type": {"application/x-www-form-urlencoded"}}, &health)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(map[string]string{"client_id": c.c.ProviderClientID, "secret_key": c.c.ProviderSecretKey, "token_by": "Health ID", "token": health.AccessToken})
	if err != nil {
		return nil, err
	}
	if health.AccessToken == "" {
		return nil, fmt.Errorf("%w: no access token", ErrUnavailable)
	}
	if err := c.call(ctx, "POST", c.c.Environment.ProviderID+"/api/v1/services/token", string(body), http.Header{"Content-Type": {"application/json"}}, &provider); err != nil {
		return nil, err
	}
	if provider.AccessToken == "" {
		return nil, fmt.Errorf("%w: no access token", ErrUnavailable)
	}

	extra := url.Values{}
	for name, on := range map[string]bool{"moph_center_token": c.c.MophTokens, "moph_idp_permission": c.c.Permissions, "position_type": c.c.PositionType} {
		if on {
			extra.Set(name, "1")
		}
	}
	h := http.Header{}
	h.Set("Authorization", "Bearer "+provider.AccessToken)
	h.Set("client-id", c.c.ProviderClientID)
	h.Set("secret-key", c.c.ProviderSecretKey)
	var p profile
	if err := c.call(ctx, "GET", c.c.Environment.ProviderID+"/api/v1/services/profile?"+extra.Encode(), "", h, &p); err != nil {
		return nil, err
	}
	if p.ProviderID == "" || p.AccountID == "" {
		return nil, fmt.Errorf("%w: the profile has no provider ID", ErrUnavailable)
	}
	return p.provider(), nil
}

func (c *Client) call(ctx context.Context, method, to, body string, h http.Header, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, to, strings.NewReader(body))
	if err != nil {
		return err
	}
	req.Header = h
	res, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 10<<20))
	if err != nil {
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	var answer struct {
		Message   text            `json:"message"`
		MessageTh text            `json:"message_th"`
		Data      json.RawMessage `json:"data"`
	}
	bad := json.Unmarshal(raw, &answer)
	if res.StatusCode == http.StatusOK {
		if bad != nil || !strings.HasPrefix(string(answer.Data), "{") {
			return fmt.Errorf("%w: %s sent something other than data", ErrUnavailable, req.URL.Host)
		}
		if err := json.Unmarshal(answer.Data, out); err != nil {
			return fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		return nil
	}
	message := strings.TrimSpace(string(answer.Message) + " " + string(answer.MessageTh))
	if message == "" {
		message = res.Status
	}
	return fmt.Errorf("%w: %s", kind(res.StatusCode, strings.ToLower(message)), message)
}

func kind(status int, message string) error {
	switch {
	case strings.Contains(message, "no provider id"), strings.Contains(message, "not provider id"):
		return ErrNotProvider
	case status == http.StatusUnauthorized:
		return ErrConfig
	case status == http.StatusUnprocessableEntity:
		if strings.Contains(message, "redirect uri") || strings.Contains(message, "client id not match") {
			return ErrConfig
		}
		return ErrCode
	}
	return ErrUnavailable
}

// text accepts a string, a number, a boolean or null. The guide and its example disagree about some types.
type text string

func (t *text) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) != nil && string(b) != "null" {
		s = string(b)
	}
	*t = text(strings.TrimSpace(s))
	return nil
}

func (t text) yes() bool { return strings.EqualFold(string(t), "true") || t == "1" }

type profile struct {
	AccountID      text `json:"account_id"`
	ProviderID     text `json:"provider_id"`
	HashCID        text `json:"hash_cid"`
	TitleTh        text `json:"title_th"`
	SpecialTitleTh text `json:"special_title_th"`
	NameTh         text `json:"name_th"`
	NameEn         text `json:"name_eng"`
	FirstnameTh    text `json:"firstname_th"`
	LastnameTh     text `json:"lastname_th"`
	FirstnameEn    text `json:"firstname_en"`
	LastnameEn     text `json:"lastname_en"`
	Organization   []struct {
		Hcode          text `json:"hcode"`
		NameTh         text `json:"hname_th"`
		NameEn         text `json:"hname_eng"`
		Position       text `json:"position"`
		Affiliation    text `json:"affiliation"`
		Expertise      text `json:"expertise"`
		LicenseID      text `json:"license_id"`
		LicenseExpires text `json:"license_expired_date"`
		BusinessID     text `json:"business_id"`
		TaxID          text `json:"tax_id"`
		PositionType   text `json:"position_type"`
		IsHRAdmin      text `json:"is_hr_admin"`
		IsDirector     text `json:"is_director"`
		TokenIDP       text `json:"moph_access_token_idp"`
		TokenFDH       text `json:"moph_access_token_idp_fdh"`
		TokenPCU       text `json:"moph_access_token_idp_pcu"`
		Address        struct {
			Province    text `json:"province"`
			District    text `json:"district"`
			SubDistrict text `json:"sub_district"`
			ZipCode     text `json:"zip_code"`
		} `json:"address"`
	} `json:"organization"`
}

func (p profile) provider() *Provider {
	title := p.SpecialTitleTh
	if title == "" {
		title = p.TitleTh
	}
	out := &Provider{
		AccountID: string(p.AccountID), ProviderID: string(p.ProviderID), HashCID: string(p.HashCID),
		TitleTh: string(title), NameTh: string(p.NameTh), NameEn: string(p.NameEn),
		FirstnameTh: string(p.FirstnameTh), LastnameTh: string(p.LastnameTh), FirstnameEn: string(p.FirstnameEn), LastnameEn: string(p.LastnameEn),
	}
	for _, o := range p.Organization {
		out.Organizations = append(out.Organizations, Organization{
			Hcode: string(o.Hcode), NameTh: string(o.NameTh), NameEn: string(o.NameEn),
			Position: string(o.Position), Affiliation: string(o.Affiliation), Expertise: string(o.Expertise),
			LicenseID: string(o.LicenseID), LicenseExpires: string(o.LicenseExpires), BusinessID: string(o.BusinessID), TaxID: string(o.TaxID),
			Province: string(o.Address.Province), District: string(o.Address.District), SubDistrict: string(o.Address.SubDistrict), ZipCode: string(o.Address.ZipCode),
			PositionType: string(o.PositionType), IsHRAdmin: o.IsHRAdmin.yes(), IsDirector: o.IsDirector.yes(),
			TokenIDP: string(o.TokenIDP), TokenFDH: string(o.TokenFDH), TokenPCU: string(o.TokenPCU),
		})
	}
	return out
}
