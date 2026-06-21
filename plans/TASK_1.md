# План реализации — Задача 1: Повышение безопасности системы

## Связь с существующей C4-диаграммой

**Исходный файл**: `BionicPRO_C4_model.drawio`

В существующей диаграмме **отсутствуют** следующие компоненты, необходимые для Task 1:
- ❌ Keycloak (Identity Provider)
- ❌ BFF (Backend for Frontend) — безопасный прослойка между приложениями и API
- ❌ LDAP / External Identity Providers (федерация)

**Новые элементы, добавляемые в C4-диаграмму**:

| Новый контейнер | Технология | Размещение | Связи |
|-----------------|-----------|------------|-------|
| Keycloak | Keycloak 21.1 | Внутри BionicPRO | Принимает PKCE-запросы от BFF; федерация с LDAP/External IdP |
| BFF Service | Node.js/Express | Внутри BionicPRO | Между Приложение для донастройки и API; между Интернет-магазин и API |
| OpenLDAP | OpenLDAP 1.5 | Внутри BionicPRO | Федерация с Keycloak |
| External IdP | SAML/OIDC | Вне BionicPRO | Федерация с Keycloak для разных стран |

**Изменения существующих контейнеров**:
- `Приложение для донастройки протеза` — теперь идёт через BFF (не напрямую к API)
- `API` — теперь принимает запросы только от BFF (не от клиентов напрямую)
- `Программа в чипе протеза` — телеметрия по-прежнему идёт напрямую в API (это device-to-server, не фронтенд)

---

## Обзор задачи

Текущая архитектура BionicPRO имеет три критических уязвимости:

1. **Токены IdP на фронтенде** — Keycloak JS инициализируется напрямую в браузере, access-токен передаётся на API через JavaScript.
2. **Code Grant без PKCE** — клиент `reports-frontend` использует `directAccessGrantsEnabled: true`.
3. **Нет федерации IdP** — отсутствует LDAP-сервис, нет конфигурации Identity Provider Federation.

**Цель**: BFF для безопасного управления токенами, PKCE, федерация IdP, C4-диаграмма.

---

### Шаг 1: Замена Code Grant на PKCE в Keycloak

**Цель**: Изменить конфигурацию Keycloak так, чтобы клиент `reports-frontend` использовал PKCE (Proof Key for Code Exchange) вместо Code Grant.

**Действия**:
1. Открыть `keycloak/realm-export.json`.
2. Найти клиент `reports-frontend`.
3. Установить:
   - `"directAccessGrantsEnabled": false` (запретить прямой ввод пароля)
   - `"standardFlowEnabled": true` (разрешить стандартный Authorization Code Flow)
   - `"publicClient": true` (оставить публичным — без секрета)
   - Добавить `"attributes": { "pkce.code.challenge.method": "S256" }`
   - Добавить в `"redirectUris"`: `["http://localhost:3000/*", "http://localhost:4000/*"]`
   - Добавить в `"webOrigins"`: `["http://localhost:3000", "http://localhost:4000"]`
4. Сохранить файл.

**Ожидаемый результат**: После перезапуска Keycloak клиент `reports-frontend` не принимает direct grant (ROPC), но принимает Authorization Code с PKCE.

**Верификация**:
```bash
# 1. Проверить, что direct grant отклонён (должен вернуть 401)
curl -s -X POST http://localhost:8080/realms/reports-realm/protocol/openid-connect/token \
  -d "client_id=reports-frontend" \
  -d "username=user1" \
  -d "__SECRET_14__" \
  -d "grant_type=password" | jq .
# Ожидается: {"error":"unauthorized_client",...}

# 2. Проверить, что .well-discovery отвечает
curl -s http://localhost:8080/realms/reports-realm/.well-known/openid-configuration | jq '.issuer'
# Ожидается: "http://localhost:8080/realms/reports-realm"

# 3. Проверить, что PKCE challenge method в конфигурации клиента (через Admin API)
TOKEN=$(curl -s -X POST http://localhost:8080/realms/master/protocol/openid-connect/token \
  -d "client_id=admin-cli" -d "username=admin" -d "__SECRET_14__" \
  -d "grant_type=password" | jq -r '.access_token')
CLIENT_UUID=$(curl -s http://localhost:8080/admin/realms/reports-realm/clients \
  -H "Authorization: Bearer $TOKEN" | jq -r '.[] | select(.clientId=="reports-frontend") | .id')
curl -s http://localhost:8080/admin/realms/reports-realm/clients/$CLIENT_UUID \
  -H "Authorization: Bearer $TOKEN" | jq '.attributes'
# Ожидается: {"pkce.code.challenge.method":["S256"]}
```


