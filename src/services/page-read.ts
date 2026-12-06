import { load } from 'cheerio';
import { FduError } from '../core/errors';
import { toWebvpnUrl, WEBVPN_HOST } from './webvpn';

/**
 * 复旦校内通用页面提取与校验：
 * - 域名白名单严格限制为 *.fudan.edu.cn（走 --webvpn 时也允许 10.x.x.x 校园内网 IP）；
 * - 从渲染后的 HTML 提取标题、正文、结构化表格、可交互控件（按钮/Tab/输入框）和复旦站内链接；
 * - 保留页面加载期间拉到的 JSON 响应（截断过长内容，严格过滤令牌/会话类字段）。
 */
export interface PageTable { headers: string[]; rows: string[][] }
export interface PageLink { text: string; url: string }
export interface PageControl { kind: 'button' | 'tab' | 'input' | 'select' | 'textarea'; label: string; type?: string; value?: string; options?: string[] }
export interface ExtractedPage {
  url: string;
  title: string;
  text: string;
  truncated?: boolean;
  tables: PageTable[];
  controls?: PageControl[];
  links: PageLink[];
  apiData?: { url: string; data: unknown }[];
}

const FUDAN_HOST = (h: string) => h === 'fudan.edu.cn' || h.endsWith('.fudan.edu.cn');
const CAMPUS_IP = (h: string) => /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
/** 匹配任何含令牌/密钥/会话/密码语义的字段名（包括驼峰如 tokenData、sesCtx） */
const SECRET_KEY = /token|secret|password|passwd|cookie|session|sesctx|ticket|csrf|authkey|apikey/i;
/** 只读模式（ehall.read --click）禁止点击的写入类按钮文案 */
export const DANGEROUS_CLICK = /提交|确认|删除|退选|退课|支付|付款|缴费|注销|撤销|放弃|保存|申请提交|立即预约|预约提交|submit|delete|confirm|pay/i;

/** 校验并规范化要读取的校内地址；拒绝复旦以外的域名 */
export function resolveCampusUrl(raw: string, opts: { webvpn?: boolean } = {}): { targetUrl: string; viaWebvpn: boolean } {
  let u: URL;
  try { u = new URL(raw); } catch { throw new FduError('BAD_ARGS', `不是有效的网址：${raw}`); }
  if (!/^https?:$/.test(u.protocol)) throw new FduError('BAD_ARGS', '只支持 http / https 网址。');
  if (u.username || u.password) throw new FduError('BAD_ARGS', '网址里不能带用户名或密码。');
  if (u.hostname === WEBVPN_HOST) return { targetUrl: u.href, viaWebvpn: true };
  if (opts.webvpn) {
    if (!FUDAN_HOST(u.hostname) && !CAMPUS_IP(u.hostname)) {
      throw new FduError('BAD_ARGS', '只能访问复旦网站（*.fudan.edu.cn）或校园内网（10.x.x.x）页面。');
    }
    return { targetUrl: toWebvpnUrl(u.href), viaWebvpn: true };
  }
  if (!FUDAN_HOST(u.hostname)) {
    throw new FduError('BAD_ARGS', '只能访问复旦网站（*.fudan.edu.cn）上的页面。', '如果这是校园内网地址（10.x.x.x），加上 --webvpn。');
  }
  return { targetUrl: u.href, viaWebvpn: false };
}

export function isAllowedCampusUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && FUDAN_HOST(u.hostname);
  } catch { return false; }
}

function cleanLine(s: string): string {
  return s.replace(/[\t\u00a0 ]+/g, ' ').trim();
}

/** 递归裁剪 API JSON：删掉令牌/会话类字段、限制嵌套深度和数组长度，防止撑爆上下文 */
function trimJson(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'number') return v;
  if (typeof v === 'string') return v.length > 500 ? `${v.slice(0, 500)}…` : v;
  if (depth >= 5) return '…';
  if (Array.isArray(v)) {
    const head = v.slice(0, 30).map((x) => trimJson(x, depth + 1));
    return v.length > 30 ? [...head, `…（共 ${v.length} 项）`] : head;
  }
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (SECRET_KEY.test(k)) continue;
      if (++count > 40) { out['…'] = '其余字段已省略'; break; }
      out[k] = trimJson(val, depth + 1);
    }
    return out;
  }
  return undefined;
}

