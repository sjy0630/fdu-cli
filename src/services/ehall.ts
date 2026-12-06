import { FduError } from '../core/errors';
import { NeedLoginError } from '../core/fudan-auth';
import type { CampusReader } from '../core/types';

/**
 * 复旦网上办事服务大厅（ehall.fudan.edu.cn）服务目录与搜索（只读）。
 *
 * 接口来自实测脱敏抓包（fdu dev capture）：
 * - 单点登录入口：GET /fudan_rh/frontend/cas/index?redirect=https://ehall.fudan.edu.cn&channel=90001
 * - 服务搜索：GET /appmarket/frontend/default/search?keyword=<词>&terminal_url=true
 * - 服务详情：GET /fudan/frontend/app-market/service-detail?app_id=<id>&terminal_url=true
 * - 全部应用列表备用：GET /appmarket/frontend/default/getApp、GET /plugins/frontend/default/apps
 */
export const EHALL_HOME = 'https://ehall.fudan.edu.cn/';
export const EHALL_SSO = 'https://ehall.fudan.edu.cn/fudan_rh/frontend/cas/index?redirect=https://ehall.fudan.edu.cn&channel=90001';
export const EHALL_SEARCH = 'https://ehall.fudan.edu.cn/appmarket/frontend/default/search';
export const EHALL_DETAIL = 'https://ehall.fudan.edu.cn/fudan/frontend/app-market/service-detail';
export const EHALL_APPS_FALLBACK = [
  'https://ehall.fudan.edu.cn/appmarket/frontend/default/getApp?terminal_url=true',
  'https://ehall.fudan.edu.cn/plugins/frontend/default/apps',
];

const XHR_HEADERS = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };

export interface EhallApp {
  id?: string;
  name: string;
  category?: string;
  department?: string;
  url?: string;
  description?: string;
  /** 1 表示仅限校内网访问，校外用 ehall read 时需要加 --webvpn */
  inschoolOnly?: boolean;
  /** 没有 PC 网页入口，仅支持微信 / 小程序 */
  wechatOnly?: boolean;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const idStr = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : str(v));
const plainText = (v: unknown) => {
  const s = str(v);
  if (!s) return undefined;
  const clean = s
    .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return clean ? (clean.length > 400 ? `${clean.slice(0, 400)}…` : clean) : undefined;
};

function pickUrl(o: Record<string, unknown>): string | undefined {
  const extra = (o.extra_url && typeof o.extra_url === 'object' ? o.extra_url : {}) as Record<string, unknown>;
  for (const raw of [o.url, extra.pc_url, extra.app_url, o.pc_url, o.app_url, o.service_url, o.link]) {
    const s = str(raw);
    if (s && /^https?:\/\//i.test(s)) return s;
  }
  return undefined;
}

/** 把 ehall 接口里单个服务对象规范成 EhallApp */
export function normalizeEhallApp(raw: unknown): EhallApp | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const name = str(o.name) ?? str(o.title) ?? str(o.app_name) ?? str(o.service_name);
  if (!name) return null;
  const id = idStr(o.id) ?? idStr(o.app_id) ?? idStr(o.source_id);
  const url = pickUrl(o);
  if (!id && !url) return null;
  const category = str(o.cate_name) ?? str(o.category_name) ?? str(o.service_scene_name);
  const department = str(o.service_depart_name) ?? str(o.depart_name) ?? str(o.department_name);
  const description = plainText(o.intro) ?? plainText(o.dsc) ?? plainText(o.description);
  const inschoolOnly = Number(o.restrict_inschool) === 1 ? true : undefined;
  const extra = (o.extra_url && typeof o.extra_url === 'object' ? o.extra_url : {}) as Record<string, unknown>;
  const wechatOnly = !url && (!!str(extra.wechat_url) || !!str(extra.xcx_appid) || !!str(extra.wechat_xcx_appid)) ? true : undefined;
  return {
    ...(id ? { id } : {}),
    name,
    ...(category ? { category } : {}),
    ...(department ? { department } : {}),
    ...(url ? { url } : {}),
    ...(description ? { description } : {}),
    ...(inschoolOnly ? { inschoolOnly } : {}),
    ...(wechatOnly ? { wechatOnly } : {}),
  };
}