### Шаг 2: BFF-сервис (Backend for Frontend)

**Цель**: Создать BFF-сервис, который:
- Принимает запросы аутентификации от фронтенда
- Выполняет PKCE flow с Keycloak на серверной стороне
- Хранит access/refresh токены в HTTP-only сессионной cookie
- Проксирует запросы к API с подстановкой токена

**Действия**:
1. Создать структуру директории `bff/`:
   ```
   bff/
   ├── package.json
   ├── tsconfig.json
   ├── Dockerfile
   ├── .dockerignore
   └── src/
       ├── index.ts         # точка входа Express
       ├── auth.ts          # маршруты /auth
       └── proxy.ts         # проксирование к API
   ```

2. `bff/package.json`:
   ```json
   {
     "name": "bionicpro-bff",
     "version": "1.0.0",
     "scripts": {
       "dev": "ts-node-dev --respawn src/index.ts",
       "build": "tsc",
       "start": "node dist/index.js"
     },
     "dependencies": {
       "express": "^4.18.2",
       "express-session": "^1.17.3",
       "openid-client": "^5.6.1",
       "http-proxy-middleware": "^2.0.6",
       "cookie-parser": "^1.4.6"
     },
     "devDependencies": {
       "@types/express": "^4.17.21",
       "@types/express-session": "^1.17.10",
       "@types/cookie-parser": "^1.4.6",
       "typescript": "^5.3.2",
       "ts-node-dev": "^2.0.0"
     }
   }
   ```

3. `bff/tsconfig.json`:
   ```json
   {
     "compilerOptions": {
       "target": "ES2020",
       "module": "commonjs",
       "outDir": "./dist",
       "rootDir": "./src",
       "strict": true,
       "esModuleInterop": true,
       "skipLibCheck": true
     },
     "include": ["src/**/*"]
   }
   ```

4. `bff/src/index.ts`:
   ```typescript
   import express from 'express';
   import session from 'express-session';
   import cookieParser from 'cookie-parser';
   import { authRouter } from './auth';
   import { createProxyMiddleware } from 'http-proxy-middleware';

   const app = express();
   const PORT = 4000;
   const SESSION_SECRET = 'bionicpro-bff-secret-dev';

   app.use(cookieParser());
   app.use(express.json());
   app.use(session({
     secret: SESSION_SECRET,
     resave: false,
     saveUninitialized: false,
     cookie: {
       httpOnly: true,
       secure: false,                // true в production с HTTPS
       sameSite: 'lax',
       maxAge: 24 * 60 * 60 * 1000   // 24 часа
     }
   }));

   // Роуты аутентификации
   app.use('/auth', authRouter);

   // Прокси к API с подстановкой токена
   app.use('/api', (req, res, next) => {
     const tokens = (req.session as any).tokens;
     if (!tokens?.access_token) {
       res.status(401).json({ error: 'Not authenticated' });
       return;
     }
     // Создаём прокси с заголовком Authorization
     const proxy = createProxyMiddleware({
       target: 'http://reports-api:8000',  // или localhost:8000 для разработки
       changeOrigin: true,
       on: {
         proxyReq: (proxyReq) => {
           proxyReq.setHeader('Authorization', `Bearer ${tokens.access_token}`);
         }
       }
     });
     proxy(req, res, next);
   });

   app.listen(PORT, () => {
     console.log(`BFF service running on port ${PORT}`);
   });
   ```

