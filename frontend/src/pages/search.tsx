import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, SearchResult, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  query: string;
  results: SearchResult[];
  loadError?: boolean;
  settings?: PanelSettings;
  path?: string;
};

const TYPE_LABEL: Record<string, string> = {
  server: 'Server',
  user: 'User',
  node: 'Node',
  image: 'Image',
};

export function SearchPage({ user, query, results, loadError, settings, path }: Props) {
  return (
    <Layout title="Search" user={user} settings={settings} path={path}>
      <PageHeader title={query ? `Results for “${query}”` : 'Search'} subtitle="Servers you can open, plus admin records for admins." />
      <form method="get" action="/search" class="inline-form section-spacing">
        <input name="q" type="search" value={query} placeholder="Server name, UUID, user, node or image" maxlength={100} />
        <button type="submit" class="button button-primary">Search</button>
      </form>
      {loadError ? (
        <p class="flash flash-error">Could not search the API. Try again shortly.</p>
      ) : !query ? (
        <p class="muted">Type a search term above.</p>
      ) : results.length === 0 ? (
        <p class="muted">No matches.</p>
      ) : (
        <section class="card table-card section-spacing">
          <div class="table-wrap">
            <table class="table admin-table">
              <thead><tr><th>Type</th><th>Name</th><th>Details</th></tr></thead>
              <tbody>
                {results.map((result, index) => (
                  <tr key={`${result.type}-${result.url}-${index}`}>
                    <td><span class="badge badge-neutral">{TYPE_LABEL[result.type] ?? result.type}</span></td>
                    <td><a href={result.url}>{result.label}</a></td>
                    <td class="muted">{result.sub}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </Layout>
  );
}