/** 从 HTML 快照里提取标题、正文、表格、可交互控件、复旦站内链接和脱敏 JSON 响应 */
export function extractPage(
  snapshot: { url: string; title?: string; html: string; apiResponses?: { url: string; data: unknown }[] },
  opts: { maxChars?: number } = {},
): ExtractedPage {
  const maxChars = opts.maxChars ?? 20_000;
  const $ = load(snapshot.html);
  const title = cleanLine(snapshot.title || $('title').first().text() || $('h1').first().text() || '');

  $('script, style, noscript, svg, template').remove();

  // 提取表格
  const tables: PageTable[] = [];
  $('table').each((_, tbl) => {
    if (tables.length >= 20) return;
    const trs = $(tbl).find('tr').toArray();
    if (!trs.length) return;
    const allRows: string[][] = [];
    for (const tr of trs.slice(0, 101)) {
      const cells = $(tr).children('th, td').map((_i, c) => cleanLine($(c).text())).get();
      if (cells.some(Boolean)) allRows.push(cells);
    }
    if (!allRows.length) return;
    const firstIsHeader = $(trs[0]).children('th').length > 0 || allRows.length > 1;
    const headers = firstIsHeader ? allRows[0] : [];
    const rows = firstIsHeader ? allRows.slice(1, 100) : allRows.slice(0, 100);
    if (headers.length + rows.length >= 2) tables.push({ headers, rows });
  });

  // 提取可交互控件（帮助 AI 知道页面上有哪些 Tab、按钮、表单项）
  const controls: PageControl[] = [];
  const seenCtrl = new Set<string>();
  const addCtrl = (c: PageControl) => {
    if (controls.length >= 40 || !c.label) return;
    const key = `${c.kind}:${c.label}`;
    if (seenCtrl.has(key)) return;
    seenCtrl.add(key);
    controls.push(c);
  };
  $('[role="tab"], .el-tabs__item, .ant-tabs-tab').each((_, el) => {
    addCtrl({ kind: 'tab', label: cleanLine($(el).text()).slice(0, 40) });
  });
  $('button, [role="button"], input[type="button"], input[type="submit"]').each((_, el) => {
    const label = cleanLine($(el).text() || $(el).attr('value') || $(el).attr('aria-label') || '').slice(0, 40);
    addCtrl({ kind: 'button', label });
  });
  $('input:not([type="hidden"]):not([type="button"]):not([type="submit"]), textarea, select').each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const id = $(el).attr('id');
    const forLabel = id ? cleanLine($(`label[for="${id}"]`).first().text()) : '';
    const parentLabel = cleanLine($(el).closest('label, .el-form-item, .ant-form-item').find('label, .el-form-item__label, .ant-form-item-label').first().text());
    const label = (forLabel || parentLabel || cleanLine($(el).attr('placeholder') || $(el).attr('aria-label') || $(el).attr('name') || '')).slice(0, 50);
    if (!label) return;
    if (tag === 'select') {
      const options = $(el).find('option').map((_i, o) => cleanLine($(o).text())).get().filter(Boolean).slice(0, 15);
      addCtrl({ kind: 'select', label, ...(options.length ? { options } : {}) });
    } else if (tag === 'textarea') {
      addCtrl({ kind: 'textarea', label });
    } else {
      const type = $(el).attr('type') || 'text';
      if (type === 'password') return;
      addCtrl({ kind: 'input', label, type });
    }
  });

  // 提取复旦站内链接
  const seenLinks = new Set<string>();
  const links: PageLink[] = [];
  const baseHref = snapshot.url.split('#')[0];
  $('a[href]').each((_, a) => {
    if (links.length >= 50) return;
    const href = $(a).attr('href')?.trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return;
    let abs: URL;
    try { abs = new URL(href, snapshot.url); } catch { return; }
    if (!/^https?:$/.test(abs.protocol) || !FUDAN_HOST(abs.hostname)) return;
    abs.hash = '';
    if (abs.href === baseHref || seenLinks.has(abs.href)) return;
    const label = cleanLine($(a).text() || $(a).attr('title') || '');
    if (label.length < 2) return;
    seenLinks.add(abs.href);
    links.push({ text: label.slice(0, 80), url: abs.href });
  });

  // 正文提取
  $('br').replaceWith('\n');
  $('p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, dt, dd').each((_, el) => {
    $(el).append('\n');
  });
  const rawText = $('body').text()
    .split('\n')
    .map(cleanLine)
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const truncated = rawText.length > maxChars;
  const text = truncated ? rawText.slice(0, maxChars) : rawText;

  // 脱敏 JSON 响应（裁剪到合理体积）
  const apiData: { url: string; data: unknown }[] = [];
  let apiBudget = 16_000;
  for (const item of snapshot.apiResponses ?? []) {
    if (apiBudget <= 0) break;
    const trimmed = trimJson(item.data);
    const size = JSON.stringify(trimmed)?.length ?? 0;
    if (size <= 2) continue;
    if (size > apiBudget && apiData.length > 0) continue;
    apiData.push({ url: item.url, data: trimmed });
    apiBudget -= size;
  }

  return {
    url: snapshot.url,
    title,
    text,
    ...(truncated ? { truncated: true } : {}),
    tables,
    ...(controls.length ? { controls } : {}),
    links,
    ...(apiData.length ? { apiData } : {}),
  };
}