5. `bff/src/auth.ts`:
   ```typescript
   import { Router } from 'express';
   import { generators, Issuer } from 'openid-client';

   export const authRouter = Router();

   const KEYCLOAK_URL = process.env.KEYCLOAK_URL || 'http://localhost:8080';
   const KEYCLOAK_REALM = process.env.KEYCLOAK_REALM || 'reports-realm';
   const CLIENT_ID = process.env.KEYCLOAK_CLIENT_ID || 'reports-frontend';
   const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
   const BFF_URL = process.env.BFF_URL || 'http://localhost:4000';

   let client: any;

   async function getClient() {
     if (!client) {
       const issuer = await Issuer.discover(`${KEYCLOAK_URL}/realms/${KEYCLOAK_REALM}`);
       client = new issuer.Client({
         client_id: CLIENT_ID,
         redirect_uris: [`${BFF_URL}/auth/callback`],
         response_types: ['code'],
         token_endpoint_auth_method: 'none',  // public client, PKCE
       });
     }
     return client;
   }

   // GET /auth/login — начало PKCE flow
   authRouter.get('/login', async (req, res) => {
     const oidcClient = await getClient();
     const code_verifier = generators.codeVerifier();
     const code_challenge = generators.codeChallenge(code_verifier);
     
     (req.session as any).code_verifier = code_verifier;
     
     const authUrl = oidcClient.authorizationUrl({
       scope: 'openid profile email',
       code_challenge_method: 'S256',
       code_challenge,
     });
     
     res.redirect(authUrl);
   });

   // GET /auth/callback — обработка callback от Keycloak
   authRouter.get('/callback', async (req, res) => {
     try {
       const oidcClient = await getClient();
       const params = oidcClient.callbackParams(req);
       const code_verifier = (req.session as any).code_verifier;
       
       const tokenSet = await oidcClient.callback(
         `${BFF_URL}/auth/callback`,
         params,
         { code_verifier }
       );
       
       (req.session as any).tokens = {
         access_token: tokenSet.access_token,
         refresh_token: tokenSet.refresh_token,
         id_token: tokenSet.id_token,
         expires_at: tokenSet.expires_at,
       };
       
       delete (req.session as any).code_verifier;
       res.redirect(FRONTEND_URL);
     } catch (err) {
       console.error('Auth callback error:', err);
       res.redirect(`${FRONTEND_URL}?error=auth_failed`);
     }
   });

   // GET /auth/refresh — обновление токена
   authRouter.get('/refresh', async (req, res) => {
     try {
       const oidcClient = await getClient();
       const tokens = (req.session as any).tokens;
       if (!tokens?.refresh_token) {
         res.status(401).json({ error: 'No refresh token' });
         return;
       }
       const newTokenSet = await oidcClient.refresh(tokens.refresh_token);
       (req.session as any).tokens = {
         access_token: newTokenSet.access_token,
         refresh_token: newTokenSet.refresh_token || tokens.refresh_token,
         id_token: newTokenSet.id_token || tokens.id_token,
         expires_at: newTokenSet.expires_at,
       };
       res.json({ status: 'refreshed' });
     } catch (err) {
       res.status(401).json({ error: 'Refresh failed' });
     }
   });

   // GET /auth/logout — выход
   authRouter.get('/logout', async (req, res) => {
     req.session.destroy(() => {});
     res.redirect(`${KEYCLOAK_URL}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/logout`);
   });

   // GET /auth/me — информация о пользователе (без токенов!)
   authRouter.get('/me', async (req, res) => {
     const tokens = (req.session as any).tokens;
     if (!tokens?.access_token) {
       res.json({ authenticated: false });
       return;
     }
     // Декодируем JWT (без проверки — токен уже проверен Keycloak)
     const base64Payload = tokens.access_token.split('.')[1];
     const payload = JSON.parse(Buffer.from(base64Payload, 'base64').toString());
     res.json({
       authenticated: true,
       username: payload.preferred_username || payload.sub,
       roles: payload.realm_access?.roles || [],
     });
   });
   ```

