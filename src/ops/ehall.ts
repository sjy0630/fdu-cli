import { z } from 'zod';
import { ensureWebvpn } from '../core/auth';
import { FduError } from '../core/errors';
import { EHALL_HOME, readEhallDetail, searchEhallApps } from '../services/ehall';
import { extractPage, isAllowedCampusUrl, resolveCampusUrl } from '../services/page-read';
import { flag, int, op, type Op } from './shared';

export const EHALL_OPS: Op[] = [
  op({
    name: 'ehall.apps',
    summary: '搜索复旦网上办事服务大厅（ehall）的服务和应用入口（名称、分类、部门、入口链接、是否仅限校内网）；复用复旦账号登录，只读。找到入口后可用 `fdu ehall read --url <链接>` 查看内容。',
    login: 'uis', effect: 'read',
    params: {
      keyword: z.string().optional().describe('关键词（多个词用空格分开），如「奖学金」「选课」「住宿」'),
      category: z.string().optional().describe('只看某个分类'),
      appId: z.string().regex(/^\d+$/).optional().describe('直接按 app_id 查单个服务的详情和入口地址'),
      limit: int('最多返回几条，默认 30', 1, 200),
    },
    examples: ['fdu ehall apps --keyword 奖学金', 'fdu ehall apps --keyword 成绩 --limit 10', 'fdu ehall apps --app-id 30187'],
    async run(ctx, a) {
      const reader = ctx.session.reader('jwfw');
      if (a.appId) {
        const detail = await readEhallDetail(reader, a.appId);
        if (!detail) throw new FduError('NOT_FOUND', `没有找到编号为 ${a.appId} 的 ehall 服务。`);
        return { url: EHALL_HOME, total: 1, apps: [detail] };
      }
      const { total, apps } = await searchEhallApps(reader, { keyword: a.keyword, category: a.category, limit: a.limit ?? 30 });
      return { url: EHALL_HOME, total, apps };
    },
  }),
  op({
    name: 'ehall.read',
    summary: '通用只读页面读取：用复旦账号会话在无界面浏览器里打开任意复旦校内页面（*.fudan.edu.cn，或加 --webvpn 访问校园内网），提取标题、正文、表格、站内链接以及页面加载到的只读 GET JSON 数据。只看，不点击、不提交。',
    login: 'uis', effect: 'read', sensitive: true,
    params: {
      url: z.string().url().describe('要读取的复旦校内页面地址（如 ehall.apps 返回的链接）'),
      webvpn: flag('经 WebVPN 访问（校外访问纯内网或 10.x.x.x 地址时使用）'),
      wait: int('等页面异步数据加载几秒，默认 3', 1, 15),
      maxChars: int('正文最多返回多少字，默认 20000', 1000, 100_000),
    },
    examples: ['fdu ehall read --url https://ehall.fudan.edu.cn/...', 'fdu ehall read --url http://10.64.130.6/day.asp?b=H2 --webvpn'],
    async run(ctx, a) {
      const { targetUrl, viaWebvpn } = resolveCampusUrl(a.url, { webvpn: a.webvpn });
      if (viaWebvpn) await ensureWebvpn(ctx.session);
      const snap = await ctx.session.inspectPage(targetUrl, { waitMs: (a.wait ?? 3) * 1000, timeoutMs: 30_000, platform: 'jwfw' });
      if (!isAllowedCampusUrl(snap.url)) {
        throw new FduError('BAD_ARGS', '这个链接跳转到了复旦以外的网站，已停止读取。');
      }
      return extractPage(snap, { maxChars: a.maxChars ?? 20_000 });
    },
  }),
];
