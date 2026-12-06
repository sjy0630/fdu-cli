import type { Page } from 'playwright-core';
import { z } from 'zod';
import { ensureWebvpn } from '../core/auth';
import { FduError } from '../core/errors';
import { NeedLoginError } from '../core/fudan-auth';
import { filterBus, readBus } from '../services/bus';
import { addDays, shanghaiDay } from '../services/calendar';
import { readCardBalance, readLibrary } from '../services/campus-life';
import { readCanteen } from '../services/canteen';
import { readElectricity } from '../services/dorm';
import { cardRange, readCardRecords, summarize } from '../services/ecard';
import { OPAC, readHistory, readLoans, type GetJson as LibGetJson } from '../services/library-account';
import { LibrarySearch } from '../services/library-search';
import { BUILDINGS, dayPageUrl, freeRooms, parseDayPage, periodAt, periodSpan, roomsReport, ROOMS_ORIGIN, type DayPage } from '../services/rooms';
import { BOOKING_CAS, bookingReady, listVenues, matchVenues, SPORTS_PAGE, venueCalendar, type GetJson } from '../services/venues';
import { toWebvpnUrl } from '../services/webvpn';
import { flag, int, LIB_TOKEN, op, pool, REALTIME_TTL, shanghaiDate, type Ctx, type LibraryTokenFile, type Op } from './shared';

/**
 * 在浏览器里打开场馆预约页，再用页面里的请求读数据（预约系统有防爬虫验证，后台请求会被拒绝）。
 * 预约系统没登录时，走一次它的统一身份认证入口（复用复旦账号登录状态）。
 */
async function withBooking<T>(ctx: Ctx, work: (getJson: GetJson) => Promise<T>): Promise<T> {
  if (!ctx.session.hasState()) throw new NeedLoginError('jwfw');
  let result: { value: T } | undefined;
  let failure: unknown;
  let triedLogin = false;
  await ctx.session.withPage(SPORTS_PAGE, async (page) => {
    if (new URL(page.url()).hostname !== 'booking.fudan.edu.cn') return false;
    const getJson: GetJson = (url) => page.evaluate(async (u: string) => {
      const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' } });
      return { status: r.status, text: await r.text() };
    }, url);
    try {
      if (!(await bookingReady(getJson))) {
        if (triedLogin) throw new NeedLoginError('jwfw');
        triedLogin = true;
        await page.goto(BOOKING_CAS, { timeout: 30_000 }).catch(() => undefined);
        return false;
      }
      result = { value: await work(getJson) };
    } catch (e) {
      // 页面正在跳转时请求会失败，等下一轮再试
      if (e instanceof Error && /Execution context was destroyed|navigat/i.test(e.message)) return false;
      failure = e;
    }
    return true;
  }, { headless: true, timeoutMs: 60_000, platform: 'jwfw' });
  if (failure) throw failure;
  if (!result) throw new FduError('UPSTREAM', '场馆预约系统没有打开。', '稍后再试；也可以直接在浏览器里打开 booking.fudan.edu.cn 查看。');
  return result.value;
}

/** 图书馆网页应用把令牌存在浏览器里：在本地存储里找名字带 token 的项（值可能是字符串，也可能是 JSON） */
export function findLibraryToken(entries: [string, string][]): string | undefined {
  const plausible = (v: unknown) => typeof v === 'string' && /^[\w.-]{20,}$/.test(v);
  const dig = (o: unknown, depth = 0): string | undefined => {
    if (!o || typeof o !== 'object' || depth > 4) return undefined;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (/^(access_?token|accessToken|token)$/i.test(k) && plausible(v)) return v as string;
      const inner = dig(v, depth + 1);
      if (inner) return inner;
    }
    return undefined;
  };
  const ranked = [...entries].sort(([a], [b]) => Number(/access/i.test(b)) - Number(/access/i.test(a)));
  for (const [k, v] of ranked) {
    if (!/token/i.test(k) && !/token/i.test(v.slice(0, 200))) continue;
    if (/token/i.test(k) && plausible(v.replace(/^"|"$/g, ''))) return v.replace(/^"|"$/g, '');
    try { const t = dig(JSON.parse(v)); if (t) return t; } catch { /* 不是 JSON */ }
  }
  return undefined;
}

