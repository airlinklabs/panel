import type { SecuritySettings } from '../lib/types';

function Toggle({
  name,
  label,
  hint,
  checked,
}: {
  name: string;
  label: string;
  hint: string;
  checked: boolean;
}) {
  return (
    <label class="checkbox-row">
      <input name={name} type="checkbox" value="true" checked={checked} />
      <span><strong>{label}</strong> {hint}</span>
    </label>
  );
}

/**
 * Security settings content (access, rate limits, banned IPs).
 * Used by the Security tab on the admin Settings page.
 */
export function AdminSecuritySections({ security }: { security: SecuritySettings }) {
  return (
    <>
      <section class="card section-spacing">
        <div class="card-heading">
          <div>
            <h2>Access</h2>
            <p class="muted small">Controls who can join the panel and how login attempts are limited.</p>
          </div>
        </div>
        <form method="post" action="/admin/security" class="stack section-spacing">
          <input type="hidden" name="action" value="save" />
          <Toggle
            name="allowRegistration"
            label="Allow registration"
            hint="Let new users create accounts on /register."
            checked={security.allowRegistration}
          />
          <Toggle
            name="rateLimitEnabled"
            label="Rate limiting"
            hint="Limit requests per IP address each minute."
            checked={security.rateLimitEnabled}
          />
          <div class="form-grid">
            <label>
              Requests per minute
              <input name="rateLimitRpm" type="number" min="1" max="10000" value={security.rateLimitRpm} required />
            </label>
            <label>
              Login attempts before lockout
              <input name="loginMaxAttempts" type="number" min="1" max="20" value={security.loginMaxAttempts} required />
            </label>
            <label>
              Lockout minutes
              <input name="loginLockoutMinutes" type="number" min="1" max="1440" value={security.loginLockoutMinutes} required />
            </label>
            <label>
              Upload limit (MB)
              <input name="uploadLimit" type="number" min="1" max="1024" value={security.uploadLimit} required />
            </label>
          </div>
          <Toggle
            name="hashApiKeys"
            label="Hash API keys"
            hint="Store new keys as SHA-256 hashes. Existing plain keys keep working."
            checked={security.hashApiKeys}
          />
          <Toggle
            name="enforceDaemonHttps"
            label="Use HTTPS for daemons"
            hint="Talk to daemon nodes over https instead of http."
            checked={security.enforceDaemonHttps}
          />
          <Toggle
            name="behindReverseProxy"
            label="Behind a reverse proxy"
            hint="Trust X-Forwarded-For for the client IP address and banned IP checks."
            checked={security.behindReverseProxy}
          />
          <div class="form-actions">
            <button type="submit" class="button button-primary">Save security settings</button>
          </div>
        </form>
      </section>

      <section class="card section-spacing">
        <div class="card-heading">
          <div>
            <h2>Banned IP addresses</h2>
            <p class="muted small">Banned addresses get a 403 response on the API when the panel is behind a reverse proxy.</p>
          </div>
        </div>
        <form method="post" action="/admin/security/ban" class="inline-form section-spacing">
          <input name="ip" type="text" placeholder="203.0.113.10" maxlength={39} required />
          <button type="submit" class="button button-small button-danger">Ban IP</button>
        </form>
        <div class="table-wrap">
          <table class="table admin-table">
            <thead><tr><th>IP address</th><th>Actions</th></tr></thead>
            <tbody>
              {security.bannedIps.length === 0
                ? <tr><td colspan={2} class="muted">No banned IP addresses.</td></tr>
                : security.bannedIps.map((ip) => (
                  <tr key={ip}>
                    <td class="mono">{ip}</td>
                    <td>
                      <form method="post" action="/admin/security/unban" class="inline-form">
                        <input type="hidden" name="ip" value={ip} />
                        <button type="submit" class="button button-small">Unban</button>
                      </form>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
