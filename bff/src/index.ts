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

const apiProxy = createProxyMiddleware({
  target: process.env.API_URL || 'http://localhost:8000',
  changeOrigin: true,
  pathRewrite: { '^/api': '' },
});

app.use('/api', (req, res, next) => {
  const tokens = req.session.tokens;
  if (!tokens?.access_token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  req.headers['authorization'] = `Bearer ${tokens.access_token}`;
  apiProxy(req, res, next);
});

app.listen(PORT, () => {
  console.log(`BFF service running on port ${PORT}`);
});