async function storageEntries(page: Page): Promise<[string, string][]> {
  return page.evaluate(`(() => {
    const out = [];
    for (const st of [window.localStorage, window.sessionStorage]) {
      try { for (let i = 0; i < st.length; i++) { const k = st.key(i); out.push([k, st.getItem(k) || '']); } } catch {}
    }
    return out;
  })()`).then((v) => (Array.isArray(v) ? v as [string, string][] : [])).catch(() => []);
}

const LIB_LOGIN_HINT = '运行 `fdu library login`，在打开的图书馆页面里登录一次（之后会记住）。';

/**
 * 读借阅接口：优先用已保存的令牌直接请求；
 * 没有令牌或已过期时，先用复旦账号在无界面浏览器里静默走一遍图书馆单点登录并保存新令牌；
 * 只有复旦账号过期或需要二次验证时才要求弹窗登录。
 */
async function withLibrary<T>(ctx: Ctx, work: (getJson: LibGetJson) => Promise<T>): Promise<T> {
  if (!ctx.session.hasState()) throw new NeedLoginError('jwfw');
  let hadExpiredToken = false;
  const saved = ctx.store.readJson<LibraryTokenFile>(LIB_TOKEN);
  if (saved?.token) {
    if (saved.expiresAt && Date.parse(saved.expiresAt) < ctx.now()) {
      ctx.store.remove(LIB_TOKEN);
      hadExpiredToken = true;
    } else {
      const headers = { access_token: saved.token, Accept: 'application/json', Origin: 'https://opac.fudan.edu.cn', Referer: OPAC };
      const getJson: LibGetJson = async (url) => {
        const r = await ctx.session.raw(url, { headers });
        // 被网关拦下（不是数据）时改在浏览器里发
        if (!/json/.test(r.contentType) && r.status !== 401) return ctx.session.browserFetch(url, { headers });
        return r;
      };
      try { return await work(getJson); } catch (e) {
        if (e instanceof FduError && e.code === 'NEED_LOGIN') {
          ctx.store.remove(LIB_TOKEN);
          hadExpiredToken = true;
        } else throw e;
      }
    }
  }
  if (typeof ctx.session.withPage !== 'function') {
    throw new FduError('NEED_LOGIN', hadExpiredToken ? '图书馆登录已过期。' : '还没有登录图书馆。', LIB_LOGIN_HINT, { op: 'library.login' });
  }
  const started = Date.now();
  let result: { value: T } | undefined;
  let failure: unknown;
  let listening = false;
  let triggeredSso = false;
  let capturedToken: string | undefined;
  let capturedExpiresIn: number | undefined;
  await ctx.session.withPage(OPAC, async (page) => {
    if (!listening) {
      listening = true;
      page.on('response', (res) => {
        if (!res.url().includes('fdulspgw.fudan.edu.cn/alsp/open-api/') || res.status() !== 200) return;
        if (res.url().includes('/oauth2/getToken')) {
          void res.json().then((j: { data?: { access_token?: string; expires_in?: number } }) => {
            if (typeof j?.data?.access_token === 'string') capturedToken = j.data.access_token;
            if (typeof j?.data?.expires_in === 'number') capturedExpiresIn = j.data.expires_in;
          }).catch(() => undefined);
        }
        const t = res.request().headers().access_token;
        if (t && res.url().includes('/elib5/')) capturedToken = t;
      });
    }
    if (new URL(page.url()).hostname !== 'opac.fudan.edu.cn') return false;
    const token = capturedToken ?? findLibraryToken(await storageEntries(page));
    if (!token) {
      // 首次打开未见令牌：尝试在无界面里触发一次统一身份认证跳转（复用已有复旦账号 Cookie）
      if (!triggeredSso && Date.now() - started >= 1500) {
        triggeredSso = true;
        await page.evaluate(`(() => {
          const el = [...document.querySelectorAll('a, button, span, div')].find((n) => /^(登录|统一身份认证登录|读者登录)$/.test((n.textContent || '').trim()));
          if (el) el.click();
        })()`).catch(() => undefined);
        return false;
      }
      if (Date.now() - started < 18_000) return false;
      failure = new FduError('NEED_LOGIN', '图书馆单点登录没有自动完成。', LIB_LOGIN_HINT, { op: 'library.login' });
      return true;
    }
    ctx.store.writeJson(LIB_TOKEN, {
      token,
      savedAt: new Date(ctx.now()).toISOString(),
      ...(capturedExpiresIn ? { expiresAt: new Date(ctx.now() + capturedExpiresIn * 1000).toISOString() } : {}),
    });
    const getJson: LibGetJson = (url) => page.evaluate(async ([u, t]: string[]) => {
      const r = await fetch(u, { headers: { access_token: t, Accept: 'application/json' } });
      return { status: r.status, text: await r.text() };
    }, [url, token]);
    try { result = { value: await work(getJson) }; } catch (e) {
      if (e instanceof Error && /Execution context was destroyed|navigat/i.test(e.message)) return false;
      failure = e;
    }
    return true;
  }, { headless: true, timeoutMs: 40_000, platform: 'jwfw' });
  if (failure) throw failure;
  if (!result) throw new FduError('UPSTREAM', '图书馆页面没有打开。', '稍后再试；也可以直接打开 opac.fudan.edu.cn 查看。');
  return result.value;
}

