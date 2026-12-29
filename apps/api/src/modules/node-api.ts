import type { ServerPermission } from '@airlink/schemas'
import { z } from 'zod'
import type { RouteDocs } from '../core/http.ts'

/**
 * Endpoints served by the daemon. The panel authorizes and relays; a browser may also call the node directly.
 * The panel never looks into these requests, so the shapes here only describe them, for the documentation.
 * They have to match `crates/airlinkd/src/api.rs` of the daemon.
 */
const path = z.string().describe('Path inside the folder of the server, such as `plugins/config.yml`')
const folder = z.string().optional().describe('A folder. Without it, the folder of the server itself')
const root = z.string().default('').describe('Folder that the paths start in')
const ids = z.array(z.string()).optional().describe('Entries of the recycle bin')
const bytes = z.number().describe('Bytes')
const entry = z.object({
  name: z.string(),
  kind: z.enum(['file', 'dir', 'link', 'other']),
  size: bytes,
  mode: z.string().describe('Permissions, such as `644`'),
  modified: z.number().describe('Unix time in milliseconds'),
  target: z.string().nullable().describe('Where a link points to'),
  etag: z.string().describe('Changes with every change of the file'),
})
const stats = z.object({
  state: z.string(),
  cpu: z.number().describe('Percent of one core'),
  memory: bytes,
  disk: bytes,
  netRx: z.number().describe('Bytes per second'),
  netTx: z.number().describe('Bytes per second'),
  players: z.number().nullable(),
  maxPlayers: z.number().nullable(),
  startedAt: z.number().nullable().describe('Unix time in seconds'),
})
const line = z.object({
  s: z.number().describe('Number of the line'),
  t: z.number().describe('Unix time in milliseconds'),
  x: z.string().describe('The text, with color codes'),
  c: z.string().optional().describe('Code of a message from Airlink itself'),
})
const text = (what: string) => ({ content: { 'text/plain': { schema: z.string().describe(what) } } })
const binary = { consumes: ['application/octet-stream'], body: z.string().describe('The content') }

