# Spec: Повышение безопасности — BFF + PKCE

**Дата:** 2026-06-21
**Скоуп:** Задание 1 из PROJECT.txt (упрощённый — без LDAP/External IdP)
**Статус:** Утверждён

## Контекст

Текущая архитектура BionicPRO использует Code Grant OAuth2 через Keycloak JS напрямую в браузере. Access-токены доступны в JavaScript-контексте. Это привело к утечке данных через XSS-атаку. Требуется:
1. Исключить попадание IdP-токенов в браузер
2. Заменить Code Grant на PKCE (S256)

## Архитектура

### Новые компоненты

| Компонент | Технология | Назначение |
|-----------|-----------|-----------|
| BFF Service | Node.js 18 + Express | PKCE flow, сессионные cookie, прокси к API |
| Keycloak (обновление) | Keycloak 21.1 | PKCE S256, запрет direct grants |

### C4 Container Diagram (изменения)

Существующая диаграмма `BionicPRO_C4_model.drawio` дополняется:

- **Keycloak** — Container, Keycloak 21.1, цвет #23A2D9. Разместить слева от API, внутри границы BionicPRO.
- **BFF Service** — Container, Node.js/Express, цвет #32CD32 (новый). Разместить между Приложением для донастройки и API.

**Изменённые связи:**
- Приложение для донастройки → BFF Service (HTTPS, session cookie)
- BFF Service ↔ Keycloak (OAuth2 PKCE S256)
- BFF Service → API (HTTP, подстановка JWT из сессии)

**Удалённые связи:**
- Приложение для донастройки → API (напрямую) — удалить
- Keycloak JS в браузере — удалить

### Поток аутентификации

```
Браузер ──GET /auth/login──▶ BFF ──redirect + code_challenge──▶ Keycloak
                                                                     │
                                                              пользователь вводит логин/пароль
                                                                     │
Браузер ◀──redirect to /auth/callback?code=...──◀────────── Keycloak
   │
   └──▶ BFF: обменивает code + code_verifier на токены
         BFF сохраняет access_token в HttpOnly сессионной cookie
         BFF → redirect на / (localhost:3000)

Браузер ──cookie──▶ BFF ──GET /api/reports + JWT header──▶ API
```

## Реализация

### 1. Keycloak: PKCE S256

Файл: `keycloak/realm-export.json`

Клиент `reports-frontend`:
- `directAccessGrantsEnabled: false`
- `standardFlowEnabled: true`
- `redirectUris`: добавить `http://localhost:4000/*`
- `webOrigins`: добавить `http://localhost:4000`
- `attributes`: `{"pkce.code.challenge.method": "S256"}`

Клиент `reports-api` — без изменений (bearerOnly).

### 2. BFF Service

Новая директория `bff/`:
- `package.json` — зависимости: openid-client, express-session, http-proxy-middleware, cookie-parser
- `tsconfig.json` — ES2020, commonjs
- `src/index.ts` — Express app, session config (HttpOnly, sameSite lax), proxy middleware
- `src/auth.ts` — маршруты: /auth/login, /callback, /refresh, /logout, /me

Сессия: `express-session` с MemoryStore (dev). Cookie: httpOnly=true, secure=false (dev), sameSite=lax, maxAge=24ч.

Сессия хранит: `{access_token, refresh_token, id_token, expires_at}`.

Прокси: `http-proxy-middleware` подставляет `Authorization: Bearer <access_token>` из сессии.

### 3. Фронтенд

Новый файл: `frontend/src/context/AuthContext.tsx`
- При монтировании: `fetch('/auth/me')` — проверка аутентификации
- Состояние: `{authenticated, username, roles, loading}`
- login(): `window.location.href = '/auth/login'`
- logout(): `window.location.href = '/auth/logout'`

Изменения:
- `App.tsx`: убрать Keycloak JS, обернуть в `AuthProvider`
- `ReportPage.tsx`: заменить `useKeycloak()` на `useAuth()`, запросы через `/api/reports?user_id=...`
- `.env`: убрать `REACT_APP_KEYCLOAK_*` переменные

### 4. Docker Compose

Добавить:
- Сеть `app-network` (bridge) для всех сервисов
- Сервис `bff`: порт 4000, depends_on keycloak, переменные окружения для Keycloak URL/realm/client

## Верификация

- [ ] `directAccessGrantsEnabled: false` — password grant отклоняется (401)
- [ ] PKCE S256 в атрибутах клиента
- [ ] BFF `/auth/me` без сессии → `{"authenticated":false}`
- [ ] BFF `/auth/login` → редирект на Keycloak с code_challenge
- [ ] После PKCE callback → сессия создана, `/auth/me` → `{"authenticated":true}`
- [ ] Frontend не хранит токены в localStorage/sessionStorage
- [ ] Access token не виден в JS-контексте (HttpOnly cookie)
- [ ] C4-диаграмма обновлена (BFF + Keycloak)
