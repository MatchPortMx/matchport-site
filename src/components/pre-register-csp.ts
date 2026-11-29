import { z } from 'zod'

// Zod probes new Function while initializing object schemas unless JIT is off.
// This must run before the island imports its validation schema.
if (typeof window !== 'undefined') z.config({ jitless: true })
