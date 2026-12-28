import { describe, expect, it } from 'vitest'
import { checkStorage } from '../src/storage'

describe('checkStorage', () => {
  it('cannot tell off Railway', () => {
    expect(checkStorage('/data/meter.db', {}).durable).toBeNull()
  })
  it('in-memory never survives', () => {
    expect(checkStorage(':memory:', {}).durable).toBe(false)
  })
  it('Railway without a volume is not durable', () => {
    const r = checkStorage('/data/meter.db', { RAILWAY_PROJECT_ID: 'p' })
    expect(r.durable).toBe(false)
    expect(r.detail).toMatch(/no Railway volume/)
  })
  it('Railway volume mounted elsewhere is not durable', () => {
    const r = checkStorage('/data/meter.db', { RAILWAY_PROJECT_ID: 'p', RAILWAY_VOLUME_MOUNT_PATH: '/app/data' })
    expect(r.durable).toBe(false)
    expect(r.detail).toMatch(/mounted at \/app\/data/)
  })
  it('Railway volume over DB_PATH is durable, and a sibling prefix does not count', () => {
    expect(checkStorage('/data/meter.db', { RAILWAY_PROJECT_ID: 'p', RAILWAY_VOLUME_MOUNT_PATH: '/data' }).durable).toBe(true)
    expect(checkStorage('/data2/meter.db', { RAILWAY_PROJECT_ID: 'p', RAILWAY_VOLUME_MOUNT_PATH: '/data' }).durable).toBe(false)
  })
})
