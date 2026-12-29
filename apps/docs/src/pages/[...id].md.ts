import { type CollectionEntry, getCollection } from 'astro:content'
import type { APIRoute } from 'astro'

/** Every page as Markdown, under its own address with `.md` at the end. */
export const getStaticPaths = async () =>
  (await getCollection('docs'))
    .filter((p) => p.id !== 'index')
    .map((p) => ({ params: { id: p.id }, props: { p } }))
export const GET: APIRoute<{ p: CollectionEntry<'docs'> }> = ({ props: { p } }) =>
  new Response(`# ${p.data.title}\n\n${p.data.description ?? ''}\n\n${p.body ?? ''}`)
