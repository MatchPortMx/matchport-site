import { env } from 'cloudflare:workers'
import type { APIRoute } from 'astro'
import { requestBindingsSafe } from '../../lib/guards'
import { workerJson } from '../../lib/headers'

export const prerender = false

export const ALL: APIRoute = ({ site, url }) =>
  requestBindingsSafe(env, url, site)
    ? workerJson({ ok: true })
    : workerJson({ ok: false, error: 'server' }, 500)
