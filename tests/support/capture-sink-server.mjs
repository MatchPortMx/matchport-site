import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

const directory = new URL('../../.wrangler/', import.meta.url)
const file = new URL('capture-sink.jsonl', directory)
mkdirSync(directory, { recursive: true })
const reset = () => writeFileSync(file, '', { mode: 0o600 })
reset()

createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200).end()
    return
  }
  if (request.method !== 'POST') {
    response.writeHead(404).end()
    return
  }
  try {
    if (request.url === '/reset') {
      reset()
    } else if (request.url === '/') {
      let size = 0
      const chunks = []
      for await (const chunk of request) {
        size += chunk.length
        if (size > 64 * 1024) {
          response.writeHead(413).end()
          return
        }
        chunks.push(chunk)
      }
      const capture = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      appendFileSync(file, `${JSON.stringify(capture)}\n`, { mode: 0o600 })
    } else {
      response.writeHead(404).end()
      return
    }
    response.writeHead(204).end()
  } catch {
    response.writeHead(400).end()
  }
}).listen(Number(process.env.CAPTURE_SINK_PORT ?? 8789), '127.0.0.1')
