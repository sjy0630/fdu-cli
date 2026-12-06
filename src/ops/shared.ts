import { existsSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { Cache } from '../core/cache';
import { FduError } from '../core/errors';
import type { Session } from '../core/session';
import type { Store } from '../core/store';

/** 运行一个操作时能用到的东西 */
export interface Ctx {
  store: Store;
  session: Session;
  /** 进度提示，写到 stderr，不混进 JSON 输出 */
  log(msg: string): void;
  /** 在终端里问一句（hidden：输入密码时不回显）；非交互环境（MCP）里不可用 */
  prompt?(question: string, opts?: { hidden?: boolean }): Promise<string>;
  cwd: string;
  now(): number;
  /** 查询结果缓存（没有时不缓存） */
  cache?: Cache;
  /** 需要登录时尝试自动登录（弹出浏览器）；登录成功返回 true，命令会重试一次；还在等用户时返回 'pending' */
  relogin?(e: unknown): Promise<boolean | 'pending'>;
  /**
   * 一次调用最多等登录多久（毫秒）。MCP 客户端的工具调用一般一分钟左右就超时：
   * 等不到时先返回「等待中」，登录窗口留着，在后台继续等用户完成。命令行不设（等到登录完成为止）。
   */
  waitMs?: number;
  /** 被 MCP 调用（AI 传的路径只允许落在当前目录下） */
  mcp?: boolean;
}

export type Effect = 'read' | 'local-write' | 'remote-write' | 'auth';

export interface Op {
  /** 形如 jw.grades；命令行写成 fdu jw grades */
  name: string;
  summary: string;
  params: z.ZodRawShape;
  /** 需要哪种登录：uis 复旦统一身份认证；hole 树洞账号；mail 学生邮箱；none 公开接口 */
  login: 'uis' | 'hole' | 'mail' | 'none';
  /** 成绩、邮件等隐私数据：编程助理不要主动转述给别人或写进仓库 */
  sensitive?: boolean;
  /** read 只读；local-write 只写本机文件（下载）；remote-write 校内页面交互/写入（需用户许可）；auth 登录 / 退出 */
  effect: Effect;
  /** 需要在终端里输入密码的操作不开放给 MCP */
  mcp?: boolean;
  /** MCP 里不开放的参数（如会丢掉登录状态的 force） */
  mcpOmit?: string[];
  examples?: string[];
  /** 只读操作默认缓存结果（--cached、失败时附带上次结果）；false 表示不缓存 */
  cache?: boolean;
  /** 缓存保留多久（毫秒）。默认：隐私数据 24 小时，其他 7 天；实时数据（人数、空闲）单独设短 */
  cacheTtl?: number;
  run(ctx: Ctx, args: Record<string, unknown>): Promise<unknown>;
}

export function op<S extends z.ZodRawShape>(o: Omit<Op, 'params' | 'run'> & { params: S; run(ctx: Ctx, args: z.infer<z.ZodObject<S>>): Promise<unknown> }): Op {
  return o as unknown as Op;
}

/** 命令行里的 --flag / --flag true / --flag false 都能用；MCP 里是普通的布尔参数 */
export const FLAGS = new WeakSet<z.ZodType>();
export const flag = (description: string) => {
  const schema = z.preprocess((v) => v === 'true' ? true : v === 'false' ? false : v, z.boolean()).optional().describe(description);
  FLAGS.add(schema);
  return schema;
};
export const int = (description: string, min = 1, max = 1000) => z.preprocess(
  // 命令行里 --days 后面忘了写数字时会变成 true：不能悄悄当成 1
  (v) => (typeof v === 'boolean' ? Number.NaN : v === '' ? undefined : v),
  z.coerce.number({ error: '要写一个数字' }).int('要写整数').min(min).max(max),
).optional().describe(description);

export const DAY = 86_400_000;
/** 实时数据（人数、空闲、余额）的缓存只留 30 分钟：太旧的结果会误导 */
export const REALTIME_TTL = 30 * 60_000;
export const HOLE = 'hole.json';
/** 网络路线的本地记录（树洞走直连还是 WebVPN），不含任何登录信息 */
export const NET = 'net.json';
export const MAIL = 'mail.json';
export const LIB_TOKEN = 'library.json';

export interface MailConfig { host: string; port: number; user: string; password: string }
export interface LibraryTokenFile { token?: string; savedAt?: string; expiresAt?: string }

export const shanghaiDate = (iso?: string) => iso ? new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : undefined;

export async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = Array.from<R>({ length: items.length });
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

/**
 * 文件名里去掉路径和不能用的字符；已存在时加 (1)、(2)，绝不覆盖。
 * 不用 path.basename：Windows 上它会把「a:b」里的「a:」当成盘符丢掉。
 */
export function safeTarget(dir: string, name: string): string {
  const last = name.split(/[\\/]/).pop() ?? '';
  let clean = last.replace(/[:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').replace(/[. ]+$/, '').slice(0, 180) || 'download';
  // Windows 的保留名（CON、NUL、COM1……）不能当文件名
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) clean = `_${clean}`;
  const ext = extname(clean);
  const stem = clean.slice(0, clean.length - ext.length);
  let target = join(dir, clean);
  for (let i = 1; existsSync(target); i++) target = join(dir, `${stem} (${i})${ext}`);
  return target;
}

/** 输出路径：命令行里随你写；MCP 里 AI 传的路径只能落在当前目录下 */
export function outPath(ctx: Ctx, out: string | undefined, fallback: string): string {
  const target = resolve(ctx.cwd, out ?? fallback);
  const rel = relative(resolve(ctx.cwd), target);
  if (ctx.mcp && (rel.startsWith('..') || isAbsolute(rel))) throw new FduError('BAD_ARGS', `通过 MCP 调用时只能写到当前目录（${ctx.cwd}）下面。`, '去掉 out 参数，或者写成当前目录下的相对路径。');
  return target;
}

export const needPrompt = (ctx: Ctx) => {
  if (!ctx.prompt) throw new FduError('NEED_TERMINAL', '这个操作需要在终端里输入密码，AI 和脚本不能代替。', '请用户自己打开终端运行这条命令。');
  return ctx.prompt;
};

export const isFudanHost = (url: string) => { try { const h = new URL(url).hostname; return h === 'fudan.edu.cn' || h.endsWith('.fudan.edu.cn'); } catch { return false; } };

/** 经过 WebVPN 的请求在浏览器里发（WebVPN 只认真正的浏览器），其余照常 */
export function viaWebvpnAware(ctx: Ctx, url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; retries?: number }) {
  return url.startsWith('https://webvpn.fudan.edu.cn/') ? ctx.session.browserFetch(url, init) : ctx.session.raw(url, init);
}

/** 图书馆令牌状态（不输出令牌本身） */
export function libraryLoginState(ctx: Ctx): { loggedIn: boolean; expired?: boolean; expiresAt?: string } {
  const saved = ctx.store.readJson<LibraryTokenFile>(LIB_TOKEN);
  if (!saved?.token) return { loggedIn: false };
  const expired = !!saved.expiresAt && Date.parse(saved.expiresAt) < ctx.now();
  return { loggedIn: !expired, ...(expired ? { expired: true } : {}), ...(saved.expiresAt ? { expiresAt: saved.expiresAt } : {}) };
}
