/**
 * 远端业务数据备份（冷热分离）：
 * - 默认核心热备：WAL 安全快照 projects.db + data + .env（不含 27G public/uploads，单包 < 50MB，默认保留 10 份）
 * - 完整备份（--full）：在热备基础上额外打包 public/uploads（默认保留 3 份）
 * 用法：
 *   npm run backup:remote
 *   node scripts/backup-remote-once.mjs --full
 *   npm run backup:remote -- --pull
 * 环境变量与 deploy-remote-once.mjs 相同（DEPLOY_SSH_HOST / KEY / PASS 等）。
 */
import { mkdirSync, existsSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client } from 'ssh2';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.DEPLOY_SSH_HOST || '8.163.127.198';
const USER = process.env.DEPLOY_SSH_USER || 'root';
const PASS = process.env.DEPLOY_SSH_PASS || '';
const REMOTE = process.env.DEPLOY_REMOTE_DIR || '/var/www/my-storyboard-site';
const KEY_PATH = process.env.DEPLOY_SSH_KEY || path.join(homedir(), '.ssh', 'id_ed25519');
const BACKUP_REMOTE_DIR = process.env.BACKUP_REMOTE_DIR || '/root/studio-backups';
const FULL =
  process.argv.includes('--full') ||
  process.env.BACKUP_FULL === '1' ||
  process.env.BACKUP_FULL === 'true';
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP || (FULL ? 3 : 10));
const BACKUP_PREFIX = FULL ? 'studio-full' : 'studio-hot';
const PULL =
  process.argv.includes('--pull') ||
  process.env.BACKUP_PULL === '1' ||
  process.env.BACKUP_PULL === 'true';
const LOCAL_DIR =
  process.env.BACKUP_LOCAL_DIR ||
  path.join(homedir(), 'lhz-studio-backups');

function connect() {
  const opts = { host: HOST, port: 22, username: USER, readyTimeout: 20000 };
  if (existsSync(KEY_PATH)) {
    opts.privateKey = readFileSync(KEY_PATH);
    console.log(`>>> 使用 SSH 密钥：${KEY_PATH}`);
  } else if (PASS) {
    opts.password = PASS;
    console.log('>>> 使用密码登录（建议先运行 setup-ssh-and-env.mjs 配置密钥）');
  } else {
    throw new Error('未找到 SSH 密钥且未设置 DEPLOY_SSH_PASS');
  }
  return new Promise((resolve, reject) => {
    const conn = new Client();
    conn.on('ready', () => resolve(conn)).on('error', reject).connect(opts);
  });
}

function sshExec(conn, cmd) {
  return new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      let out = '';
      let errOut = '';
      stream.on('close', (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`exit ${code}: ${errOut || out}`));
      });
      stream.on('data', (d) => {
        out += d;
        process.stdout.write(d);
      });
      stream.stderr.on('data', (d) => {
        errOut += d;
        process.stderr.write(d);
      });
    });
  });
}

function sftpGet(sftp, remotePath, localPath) {
  return new Promise((resolve, reject) => {
    sftp.fastGet(remotePath, localPath, (err) => (err ? reject(err) : resolve()));
  });
}

