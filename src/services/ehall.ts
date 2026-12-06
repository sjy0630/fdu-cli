import { load } from 'cheerio';

/**
 * 复旦网上办事服务大厅（ehall.fudan.edu.cn）的服务目录提取（只读）。
 *
 * ehall 页面加载时会拉取服务列表 JSON，同时在页面里渲染应用卡片和链接。
 * 这里同时从页面捕获的只读 GET JSON 和渲染后的 DOM 提取服务条目，
 * 不绑死某一条可能改版的内部路径，拿到应用名称、分类、部门和入口地址供 AI 发现和跳转。
 */
export const EHALL_HOME = 'https://ehall.fudan.edu.cn/';

export interface EhallApp {
  id?: string;
  name: string;
  category?: string;
  department?: string;
  url: string;
  description?: string;
}

const NAV_JUNK = /^(首页|登录|退出|注销|帮助|更多|返回|全部|上一页|下一页|查看详情|个人中心|消息中心|待办|我的收藏|english|中文)$/i;
const BAD_PATH = /(?:\/login|\/logout|\.(?:css|js|png|jpe?g|gif|svg|ico|woff2?))(?:\?|$)/i;

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function resolveFudanUrl(raw: string | undefined, base: string): string | undefined {
  if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) return undefined;
  try {
    const u = new URL(raw, base);
    if (!/^https?:$/.test(u.protocol)) return undefined;
    if (!(u.hostname === 'fudan.edu.cn' || u.hostname.endsWith('.fudan.edu.cn'))) return undefined;
    if (BAD_PATH.test(u.pathname)) return undefined;
    u.hash = '';
    return u.href;
  } catch { return undefined; }
}

/** 递归在 JSON 响应里找像「服务条目」的对象数组（有名称 + 链接或应用 id） */
function appsFromJson(data: unknown, base: string, out: EhallApp[], depth = 0): void {
  if (!data || depth > 5) return;
  if (Array.isArray(data)) {
    for (const item of data) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      const name = str(o.name) ?? str(o.title) ?? str(o.serviceName) ?? str(o.appName) ?? str(o.fwmc) ?? str(o.displayName);
      const id = str(o.id) ?? str(o.wid) ?? str(o.appId) ?? str(o.serviceId) ?? (typeof o.appId === 'number' ? String(o.appId) : undefined);
      const rawUrl = str(o.url) ?? str(o.serviceUrl) ?? str(o.appUrl) ?? str(o.fwdz) ?? str(o.link) ?? str(o.pcUrl) ?? str(o.href)
        ?? (id && /^\d{4,}$/.test(id) ? `https://ehall.fudan.edu.cn/appShow?appId=${id}` : undefined);
      const url = resolveFudanUrl(rawUrl, base);
      if (name && url && name.length >= 2 && name.length <= 60 && !NAV_JUNK.test(name)) {
        out.push({
          ...(id ? { id } : {}),
          name,
          category: str(o.category) ?? str(o.categoryName) ?? str(o.typeName) ?? str(o.fwfl),
          department: str(o.department) ?? str(o.departmentName) ?? str(o.deptName) ?? str(o.zgdw),
          url,
          description: str(o.description) ?? str(o.summary) ?? str(o.fwjj),
        });
      } else {
        appsFromJson(item, base, out, depth + 1);
      }
    }
    return;
  }
  if (typeof data === 'object') {
    for (const v of Object.values(data as Record<string, unknown>)) appsFromJson(v, base, out, depth + 1);
  }
}

/** 从渲染后的页面 DOM 提取应用链接作为补充 */
function appsFromHtml(html: string, base: string, out: EhallApp[]): void {
  const $ = load(html);
  $('script, style, noscript').remove();
  $('a[href]').each((_, el) => {
    const a = $(el);
    const url = resolveFudanUrl(a.attr('href'), base);
    if (!url || url === base) return;
    const name = (a.attr('title') || a.text()).replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 40 || NAV_JUNK.test(name)) return;
    out.push({ name, url });
  });
}

/** 合并 JSON 和 DOM 里提取到的 ehall 服务条目，按 URL 去重 */
export function extractEhallApps(snapshot: { url: string; html: string; apiResponses?: { url: string; data: unknown }[] }): EhallApp[] {
  const raw: EhallApp[] = [];
  for (const res of snapshot.apiResponses ?? []) appsFromJson(res.data, snapshot.url, raw);
  appsFromHtml(snapshot.html, snapshot.url, raw);
  const byUrl = new Map<string, EhallApp>();
  for (const app of raw) {
    const prev = byUrl.get(app.url);
    if (!prev || (!prev.department && app.department) || (!prev.category && app.category)) byUrl.set(app.url, app);
  }
  return [...byUrl.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/** 按关键词（空格分词）和分类筛选 ehall 服务 */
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
