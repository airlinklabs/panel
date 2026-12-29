import { getCollection } from 'astro:content'
import type { APIRoute } from 'astro'

export const GET: APIRoute = async () =>
  new Response(
    (await getCollection('docs'))
      .filter((p) => p.id !== '404')
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((p) => `# ${p.data.title}\n\n${p.data.description ?? ''}\n\n${p.body ?? ''}`)
      .join('\n\n---\n\n'),
  )
