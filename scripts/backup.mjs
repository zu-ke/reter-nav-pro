import { backup, DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = join(resolve(process.env.STARSHIP_DATA || join(root, 'data')), 'starship.sqlite')
if (!existsSync(source)) {
  console.error('还没有可备份的数据库，请先启动一次导航站。')
  process.exitCode = 1
} else {
  const dir = resolve(process.argv[2] || join(root, 'backups'))
  mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replaceAll(':', '-')
  const dest = join(dir, `starship-${stamp}.sqlite`)
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    // SQLite's backup API includes committed writes in the WAL.
    await backup(db, dest)
    copyFileSync(`${source}.key`, `${dest}.key`)
    const snapshot = new DatabaseSync(dest)
    try {
      // Session cookies from the original instance should not grant access after a restore.
      snapshot.exec('DELETE FROM sessions; PRAGMA wal_checkpoint(TRUNCATE);')
      const status = snapshot.prepare('PRAGMA quick_check').get()
      if (status.quick_check !== 'ok') throw new Error('备份验证未通过')
    } finally {
      snapshot.close()
    }
    console.log(`已备份并验证 ${dest}（${statSync(dest).size} 字节）`)
  } finally {
    db.close()
  }
}
