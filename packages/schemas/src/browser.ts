import { z } from 'zod'

// Zod compiles faster checks with `new Function`, which the panel's content security policy forbids.
z.config({ jitless: true })

export * from './image.ts'
