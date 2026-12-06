import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { FduError } from '../core/errors';

export interface MailMessage {
  /** 邮箱内唯一 ID（INBOX 的 UID） */
  uid: string;
  messageId?: string;
  threadKey?: string;
  from: { name?: string; address: string };
  to: string[];
  subject: string;
  date: string;
  text: string;
}

export interface MailClient {
  fetchSince(since: Date, limit?: number): Promise<MailMessage[]>;
  listSince(since: Date, opts?: { limit?: number; query?: string; maxScan?: number }): Promise<MailMessage[]>;
  fetchByUid(uid: string): Promise<MailMessage | null>;
  ping(): Promise<boolean>;
}

export interface ImapConfig {
  /** 学生邮箱 @m.fudan.edu.cn 复旦官方客户端指南使用腾讯企业邮服务器，账号授权需实测 */
  host: string;
  port: number;
  user: string;
  /** 客户端专用密码（不是 UIS 密码） */
  password: string;
}

/** 供测试注入的最小 IMAP 客户端接口 */
export type ImapLike = Pick<ImapFlow, 'connect' | 'logout' | 'getMailboxLock' | 'search' | 'fetch' | 'fetchOne'>;

export const DEFAULT_FUDAN_STUDENT_IMAP = { host: 'imap.exmail.qq.com', port: 993 };

/** 列表模式只拉每封邮件前 64 KB（足够解析主题、发件人和正文摘要，不下载大附件） */
const SNIPPET_SOURCE_BYTES = 65_536;

async function parseSource(uid: number | string, source: Buffer): Promise<MailMessage> {
  const parsed = await simpleParser(source);
  const from = parsed.from?.value?.[0];
  const toList = Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : [];
  return {
    uid: String(uid),
    messageId: parsed.messageId,
    threadKey: (parsed.references && [parsed.references].flat()[0]) || parsed.messageId,
    from: { name: from?.name, address: from?.address ?? '' },
    to: toList.flatMap((t) => t.value.map((v) => v.address ?? '')),
    subject: parsed.subject ?? '(无主题)',
    date: (parsed.date ?? new Date()).toISOString(),
    text: (parsed.text ?? '').slice(0, 8000),
  };
}

function toMailError(error: unknown): FduError {
  if (error instanceof FduError) return error;
  const code = (error as { code?: string }).code;
  const auth = (error as { authenticationFailed?: boolean }).authenticationFailed;
  if (auth || code === 'AUTHENTICATIONFAILED') {
    return new FduError('NEED_MAIL_SETUP', '邮箱登录失败，请检查邮箱地址、客户端专用密码，并确认网页邮箱已开启 IMAP。', '运行 `fdu mail setup --user 学号@m.fudan.edu.cn` 重新配置。');
  }
  return new FduError('UPSTREAM', '连不上邮箱服务器，请检查服务器地址、端口和网络连接后重试。');
}

/** IMAP 只读客户端：只读取 INBOX，不标记已读、不删除、不移动。 */
export class ImapMailClient implements MailClient {
  constructor(
    private readonly config: ImapConfig,
    private readonly createClient?: (config: ImapConfig) => ImapLike,
  ) {}

  private connect(): ImapLike {
    if (this.createClient) return this.createClient(this.config);
    return new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: true,
      auth: { user: this.config.user, pass: this.config.password },
      logger: false,
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 60_000,
    });
  }

  private async withInbox<T>(fn: (client: ImapLike) => Promise<T>): Promise<T> {
    const client = this.connect();
    try {
      await client.connect();
      // readOnly：以 EXAMINE 打开，保证不改变邮件状态
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        return await fn(client);
      } finally {
        lock.release();
      }
    } catch (error) {
      throw toMailError(error);
    } finally {
      await client.logout().catch(() => undefined);
    }
  }

  async ping(): Promise<boolean> {
    const client = this.connect();
    try {
      await client.connect();
      return true;
    } catch {
      return false;
    } finally {
      await client.logout().catch(() => undefined);
    }
  }

  /**
   * 列表读取：先只拉轻量的信封（发件人、主题）做筛选和截断，再仅对命中的前 limit 封拉前 64 KB 解析摘要，
   * 避免下载无关邮件和大附件。返回按最新在前排序。
   */
  async listSince(since: Date, opts: { limit?: number; query?: string; maxScan?: number } = {}): Promise<MailMessage[]> {
    const limit = opts.limit ?? 30;
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const maxScan = opts.maxScan ?? 500;
    const q = opts.query?.trim().toLowerCase();
    return this.withInbox(async (client) => {
      const uids = (await client.search({ since }, { uid: true })) || [];
      const scanned = uids.slice(-Math.max(1, Math.floor(maxScan)));
      if (!scanned.length) return [];

      let pickedUids: number[];
      if (q) {
        const matched: number[] = [];
        for (let offset = 0; offset < scanned.length; offset += 200) {
          for await (const msg of client.fetch(scanned.slice(offset, offset + 200), { uid: true, envelope: true }, { uid: true })) {
            const from = msg.envelope?.from?.[0];
            const hay = `${from?.name ?? ''} ${from?.address ?? ''} ${msg.envelope?.subject ?? ''}`.toLowerCase();
            if (hay.includes(q)) matched.push(msg.uid);
          }
        }
        pickedUids = matched.reverse().slice(0, limit);
      } else {
        pickedUids = [...scanned].reverse().slice(0, limit);
      }
      if (!pickedUids.length) return [];

      const byUid = new Map<string, MailMessage>();
      for (let offset = 0; offset < pickedUids.length; offset += 100) {
        for await (const msg of client.fetch(pickedUids.slice(offset, offset + 100), { uid: true, source: { start: 0, maxLength: SNIPPET_SOURCE_BYTES } }, { uid: true })) {
          if (!msg.source) continue;
          byUid.set(String(msg.uid), await parseSource(msg.uid, msg.source));
        }
      }
      return pickedUids.map((id) => byUid.get(String(id))).filter((m): m is MailMessage => !!m);
    });
  }

  /** 按 UID 直接读单封邮件完整正文，不扫描整箱 */
  async fetchByUid(uid: string): Promise<MailMessage | null> {
    return this.withInbox(async (client) => {
      const msg = await client.fetchOne(uid, { uid: true, source: true }, { uid: true });
      if (!msg || !msg.source) return null;
      return parseSource(msg.uid, msg.source);
    });
  }

  async fetchSince(since: Date, limit?: number): Promise<MailMessage[]> {
    if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) return [];
    return this.withInbox(async (client) => {
      const out: MailMessage[] = [];
      const uids = (await client.search({ since }, { uid: true })) || [];
      // 同步默认读取全部命中邮件，避免截断后推进游标造成永久漏信。
      const recent = limit === undefined ? uids : uids.slice(-Math.max(0, Math.floor(limit)));
      if (recent.length === 0) return out;
      for (let offset = 0; offset < recent.length; offset += 100) {
        for await (const msg of client.fetch(recent.slice(offset, offset + 100), { uid: true, source: true }, { uid: true })) {
          if (!msg.source) continue;
          out.push(await parseSource(msg.uid, msg.source));
        }
      }
      return out;
    });
  }
}
