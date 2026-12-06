import { z } from 'zod';
import { ensureWebvpn } from '../core/auth';
import { FduError } from '../core/errors';
import { DEFAULT_FUDAN_STUDENT_IMAP, ImapMailClient } from '../services/mail';
import { parseNoticeDetail, parseNoticeList } from '../services/notice-parse';
import { findNoticeSource, NOTICE_SOURCES } from '../services/notice-sources';
import { TreeholeClient, type HoleTokens } from '../services/treehole';
import { DAY, flag, HOLE, int, isFudanHost, MAIL, needPrompt, NET, op, shanghaiDate, viaWebvpnAware, type Ctx, type MailConfig, type Op } from './shared';

function treehole(ctx: Ctx): TreeholeClient {
  return new TreeholeClient({
    fetch: (url, init) => viaWebvpnAware(ctx, url, init),
    // 走到这里说明 WebVPN 已经把请求带回登录页：本地记的「WebVPN 有效」作废，重新建立
    ensureWebvpn: () => { ctx.session.webvpnAliveAt = undefined; return ensureWebvpn(ctx.session); },
    tokens: {
      get: () => ctx.store.readJson<HoleTokens>(HOLE),
      set: (t) => { if (t) ctx.store.writeJson(HOLE, t); else ctx.store.remove(HOLE); },
    },
    route: {
      get: () => ctx.store.readJson<{ treehole?: { via: 'direct' | 'webvpn'; until: number } }>(NET)?.treehole ?? null,
      set: (r) => ctx.store.writeJson(NET, { ...ctx.store.readJson<object>(NET), treehole: r }),
    },
    log: ctx.log,
    now: ctx.now,
  });
}

function mailClient(ctx: Ctx): ImapMailClient {
  const cfg = ctx.store.readJson<MailConfig>(MAIL);
  if (!cfg?.user || !cfg.password) throw new FduError('NEED_MAIL_SETUP', '还没有配置学生邮箱。', '运行 `fdu mail setup --user 学号@m.fudan.edu.cn`，输入网页邮箱里生成的客户端专用密码。');
  return new ImapMailClient(cfg);
}

