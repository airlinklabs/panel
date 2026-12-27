/** Tiny readable logger until a structured logger is migrated in a later phase. */
function line(level: string, message: string, extra?: unknown): void {
  const stamp = new Date().toISOString();
  const suffix = extra === undefined ? '' : ` ${safeStringify(extra)}`;
  console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log'](
    `[${stamp}] ${level.toUpperCase()} ${message}${suffix}`,
  );
}

function safeStringify(value: unknown): string {
  if (value instanceof Error) return value.stack ?? value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const logger = {
  info: (message: string, extra?: unknown) => line('info', message, extra),
  warn: (message: string, extra?: unknown) => line('warn', message, extra),
  error: (message: string, extra?: unknown) => line('error', message, extra),
};
