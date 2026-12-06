import { existsSync, mkdirSync } from 'node:fs';
import { z } from 'zod';
import { ensureWebvpn } from '../core/auth';
import { FduError } from '../core/errors';
import { transientError, type PageAction, type PageSnapshot } from '../core/session';
import { EHALL_HOME, readEhallDetail, readEhallTasks, searchEhallApps } from '../services/ehall';
import { DANGEROUS_CLICK, extractPage, isAllowedCampusUrl, resolveCampusUrl } from '../services/page-read';
import { toWebvpnUrl } from '../services/webvpn';
import { flag, int, op, outPath, safeTarget, type Ctx, type Op } from './shared';

/** 先按指定方式打开；未显式走 WebVPN 但遇到内网超时/连不上时，自动改走 WebVPN 重试一次 */
async function openWithAutoWebvpn(
  ctx: Ctx,
  targetUrl: string,
  viaWebvpn: boolean,
  inspectOpts: Parameters<Ctx['session']['inspectPage']>[1],
): Promise<PageSnapshot> {
  if (viaWebvpn) {
    await ensureWebvpn(ctx.session);
    return ctx.session.inspectPage(targetUrl, inspectOpts);
  }
  try {
    return await ctx.session.inspectPage(targetUrl, inspectOpts);
  } catch (e) {
    if (!transientError(e)) throw e;
    ctx.log('直连超时或连不上（可能是仅限校内网的服务），自动改走 WebVPN 重试……');
    await ensureWebvpn(ctx.session);
    return ctx.session.inspectPage(toWebvpnUrl(targetUrl), inspectOpts);
  }
}

const StepSchema: z.ZodType<PageAction> = z.discriminatedUnion('action', [
  z.object({ action: z.literal('click'), text: z.string().min(1).max(80) }),
  z.object({ action: z.literal('fill'), label: z.string().min(1).max(80), value: z.string().max(4000) }),
  z.object({ action: z.literal('select'), label: z.string().min(1).max(80), value: z.string().min(1).max(200) }),
  z.object({ action: z.literal('download'), text: z.string().min(1).max(80), out: z.string().max(260).optional() }),
  z.object({ action: z.literal('upload'), label: z.string().min(1).max(80).optional(), file: z.string().min(1).max(400) }),
  z.object({ action: z.literal('wait'), seconds: z.number().min(0.5).max(10).optional() }),
]);