const ROOMS_LOGIN_HINT = '运行 `fdu rooms login`，在打开的窗口里登录一次空教室系统。';
const ROOMS_AUTH_URL = /\/urp\/|authCenter|\/idp\//;

/** 读一栋楼一天的「在线课表」（经 WebVPN，在浏览器里发请求）；遇到未登录时先静默走一遍单点登录 */
async function roomsDayPage(ctx: Ctx, building: string, day: string): Promise<DayPage> {
  if (!ctx.session.hasState()) throw new NeedLoginError('jwfw');
  await ensureWebvpn(ctx.session);
  const target = dayPageUrl(building, day);
  let r = await ctx.session.browserFetch(target, { timeoutMs: 30_000 });
  if (ROOMS_AUTH_URL.test(r.url)) {
    // 先尝试复用已有 UIS 会话在无界面浏览器里静默走完单点登录
    let silentOk = false;
    await ctx.session.withPage(toWebvpnUrl(`${ROOMS_ORIGIN}/day.asp?b=H2`), (_page, html) => (silentOk = /statusTable_1/.test(html) && /td001/.test(html)), { headless: true, timeoutMs: 20_000, platform: 'jwfw' }).catch(() => undefined);
    if (silentOk) {
      await ctx.session.save().catch(() => undefined);
      r = await ctx.session.browserFetch(target, { timeoutMs: 30_000 });
    }
    if (ROOMS_AUTH_URL.test(r.url)) throw new FduError('NEED_LOGIN', '空教室系统需要登录。', ROOMS_LOGIN_HINT, { op: 'rooms.login' });
  }
  if (/webvpn\.fudan\.edu\.cn\/login/.test(r.url)) {
    ctx.session.webvpnAliveAt = undefined;
    throw new FduError('NEED_LOGIN', 'WebVPN 登录已过期。', '运行 `fdu login --webvpn`。', { op: 'auth.login', args: { webvpn: true } });
  }
  return parseDayPage(r.text);
}

function buildingList(value: string, max = 6): string[] {
  const list = value.split(/[,，\s]+/).map((b) => b.trim().toUpperCase()).filter(Boolean);
  const bad = list.filter((b) => !BUILDINGS.includes(b));
  if (bad.length) throw new FduError('BAD_ARGS', `不认识的教学楼：${bad.join('、')}。`, `可选：${BUILDINGS.join('、')}（H2 = 二教，HGX = 光华楼）。`);
  if (list.length > max) throw new FduError('BAD_ARGS', `一次最多查 ${max} 栋楼。`);
  return list;
}

