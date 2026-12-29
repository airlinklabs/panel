import { readFile } from 'node:fs/promises'
import ipaddr from 'ipaddr.js'
import { type CountryResponse, Reader } from 'mmdb-lib'
import { log } from './log.ts'

const dir = process.env.AIRLINK_BUNDLED
  ? new URL('./geo/', import.meta.url)
  : new URL('../../node_modules/@ip-location-db/geo-whois-asn-country-mmdb/', import.meta.url)
/**
 * Country code of an address, from a file that comes with the panel. No address leaves the panel for this.
 * The file is only read when someone signs in, so it does not take up memory all the time.
 */
export async function countryOf(ip: string): Promise<string | null> {
  try {
    const a = ipaddr.process(ip)
    if (a.range() !== 'unicast') return null
    const file = await readFile(new URL(`geo-whois-asn-country-${a.kind()}.mmdb`, dir))
    // This file has the code at the top level, unlike the format that the library describes.
    const r = new Reader<CountryResponse>(file).get(a.toString()) as { country_code?: string } | null
    return /^[A-Z]{2}$/.test(r?.country_code ?? '') ? r!.country_code! : null
  } catch (err) {
    log.warn({ err }, 'could not look up a country')
    return null
  }
}