async function main() {
  const conn = await connect();
  console.log(
    FULL
      ? '>>> SSH 已连接，执行完整备份（含 public/uploads）…'
      : '>>> SSH 已连接，执行核心热备（projects.db + data + .env，不含 public/uploads）…'
  );

  const backupScript = `
set -e
mkdir -p ${BACKUP_REMOTE_DIR}
cd ${REMOTE}
STAMP=$(date +%Y%m%d-%H%M%S)
TAR=${BACKUP_REMOTE_DIR}/${BACKUP_PREFIX}-$STAMP.tar.gz
STAGE_DIR=$(mktemp -d)
trap 'rm -rf "$STAGE_DIR"' EXIT
TAR_ARGS=""
HAS_ITEMS=0

if [ -f projects.db ]; then
  if node --input-type=module -e "import Database from 'better-sqlite3'; const db = new Database('projects.db', { timeout: 5000 }); await db.backup(process.argv[1]); db.close();" "$STAGE_DIR/projects.db" 2>/dev/null; then
    TAR_ARGS="$TAR_ARGS -C $STAGE_DIR projects.db"
    HAS_ITEMS=1
  elif command -v sqlite3 >/dev/null 2>&1 && sqlite3 projects.db ".timeout 5000" ".backup '$STAGE_DIR/projects.db'"; then
    TAR_ARGS="$TAR_ARGS -C $STAGE_DIR projects.db"
    HAS_ITEMS=1
  else
    cp -f projects.db "$STAGE_DIR/projects.db"
    TAR_ARGS="$TAR_ARGS -C $STAGE_DIR projects.db"
    if [ -f projects.db-wal ]; then
      cp -f projects.db-wal "$STAGE_DIR/projects.db-wal"
      TAR_ARGS="$TAR_ARGS projects.db-wal"
    fi
    if [ -f projects.db-shm ]; then
      cp -f projects.db-shm "$STAGE_DIR/projects.db-shm"
      TAR_ARGS="$TAR_ARGS projects.db-shm"
    fi
    HAS_ITEMS=1
  fi
fi

REMOTE_ITEMS=""
test -d data && REMOTE_ITEMS="$REMOTE_ITEMS data"
test -f .env && REMOTE_ITEMS="$REMOTE_ITEMS .env"
if [ "${FULL ? '1' : '0'}" = "1" ] && [ -d public/uploads ]; then
  REMOTE_ITEMS="$REMOTE_ITEMS public/uploads"
fi

if [ -n "$REMOTE_ITEMS" ]; then
  TAR_ARGS="$TAR_ARGS -C ${REMOTE} $REMOTE_ITEMS"
  HAS_ITEMS=1
fi

if [ "$HAS_ITEMS" -ne 1 ]; then
  echo ">>> 没有可备份文件（projects.db / data / .env${FULL ? ' / public/uploads' : ''} 均不存在）"
  exit 1
fi
# 线上 uploads/data 持续写入时，tar 可能报 file changed as we read it 并以 exit 1 结束，包通常仍可用
set +e
tar czf "$TAR" $TAR_ARGS
TAR_CODE=$?
set -e
if [ "$TAR_CODE" -ne 0 ]; then
  if [ "$TAR_CODE" -eq 1 ] && [ -s "$TAR" ]; then
    echo ">>> tar 警告：打包时有文件变化，备份包仍保留"
  else
    echo ">>> tar 失败 exit $TAR_CODE"
    exit "$TAR_CODE"
  fi
fi
BYTES=$(stat -c %s "$TAR")
ls -lh "$TAR"
ls -1t ${BACKUP_REMOTE_DIR}/${BACKUP_PREFIX}-*.tar.gz 2>/dev/null | tail -n +$(( ${BACKUP_KEEP} + 1 )) | xargs -r rm -f
echo BACKUP_BYTES=$BYTES
echo BACKUP_PATH=$TAR
`.trim();

  const out = await sshExec(conn, backupScript);
  const match = out.match(/BACKUP_PATH=(.+)/);
  const remoteTar = match?.[1]?.trim();
  const bytesMatch = out.match(/BACKUP_BYTES=(\d+)/);
  const remoteBytes = bytesMatch ? Number(bytesMatch[1]) : 0;
  if (!remoteTar) throw new Error('未获取到备份文件路径');

  if (PULL) {
    mkdirSync(LOCAL_DIR, { recursive: true });
    const localName = path.basename(remoteTar);
    const localPath = path.join(LOCAL_DIR, localName);
    const sftp = await new Promise((resolve, reject) => {
      conn.sftp((err, s) => (err ? reject(err) : resolve(s)));
    });
    console.log(`>>> 拉回本机：${localPath}`);
    await sftpGet(sftp, remoteTar, localPath);
    const localBytes = statSync(localPath).size;
    if (remoteBytes > 0 && localBytes !== remoteBytes) {
      throw new Error(`本机文件大小不一致（远端 ${remoteBytes}，本机 ${localBytes}），请重试 --pull`);
    }
    console.log(`>>> 本机备份：${localPath} (${(localBytes / 1024 / 1024).toFixed(1)} MB)`);
  }

  conn.end();
  console.log(`>>> 远端备份完成（${FULL ? '完整模式 --full' : '核心热备模式'}）：${remoteTar}`);
  if (!FULL) {
    console.log('>>> 提示：如需同时打包 public/uploads，请追加 --full');
  }
  if (!PULL) {
    console.log('>>> 提示：加 --pull 可拉回本机，例如 npm run backup:remote -- --pull');
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
