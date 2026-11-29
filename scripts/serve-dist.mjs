// Tiny static file server for Playwright/LHCI against the local build —
// deliberately dependency-free (node:http + node:fs only, no `serve` dep).
// The @astrojs/cloudflare v14 adapter emits static assets in dist/client
// (dist/server holds the Worker bundle), so dist/client is the document root.
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../dist/client', import.meta.url))
const types = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
}

if (!existsSync(root)) {
  console.error('dist/client not found — run `npm run build` first')
  process.exit(1)
}

createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1')
  let file = resolve(root, `.${decodeURIComponent(pathname)}`)
  if (file !== root && !file.startsWith(`${root}${sep}`)) {
    res.writeHead(403).end('forbidden')
    return
  }
  if (existsSync(file) && statSync(file).isDirectory()) {
    if (!pathname.endsWith('/')) {
      res.writeHead(308, { location: `${pathname}/` }).end()
      return
    }
    file = join(file, 'index.html')
  }
  if (!existsSync(file) || statSync(file).isDirectory()) {
    res
      .writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      .end('not found')
    return
  }
  res.writeHead(200, {
    'content-type': types[extname(file)] ?? 'application/octet-stream',
  })
  createReadStream(file).pipe(res)
}).listen(4321, '127.0.0.1', () => {
  console.error(`serving ${root} at http://127.0.0.1:4321`)
})
