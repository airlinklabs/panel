import { z } from 'zod'
/**
 * The body of a change: every field may be missing. Unlike `partial()`, a missing field stays missing. Zod would fill
 * in its default, and changing one limit would reset all others.
 */
export function changeOf<T extends z.ZodObject>(o: T): ReturnType<T['partial']> {
  const shape: Record<string, z.ZodType> = {}
  for (const [k, v] of Object.entries(o.shape)) {
    let s = v as z.ZodType
    while (s instanceof z.ZodDefault || s instanceof z.ZodPrefault) s = s.unwrap() as z.ZodType
    shape[k] = s.optional()
  }
  return z.object(shape) as unknown as ReturnType<T['partial']>
}