export const CAMPUS_OPS: Op[] = [
  op({
    name: 'card.balance', summary: '校园卡余额。', login: 'uis', effect: 'read', cacheTtl: REALTIME_TTL, params: {},
    async run(ctx) { return { balance: await readCardBalance(ctx.session.reader('jwfw')), at: new Date(ctx.now()).toISOString() }; },
  }),
  op({
    name: 'card.transactions', summary: '校园卡消费记录（时间、类型、商户、金额；支出为负）和统计：总支出、充值、日均、按商户和餐次。默认最近 7 天。', login: 'uis', effect: 'read', sensitive: true,
    params: {
      days: int('最近几天（含今天），默认 7', 1, 366),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('开始日期 YYYY-MM-DD（和 --days 二选一）'),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('结束日期，默认今天'),
      limit: int('最多返回几条明细，默认 100（统计按全部记录算）', 0, 2000),
      merchant: z.string().optional().describe('只看商户名包含这个词的，如「食堂」「北区」'),
    },
    examples: ['fdu card transactions', 'fdu card transactions --days 30 --limit 0', 'fdu card transactions --from 2026-10-01 --to 2026-10-31'],
    async run(ctx, a) {
      const range = cardRange(ctx.now(), { days: a.days, from: a.from, to: a.to });
      const { records, truncated } = await readCardRecords(ctx.session.reader('jwfw'), range);
      const picked = a.merchant ? records.filter((r) => r.merchant.includes(a.merchant!)) : records;
      const limit = a.limit ?? 100;
      return {
        ...range,
        summary: summarize(picked),
        records: picked.slice(0, limit).map((r) => ({ ...r, timeShanghai: shanghaiDate(r.time) })),
        ...(picked.length > limit ? { note: `只列出最新 ${limit} 条明细，统计按全部 ${picked.length} 条计算；要全部明细用 --limit ${Math.min(2000, picked.length)}。` } : {}),
        ...(truncated ? { truncated: true, note: '记录太多，只读了最近的一部分；缩短日期范围可以读全。' } : {}),
      };
    },
  }),
  op({
    name: 'venue.list', summary: '可以预约的体育场馆（id、名称），如「北区体育馆-羽毛球」。', login: 'uis', effect: 'read', params: {},
    async run(ctx) { return withBooking(ctx, listVenues); },
  }),
  op({
    name: 'venue.free', summary: '体育场馆的空闲时段：每个时段还有哪些场地空着（只看，不预约）。场馆可以写 id 或名称关键词（如「北区 羽毛球」）。', login: 'uis', effect: 'read', cacheTtl: REALTIME_TTL,
    params: {
      venue: z.string().min(1).describe('场馆 id 或名称关键词，多个词用空格分开'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('日期 YYYY-MM-DD，默认今天'),
      days: int('连看几天，默认 1', 1, 7),
      all: flag('也列出已经约满的时段'),
    },
    examples: ['fdu venue free --venue "北区 羽毛球"', 'fdu venue free --venue 正大 --date 2026-11-10 --days 3'],
    async run(ctx, a) {
      const from = a.date ?? shanghaiDay(ctx.now());
      const to = addDays(from, (a.days ?? 1) - 1);
      return withBooking(ctx, async (getJson) => {
        const matched = matchVenues(await listVenues(getJson), a.venue);
        if (!matched.length) throw new FduError('NOT_FOUND', `没有找到场馆「${a.venue}」。`, '用 `fdu venue list` 查看场馆名称。');
        if (matched.length > 5) throw new FduError('BAD_ARGS', `「${a.venue}」对应了 ${matched.length} 个场馆，请写得更具体一些：${matched.slice(0, 8).map((v) => v.name).join('、')}……`);
        const out = [];
        for (const v of matched) {
          const days = await venueCalendar(getJson, v.id, from, to);
          out.push({ venue: v.name, id: v.id, days: a.all ? days : days.map((d) => ({ ...d, slots: d.slots.filter((s) => s.free.length) })) });
        }
        return { from, to, venues: out, note: '只是查看空闲情况；预约请到 booking.fudan.edu.cn。' };
      });
    },
  }),
  op({
    name: 'canteen.crowd', summary: '各食堂现在的就餐人数和容量（ratio = 人数 / 容量）。不在用餐时段时 open 为 false，并附上学校页面的说明。',
    login: 'uis', effect: 'read', cacheTtl: REALTIME_TTL,
    params: { campus: z.string().optional().describe('只看某个校区：邯郸、枫林、江湾、张江') },
    examples: ['fdu canteen crowd', 'fdu canteen crowd --campus 邯郸'],
    async run(ctx, a) {
      const r = await readCanteen(ctx.session.reader('jwfw'));
      const campuses = a.campus ? r.campuses.filter((c) => c.campus.includes(a.campus!.replace(/校区$/, ''))) : r.campuses;
      return { ...r, campuses, at: new Date(ctx.now()).toISOString() };
    },
  }),
  op({
    name: 'bus.schedule', summary: '校区间校车时刻表：每班车的出发校区、到达校区和发车时间，按发车时间排序。',
    login: 'uis', effect: 'read',
    params: {
      holiday: flag('节假日时刻表（默认工作日）'),
      from: z.string().optional().describe('出发校区：邯郸、江湾、枫林、张江'),
      to: z.string().optional().describe('到达校区'),
    },
    examples: ['fdu bus schedule --from 邯郸 --to 江湾', 'fdu bus schedule --holiday'],
    async run(ctx, a) {
      const trips = filterBus(await readBus(ctx.session.reader('jwfw'), Boolean(a.holiday)), { from: a.from, to: a.to });
      return { holiday: Boolean(a.holiday), trips };
    },
  }),
  op({
    name: 'dorm.electricity', summary: '宿舍剩余电量（度）。', login: 'uis', effect: 'read', cacheTtl: REALTIME_TTL, params: {},
    async run(ctx) { return readElectricity(ctx.session.reader('jwfw')); },
  }),
  op({
    name: 'library.seats', summary: '各图书馆在馆人数和还能进多少人（公开接口，不用登录）。', login: 'none', effect: 'read', cacheTtl: REALTIME_TTL, params: {},
    async run(ctx) { return readLibrary(async (url) => { const r = await ctx.session.raw(url, { method: 'POST' }); return { status: r.status, text: r.text }; }); },
  }),
  // ======================= 空教室 =======================
  op({
    name: 'rooms.login', summary: '登录空教室系统（学校多媒体教室的「在线课表」，校外经 WebVPN）：打开窗口，按提示登录，看到课表后窗口自动关闭。',
    login: 'none', effect: 'auth', mcp: false, params: {},
    async run(ctx) {
      if (!ctx.session.hasState()) throw new NeedLoginError('jwfw');
      await ensureWebvpn(ctx.session, { headless: false });
      ctx.log('已打开空教室系统：如果要求登录，请在窗口里登录；看到课表后窗口会自动关闭。');
      let ok = false;
      await ctx.session.withPage(toWebvpnUrl(`${ROOMS_ORIGIN}/day.asp?b=H2`), (_page, html) => (ok = /statusTable_1/.test(html) && /td001/.test(html)), { headless: false, timeoutMs: 300_000 });
      if (!ok) throw new FduError('NEED_LOGIN', '没有完成空教室系统的登录。', ROOMS_LOGIN_HINT);
      await ctx.session.save();
      return { loggedIn: true };
    },
  }),
  op({
    name: 'rooms.free', summary: '空教室：某栋楼某天某几节都空着的教室（按座位从多到少），以及空到什么时候。默认今天、从现在这节起两节。数据来自学校多媒体教室系统的在线课表。',
    login: 'uis', effect: 'read', cacheTtl: REALTIME_TTL,
    params: {
      building: z.string().min(1).describe(`教学楼代码，多个用逗号分开：${BUILDINGS.join('、')}（H2 = 二教，HGX = 光华楼）`),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('日期 YYYY-MM-DD，默认今天'),
      from: int('从第几节（1–14），默认现在这一节', 1, 14),
      to: int('到第几节（含），默认 from 的下一节', 1, 14),
      minSeats: int('至少多少座位', 1, 1000),
    },
    examples: ['fdu rooms free --building H2', 'fdu rooms free --building H3,H4 --date 2026-11-10 --from 6 --to 8'],
    async run(ctx, a) {
      const today = shanghaiDay(ctx.now());
      const day = a.date ?? today;
      if (a.from !== undefined && a.to !== undefined && a.to < a.from) throw new FduError('BAD_ARGS', '--to 不能小于 --from。');
      if (ctx.session.hasState()) await ensureWebvpn(ctx.session);
      const out = await pool(buildingList(a.building), 3, async (b) => {
        const page = await roomsDayPage(ctx, b, day);
        const nowHm = new Date(ctx.now() + 8 * 3_600_000).toISOString().slice(11, 16);
        const from = a.from ?? (day === today ? periodAt(page.periods, nowHm) : 1);
        if (from === undefined) return { building: b, note: '今天的课都上完了（第十四节已过）。' };
        const to = Math.min(a.to ?? (a.from === undefined && day !== today ? 14 : from + 1), page.periods.length);
        if (to < from) throw new FduError('BAD_ARGS', '--to 不能小于 --from（不填 --from 时从现在这节算起）。');
        const free = freeRooms(page, from, to, { minCapacity: a.minSeats });
        return { building: b, date: page.date ?? day, week: page.week, periods: `第 ${from === to ? from : `${from}–${to}`} 节（${periodSpan(page.periods, from, to)}）`, freeCount: free.length, free };
      });
      return { results: out, note: '「不开放自修」等标注也算占用；临时借用以学校系统为准。' };
    },
  }),
  op({
    name: 'rooms.day', summary: '教室的完整信息（给 AI 判断用）：每栋楼的汇总（按楼层的教室数、座位，查今天时还有现在空着 / 在用几间），每间教室的楼层、座位、全天每段安排（节次、时间、课程代码、课名、老师、人数、临借活动等）、空闲时段；查今天时附上现在的状态（空到几点，或在上什么、到几点）。不指定楼时查全部教学楼（数据较多）。',
    login: 'uis', effect: 'read', cacheTtl: REALTIME_TTL,
    params: {
      building: z.string().optional().describe(`教学楼代码，多个用逗号分开：${BUILDINGS.join('、')}（H2 = 二教，HGX = 光华楼）；不填查全部`),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('日期 YYYY-MM-DD，默认今天'),
      room: z.string().optional().describe('只看某间教室，如 H2101'),
      brief: flag('简要：不列每节的课程，只给汇总、座位、现在的状态和空闲时段（查很多楼时用）'),
    },
    examples: ['fdu rooms day --building H2', 'fdu rooms day --building H3,HGX --date 2026-11-10', 'fdu rooms day --brief'],
    async run(ctx, a) {
      const today = shanghaiDay(ctx.now());
      const day = a.date ?? today;
      const list = a.building ? buildingList(a.building, 12) : BUILDINGS;
      const nowHm = day === today ? new Date(ctx.now() + 8 * 3_600_000).toISOString().slice(11, 16) : undefined;
      const errors: Record<string, string> = {};
      let periods: { no: number; start: string; end: string }[] | undefined;
      // 先建立一次 WebVPN 会话，再 3 栋楼一起读（都在同一个浏览器页面里发请求）
      if (ctx.session.hasState()) await ensureWebvpn(ctx.session);
      const pages = await pool(list, 3, async (b) => {
        try {
          const page = await roomsDayPage(ctx, b, day);
          periods ??= page.periods;
          const report = roomsReport(b, page, { nowHm, room: a.room });
          return a.brief ? { ...report, rooms: report.rooms.map(({ schedule: _s, ...rest }) => rest) } : report;
        } catch (e) {
          // 登录问题直接报，其他问题（某栋楼读不到）记下来继续
          if (e instanceof FduError && e.code.startsWith('NEED_')) throw e;
          errors[b] = (e as Error).message;
          return undefined;
        }
      });
      const results = pages.filter((r): r is NonNullable<typeof r> => !!r);
      const buildings = a.room ? results.filter((r) => r.rooms.length) : results;
      if (a.room && !buildings.length) throw new FduError('NOT_FOUND', `没有找到教室 ${a.room}。`, '检查教室号，或者用 --building 指定楼。');
      return {
        date: day, ...(nowHm ? { now: nowHm } : {}),
        periods: periods?.map((p) => `第${p.no}节 ${p.start}-${p.end}`),
        buildings,
        ...(Object.keys(errors).length ? { errors } : {}),
        note: '「不开放自修」等标注算占用；临时借用以学校系统为准。',
      };
    },
  }),
  op({
    name: 'library.login', summary: '登录图书馆「我的借阅」：打开图书馆页面，点「登录」（走统一身份认证，已登录复旦账号时一般不用再输密码），看到借阅信息后窗口会自动关闭。',
    login: 'none', effect: 'auth', mcp: false, params: {},
    async run(ctx) {
      let ok = false;
      let token: string | undefined;
      let expiresIn: number | undefined;
      let listening = false;
      ctx.log('已打开图书馆页面：请点右上角「登录」，登录后进入「我的借阅」，看到借阅信息后窗口会自动关闭。');
      await ctx.session.withPage(OPAC, async (page) => {
        if (!listening) {
          listening = true;
          page.on('response', (res) => {
            if (!res.url().includes('fdulspgw.fudan.edu.cn/alsp/open-api/') || res.status() !== 200) return;
            // 登录换令牌的那一步：顺便记下有效期
            if (res.url().includes('/oauth2/getToken')) {
              void res.json().then((j: { data?: { expires_in?: number } }) => { if (typeof j?.data?.expires_in === 'number') expiresIn = j.data.expires_in; }).catch(() => undefined);
            }
            const t = res.request().headers().access_token;
            if (t && res.url().includes('/elib5/')) { token = t; ok = true; }
          });
        }
        return ok;
      }, { headless: false, timeoutMs: 300_000 });
      if (!ok || !token) throw new FduError('NEED_LOGIN', '没有完成图书馆登录。', '重新运行 `fdu library login`，登录后点开「我的借阅」。');
      // 图书馆网页把令牌放在关掉页面就清空的地方，所以这里单独保存（权限 600）
      ctx.store.writeJson(LIB_TOKEN, { token, savedAt: new Date(ctx.now()).toISOString(), ...(expiresIn ? { expiresAt: new Date(ctx.now() + expiresIn * 1000).toISOString() } : {}) });
      await ctx.session.save();
      return { loggedIn: true };
    },
  }),
  op({
    name: 'library.loans', summary: '图书馆在借的书：书名、作者、索书号、馆藏地、借阅日期、应还日期、还剩几天、续借次数；以及还能借几本、逾期几本、欠费。只看，不续借。',
    login: 'uis', effect: 'read', sensitive: true, params: {},
    examples: ['fdu library loans'],
    async run(ctx) { return withLibrary(ctx, (getJson) => readLoans(getJson, shanghaiDay(ctx.now()))); },
  }),
  op({
    name: 'library.history', summary: '图书馆借阅历史（书名、作者、借阅和归还日期），按页读取。', login: 'uis', effect: 'read', sensitive: true,
    params: { page: int('第几页，默认 1', 1, 1000), size: int('每页几条，默认 20', 1, 100) },
    async run(ctx, a) { return withLibrary(ctx, (getJson) => readHistory(getJson, a.page ?? 1, a.size ?? 20)); },
  }),
  op({
    name: 'library.search', summary: '复旦图书馆文献检索（论文、图书；返回标题、作者、年份、摘要、DOI、详情页链接）。', login: 'none', effect: 'read',
    params: {
      query: z.string().min(1).describe('检索词'),
      scope: z.enum(['articles', 'all', 'books']).optional().describe('articles 文章（默认）、books 图书期刊、all 全部'),
      field: z.enum(['all', 'title', 'author', 'subject', 'fulltext']).optional(),
      limit: int('返回几条，默认 10', 1, 50),
      yearFrom: z.coerce.number().int().optional(), yearTo: z.coerce.number().int().optional(),
      sort: z.enum(['relevance', 'newest']).optional(),
      peerReviewedOnly: flag('只看同行评审'), fullTextOnly: flag('只看有全文的'),
    },
    examples: ['fdu library search --query "graph neural network molecule" --year-from 2022'],
    async run(ctx, a) {
      const lib = new LibrarySearch(async (url, headers) => { const r = await ctx.session.raw(url, { headers }); return { status: r.status, text: r.text }; });
      return lib.search({ ...a, limit: a.limit ?? 10 });
    },
  }),
];