export function parseSteps(raw?: string): PageAction[] {
  if (!raw?.trim()) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    throw new FduError('BAD_ARGS', '--steps 必须是合法的 JSON 数组。', '示例：--steps \'[{"action":"click","text":"我的申请"}]\'');
  }
  const checked = z.array(StepSchema).max(20).safeParse(parsed);
  if (!checked.success) {
    throw new FduError('BAD_ARGS', `交互步骤格式不对：${checked.error.issues[0]?.message ?? '请检查字段'}`, '每步支持 click / fill / select / download / upload / wait。');
  }
  return checked.data;
}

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
    name: 'ehall.tasks',
    summary: '复旦网上办事服务大厅（ehall）个人中心的待办事项、审批进度与消息通知（只读）。',
    login: 'uis', effect: 'read', sensitive: true, params: {},
    examples: ['fdu ehall tasks'],
    async run(ctx) {
      return readEhallTasks(ctx.session.reader('jwfw'));
    },
  }),
  op({
    name: 'ehall.read',
    summary: '通用只读页面读取：用复旦账号会话在无界面浏览器里打开任意复旦校内页面（*.fudan.edu.cn，直连不通时自动切 WebVPN），可选用 --click 切换 Tab / 翻页，提取标题、正文、表格、可交互控件（controls）、站内链接以及脱敏后的 JSON 数据。只读，禁止点击提交/删除/支付类按钮。',
    login: 'uis', effect: 'read', sensitive: true,
    params: {
      url: z.string().url().describe('要读取的复旦校内页面地址（如 ehall.apps 返回的链接）'),
      click: z.string().optional().describe('打开后依次点击的只读 Tab 或导航文字（多个用逗号分开），如「我的申请」；禁止点提交/确认/删除/支付类按钮'),
      webvpn: flag('强制经 WebVPN 访问（访问 10.x.x.x 校园内网地址时使用）'),
      wait: int('等页面异步数据加载几秒，默认 3', 1, 15),
      maxChars: int('正文最多返回多少字，默认 20000', 1000, 100_000),
    },
    examples: ['fdu ehall read --url https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp --click "我的申请"', 'fdu ehall read --url http://10.64.130.6/day.asp?b=H2 --webvpn'],
    async run(ctx, a) {
      const { targetUrl, viaWebvpn } = resolveCampusUrl(a.url, { webvpn: a.webvpn });
      const clicks = (a.click ?? '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      const dangerous = clicks.find((c) => DANGEROUS_CLICK.test(c));
      if (dangerous) {
        throw new FduError('BAD_ARGS', `ehall.read 只允许只读导航，不允许点击「${dangerous}」。`, '需要执行填写或提交等写入操作时，先向用户确认，再使用 `fdu ehall act`。');
      }
      const snap = await openWithAutoWebvpn(ctx, targetUrl, viaWebvpn, {
        waitMs: (a.wait ?? 3) * 1000,
        timeoutMs: 30_000,
        platform: 'jwfw',
        steps: clicks.map((text) => ({ action: 'click', text })),
      });
      if (!isAllowedCampusUrl(snap.url)) {
        throw new FduError('BAD_ARGS', '这个链接跳转到了复旦以外的网站，已停止读取。');
      }
      return { ...extractPage(snap, { maxChars: a.maxChars ?? 20_000 }), ...(snap.executed ? { executed: snap.executed } : {}) };
    },
  }),
  op({
    name: 'ehall.act',
    summary: '在复旦校内页面（*.fudan.edu.cn）执行真实交互或写入操作（点击、填写表单、选择下拉项、下载证明文件、上传附件）：支持直接执行，也支持 --handoff 打开可见浏览器预填后交由用户人工核对提交。AI 调用前必须先向用户说明目标页面和每一步操作，获得明确许可后再调用。',
    login: 'uis', effect: 'remote-write', sensitive: true, cache: false,
    params: {
      url: z.string().url().describe('复旦校内页面地址（仅允许 *.fudan.edu.cn，或加 --webvpn 访问 10.x.x.x）'),
      steps: z.preprocess((v) => (typeof v === 'string' || v === undefined ? v : JSON.stringify(v)), z.string().optional())
        .describe('JSON 数组格式的交互步骤：支持 click / fill / select / download / upload / wait'),
      out: z.string().optional().describe('download 步骤默认保存到哪个目录（默认当前目录，不覆盖已有文件）'),
      handoff: flag('打开可见浏览器执行上述步骤后停住，留给你核对并手动点最终提交（关掉窗口后结束）'),
      confirm: flag('命令行里确认执行写入交互（不加 --handoff 时需要；MCP 调用前由 AI 先征得用户许可）'),
      webvpn: flag('强制经 WebVPN 访问（访问 10.x.x.x 校园内网地址时使用）'),
      wait: int('执行完步骤后等页面更新几秒，默认 2', 1, 15),
      maxChars: int('正文最多返回多少字，默认 20000', 1000, 100_000),
    },
    examples: [
      'fdu ehall act --url https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp --steps \'[{"action":"click","text":"我的申请"},{"action":"download","text":"申请表打印"}]\' --confirm',
      'fdu ehall act --url https://workflow1.fudan.edu.cn/v2/site/appGroup?id=5 --handoff',
    ],
    async run(ctx, a) {
      const { targetUrl, viaWebvpn } = resolveCampusUrl(a.url, { webvpn: a.webvpn });
      const steps = parseSteps(a.steps);
      if (!a.handoff && !steps.length) {
        throw new FduError('BAD_ARGS', '没有提供 --steps，也没有加 --handoff。', '传 --steps 执行交互步骤，或加 --handoff 打开可见浏览器人工操作。');
      }
      for (const s of steps) {
        if (s.action === 'upload') {
          const p = outPath(ctx, s.file, '');
          if (!existsSync(p)) throw new FduError('NOT_FOUND', `要上传的文件不存在：${p}`);
        }
      }
      if (!ctx.mcp && !a.handoff && !a.confirm) {
        if (!ctx.prompt) {
          throw new FduError('PERMISSION', '执行学校系统写入交互前需要明确确认。', '确认步骤无误后加上 --confirm，或加 --handoff 在可见浏览器里人工核对后提交。');
        }
        ctx.log(`即将访问：${targetUrl}`);
        ctx.log(`计划执行步骤：\n${steps.map((s, i) => `  ${i + 1}. ${JSON.stringify(s)}`).join('\n')}`);
        const ans = (await ctx.prompt('确认执行以上交互操作？输入 y 确认，其他取消：')).trim().toLowerCase();
        if (ans !== 'y' && ans !== 'yes') throw new FduError('PERMISSION', '已取消操作。');
      }
      const snap = await openWithAutoWebvpn(ctx, targetUrl, viaWebvpn, {
        waitMs: (a.wait ?? 2) * 1000,
        timeoutMs: 30_000,
        platform: 'jwfw',
        steps,
        handoff: a.handoff,
        onHandoff: ctx.log,
        resolveDownload: (suggestedFilename, stepOut) => {
          const dir = outPath(ctx, stepOut ?? a.out, '.');
          mkdirSync(dir, { recursive: true });
          return safeTarget(dir, suggestedFilename);
        },
        resolveUpload: (file) => outPath(ctx, file, ''),
      });
      if (!isAllowedCampusUrl(snap.url)) {
        throw new FduError('BAD_ARGS', '页面跳转到了复旦以外的网站，已停止。');
      }
      return {
        ...extractPage(snap, { maxChars: a.maxChars ?? 20_000 }),
        executed: snap.executed ?? [],
        ...(snap.downloads?.length ? { downloads: snap.downloads } : {}),
        handoff: Boolean(a.handoff),
      };
    },
  }),
];