6. `bff/Dockerfile`:
   ```dockerfile
   FROM node:18-alpine AS builder
   WORKDIR /app
   COPY package*.json ./
   RUN npm ci
   COPY tsconfig.json ./
   COPY src/ ./src/
   RUN npm run build

   FROM node:18-alpine
   WORKDIR /app
   COPY --from=builder /app/dist ./dist
   COPY --from=builder /app/node_modules ./node_modules
   EXPOSE 4000
   CMD ["node", "dist/index.js"]
   ```

7. `bff/.dockerignore`:
   ```
   node_modules
   dist
   .env
   ```

**Верификация**:
```bash
# 1. Проверить, что BFF собирается
cd bff && npm install && npm run build
# Ожидается: создана директория dist/

# 2. Проверить, что BFF отвечает (после docker-compose up)
curl -s http://localhost:4000/auth/me | jq .
# Ожидается: {"authenticated":false}

# 3. Проверить, что BFF начинает PKCE flow
curl -v http://localhost:4000/auth/login 2>&1 | grep "location:"
# Ожидается: редирект на Keycloak с параметрами response_type=code, code_challenge, code_challenge_method=S256

# 4. Сквозной тест (через браузер):
# Открыть http://localhost:4000/auth/login
# Должен перенаправить на Keycloak (localhost:8080)
# Ввести логин/пароль: user1 / password123
# После аутентификации — редирект обратно на http://localhost:3000
# Проверить /auth/me — должен показать {"authenticated":true, "username":"user1", ...}
```

---

### Шаг 3: Обновление фронтенда (Приложение для донастройки протеза)

**Цель**: Заменить прямую инициализацию Keycloak JS на взаимодействие с BFF.

**Действия**:
1. Создать `frontend/src/context/AuthContext.tsx`:
   ```tsx
   import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';

   interface AuthState {
     authenticated: boolean;
     username: string | null;
     roles: string[];
     loading: boolean;
   }

   interface AuthContextType extends AuthState {
     login: () => void;
     logout: () => void;
   }

   const AuthContext = createContext<AuthContextType>({
     authenticated: false,
     username: null,
     roles: [],
     loading: true,
     login: () => {},
     logout: () => {},
   });

   export const AuthProvider = ({ children }: { children: ReactNode }) => {
     const [state, setState] = useState<AuthState>({
       authenticated: false,
       username: null,
       roles: [],
       loading: true,
     });

     const checkAuth = async () => {
       try {
         const res = await fetch('/auth/me');
         const data = await res.json();
         setState({
           authenticated: data.authenticated,
           username: data.username,
           roles: data.roles || [],
           loading: false,
         });
       } catch {
         setState(prev => ({ ...prev, loading: false }));
       }
     };

     useEffect(() => { checkAuth(); }, []);

     const login = () => { window.location.href = '/auth/login'; };
     const logout = () => { window.location.href = '/auth/logout'; };

     return (
       <AuthContext.Provider value={{ ...state, login, logout }}>
         {children}
       </AuthContext.Provider>
     );
   };

   export const useAuth = () => useContext(AuthContext);
   ```

2. Обновить `frontend/src/App.tsx`:
   ```tsx
   import React from 'react';
   import { AuthProvider } from './context/AuthContext';
   import ReportPage from './components/ReportPage';

   const App: React.FC = () => {
     return (
       <AuthProvider>
         <div className="App">
           <ReportPage />
         </div>
       </AuthProvider>
     );
   };

   export default App;
   ```

3. Обновить `frontend/src/components/ReportPage.tsx`:
   - Заменить `useKeycloak()` на `useAuth()` из контекста
   - Заменить `keycloak.login()` на `login()` из контекста
   - Заменить `keycloak.token` на запрос через BFF: `fetch('/api/reports?user_id=...')`
   - User_id берётся из `username` контекста (защищено — BFF сам подставит токен)

**Верификация**:
```bash
# 1. Проверить, что фронтенд собирается
cd frontend && npm install && npm run build
# Ожидается: build завершается без ошибок

# 2. Проверить, что контекст работает (после docker-compose up)
# Открыть http://localhost:3000
# Должна быть кнопка "Login" (если не аутентифицирован)

# 3. Проверить, что после логина нет токенов в JS
# В консоли браузера: document.cookie
# Ожидается: session cookie с HttpOnly (access token не виден)
# В консоли браузера: localStorage
# Ожидается: пусто (токены не хранятся)
```

