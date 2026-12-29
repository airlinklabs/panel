import starlight from '@astrojs/starlight'
import { defineConfig } from 'astro/config'

const group = (label, ...items) => ({ label, items })
export default defineConfig({
  site: process.env.DOCS_SITE ?? 'https://airlinklabs.github.io',
  base: process.env.DOCS_BASE ?? '/panel',
  integrations: [
    starlight({
      title: 'Airlink v3',
      logo: { light: './src/assets/logo-light.svg', dark: './src/assets/logo-dark.svg' },
      description: 'Host servers, virtual machines and websites yourself.',
      expressiveCode: { defaultProps: { frame: 'none' } },
      customCss: ['./src/styles/airlink.css'],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/airlinklabs/panel' }],
      editLink: { baseUrl: 'https://github.com/airlinklabs/panel/edit/main/apps/docs/' },
      sidebar: [
        group('Start', 'install', 'docker', 'nodes', 'first-server', 'migration'),
        group('Use servers', 'user-guide', 'files', 'backups', 'automations', 'databases', 'minecraft'),
        group(
          'Run a panel',
          'administration',
          'eggs',
          'networking',
          'websites',
          'virtual-machines',
          'updates',
          'command-line',
          'configuration',
          'billing',
          'free-hosting',
        ),
        group('Extend', 'api', 'webhooks', 'mcp', 'plugins', 'themes', 'store'),
        group('API reference', { autogenerate: { directory: 'reference' } }),
        group(
          'Good to know',
          'security',
          'privacy',
          'performance',
          'troubleshooting',
          'errors',
          'questions',
          'contributing',
          'translations',
        ),
      ],
    }),
  ],
})