/** 从 ehall 的 { e, m, d } 响应里提取服务列表 */
export function parseEhallAppsResponse(body: string): EhallApp[] {
  let json: { e?: unknown; m?: unknown; d?: unknown };
  try { json = JSON.parse(body); } catch { return []; }
  if (json.e !== undefined && Number(json.e) !== 0) return [];
  const d = json.d;
  const items: unknown[] = [];
  const collect = (node: unknown, depth = 0) => {
    if (!node || depth > 4) return;
    if (Array.isArray(node)) {
      for (const x of node) {
        if (x && typeof x === 'object' && !Array.isArray(x)) {
          const app = normalizeEhallApp(x);
          if (app) items.push(app);
          else collect(x, depth + 1);
        }
      }
      return;
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (obj.info && typeof obj.info === 'object') {
        const app = normalizeEhallApp(obj.info);
        if (app) { items.push(app); return; }
      }
      for (const v of Object.values(obj)) collect(v, depth + 1);
    }
  };
  collect(d);
  const byKey = new Map<string, EhallApp>();
  for (const app of items as EhallApp[]) {
    const key = app.id ? `id:${app.id}` : `url:${app.url}`;
    const prev = byKey.get(key);
    if (!prev || (!prev.url && app.url) || (!prev.department && app.department)) byKey.set(key, app);
  }
  return [...byKey.values()];
}

const ehallReady = (u: string) => {
  try {
    const x = new URL(u);
    return x.hostname === 'ehall.fudan.edu.cn' && !x.pathname.includes('/cas/index') && !x.pathname.includes('/login');
  } catch { return false; }
};

function isJsonOk(res: { status: number; text: string }): boolean {
  if (res.status !== 200) return false;
  try {
    const j = JSON.parse(res.text) as { e?: unknown };
    return j && typeof j === 'object' && (j.e === undefined || Number(j.e) === 0);
  } catch { return false; }
}

/** 走 ehall 的 UIS 单点登录（先后台请求，必要时在无界面浏览器里走完脚本跳转） */
async function ensureEhallSession(reader: CampusReader): Promise<void> {
  const r = await reader.getText(EHALL_SSO).catch(() => undefined);
  if (r && ehallReady(r.url)) return;
  if (reader.render) {
    await reader.render(EHALL_SSO, (_html, url) => ehallReady(url));
    return;
  }
  throw new NeedLoginError('jwfw', undefined, { url: EHALL_HOME });
}

async function ehallGet(reader: CampusReader, url: string): Promise<{ status: number; text: string }> {
  let r = await reader.getText(url, { headers: XHR_HEADERS });
  if (!isJsonOk(r)) {
    await ensureEhallSession(reader);
    r = await reader.getText(url, { headers: XHR_HEADERS });
  }
  return r;
}

/** 查询 ehall 服务详情（补全入口地址、部门、是否仅限校内网） */
export async function readEhallDetail(reader: CampusReader, appId: string): Promise<EhallApp | null> {
  const url = `${EHALL_DETAIL}?${new URLSearchParams({ app_id: appId, terminal_url: 'true' })}`;
  const r = await ehallGet(reader, url);
  if (!isJsonOk(r)) return null;
  return parseEhallAppsResponse(r.text)[0] ?? null;
}