---

### Шаг 4: LDAP и федерация внешних IdP

**Цель**: Настроить LDAP как пример внешнего Identity Provider, с которым Keycloak federates пользователей.

**Действия**:
1. Добавить OpenLDAP сервис в `docker-compose.yaml` (см. Шаг 5).
2. Создать `keycloak/setup-ldap-federation.sh` для настройки User Federation через Keycloak Admin API.
3. Создать `docs/architecture/idp-routing.md` с описанием multi-IdP архитектуры.

**Верификация**:
```bash
# 1. Проверить, что LDAP запущен и содержит пользователей
docker compose exec openldap ldapsearch -x -H ldap://localhost:389 \
  -b "dc=example,dc=com" -D "cn=admin,dc=example,dc=com" -w adminpassword \
  | grep "dn:"
# Ожидается: 5 записей (ou=People, ou=Groups, john.doe, jane.smith, alex.johnson)

# 2. Проверить, что LDAP-пользователь может войти через Keycloak
# Открыть http://localhost:8080/realms/reports-realm/account
# Войти как john.doe / password
# Ожидается: успешный вход (пользователь из LDAP)

# 3. Проверить User Federation в Admin UI
# http://localhost:8080/admin → reports-realm → User Federation
# Должен быть настроен LDAP провайдер "ldap-example-com"
```

---

### Шаг 5: Обновление C4-диаграммы

**Цель**: Добавить новые компоненты (Keycloak, BFF, LDAP) в существующий `BionicPRO_C4_model.drawio`.

**Действия**:
1. Открыть `BionicPRO_C4_model.drawio` в draw.io (app.diagrams.net).
2. Добавить новые контейнеры:

   **Keycloak**:
   - Тип: Container
   - Технология: Keycloak 21.1
   - Разместить слева от API
   - Связи: BFF → Keycloak (OAuth2/PKCE), Keycloak → OpenLDAP (LDAP federation)
   - Цвет заливки: #23A2D9 (голубой)

   **BFF Service**:
   - Тип: Container
   - Технология: Node.js/Express
   - Разместить между Приложение для донастройки протеза и API
   - Связи: Приложение для донастройки → BFF (HTTPS), BFF → Keycloak (OAuth2/PKCE), BFF → API (HTTP с Bearer token)
   - Цвет заливки: #32CD32 (зелёный — новый)

   **OpenLDAP**:
   - Тип: Container
   - Технология: OpenLDAP 1.5
   - Разместить рядом с Keycloak
   - Связь: Keycloak → OpenLDAP (LDAP)
   - Цвет заливки: #32CD32 (зелёный — новый)

   **External IdP**:
   - Тип: Software System (внешняя)
   - Разместить за границей BionicPRO
   - Связь: Keycloak → External IdP (SAML/OIDC federation)
   - Цвет заливки: #FF4444 (красный — внешний)

3. Добавить BionicPRO system boundary для новых элементов.
4. Сохранить файл.

**Верификация**:
```bash
# Проверить, что файл существует и не пустой
ls -la BionicPRO_C4_model.drawio
# Ожидается: файл >1KB

# Проверить, что файл содержит новые элементы
grep -c "BFF\|Keycloak\|LDAP" BionicPRO_C4_model.drawio
# Ожидается: >0 (найден хотя бы один новый элемент)
```


### Шаг 6: Обновление docker-compose.yaml

**Цель**: Добавить BFF, LDAP сервисы и общую сеть.

**Действия**:
1. Добавить сеть `app-network`:
   ```yaml
   networks:
     app-network:
       driver: bridge
   ```
2. Добавить BFF сервис:
   ```yaml
   bff:
     build:
       context: ./bff
       dockerfile: Dockerfile
     ports:
       - "4000:4000"
     environment:
       KEYCLOAK_URL: http://keycloak:8080
       KEYCLOAK_REALM: reports-realm
       KEYCLOAK_CLIENT_ID: reports-frontend
       FRONTEND_URL: http://localhost:3000
       BFF_URL: http://localhost:4000
       SESSION_SECRET: bionicpro-bff-secret-dev
     depends_on:
       - keycloak
     networks:
       - app-network
   ```
