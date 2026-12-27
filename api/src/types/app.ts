/** Types shared by middleware and module routes. */
export type SessionUser = {
  id: number;
  email: string;
  username: string;
  isAdmin: boolean;
  description: string;
};

export type SessionData = {
  user?: SessionUser;
  cookie?: { maxAge?: number };
};

export type ApiKeyRecord = {
  id: number;
  name: string;
  key: string;
  permissions: string;
  active: boolean;
  userId: number | null;
};

/** Hono context variables set by the middleware chain. */
export type AppEnv = {
  Variables: {
    requestId: string;
    sessionId: string;
    session: SessionData | null;
    apiKey: ApiKeyRecord | null;
  };
};
