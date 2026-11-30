// Package auth cuida de senhas, sessões e limite de tentativas de login.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"

	"github.com/moonlipe/vpn-hub/internal/store"
)

const (
	CookieName        = "vpnhub_session"
	bcryptCost        = 12
	MinPasswordLength = 10
	// Sessão expira por inatividade (SessionTTL) ou, no máximo, após maxSessionAge.
	maxSessionAge = 7 * 24 * time.Hour
	touchInterval = time.Minute
)

var (
	ErrInvalidCredentials = errors.New("usuário ou senha inválidos")
	ErrNoSession          = errors.New("sessão inválida ou expirada")
)

// dummyHash é comparado quando o usuário não existe, para o tempo de resposta
// não revelar quais usuários existem.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("dummy-password-for-timing"), bcryptCost)

func HashPassword(pw string) (string, error) {
	if err := ValidatePassword(pw); err != nil {
		return "", err
	}
	h, err := bcrypt.GenerateFromPassword([]byte(pw), bcryptCost)
	return string(h), err
}

func ValidatePassword(pw string) error {
	if utf8.RuneCountInString(pw) < MinPasswordLength {
		return fmt.Errorf("a senha precisa ter pelo menos %d caracteres", MinPasswordLength)
	}
	if len(pw) > 72 { // limite do bcrypt
		return errors.New("a senha pode ter no máximo 72 bytes")
	}
	return nil
}

func CheckPassword(hash, pw string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(pw)) == nil
}

// RandomPassword gera uma senha aleatória legível (usada no bootstrap do admin).
func RandomPassword() string {
	b := make([]byte, 18)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

type Manager struct {
	store *store.Store
	ttl   time.Duration
}

func NewManager(s *store.Store, ttl time.Duration) *Manager {
	return &Manager{store: s, ttl: ttl}
}

// Login valida as credenciais e cria uma sessão, devolvendo o token do cookie.
func (m *Manager) Login(ctx context.Context, username, password, ip, ua string) (*store.User, string, error) {
	u, err := m.store.UserByName(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		CheckPassword(string(dummyHash), password)
		return nil, "", ErrInvalidCredentials
	}
	if err != nil {
		return nil, "", err
	}
	if !CheckPassword(u.PasswordHash, password) || u.Disabled {
		return nil, "", ErrInvalidCredentials
	}
	token, err := m.NewSession(ctx, u.ID, ip, ua)
	if err != nil {
		return nil, "", err
	}
	return u, token, nil
}

func (m *Manager) NewSession(ctx context.Context, userID int64, ip, ua string) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(b)
	if err := m.store.CreateSession(ctx, hashToken(token), userID, time.Now().Add(m.ttl), ip, ua); err != nil {
		return "", err
	}
	return token, nil
}

// Resolve valida o token e devolve o usuário (renovando a expiração por inatividade).
func (m *Manager) Resolve(ctx context.Context, token string) (*store.User, string, error) {
	if token == "" {
		return nil, "", ErrNoSession
	}
	h := hashToken(token)
	sess, err := m.store.SessionByHash(ctx, h)
	if errors.Is(err, store.ErrNotFound) {
		return nil, "", ErrNoSession
	}
	if err != nil {
		return nil, "", err
	}
	nowT := time.Now()
	if nowT.After(sess.ExpiresAt) || nowT.Sub(sess.CreatedAt) > maxSessionAge {
		_ = m.store.DeleteSession(ctx, h)
		return nil, "", ErrNoSession
	}
	u, err := m.store.UserByID(ctx, sess.UserID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, "", ErrNoSession
		}
		return nil, "", err
	}
	if u.Disabled {
		_ = m.store.DeleteSession(ctx, h)
		return nil, "", ErrNoSession
	}
	if nowT.Sub(sess.LastSeenAt) > touchInterval {
		_ = m.store.TouchSession(ctx, h, nowT.Add(m.ttl))
	}
	return u, h, nil
}

func (m *Manager) Logout(ctx context.Context, token string) error {
	return m.store.DeleteSession(ctx, hashToken(token))
}

func (m *Manager) TTL() time.Duration { return m.ttl }

// ---------------------------------------------------------------- rate limit

// Limiter bloqueia uma chave (IP ou usuário) após max falhas dentro de window.
type Limiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	fails  map[string][]time.Time
}

func NewLimiter(max int, window time.Duration) *Limiter {
	return &Limiter{max: max, window: window, fails: map[string][]time.Time{}}
}

func (l *Limiter) prune(key string, t time.Time) []time.Time {
	list := l.fails[key]
	i := 0
	for i < len(list) && t.Sub(list[i]) > l.window {
		i++
	}
	list = list[i:]
	if len(list) == 0 {
		delete(l.fails, key)
	} else {
		l.fails[key] = list
	}
	return list
}

func (l *Limiter) Blocked(keys ...string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	t := time.Now()
	for _, k := range keys {
		if len(l.prune(k, t)) >= l.max {
			return true
		}
	}
	return false
}

func (l *Limiter) Fail(keys ...string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	t := time.Now()
	for _, k := range keys {
		l.fails[k] = append(l.prune(k, t), t)
	}
}

// Sweep remove chaves cujas falhas já saíram da janela (evita crescer sem limite).
func (l *Limiter) Sweep() {
	l.mu.Lock()
	defer l.mu.Unlock()
	t := time.Now()
	for k := range l.fails {
		l.prune(k, t)
	}
}

func (l *Limiter) Reset(keys ...string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, k := range keys {
		delete(l.fails, k)
	}
}
