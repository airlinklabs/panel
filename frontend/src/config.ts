/** Frontend environment - no database or daemon credentials belong here. */
export const config = {
  port: Number(Bun.env.PORT ?? 3000),
  apiBaseUrl: (Bun.env.API_BASE_URL ?? 'http://localhost:3001').replace(/\/$/, ''),
  appName: Bun.env.APP_NAME ?? 'Airlink',
  version: '0.1.0',
  /** Release codename, shown in the UI and in the setup wizard. */
  codename: Bun.env.CODENAME ?? 'NEOCHRON',
} as const;
