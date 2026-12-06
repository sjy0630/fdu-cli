import { mkdirSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { sessionAuth } from '../core/auth';
import { FduError } from '../core/errors';
import { CanvasClient, isAssignmentDone, type CanvasCourse } from '../services/elearning';
import { DAY, flag, int, op, outPath, pool, safeTarget, shanghaiDate, type Ctx, type Op } from './shared';

export const elearning = (ctx: Ctx) => new CanvasClient(sessionAuth(ctx.session));

/** 课程：id，或课程名 / 课程代码里的关键词 */
export async function resolveCourses(ctx: Ctx, query?: string): Promise<CanvasCourse[]> {
  const courses = await elearning(ctx).listCourses();
  if (!query) return courses;
  const q = query.trim().toLowerCase();
  const hit = courses.filter((c) => c.id === q || c.name.toLowerCase().includes(q) || c.courseCode.toLowerCase().includes(q));
  if (!hit.length) throw new FduError('NOT_FOUND', `没有找到课程「${query}」。`, '用 `fdu elearning courses` 查看课程列表，可以传课程 id 或名称关键词。');
  return hit;
}

export async function assignmentsOf(ctx: Ctx, courses: CanvasCourse[]) {
  const client = elearning(ctx);
  const lists = await pool(courses, 4, async (c) => (await client.listAssignments(c.id).catch((e) => {
    if ((e as { status?: number }).status === 403) return [];
    throw e;
  })).map((a) => ({ ...a, course: c.name, done: isAssignmentDone(a), dueAtShanghai: shanghaiDate(a.dueAt) })));
  return lists.flat().sort((a, b) => (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9'));
}

export const ELEARNING_OPS: Op[] = [
  op({
    name: 'elearning.courses', summary: '本学期的 eLearning 课程（id、名称、课程代码、教师）。', login: 'uis', effect: 'read', params: {},
    async run(ctx) { return elearning(ctx).listCourses(); },
  }),
  op({
    name: 'elearning.assignments', summary: '作业列表：截止时间（含上海时间）、是否已提交、得分/满分和教师评语。不传课程时列出全部课程。', login: 'uis', effect: 'read',
    params: { course: z.string().optional().describe('课程 id 或名称关键词'), pending: flag('只看还没交的') },
    examples: ['fdu elearning assignments --course 数据结构', 'fdu elearning assignments --pending'],
    async run(ctx, a) {
      const list = await assignmentsOf(ctx, await resolveCourses(ctx, a.course));
      return a.pending ? list.filter((x) => !x.done) : list;
    },
  }),
  op({
    name: 'elearning.quizzes', summary: '课程测验 / 小测列表（标题、截止时间、题数、限时、满分）。不传课程时列出全部课程。', login: 'uis', effect: 'read',
    params: { course: z.string().optional().describe('课程 id 或名称关键词') },
    examples: ['fdu elearning quizzes', 'fdu elearning quizzes --course 数据结构'],
    async run(ctx, a) {
      const client = elearning(ctx);
      const courses = await resolveCourses(ctx, a.course);
      const lists = await pool(courses, 4, async (c) => (await client.listQuizzes(c.id))
        .map((q) => ({ ...q, course: c.name, dueAtShanghai: shanghaiDate(q.dueAt) })));
      return lists.flat().sort((x, y) => (x.dueAt ?? '9').localeCompare(y.dueAt ?? '9'));
    },
  }),
  op({
    name: 'elearning.discussions', summary: '课程讨论区主题（标题、发帖时间、截止时间、回复数、内容摘要）。不传课程时列出全部课程。', login: 'uis', effect: 'read',
    params: { course: z.string().optional().describe('课程 id 或名称关键词'), limit: int('最多返回几条，默认 30', 1, 200) },
    examples: ['fdu elearning discussions --course 数据结构'],
    async run(ctx, a) {
      const client = elearning(ctx);
      const courses = await resolveCourses(ctx, a.course);
      const lists = await pool(courses, 4, async (c) => (await client.listDiscussions(c.id))
        .map((d) => ({ ...d, course: c.name, postedAtShanghai: shanghaiDate(d.postedAt), dueAtShanghai: shanghaiDate(d.dueAt) })));
      return lists.flat()
        .sort((x, y) => (y.postedAt ?? '').localeCompare(x.postedAt ?? ''))
        .slice(0, a.limit ?? 30);
    },
  }),
  op({
    name: 'elearning.todo', summary: '接下来几天要交、还没交的作业（跨全部课程，按截止时间排序），以及已经过了截止时间还没交的。', login: 'uis', effect: 'read',
    params: { days: int('往后看几天，默认 14', 1, 120) },
    async run(ctx, a) {
      const now = ctx.now();
      const until = now + (a.days ?? 14) * DAY;
      const list = (await assignmentsOf(ctx, await resolveCourses(ctx))).filter((x) => !x.done && x.dueAt);
      return {
        upcoming: list.filter((x) => Date.parse(x.dueAt!) >= now && Date.parse(x.dueAt!) <= until),
        overdue: list.filter((x) => Date.parse(x.dueAt!) < now && Date.parse(x.dueAt!) > now - 14 * DAY),
      };
    },
  }),
  op({
    name: 'elearning.announcements', summary: '课程公告（默认最近 14 天）。', login: 'uis', effect: 'read',
    params: { course: z.string().optional().describe('课程 id 或名称关键词'), days: int('最近几天，默认 14', 1, 365) },
    async run(ctx, a) {
      const courses = await resolveCourses(ctx, a.course);
      const since = new Date(ctx.now() - (a.days ?? 14) * DAY).toISOString();
      const names = new Map(courses.map((c) => [c.id, c.name]));
      const list = await elearning(ctx).listAnnouncements(courses.map((c) => c.id), since);
      return list.map((x) => ({ ...x, course: names.get(x.courseId), postedAtShanghai: shanghaiDate(x.postedAt) }));
    },
  }),
  op({
    name: 'elearning.files', summary: '某门课的课件和文件（id、文件名、大小、所在文件夹）。', login: 'uis', effect: 'read',
    params: { course: z.string().describe('课程 id 或名称关键词'), search: z.string().optional().describe('文件名关键词') },
    examples: ['fdu elearning files --course 线性代数 --search 第5讲'],
    async run(ctx, a) {
      const [course] = await resolveCourses(ctx, a.course);
      return { course: course.name, files: await elearning(ctx).listFiles(course.id, a.search) };
    },
  }),
  op({
    name: 'elearning.download', summary: '下载一个课程文件到本机（默认当前目录；同名文件不覆盖，自动加序号；单个最大 200 MB）。', login: 'uis', effect: 'local-write',
    params: { file: z.string().describe('文件 id（来自 elearning files）'), out: z.string().optional().describe('保存到哪个文件夹，默认当前目录') },
    async run(ctx, a) {
      const f = await elearning(ctx).downloadFile(a.file);
      const dir = outPath(ctx, a.out, '.');
      mkdirSync(dir, { recursive: true });
      const target = safeTarget(dir, f.name);
      writeFileSync(target, f.data, { flag: 'wx' });
      return { path: target, bytes: f.data.byteLength, contentType: f.contentType };
    },
  }),
];
