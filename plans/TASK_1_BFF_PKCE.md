# Task 1: BFF + PKCE Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Code Grant with PKCE S256 in Keycloak and add a BFF service to keep access tokens out of the browser.

**Architecture:** A Node.js/Express BFF sits between the React frontend and the backend API. The BFF runs the PKCE flow with Keycloak on the server side, stores tokens in HttpOnly session cookies, and proxies API requests with token injection.

**Tech Stack:** Keycloak 21.1, Node.js 18 + Express + openid-client, React 18 + TypeScript, Docker Compose

---

## File Structure

**Create:**
- `bff/package.json` — dependencies (openid-client, express-session, http-proxy-middleware)
- `bff/tsconfig.json` — TypeScript config (ES2020, commonjs)
- `bff/Dockerfile` — multi-stage Node.js 18 Alpine
- `bff/.dockerignore` — node_modules, dist, .env
- `bff/src/index.ts` — Express app entry: session config, proxy middleware, server start
- `bff/src/auth.ts` — Auth routes: /login, /callback, /refresh, /logout, /me
- `frontend/src/context/AuthContext.tsx` — React context replacing Keycloak JS

**Modify:**
- `keycloak/realm-export.json:113-127` — PKCE config for reports-frontend client
- `frontend/src/App.tsx:1-24` — replace Keycloak JS with AuthProvider
- `frontend/src/components/ReportPage.tsx:1-75` — replace useKeycloak with useAuth, add download logic
- `frontend/.env:1-4` — remove KEYCLOAK vars, keep API_URL only
- `docker-compose.yaml:1-42` — add BFF service, add app-network, connect all services
- `BionicPRO_C4_model.drawio` — add Keycloak and BFF containers

---

### Task 1: Keycloak PKCE Configuration

**Files:**
- Modify: `keycloak/realm-export.json:112-128`

- [ ] **Step 1: Update reports-frontend client for PKCE**

Edit the `reports-frontend` client section in `keycloak/realm-export.json`. Replace the existing block with PKCE-enabled configuration:

```json
{
    "clientId": "reports-frontend",
    "enabled": true,
    "publicClient": true,
    "directAccessGrantsEnabled": false,
    "standardFlowEnabled": true,
    "redirectUris": ["http://localhost:3000/*", "http://localhost:4000/*"],
    "webOrigins": ["http://localhost:3000", "http://localhost:4000"],
    "attributes": {
        "pkce.code.challenge.method": "S256"
    }
}
```

- [ ] **Step 2: Restart Keycloak and verify PKCE config**

```bash
docker compose down keycloak && docker compose up -d keycloak
sleep 15
```

Verify that the Keycloak well-known endpoint responds:
```bash
curl -s http://localhost:8080/realms/reports-realm/.well-known/openid-configuration | jq '.issuer'
# Expected: "http://localhost:8080/realms/reports-realm"
```

Verify that password grant is rejected:
```bash
curl -s -X POST http://localhost:8080/realms/reports-realm/protocol/openid-connect/token \
  -d "client_id=reports-frontend" \
  -d "username=user1" \
  -d "password=password123" \
  -d "grant_type=password" | jq '.error'
# Expected: "unauthorized_client"
```

- [ ] **Step 3: Commit**

```bash
git add keycloak/realm-export.json
git commit -m "feat: enable PKCE S256 for reports-frontend client"
```

---

### Task 2: BFF Service — Project Setup

**Files:**
- Create: `bff/package.json`
- Create: `bff/tsconfig.json`
- Create: `bff/Dockerfile`
- Create: `bff/.dockerignore`

- [ ] **Step 1: Create bff/package.json**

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

- [ ] **Step 2: Create bff/tsconfig.json**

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

- [ ] **Step 3: Create bff/Dockerfile**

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

- [ ] **Step 4: Create bff/.dockerignore**

```
node_modules
dist
.env
```

- [ ] **Step 5: Install dependencies and verify build**

```bash
cd bff && npm install && npm run build
# Expected: dist/ directory created with index.js and auth.js
```

- [ ] **Step 6: Commit**

```bash
git add bff/package.json bff/tsconfig.json bff/Dockerfile bff/.dockerignore bff/package-lock.json
git commit -m "feat: bootstrap BFF service project structure"
```

---

### Task 3: BFF Service — Auth Routes

**Files:**
- Create: `bff/src/auth.ts`
- Create: `bff/src/index.ts`