3. Добавить OpenLDAP сервис:
   ```yaml
   openldap:
     image: osixia/openldap:1.5.0
     environment:
       LDAP_ORGANISATION: "BionicPRO"
       LDAP_DOMAIN: "example.com"
       LDAP_ADMIN_PASSWORD: adminpassword
     volumes:
       - ./ldap/config.ldif:/container/service/slapd/assets/config/bootstrap/ldif/custom.ldif
     ports:
       - "389:389"
     networks:
       - app-network
   ```
4. Подключить все существующие сервисы к `app-network`.
5. Обновить `frontend/.env` — убрать прямые ссылки на Keycloak (теперь всё через BFF):
   ```
   REACT_APP_API_URL=http://localhost:8000
   ```

**Верификация**:
```bash
# 1. Проверить, что docker-compose конфигурация валидна
docker compose config
# Ожидается: без ошибок

# 2. Запустить все сервисы
docker compose up -d --build
# Ожидается: все контейнеры запущены

# 3. Проверить статус
docker compose ps
# Ожидается: 5+ контейнеров со статусом "Up"
# keycloak-db, keycloak, frontend, bff, openldap

# 4. Проверить логи BFF
docker compose logs bff | tail -5
# Ожидается: "BFF service running on port 4000"
```

---

## Итоговый чеклист проверки (Verification Checklist)

### Безопасность
- [ ] Клиент `reports-frontend` НЕ принимает direct grants (`directAccessGrantsEnabled: false`)
- [ ] Клиент `reports-frontend` использует PKCE S256 (`attributes.pkce.code.challenge.method = S256`)
- [ ] Frontend НЕ имеет access token в JavaScript (только HttpOnly session cookie)
- [ ] Frontend НЕ хранит токены в localStorage/sessionStorage
- [ ] API не принимает запросы напрямую от фронтенда (только от BFF)

### Аутентификация
- [ ] GET /auth/me без сессии → `{"authenticated":false}`
- [ ] GET /auth/login → редирект на Keycloak с PKCE challenge
- [ ] После callback (code + code_verifier) → сессия создана, редирект на фронтенд
- [ ] GET /auth/me после логина → `{"authenticated":true, "username":"user1"}`
- [ ] GET /auth/refresh → токен обновлён
- [ ] GET /auth/logout → сессия уничтожена

### Федерация
- [ ] LDAP сервер запущен и содержит пользователей (john.doe, jane.smith, alex.johnson)
- [ ] Keycloak federation с LDAP настроена
- [ ] LDAP-пользователь может войти в Keycloak
- [ ] Документация `docs/architecture/idp-routing.md` описывает multi-IdP архитектуру

### Инфраструктура
- [ ] docker-compose up запускает все 5+ сервисов без ошибок
- [ ] Все сервисы в одной сети `app-network`
- [ ] BFF доступен на порту 4000
- [ ] OpenLDAP доступен на порту 389
- [ ] C4-диаграмма `BionicPRO_C4_model.drawio` обновлена с новыми контейнерами

### Код
- [ ] Все TypeScript файлы компилируются без ошибок
- [ ] React приложение собирается без ошибок
- [ ] Нет hardcoded секретов в коде (кроме dev-паролей)

---

## Потенциальные блокеры

| Блокер | Причина | Решение |
|--------|---------|---------|
| PKCE не работает | Неверная конфигурация клиента | Проверить `publicClient: true` и `attributes.pkce.code.challenge.method: S256` |
| BFF не отвечает | Неправильный hostname Keycloak | BFF использует `http://keycloak:8080` — проверить network |
| Session не сохраняется | Нет cookie-parser | Убедиться, что express-session настроен с httpOnly: true |
| LDAP не запускается | Конфликт порта 389 | Проверить, что порт свободен: `netstat -tlnp | grep 389` |
| CORS ошибка | Фронтенд шлёт запросы на другой origin | Убедиться, что все запросы через BFF (same-origin) |
```
