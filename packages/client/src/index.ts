import createClient, { type ClientOptions } from 'openapi-fetch'
import type { paths } from './schema.ts'

export type { components, operations, paths } from './schema.ts'
/** Typed client for the Airlink API. Pass `{ baseUrl, headers: { authorization: 'Bearer <API key>' } }`. */
export const createAirlink = (o: ClientOptions) => createClient<paths>(o)