- [ ] **Step 1: Create bff/src/auth.ts** — PKCE auth routes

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
      token_endpoint_auth_method: 'none',
    });
  }
  return client;
}

declare module 'express-session' {
  interface SessionData {
    code_verifier?: string;
    tokens?: {
      access_token: string;
      refresh_token?: string;
      id_token?: string;
      expires_at?: number;
    };
  }
}

authRouter.get('/login', async (req, res) => {
  const oidcClient = await getClient();
  const code_verifier = generators.codeVerifier();
  const code_challenge = generators.codeChallenge(code_verifier);

  req.session.code_verifier = code_verifier;

  const authUrl = oidcClient.authorizationUrl({
    scope: 'openid profile email',
    code_challenge_method: 'S256',
    code_challenge,
  });

  res.redirect(authUrl);
});

authRouter.get('/callback', async (req, res) => {
  try {
    const oidcClient = await getClient();
    const params = oidcClient.callbackParams(req);
    const code_verifier = req.session.code_verifier;

    const tokenSet = await oidcClient.callback(
      `${BFF_URL}/auth/callback`,
      params,
      { code_verifier }
    );

    req.session.tokens = {
      access_token: tokenSet.access_token || '',
      refresh_token: tokenSet.refresh_token,
      id_token: tokenSet.id_token,
      expires_at: tokenSet.expires_at,
    };

    delete req.session.code_verifier;
    res.redirect(FRONTEND_URL);
  } catch (err) {
    console.error('Auth callback error:', err);
    res.redirect(`${FRONTEND_URL}?error=auth_failed`);
  }
});

authRouter.get('/refresh', async (req, res) => {
  try {
    const oidcClient = await getClient();
    const tokens = req.session.tokens;
    if (!tokens?.refresh_token) {
      res.status(401).json({ error: 'No refresh token' });
      return;
    }
    const newTokenSet = await oidcClient.refresh(tokens.refresh_token);
    req.session.tokens = {
      access_token: newTokenSet.access_token || '',
      refresh_token: newTokenSet.refresh_token || tokens.refresh_token,
      id_token: newTokenSet.id_token || tokens.id_token,
      expires_at: newTokenSet.expires_at,
    };
    res.json({ status: 'refreshed' });
  } catch (err) {
    res.status(401).json({ error: 'Refresh failed' });
  }
});

authRouter.get('/logout', (req, res) => {
  req.session.destroy(() => {});
  res.redirect(`${KEYCLOAK_URL}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/logout`);
});

authRouter.get('/me', (req, res) => {
  const tokens = req.session.tokens;
  if (!tokens?.access_token) {
    res.json({ authenticated: false });
    return;
  }
  const base64Payload = tokens.access_token.split('.')[1];
  const payload = JSON.parse(Buffer.from(base64Payload, 'base64').toString());
  res.json({
    authenticated: true,
    username: payload.preferred_username || payload.sub,
    roles: payload.realm_access?.roles || [],
  });
});
```

- [ ] **Step 2: Create bff/src/index.ts** — Express app with session and proxy

```typescript
import express from 'express';
import session from 'express-session';
import cookieParser from 'cookie-parser';
import { authRouter } from './auth';
import { createProxyMiddleware } from 'http-proxy-middleware';

const app = express();
const PORT = 4000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'bionicpro-bff-secret-dev';

app.use(cookieParser());
app.use(express.json());
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000,
  },
}));

app.use('/auth', authRouter);

