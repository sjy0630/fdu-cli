import { createInterface } from 'node:readline';
import { Session } from './core/session';
import { Store } from './core/store';
import { Cache } from './core/cache';
import { serveMcp } from './mcp';
import { autoLogin, findOp, OPS, type Ctx } from './ops';
import { camel, describeOp, exitCode, runOp, type Failure } from './run';
import { helpGroup, helpOp, helpOverview } from './help';
import { groupOf } from './groups';

declare const __FDU_VERSION__: string;
const VERSION = typeof __FDU_VERSION__ === 'string' ? __FDU_VERSION__ : '0.0.0-dev';

/** 常用命令的简写 */
const ALIASES: Record<string, string> = {
  login: 'auth.login', logout: 'auth.logout', status: 'auth.status', doctor: 'auth.doctor',
  todo: 'elearning.todo', today: 'overview.today', week: 'overview.week',
};
const GLOBAL = new Set(['compact', 'profile', 'browser', 'headed', 'cached']);
/** 已知的全局布尔开关：放在子命令前面（如 fdu --compact jw exams）时不能把后面的子命令当成参数值吃掉 */
const GLOBAL_BOOL = new Set(['compact', 'headed', 'cached', 'help', 'version']);

export interface ParsedArgs { positionals: string[]; flags: Record<string, string | true> }

/** --key value、--key=value、--flag；-- 之后都当位置参数 */
export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positionals.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (GLOBAL_BOOL.has(key)) {
        if (next === 'true' || next === 'false') { flags[key] = next; i++; } else flags[key] = true;
      } else if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; } else flags[key] = true;
    } else if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else positionals.push(a);
  }
  return { positionals, flags };
}

/** 位置参数 → 操作名：login / jw grades / jw.grades */
export function resolveOpName(positionals: string[]): { name?: string; rest: string[] } {
  const [a, b, ...rest] = positionals;
  if (!a) return { rest: [] };
  if (ALIASES[a]) return { name: ALIASES[a], rest: [b, ...rest].filter((x) => x !== undefined) };
  if (a.includes('.')) return { name: a, rest: [b, ...rest].filter((x) => x !== undefined) };
  return { name: b ? `${a}.${b}` : a, rest };
}

function prompt(question: string, opts: { hidden?: boolean } = {}): Promise<string> {
  if (opts.hidden && process.stdin.isTTY) return readHidden(question);
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: !!process.stdin.isTTY });
    rl.question(question, (answer) => { rl.close(); resolve(answer); });
  });
}

/**
 * 不回显地读一行（密码、导出的登录状态）。
 * 不用 readline：它开始等输入时会清掉当前行，把刚写出来的提示一起擦掉，看起来像卡住了。
 * 终端切到原始模式逐个字符读：回车结束，退格删一个字，Ctrl+C 退出；粘贴时终端加的转义序列（方向键、括号粘贴标记）忽略。
 */
