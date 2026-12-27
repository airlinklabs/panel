/** Human-readable auth errors, keyed by API code (v2) and legacy `?err=` value. */
const AUTH_MESSAGES: Record<string, string> = {
  invalid_credentials: 'Email/username or password is incorrect.',
  account_locked: 'This account is temporarily locked. Please wait and try again.',
  too_many_attempts: 'Too many attempts. Please wait a minute before retrying.',
  invalid_input: 'Enter a valid email and a password of at least 8 characters with a number.',
  invalid_username: 'Username must be 3–20 letters or numbers.',
  user_exists: 'That email or username is already registered.',
  registration_disabled: 'Registration is closed on this panel.',
  missing_field: 'Please fill in every field.',
  password_mismatch: 'The two passwords do not match.',
  setup_already_complete: 'Setup is already complete. Log in instead.',
  setup_required: 'Please finish the first-run setup first.',
  api_unavailable: 'The API is unavailable. Check that the API process is running.',
};

/** Maps an API code to a human message. Auth and setup share the same table. */
function messageFor(code?: string | null): string | null {
  if (!code) return null;
  return AUTH_MESSAGES[code.toLowerCase()] ?? 'Something went wrong. Please try again.';
}

export function authMessage(code?: string | null): string | null {
  return messageFor(code);
}

/** Setup errors use the same codes (invalid input, mismatch, rate limit, ...). */
export function setupMessage(code?: string | null): string | null {
  return messageFor(code);
}