app.use('/api', (req, res, next) => {
  const tokens = req.session.tokens;
  if (!tokens?.access_token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const proxy = createProxyMiddleware({
    target: process.env.API_URL || 'http://localhost:8000',
    changeOrigin: true,
    on: {
      proxyReq: (proxyReq) => {
        proxyReq.setHeader('Authorization', `Bearer ${tokens.access_token}`);
      },
    },
  });
  proxy(req, res, next);
});

app.listen(PORT, () => {
  console.log(`BFF service running on port ${PORT}`);
});
```

- [ ] **Step 3: Verify BFF compiles**

```bash
cd bff && npm run build
# Expected: dist/index.js and dist/auth.js created
```

- [ ] **Step 4: Commit**

```bash
git add bff/src/index.ts bff/src/auth.ts
git commit -m "feat: implement BFF auth routes with PKCE flow"
```

---

### Task 4: Frontend — AuthContext and Keycloak JS removal

**Files:**
- Create: `frontend/src/context/AuthContext.tsx`
- Modify: `frontend/src/App.tsx:1-24`
- Modify: `frontend/src/components/ReportPage.tsx:1-75`
- Modify: `frontend/.env:1-4`

- [ ] **Step 1: Create AuthContext.tsx**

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

- [ ] **Step 2: Update App.tsx** — remove Keycloak JS, use AuthProvider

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

- [ ] **Step 3: Update ReportPage.tsx** — use AuthContext, complete download logic

```tsx
import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';

const ReportPage: React.FC = () => {
  const { authenticated, username, login, loading } = useAuth();
  const [downloadLoading, setDownloadLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const downloadReport = async () => {
    if (!username) {
      setError('Not authenticated');
      return;
    }
    try {
      setDownloadLoading(true);
      setError(null);
      setSuccess(false);

      const apiUrl = process.env.REACT_APP_API_URL || 'http://localhost:8000';
      const url = `${apiUrl}/reports?user_id=${encodeURIComponent(username)}`;

      const response = await fetch(url, { credentials: 'include' });

      if (response.status === 401) {
        setError('Session expired. Please log in again.');
        login();
        return;
      }
      if (response.status === 403) {
        setError('Access denied. You can only download your own reports.');
        return;
      }
      if (response.status === 404) {
        setError('Report not ready yet. Data is updated daily at 02:00 AM.');
        return;
      }
      if (!response.ok) {
        const errData = await response.json().catch(() => null);
        setError(errData?.detail || `Server error: ${response.status}`);
        return;
      }

      const reportData = await response.json();
      const today = new Date().toISOString().split('T')[0];
      const fileName = `bionicpro-report-${username}-${today}.json`;

      const blob = new Blob([JSON.stringify(reportData, null, 2)], { type: 'application/json' });
      const urlBlob = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = urlBlob;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(urlBlob);
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloadLoading(false);
    }
  };

  if (loading) {
    return <div className="flex items-center justify-center min-h-screen bg-gray-100">Loading...</div>;
  }

  if (!authenticated) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-gray-100">
        <button
          onClick={login}
          className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
        >
          Login
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-gray-100">
      <div className="p-8 bg-white rounded-lg shadow-md">
        <h1 className="text-2xl font-bold mb-6">Usage Reports</h1>
        <p className="mb-4 text-gray-600">Welcome, {username}!</p>

        <button
          onClick={downloadReport}
          disabled={downloadLoading}
          className={`px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 ${
            downloadLoading ? 'opacity-50 cursor-not-allowed' : ''
          }`}
        >
          {downloadLoading ? 'Generating Report...' : 'Download Report'}
        </button>

        {success && (
          <div className="mt-4 p-3 bg-green-100 text-green-700 rounded">
            Report downloaded successfully!
          </div>
        )}
        {error && (
          <div className="mt-4 p-3 bg-red-100 text-red-700 rounded">
            {error}
          </div>
        )}
      </div>
    </div>
  );
};

export default ReportPage;
```

- [ ] **Step 4: Update .env** — remove Keycloak vars

```
REACT_APP_API_URL=http://localhost:8000
```

- [ ] **Step 5: Verify frontend builds**

```bash
cd frontend && npm run build
# Expected: build completes without errors
```

- [ ] **Step 6: Commit**

```bash
git add frontend/src/context/AuthContext.tsx frontend/src/App.tsx frontend/src/components/ReportPage.tsx frontend/.env
git commit -m "feat: replace Keycloak JS with AuthContext via BFF"
```

---

### Task 5: Docker Compose — BFF Service and Network

**Files:**
- Modify: `docker-compose.yaml:1-42`

- [ ] **Step 1: Add app-network to all services and add BFF service**

Replace the entire `docker-compose.yaml`:

```yaml
version: '3.8'

services:
  keycloak_db:
    image: postgres:14
    environment:
      POSTGRES_DB: keycloak_db
      POSTGRES_USER: keycloak_user
      POSTGRES_PASSWORD: keycloak_password
    volumes:
      - ./postgres-keycloak-data:/var/lib/postgresql/data
    ports:
      - "5433:5432"
    networks:
      - app-network

  keycloak:
    image: quay.io/keycloak/keycloak:21.1
    environment:
      KEYCLOAK_ADMIN: admin
      KEYCLOAK_ADMIN_PASSWORD: admin_password
      KC_DB: postgres
      KC_DB_URL: jdbc:postgresql://keycloak_db:5432/keycloak_db
      KC_DB_USERNAME: keycloak_user
      KC_DB_PASSWORD: keycloak_password
    command:
      - start-dev
      - --import-realm
    volumes:
      - ./keycloak/realm-export.json:/opt/keycloak/data/import/realm-export.json
    ports:
      - "8080:8080"
    depends_on:
      - keycloak_db
    networks:
      - app-network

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
      API_URL: http://api:8000
      SESSION_SECRET: bionicpro-bff-secret-dev
    depends_on:
      - keycloak
    networks:
      - app-network

  frontend:
    build:
      context: ./frontend
      dockerfile: Dockerfile
    ports:
      - "3000:3000"
    environment:
      REACT_APP_API_URL: http://localhost:8000
    networks:
      - app-network

networks:
  app-network:
    driver: bridge
```

- [ ] **Step 2: Verify docker-compose config is valid**

```bash
docker compose config --quiet
# Expected: no output (valid config)
```

- [ ] **Step 3: Build and start all services**

```bash
docker compose up -d --build
# Expected: all containers start without errors
```

- [ ] **Step 4: Verify all services are running**

```bash
docker compose ps
# Expected: keycloak_db, keycloak, bff, frontend — all with status "Up"
```

- [ ] **Step 5: Verify BFF health**

```bash
curl -s http://localhost:4000/auth/me | jq .
# Expected: {"authenticated":false}
```

- [ ] **Step 6: Commit**

```bash
git add docker-compose.yaml
git commit -m "feat: add BFF service and app-network to docker-compose"
```

---

### Task 6: C4 Diagram Update

**Files:**
- Modify: `BionicPRO_C4_model.drawio`

- [ ] **Step 1: Add Keycloak and BFF containers to draw.io file**

Open `BionicPRO_C4_model.drawio` in draw.io (app.diagrams.net) and add:

**Keycloak** (Container, color #23A2D9):
- Label: `Keycloak` / `[Container: Keycloak 21.1]`
- Position: left of API, within BionicPRO boundary
- Connection: BFF → Keycloak (OAuth2/PKCE)

**BFF Service** (Container, color #32CD32 — green for new):
- Label: `BFF Service` / `[Container: Node.js/Express]`
- Position: between "Приложение для донастройки протеза" and API
- Connections:
  - Приложение для донастройки → BFF (HTTPS, session cookie)
  - BFF → Keycloak (OAuth2/PKCE)
  - BFF → API (HTTP, JWT injection)

**Update existing connections:**
- Remove: Приложение для донастройки → API (direct)
- Keep: Программа в чипе → API (device telemetry, not affected)

- [ ] **Step 2: Verify draw.io file contains new elements**

```bash
grep -c "BFF\|Keycloak" BionicPRO_C4_model.drawio
# Expected: >0 (new elements found)
```

- [ ] **Step 3: Commit**

```bash
git add BionicPRO_C4_model.drawio
git commit -m "feat: add Keycloak and BFF to C4 container diagram"
```

---

### Task 7: Integration Verification

- [ ] **Step 1: Restart all services from scratch**

```bash
docker compose down -v
docker compose up -d --build
sleep 30
```

- [ ] **Step 2: Verify PKCE login flow**

```bash
# Start PKCE flow
curl -v http://localhost:4000/auth/login 2>&1 | grep -i "location:"
# Expected: redirect to Keycloak with response_type=code&code_challenge=...&code_challenge_method=S256
```

- [ ] **Step 3: Verify frontend serves correctly**

```bash
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000
# Expected: 200
```

- [ ] **Step 4: Verify tokens not exposed in browser**

Open http://localhost:3000 in browser:
1. Open browser DevTools → Console
2. Type: `localStorage` — Expected: empty
3. Type: `sessionStorage` — Expected: empty
4. Open Application → Cookies → localhost:4000
5. Verify there is a session cookie with `HttpOnly: true`

- [ ] **Step 5: Full end-to-end manual test**

1. Open http://localhost:3000
2. Click "Login" — should redirect to Keycloak login page
3. Enter credentials: `user1` / `password123`
4. After redirect back, should see "Welcome, user1!" and "Download Report" button
5. Click "Download Report" — should attempt to download report JSON
6. Verify no access_token appears in any browser storage or JS context

- [ ] **Step 6: Commit final verification notes**

```bash
git add -A && git commit -m "chore: integration verification complete"
```
