import { getCollection } from 'astro:content'
import type { APIRoute } from 'astro'
import { version } from '../../../api/package.json'

/** A list of all pages for language models. `llms-full.txt` contains their text. */
export const GET: APIRoute = async ({ site }) => {
  const pages = (await getCollection('docs')).filter((p) => p.id !== 'index' && p.id !== '404')
  const base = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/`, site)
  return new Response(
    `# Airlink\n\n> A self-hosted panel for game servers, apps, virtual machines and websites with a daemon in Rust. Free software under the MIT licence.\n\nVersion ${version}. Every page exists as Markdown.\n\nThe text of all pages: ${new URL('llms-full.txt', base)}\n\n## Documentation\n\n${pages
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((p) => `- [${p.data.title}](${new URL(`${p.id}.md`, base)}): ${p.data.description ?? ''}`)
      .join('\n')}\n`,
  )
}