export const COMMUNITY_OPS: Op[] = [
  // ======================= 学校通知 =======================
  op({
    name: 'notices.sources', summary: '内置的学校部门和院系官网通知来源（id、名称、网址）。', login: 'none', effect: 'read', cache: false, params: {},
    async run() { return NOTICE_SOURCES; },
  }),
  op({
    name: 'notices.list', summary: '某个部门 / 院系官网最新的通知列表（标题、日期、链接）。', login: 'none', effect: 'read',
    params: { source: z.string().describe('来源 id 或名称，如 jwc、教务处、计算机学院'), limit: int('返回几条，默认 20', 1, 100) },
    examples: ['fdu notices list --source 教务处'],
    async run(ctx, a) {
      const source = NOTICE_SOURCES.find((s) => s.id === a.source) ?? findNoticeSource(a.source);
      if (!source) throw new FduError('NOT_FOUND', `没有找到通知来源「${a.source}」。`, '用 `fdu notices sources` 查看可用来源。');
      const page = await ctx.session.raw(source.url);
      if (page.status >= 400) throw new FduError('UPSTREAM', `${source.name}网站返回 ${page.status}（部分院系网站只允许校园网访问）。`);
      return { source: source.name, url: source.url, notices: parseNoticeList(page.text, page.url).slice(0, a.limit ?? 20) };
    },
  }),
  op({
    name: 'notices.read', summary: '读一条通知的正文、发布日期和附件链接。', login: 'none', effect: 'read',
    params: { url: z.string().url().describe('通知链接（来自 notices list）') },
    async run(ctx, a) {
      if (!/^https?:\/\//.test(a.url)) throw new FduError('BAD_ARGS', '只支持 http / https 链接。');
      // 只读复旦自己的网站（内置的通知来源都在 fudan.edu.cn 下），不让它被用来访问别的地址
      if (!isFudanHost(a.url)) throw new FduError('BAD_ARGS', '只能读复旦网站（*.fudan.edu.cn）上的通知。', '链接请用 fdu notices list 返回的。');
      const page = await ctx.session.raw(a.url);
      if (!isFudanHost(page.url)) throw new FduError('BAD_ARGS', '这个链接跳转到了复旦以外的网站，没有读取。');
      if (page.status >= 400) throw new FduError('UPSTREAM', `网站返回 ${page.status}`);
      const d = parseNoticeDetail(page.text, page.url);
      return { url: page.url, ...d, text: d.text.slice(0, 20_000) };
    },
  }),

  // ======================= 树洞与蛋壳课评 =======================
  op({
    name: 'hole.login', summary: '登录树洞（旦挞）账号：密码只用来换取令牌，不保存。校外会自动走 WebVPN（需要先 fdu login）。', login: 'none', effect: 'auth', mcp: false,
    params: { email: z.string().email().describe('树洞账号邮箱，通常是 学号@m.fudan.edu.cn') },
    async run(ctx, a) {
      const password = await needPrompt(ctx)('树洞密码（输入时不会显示，输完按回车；密码不会保存）：', { hidden: true });
      await treehole(ctx).login(a.email, password);
      return { loggedIn: true };
    },
  }),
  op({
    name: 'hole.logout', summary: '删除本机保存的树洞令牌。', login: 'none', effect: 'auth', mcp: false, params: {},
    async run(ctx) { return { removed: ctx.store.remove(HOLE) }; },
  }),
  op({
    name: 'hole.search', summary: '在树洞里搜索帖子楼层（匿名同学的个人看法，不是事实）。', login: 'hole', effect: 'read',
    params: { keyword: z.string().min(1), limit: int('返回几条，默认 10', 1, 50), days: int('只看最近几天', 1, 3650), accurate: flag('精确匹配') },
    async run(ctx, a) { return treehole(ctx).searchFloors(a.keyword, { limit: a.limit, withinDays: a.days, accurate: a.accurate }); },
  }),
  op({
    name: 'hole.read', summary: '读一个树洞帖子（洞号）及其楼层。', login: 'hole', effect: 'read',
    params: { id: z.coerce.number().int().positive().describe('洞号'), start: int('从第几楼开始', 0, 100_000), length: int('读几楼，默认 30', 1, 100) },
    async run(ctx, a) { return treehole(ctx).hole(a.id, { start: a.start, length: a.length }); },
  }),
  op({
    name: 'hole.latest', summary: '树洞最新的帖子。', login: 'hole', effect: 'read',
    params: { length: int('几条，默认 10', 1, 50), tag: z.string().optional().describe('标签') },
    async run(ctx, a) { return treehole(ctx).latest({ length: a.length, tag: a.tag }); },
  }),
  op({
    name: 'danke.search', summary: '在蛋壳课评（danke.fduhole.com，旦挞的课程评价）里搜索课程。', login: 'hole', effect: 'read',
    params: { keyword: z.string().min(1).describe('课程名或课程代码'), limit: int('几条，默认 10', 1, 50) },
    async run(ctx, a) { return treehole(ctx).searchCourses(a.keyword, a.limit); },
  }),
  op({
    name: 'danke.reviews', summary: '某门课在蛋壳课评上的评价（评分、作业量、给分、各老师的评价）。', login: 'hole', effect: 'read',
    params: { id: z.coerce.number().int().positive().describe('课程组 id（来自 danke search 的 course_group_id）'), max: int('最多几条评价，默认 12', 1, 50) },
    async run(ctx, a) { return treehole(ctx).courseReviews(a.id, a.max); },
  }),

  // ======================= 学生邮箱 =======================
  op({
    name: 'mail.setup', summary: '配置学生邮箱（IMAP，只读）：需要网页邮箱里生成的客户端专用密码；密码以明文保存在本机配置目录（权限 600）。', login: 'none', effect: 'auth', mcp: false,
    params: { user: z.string().email().describe('邮箱地址'), host: z.string().optional().describe(`IMAP 服务器，默认 ${DEFAULT_FUDAN_STUDENT_IMAP.host}`), port: int('端口，默认 993', 1, 65535) },
    async run(ctx, a) {
      const password = await needPrompt(ctx)('客户端专用密码（输入时不会显示，输完按回车）：', { hidden: true });
      const cfg: MailConfig = { host: a.host ?? DEFAULT_FUDAN_STUDENT_IMAP.host, port: a.port ?? DEFAULT_FUDAN_STUDENT_IMAP.port, user: a.user, password };
      if (!(await new ImapMailClient(cfg).ping())) throw new FduError('NEED_MAIL_SETUP', '连不上邮箱。', '检查邮箱地址、客户端专用密码，并确认网页邮箱已开启 IMAP。');
      ctx.store.writeJson(MAIL, cfg);
      return { configured: true, user: cfg.user, file: ctx.store.path(MAIL) };
    },
  }),
  op({
    name: 'mail.forget', summary: '删除本机保存的邮箱配置和密码。', login: 'none', effect: 'auth', mcp: false, params: {},
    async run(ctx) { return { removed: ctx.store.remove(MAIL) }; },
  }),
  op({
    name: 'mail.list', summary: '收件箱里最近的邮件（发件人、主题、时间、摘要）；只读，不改变已读状态。', login: 'mail', effect: 'read', sensitive: true,
    params: { days: int('最近几天，默认 7', 1, 365), limit: int('最多几封，默认 30', 1, 200), query: z.string().optional().describe('只看发件人或主题里包含这个词的') },
    async run(ctx, a) {
      const list = await mailClient(ctx).listSince(new Date(ctx.now() - (a.days ?? 7) * DAY), { limit: a.limit ?? 30, query: a.query });
      return list.map((m) => ({ uid: m.uid, from: m.from, subject: m.subject, date: m.date, dateShanghai: shanghaiDate(m.date), snippet: m.text.replace(/\s+/g, ' ').slice(0, 200) }));
    },
  }),
  op({
    name: 'mail.read', summary: '读一封邮件的正文（按 uid，来自 mail list）。', login: 'mail', effect: 'read', sensitive: true, cache: false,
    params: { uid: z.string().regex(/^\d+$/), days: int('兼容保留参数，按 uid 直接读取时不再需要', 1, 365) },
    async run(ctx, a) {
      const m = await mailClient(ctx).fetchByUid(a.uid);
      if (!m) throw new FduError('NOT_FOUND', `收件箱里没有找到 uid 为 ${a.uid} 的邮件。`, '用 `fdu mail list` 确认最新的 uid。');
      return m;
    },
  }),
];
