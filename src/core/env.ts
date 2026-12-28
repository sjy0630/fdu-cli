import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { baseDir } from './store';

export interface UisCredentials {
  username: string;
  password: string;
  source: string;
}

const WARNED_FILES = new Set<string>();

/**
 * 解析 .env 文本：支持空行、# 注释、export 前缀、单引号/双引号和行尾注释。
 */
export function parseEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const body = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = body.indexOf('=');
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = body.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val
        .slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    } else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1);
    } else {
      const commentIdx = val.search(/\s+#/);
      if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
    }
    out[key] = val;
  }
  return out;
}

function warnIfInsecure(file: string): void {
  if (process.platform === 'win32' || WARNED_FILES.has(file)) return;
  try {
    const mode = statSync(file).mode;
    if (mode & 0o077) {
      WARNED_FILES.add(file);
      process.stderr.write(`fdu：${file} 其他用户也能读取，建议收紧权限：chmod 600 "${file}"\n`);
    }
  } catch { /* 忽略权限检查失败 */ }
}

/**
 * 读取复旦 UIS 账号密码（FDU_UIS_USERNAME / FDU_UIS_PASSWORD，或简写 FDU_USERNAME / FDU_PASSWORD）。
 * 查找顺序：当前环境变量 → FDU_ENV_FILE → <profileDir>/.env → <baseDir>/.env → <cwd>/.env。
 */
export function loadUisCredentials(opts: {
  storeDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
} = {}): UisCredentials | null {
  const env = opts.env ?? process.env;
  const directUser = env.FDU_UIS_USERNAME || env.FDU_USERNAME;
  const directPass = env.FDU_UIS_PASSWORD || env.FDU_PASSWORD;
  if (directUser && directPass) {
    return { username: directUser, password: directPass, source: 'env' };
  }

  const candidates: string[] = [];
  if (env.FDU_ENV_FILE) candidates.push(env.FDU_ENV_FILE);
  if (opts.storeDir) candidates.push(join(opts.storeDir, '.env'));
  candidates.push(join(baseDir(env), '.env'));
  if (opts.cwd) candidates.push(join(opts.cwd, '.env'));

  for (const file of candidates) {
    if (!file || !existsSync(file)) continue;
    let parsed: Record<string, string>;
    try {
      parsed = parseEnv(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const username = directUser || parsed.FDU_UIS_USERNAME || parsed.FDU_USERNAME;
    const password = directPass || parsed.FDU_UIS_PASSWORD || parsed.FDU_PASSWORD;
    if (username && password) {
      warnIfInsecure(file);
      return { username, password, source: file };
    }
  }

  return null;
}