export const nodeRoutes: [
  method: string,
  path: string,
  permission: ServerPermission,
  summary: string,
  docs: RouteDocs,
][] = [
  [
    'GET',
    '/files',
    'server.files.read',
    'List a folder',
    {
      querystring: z.object({ path: folder }),
      response: {
        200: z.object({
          entries: z.array(entry.extend({ protected: z.boolean().optional() })),
          disk: z.object({ used: bytes, limit: bytes }),
        }),
      },
    },
  ],
  [
    'GET',
    '/files/content',
    'server.files.read',
    'Read a text file',
    {
      about: 'Up to 8 MB. The header `ETag` is the version of the file.',
      querystring: z.object({ path }),
      response: { 200: text('The content') },
    },
  ],
  [
    'PUT',
    '/files/content',
    'server.files.write',
    'Write a file. Send If-Match to detect changes made elsewhere.',
    {
      about:
        'Up to 8 MB. The body is the new content as it is. With `If-Match: <etag>`, a file that changed in the meantime is not overwritten and the answer is 412. With `If-None-Match: *`, only a new file is written.',
      querystring: z.object({ path }),
      ...binary,
      response: { 200: entry },
    },
  ],
  [
    'GET',
    '/files/download',
    'server.files.read',
    'Download a file, or several as an archive',
    {
      about: 'One file with `path`, or a ZIP archive with `root` and `paths`. Single files support `Range`.',
      querystring: z.object({
        path: path.optional(),
        root: folder,
        paths: z.string().optional().describe('JSON list of names in `root`, such as `["world","logs"]`'),
      }),
      response: { 200: { content: { 'application/octet-stream': { schema: z.string() } } } },
    },
  ],
  [
    'GET',
    '/files/stat',
    'server.files.read',
    'Metadata of one path',
    { querystring: z.object({ path }), response: { 200: entry } },
  ],
  [
    'GET',
    '/files/archive',
    'server.files.read',
    'List the contents of an archive',
    {
      querystring: z.object({ path }),
      response: {
        200: z.object({
          entries: z.array(z.object({ name: z.string(), size: bytes, dir: z.boolean() })),
          truncated: z.boolean().describe('The archive has more than 5000 entries'),
        }),
      },
    },
  ],
  [
    'POST',
    '/files/mkdir',
    'server.files.write',
    'Create a folder',
    { body: z.object({ path }), response: { 204: z.null() } },
  ],
  [
    'POST',
    '/files/move',
    'server.files.write',
    'Move or rename',
    {
      body: z.object({
        root,
        items: z.array(z.object({ from: z.string(), to: z.string() })),
        overwrite: z.boolean().default(false),
      }),
      response: { 204: z.null() },
    },
  ],
  [
    'POST',
    '/files/chmod',
    'server.files.write',
    'Change permissions',
    {
      body: z.object({
        root,
        items: z.array(z.object({ path: z.string(), mode: z.string().describe('Such as `755`') })),
      }),
      response: { 204: z.null() },
    },
  ],
  [
    'POST',
    '/files/delete',
    'server.files.delete',
    'Move to the recycle bin or delete permanently',
    {
      body: z.object({ root, paths: z.array(z.string()), permanent: z.boolean().default(false) }),
      response: { 200: z.object({ trash: z.array(z.string()).describe('Entries of the recycle bin') }) },
    },
  ],
  [
    'GET',
    '/files/search',
    'server.files.read',
    'Search names and contents',
    {
      querystring: z.object({
        q: z.string().max(200).describe('What to look for'),
        root: folder,
        content: z.enum(['true', 'false']).default('false').describe('Also search in files up to 4 MB'),
      }),
      response: {
        200: z.object({
          matches: z.array(
            entry.extend({
              path: z.string(),
              line: z.number().nullable(),
              text: z.string().nullable(),
            }),
          ),
          truncated: z.boolean().describe('There is more than 300 matches or 20 seconds allow'),
        }),
      },
    },
  ],
  [
    'GET',
    '/files/size',
    'server.files.read',
    'Total size of a folder',
    {
      querystring: z.object({ path: folder }),
      response: { 200: z.object({ bytes, entries: z.number() }) },
    },
  ],
  [
    'POST',
    '/files/uploads',
    'server.files.write',
    'Start or resume an upload',
    {
      about: 'The same path, size and fingerprint continue an upload that was interrupted at `offset`.',
      body: z.object({
        path,
        size: bytes,
        overwrite: z.boolean().default(false),
        fingerprint: z.string().default('').describe('Your own mark for the file, such as its checksum'),
      }),
      response: {
        200: z.object({
          id: z.string(),
          offset: z.number().describe('Bytes that have already arrived'),
          chunkSize: z.number().describe('Bytes to send with each request'),
        }),
      },
    },
  ],
  [
    'PATCH',
    '/files/uploads/:upload',
    'server.files.write',
    'Send the next part of an upload',
    {
      about:
        'The body is the part itself. The header `Upload-Offset` says where it starts and has to be the last `offset`. The file appears when the last part has arrived.',
      ...binary,
      response: { 200: z.object({ offset: z.number(), done: z.boolean() }) },
    },
  ],
  [
    'DELETE',
    '/files/uploads/:upload',
    'server.files.write',
    'Discard an upload',
    { response: { 204: z.null() } },
  ],
  [
    'GET',
    '/files/trash',
    'server.files.read',
    'Contents of the recycle bin',
    {
      response: {
        200: z.object({
          items: z.array(
            z.object({
              id: z.string(),
              path: z.string(),
              size: bytes,
              kind: z.string(),
              deletedAt: z.number().describe('Unix time in seconds'),
              userId: z.string(),
            }),
          ),
          retentionHours: z.number(),
        }),
      },
    },
  ],
  [
    'POST',
    '/files/trash/restore',
    'server.files.write',
    'Restore from the recycle bin',
    {
      body: z.object({ ids }),
      response: { 200: z.object({ paths: z.array(z.string()) }) },
    },
  ],
  [
    'POST',
    '/files/trash/empty',
    'server.files.delete',
    'Empty the recycle bin',
    {
      about: 'Without `ids`, everything in it is deleted.',
      body: z.object({ ids }),
      response: { 204: z.null() },
    },
  ],
  [
    'GET',
    '/files/versions',
    'server.files.read',
    'Earlier versions of a file',
    {
      querystring: z.object({ path }),
      response: {
        200: z.array(
          z.object({
            id: z.string(),
            path: z.string(),
            size: bytes,
            at: z.number().describe('Unix time in seconds'),
            userId: z.string(),
          }),
        ),
      },
    },
  ],
  [
    'GET',
    '/files/versions/content',
    'server.files.read',
    'Read an earlier version',
    {
      querystring: z.object({ id: z.string().describe('The version') }),
      response: { 200: text('The content') },
    },
  ],
  [
    'GET',
    '/console/log',
    'server.console.read',
    'Recent console output',
    {
      querystring: z.object({
        lines: z.coerce.number().int().default(5000),
        format: z.enum(['text']).optional().describe('Plain text without colors instead of JSON'),
      }),
      response: { 200: z.object({ lines: z.array(line) }) },
    },
  ],
  ['GET', '/stats', 'server.console.read', 'Current resource usage', { response: { 200: stats } }],
  [
    'GET',
    '/processes',
    'server.console.read',
    'Running programs',
    {
      response: {
        200: z.object({
          list: z.array(
            z.object({
              pid: z.number(),
              parent: z.number(),
              name: z.string(),
              exe: z.string().nullable(),
              args: z.array(z.string()),
              cpuMs: z.number().describe('Processor time so far, in milliseconds'),
              memory: bytes,
            }),
          ),
        }),
      },
    },
  ],
]