export function readHidden(question: string, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WritableStream = process.stderr): Promise<string> {
  return new Promise((resolve) => {
    output.write(question);
    let value = '';
    const wasRaw = input.isRaw;
    input.setRawMode?.(true);
    input.setEncoding('utf8');
    input.resume();
    const finish = () => {
      input.removeListener('data', onData);
      input.setRawMode?.(wasRaw);
      input.pause();
      output.write('\n');
    };
    const onData = (chunk: string) => {
      for (const ch of chunk.replace(/\u001b\[[0-9;]*[A-Za-z~]/g, '')) {
        if (ch === '\r' || ch === '\n') { finish(); resolve(value); return; }
        if (ch === '\u0003') { finish(); process.exit(130); }
        if (ch === '\u0004') { if (!value) { finish(); resolve(value); return; } continue; }
        if (ch === '\u007f' || ch === '\b') { value = [...value].slice(0, -1).join(''); continue; }
        if (ch < ' ') continue;
        value += ch;
      }
    };
    input.on('data', onData);
  });
}

async function main(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgs(argv);
  const print = (v: unknown) => process.stdout.write(`${JSON.stringify(v, null, flags.compact ? 0 : 2)}\n`);
  if (flags.version) { process.stdout.write(`${VERSION}\n`); return 0; }
  const [first] = positionals;
  const text = (t: string) => { process.stdout.write(t); return 0; };
  if (!first) return text(helpOverview(VERSION));
  if (flags.help && first !== 'help' && !findOp(resolveOpName(positionals).name ?? '') && !groupOf(first)) return text(helpOverview(VERSION));
  // fdu help、fdu help jw、fdu help jw grades / jw.grades
  if (first === 'help') {
    const rest = positionals.slice(1);
    if (!rest.length) return text(helpOverview(VERSION));
    const target = rest.length > 1 || rest[0].includes('.') || ALIASES[rest[0]] ? resolveOpName(rest).name : undefined;
    const op = target ? findOp(target) : undefined;
    if (op) return text(helpOp(op));
    const g = helpGroup(rest[0]);
    if (g && rest.length === 1) return text(g);
    process.stdout.write(`没有这个命令：${rest.join(' ')}。运行 fdu help 查看全部命令。\n`);
    return 2;
  }
  const profile = typeof flags.profile === 'string' ? flags.profile : undefined;
  const browser = typeof flags.browser === 'string' ? flags.browser : undefined;
  const only = typeof flags.only === 'string' ? flags.only.split(/[,，\s]+/).filter(Boolean) : undefined;
  if (first === 'mcp') { await serveMcp({ profile, browser, only, readOnly: flags['read-only'] === true || flags['read-only'] === 'true' }); return -1; }
  if (first === 'services') {
    print({ ok: true, data: OPS.map((o) => ({ name: o.name, command: `fdu ${o.name.replace('.', ' ')}`, summary: o.summary, login: o.login, effect: o.effect, sensitive: !!o.sensitive })) });
    return 0;
  }
  if (first === 'describe') {
    const target = positionals[1] ? resolveOpName(positionals.slice(1)).name : undefined;
    const op = target ? findOp(target) : undefined;
    if (!op) { print({ ok: false, error: { code: 'NOT_FOUND', message: `没有这个操作：${positionals.slice(1).join(' ')}`, hint: '用 `fdu services` 查看全部操作。' } }); return 2; }
    print({ ok: true, data: describeOp(op) });
    return 0;
  }
  const { name, rest } = resolveOpName(positionals);
  const op = name ? findOp(name) : undefined;
  // 只写了服务名（fdu jw）：显示这个服务的命令
  if (!op && positionals.length === 1 && groupOf(first)) return text(helpGroup(first) ?? helpOverview(VERSION));
  if (!op) {
    print({ ok: false, error: { code: 'NOT_FOUND', message: `没有这个命令：${positionals.join(' ')}`, hint: '运行 `fdu help` 查看全部命令（给 AI 看的 JSON 列表：`fdu services`）。' } } satisfies Failure);
    return 2;
  }
  if (rest.length) {
    print({ ok: false, op: op.name, error: { code: 'BAD_ARGS', message: `多余的参数：${rest.join(' ')}`, hint: `参数要写成 --名字 值，用 \`fdu describe ${op.name}\` 查看。` } } satisfies Failure);
    return 2;
  }
  if (flags.help) return text(helpOp(op));
  const store = new Store(profile);
  const session = new Session(store, { browserPath: browser, headed: flags.headed === true });
  const input = Object.fromEntries(Object.entries(flags).filter(([k]) => !GLOBAL.has(k)).map(([k, v]) => [camel(k), v]));
  const ctx: Ctx = {
    store, session, cwd: process.cwd(), now: () => Date.now(),
    log: (m) => process.stderr.write(`${m}\n`),
    prompt: process.stdin.isTTY ? prompt : undefined,
    cache: new Cache(store),
    relogin: (e) => autoLogin(ctx, e),
  };
  try {
    const result = await runOp(op, ctx, input, { cachedOnly: flags.cached === true });
    print(result);
    return exitCode(result);
  } finally {
    await session.close();
  }
}

// 被测试 import 时不运行
const invokedDirectly = process.argv[1] && /(?:^|[\\/])(cli\.(?:ts|js)|fdu)$/.test(process.argv[1]);
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => { if (code >= 0) process.exitCode = code; }, (e) => {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'INTERNAL', message: String((e as Error)?.message ?? e) } })}\n`);
    process.exitCode = 1;
  });
}

export { main };