/** 按关键词（空格分词）和分类筛选 */
export function filterEhallApps(apps: EhallApp[], opts: { keyword?: string; category?: string; limit?: number } = {}): EhallApp[] {
  const words = (opts.keyword ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const cat = opts.category?.trim().toLowerCase();
  const limit = opts.limit ?? 30;
  return apps.filter((a) => {
    if (cat && !(a.category ?? '').toLowerCase().includes(cat)) return false;
    if (!words.length) return true;
    const hay = `${a.name} ${a.category ?? ''} ${a.department ?? ''} ${a.description ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).slice(0, limit);
}

/**
 * 搜索或列出 ehall 网上办事服务大厅的服务条目：
 * - 有关键词时直接调 ehall 官方搜索接口（多个词时用第一个词查再本地过滤）；
 * - 没关键词时拉默认列表 / 全部应用接口；
 * - 对前几条缺少入口链接的条目，自动补查 service-detail 拿到真实入口地址。
 */
export async function searchEhallApps(reader: CampusReader, opts: { keyword?: string; category?: string; limit?: number } = {}): Promise<{ total: number; apps: EhallApp[] }> {
  const kw = opts.keyword?.trim() ?? '';
  const queryWord = kw.split(/\s+/)[0] ?? '';
  const searchUrl = `${EHALL_SEARCH}?${new URLSearchParams({ keyword: queryWord, terminal_url: 'true' })}`;
  const r = await ehallGet(reader, searchUrl);
  if (!isJsonOk(r)) {
    throw new FduError('UPSTREAM', `ehall 服务搜索接口返回异常（HTTP ${r.status}）。`, '稍后再试；如果登录过期，运行 `fdu login`。');
  }
  let all = parseEhallAppsResponse(r.text);
  if (!all.length && !queryWord) {
    for (const fallback of EHALL_APPS_FALLBACK) {
      const fr = await reader.getText(fallback, { headers: XHR_HEADERS }).catch(() => undefined);
      if (fr && isJsonOk(fr)) {
        all = parseEhallAppsResponse(fr.text);
        if (all.length) break;
      }
    }
  }
  const filtered = filterEhallApps(all, {
    // 服务端已按 queryWord 搜过，本地只在多词或传了 category 时再细筛
    keyword: kw.includes(' ') ? kw : undefined,
    category: opts.category,
    limit: opts.limit ?? 30,
  });
  // 缺少入口 URL 的前 5 条自动补查详情拿链接
  const enriched: EhallApp[] = [];
  let detailCalls = 0;
  for (const app of filtered) {
    if (!app.url && app.id && detailCalls < 5) {
      detailCalls++;
      const detail = await readEhallDetail(reader, app.id).catch(() => null);
      enriched.push(detail ? { ...app, ...detail } : app);
    } else {
      enriched.push(app);
    }
  }
  return { total: all.length, apps: enriched };
}

export const EHALL_TASKS = 'https://ehall.fudan.edu.cn/personal/frontend/task';
export const EHALL_NOTIFY = 'https://ehall.fudan.edu.cn/personal/frontend/task/notify';

export interface EhallTask {
  id?: string;
  title: string;
  status?: string;
  app?: string;
  time?: string;
  url?: string;
}

/** 从 ehall 个人中心的 task / notify JSON 响应提取待办和消息条目 */
export function parseEhallTasksResponse(body: string): EhallTask[] {
  let json: { e?: unknown; d?: unknown };
  try { json = JSON.parse(body); } catch { return []; }
  if (json.e !== undefined && Number(json.e) !== 0) return [];
  const out: EhallTask[] = [];
  const walk = (node: unknown, depth = 0) => {
    if (!node || depth > 4) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const o = item as Record<string, unknown>;
        const title = plainText(o.title) ?? plainText(o.name) ?? plainText(o.subject) ?? plainText(o.task_name) ?? plainText(o.content);
        if (title) {
          const id = idStr(o.id) ?? idStr(o.task_id) ?? idStr(o.wid);
          const status = str(o.status_name) ?? str(o.state_name) ?? str(o.status) ?? str(o.state);
          const app = str(o.app_name) ?? str(o.source_name) ?? str(o.service_name) ?? str(o.category);
          const time = str(o.created_at) ?? str(o.create_time) ?? str(o.update_time) ?? str(o.time) ?? str(o.send_time);
          const url = pickUrl(o);
          out.push({
            ...(id ? { id } : {}),
            title,
            ...(status ? { status } : {}),
            ...(app ? { app } : {}),
            ...(time ? { time } : {}),
            ...(url ? { url } : {}),
          });
        } else {
          walk(item, depth + 1);
        }
      }
      return;
    }
    if (typeof node === 'object') {
      for (const v of Object.values(node as Record<string, unknown>)) walk(v, depth + 1);
    }
  };
  walk(json.d);
  return out;
}

/** 读取 ehall 个人中心的待办流程与通知消息 */
export async function readEhallTasks(reader: CampusReader): Promise<{ tasks: EhallTask[]; notifications: EhallTask[] }> {
  const tr = await ehallGet(reader, EHALL_TASKS);
  if (!isJsonOk(tr)) throw new FduError('UPSTREAM', `ehall 待办接口返回异常（HTTP ${tr.status}）。`, '稍后再试；如果登录过期，运行 `fdu login`。');
  const nr = await reader.getText(EHALL_NOTIFY, { headers: XHR_HEADERS }).catch(() => undefined);
  return {
    tasks: parseEhallTasksResponse(tr.text),
    notifications: nr && isJsonOk(nr) ? parseEhallTasksResponse(nr.text) : [],
  };
}
