/** Plugins act without a person. This valid id belongs to nobody, so lookups by user simply find nothing. */
export const NOBODY = '00000000-0000-0000-0000-000000000000'
/** For columns that refer to a user. */
export const personId = (id: string | null | undefined) => (id && id !== NOBODY ? id : null)
