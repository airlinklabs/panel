import { api } from '../lib/api.ts'

export const passkeysPossible = () =>
  typeof PublicKeyCredential !== 'undefined' && isSecureContext && !/^[\d.]+$|:/.test(location.hostname)
/** Signs in, or confirms the identity of the signed-in person. */
export async function signWithPasskey(elevate = false) {
  const { options, flow } = await api.post('/auth/passkey/options')
  const c = (await navigator.credentials.get({
    publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options as any),
  })) as PublicKeyCredential
  return api.post('/auth/passkey', { body: { flow, response: c.toJSON(), elevate } })
}
export async function addPasskey(name: string) {
  const { options, flow } = await api.post('/account/passkeys/options')
  const c = (await navigator.credentials.create({
    publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options as any),
  })) as PublicKeyCredential
  await api.post('/account/passkeys', { body: { flow, name, response: c.toJSON() } })
}
