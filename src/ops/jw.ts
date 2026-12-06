import { z } from 'zod';
import { FduError } from '../core/errors';
import { readProgramCompletion, readSelectedCourses } from '../services/academic';
import { shanghaiDay, weekInfo } from '../services/calendar';
import { readGpaRank, readGrades, readStudentId } from '../services/grades';
import { readExams, readLessons, readSemesters, readSyllabus, readTimetable } from '../services/jw';
import { flag, int, op, pool, shanghaiDate, type Op } from './shared';

export const JW_OPS: Op[] = [
  op({
    name: 'jw.semesters', summary: '教务系统里的学期列表（id、名称）和当前学期。', login: 'uis', effect: 'read', params: {},
    async run(ctx) { return readSemesters(ctx.session.reader('jwfw')); },
  }),
  op({
    name: 'jw.week', summary: '某天是第几教学周、星期几、是否放假（按学校校历；校历没覆盖到的学期按教务系统的学期开始日期推算）。', login: 'none', effect: 'read', cache: false,
    params: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('日期 YYYY-MM-DD，默认今天') },
    async run(ctx, a) {
      const day = a.date ?? shanghaiDay(ctx.now());
      let info = weekInfo(day);
      // 内置校历没有这个学期：登录了就用教务系统的学期开始日期推算
      if (info.source === 'none' && ctx.session.hasState()) {
        try {
          const { semesters, currentId } = await readSemesters(ctx.session.reader('jwfw'));
          info = weekInfo(day, semesters.find((x) => x.id === currentId));
        } catch { /* 推算不了就按寒暑假处理 */ }
      }
      return info;
    },
  }),
  op({
    name: 'jw.timetable', summary: '课表：每门课的上课时间（星期、节次、起止时间）、地点、教学周、教师。', login: 'uis', effect: 'read',
    params: { semester: z.string().optional().describe('学期 id 或名称关键词，默认当前学期'), postgraduate: flag('研究生课表（读研究生选课系统）') },
    examples: ['fdu jw timetable', 'fdu jw timetable --semester 2026-2027学年1学期'],
    async run(ctx, a) { return readTimetable(ctx.session.reader('jwfw'), { semester: a.semester, postgraduate: a.postgraduate }); },
  }),
  op({
    name: 'jw.exams', summary: '考试安排（课程、时间、考场），按时间排序。', login: 'uis', effect: 'read',
    params: { all: flag('也列出一个月以前考完的') },
    async run(ctx, a) {
      return (await readExams(ctx.session.reader('jwfw'), { all: a.all, now: ctx.now() })).map((e) => ({ ...e, startsAtShanghai: shanghaiDate(e.startsAt) }));
    },
  }),
  op({
    name: 'jw.grades', summary: '已出的成绩（按学期）和按学分加权的绩点（P/NP 不计）。', login: 'uis', effect: 'read', sensitive: true,
    params: { semester: z.string().optional().describe('只看某个学期（id 或名称关键词）') },
    async run(ctx, a) {
      const { studentId: _id, ...r } = await readGrades(ctx.session.reader('jwfw'));
      if (!a.semester) return r;
      const semesters = r.semesters.filter((s) => s.id === a.semester || s.name.includes(a.semester!));
      return { ...r, semesters };
    },
  }),
  op({
    name: 'jw.gpa', summary: '教务系统里的绩点和本年级本院系排名（只返回你自己的一行和总人数）。', login: 'uis', effect: 'read', sensitive: true,
    params: { studentNumber: z.string().regex(/^\d{8,14}$/).optional().describe('学号，用来在排名表里找到你；不传时尝试从 eLearning 读取') },
    async run(ctx, a) {
      const reader = ctx.session.reader('jwfw');
      const { studentId } = await readStudentId(reader);
      let number = a.studentNumber;
      if (!number) {
        const profile = await ctx.session.raw('https://elearning.fudan.edu.cn/api/v1/users/self/profile', { headers: { Accept: 'application/json' } }).catch(() => undefined);
        try { const p = JSON.parse(profile?.text ?? '{}') as { login_id?: string }; if (/^\d{8,14}$/.test(p.login_id ?? '')) number = p.login_id; } catch { /* 读不到就只返回总人数 */ }
      }
      const rank = await readGpaRank(reader, studentId, number);
      if (!rank) throw new FduError('NOT_FOUND', '教务系统里没有找到绩点排名（可能还没开放）。');
      return { ...rank, note: rank.ranking === undefined ? '没有在排名表里找到你，请用 --student-number 传学号。' : undefined };
    },
  }),
  op({
    name: 'jw.program', summary: '培养方案完成情况：各类别要求学分、已获学分、还差多少。', login: 'uis', effect: 'read', sensitive: true, params: {},
    async run(ctx) {
      const reader = ctx.session.reader('jwfw');
      const { studentId } = await readStudentId(reader);
      return readProgramCompletion(reader, studentId);
    },
  }),
  op({
    name: 'jw.lessons', summary: '全校开课查询：按课程名搜某学期开的课（教学班代码、学分、任课老师、上课时间地点、限选和已选人数、考试方式），选课时用。',
    login: 'uis', effect: 'read',
    params: {
      keyword: z.string().min(1).describe('课程名（包含即可），如「数据结构」'),
      semester: z.string().optional().describe('学期 id 或名称关键词，默认当前学期'),
      page: int('第几页，默认 1', 1, 500),
      size: int('每页几条，默认 20', 1, 100),
      syllabus: flag('同时读每个教学班的教学大纲（最多前 5 个，较慢）'),
    },
    examples: ['fdu jw lessons --keyword 数据结构', 'fdu jw lessons --keyword 线性代数 --semester 2026-2027学年2学期', 'fdu jw lessons --keyword 数据结构 --syllabus'],
    async run(ctx, a) {
      const reader = ctx.session.reader('jwfw');
      const r = await readLessons(reader, { keyword: a.keyword, semester: a.semester, page: a.page, size: a.size });
      if (!a.syllabus) return r;
      // 前 5 个教学班的大纲，3 个一起读
      const lessons = await pool([...r.lessons.entries()], 3, async ([i, l]) => (i >= 5 || !l.id
        ? l
        : { ...l, syllabus: await readSyllabus(reader, l.id, 8000).catch((e) => ({ error: (e as Error).message })) }));
      return { ...r, lessons };
    },
  }),
  op({
    name: 'jw.syllabus', summary: '某个教学班的教学大纲：课程信息、简介、教学目标、每周内容安排、考核方式和权重、教材、教学团队。教学班 id 来自 fdu jw lessons。', login: 'uis', effect: 'read',
    params: { lesson: z.string().regex(/^\d+$/).describe('教学班 id（fdu jw lessons 结果里的 id）'), maxChars: int('最多返回多少字，默认 30000', 1000, 200_000) },
    examples: ['fdu jw syllabus --lesson 1037803'],
    async run(ctx, a) { return readSyllabus(ctx.session.reader('jwfw'), a.lesson, a.maxChars); },
  }),
  op({
    name: 'jw.selected', summary: '选课结果：某学期已选上的课、学分和上课时间。', login: 'uis', effect: 'read',
    params: { which: z.string().optional().describe('current 当前学期（默认）、next 下学期，或学期名关键词') },
    async run(ctx, a) { return readSelectedCourses(ctx.session.reader('jwfw'), a.which ?? 'current'); },
  }),
];
