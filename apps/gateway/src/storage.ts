import { resolve, sep } from 'node:path'

export interface StorageCheck {
  /** true: the database survives a restart; false: it will not; null: cannot tell */
  durable: boolean | null
  detail: string
}

/**
 * Will the SQLite file outlive this container? Open sessions and their last signatures live
 * there; lose it and the gateway can no longer close those channels (their funders must
 * reclaim the deposits through the refund path). On Railway the answer is known: a file
 * is kept only on a volume, and Railway names the volume's mount path in the env.
 */
export function checkStorage(dbPath: string, env: NodeJS.ProcessEnv = process.env): StorageCheck {
  if (dbPath === ':memory:' || dbPath === '') return { durable: false, detail: 'DB_PATH is in memory' }
  const file = resolve(dbPath)
  if (env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_NAME) {
    const mount = env.RAILWAY_VOLUME_MOUNT_PATH
    if (!mount) return { durable: false, detail: `no Railway volume is attached, so ${file} is wiped on every redeploy and restart: attach one at ${resolve(file, '..')}` }
    const root = resolve(mount)
    if (file !== root && !file.startsWith(root + sep)) return { durable: false, detail: `the Railway volume is mounted at ${root} but DB_PATH is ${file}: mount it at ${resolve(file, '..')} or move DB_PATH under it` }
    return { durable: true, detail: `on the Railway volume at ${root}` }
  }
  return { durable: null, detail: file }
}
