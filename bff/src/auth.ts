import { Router } from 'express';
import { generators, Issuer } from 'openid-client';

export const authRouter = Router();

const KEYCLOAK_INTERNAL_URL = process.env.KEYCLOAK_INTERNAL_URL || process.env.KEYCLOAK_URL || 'http://localhost:8080';
const KEYCLOAK_URL = process.env.KEYCLOAK_URL || 'http://localhost:8080';
const KEYCLOAK_REALM = process.env.KEYCLOAK_REALM || 'reports-realm';
const CLIENT_ID = process.env.KEYCLOAK_CLIENT_ID || 'reports-frontend';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
const BFF_URL = process.env.BFF_URL || 'http://localhost:4000';

let client: any;

async function getClient() {
  if (!client) {
    const issuer = await Issuer.discover(`${KEYCLOAK_INTERNAL_URL}/realms/${KEYCLOAK_REALM}`);
    if (KEYCLOAK_INTERNAL_URL !== KEYCLOAK_URL) {
      const md = issuer.metadata as Record<string, string>;
      for (const key of ['token_endpoint', 'jwks_uri', 'introspection_endpoint', 'revocation_endpoint', 'userinfo_endpoint']) {
        if (md[key] && md[key].startsWith(KEYCLOAK_URL)) {
          md[key] = md[key].replace(KEYCLOAK_URL, KEYCLOAK_INTERNAL_URL);
        }
      }
    }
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
  let logoutUrl = `${KEYCLOAK_URL}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/logout?redirect_uri=${encodeURIComponent(FRONTEND_URL)}`;
  res.redirect(logoutUrl);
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
