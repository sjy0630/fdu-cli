import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { z } from 'zod';
import { FduError } from '../core/errors';
import { buildIcs, type IcsEvent } from '../services/ics';
import { readExams, readTimetable } from '../services/jw';
import { allSessions, overview, todayRange, weekRange, type OverviewDeps } from '../services/overview';
import { assignmentsOf, resolveCourses } from './elearning';
import { flag, op, outPath, safeTarget, type Ctx, type Op } from './shared';

/** 汇总和导出日历用的三类数据 */
function overviewDeps(ctx: Ctx): OverviewDeps {
  const reader = ctx.session.reader('jwfw');
  return {
    timetable: () => readTimetable(reader),
    exams: () => readExams(reader, { now: ctx.now() }),
    assignments: async () => (await assignmentsOf(ctx, await resolveCourses(ctx))).map((x) => ({ name: x.name, course: x.course, dueAt: x.dueAt, done: x.done, htmlUrl: x.htmlUrl })),
  };
}

export const OVERVIEW_OPS: Op[] = [
  op({
    name: 'overview.today', summary: '今天的概况：今天的课（按教学周和放假安排筛好）、3 天内要交还没交的作业、7 天内的考试、过了截止还没交的作业。某一类读不到时其他照常返回，读不到的写在 errors 里。',
    login: 'uis', effect: 'read', params: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('日期 YYYY-MM-DD，默认今天') },
    examples: ['fdu today', 'fdu today --date 2026-11-09'],
    async run(ctx, a) {
      const r = todayRange(ctx.now(), a.date);
      return overview(overviewDeps(ctx), { ...r, now: ctx.now() });
    },
  }),
  op({
    name: 'overview.week', summary: '这一周（按校历从周日到周六）每天的课、本周要交的作业、本周的考试，以及第几教学周。',
    login: 'uis', effect: 'read', params: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('这一周里的任意一天，默认今天') },
    examples: ['fdu week', 'fdu week --date 2026-11-16'],
    async run(ctx, a) {
      const r = weekRange(ctx.now(), a.date);
      return overview(overviewDeps(ctx), { ...r, now: ctx.now() });
    },
  }),
  op({
    name: 'calendar.export', summary: '把课表、考试和作业截止时间导出成日历文件（.ics），可以导入苹果日历、Outlook、Google 日历。重复导入同一学期会更新已有日程，不会重复添加。',
    login: 'uis', effect: 'local-write', cache: false, mcpOmit: ['overwrite'],
    params: {
      out: z.string().optional().describe('保存到哪里，默认当前目录的 fudan.ics'),
      include: z.string().regex(/^(timetable|exams|assignments)(,(timetable|exams|assignments))*$/).optional().describe('导出哪些，逗号分隔：timetable,exams,assignments（默认全部）'),
      overwrite: flag('文件已存在时覆盖（默认另存为新文件名）'),
      alarms: flag('考试和作业截止前一天提醒（默认开）'),
    },
    examples: ['fdu calendar export', 'fdu calendar export --include timetable,exams --out ~/Desktop/fudan.ics'],
    async run(ctx, a) {
      const include = new Set((a.include ?? 'timetable,exams,assignments').split(','));
      const alarms = a.alarms ?? true;
      const deps = overviewDeps(ctx);
      const events: IcsEvent[] = [];
      const errors: Record<string, string> = {};
      const counts = { classes: 0, exams: 0, deadlines: 0 };
      let skipped: { date: string; course: string; reason: string }[] = [];
      let semester: string | undefined;
      let firstError: unknown;
      const attempt = async (name: string, f: () => Promise<void>) => {
        try { await f(); } catch (e) { firstError ??= e; errors[name] = (e as Error).message; }
      };
      if (include.has('timetable')) await attempt('timetable', async () => {
        const table = await deps.timetable();
        semester = table.semester?.name;
        const all = allSessions(table);
        if (!all.week0Sunday) throw new FduError('NOT_FOUND', '不知道这个学期从哪天开始，没法排出上课日期。');
        skipped = all.skipped;
        for (const s of all.sessions) {
          events.push({ key: `class|${s.course}|${s.date}|${s.start}`, summary: s.course, startsAt: s.startsAt, endsAt: s.endsAt, location: s.location, description: [`第 ${s.week} 周 · 第 ${s.periods} 节`, s.teachers.join('、')].filter(Boolean).join('\n'), categories: ['课程'] });
        }
        counts.classes = all.sessions.length;
      });
      if (include.has('exams')) await attempt('exams', async () => {
        for (const e of await deps.exams()) {
          events.push({ key: `exam|${e.course}|${e.startsAt}`, summary: `考试：${e.course}`, startsAt: e.startsAt, endsAt: e.endsAt ?? new Date(Date.parse(e.startsAt) + 2 * 3_600_000).toISOString(), location: e.location, description: e.timeText, alarmMinutes: alarms ? 24 * 60 : undefined, categories: ['考试'] });
          counts.exams++;
        }
      });
      if (include.has('assignments')) await attempt('assignments', async () => {
        for (const x of await deps.assignments()) {
          if (x.done || !x.dueAt || Date.parse(x.dueAt) < ctx.now()) continue;
          // 截止时间前 30 分钟的一小段，日历里看得见；提醒放在前一天
          events.push({ key: `due|${x.course}|${x.name}`, summary: `截止：${x.name}${x.course ? `（${x.course}）` : ''}`, startsAt: new Date(Date.parse(x.dueAt) - 30 * 60_000).toISOString(), endsAt: x.dueAt, url: x.htmlUrl, alarmMinutes: alarms ? 24 * 60 : undefined, categories: ['作业'] });
          counts.deadlines++;
        }
      });
      if (!events.length && firstError) throw firstError;
      const target = outPath(ctx, a.out, 'fudan.ics');
      mkdirSync(dirname(target), { recursive: true });
      const path = a.overwrite && !ctx.mcp ? target : safeTarget(dirname(target), basename(target));
      writeFileSync(path, buildIcs(events, { name: semester ? `复旦课表 ${semester}` : '复旦课表', now: ctx.now() }), { mode: 0o644 });
      return { path, events: counts, skippedHolidays: skipped, ...(Object.keys(errors).length ? { errors } : {}) };
    },
  }),
];
