import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  settings?: PanelSettings;
  path?: string;
  error?: string;
};

const EXAMPLE = `{
  "meta": { "version": "PTDL_v2" },
  "name": "Minecraft Java",
  "description": "Vanilla Minecraft server",
  "author": "example",
  "startup": "java -Xms128M -Xmx{{SERVER_MEMORY}}M -jar server.jar",
  "config": {
    "files": {},
    "startup": { "done": "Done" },
    "stop": "stop"
  },
  "docker_images": {
    "Java 21": "eclipse-temurin:21-jdk-jammy"
  },
  "variables": [],
  "scripts": {}
}`;

export function AdminImageImportPage({ user, settings, path, error }: Props) {
  return (
    <Layout title="Import image" user={user} settings={settings} path={path}>
      <PageHeader
        title="Import image"
        subtitle="Paste a Pterodactyl egg or Airlink image JSON to install it as a server template."
        action={{ label: 'Back to images', href: '/admin/images' }}
      />
      <Flash message={error} />

      <form method="post" action="/admin/images/import" class="card image-form section-spacing">
        <label>
          Egg JSON
          <textarea name="json" rows={22} spellcheck={false} class="mono" placeholder={EXAMPLE} required />
          <span class="muted small">
            Pterodactyl eggs (<code>meta.version = PTDL_v2</code>) are mapped into the classic Airlink
            image fields automatically.
          </span>
        </label>
        <div class="form-actions section-spacing">
          <button type="submit" class="button button-primary">Import image</button>
          <a class="button" href="/admin/images">Cancel</a>
        </div>
      </form>
    </Layout>
  );
}
