import { describe, expect, it, vi } from 'vitest';
import { FduError } from '../src/core/errors';
import { ImapMailClient, type ImapConfig, type ImapLike } from '../src/services/mail';

const CFG: ImapConfig = { host: 'imap.example.com', port: 993, user: 'u@example.com', password: 'secret' };

function rawEmail(from: string, subject: string, body: string, date = 'Mon, 01 Dec 2026 08:00:00 +0800'): Buffer {
  return Buffer.from(`From: ${from}\r\nTo: u@example.com\r\nSubject: ${subject}\r\nDate: ${date}\r\n\r\n${body}\r\n`);
}

function makeFakeImap(overrides: Partial<ImapLike> = {}): ImapLike {
  return {
    connect: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
    getMailboxLock: vi.fn(async () => ({ release: vi.fn() }) as unknown as Awaited<ReturnType<ImapLike['getMailboxLock']>>),
    search: vi.fn(async () => []),
    fetch: vi.fn(async function* () { /* empty */ }) as unknown as ImapLike['fetch'],
    fetchOne: vi.fn(async () => false as const),
    ...overrides,
  };
}

describe('学生邮箱 IMAP 客户端', () => {
  it('listSince 先拉信封筛选，再只对命中的前 limit 封拉前 64KB 原文，按最新在前返回', async () => {
    const fetchCalls: { seq: unknown; query: unknown }[] = [];
    const envelopes = [
      { uid: 101, envelope: { from: [{ name: '教务处', address: 'jwc@example.com' }], subject: '选课通知' } },
      { uid: 102, envelope: { from: [{ name: '图书馆', address: 'lib@example.com' }], subject: '还书提醒' } },
      { uid: 103, envelope: { from: [{ name: '教务处', address: 'jwc@example.com' }], subject: '考试安排' } },
      { uid: 104, envelope: { from: [{ name: '教务处', address: 'jwc@example.com' }], subject: '成绩发布' } },
    ];
    const sources: Record<number, Buffer> = {
      103: rawEmail('jwc@example.com', 'Exam Schedule', 'Exam room H2101'),
      104: rawEmail('jwc@example.com', 'Grades Posted', 'GPA updated'),
    };
    const fake = makeFakeImap({
      search: vi.fn(async () => [101, 102, 103, 104]),
      fetch: vi.fn(async function* (seq: unknown, query: Record<string, unknown>) {
        fetchCalls.push({ seq, query });
        if (query.envelope) {
          for (const e of envelopes) yield e;
        } else {
          for (const uid of seq as number[]) yield { uid, source: sources[uid] };
        }
      }) as unknown as ImapLike['fetch'],
    });
    const list = await new ImapMailClient(CFG, () => fake).listSince(new Date('2026-12-01'), { query: '教务处', limit: 2 });
    expect(list.map((m) => m.uid)).toEqual(['104', '103']);
    expect(list[0].text).toContain('GPA updated');
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0].query).toEqual({ uid: true, envelope: true });
    expect(fetchCalls[1]).toEqual({ seq: [104, 103], query: { uid: true, source: { start: 0, maxLength: 65_536 } } });
  });

  it('fetchByUid 直接按 UID 读取单封，不扫描整箱', async () => {
    const search = vi.fn(async () => [1, 2, 3]);
    const fetchOne = vi.fn(async (uid: string) => (uid === '205' ? { uid: 205, source: rawEmail('prof@example.com', 'Homework 3', 'Due Friday') } : false)) as unknown as ImapLike['fetchOne'];
    const client = new ImapMailClient(CFG, () => makeFakeImap({ search, fetchOne }));
    const hit = await client.fetchByUid('205');
    expect(hit).toMatchObject({ uid: '205', subject: 'Homework 3', text: expect.stringContaining('Due Friday') });
    expect(await client.fetchByUid('999')).toBeNull();
    expect(search).not.toHaveBeenCalled();
  });

  it('认证失败归类为 NEED_MAIL_SETUP，网络失败归类为 UPSTREAM', async () => {
    const authFail = new ImapMailClient(CFG, () => makeFakeImap({
      connect: vi.fn(async () => { throw Object.assign(new Error('Invalid credentials'), { authenticationFailed: true }); }),
    }));
    await expect(authFail.fetchByUid('1')).rejects.toMatchObject({ code: 'NEED_MAIL_SETUP' } satisfies Partial<FduError>);

    const netFail = new ImapMailClient(CFG, () => makeFakeImap({
      connect: vi.fn(async () => { throw new Error('ETIMEDOUT'); }),
    }));
    await expect(netFail.fetchByUid('1')).rejects.toMatchObject({ code: 'UPSTREAM' } satisfies Partial<FduError>);
  });
});
