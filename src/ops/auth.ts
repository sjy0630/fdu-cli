import { accessSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { z } from 'zod';
import { login, loginAt, platformStatus, webvpnAlive } from '../core/auth';
import { FduError } from '../core/errors';
import { proxyFromEnv } from '../core/session';
import { dedupe, describeCall, sanitizeHtml, type CapturedCall } from '../services/capture';
import { runDoctor } from '../services/doctor';
import { ago, cookieExpiry, packSession, TRANSFER_FILES, unpackSession } from '../services/session-transfer';
import type { HoleTokens } from '../services/treehole';
import { runLoginTask } from './relogin';
import { flag, HOLE, int, LIB_TOKEN, libraryLoginState, MAIL, needPrompt, NET, op, safeTarget, type Ctx, type MailConfig, type Op } from './shared';

/** 登录记录：上次登录 / 导入是什么时候、之前几次各保持了多久 */
function loginSummary(ctx: Ctx) {
  const log = ctx.session.loginLog();
  if (!log?.lastLoginAt) return undefined;
  const lasted = log.lastedHours ?? [];
  return {
    lastLoginAt: log.lastLoginAt, lastLoginAgo: ago(log.lastLoginAt, ctx.now()), via: log.via,
    ...(lasted.length ? { previousLoginsLastedHours: lasted, note: '之前几次登录从登录到发现过期大约过了这么多小时（学校没有公开有效期，这是实际观察）' } : {}),
  };
}

/** 把标准输入读完（管道里的数据可能还没到，不能同步读） */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export const AUTH_OPS: Op[] = [
  op({
    name: 'auth.login', summary: '登录复旦统一身份认证：打开浏览器，你自己输入账号密码、完成二次验证；之后 eLearning、教务、校园卡等共用这个登录。也支持 --cdp 直接从已登录复旦的本机 Chrome 同步 Cookie。MCP 里最多等 50 秒：用户还没完成时返回 pending，窗口保持打开，完成后用 auth_status 确认。',
    login: 'none', effect: 'auth', mcpOmit: ['force'],
    params: {
      webvpn: flag('顺便建立 WebVPN 会话（校外访问树洞需要）'),
      force: flag('丢弃已有登录状态，重新登录'),
      url: z.string().url().optional().describe('打开这个页面完成登录或二次验证（如某些页面要求微信扫码），回到这个页面后窗口自动关闭'),
      cdp: z.string().url().optional().describe('连接已打开的本机 Chrome 调试端口（如 http://127.0.0.1:9222）直接同步其中的复旦登录状态，免去重新登录'),
    },
    examples: ['fdu login', 'fdu login --webvpn', 'fdu login --cdp http://127.0.0.1:9222', 'fdu login --url https://my.fudan.edu.cn/simple_list/stqk'],
    async run(ctx, a) {
      if (a.cdp) {
        const imported = await ctx.session.importFromCdp(a.cdp);
        const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, 'elearning'), platformStatus(ctx.session, 'jwfw')]);
        return { loggedIn: elearningStatus === 'ok' || jwfw === 'ok', via: 'cdp', cookies: imported.cookies, uis: { elearning: elearningStatus, jwfw }, stateFile: ctx.store.path('state.json') };
      }
      if (ctx.waitMs) {
        // MCP：在后台登录，最多等 ctx.waitMs；等不到先告诉 AI 在等用户
        const r = await runLoginTask(ctx, async () => {
          if (a.url) { if (!ctx.session.hasState()) await login(ctx.session, { onWaiting: ctx.log }); return loginAt(ctx.session, { url: a.url }, { onWaiting: ctx.log }); }
          await login(ctx.session, { webvpn: a.webvpn, onWaiting: ctx.log });
          return true;
        });
        if (r === 'pending') return { pending: true, message: '已在用户电脑上打开登录窗口，等用户完成登录或验证（窗口保持打开）。完成后调用 auth_status 确认，或直接重试刚才的查询。' };
        if (!r) throw new FduError('NEED_LOGIN', '没有完成登录。', '请用户在终端运行 `fdu login`。');
        return { loggedIn: true, stateFile: ctx.store.path('state.json') };
      }
      if (a.force) ctx.session.clear();
      if (a.url) {
        if (!ctx.session.hasState()) await login(ctx.session, { onWaiting: ctx.log });
        if (!(await loginAt(ctx.session, { url: a.url }, { onWaiting: ctx.log }))) throw new FduError('NEED_LOGIN', '没有完成登录或二次验证。', `重新运行 \`fdu login --url ${a.url}\`，按页面提示完成后等窗口自动关闭。`);
        return { loggedIn: true, url: a.url, stateFile: ctx.store.path('state.json') };
      }
      const r = await login(ctx.session, { webvpn: a.webvpn, onWaiting: ctx.log });
      return { loggedIn: true, user: r.elearning.name, jwfw: r.jwfw, webvpn: r.webvpn, stateFile: ctx.store.path('state.json') };
    },
  }),
  op({
    name: 'auth.status', summary: '各系统的登录状态（复旦账号、WebVPN、图书馆借阅、树洞、学生邮箱）。', login: 'none', effect: 'read', cache: false, params: {},
    async run(ctx) {
      const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, 'elearning'), platformStatus(ctx.session, 'jwfw')]);
      return {
        uis: { elearning: elearningStatus, jwfw, webvpn: ctx.session.hasState() ? await webvpnAlive(ctx.session) : false },
        library: libraryLoginState(ctx),
        treehole: !!ctx.store.readJson<HoleTokens>(HOLE),
        mail: !!ctx.store.readJson<MailConfig>(MAIL)?.user,
        login: loginSummary(ctx),
        profileDir: ctx.store.dir,
      };
    },
  }),
  op({
    name: 'auth.keepalive', summary: '轻量刷新复旦统一身份认证、eLearning 与教务会话并将续期后的 Cookie 写回 state.json（不开浏览器）。配合每天定时运行可长期保活，大幅减少重新登录次数。',
    login: 'uis', effect: 'read', cache: false, params: {},
    examples: ['fdu auth keepalive'],
    async run(ctx) {
      if (!ctx.session.hasState()) throw new FduError('NEED_LOGIN', '还没有登录复旦账号，无法保活。', '先运行 `fdu login`，或设置环境变量 FDU_SESSION。');
      // 轻触 UIS、eLearning、教务系统，触发服务端滑动续期并把新 Cookie 写回 state.json
      await ctx.session.raw('https://id.fudan.edu.cn/idp/profile/SAML2/Redirect/SSO', { timeoutMs: 10_000, retries: 0 }).catch(() => undefined);
      const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, 'elearning'), platformStatus(ctx.session, 'jwfw')]);
      await ctx.session.save();
      const alive = elearningStatus === 'ok' || jwfw === 'ok';
      if (!alive) throw new FduError('NEED_LOGIN', '复旦账号会话已过期，无法保活。', '运行 `fdu login` 重新登录，或在宿主机重新 `fdu auth export` 更新 FDU_SESSION。');
      return { alive: true, uis: { elearning: elearningStatus, jwfw }, saved: true, at: new Date(ctx.now()).toISOString() };
    },
  }),
  op({
    name: 'auth.export', summary: '导出登录状态（复旦账号、WebVPN、图书馆、树洞；不含邮箱密码），带到没有屏幕的电脑（虚拟机、服务器）上用 fdu auth import 导入。导出的文本能代表你登录学校系统，只在自己的设备之间传。',
    login: 'none', effect: 'auth', mcp: false, sensitive: true, cache: false,
    params: { out: z.string().optional().describe('写到这个文件里（权限 600），不在屏幕上显示') },
    examples: ['fdu auth export', 'fdu auth export --out fdu-session.txt'],
    async run(ctx, a) {
      const files = Object.fromEntries(TRANSFER_FILES.flatMap((name) => { const v = ctx.store.readJson(name); return v ? [[name, v]] : []; }));
      if (!files['state.json']) throw new FduError('NEED_LOGIN', '这台电脑上还没有登录，没有可以导出的。', '先运行 `fdu login`。');
      const token = packSession(files, ctx.now());
      const expiry = cookieExpiry(files['state.json'], ctx.now());
      const next = '在另一台电脑上运行 `fdu auth import`，粘贴后回车（或 `fdu auth import --file <文件>`）。';
      if (a.out) {
        const target = resolve(ctx.cwd, a.out);
        if (existsSync(target)) throw new FduError('BAD_ARGS', `${target} 已经存在，不覆盖。`, '换一个文件名。');
        writeFileSync(target, `${token}\n`, { mode: 0o600 });
        return { file: target, includes: Object.keys(files), cookieExpiry: expiry, next, warning: '这个文件能代表你登录学校系统：传完就删掉，不要发给别人或提交到仓库。' };
      }
      return { token, includes: Object.keys(files), cookieExpiry: expiry, next, warning: 'token 能代表你登录学校系统：只在自己的设备之间传，不要发到群里、聊天记录或代码仓库。' };
    },
  }),
  op({
    name: 'auth.import', summary: '导入另一台电脑上 fdu auth export 导出的登录状态（会覆盖这台上已有的复旦账号、图书馆、树洞登录）。不加参数时提示你粘贴。',
    login: 'none', effect: 'auth', mcp: false,
    params: { file: z.string().optional().describe('从这个文件读（fdu auth export --out 写的）') },
    examples: ['fdu auth import', 'fdu auth import --file fdu-session.txt', 'cat fdu-session.txt | fdu auth import'],
    async run(ctx, a) {
      let text: string;
      if (a.file) text = readFileSync(resolve(ctx.cwd, a.file), 'utf8');
      else if (!process.stdin.isTTY) text = await readStdin();
      else text = await needPrompt(ctx)('粘贴 fdu auth export 导出的内容（粘贴后不会显示，直接按回车）：', { hidden: true });
      let bundle;
      try { bundle = unpackSession(text); } catch (e) { throw new FduError('BAD_ARGS', (e as Error).message); }
      for (const [name, value] of Object.entries(bundle.files)) ctx.store.writeJson(name, value);
      ctx.store.remove(NET);
      ctx.session.noteLogin('import');
      const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, 'elearning'), platformStatus(ctx.session, 'jwfw')]).catch(() => ['unknown', 'unknown']);
      return {
        imported: Object.keys(bundle.files), exportedAt: bundle.exportedAt, exportedAgo: ago(bundle.exportedAt, ctx.now()),
        uis: { elearning: elearningStatus, jwfw }, cookieExpiry: cookieExpiry(bundle.files['state.json'], ctx.now()),
        ...(elearningStatus === 'ok' ? {} : { note: '导入了，但 eLearning 显示没有登录：导出的登录可能已经过期，在原来的电脑上重新 fdu login 再导出一次。' }),
      };
    },
  }),
  op({
    name: 'auth.logout', summary: '删除本机保存的复旦账号登录状态（树洞、邮箱分别用 fdu hole logout、fdu mail forget）。', login: 'none', effect: 'auth', mcp: false, params: {},
    async run(ctx) { ctx.store.remove(LIB_TOKEN); ctx.store.remove(NET); return { removed: ctx.session.clear(), cacheCleared: ctx.cache?.clear() ?? 0 }; },
  }),
  op({
    name: 'auth.doctor', summary: '检查运行环境：Node.js、浏览器、配置目录、能不能连上各个学校系统、各账号的登录状态，每项给出修复建议（结果里没有账号和 Cookie，可以直接发给别人帮忙看）。',
    login: 'none', effect: 'read', cache: false, params: {}, examples: ['fdu doctor'],
    async run(ctx) {
      return runDoctor({
        nodeVersion: process.version, platform: process.platform, configDir: ctx.store.dir,
        configDirState: () => {
          try {
            mkdirSync(ctx.store.dir, { recursive: true, mode: 0o700 });
            accessSync(ctx.store.dir, fsConstants.W_OK);
            return { writable: true, mode: statSync(ctx.store.dir).mode };
          } catch { return { writable: false }; }
        },
        corrupted: () => { for (const f of ['state.json', 'mail.json', 'hole.json', 'library.json']) ctx.store.readJson(f); return [...new Set(ctx.store.corrupted)]; },
        secretFiles: () => ['state.json', 'mail.json', 'hole.json', 'library.json'].flatMap((name) => {
          try { return [{ name, mode: statSync(ctx.store.path(name)).mode }]; } catch { return []; }
        }),
        browser: () => ctx.session.probeBrowser(),
        reach: async (url) => { const r = await ctx.session.raw(url, { timeoutMs: 30_000, retries: 1 }); return { status: r.status, url: r.url }; },
        login: async () => {
          const hasState = ctx.session.hasState();
          if (!hasState) return { hasState, elearning: 'need_login', jwfw: 'need_login', webvpn: false };
          const [elearningStatus, jwfw, webvpn] = await Promise.all([platformStatus(ctx.session, 'elearning'), platformStatus(ctx.session, 'jwfw'), webvpnAlive(ctx.session)]);
          return { hasState, elearning: elearningStatus, jwfw, webvpn };
        },
        library: libraryLoginState(ctx),
        treehole: !!ctx.store.readJson<HoleTokens>(HOLE),
        mail: !!ctx.store.readJson<MailConfig>(MAIL)?.user,
        proxy: proxyFromEnv()?.server,
      });
    },
  }),
  op({
    name: 'dev.capture', summary: '开发新功能用：打开浏览器（带着复旦账号登录状态），你在里面操作某个学校系统的页面，关掉窗口后把页面用到的接口结构存成文件——只有地址、参数名、返回的字段名和类型、表格列名，不含姓名、学号、金额等任何具体内容，可以直接发给开发者。',
    login: 'none', effect: 'local-write', mcp: false, cache: false,
    params: {
      url: z.string().url().describe('从哪个页面开始，如 https://fdjwgl.fudan.edu.cn/student/home'),
      out: z.string().optional().describe('结果保存到哪里，默认当前目录的 fdu-capture-时间.json'),
      minutes: int('最多录多久（分钟），默认 10', 1, 60),
      keepQuery: flag('保留查询参数的值（如翻页参数的格式；令牌和长数字会遮掉，发出前请自己看一遍）'),
      html: z.string().min(1).optional().describe('另外保存地址里包含这段文字的网页的原始 HTML（如 day.asp），IP、令牌、长数字会遮掉'),
    },
    examples: ['fdu dev capture --url https://fdjwgl.fudan.edu.cn/student/home'],
    async run(ctx, a) {
      const calls: CapturedCall[] = [];
      const pages: { path: string; html: string }[] = [];
      ctx.log('已打开浏览器：请点到要做的功能页面，查询一两次，然后关掉浏览器窗口。');
      await ctx.session.record(a.url, async (r) => {
        if (a.html && /html/.test(r.contentType) && r.status === 200) {
          try {
            const u = new URL(r.url);
            if (`${u.pathname}${u.search}`.includes(a.html) && pages.length < 10) pages.push({ path: u.pathname.split('/').pop() || 'page', html: sanitizeHtml(await r.body()) });
          } catch { /* 读不到就算了 */ }
        }
        const c = await describeCall(r, { keepQuery: a.keepQuery });
        if (c) calls.push(c);
      }, (a.minutes ?? 10) * 60_000);
      const result = dedupe(calls).filter((c) => !/google|baidu|cnzz|analytics/i.test(c.endpoint));
      const stamp = new Date(ctx.now()).toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const target = resolve(ctx.cwd, a.out ?? `fdu-capture-${stamp}.json`);
      mkdirSync(dirname(target), { recursive: true });
      const path = safeTarget(dirname(target), basename(target));
      writeFileSync(path, JSON.stringify({ startUrl: a.url.split('?')[0], capturedAt: new Date(ctx.now()).toISOString(), calls: result }, null, 2));
      const htmlFiles = pages.map((p, i) => {
        const file = safeTarget(dirname(path), `${basename(path).replace(/\.json$/i, '')}.${i + 1}.${p.path.replace(/[^\w.-]/g, '_')}.html`);
        writeFileSync(file, p.html);
        return file;
      });
      if (a.html && !htmlFiles.length) ctx.log(`没有遇到地址里包含「${a.html}」的网页，没有保存 HTML。`);
      return { path, calls: result.length, ...(htmlFiles.length ? { htmlFiles } : {}), endpoints: result.map((c) => `${c.method} ${c.endpoint}`).slice(0, 50) };
    },
  }),
  op({
    name: 'cache.clear', summary: '删除本机缓存的查询结果（退出登录时也会自动删除）。', login: 'none', effect: 'local-write', mcp: false, cache: false, params: {},
    async run(ctx) { return { removed: ctx.cache?.clear() ?? 0 }; },
  }),
];
