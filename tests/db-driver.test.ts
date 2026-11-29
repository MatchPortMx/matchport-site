import { neon } from '@neondatabase/serverless'
import { Client } from 'pg'
import { beforeEach, expect, it, vi } from 'vitest'
import { connectPreRegistrationDb } from '../src/lib/db'

const rows = [{ created: true }]
const httpQuery = vi.fn(async () => rows)
const tcpQuery = vi.fn(async () => ({ rows }))
const connect = vi.fn(async () => {})
const end = vi.fn(async () => {})

vi.mock('@neondatabase/serverless', () => ({
  neon: vi.fn(() => ({ query: httpQuery })),
}))
vi.mock('pg', () => ({
  Client: vi.fn(
    class {
      connect = connect
      query = tcpQuery
      end = end
    },
  ),
}))

beforeEach(() => vi.clearAllMocks())

it('db.selects_neon_http_for_neon_host', async () => {
  for (const host of ['ep-example.neon.tech', 'database.example.invalid']) {
    const url = `postgresql://test@${host}/test`
    expect(await connectPreRegistrationDb(url)('SELECT $1', [1])).toBe(rows)
    expect(neon).toHaveBeenLastCalledWith(url)
    expect(httpQuery).toHaveBeenLastCalledWith('SELECT $1', [1])
  }
  expect(Client).not.toHaveBeenCalled()
})

it('db.selects_pg_tcp_for_localhost', async () => {
  for (const host of ['localhost', '127.0.0.1']) {
    const url = `postgresql://test@${host}:5433/test`
    expect(await connectPreRegistrationDb(url)('SELECT $1', [1])).toBe(rows)
    expect(Client).toHaveBeenLastCalledWith({ connectionString: url })
    expect(tcpQuery).toHaveBeenLastCalledWith('SELECT $1', [1])
  }
  expect(connect).toHaveBeenCalledTimes(2)
  expect(end).toHaveBeenCalledTimes(2)
  expect(neon).not.toHaveBeenCalled()
})
