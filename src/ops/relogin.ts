import { login, loginAt } from '../core/auth';
import { FduError } from '../core/errors';
import { NeedLoginError } from '../core/fudan-auth';
import type { Session } from '../core/session';
import type { Ctx, Op } from './shared';

/**
 * 自动登录：命令遇到「需要登录」时，直接在浏览器里打开对应的页面，登录或完成二次验证后命令重试一次。
 * - 统一身份认证（包括二次验证）：打开触发登录的那个页面；不知道是哪个页面时走 fdu login
 * - 单独登录的系统（教室、图书馆、WebVPN）：运行它们的登录命令
 * 同一时间只弹一个窗口，其他请求等它完成。设置 FDU_AUTO_LOGIN=0 关掉；FDU_LOGIN_WAIT 设等待秒数（默认 180）。
 */
const RELOGIN_LOCKS = new WeakMap<Session, Promise<boolean>>();

/** 跑一个登录任务：同一时间只跑一个；设了 ctx.waitMs 时最多等这么久，等不到返回 'pending'，任务在后台继续 */
export function runLoginTask(ctx: Ctx, attempt: () => Promise<boolean>): Promise<boolean | 'pending'> {
  let task = RELOGIN_LOCKS.get(ctx.session);
  if (!task) {
    const p = attempt().catch(() => false).finally(() => { if (RELOGIN_LOCKS.get(ctx.session) === p) RELOGIN_LOCKS.delete(ctx.session); });
    RELOGIN_LOCKS.set(ctx.session, p);
    task = p;
  }
  if (!ctx.waitMs) return task;
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([task, new Promise<'pending'>((r) => { timer = setTimeout(() => r('pending'), ctx.waitMs); })]).finally(() => clearTimeout(timer));
}

export function createAutoLogin(findOp: (name: string) => Op | undefined) {
  return function autoLogin(ctx: Ctx, e: unknown): Promise<boolean | 'pending'> {
    // 记下登录过期的时间（用来估计登录能保持多久），关了自动弹窗也记
    if (e instanceof NeedLoginError && ctx.session.hasState()) ctx.session.noteExpired();
    if (process.env.FDU_AUTO_LOGIN === '0') return Promise.resolve(false);
    const timeoutMs = (Number(process.env.FDU_LOGIN_WAIT) || 180) * 1000;
    let attempt: (() => Promise<boolean>) | undefined;
    if (e instanceof NeedLoginError) {
      const page = e.page;
      attempt = !ctx.session.hasState() || !page
        ? async () => { await login(ctx.session, { timeoutMs, onWaiting: ctx.log }); return true; }
        : () => loginAt(ctx.session, page, { timeoutMs, onWaiting: ctx.log });
    } else if (e instanceof FduError && e.code === 'NEED_LOGIN' && e.relogin) {
      const target = findOp(e.relogin.op);
      if (target) attempt = async () => { ctx.log(`需要登录（${target.name}），已打开浏览器……`); await target.run(ctx, e.relogin!.args ?? {}); return true; };
    }
    if (!attempt) return Promise.resolve(false);
    return runLoginTask(ctx, attempt);
  };
}
