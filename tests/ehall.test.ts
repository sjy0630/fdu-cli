import { describe, expect, it } from 'vitest';
import { filterEhallApps, parseEhallAppsResponse, readEhallDetail, searchEhallApps } from '../src/services/ehall';
import { extractPage, isAllowedCampusUrl, resolveCampusUrl } from '../src/services/page-read';
import { findOp, type Ctx } from '../src/ops';
import { runOp } from '../src/run';

describe('通用只读校内页面（page-read）', () => {
  it('域名白名单：只允许复旦域名；--webvpn 时也允许 10.x.x.x 内网并改写', () => {
    expect(resolveCampusUrl('https://ehall.fudan.edu.cn/appShow?appId=1234')).toEqual({
      targetUrl: 'https://ehall.fudan.edu.cn/appShow?appId=1234', viaWebvpn: false,
    });
    expect(resolveCampusUrl('http://10.64.130.6/day.asp?b=H2', { webvpn: true })).toMatchObject({
      targetUrl: expect.stringMatching(/^https:\/\/webvpn\.fudan\.edu\.cn\/http\/[0-9a-f]+\/day\.asp\?b=H2$/),
      viaWebvpn: true,
    });
    expect(() => resolveCampusUrl('https://example.com/secret')).toThrow(/复旦网站/);
    expect(() => resolveCampusUrl('https://evil-fudan.edu.cn/x')).toThrow(/复旦网站/);
    expect(() => resolveCampusUrl('http://127.0.0.1:8080/', { webvpn: true })).toThrow(/复旦网站/);
    expect(() => resolveCampusUrl('https://user:pass@ehall.fudan.edu.cn/')).toThrow(/用户名/);
    expect(isAllowedCampusUrl('https://ehall.fudan.edu.cn/a')).toBe(true);
    expect(isAllowedCampusUrl('https://example.com/a')).toBe(false);
  });

  it('提取标题、正文、表格、复旦站内链接和脱敏后的只读 GET JSON', () => {
    const html = `<html><head><title>体测成绩查询</title><style>.x{color:red}</style></head><body>
      <h1>2026年体质测试</h1>
      <p>总评：良好（85.5分）</p>
      <table>
        <tr><th>项目</th><th>成绩</th><th>等级</th></tr>
        <tr><td>1000米</td><td>3'45"</td><td>良好</td></tr>
        <tr><td>立定跳远</td><td>2.42m</td><td>优秀</td></tr>
      </table>
      <a href="/detail/2026">查看年度明细</a>
      <a href="https://external.example.com/ad">外部广告</a>
      <script>window.__secret = 1;</script>
    </body></html>`;
    const out = extractPage({
      url: 'https://ehall.fudan.edu.cn/tice/index',
      html,
      apiResponses: [
        { url: 'https://ehall.fudan.edu.cn/api/tice', data: { score: 85.5, access_token: 'SHOULD_BE_REMOVED', items: [{ name: '1000米', val: 86 }] } },
      ],
    }, { maxChars: 2000 });
    expect(out.title).toBe('体测成绩查询');
    expect(out.text).toContain('总评：良好（85.5分）');
    expect(out.text).not.toContain('__secret');
    expect(out.tables).toEqual([{
      headers: ['项目', '成绩', '等级'],
      rows: [['1000米', "3'45\"", '良好'], ['立定跳远', '2.42m', '优秀']],
    }]);
    expect(out.links).toEqual([{ text: '查看年度明细', url: 'https://ehall.fudan.edu.cn/detail/2026' }]);
    expect(out.apiData).toEqual([{ url: 'https://ehall.fudan.edu.cn/api/tice', data: { score: 85.5, items: [{ name: '1000米', val: 86 }] } }]);
  });

  it('ehall.read 拒绝外部域名和跳转到外部站点的页面', async () => {
    const op = findOp('ehall.read')!;
    const bad = await runOp(op, {} as Ctx, { url: 'https://example.com/a' });
    expect(bad).toMatchObject({ ok: false, error: { code: 'BAD_ARGS' } });

    const redirected = await runOp(op, {
      session: {
        inspectPage: async () => ({ url: 'https://evil.example.com/phish', title: 'x', html: '<html></html>', apiResponses: [] }),
      },
      now: () => Date.now(),
    } as unknown as Ctx, { url: 'https://ehall.fudan.edu.cn/jump' });
    expect(redirected).toMatchObject({ ok: false, error: { code: 'BAD_ARGS', message: expect.stringContaining('复旦以外') } });
  });
});

describe('ehall 服务搜索与详情接口', () => {
  it('解析 service-detail 和 search 响应，识别 restrict_inschool 和 extra_url', () => {
    const body = JSON.stringify({
      e: 0, m: '操作成功',
      d: {
        info: {
          id: 30187, name: '奖学金申请', cate_name: '奖助勤贷', service_depart_name: '学生工作部',
          url: '', extra_url: { pc_url: 'https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp' },
          restrict_inschool: 1, intro: '本科生奖学金申请与查询',
        },
      },
    });
    expect(parseEhallAppsResponse(body)).toEqual([{
      id: '30187', name: '奖学金申请', category: '奖助勤贷', department: '学生工作部',
      url: 'https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp', description: '本科生奖学金申请与查询', inschoolOnly: true,
    }]);
  });

  it('未登录 ehall 时自动走 CAS 单点登录再搜索，并对缺少链接的结果自动补查详情', async () => {
    let authed = false;
    const calls: string[] = [];
    const reader = {
      async getText(url: string) {
        calls.push(url);
        if (url.includes('/fudan_rh/frontend/cas/index')) {
          authed = true;
          return { url: 'https://ehall.fudan.edu.cn/', status: 200, text: '<html>ok</html>' };
        }
        if (!authed) return { url: 'https://ehall.fudan.edu.cn/login', status: 200, text: '<html>login</html>' };
        if (url.includes('/default/search')) {
          return {
            url, status: 200,
            text: JSON.stringify({ e: 0, m: 'ok', d: { list: [{ id: 30187, name: '奖学金申请', cate_name: '奖助勤贷' }] } }),
          };
        }
        if (url.includes('/service-detail')) {
          return {
            url, status: 200,
            text: JSON.stringify({
              e: 0, m: 'ok',
              d: { info: { id: 30187, name: '奖学金申请', url: 'https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp', service_depart_name: '学生工作部' } },
            }),
          };
        }
        return { url, status: 404, text: '' };
      },
    };
    const r = await searchEhallApps(reader, { keyword: '奖学金' });
    expect(r).toEqual({
      total: 1,
      apps: [{
        id: '30187', name: '奖学金申请', category: '奖助勤贷', department: '学生工作部',
        url: 'https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp',
      }],
    });
    expect(calls.some((u) => u.includes('/fudan_rh/frontend/cas/index'))).toBe(true);
    expect(calls.some((u) => u.includes('app_id=30187'))).toBe(true);

    const one = await readEhallDetail(reader, '30187');
    expect(one?.url).toBe('https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp');
    expect(filterEhallApps(r.apps, { keyword: '奖学金 学生工作部' })).toHaveLength(1);
  });
});
