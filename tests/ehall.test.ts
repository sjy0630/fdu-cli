import { describe, expect, it } from 'vitest';
import { extractEhallApps, filterEhallApps } from '../src/services/ehall';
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

describe('ehall 服务目录发现', () => {
  it('合并 JSON 和 DOM 里的应用条目、去重并支持关键词和分类筛选', () => {
    const apps = extractEhallApps({
      url: 'https://ehall.fudan.edu.cn/',
      html: `<html><body>
        <a href="https://ehall.fudan.edu.cn/appShow?appId=5001">体测成绩查询</a>
        <a href="https://ehall.fudan.edu.cn/dorm/info">我的住宿信息</a>
        <a href="https://ehall.fudan.edu.cn/login">登录</a>
        <a href="https://example.com/out">外部链接</a>
      </body></html>`,
      apiResponses: [
        {
          url: 'https://ehall.fudan.edu.cn/jsonp/services',
          data: {
            datas: [
              { appId: '5001', name: '体测成绩查询', categoryName: '体育健康', departmentName: '体育教学部', description: '查询历年体质测试成绩' },
              { appId: '5002', serviceName: '本科生奖学金申请', typeName: '奖助勤贷', deptName: '学工部', serviceUrl: 'https://ehall.fudan.edu.cn/appShow?appId=5002' },
            ],
          },
        },
      ],
    });
    expect(apps).toHaveLength(3);
    expect(apps.find((a) => a.id === '5001')).toMatchObject({ name: '体测成绩查询', category: '体育健康', department: '体育教学部' });
    expect(filterEhallApps(apps, { keyword: '奖学金 学工' }).map((a) => a.name)).toEqual(['本科生奖学金申请']);
    expect(filterEhallApps(apps, { category: '体育' }).map((a) => a.name)).toEqual(['体测成绩查询']);
  });
});
