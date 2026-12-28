#!/usr/bin/env node

// src/cli.ts
import { createInterface } from "node:readline";

// src/core/session.ts
import { chromium, request } from "playwright-core";

// src/core/fudan-auth.ts
var NeedLoginError = class extends Error {
  constructor(platform, message = "\u590D\u65E6\u8D26\u53F7\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u9700\u8981\u91CD\u65B0\u767B\u5F55", page) {
    super(message);
    this.platform = platform;
    this.page = page;
    this.name = "NeedLoginError";
  }
  platform;
  page;
};
var PLATFORM_URLS = {
  elearning: { base: "https://elearning.fudan.edu.cn", entry: "https://elearning.fudan.edu.cn/" },
  icourse: { base: "https://icourse.fudan.edu.cn", entry: "https://icourse.fudan.edu.cn/" },
  jwfw: { base: "https://fdjwgl.fudan.edu.cn", entry: "https://fdjwgl.fudan.edu.cn/" }
};
var UIS_HOSTS = ["id.fudan.edu.cn", "uis.fudan.edu.cn"];
async function isPermissionDenied(res) {
  if (res.status !== 401) return false;
  try {
    const body3 = await res.clone().json();
    if (body3?.status === "unauthorized") return true;
    if (body3?.status === "unauthenticated") return false;
    return (body3?.errors ?? []).some((e) => typeof e?.message === "string" && /not authorized to perform/i.test(e.message));
  } catch {
    return false;
  }
}
function isUisLoginUrl(url) {
  try {
    return UIS_HOSTS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

// src/core/errors.ts
var FduError = class extends Error {
  constructor(code, message, hint, relogin) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.relogin = relogin;
    this.name = "FduError";
  }
  code;
  hint;
  relogin;
};
function redact(s) {
  return s.replace(/([\w-]*(?:token|csrf|session|cookie|ticket|auth|key|sid)[\w-]*)=([^;\s"',&]+)/gi, "$1=***").replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?\b/g, "***").replace(/[A-Za-z0-9%+_-]{32,}={0,2}/g, "***");
}
var PARSE_HINT = "\u8FD9\u4E0D\u662F\u7F51\u7EDC\u95EE\u9898\u3002\u8BF7\u5230 https://github.com/sjy0630/fdu-cli/issues \u53CD\u9988\uFF08\u9644\u4E0A\u8FD9\u6761\u4FE1\u606F\uFF09\uFF1B\u6709\u8D26\u53F7\u7684\u8BDD\u53EF\u4EE5\u8FD0\u884C `fdu dev capture --url <\u9875\u9762>` \u5F55\u4E0B\u63A5\u53E3\u7ED3\u6784\u4E00\u8D77\u53D1\u6765\u3002";
function toFduError(e) {
  if (e instanceof FduError) return e;
  if (e instanceof NeedLoginError) {
    return e.page ? new FduError("NEED_LOGIN", "\u9700\u8981\u767B\u5F55\u590D\u65E6\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\uFF0C\u6216\u8005\u8FD9\u4E2A\u9875\u9762\u8981\u6C42\u4E8C\u6B21\u9A8C\u8BC1\uFF08\u5982\u5FAE\u4FE1\u626B\u7801\uFF09\u3002", `\u8FD0\u884C \`fdu login --url ${e.page.url}\`\uFF0C\u5728\u6253\u5F00\u7684\u6D4F\u89C8\u5668\u91CC\u6309\u63D0\u793A\u5B8C\u6210\uFF0C\u7A97\u53E3\u4F1A\u81EA\u52A8\u5173\u95ED\u3002`) : new FduError("NEED_LOGIN", "\u590D\u65E6\u8D26\u53F7\u6CA1\u6709\u767B\u5F55\u6216\u767B\u5F55\u5DF2\u8FC7\u671F\u3002", "\u8FD0\u884C `fdu login`\uFF0C\u5728\u5F39\u51FA\u7684\u6D4F\u89C8\u5668\u91CC\u767B\u5F55\u590D\u65E6\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\u3002");
  }
  const err = e;
  const message = redact(String(err?.message ?? e).replace(/\u001b\[[0-9;]*m/g, "").split(/\nCall log:|\n/)[0].replace(/^apiRequestContext\.\w+:\s*/, ""));
  if (err?.name === "TreeholeLoginError") return new FduError("NEED_HOLE_LOGIN", "\u9700\u8981\u767B\u5F55\u6811\u6D1E\u8D26\u53F7\u3002", "\u8FD0\u884C `fdu hole login --email \u5B66\u53F7@m.fudan.edu.cn`\uFF08\u5BC6\u7801\u53EA\u7528\u6765\u6362\u53D6\u4EE4\u724C\uFF0C\u4E0D\u4FDD\u5B58\uFF09\u3002");
  if (err?.name === "TimetableFormatError") return new FduError("FORMAT_CHANGED", message, PARSE_HINT);
  if (err?.status === 403) return new FduError("PERMISSION", message);
  if (/timeout|timed out|ECONN|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|net::/i.test(message)) {
    return new FduError("UPSTREAM", `\u8FDE\u4E0D\u4E0A\u5B66\u6821\u7CFB\u7EDF\uFF1A${message.slice(0, 160)}`, "\u68C0\u67E5\u7F51\u7EDC\uFF1B\u90E8\u5206\u7CFB\u7EDF\u53EA\u5141\u8BB8\u6821\u56ED\u7F51\u8BBF\u95EE\uFF0C\u6821\u5916\u8BF7\u5148\u8FDE\u5B66\u6821 VPN\u3002");
  }
  if (e instanceof TypeError || e instanceof SyntaxError || e instanceof RangeError || /格式和预期不同|页面可能更新了|没有找到.*(入口|数据|表格)|Unexpected token|is not valid JSON|JSON\.parse/i.test(message)) {
    return new FduError("FORMAT_CHANGED", `\u5B66\u6821\u7CFB\u7EDF\u8FD4\u56DE\u7684\u5185\u5BB9\u548C\u9884\u671F\u4E0D\u540C\uFF08\u53EF\u80FD\u662F\u9875\u9762\u6539\u7248\u4E86\uFF09\uFF1A${message.slice(0, 200)}`, PARSE_HINT);
  }
  return new FduError("UPSTREAM", message.slice(0, 400));
}

// src/services/session-transfer.ts
import { gunzipSync, gzipSync } from "node:zlib";
var TRANSFER_FILES = ["state.json", "library.json", "hole.json"];
var PREFIX = "fdu-session-v1:";
function packSession(files, now = Date.now()) {
  const bundle = { v: 1, exportedAt: new Date(now).toISOString(), files };
  return PREFIX + gzipSync(Buffer.from(JSON.stringify(bundle))).toString("base64url");
}
function unpackSession(text2) {
  const s = text2.replace(/\s+/g, "");
  const at = s.indexOf(PREFIX);
  if (at < 0) throw new Error("\u8FD9\u4E0D\u662F fdu auth export \u5BFC\u51FA\u7684\u5185\u5BB9\uFF08\u5E94\u8BE5\u4EE5 fdu-session-v1: \u5F00\u5934\uFF09\u3002");
  let bundle;
  try {
    bundle = JSON.parse(gunzipSync(Buffer.from(s.slice(at + PREFIX.length), "base64url")).toString("utf8"));
  } catch {
    throw new Error("\u5BFC\u51FA\u7684\u5185\u5BB9\u4E0D\u5B8C\u6574\uFF08\u53EF\u80FD\u590D\u5236\u65F6\u5C11\u4E86\u4E00\u622A\uFF09\uFF0C\u8BF7\u91CD\u65B0\u590D\u5236\u6574\u6BB5\u3002");
  }
  if (bundle?.v !== 1 || typeof bundle.files !== "object" || !bundle.files) throw new Error("\u5BFC\u51FA\u7684\u5185\u5BB9\u7248\u672C\u4E0D\u5BF9\uFF0C\u8BF7\u4E24\u8FB9\u90FD\u66F4\u65B0\u5230\u6700\u65B0\u7248 fdu\u3002");
  for (const name of Object.keys(bundle.files)) if (!TRANSFER_FILES.includes(name)) delete bundle.files[name];
  return bundle;
}
function cookieExpiry(state, now = Date.now()) {
  const cookies = (state?.cookies ?? []).filter((c) => c.domain.replace(/^\./, "").endsWith("fudan.edu.cn"));
  const bySite = /* @__PURE__ */ new Map();
  for (const c of cookies) {
    const site = c.domain.replace(/^\./, "");
    bySite.set(site, [...bySite.get(site) ?? [], c]);
  }
  return [...bySite.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([site, list2]) => ({
    site,
    persistent: list2.filter((c) => c.expires > 0 && c.expires * 1e3 > now).map((c) => ({ name: c.name, expiresAt: new Date(c.expires * 1e3).toISOString(), daysLeft: Math.round((c.expires * 1e3 - now) / 864e5 * 10) / 10 })).sort((a, b) => a.daysLeft - b.daysLeft),
    sessionOnly: list2.filter((c) => !(c.expires > 0)).length
  }));
}
function ago(iso, now = Date.now()) {
  if (!iso) return void 0;
  const mins = Math.round((now - Date.parse(iso)) / 6e4);
  if (!Number.isFinite(mins)) return void 0;
  if (mins < 60) return `${Math.max(mins, 0)} \u5206\u949F\u524D`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} \u5C0F\u65F6\u524D`;
  return `${Math.round(mins / 1440)} \u5929\u524D`;
}
function hydrateSessionFromEnv(store, env = process.env) {
  const raw = env.FDU_SESSION?.trim();
  if (!raw) return false;
  let bundle;
  try {
    bundle = unpackSession(raw);
  } catch {
    return false;
  }
  if (!bundle.files["state.json"]) return false;
  const existing = store.readJson("login.json");
  const hasState = !!store.readJson("state.json");
  if (hasState && existing?.lastLoginAt && existing.lastLoginAt >= bundle.exportedAt) return false;
  for (const [name, value] of Object.entries(bundle.files)) store.writeJson(name, value);
  store.remove("net.json");
  store.writeJson("login.json", { ...existing, lastLoginAt: bundle.exportedAt, via: "env" });
  return true;
}

// src/core/session.ts
var STATE = "state.json";
var LOGIN_LOG = "login.json";
var NET = "net.json";
function userAgent(platform = process.platform) {
  const os = platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36`;
}
var UA = userAgent();
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var DEBUG = !!process.env.FDU_DEBUG && process.env.FDU_DEBUG !== "0";
function debugTime(what, url, since) {
  if (!DEBUG) return;
  let where2 = "";
  try {
    if (url) {
      const u = new URL(url);
      where2 = ` ${u.host}${u.pathname}`;
    }
  } catch {
  }
  process.stderr.write(`[fdu ${((Date.now() - since) / 1e3).toFixed(1)}s] ${what}${where2}
`);
}
function transientError(e) {
  const m = String(e?.message ?? e);
  if (/timeout|timed out|ETIMEDOUT/i.test(m)) return "timeout";
  if (/ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|other side closed|net::ERR_/i.test(m)) return "network";
  return void 0;
}
function chromiumArgs(env = process.env, platform = process.platform, uid = process.getuid?.()) {
  const args = [];
  if (platform === "linux" && uid === 0) args.push("--no-sandbox");
  if (platform === "linux") args.push("--disable-dev-shm-usage");
  for (const a of (env.FDU_CHROMIUM_ARGS ?? "").split(/\s+/).filter(Boolean)) if (!args.includes(a)) args.push(a);
  return args;
}
async function withTimeout(p, ms, message) {
  let timer;
  try {
    return await Promise.race([p, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function proxyFromEnv(env = process.env) {
  const server = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  if (!server) return void 0;
  const bypass = env.NO_PROXY || env.no_proxy;
  return { server, ...bypass ? { bypass } : {} };
}
var Session = class {
  constructor(store, opts = {}) {
    this.store = store;
    this.opts = opts;
    hydrateSessionFromEnv(store);
  }
  store;
  opts;
  ctx;
  browser;
  /** 连接的是用户本机已打开的浏览器（FDU_CDP_URL），退出时绝不能关掉它 */
  externalBrowser = false;
  dirty = false;
  /** 这次运行里在浏览器里拿到过 Cookie（登录过程中，还没写到 state.json） */
  fromBrowser = false;
  /** 浏览器最后停在的地址（排查登录问题用，只取路径） */
  lastUrl = "";
  /**
   * 上次确认 WebVPN 已登录的时间（检查要开浏览器，2 分钟内不重复查）。存在本地，下一条命令也能用；
   * 发现 WebVPN 把请求带回登录页时设成 undefined 作废。
   */
  get webvpnAliveAt() {
    return this.store.readJson(NET)?.webvpnAliveAt;
  }
  set webvpnAliveAt(t) {
    this.store.writeJson(NET, { ...this.store.readJson(NET), webvpnAliveAt: t });
  }
  /** 常驻的无界面浏览器页面：只认真浏览器请求的系统（WebVPN）在这里发请求 */
  bpage;
  get storeDir() {
    return this.store.dir;
  }
  hasState() {
    return !!this.store.readJson(STATE);
  }
  /**
   * 记下登录时间（login / import / cdp），以及发现登录过期的时间：
   * 用来回答「登录能保持多久」——学校没有公开，只能看实际情况。只记时间，不记账号。
   */
  noteLogin(via) {
    const prev = this.store.readJson(LOGIN_LOG) ?? {};
    this.store.writeJson(LOGIN_LOG, { ...prev, lastLoginAt: (/* @__PURE__ */ new Date()).toISOString(), via });
  }
  noteExpired() {
    const log = this.store.readJson(LOGIN_LOG);
    if (!log?.lastLoginAt || log.expiredAt && log.expiredAt >= log.lastLoginAt) return;
    const hours = Math.round((Date.now() - Date.parse(log.lastLoginAt)) / 36e5 * 10) / 10;
    this.store.writeJson(LOGIN_LOG, { ...log, expiredAt: (/* @__PURE__ */ new Date()).toISOString(), lastedHours: [hours, ...log.lastedHours ?? []].slice(0, 10) });
  }
  loginLog() {
    return this.store.readJson(LOGIN_LOG);
  }
  async state() {
    if (this.ctx) return this.ctx.storageState();
    return this.store.readJson(STATE) ?? void 0;
  }
  async api() {
    this.ctx ??= await request.newContext({ storageState: await this.state(), userAgent: UA, timeout: 2e4, proxy: proxyFromEnv() });
    return this.ctx;
  }
  /** 原样请求，不判断是否登录（公开接口、树洞等用） */
  async raw(url, init = {}) {
    const ctx = await this.api();
    const method = init.method ?? "GET";
    const idempotent = method === "GET" || method === "HEAD";
    let retries = idempotent ? init.retries ?? 2 : 0;
    let res;
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      try {
        res = await ctx.fetch(url, { method, headers: init.headers, data: init.body, maxRedirects: 20, timeout: init.timeoutMs ?? 2e4, failOnStatusCode: false });
        debugTime(`${method} ${res.status()}${attempt ? `\uFF08\u7B2C ${attempt + 1} \u6B21\uFF09` : ""}`, url, started);
      } catch (e) {
        debugTime(`${method} \u5931\u8D25${attempt ? `\uFF08\u7B2C ${attempt + 1} \u6B21\uFF09` : ""}`, url, started);
        const kind = transientError(e);
        if (kind === "timeout") retries = Math.min(retries, 1);
        if (!kind || attempt >= retries) throw e;
        await sleep(800 * 2 ** attempt);
        continue;
      }
      if (attempt < retries && [429, 502, 503, 504].includes(res.status())) {
        const after = Number(res.headers()["retry-after"]);
        await sleep(Number.isFinite(after) && after > 0 && after <= 10 ? after * 1e3 : 800 * 2 ** attempt);
        continue;
      }
      break;
    }
    this.dirty = true;
    const body3 = await res.body();
    const headers = res.headers();
    return { status: res.status(), url: res.url() || url, contentType: headers["content-type"] ?? "", text: body3.toString("utf8"), body: body3, headers };
  }
  /** 校内系统的请求：被带到统一身份认证登录页时抛出 NeedLoginError */
  async fetch(platform, url, init = {}) {
    if (!this.hasState() && !this.fromBrowser) throw new NeedLoginError(platform);
    const res = await this.raw(url, init);
    if (isUisLoginUrl(res.url)) throw new NeedLoginError(platform, void 0, { url });
    return res;
  }
  /** 找浏览器：FDU_CDP_URL 已打开的浏览器 → FDU_BROWSER 指定的路径 → 本机 Chrome → Edge → Playwright 自带的 Chromium */
  async launch(headless) {
    const cdpUrl = this.opts.cdpUrl ?? process.env.FDU_CDP_URL;
    if (cdpUrl) {
      const started = Date.now();
      try {
        const b = await chromium.connectOverCDP(cdpUrl, { timeout: 1e4 });
        this.externalBrowser = true;
        debugTime(`\u8FDE\u63A5\u5DF2\u6709\u6D4F\u89C8\u5668\uFF08CDP ${cdpUrl}\uFF09`, void 0, started);
        return b;
      } catch (e) {
        throw new FduError(
          "NO_BROWSER",
          `\u8FDE\u4E0D\u4E0A FDU_CDP_URL\uFF08${cdpUrl}\uFF09\uFF1A${String(e.message ?? e).split("\n")[0].slice(0, 160)}`,
          "\u786E\u8BA4 Chrome \u5DF2\u5E26 --remote-debugging-port=9222 \u542F\u52A8\uFF0C\u6216\u53D6\u6D88\u8BBE\u7F6E FDU_CDP_URL\u3002"
        );
      }
    }
    const path = this.opts.browserPath ?? process.env.FDU_BROWSER;
    const options = { headless: !(!headless || !!this.opts.headed), args: chromiumArgs() };
    const tries = path ? [[`FDU_BROWSER\uFF08${path}\uFF09`, () => chromium.launch({ ...options, executablePath: path })]] : [["Chrome", () => chromium.launch({ ...options, channel: "chrome" })], ["Edge", () => chromium.launch({ ...options, channel: "msedge" })], ["Playwright \u81EA\u5E26\u7684 Chromium", () => chromium.launch(options)]];
    const failures = [];
    for (const [name, start] of tries) {
      const started = Date.now();
      try {
        const b = await start();
        debugTime(`\u542F\u52A8\u6D4F\u89C8\u5668\uFF08${name}${options.headless ? "\uFF0C\u65E0\u754C\u9762" : ""}\uFF09`, void 0, started);
        return b;
      } catch (e) {
        failures.push(`${name}\uFF1A${String(e.message ?? e).replace(/\u001b\[[0-9;]*m/g, "").split("\n").find((l) => l.trim() && !l.trim().startsWith("browserType.launch"))?.trim().slice(0, 160) ?? "\u542F\u52A8\u5931\u8D25"}`);
      }
    }
    const missing = failures.every((f) => /Executable doesn't exist|Chromium distribution .* is not found|not found at|ENOENT/i.test(f));
    throw new FduError(
      "NO_BROWSER",
      `${missing ? "\u6CA1\u6709\u627E\u5230 Chrome \u6216 Edge \u6D4F\u89C8\u5668" : "\u6D4F\u89C8\u5668\u542F\u52A8\u5931\u8D25"}\u3002\u767B\u5F55\u548C\u90E8\u5206\u9875\u9762\u9700\u8981\u7528\u6D4F\u89C8\u5668\u6253\u5F00\u3002\u8BD5\u8FC7\uFF1A${failures.join("\uFF1B")}`,
      missing ? "\u5B89\u88C5 Chrome / Edge\uFF1B\u6216\u8005\u8BBE\u7F6E FDU_BROWSER \u4E3A Chromium \u5185\u6838\u6D4F\u89C8\u5668\u7684\u8DEF\u5F84\uFF1B\u6216\u8005\u8BBE\u7F6E FDU_CDP_URL=http://127.0.0.1:9222 \u8FDE\u63A5\u5DF2\u6253\u5F00\u7684 Chrome\u3002" : "\u5728\u5BB9\u5668\u3001\u6C99\u7BB1\u6216 root \u4E0B\u8FD0\u884C\u65F6\uFF0C\u53EF\u8BBE\u7F6E FDU_CDP_URL \u8FDE\u63A5\u5BBF\u4E3B\u673A Chrome\uFF0C\u6216\u7528 FDU_CHROMIUM_ARGS \u8865\u53C2\u6570\uFF0C\u6216\u5728\u5BBF\u4E3B\u673A fdu auth export \u540E\u8BBE\u7F6E FDU_SESSION \u73AF\u5883\u53D8\u91CF\u3002"
    );
  }
  /** 从已打开的本机 Chrome（CDP）直接读取复旦相关 Cookie 并保存到 state.json，免去重复输密码扫码 */
  async importFromCdp(cdpUrl) {
    const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 1e4 }).catch((e) => {
      throw new FduError("NO_BROWSER", `\u8FDE\u4E0D\u4E0A\u6D4F\u89C8\u5668\u8C03\u8BD5\u7AEF\u53E3\uFF08${cdpUrl}\uFF09\uFF1A${String(e.message ?? e).split("\n")[0].slice(0, 160)}`, "\u542F\u52A8 Chrome \u65F6\u52A0\u4E0A --remote-debugging-port=9222\uFF0C\u5E76\u5728\u91CC\u9762\u767B\u5F55\u590D\u65E6\u4EFB\u610F\u7F51\u7AD9\u540E\u518D\u8BD5\u3002");
    });
    const ctx = browser.contexts()[0];
    if (!ctx) throw new FduError("NEED_LOGIN", "\u5DF2\u8FDE\u63A5\u7684\u6D4F\u89C8\u5668\u91CC\u6CA1\u6709\u6253\u5F00\u7684\u4E0A\u4E0B\u6587\u3002", "\u5728 Chrome \u91CC\u6253\u5F00\u5E76\u767B\u5F55 elearning.fudan.edu.cn \u540E\u91CD\u8BD5\u3002");
    const raw = await ctx.storageState();
    const isFudanCookie = (d) => {
      const h = d.replace(/^\./, "").toLowerCase();
      return h === "fudan.edu.cn" || h.endsWith(".fudan.edu.cn") || h === "fduhole.com" || h.endsWith(".fduhole.com");
    };
    const filtered = {
      cookies: raw.cookies.filter((c) => isFudanCookie(c.domain)),
      origins: raw.origins.filter((o) => {
        try {
          return isFudanCookie(new URL(o.origin).hostname);
        } catch {
          return false;
        }
      })
    };
    if (!filtered.cookies.length) {
      throw new FduError("NEED_LOGIN", "\u5728\u5DF2\u8FDE\u63A5\u7684 Chrome \u91CC\u6CA1\u6709\u627E\u5230\u590D\u65E6\u76F8\u5173\u7684\u767B\u5F55 Cookie\u3002", "\u5148\u5728\u8FD9\u4E2A Chrome \u91CC\u6253\u5F00 elearning.fudan.edu.cn \u767B\u5F55\uFF0C\u7136\u540E\u518D\u8FD0\u884C\u4E00\u6B21\u3002");
    }
    const old = this.ctx;
    this.ctx = await request.newContext({ storageState: filtered, userAgent: UA, timeout: 2e4, proxy: proxyFromEnv() });
    if (old) setTimeout(() => {
      void old.dispose().catch(() => void 0);
    }, 3e4).unref();
    this.store.writeJson(STATE, filtered);
    this.dirty = false;
    this.fromBrowser = true;
    this.noteLogin("cdp");
    return { cookies: filtered.cookies.length };
  }
  /** 能不能启动无界面浏览器（fdu doctor 用），返回浏览器名称和版本 */
  async probeBrowser(timeoutMs = 15e3) {
    const launching = this.launch(true);
    const browser = await withTimeout(launching, timeoutMs, `\u6D4F\u89C8\u5668 ${timeoutMs / 1e3} \u79D2\u5185\u6CA1\u6709\u542F\u52A8\u8D77\u6765`).catch((e) => {
      void launching.then((b) => {
        if (!this.externalBrowser) return b.close();
      }).catch(() => void 0);
      throw e;
    });
    try {
      const cdp = this.opts.cdpUrl ?? process.env.FDU_CDP_URL;
      const path = this.opts.browserPath ?? process.env.FDU_BROWSER;
      return `${browser.browserType().name()} ${browser.version()}${cdp ? `\uFF08CDP ${cdp}\uFF09` : path ? `\uFF08${path}\uFF09` : ""}`;
    } finally {
      if (!this.externalBrowser) await browser.close().catch(() => void 0);
    }
  }
  /**
   * 在浏览器里打开页面，直到 done(page) 返回 true；返回最后一次读到的 HTML（含同源 iframe）。
   * 页面停在统一身份认证超过 stuckOnUisMs 时：无界面模式抛出 NeedLoginError，有界面模式继续等你登录。
   */
  async withPage(url, done, opts) {
    const pageStarted = Date.now();
    await this.dropBrowserPage();
    const browser = opts.headless ? this.browser ??= await this.launch(true) : await this.launch(false);
    const context = await browser.newContext({ storageState: await this.state(), proxy: proxyFromEnv(), userAgent: UA, viewport: opts.headless ? { width: 1280, height: 900 } : null });
    try {
      const page = await context.newPage();
      context.on("page", (p) => {
        if (p !== page) void p.close();
      });
      void page.goto(url, { timeout: opts.timeoutMs }).catch(() => void 0);
      const deadline = Date.now() + opts.timeoutMs;
      let html = "";
      let onUisSince = 0;
      let uisHandled = false;
      while (Date.now() < deadline) {
        await sleep(500);
        if (page.isClosed()) throw new FduError("NEED_LOGIN", "\u6D4F\u89C8\u5668\u7A97\u53E3\u88AB\u5173\u95ED\u4E86\uFF0C\u6CA1\u6709\u5B8C\u6210\u767B\u5F55\u3002", "\u91CD\u65B0\u8FD0\u884C `fdu login`\u3002");
        if (isUisLoginUrl(page.url())) {
          onUisSince ||= Date.now();
          if (opts.onUisPage && !uisHandled) {
            const acted = await opts.onUisPage(page).catch(() => false);
            if (acted) {
              uisHandled = true;
              onUisSince = Date.now();
              continue;
            }
          }
          const stuckLimit = uisHandled ? Math.max(opts.stuckOnUisMs ?? 6e3, 12e3) : opts.stuckOnUisMs ?? 6e3;
          if (opts.headless && Date.now() - onUisSince > stuckLimit) throw new NeedLoginError(opts.platform ?? "elearning", void 0, { url });
          continue;
        }
        onUisSince = 0;
        html = await page.evaluate(`(() => {
          const parts = [document.documentElement.outerHTML];
          for (const f of document.querySelectorAll('iframe')) { try { if (f.contentDocument) parts.push(f.contentDocument.documentElement.outerHTML); } catch {} }
          return parts.join('\\n');
        })()`).then((v) => String(v ?? "")).catch(() => "");
        this.lastUrl = page.url();
        if (await done(page, html)) break;
      }
      const state = await context.storageState();
      const old = this.ctx;
      this.ctx = await request.newContext({ storageState: state, userAgent: UA, timeout: 2e4, proxy: proxyFromEnv() });
      if (old) setTimeout(() => {
        void old.dispose().catch(() => void 0);
      }, 3e4).unref();
      this.dirty = true;
      this.fromBrowser = true;
      debugTime(`\u6253\u5F00\u9875\u9762\uFF08${opts.headless ? "\u65E0\u754C\u9762" : "\u6709\u7A97\u53E3"}\uFF09`, url, pageStarted);
      return html;
    } finally {
      await context.close().catch(() => void 0);
      if (!opts.headless && !this.externalBrowser) await browser.close().catch(() => void 0);
    }
  }
  /**
   * 打开有界面的浏览器，记录页面发出的数据请求（开发新功能时用，见 fdu dev capture）。
   * 每个请求交给 onResponse 处理（只应保留结构，不保留内容）；用户关掉窗口或超时后结束，Cookie 写回会话。
   */
  async record(url, onResponse, timeoutMs = 6e5) {
    const browser = await this.launch(false);
    const context = await browser.newContext({ storageState: await this.state(), proxy: proxyFromEnv(), userAgent: UA, viewport: null });
    const pending = [];
    context.on("response", (res) => {
      const req = res.request();
      if (!["xhr", "fetch", "document"].includes(req.resourceType())) return;
      pending.push(onResponse({
        method: req.method(),
        url: res.url(),
        status: res.status(),
        contentType: res.headers()["content-type"] ?? "",
        resourceType: req.resourceType(),
        body: () => res.text(),
        postData: req.postData() ?? void 0,
        requestHeaders: req.headers()
      }).catch(() => void 0));
    });
    try {
      const page = await context.newPage();
      void page.goto(url, { timeout: 6e4 }).catch(() => void 0);
      let timer;
      await Promise.race([
        new Promise((resolve3) => {
          context.on("close", () => resolve3());
          browser.on("disconnected", () => resolve3());
          page.on("close", () => resolve3());
        }),
        new Promise((resolve3) => {
          timer = setTimeout(resolve3, timeoutMs);
        })
      ]);
      clearTimeout(timer);
      await Promise.all(pending);
      if (browser.isConnected()) {
        const state = await context.storageState().catch(() => void 0);
        if (state && (this.hasState() || this.fromBrowser)) {
          const old = this.ctx;
          this.ctx = await request.newContext({ storageState: state, userAgent: UA, timeout: 2e4, proxy: proxyFromEnv() });
          this.dirty = true;
          if (old) setTimeout(() => {
            void old.dispose().catch(() => void 0);
          }, 3e4).unref();
        }
      }
    } finally {
      if (!this.externalBrowser) await browser.close().catch(() => void 0);
    }
  }
  /** 页面脚本渲染完再读（只读页面内容，不点击、不提交） */
  async render(platform, url, ready, timeoutMs = 25e3) {
    let ok = false;
    const html = await this.withPage(url, (page, h) => ok = ready(h, page.url()), { headless: true, timeoutMs, platform });
    if (!ok && !html) throw new FduError("UPSTREAM", "\u9875\u9762\u6CA1\u6709\u52A0\u8F7D\u51FA\u6765\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002");
    return html;
  }
  /**
   * 在浏览器里打开页面：自动走完统一身份认证跳转，等前端脚本和异步数据加载就绪；
   * 可选按顺序执行 steps（点击 Tab/按钮、填写表单、选择下拉项）；
   * handoff=true 时使用有界面浏览器，执行完步骤后把窗口留给用户核对并手动点最终提交。
   */
  async inspectPage(url, opts = {}) {
    if (!this.hasState() && !this.fromBrowser) throw new NeedLoginError(opts.platform ?? "jwfw", void 0, { url });
    const started = Date.now();
    await this.dropBrowserPage();
    const headless = !opts.handoff;
    const browser = headless ? this.browser ??= await this.launch(true) : await this.launch(false);
    const context = await browser.newContext({
      storageState: await this.state(),
      proxy: proxyFromEnv(),
      userAgent: UA,
      acceptDownloads: true,
      viewport: headless ? { width: 1280, height: 900 } : null
    });
    const apiResponses = [];
    const maxApi = opts.maxApi ?? 15;
    const pending = [];
    const NOISE_API = /\/(?:site|app)\/log|\/home\/(?:site-options|config|get-links)|\/page\/(?:prod\/fetch|biz\/perm)\/|\/dict\/list|\/getRoleAppManual|\/homeauthpage|\/click-num|\/web-show(?:\?|$)/i;
    context.on("response", (res) => {
      if (apiResponses.length >= maxApi) return;
      const req = res.request();
      if (!["GET", "POST"].includes(req.method()) || !["xhr", "fetch"].includes(req.resourceType())) return;
      if (res.status() !== 200 || !/json/i.test(res.headers()["content-type"] ?? "")) return;
      if (NOISE_API.test(res.url())) return;
      pending.push(res.text().then((text2) => {
        if (text2.length > 2e5 || apiResponses.length >= maxApi) return;
        try {
          const u = new URL(res.url());
          apiResponses.push({ url: `${u.origin}${u.pathname}`, data: JSON.parse(text2) });
        } catch {
        }
      }).catch(() => void 0));
    });
    try {
      const page = await context.newPage();
      context.on("page", (p) => {
        if (p !== page) void p.close();
      });
      let loaded = false;
      page.on("load", () => {
        loaded = true;
      });
      const timeoutMs = opts.timeoutMs ?? 25e3;
      const settleMs = opts.waitMs ?? 3e3;
      void page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs }).catch(() => void 0);
      const waitSettled = async (ms, maxWait) => {
        const deadline = Date.now() + maxWait;
        let onUisSince = 0;
        let settledSince = 0;
        let lastUrl = "";
        let lastTextLen = 0;
        while (Date.now() < deadline) {
          await sleep(400);
          if (page.isClosed()) break;
          const cur = page.url();
          if (!cur || cur === "about:blank") continue;
          if (isUisLoginUrl(cur)) {
            settledSince = 0;
            lastUrl = cur;
            onUisSince ||= Date.now();
            if (headless && Date.now() - onUisSince > (opts.stuckOnUisMs ?? 6e3)) throw new NeedLoginError(opts.platform ?? "jwfw", void 0, { url });
            continue;
          }
          onUisSince = 0;
          if (cur !== lastUrl) {
            lastUrl = cur;
            settledSince = 0;
            loaded = false;
            continue;
          }
          const textLen = await page.evaluate("document.body ? document.body.innerText.trim().length : 0").then((v) => typeof v === "number" ? v : 0).catch(() => -1);
          if (textLen < 0) {
            settledSince = 0;
            continue;
          }
          if (textLen !== lastTextLen) {
            lastTextLen = textLen;
            if (textLen > 0) settledSince = Date.now();
            continue;
          }
          if (!loaded && textLen === 0) continue;
          settledSince ||= Date.now();
          if (Date.now() - settledSince >= ms) break;
        }
      };
      await waitSettled(opts.steps?.length ? Math.min(settleMs, 2e3) : settleMs, timeoutMs);
      if (isUisLoginUrl(page.url())) throw new NeedLoginError(opts.platform ?? "jwfw", void 0, { url });
      const executed = [];
      const downloads = [];
      for (const step of opts.steps ?? []) {
        const dl = await runPageStep(page, step, { resolveDownload: opts.resolveDownload, resolveUpload: opts.resolveUpload });
        if (dl) downloads.push(dl);
        executed.push(
          step.action === "click" ? `click:${step.text}` : step.action === "fill" ? `fill:${step.label}` : step.action === "select" ? `select:${step.label}=${step.value}` : step.action === "download" ? `download:${step.text}` : step.action === "upload" ? `upload:${step.label ?? "file"}` : `wait:${step.seconds ?? 2}s`
        );
        await sleep(350);
      }
      if (opts.steps?.length) await waitSettled(settleMs, Math.min(timeoutMs, 15e3));
      let title = "";
      let html = "";
      let finalUrl = url;
      const captureSnapshot = async () => {
        if (page.isClosed()) return;
        finalUrl = page.url() || finalUrl;
        title = await page.title().catch(() => title);
        html = await page.evaluate(`(() => {
          const parts = [document.documentElement.outerHTML];
          for (const f of document.querySelectorAll('iframe')) { try { if (f.contentDocument) parts.push(f.contentDocument.documentElement.outerHTML); } catch {} }
          return parts.join('\\n');
        })()`).then((v) => String(v ?? "")).catch(() => html);
      };
      await captureSnapshot();
      if (opts.handoff && !page.isClosed()) {
        opts.onHandoff?.("\u5DF2\u5728\u6D4F\u89C8\u5668\u91CC\u6253\u5F00\u9875\u9762\u5E76\u6267\u884C\u9884\u586B\u6B65\u9AA4\uFF1A\u8BF7\u6838\u5BF9\u5185\u5BB9\u540E\u624B\u52A8\u70B9\u51FB\u63D0\u4EA4\uFF0C\u5B8C\u6210\u540E\u5173\u6389\u6D4F\u89C8\u5668\u7A97\u53E3\u5373\u53EF\uFF08\u6700\u957F\u7B49\u5F85 5 \u5206\u949F\uFF09\u3002");
        let timer;
        await Promise.race([
          new Promise((resolve3) => {
            context.on("close", () => resolve3());
            browser.on("disconnected", () => resolve3());
            page.on("close", () => resolve3());
          }),
          new Promise((resolve3) => {
            timer = setTimeout(resolve3, 3e5);
          })
        ]);
        clearTimeout(timer);
      }
      await Promise.all(pending);
      await captureSnapshot();
      if (isUisLoginUrl(finalUrl)) throw new NeedLoginError(opts.platform ?? "jwfw", void 0, { url });
      if (browser.isConnected()) {
        const state = await context.storageState().catch(() => void 0);
        if (state) {
          const old = this.ctx;
          this.ctx = await request.newContext({ storageState: state, userAgent: UA, timeout: 2e4, proxy: proxyFromEnv() });
          if (old) setTimeout(() => {
            void old.dispose().catch(() => void 0);
          }, 3e4).unref();
          this.dirty = true;
          this.fromBrowser = true;
        }
      }
      debugTime(opts.steps?.length ? "\u9875\u9762\u4EA4\u4E92" : "\u53EA\u8BFB\u6253\u5F00\u9875\u9762", url, started);
      return {
        url: finalUrl,
        title,
        html,
        apiResponses,
        ...executed.length ? { executed } : {},
        ...downloads.length ? { downloads } : {}
      };
    } finally {
      await context.close().catch(() => void 0);
      if (!headless && !this.externalBrowser) await browser.close().catch(() => void 0);
    }
  }
  /** 校内系统的读取接口（给各服务模块用） */
  reader(platform) {
    return {
      getText: async (url, init) => {
        const r = await this.fetch(platform, url, init);
        return { url: r.url, status: r.status, text: r.text };
      },
      render: (url, ready) => this.render(platform, url, ready)
    };
  }
  /**
   * 常驻的无界面浏览器页面，停在 origin 下（同源请求才带得上 Cookie）。
   * WebVPN 只认真正的浏览器发出的请求：后台请求带着同样的 Cookie 也会被带回登录页。
   */
  async browserPage(origin) {
    if (!this.bpage) {
      const browser = this.browser ??= await this.launch(true);
      const context = await browser.newContext({ storageState: await this.state(), proxy: proxyFromEnv(), userAgent: UA, viewport: { width: 1280, height: 900 } });
      this.bpage = { context, page: await context.newPage() };
    }
    const { page } = this.bpage;
    let current = "";
    try {
      current = new URL(page.url()).origin;
    } catch {
    }
    if (current !== new URL(origin).origin) await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 3e4 }).catch(() => void 0);
    return page;
  }
  /** 在常驻浏览器页面里发请求（同源），返回和 raw 一样的结果 */
  async browserFetch(url, init = {}) {
    const started = Date.now();
    const page = await this.browserPage(new URL(url).origin);
    debugTime("\u51C6\u5907\u6D4F\u89C8\u5668\u9875\u9762", url, started);
    const run = () => page.evaluate(async ([u, method, headers, body3, ms]) => {
      const res = await fetch(u, { method, headers, body: body3 || void 0, credentials: "include", redirect: "follow", signal: AbortSignal.timeout(ms) });
      return { status: res.status, url: res.url, contentType: res.headers.get("content-type") ?? "", text: await res.text() };
    }, [url, init.method ?? "GET", init.headers ?? {}, init.body ?? "", init.timeoutMs ?? 2e4]);
    let r;
    for (let attempt = 0; !r; attempt++) {
      try {
        r = await run();
      } catch (e) {
        if (attempt >= 3 || !/Execution context was destroyed|navigat/i.test(String(e.message))) throw e;
        await page.waitForLoadState("load", { timeout: 1e4 }).catch(() => void 0);
        await sleep(300);
      }
    }
    this.dirty = true;
    debugTime(`\u6D4F\u89C8\u5668\u91CC ${init.method ?? "GET"} ${r.status}`, url, started);
    return r;
  }
  /** 常驻页面里拿到的 Cookie 合并回会话，然后关掉它 */
  async dropBrowserPage() {
    const b = this.bpage;
    if (!b) return;
    this.bpage = void 0;
    try {
      const state = await b.context.storageState();
      const old = this.ctx;
      this.ctx = await request.newContext({ storageState: state, userAgent: UA, timeout: 2e4, proxy: proxyFromEnv() });
      this.dirty = true;
      if (old) setTimeout(() => {
        void old.dispose().catch(() => void 0);
      }, 3e4).unref();
    } catch {
    }
    await b.context.close().catch(() => void 0);
  }
  /** 只在登录过（已有 state.json，或这次在浏览器里登录了）时写回；只访问公开接口不产生登录状态 */
  async save() {
    if (!this.ctx || !this.dirty || !this.hasState() && !this.fromBrowser) return;
    this.store.writeJson(STATE, await this.ctx.storageState());
    this.dirty = false;
  }
  /** 删除本地登录状态 */
  clear() {
    this.dirty = false;
    this.fromBrowser = false;
    const old = this.ctx;
    this.ctx = void 0;
    void old?.dispose().catch(() => void 0);
    return this.store.remove(STATE);
  }
  /** 保存 Cookie 并关掉无界面浏览器（MCP 服务每次调用后用，下次需要时再开） */
  async release() {
    await this.dropBrowserPage();
    await this.save().catch(() => void 0);
    const browser = this.browser;
    this.browser = void 0;
    if (!this.externalBrowser) await browser?.close().catch(() => void 0);
  }
  async close() {
    await this.dropBrowserPage();
    await this.save().catch(() => void 0);
    await this.ctx?.dispose().catch(() => void 0);
    if (!this.externalBrowser) await this.browser?.close().catch(() => void 0);
    this.ctx = void 0;
    this.browser = void 0;
  }
};
async function runPageStep(page, step, io = {}) {
  if (step.action === "wait") {
    await sleep(Math.min(Math.max(step.seconds ?? 2, 0.5), 10) * 1e3);
    return void 0;
  }
  const deadline = Date.now() + 5e3;
  const findClickable = async (text2) => {
    while (Date.now() < deadline) {
      const frames = [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())];
      for (const frame of frames) {
        const candidates = [
          frame.getByRole("tab", { name: text2, exact: true }),
          frame.getByRole("button", { name: text2, exact: true }),
          frame.getByRole("link", { name: text2, exact: true }),
          frame.getByText(text2, { exact: true }),
          frame.getByText(text2)
        ];
        for (const loc of candidates) {
          const first2 = loc.first();
          if (await first2.isVisible().catch(() => false)) return first2;
        }
      }
      await sleep(250);
    }
    throw new FduError("NOT_FOUND", `\u9875\u9762\u4E0A\u6CA1\u6709\u627E\u5230\u53EF\u70B9\u51FB\u7684\u300C${text2}\u300D\u3002`, "\u5148\u7528 `fdu ehall read --url <\u5730\u5740>` \u67E5\u770B\u9875\u9762\u4E0A\u7684 controls\uFF08\u6309\u94AE\u548C Tab \u540D\u79F0\uFF09\u3002");
  };
  if (step.action === "click") {
    await (await findClickable(step.text)).click({ timeout: 5e3 });
    return void 0;
  }
  if (step.action === "download") {
    const target = await findClickable(step.text);
    const dlPromise = page.waitForEvent("download", { timeout: 25e3 });
    await target.click({ timeout: 5e3 });
    const dl = await dlPromise;
    const suggestedFilename = dl.suggestedFilename() || "download";
    const savePath = io.resolveDownload ? io.resolveDownload(suggestedFilename, step.out) : suggestedFilename;
    await dl.saveAs(savePath);
    return { path: savePath, suggestedFilename };
  }
  if (step.action === "upload") {
    const resolved = io.resolveUpload ? io.resolveUpload(step.file) : step.file;
    while (Date.now() < deadline) {
      const frames = [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())];
      for (const frame of frames) {
        const candidates = step.label ? [
          frame.getByLabel(step.label),
          frame.locator(".el-form-item, .ant-form-item", { hasText: step.label }).locator('input[type="file"]'),
          frame.locator('input[type="file"]')
        ] : [frame.locator('input[type="file"]')];
        for (const loc of candidates) {
          const first2 = loc.first();
          if (await first2.count().catch(() => 0) > 0) {
            await first2.setInputFiles(resolved, { timeout: 5e3 });
            return void 0;
          }
        }
      }
      await sleep(250);
    }
    throw new FduError("NOT_FOUND", `\u9875\u9762\u4E0A\u6CA1\u6709\u627E\u5230\u6587\u4EF6\u4E0A\u4F20\u63A7\u4EF6${step.label ? `\u300C${step.label}\u300D` : ""}\u3002`);
  }
  if (step.action === "fill") {
    while (Date.now() < deadline) {
      const frames = [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())];
      for (const frame of frames) {
        const candidates = [
          frame.getByLabel(step.label),
          frame.getByPlaceholder(step.label),
          frame.locator(".el-form-item, .ant-form-item", { hasText: step.label }).locator('input:not([type="hidden"]), textarea')
        ];
        for (const loc of candidates) {
          const first2 = loc.first();
          if (await first2.isVisible().catch(() => false)) {
            await first2.fill(step.value, { timeout: 5e3 });
            return void 0;
          }
        }
      }
      await sleep(250);
    }
    throw new FduError("NOT_FOUND", `\u9875\u9762\u4E0A\u6CA1\u6709\u627E\u5230\u8F93\u5165\u6846\u300C${step.label}\u300D\u3002`, "\u5148\u7528 `fdu ehall read --url <\u5730\u5740>` \u67E5\u770B\u9875\u9762\u4E0A\u7684 controls\u3002");
  }
  if (step.action === "select") {
    while (Date.now() < deadline) {
      const frames = [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())];
      for (const frame of frames) {
        const native = frame.getByLabel(step.label).first();
        if (await native.isVisible().catch(() => false)) {
          const tag = await native.evaluate((el) => el.tagName.toLowerCase()).catch(() => "");
          if (tag === "select") {
            await native.selectOption({ label: step.value }).catch(() => native.selectOption(step.value));
            return void 0;
          }
        }
        const trigger = frame.locator(".el-form-item, .ant-form-item", { hasText: step.label }).locator(".el-select, .ant-select, input").first();
        if (await trigger.isVisible().catch(() => false)) {
          await trigger.click({ timeout: 5e3 });
          await sleep(300);
          const opt = page.getByRole("option", { name: step.value }).first();
          if (await opt.isVisible().catch(() => false)) {
            await opt.click({ timeout: 5e3 });
            return void 0;
          }
          const fallback = page.getByText(step.value, { exact: true }).last();
          if (await fallback.isVisible().catch(() => false)) {
            await fallback.click({ timeout: 5e3 });
            return void 0;
          }
        }
      }
      await sleep(250);
    }
    throw new FduError("NOT_FOUND", `\u9875\u9762\u4E0A\u6CA1\u6709\u627E\u5230\u4E0B\u62C9\u9879\u300C${step.label} = ${step.value}\u300D\u3002`);
  }
  return void 0;
}

// src/core/store.ts
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
function baseDir(env = process.env) {
  if (env.FDU_HOME) return env.FDU_HOME;
  if (process.platform === "win32" && env.APPDATA) return join(env.APPDATA, "fdu-cli");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "fdu-cli");
}
var tmpSeq = 0;
var Store = class {
  dir;
  constructor(profile = process.env.FDU_PROFILE || "default") {
    if (!/^[\w-]{1,40}$/.test(profile)) throw new Error("profile \u53EA\u80FD\u5305\u542B\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u4E0B\u5212\u7EBF\u548C\u77ED\u6A2A\u7EBF");
    this.dir = join(baseDir(), profile);
  }
  path(name) {
    return join(this.dir, name);
  }
  /** 这次运行里发现损坏、已改名留存的文件（fdu doctor 会报告） */
  corrupted = [];
  readJson(name) {
    const file = this.path(name);
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      const kept = `${file}.corrupt`;
      try {
        renameSync(file, kept);
      } catch {
      }
      this.corrupted.push(name);
      if (!name.startsWith("cache/")) process.stderr.write(`fdu\uFF1A${name} \u5DF2\u635F\u574F\uFF0C\u5DF2\u6539\u540D\u4E3A ${name}.corrupt \u7559\u5B58\uFF1B\u9700\u8981\u7684\u8BDD\u91CD\u65B0\u767B\u5F55\u6216\u914D\u7F6E\u3002
`);
      return null;
    }
  }
  /** 先写临时文件再改名，写到一半断电也不会留下坏文件 */
  writeJson(name, value) {
    const file = this.path(name);
    mkdirSync(dirname(file), { recursive: true, mode: 448 });
    try {
      chmodSync(dirname(file), 448);
    } catch {
    }
    const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 384 });
    renameSync(tmp, file);
    try {
      chmodSync(file, 384);
    } catch {
    }
  }
  remove(name) {
    const file = this.path(name);
    if (!existsSync(file)) return false;
    rmSync(file, { force: true });
    return true;
  }
};

// src/core/cache.ts
import { createHash } from "node:crypto";
import { readdirSync, rmSync as rmSync2, statSync } from "node:fs";
var DIR = "cache";
var MAX_FILES = 200;
var MAX_AGE = 7 * 24 * 36e5;
function cacheKey(op2, args) {
  const sorted = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== void 0).sort(([a], [b]) => a.localeCompare(b)));
  return createHash("sha1").update(`${op2}
${JSON.stringify(sorted)}`).digest("hex").slice(0, 24);
}
var Cache = class {
  constructor(store) {
    this.store = store;
  }
  store;
  /** 读缓存；超过 ttlMs 的当作没有，并顺手删掉 */
  get(op2, args, ttlMs = MAX_AGE, now = Date.now()) {
    const name = `${DIR}/${cacheKey(op2, args)}.json`;
    const e = this.store.readJson(name);
    if (!e || e.op !== op2) return null;
    if (!(now - Date.parse(e.at) <= ttlMs)) {
      this.store.remove(name);
      return null;
    }
    return e;
  }
  set(op2, args, data, now = Date.now()) {
    this.store.writeJson(`${DIR}/${cacheKey(op2, args)}.json`, { op: op2, args, at: new Date(now).toISOString(), data });
    this.prune(now);
  }
  /** 删掉超过 7 天的；超过上限时从最旧的删起 */
  prune(now = Date.now()) {
    let files;
    try {
      files = readdirSync(this.store.path(DIR)).filter((f) => f.endsWith(".json")).map((f) => ({ f, t: statSync(this.store.path(`${DIR}/${f}`)).mtimeMs }));
    } catch {
      return;
    }
    files.sort((a, b) => b.t - a.t);
    files.forEach(({ f, t }, i) => {
      if (i >= MAX_FILES || now - t > MAX_AGE) rmSync2(this.store.path(`${DIR}/${f}`), { force: true });
    });
  }
  clear() {
    let n = 0;
    try {
      for (const f of readdirSync(this.store.path(DIR))) {
        if (f.endsWith(".json")) {
          rmSync2(this.store.path(`${DIR}/${f}`), { force: true });
          n++;
        }
      }
    } catch {
    }
    return n;
  }
};

// src/mcp.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z as z11 } from "zod";

// src/ops/auth.ts
import { accessSync, constants as fsConstants, existsSync as existsSync4, mkdirSync as mkdirSync2, readFileSync as readFileSync3, statSync as statSync3, writeFileSync as writeFileSync2 } from "node:fs";
import { basename, dirname as dirname2, resolve as resolve2 } from "node:path";
import { z as z2 } from "zod";

// src/core/env.ts
import { existsSync as existsSync2, readFileSync as readFileSync2, statSync as statSync2 } from "node:fs";
import { join as join2 } from "node:path";
var WARNED_FILES = /* @__PURE__ */ new Set();
function parseEnv(content) {
  const out = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const body3 = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = body3.indexOf("=");
    if (eq <= 0) continue;
    const key = body3.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = body3.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "	").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    } else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1);
    } else {
      const commentIdx = val.search(/\s+#/);
      if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
    }
    out[key] = val;
  }
  return out;
}
function warnIfInsecure(file) {
  if (process.platform === "win32" || WARNED_FILES.has(file)) return;
  try {
    const mode = statSync2(file).mode;
    if (mode & 63) {
      WARNED_FILES.add(file);
      process.stderr.write(`fdu\uFF1A${file} \u5176\u4ED6\u7528\u6237\u4E5F\u80FD\u8BFB\u53D6\uFF0C\u5EFA\u8BAE\u6536\u7D27\u6743\u9650\uFF1Achmod 600 "${file}"
`);
    }
  } catch {
  }
}
function loadUisCredentials(opts = {}) {
  const env = opts.env ?? process.env;
  const directUser = env.FDU_UIS_USERNAME || env.FDU_USERNAME;
  const directPass = env.FDU_UIS_PASSWORD || env.FDU_PASSWORD;
  if (directUser && directPass) {
    return { username: directUser, password: directPass, source: "env" };
  }
  const candidates = [];
  if (env.FDU_ENV_FILE) candidates.push(env.FDU_ENV_FILE);
  if (opts.storeDir) candidates.push(join2(opts.storeDir, ".env"));
  candidates.push(join2(baseDir(env), ".env"));
  if (opts.cwd) candidates.push(join2(opts.cwd, ".env"));
  for (const file of candidates) {
    if (!file || !existsSync2(file)) continue;
    let parsed;
    try {
      parsed = parseEnv(readFileSync2(file, "utf8"));
    } catch {
      continue;
    }
    const username = directUser || parsed.FDU_UIS_USERNAME || parsed.FDU_USERNAME;
    const password = directPass || parsed.FDU_UIS_PASSWORD || parsed.FDU_PASSWORD;
    if (username && password) {
      warnIfInsecure(file);
      return { username, password, source: file };
    }
  }
  return null;
}

// src/core/auth.ts
var ELEARNING_SELF = `${PLATFORM_URLS.elearning.base}/api/v1/users/self`;
var JW_HOME = "https://fdjwgl.fudan.edu.cn/student/home";
var WEBVPN_HOME = "https://webvpn.fudan.edu.cn/";
var WEBVPN_CAS = "https://webvpn.fudan.edu.cn/login?cas_login=true";
function safeHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    if (k.toLowerCase() === "set-cookie") continue;
    out[k] = v.replace(/[\r\n]+/g, ", ");
  }
  return out;
}
function sessionAuth(session) {
  return {
    async fetch(platform, url, init) {
      const headers = {};
      new Headers(init?.headers).forEach((v, k) => {
        headers[k] = v;
      });
      const r = await session.fetch(platform, url, { method: init?.method, headers, body: typeof init?.body === "string" ? init.body : void 0, retries: 0 });
      const nullBody = [101, 204, 205, 304].includes(r.status);
      const res = new Response(nullBody ? null : new Uint8Array(r.body), { status: r.status, headers: safeHeaders(r.headers) });
      Object.defineProperty(res, "url", { value: r.url });
      if (res.status === 401 && !await isPermissionDenied(res)) throw new NeedLoginError(platform);
      return res;
    },
    status: (platform) => platformStatus(session, platform),
    async requestLogin() {
      throw new NeedLoginError("elearning");
    }
  };
}
async function elearningUser(session) {
  try {
    const r = await session.raw(ELEARNING_SELF, { headers: { Accept: "application/json" }, timeoutMs: 15e3 });
    if (isUisLoginUrl(r.url) || r.status !== 200 || !/json/.test(r.contentType)) return null;
    const user = JSON.parse(r.text);
    return user.id ? { id: user.id, name: user.name } : null;
  } catch {
    return null;
  }
}
async function platformStatus(session, platform) {
  if (!session.hasState()) return "need_login";
  try {
    if (platform === "elearning") return await elearningUser(session) ? "ok" : "need_login";
    const r = await session.raw(platform === "jwfw" ? JW_HOME : PLATFORM_URLS[platform].entry, { timeoutMs: 15e3 });
    return isUisLoginUrl(r.url) ? "need_login" : r.status < 500 ? "ok" : "unavailable";
  } catch {
    return "unavailable";
  }
}
var where = (url) => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url.slice(0, 60);
  }
};
async function webvpnCheck(session) {
  try {
    const page = await session.browserPage(WEBVPN_HOME);
    await page.goto(WEBVPN_HOME, { waitUntil: "domcontentloaded", timeout: 2e4 });
    const u = new URL(page.url());
    const alive = u.hostname === "webvpn.fudan.edu.cn" && !u.pathname.startsWith("/login");
    return { alive, detail: where(page.url()) };
  } catch (e) {
    return { alive: false, detail: `\u6253\u4E0D\u5F00\uFF1A${String(e.message ?? e).split("\n")[0].slice(0, 80)}` };
  }
}
async function webvpnAlive(session, opts = {}) {
  if (!opts.fresh && session.webvpnAliveAt && Date.now() - session.webvpnAliveAt < 12e4) return true;
  const alive = (await webvpnCheck(session)).alive;
  session.webvpnAliveAt = alive ? Date.now() : void 0;
  return alive;
}
async function tryAutoFillUis(page, creds) {
  const userInput = page.locator('#login-username, input[name="username"]').first();
  const passInput = page.locator('#login-password, input[name="password"]').first();
  const userVisible = await userInput.isVisible().catch(() => false);
  const passVisible = await passInput.isVisible().catch(() => false);
  if (!userVisible || !passVisible) return false;
  await userInput.fill(creds.username);
  await passInput.fill(creds.password);
  await new Promise((r) => setTimeout(r, 150));
  const submitBtn = page.locator('button.content_submit, button[type="submit"], button:has-text("\u767B\u5F55")').first();
  const canClick = await submitBtn.isVisible().catch(() => false) && await submitBtn.isEnabled().catch(() => false);
  if (canClick) await submitBtn.click();
  else await passInput.press("Enter");
  return true;
}
function uisAutoFiller(session) {
  const creds = loadUisCredentials({ storeDir: session.storeDir, cwd: process.cwd() });
  return creds ? (page) => tryAutoFillUis(page, creds) : void 0;
}
async function ensureWebvpn(session, opts = {}) {
  if (await webvpnAlive(session, { fresh: opts.headless === false })) return;
  const page = await session.browserPage(WEBVPN_HOME);
  await page.goto(WEBVPN_CAS, { waitUntil: "domcontentloaded", timeout: 3e4 }).catch(() => void 0);
  const autoFill = uisAutoFiller(session);
  let onUisSince = 0;
  let uisHandled = false;
  for (let i = 0; i < 40; i++) {
    const u = new URL(page.url());
    if (u.hostname === "webvpn.fudan.edu.cn" && !u.pathname.startsWith("/login")) break;
    if (isUisLoginUrl(page.url())) {
      onUisSince ||= Date.now();
      if (autoFill && !uisHandled) {
        const acted = await autoFill(page).catch(() => false);
        if (acted) {
          uisHandled = true;
          onUisSince = Date.now();
        }
      }
      const stuckLimit = uisHandled ? 12e3 : 4e3;
      if (Date.now() - onUisSince > stuckLimit) break;
    } else onUisSince = 0;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (await webvpnAlive(session, { fresh: true })) return;
  if (opts.headless === false) {
    await session.withPage(WEBVPN_CAS, async (p) => {
      const u = new URL(p.url());
      return u.hostname === "webvpn.fudan.edu.cn" && !u.pathname.startsWith("/login");
    }, { headless: false, timeoutMs: 3e5, stuckOnUisMs: 6e3 });
    if (await webvpnAlive(session, { fresh: true })) return;
  }
  const check = await webvpnCheck(session);
  throw new FduError("NEED_LOGIN", `\u6CA1\u80FD\u5EFA\u7ACB WebVPN \u4F1A\u8BDD\uFF08\u68C0\u67E5\u65F6\u505C\u5728 ${check.detail}\uFF09\u3002`, "\u8FD0\u884C `fdu login --webvpn`\uFF0C\u5728\u6D4F\u89C8\u5668\u91CC\u5B8C\u6210\u767B\u5F55\uFF1B\u8FD8\u662F\u4E0D\u884C\u8BF7\u628A\u8FD9\u6761\u4FE1\u606F\u53D1\u7ED9\u5F00\u53D1\u8005\u3002", { op: "auth.login", args: { webvpn: true } });
}
async function login(session, opts = {}) {
  const autoFill = uisAutoFiller(session);
  const existing = await elearningUser(session);
  let user = existing;
  if (!user) {
    const attemptElearning = async (headless, onUisPage) => {
      const startedAt = Date.now();
      let fellBack = false;
      await session.withPage(`${PLATFORM_URLS.elearning.base}/login/cas`, async (page) => {
        if (new URL(page.url()).origin !== PLATFORM_URLS.elearning.base) return false;
        if (!fellBack && Date.now() - startedAt > 8e3 && new URL(page.url()).pathname.startsWith("/login/cas")) {
          fellBack = true;
          await page.goto(`${PLATFORM_URLS.elearning.base}/login`).catch(() => void 0);
          return false;
        }
        try {
          const r = await page.request.get(ELEARNING_SELF, { headers: { Accept: "application/json" }, failOnStatusCode: false });
          const data = r.ok() ? await r.json() : null;
          return !!data?.id;
        } catch {
          return false;
        }
      }, { headless, timeoutMs: headless ? Math.min(opts.timeoutMs ?? 3e5, 3e4) : opts.timeoutMs ?? 3e5, onUisPage });
    };
    if (autoFill) {
      await attemptElearning(true, autoFill).catch(() => void 0);
      user = await elearningUser(session);
    }
    if (!user) {
      opts.onWaiting?.(autoFill ? "\u81EA\u52A8\u767B\u5F55\u672A\u5B8C\u6210\uFF0C\u5DF2\u6253\u5F00\u6D4F\u89C8\u5668\uFF0C\u8BF7\u5728\u5B66\u6821\u7684\u767B\u5F55\u9875\u9762\u91CC\u5B8C\u6210\u767B\u5F55\uFF08\u6700\u957F\u7B49\u5F85 5 \u5206\u949F\uFF09\u2026\u2026" : "\u5DF2\u6253\u5F00\u6D4F\u89C8\u5668\uFF0C\u8BF7\u5728\u5B66\u6821\u7684\u767B\u5F55\u9875\u9762\u91CC\u5B8C\u6210\u767B\u5F55\uFF08\u6700\u957F\u7B49\u5F85 5 \u5206\u949F\uFF09\u2026\u2026");
      await attemptElearning(false);
      user = await elearningUser(session);
    }
    if (!user) throw new FduError("NEED_LOGIN", "\u6CA1\u6709\u5B8C\u6210\u767B\u5F55\u3002", "\u91CD\u65B0\u8FD0\u884C `fdu login`\uFF0C\u5728\u6D4F\u89C8\u5668\u91CC\u767B\u5F55\u540E\u7B49\u7A97\u53E3\u81EA\u52A8\u5173\u95ED\u3002");
  }
  let jwfw = await platformStatus(session, "jwfw");
  if (jwfw !== "ok") {
    await session.withPage(JW_HOME, (page) => {
      const u = new URL(page.url());
      return u.hostname === "fdjwgl.fudan.edu.cn" && u.pathname.startsWith("/student/home");
    }, { headless: true, timeoutMs: 25e3, platform: "jwfw", onUisPage: autoFill }).catch(() => void 0);
    for (let i = 0; i < 3 && jwfw !== "ok"; i++) {
      jwfw = await platformStatus(session, "jwfw");
      if (jwfw !== "ok") await new Promise((r) => setTimeout(r, 1500));
    }
  }
  const jwfwWasExpired = jwfw === "need_login" && !!existing;
  if (jwfw === "need_login" && existing) {
    opts.onWaiting?.("\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\u5DF2\u8FC7\u671F\uFF0C\u5DF2\u6253\u5F00\u6D4F\u89C8\u5668\uFF0C\u8BF7\u5728\u5B66\u6821\u7684\u767B\u5F55\u9875\u9762\u91CC\u91CD\u65B0\u767B\u5F55\uFF08\u6700\u957F\u7B49\u5F85 5 \u5206\u949F\uFF09\u2026\u2026");
    await session.withPage(JW_HOME, (page) => {
      const u = new URL(page.url());
      return u.hostname === "fdjwgl.fudan.edu.cn" && u.pathname.startsWith("/student/home");
    }, { headless: false, timeoutMs: opts.timeoutMs ?? 3e5, platform: "jwfw" }).catch(() => void 0);
    jwfw = await platformStatus(session, "jwfw");
  }
  let webvpn;
  if (opts.webvpn) {
    await ensureWebvpn(session, { headless: false });
    webvpn = await webvpnAlive(session);
  }
  await session.save();
  if (!existing || jwfwWasExpired) session.noteLogin("login");
  return { elearning: user, jwfw, webvpn };
}
async function loginAt(session, target, opts = {}) {
  const autoFill = uisAutoFiller(session);
  const host = new URL(target.url).hostname;
  const done = target.done ?? ((u) => {
    try {
      return new URL(u).hostname === host && !isUisLoginUrl(u);
    } catch {
      return false;
    }
  });
  const settled = () => {
    let n = 0;
    return (page) => done(page.url()) ? ++n >= 2 : (n = 0, false);
  };
  let ok = false;
  const quiet = settled();
  await session.withPage(target.url, (page) => ok = quiet(page), { headless: true, timeoutMs: 2e4, onUisPage: autoFill }).catch(() => void 0);
  if (!ok) {
    opts.onWaiting?.(`\u9700\u8981\u767B\u5F55\u6216\u4E8C\u6B21\u9A8C\u8BC1\uFF0C\u5DF2\u6253\u5F00\u6D4F\u89C8\u5668\uFF08${host}\uFF09\uFF1A\u8BF7\u6309\u9875\u9762\u63D0\u793A\u5B8C\u6210\uFF0C\u5B8C\u6210\u540E\u7A97\u53E3\u4F1A\u81EA\u52A8\u5173\u95ED\uFF08\u6700\u957F\u7B49\u5F85 ${Math.round((opts.timeoutMs ?? 18e4) / 1e3)} \u79D2\uFF09\u2026\u2026`);
    const visible = settled();
    await session.withPage(target.url, (page) => ok = visible(page), { headless: false, timeoutMs: opts.timeoutMs ?? 18e4 }).catch(() => void 0);
  }
  if (ok) {
    await session.save();
    session.noteLogin("login");
  }
  return ok;
}

// src/services/capture.ts
import { load } from "cheerio";
var MAX_DEPTH = 6;
function shapeOf(value, depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0], depth + 1), `\u2026\u5171 ${value.length} \u9879`] : [];
  if (typeof value === "object") {
    if (depth >= MAX_DEPTH) return "object";
    const out = {};
    const entries = Object.entries(value);
    if (entries.length > 3 && entries.every(([k]) => /^\d+$|^\d{4}-\d{2}-\d{2}$/.test(k))) {
      return { "<\u952E\u4E3A\u65E5\u671F\u6216\u6570\u5B57>": shapeOf(entries[0][1], depth + 1), "\u2026": `\u5171 ${entries.length} \u4E2A\u952E` };
    }
    for (const [k, v] of entries.slice(0, 80)) out[k] = shapeOf(v, depth + 1);
    return out;
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) return "string(\u65E5\u671F)";
    if (/^-?\d+(\.\d+)?$/.test(value)) return "string(\u6570\u5B57)";
    return `string(${value.length})`;
  }
  return typeof value;
}
function htmlOutline(html) {
  const $ = load(html);
  const tables = $("table").map((_, t) => [$(t).find("th").map((_i, th) => $(th).text().replace(/\s+/g, " ").trim()).get().filter(Boolean).slice(0, 20)]).get();
  const forms = $("form").map((_, f) => ({ action: $(f).attr("action")?.split("?")[0], fields: $(f).find("input[name],select[name],textarea[name]").map((_i, x) => $(x).attr("name")).get().filter((n) => !/csrf|token|password/i.test(n)) })).get();
  return { title: $("title").first().text().trim() || void 0, tables: tables.filter((t) => t.length), forms };
}
var FIELD = /^[\w.[\]-]{1,60}$/;
function fieldsOf(postData) {
  if (!postData) return [];
  try {
    const j = JSON.parse(postData);
    if (j && typeof j === "object" && !Array.isArray(j)) return Object.keys(j).filter((k) => FIELD.test(k));
    return ["<JSON \u6570\u7EC4\uFF0C\u5DF2\u7701\u7565>"];
  } catch {
  }
  try {
    const keys = [...new URLSearchParams(postData).keys()];
    return keys.length && keys.every((k) => FIELD.test(k)) ? keys : ["<\u975E\u8868\u5355\u6570\u636E\uFF0C\u5DF2\u7701\u7565>"];
  } catch {
    return ["<\u975E\u8868\u5355\u6570\u636E\uFF0C\u5DF2\u7701\u7565>"];
  }
}
function maskPath(path) {
  return path.split("/").map((seg) => /^\d{4,}$/.test(seg) || /^[0-9a-f-]{20,}$/i.test(seg) || /^[A-Za-z0-9_-]{24,}$/.test(seg) ? "{id}" : seg).join("/");
}
var STANDARD = /^(accept|accept-.*|user-agent|referer|origin|cookie|connection|host|content-length|dnt|cache-control|pragma|sec-.*|upgrade-insecure-requests|priority|if-.*|range)$/i;
function headerNames(h) {
  if (!h) return void 0;
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    if (STANDARD.test(k)) continue;
    if (/^content-type$/i.test(k)) {
      out[k] = v.split(";")[0];
      continue;
    }
    if (/^authorization$/i.test(k)) {
      out[k] = `${v.split(/\s+/)[0]} ***`;
      continue;
    }
    out[k] = "***";
  }
  return Object.keys(out).length ? out : void 0;
}
function queryValues(u) {
  const out = {};
  for (const [k, v] of u.searchParams) {
    const secretName = /token|secret|passw|ticket/i.test(k) || /^(?:.*[_-])?(?:code|sign|signature|auth|key|apikey|session|sessionid|sid|pass)$/i.test(k);
    const masked = secretName ? "***" : redact(v).replace(/\d{8,}/g, "<\u6570\u5B57>").slice(0, 60);
    out[k] = masked;
  }
  return out;
}
async function describeCall(r, opts = {}) {
  let u;
  try {
    u = new URL(r.url);
  } catch {
    return null;
  }
  if (/\.(js|css|png|jpe?g|gif|svg|woff2?|ico|map)$/i.test(u.pathname) || /(^|\.)(mon-mp|hm\.baidu|google-analytics|cnzz)\b/i.test(u.hostname)) return null;
  const text2 = await r.body().catch(() => "");
  let response = `${r.contentType.split(";")[0] || "\u672A\u77E5\u7C7B\u578B"}\uFF08${text2.length} \u5B57\u8282\uFF09`;
  const trimmed = text2.trim();
  if (/json/.test(r.contentType) || /^[[{]/.test(trimmed)) {
    try {
      response = shapeOf(JSON.parse(trimmed));
    } catch {
    }
  } else if (/html|xml/.test(r.contentType) || trimmed.startsWith("<")) {
    const inner = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(trimmed)?.[1] ?? trimmed;
    response = htmlOutline(inner);
  }
  const headers = headerNames(r.requestHeaders);
  return {
    method: r.method,
    endpoint: `${u.origin}${maskPath(u.pathname)}`,
    query: opts.keepQuery ? queryValues(u) : [...new Set(u.searchParams.keys())],
    ...headers ? { headers } : {},
    bodyFields: fieldsOf(r.postData),
    status: r.status,
    contentType: r.contentType.split(";")[0],
    response
  };
}
function dedupe(calls) {
  const map = /* @__PURE__ */ new Map();
  for (const c of calls) {
    const k = `${c.method} ${c.endpoint}`;
    const prev = map.get(k);
    if (!prev) map.set(k, c);
    else if (Array.isArray(prev.query) && Array.isArray(c.query)) prev.query = [.../* @__PURE__ */ new Set([...prev.query, ...c.query])];
    else if (!Array.isArray(prev.query) && !Array.isArray(c.query)) prev.query = { ...prev.query, ...c.query };
  }
  return [...map.values()];
}
function sanitizeHtml(html) {
  return redact(html.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<IP>").replace(/Mozilla\/5\.0 \([^)]*\)[^<"\n]*/g, "<\u6D4F\u89C8\u5668\u6807\u8BC6>").replace(/(<input[^>]*type=["']?hidden["']?[^>]*value=)(["'])[^"']*\2/gi, "$1$2***$2").replace(/(<input[^>]*name=["']?(?:key|token|ticket|lt|execution)["']?[^>]*value=)(["'])[^"']*\2/gi, "$1$2***$2")).replace(/\d{11,}/g, "<\u6570\u5B57>").slice(0, 3e6);
}

// src/services/doctor.ts
var HOSTS = [
  { name: "\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1", url: "https://id.fudan.edu.cn/", required: true },
  { name: "eLearning", url: "https://elearning.fudan.edu.cn/", required: true },
  { name: "\u6559\u52A1\u7CFB\u7EDF", url: "https://fdjwgl.fudan.edu.cn/student/home", required: true },
  { name: "WebVPN", url: "https://webvpn.fudan.edu.cn/", required: false, note: "\u6821\u5916\u8BBF\u95EE\u6811\u6D1E\u8981\u7528" },
  { name: "\u56FE\u4E66\u9986", url: "https://mlibrary.fudan.edu.cn/", required: false },
  { name: "\u6811\u6D1E", url: "https://forum.fduhole.com/api/divisions", required: false, note: "\u6821\u5916\u8FDE\u4E0D\u4E0A\u662F\u6B63\u5E38\u7684\uFF0C\u4F1A\u81EA\u52A8\u8D70 WebVPN" }
];
async function runDoctor(d) {
  const checks = [];
  const major = Number(d.nodeVersion.replace(/^v/, "").split(".")[0]);
  checks.push(major >= 20 ? { name: "Node.js", status: "ok", detail: d.nodeVersion } : { name: "Node.js", status: "fail", detail: `${d.nodeVersion}\uFF0C\u9700\u8981 20 \u6216\u66F4\u65B0`, fix: "\u5230 https://nodejs.org \u5B89\u88C5\u65B0\u7248 Node.js" });
  const dir = d.configDirState();
  if (!dir.writable) checks.push({ name: "\u914D\u7F6E\u76EE\u5F55", status: "fail", detail: `${d.configDir} \u4E0D\u80FD\u5199\u5165`, fix: "\u68C0\u67E5\u8FD9\u4E2A\u76EE\u5F55\u7684\u6743\u9650\uFF0C\u6216\u7528\u73AF\u5883\u53D8\u91CF FDU_HOME \u6362\u4E00\u4E2A\u4F4D\u7F6E" });
  else if (d.platform !== "win32" && dir.mode !== void 0 && dir.mode & 63) checks.push({ name: "\u914D\u7F6E\u76EE\u5F55", status: "warn", detail: `${d.configDir} \u5176\u4ED6\u7528\u6237\u4E5F\u80FD\u8BBF\u95EE\uFF08\u6743\u9650 ${(dir.mode & 511).toString(8)}\uFF09`, fix: `\u8FD0\u884C chmod 700 "${d.configDir}"` });
  else checks.push({ name: "\u914D\u7F6E\u76EE\u5F55", status: "ok", detail: d.configDir });
  for (const name of d.corrupted?.() ?? []) checks.push({ name: `\u6587\u4EF6\u635F\u574F\uFF1A${name}`, status: "warn", detail: `${name} \u4E0D\u662F\u6709\u6548\u7684 JSON\uFF0C\u5DF2\u6539\u540D\u4E3A ${name}.corrupt`, fix: name === "state.json" ? "\u8FD0\u884C fdu login \u91CD\u65B0\u767B\u5F55" : name === "mail.json" ? "\u8FD0\u884C fdu mail setup \u91CD\u65B0\u914D\u7F6E" : name === "hole.json" ? "\u8FD0\u884C fdu hole login \u91CD\u65B0\u767B\u5F55" : "\u91CD\u65B0\u767B\u5F55\u5BF9\u5E94\u7684\u7CFB\u7EDF" });
  if (d.platform !== "win32") {
    const open = (d.secretFiles?.() ?? []).filter((f) => f.mode & 63);
    if (open.length) checks.push({
      name: "\u767B\u5F55\u6587\u4EF6\u6743\u9650",
      status: "warn",
      detail: `${open.map((f) => `${f.name}\uFF08${(f.mode & 511).toString(8)}\uFF09`).join("\u3001")} \u5176\u4ED6\u7528\u6237\u4E5F\u80FD\u8BFB\uFF08\u91CC\u9762\u6709\u767B\u5F55\u72B6\u6001${open.some((f) => f.name === "mail.json") ? "\u548C\u90AE\u7BB1\u5BA2\u6237\u7AEF\u4E13\u7528\u5BC6\u7801" : ""}\uFF09`,
      fix: `\u8FD0\u884C chmod 600 ${open.map((f) => `"${d.configDir}/${f.name}"`).join(" ")}`
    });
  }
  try {
    checks.push({ name: "\u6D4F\u89C8\u5668", status: "ok", detail: await d.browser() });
  } catch (e) {
    const err = e;
    checks.push({ name: "\u6D4F\u89C8\u5668", status: "fail", detail: String(err.message ?? e).split("\n")[0].slice(0, 600), fix: err.hint ?? "\u5B89\u88C5 Chrome \u6216 Edge\uFF1B\u6216\u8005\u8BBE\u7F6E FDU_BROWSER \u4E3A Chromium \u5185\u6838\u6D4F\u89C8\u5668\u7684\u8DEF\u5F84\uFF1B\u6216\u8005\u8FD0\u884C npx playwright install chromium" });
  }
  if (d.proxy) checks.push({ name: "\u4EE3\u7406", status: "ok", detail: `\u4F7F\u7528\u4EE3\u7406 ${d.proxy.replace(/\/\/[^@/]*@/, "//***@")}` });
  const clean3 = (e) => String(e.message ?? e).replace(/^apiRequestContext\.\w+:\s*/, "").split("\n")[0].slice(0, 120);
  const secs = (since) => `${((Date.now() - since) / 1e3).toFixed(1)} \u79D2`;
  const reach = await Promise.all(HOSTS.map(async (h) => {
    const started = Date.now();
    try {
      const r = await d.reach(h.url);
      const level = r.status >= 200 && r.status < 400 ? "ok" : r.status >= 400 && r.status < 500 ? "warn" : h.required ? "fail" : "warn";
      return { h, level, detail: `HTTP ${r.status}\uFF0C${secs(started)}${r.status === 403 ? "\uFF08\u88AB\u62D2\u7EDD\u8BBF\u95EE\uFF0C\u68C0\u67E5\u4EE3\u7406\u6216\u7F51\u7EDC\u9650\u5236\uFF09" : ""}` };
    } catch (e) {
      return { h, level: h.required ? "fail" : "warn", detail: `\u8FDE\u4E0D\u4E0A\uFF08${secs(started)}\uFF09\uFF1A${clean3(e)}` };
    }
  }));
  for (const { h, level, detail } of reach) {
    checks.push({
      name: `\u7F51\u7EDC\uFF1A${h.name}`,
      status: level,
      detail: level !== "ok" && h.note ? `${detail}\uFF08${h.note}\uFF09` : detail,
      fix: level !== "ok" && h.required ? "\u68C0\u67E5\u7F51\u7EDC\uFF1B\u5728\u6821\u5916\u8BF7\u786E\u8BA4\u6D4F\u89C8\u5668\u80FD\u6253\u5F00\u8FD9\u4E2A\u7F51\u7AD9\uFF0C\u5FC5\u8981\u65F6\u8FDE\u5B66\u6821 VPN\uFF1B\u7528\u4E86\u4EE3\u7406\u65F6\u68C0\u67E5 HTTPS_PROXY" : void 0
    });
  }
  try {
    const l = await d.login();
    if (!l.hasState) checks.push({ name: "\u590D\u65E6\u8D26\u53F7", status: "warn", detail: "\u8FD8\u6CA1\u6709\u767B\u5F55", fix: "\u8FD0\u884C fdu login" });
    else {
      checks.push(l.elearning === "ok" ? { name: "\u767B\u5F55\uFF1AeLearning", status: "ok", detail: "\u5DF2\u767B\u5F55" } : { name: "\u767B\u5F55\uFF1AeLearning", status: "fail", detail: `\u72B6\u6001\uFF1A${l.elearning}`, fix: "\u8FD0\u884C fdu login\uFF08\u767B\u5F55\u8FC7\u671F\u9700\u8981\u91CD\u65B0\u767B\u5F55\uFF09" });
      checks.push(l.jwfw === "ok" ? { name: "\u767B\u5F55\uFF1A\u6559\u52A1\u7CFB\u7EDF", status: "ok", detail: "\u5DF2\u767B\u5F55" } : { name: "\u767B\u5F55\uFF1A\u6559\u52A1\u7CFB\u7EDF", status: "warn", detail: `\u72B6\u6001\uFF1A${l.jwfw}`, fix: "\u8FD0\u884C fdu login --force \u91CD\u65B0\u767B\u5F55" });
      checks.push(l.webvpn ? { name: "\u767B\u5F55\uFF1AWebVPN", status: "ok", detail: "\u5DF2\u5EFA\u7ACB" } : { name: "\u767B\u5F55\uFF1AWebVPN", status: "warn", detail: "\u6CA1\u6709 WebVPN \u4F1A\u8BDD\uFF08\u53EA\u5728\u6821\u5916\u8BBF\u95EE\u6811\u6D1E\u65F6\u9700\u8981\uFF09", fix: "\u9700\u8981\u65F6\u8FD0\u884C fdu login --webvpn" });
    }
  } catch (e) {
    checks.push({ name: "\u590D\u65E6\u8D26\u53F7", status: "warn", detail: `\u67E5\u4E0D\u5230\u767B\u5F55\u72B6\u6001\uFF1A${String(e.message ?? e).slice(0, 120)}` });
  }
  if (d.library) {
    checks.push(d.library.loggedIn ? { name: "\u56FE\u4E66\u9986\u501F\u9605", status: "ok", detail: d.library.expiresAt ? `\u5DF2\u767B\u5F55\uFF08\u6709\u6548\u671F\u81F3 ${d.library.expiresAt}\uFF09` : "\u5DF2\u767B\u5F55" } : d.library.expired ? { name: "\u56FE\u4E66\u9986\u501F\u9605", status: "warn", detail: "\u767B\u5F55\u4EE4\u724C\u5DF2\u8FC7\u671F", fix: "\u8FD0\u884C fdu library login \u91CD\u65B0\u767B\u5F55" } : { name: "\u56FE\u4E66\u9986\u501F\u9605", status: "warn", detail: "\u6CA1\u6709\u767B\u5F55\uFF08\u4E0D\u67E5\u501F\u9605\u53EF\u4EE5\u5FFD\u7565\uFF09", fix: "\u8FD0\u884C fdu library login" });
  }
  checks.push(d.treehole ? { name: "\u6811\u6D1E\u8D26\u53F7", status: "ok", detail: "\u5DF2\u767B\u5F55" } : { name: "\u6811\u6D1E\u8D26\u53F7", status: "warn", detail: "\u6CA1\u6709\u767B\u5F55\uFF08\u4E0D\u7528\u6811\u6D1E\u3001\u86CB\u58F3\u8BFE\u8BC4\u53EF\u4EE5\u5FFD\u7565\uFF09", fix: "fdu hole login --email \u5B66\u53F7@m.fudan.edu.cn" });
  checks.push(d.mail ? { name: "\u5B66\u751F\u90AE\u7BB1", status: "ok", detail: "\u5DF2\u914D\u7F6E" } : { name: "\u5B66\u751F\u90AE\u7BB1", status: "warn", detail: "\u6CA1\u6709\u914D\u7F6E\uFF08\u4E0D\u67E5\u90AE\u4EF6\u53EF\u4EE5\u5FFD\u7565\uFF09", fix: "fdu mail setup --user \u5B66\u53F7@m.fudan.edu.cn" });
  return { healthy: !checks.some((c) => c.status === "fail"), checks };
}

// src/ops/relogin.ts
var RELOGIN_LOCKS = /* @__PURE__ */ new WeakMap();
function runLoginTask(ctx, attempt) {
  let task = RELOGIN_LOCKS.get(ctx.session);
  if (!task) {
    const p = attempt().catch(() => false).finally(() => {
      if (RELOGIN_LOCKS.get(ctx.session) === p) RELOGIN_LOCKS.delete(ctx.session);
    });
    RELOGIN_LOCKS.set(ctx.session, p);
    task = p;
  }
  if (!ctx.waitMs) return task;
  let timer;
  return Promise.race([task, new Promise((r) => {
    timer = setTimeout(() => r("pending"), ctx.waitMs);
  })]).finally(() => clearTimeout(timer));
}
function createAutoLogin(findOp2) {
  return function autoLogin2(ctx, e) {
    if (e instanceof NeedLoginError && ctx.session.hasState()) ctx.session.noteExpired();
    if (process.env.FDU_AUTO_LOGIN === "0") return Promise.resolve(false);
    const timeoutMs = (Number(process.env.FDU_LOGIN_WAIT) || 180) * 1e3;
    let attempt;
    if (e instanceof NeedLoginError) {
      const page = e.page;
      attempt = !ctx.session.hasState() || !page ? async () => {
        await login(ctx.session, { timeoutMs, onWaiting: ctx.log });
        return true;
      } : () => loginAt(ctx.session, page, { timeoutMs, onWaiting: ctx.log });
    } else if (e instanceof FduError && e.code === "NEED_LOGIN" && e.relogin) {
      const target = findOp2(e.relogin.op);
      if (target) attempt = async () => {
        ctx.log(`\u9700\u8981\u767B\u5F55\uFF08${target.name}\uFF09\uFF0C\u5DF2\u6253\u5F00\u6D4F\u89C8\u5668\u2026\u2026`);
        await target.run(ctx, e.relogin.args ?? {});
        return true;
      };
    }
    if (!attempt) return Promise.resolve(false);
    return runLoginTask(ctx, attempt);
  };
}

// src/ops/shared.ts
import { existsSync as existsSync3 } from "node:fs";
import { extname, isAbsolute, join as join3, relative, resolve } from "node:path";
import { z } from "zod";
function op(o) {
  return o;
}
var FLAGS = /* @__PURE__ */ new WeakSet();
var flag = (description) => {
  const schema = z.preprocess((v) => v === "true" ? true : v === "false" ? false : v, z.boolean()).optional().describe(description);
  FLAGS.add(schema);
  return schema;
};
var int = (description, min = 1, max = 1e3) => z.preprocess(
  // 命令行里 --days 后面忘了写数字时会变成 true：不能悄悄当成 1
  (v) => typeof v === "boolean" ? Number.NaN : v === "" ? void 0 : v,
  z.coerce.number({ error: "\u8981\u5199\u4E00\u4E2A\u6570\u5B57" }).int("\u8981\u5199\u6574\u6570").min(min).max(max)
).optional().describe(description);
var DAY = 864e5;
var REALTIME_TTL = 30 * 6e4;
var HOLE = "hole.json";
var NET2 = "net.json";
var MAIL = "mail.json";
var LIB_TOKEN = "library.json";
var shanghaiDate = (iso) => iso ? new Date(iso).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : void 0;
async function pool(items, n, fn) {
  const out = Array.from({ length: items.length });
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}
function safeTarget(dir, name) {
  const last = name.split(/[\\/]/).pop() ?? "";
  let clean3 = last.replace(/[:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "_").replace(/[. ]+$/, "").slice(0, 180) || "download";
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean3)) clean3 = `_${clean3}`;
  const ext = extname(clean3);
  const stem = clean3.slice(0, clean3.length - ext.length);
  let target = join3(dir, clean3);
  for (let i = 1; existsSync3(target); i++) target = join3(dir, `${stem} (${i})${ext}`);
  return target;
}
function outPath(ctx, out, fallback) {
  const target = resolve(ctx.cwd, out ?? fallback);
  const rel = relative(resolve(ctx.cwd), target);
  if (ctx.mcp && (rel.startsWith("..") || isAbsolute(rel))) throw new FduError("BAD_ARGS", `\u901A\u8FC7 MCP \u8C03\u7528\u65F6\u53EA\u80FD\u5199\u5230\u5F53\u524D\u76EE\u5F55\uFF08${ctx.cwd}\uFF09\u4E0B\u9762\u3002`, "\u53BB\u6389 out \u53C2\u6570\uFF0C\u6216\u8005\u5199\u6210\u5F53\u524D\u76EE\u5F55\u4E0B\u7684\u76F8\u5BF9\u8DEF\u5F84\u3002");
  return target;
}
var needPrompt = (ctx) => {
  if (!ctx.prompt) throw new FduError("NEED_TERMINAL", "\u8FD9\u4E2A\u64CD\u4F5C\u9700\u8981\u5728\u7EC8\u7AEF\u91CC\u8F93\u5165\u5BC6\u7801\uFF0CAI \u548C\u811A\u672C\u4E0D\u80FD\u4EE3\u66FF\u3002", "\u8BF7\u7528\u6237\u81EA\u5DF1\u6253\u5F00\u7EC8\u7AEF\u8FD0\u884C\u8FD9\u6761\u547D\u4EE4\u3002");
  return ctx.prompt;
};
var isFudanHost = (url) => {
  try {
    const h = new URL(url).hostname;
    return h === "fudan.edu.cn" || h.endsWith(".fudan.edu.cn");
  } catch {
    return false;
  }
};
function viaWebvpnAware(ctx, url, init) {
  return url.startsWith("https://webvpn.fudan.edu.cn/") ? ctx.session.browserFetch(url, init) : ctx.session.raw(url, init);
}
function libraryLoginState(ctx) {
  const saved = ctx.store.readJson(LIB_TOKEN);
  if (!saved?.token) return { loggedIn: false };
  const expired = !!saved.expiresAt && Date.parse(saved.expiresAt) < ctx.now();
  return { loggedIn: !expired, ...expired ? { expired: true } : {}, ...saved.expiresAt ? { expiresAt: saved.expiresAt } : {} };
}

// src/ops/auth.ts
function loginSummary(ctx) {
  const log = ctx.session.loginLog();
  if (!log?.lastLoginAt) return void 0;
  const lasted = log.lastedHours ?? [];
  return {
    lastLoginAt: log.lastLoginAt,
    lastLoginAgo: ago(log.lastLoginAt, ctx.now()),
    via: log.via,
    ...lasted.length ? { previousLoginsLastedHours: lasted, note: "\u4E4B\u524D\u51E0\u6B21\u767B\u5F55\u4ECE\u767B\u5F55\u5230\u53D1\u73B0\u8FC7\u671F\u5927\u7EA6\u8FC7\u4E86\u8FD9\u4E48\u591A\u5C0F\u65F6\uFF08\u5B66\u6821\u6CA1\u6709\u516C\u5F00\u6709\u6548\u671F\uFF0C\u8FD9\u662F\u5B9E\u9645\u89C2\u5BDF\uFF09" } : {}
  };
}
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
var AUTH_OPS = [
  op({
    name: "auth.login",
    summary: "\u767B\u5F55\u590D\u65E6\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\uFF1A\u6253\u5F00\u6D4F\u89C8\u5668\uFF0C\u4F60\u81EA\u5DF1\u8F93\u5165\u8D26\u53F7\u5BC6\u7801\u3001\u5B8C\u6210\u4E8C\u6B21\u9A8C\u8BC1\uFF1B\u4E4B\u540E eLearning\u3001\u6559\u52A1\u3001\u6821\u56ED\u5361\u7B49\u5171\u7528\u8FD9\u4E2A\u767B\u5F55\u3002\u4E5F\u652F\u6301 --cdp \u76F4\u63A5\u4ECE\u5DF2\u767B\u5F55\u590D\u65E6\u7684\u672C\u673A Chrome \u540C\u6B65 Cookie\u3002MCP \u91CC\u6700\u591A\u7B49 50 \u79D2\uFF1A\u7528\u6237\u8FD8\u6CA1\u5B8C\u6210\u65F6\u8FD4\u56DE pending\uFF0C\u7A97\u53E3\u4FDD\u6301\u6253\u5F00\uFF0C\u5B8C\u6210\u540E\u7528 auth_status \u786E\u8BA4\u3002",
    login: "none",
    effect: "auth",
    mcpOmit: ["force"],
    params: {
      webvpn: flag("\u987A\u4FBF\u5EFA\u7ACB WebVPN \u4F1A\u8BDD\uFF08\u6821\u5916\u8BBF\u95EE\u6811\u6D1E\u9700\u8981\uFF09"),
      force: flag("\u4E22\u5F03\u5DF2\u6709\u767B\u5F55\u72B6\u6001\uFF0C\u91CD\u65B0\u767B\u5F55"),
      url: z2.string().url().optional().describe("\u6253\u5F00\u8FD9\u4E2A\u9875\u9762\u5B8C\u6210\u767B\u5F55\u6216\u4E8C\u6B21\u9A8C\u8BC1\uFF08\u5982\u67D0\u4E9B\u9875\u9762\u8981\u6C42\u5FAE\u4FE1\u626B\u7801\uFF09\uFF0C\u56DE\u5230\u8FD9\u4E2A\u9875\u9762\u540E\u7A97\u53E3\u81EA\u52A8\u5173\u95ED"),
      cdp: z2.string().url().optional().describe("\u8FDE\u63A5\u5DF2\u6253\u5F00\u7684\u672C\u673A Chrome \u8C03\u8BD5\u7AEF\u53E3\uFF08\u5982 http://127.0.0.1:9222\uFF09\u76F4\u63A5\u540C\u6B65\u5176\u4E2D\u7684\u590D\u65E6\u767B\u5F55\u72B6\u6001\uFF0C\u514D\u53BB\u91CD\u65B0\u767B\u5F55")
    },
    examples: ["fdu login", "fdu login --webvpn", "fdu login --cdp http://127.0.0.1:9222", "fdu login --url https://my.fudan.edu.cn/simple_list/stqk"],
    async run(ctx, a) {
      if (a.cdp) {
        const imported = await ctx.session.importFromCdp(a.cdp);
        const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, "elearning"), platformStatus(ctx.session, "jwfw")]);
        return { loggedIn: elearningStatus === "ok" || jwfw === "ok", via: "cdp", cookies: imported.cookies, uis: { elearning: elearningStatus, jwfw }, stateFile: ctx.store.path("state.json") };
      }
      if (ctx.waitMs) {
        const r2 = await runLoginTask(ctx, async () => {
          if (a.url) {
            if (!ctx.session.hasState()) await login(ctx.session, { onWaiting: ctx.log });
            return loginAt(ctx.session, { url: a.url }, { onWaiting: ctx.log });
          }
          await login(ctx.session, { webvpn: a.webvpn, onWaiting: ctx.log });
          return true;
        });
        if (r2 === "pending") return { pending: true, message: "\u5DF2\u5728\u7528\u6237\u7535\u8111\u4E0A\u6253\u5F00\u767B\u5F55\u7A97\u53E3\uFF0C\u7B49\u7528\u6237\u5B8C\u6210\u767B\u5F55\u6216\u9A8C\u8BC1\uFF08\u7A97\u53E3\u4FDD\u6301\u6253\u5F00\uFF09\u3002\u5B8C\u6210\u540E\u8C03\u7528 auth_status \u786E\u8BA4\uFF0C\u6216\u76F4\u63A5\u91CD\u8BD5\u521A\u624D\u7684\u67E5\u8BE2\u3002" };
        if (!r2) throw new FduError("NEED_LOGIN", "\u6CA1\u6709\u5B8C\u6210\u767B\u5F55\u3002", "\u8BF7\u7528\u6237\u5728\u7EC8\u7AEF\u8FD0\u884C `fdu login`\u3002");
        return { loggedIn: true, stateFile: ctx.store.path("state.json") };
      }
      if (a.force) ctx.session.clear();
      if (a.url) {
        if (!ctx.session.hasState()) await login(ctx.session, { onWaiting: ctx.log });
        if (!await loginAt(ctx.session, { url: a.url }, { onWaiting: ctx.log })) throw new FduError("NEED_LOGIN", "\u6CA1\u6709\u5B8C\u6210\u767B\u5F55\u6216\u4E8C\u6B21\u9A8C\u8BC1\u3002", `\u91CD\u65B0\u8FD0\u884C \`fdu login --url ${a.url}\`\uFF0C\u6309\u9875\u9762\u63D0\u793A\u5B8C\u6210\u540E\u7B49\u7A97\u53E3\u81EA\u52A8\u5173\u95ED\u3002`);
        return { loggedIn: true, url: a.url, stateFile: ctx.store.path("state.json") };
      }
      const r = await login(ctx.session, { webvpn: a.webvpn, onWaiting: ctx.log });
      return { loggedIn: true, user: r.elearning.name, jwfw: r.jwfw, webvpn: r.webvpn, stateFile: ctx.store.path("state.json") };
    }
  }),
  op({
    name: "auth.status",
    summary: "\u5404\u7CFB\u7EDF\u7684\u767B\u5F55\u72B6\u6001\uFF08\u590D\u65E6\u8D26\u53F7\u3001WebVPN\u3001\u56FE\u4E66\u9986\u501F\u9605\u3001\u6811\u6D1E\u3001\u5B66\u751F\u90AE\u7BB1\uFF09\u3002",
    login: "none",
    effect: "read",
    cache: false,
    params: {},
    async run(ctx) {
      const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, "elearning"), platformStatus(ctx.session, "jwfw")]);
      return {
        uis: { elearning: elearningStatus, jwfw, webvpn: ctx.session.hasState() ? await webvpnAlive(ctx.session) : false },
        library: libraryLoginState(ctx),
        treehole: !!ctx.store.readJson(HOLE),
        mail: !!ctx.store.readJson(MAIL)?.user,
        login: loginSummary(ctx),
        profileDir: ctx.store.dir
      };
    }
  }),
  op({
    name: "auth.keepalive",
    summary: "\u8F7B\u91CF\u5237\u65B0\u590D\u65E6\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\u3001eLearning \u4E0E\u6559\u52A1\u4F1A\u8BDD\u5E76\u5C06\u7EED\u671F\u540E\u7684 Cookie \u5199\u56DE state.json\uFF08\u4E0D\u5F00\u6D4F\u89C8\u5668\uFF09\u3002\u914D\u5408\u6BCF\u5929\u5B9A\u65F6\u8FD0\u884C\u53EF\u957F\u671F\u4FDD\u6D3B\uFF0C\u5927\u5E45\u51CF\u5C11\u91CD\u65B0\u767B\u5F55\u6B21\u6570\u3002",
    login: "uis",
    effect: "read",
    cache: false,
    params: {},
    examples: ["fdu auth keepalive"],
    async run(ctx) {
      if (!ctx.session.hasState()) throw new FduError("NEED_LOGIN", "\u8FD8\u6CA1\u6709\u767B\u5F55\u590D\u65E6\u8D26\u53F7\uFF0C\u65E0\u6CD5\u4FDD\u6D3B\u3002", "\u5148\u8FD0\u884C `fdu login`\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF FDU_SESSION\u3002");
      await ctx.session.raw("https://id.fudan.edu.cn/idp/profile/SAML2/Redirect/SSO", { timeoutMs: 1e4, retries: 0 }).catch(() => void 0);
      const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, "elearning"), platformStatus(ctx.session, "jwfw")]);
      await ctx.session.save();
      const alive = elearningStatus === "ok" || jwfw === "ok";
      if (!alive) throw new FduError("NEED_LOGIN", "\u590D\u65E6\u8D26\u53F7\u4F1A\u8BDD\u5DF2\u8FC7\u671F\uFF0C\u65E0\u6CD5\u4FDD\u6D3B\u3002", "\u8FD0\u884C `fdu login` \u91CD\u65B0\u767B\u5F55\uFF0C\u6216\u5728\u5BBF\u4E3B\u673A\u91CD\u65B0 `fdu auth export` \u66F4\u65B0 FDU_SESSION\u3002");
      return { alive: true, uis: { elearning: elearningStatus, jwfw }, saved: true, at: new Date(ctx.now()).toISOString() };
    }
  }),
  op({
    name: "auth.export",
    summary: "\u5BFC\u51FA\u767B\u5F55\u72B6\u6001\uFF08\u590D\u65E6\u8D26\u53F7\u3001WebVPN\u3001\u56FE\u4E66\u9986\u3001\u6811\u6D1E\uFF1B\u4E0D\u542B\u90AE\u7BB1\u5BC6\u7801\uFF09\uFF0C\u5E26\u5230\u6CA1\u6709\u5C4F\u5E55\u7684\u7535\u8111\uFF08\u865A\u62DF\u673A\u3001\u670D\u52A1\u5668\uFF09\u4E0A\u7528 fdu auth import \u5BFC\u5165\u3002\u5BFC\u51FA\u7684\u6587\u672C\u80FD\u4EE3\u8868\u4F60\u767B\u5F55\u5B66\u6821\u7CFB\u7EDF\uFF0C\u53EA\u5728\u81EA\u5DF1\u7684\u8BBE\u5907\u4E4B\u95F4\u4F20\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    sensitive: true,
    cache: false,
    params: { out: z2.string().optional().describe("\u5199\u5230\u8FD9\u4E2A\u6587\u4EF6\u91CC\uFF08\u6743\u9650 600\uFF09\uFF0C\u4E0D\u5728\u5C4F\u5E55\u4E0A\u663E\u793A") },
    examples: ["fdu auth export", "fdu auth export --out fdu-session.txt"],
    async run(ctx, a) {
      const files = Object.fromEntries(TRANSFER_FILES.flatMap((name) => {
        const v = ctx.store.readJson(name);
        return v ? [[name, v]] : [];
      }));
      if (!files["state.json"]) throw new FduError("NEED_LOGIN", "\u8FD9\u53F0\u7535\u8111\u4E0A\u8FD8\u6CA1\u6709\u767B\u5F55\uFF0C\u6CA1\u6709\u53EF\u4EE5\u5BFC\u51FA\u7684\u3002", "\u5148\u8FD0\u884C `fdu login`\u3002");
      const token = packSession(files, ctx.now());
      const expiry = cookieExpiry(files["state.json"], ctx.now());
      const next = "\u5728\u53E6\u4E00\u53F0\u7535\u8111\u4E0A\u8FD0\u884C `fdu auth import`\uFF0C\u7C98\u8D34\u540E\u56DE\u8F66\uFF08\u6216 `fdu auth import --file <\u6587\u4EF6>`\uFF09\u3002";
      if (a.out) {
        const target = resolve2(ctx.cwd, a.out);
        if (existsSync4(target)) throw new FduError("BAD_ARGS", `${target} \u5DF2\u7ECF\u5B58\u5728\uFF0C\u4E0D\u8986\u76D6\u3002`, "\u6362\u4E00\u4E2A\u6587\u4EF6\u540D\u3002");
        writeFileSync2(target, `${token}
`, { mode: 384 });
        return { file: target, includes: Object.keys(files), cookieExpiry: expiry, next, warning: "\u8FD9\u4E2A\u6587\u4EF6\u80FD\u4EE3\u8868\u4F60\u767B\u5F55\u5B66\u6821\u7CFB\u7EDF\uFF1A\u4F20\u5B8C\u5C31\u5220\u6389\uFF0C\u4E0D\u8981\u53D1\u7ED9\u522B\u4EBA\u6216\u63D0\u4EA4\u5230\u4ED3\u5E93\u3002" };
      }
      return { token, includes: Object.keys(files), cookieExpiry: expiry, next, warning: "token \u80FD\u4EE3\u8868\u4F60\u767B\u5F55\u5B66\u6821\u7CFB\u7EDF\uFF1A\u53EA\u5728\u81EA\u5DF1\u7684\u8BBE\u5907\u4E4B\u95F4\u4F20\uFF0C\u4E0D\u8981\u53D1\u5230\u7FA4\u91CC\u3001\u804A\u5929\u8BB0\u5F55\u6216\u4EE3\u7801\u4ED3\u5E93\u3002" };
    }
  }),
  op({
    name: "auth.import",
    summary: "\u5BFC\u5165\u53E6\u4E00\u53F0\u7535\u8111\u4E0A fdu auth export \u5BFC\u51FA\u7684\u767B\u5F55\u72B6\u6001\uFF08\u4F1A\u8986\u76D6\u8FD9\u53F0\u4E0A\u5DF2\u6709\u7684\u590D\u65E6\u8D26\u53F7\u3001\u56FE\u4E66\u9986\u3001\u6811\u6D1E\u767B\u5F55\uFF09\u3002\u4E0D\u52A0\u53C2\u6570\u65F6\u63D0\u793A\u4F60\u7C98\u8D34\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: { file: z2.string().optional().describe("\u4ECE\u8FD9\u4E2A\u6587\u4EF6\u8BFB\uFF08fdu auth export --out \u5199\u7684\uFF09") },
    examples: ["fdu auth import", "fdu auth import --file fdu-session.txt", "cat fdu-session.txt | fdu auth import"],
    async run(ctx, a) {
      let text2;
      if (a.file) text2 = readFileSync3(resolve2(ctx.cwd, a.file), "utf8");
      else if (!process.stdin.isTTY) text2 = await readStdin();
      else text2 = await needPrompt(ctx)("\u7C98\u8D34 fdu auth export \u5BFC\u51FA\u7684\u5185\u5BB9\uFF08\u7C98\u8D34\u540E\u4E0D\u4F1A\u663E\u793A\uFF0C\u76F4\u63A5\u6309\u56DE\u8F66\uFF09\uFF1A", { hidden: true });
      let bundle;
      try {
        bundle = unpackSession(text2);
      } catch (e) {
        throw new FduError("BAD_ARGS", e.message);
      }
      for (const [name, value] of Object.entries(bundle.files)) ctx.store.writeJson(name, value);
      ctx.store.remove(NET2);
      ctx.session.noteLogin("import");
      const [elearningStatus, jwfw] = await Promise.all([platformStatus(ctx.session, "elearning"), platformStatus(ctx.session, "jwfw")]).catch(() => ["unknown", "unknown"]);
      return {
        imported: Object.keys(bundle.files),
        exportedAt: bundle.exportedAt,
        exportedAgo: ago(bundle.exportedAt, ctx.now()),
        uis: { elearning: elearningStatus, jwfw },
        cookieExpiry: cookieExpiry(bundle.files["state.json"], ctx.now()),
        ...elearningStatus === "ok" ? {} : { note: "\u5BFC\u5165\u4E86\uFF0C\u4F46 eLearning \u663E\u793A\u6CA1\u6709\u767B\u5F55\uFF1A\u5BFC\u51FA\u7684\u767B\u5F55\u53EF\u80FD\u5DF2\u7ECF\u8FC7\u671F\uFF0C\u5728\u539F\u6765\u7684\u7535\u8111\u4E0A\u91CD\u65B0 fdu login \u518D\u5BFC\u51FA\u4E00\u6B21\u3002" }
      };
    }
  }),
  op({
    name: "auth.logout",
    summary: "\u5220\u9664\u672C\u673A\u4FDD\u5B58\u7684\u590D\u65E6\u8D26\u53F7\u767B\u5F55\u72B6\u6001\uFF08\u6811\u6D1E\u3001\u90AE\u7BB1\u5206\u522B\u7528 fdu hole logout\u3001fdu mail forget\uFF09\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: {},
    async run(ctx) {
      ctx.store.remove(LIB_TOKEN);
      ctx.store.remove(NET2);
      return { removed: ctx.session.clear(), cacheCleared: ctx.cache?.clear() ?? 0 };
    }
  }),
  op({
    name: "auth.doctor",
    summary: "\u68C0\u67E5\u8FD0\u884C\u73AF\u5883\uFF1ANode.js\u3001\u6D4F\u89C8\u5668\u3001\u914D\u7F6E\u76EE\u5F55\u3001\u80FD\u4E0D\u80FD\u8FDE\u4E0A\u5404\u4E2A\u5B66\u6821\u7CFB\u7EDF\u3001\u5404\u8D26\u53F7\u7684\u767B\u5F55\u72B6\u6001\uFF0C\u6BCF\u9879\u7ED9\u51FA\u4FEE\u590D\u5EFA\u8BAE\uFF08\u7ED3\u679C\u91CC\u6CA1\u6709\u8D26\u53F7\u548C Cookie\uFF0C\u53EF\u4EE5\u76F4\u63A5\u53D1\u7ED9\u522B\u4EBA\u5E2E\u5FD9\u770B\uFF09\u3002",
    login: "none",
    effect: "read",
    cache: false,
    params: {},
    examples: ["fdu doctor"],
    async run(ctx) {
      return runDoctor({
        nodeVersion: process.version,
        platform: process.platform,
        configDir: ctx.store.dir,
        configDirState: () => {
          try {
            mkdirSync2(ctx.store.dir, { recursive: true, mode: 448 });
            accessSync(ctx.store.dir, fsConstants.W_OK);
            return { writable: true, mode: statSync3(ctx.store.dir).mode };
          } catch {
            return { writable: false };
          }
        },
        corrupted: () => {
          for (const f of ["state.json", "mail.json", "hole.json", "library.json"]) ctx.store.readJson(f);
          return [...new Set(ctx.store.corrupted)];
        },
        secretFiles: () => ["state.json", "mail.json", "hole.json", "library.json"].flatMap((name) => {
          try {
            return [{ name, mode: statSync3(ctx.store.path(name)).mode }];
          } catch {
            return [];
          }
        }),
        browser: () => ctx.session.probeBrowser(),
        reach: async (url) => {
          const r = await ctx.session.raw(url, { timeoutMs: 3e4, retries: 1 });
          return { status: r.status, url: r.url };
        },
        login: async () => {
          const hasState = ctx.session.hasState();
          if (!hasState) return { hasState, elearning: "need_login", jwfw: "need_login", webvpn: false };
          const [elearningStatus, jwfw, webvpn] = await Promise.all([platformStatus(ctx.session, "elearning"), platformStatus(ctx.session, "jwfw"), webvpnAlive(ctx.session)]);
          return { hasState, elearning: elearningStatus, jwfw, webvpn };
        },
        library: libraryLoginState(ctx),
        treehole: !!ctx.store.readJson(HOLE),
        mail: !!ctx.store.readJson(MAIL)?.user,
        proxy: proxyFromEnv()?.server
      });
    }
  }),
  op({
    name: "dev.capture",
    summary: "\u5F00\u53D1\u65B0\u529F\u80FD\u7528\uFF1A\u6253\u5F00\u6D4F\u89C8\u5668\uFF08\u5E26\u7740\u590D\u65E6\u8D26\u53F7\u767B\u5F55\u72B6\u6001\uFF09\uFF0C\u4F60\u5728\u91CC\u9762\u64CD\u4F5C\u67D0\u4E2A\u5B66\u6821\u7CFB\u7EDF\u7684\u9875\u9762\uFF0C\u5173\u6389\u7A97\u53E3\u540E\u628A\u9875\u9762\u7528\u5230\u7684\u63A5\u53E3\u7ED3\u6784\u5B58\u6210\u6587\u4EF6\u2014\u2014\u53EA\u6709\u5730\u5740\u3001\u53C2\u6570\u540D\u3001\u8FD4\u56DE\u7684\u5B57\u6BB5\u540D\u548C\u7C7B\u578B\u3001\u8868\u683C\u5217\u540D\uFF0C\u4E0D\u542B\u59D3\u540D\u3001\u5B66\u53F7\u3001\u91D1\u989D\u7B49\u4EFB\u4F55\u5177\u4F53\u5185\u5BB9\uFF0C\u53EF\u4EE5\u76F4\u63A5\u53D1\u7ED9\u5F00\u53D1\u8005\u3002",
    login: "none",
    effect: "local-write",
    mcp: false,
    cache: false,
    params: {
      url: z2.string().url().describe("\u4ECE\u54EA\u4E2A\u9875\u9762\u5F00\u59CB\uFF0C\u5982 https://fdjwgl.fudan.edu.cn/student/home"),
      out: z2.string().optional().describe("\u7ED3\u679C\u4FDD\u5B58\u5230\u54EA\u91CC\uFF0C\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\u7684 fdu-capture-\u65F6\u95F4.json"),
      minutes: int("\u6700\u591A\u5F55\u591A\u4E45\uFF08\u5206\u949F\uFF09\uFF0C\u9ED8\u8BA4 10", 1, 60),
      keepQuery: flag("\u4FDD\u7559\u67E5\u8BE2\u53C2\u6570\u7684\u503C\uFF08\u5982\u7FFB\u9875\u53C2\u6570\u7684\u683C\u5F0F\uFF1B\u4EE4\u724C\u548C\u957F\u6570\u5B57\u4F1A\u906E\u6389\uFF0C\u53D1\u51FA\u524D\u8BF7\u81EA\u5DF1\u770B\u4E00\u904D\uFF09"),
      html: z2.string().min(1).optional().describe("\u53E6\u5916\u4FDD\u5B58\u5730\u5740\u91CC\u5305\u542B\u8FD9\u6BB5\u6587\u5B57\u7684\u7F51\u9875\u7684\u539F\u59CB HTML\uFF08\u5982 day.asp\uFF09\uFF0CIP\u3001\u4EE4\u724C\u3001\u957F\u6570\u5B57\u4F1A\u906E\u6389")
    },
    examples: ["fdu dev capture --url https://fdjwgl.fudan.edu.cn/student/home"],
    async run(ctx, a) {
      const calls = [];
      const pages = [];
      ctx.log("\u5DF2\u6253\u5F00\u6D4F\u89C8\u5668\uFF1A\u8BF7\u70B9\u5230\u8981\u505A\u7684\u529F\u80FD\u9875\u9762\uFF0C\u67E5\u8BE2\u4E00\u4E24\u6B21\uFF0C\u7136\u540E\u5173\u6389\u6D4F\u89C8\u5668\u7A97\u53E3\u3002");
      await ctx.session.record(a.url, async (r) => {
        if (a.html && /html/.test(r.contentType) && r.status === 200) {
          try {
            const u = new URL(r.url);
            if (`${u.pathname}${u.search}`.includes(a.html) && pages.length < 10) pages.push({ path: u.pathname.split("/").pop() || "page", html: sanitizeHtml(await r.body()) });
          } catch {
          }
        }
        const c = await describeCall(r, { keepQuery: a.keepQuery });
        if (c) calls.push(c);
      }, (a.minutes ?? 10) * 6e4);
      const result = dedupe(calls).filter((c) => !/google|baidu|cnzz|analytics/i.test(c.endpoint));
      const stamp2 = new Date(ctx.now()).toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const target = resolve2(ctx.cwd, a.out ?? `fdu-capture-${stamp2}.json`);
      mkdirSync2(dirname2(target), { recursive: true });
      const path = safeTarget(dirname2(target), basename(target));
      writeFileSync2(path, JSON.stringify({ startUrl: a.url.split("?")[0], capturedAt: new Date(ctx.now()).toISOString(), calls: result }, null, 2));
      const htmlFiles = pages.map((p, i) => {
        const file = safeTarget(dirname2(path), `${basename(path).replace(/\.json$/i, "")}.${i + 1}.${p.path.replace(/[^\w.-]/g, "_")}.html`);
        writeFileSync2(file, p.html);
        return file;
      });
      if (a.html && !htmlFiles.length) ctx.log(`\u6CA1\u6709\u9047\u5230\u5730\u5740\u91CC\u5305\u542B\u300C${a.html}\u300D\u7684\u7F51\u9875\uFF0C\u6CA1\u6709\u4FDD\u5B58 HTML\u3002`);
      return { path, calls: result.length, ...htmlFiles.length ? { htmlFiles } : {}, endpoints: result.map((c) => `${c.method} ${c.endpoint}`).slice(0, 50) };
    }
  }),
  op({
    name: "cache.clear",
    summary: "\u5220\u9664\u672C\u673A\u7F13\u5B58\u7684\u67E5\u8BE2\u7ED3\u679C\uFF08\u9000\u51FA\u767B\u5F55\u65F6\u4E5F\u4F1A\u81EA\u52A8\u5220\u9664\uFF09\u3002",
    login: "none",
    effect: "local-write",
    mcp: false,
    cache: false,
    params: {},
    async run(ctx) {
      return { removed: ctx.cache?.clear() ?? 0 };
    }
  })
];

// src/ops/campus.ts
import { z as z3 } from "zod";

// src/services/dorm.ts
var ZLAPP_SSO = "https://zlapp.fudan.edu.cn/a_fudanzlapp/api/sso/index?sso=1";
var ZLAPP_ELEC = "https://zlapp.fudan.edu.cn/fudanelec/wap/default/info";
function parseElectricity(body3) {
  let data;
  try {
    data = JSON.parse(body3);
  } catch {
    throw new Error("\u7535\u91CF\u7CFB\u7EDF\u8FD4\u56DE\u7684\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\u3002");
  }
  if (Number(data.e) !== 0 || !data.d) throw new Error(data.m ? `\u7535\u91CF\u7CFB\u7EDF\uFF1A${data.m}` : "\u7535\u91CF\u7CFB\u7EDF\u6CA1\u6709\u8FD4\u56DE\u5BBF\u820D\u4FE1\u606F\uFF08\u53EF\u80FD\u6CA1\u6709\u7ED1\u5B9A\u5BBF\u820D\uFF09\u3002");
  const d = data.d;
  const num4 = (v) => v === null || v === void 0 || v === "" ? void 0 : Number(v);
  const remaining = num4(d.fj_surplus);
  if (remaining === void 0 || !Number.isFinite(remaining)) throw new Error("\u7535\u91CF\u7CFB\u7EDF\u6CA1\u6709\u8FD4\u56DE\u5269\u4F59\u7535\u91CF\u3002");
  return {
    room: [d.xq, d.ssmc, d.fjmc].filter((x) => x !== null && x !== void 0 && x !== "").join(" "),
    remainingKwh: remaining,
    usedKwh: num4(d.fj_used),
    totalKwh: num4(d.fj_all),
    updatedAt: typeof d.fj_update_time === "string" ? d.fj_update_time : void 0
  };
}
var zlappReady = (u) => {
  try {
    const x = new URL(u);
    return x.hostname === "zlapp.fudan.edu.cn" && !x.pathname.includes("/uc/wap/login") && !x.pathname.includes("/sso/");
  } catch {
    return false;
  }
};
async function readZlapp(reader, url, init) {
  const notLoggedIn = (r) => /\/uc\/wap\/login/.test(r.url) || /<html/i.test(r.text.slice(0, 300));
  await reader.getText(ZLAPP_SSO).catch(() => void 0);
  const get = async () => {
    try {
      return await reader.getText(url, init);
    } catch (e) {
      if (e instanceof NeedLoginError && reader.render) return { url, status: 401, text: "<html>" };
      throw e;
    }
  };
  let res = await get();
  if (notLoggedIn(res) && reader.render) {
    await reader.render(ZLAPP_SSO, (_html, u) => zlappReady(u));
    res = await get();
  }
  if (notLoggedIn(res)) throw new NeedLoginError("jwfw", void 0, { url: ZLAPP_SSO, done: zlappReady });
  return res.text;
}
async function readElectricity(reader) {
  return parseElectricity(await readZlapp(reader, ZLAPP_ELEC));
}

// src/services/bus.ts
var BUS_URL = "https://zlapp.fudan.edu.cn/fudanbus/wap/default/lists";
var hhmm = (v) => {
  const m = /^(\d{1,2})[.:：](\d{2})$/.exec(String(v ?? "").trim());
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
};
var campus = (v) => String(v ?? "").trim().replace(/校区$/, "");
function parseBus(body3) {
  let data;
  try {
    data = JSON.parse(body3);
  } catch {
    throw new Error("\u6821\u8F66\u7CFB\u7EDF\u8FD4\u56DE\u7684\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\u3002");
  }
  if (Number(data.e) !== 0 || !Array.isArray(data.d?.data)) throw new Error(typeof data.m === "string" && data.m ? `\u6821\u8F66\u7CFB\u7EDF\uFF1A${data.m}` : "\u6821\u8F66\u7CFB\u7EDF\u6CA1\u6709\u8FD4\u56DE\u65F6\u523B\u8868\u3002");
  const trips = [];
  for (const route of data.d.data) {
    if (!Array.isArray(route?.lists)) continue;
    for (const raw of route.lists) {
      const a = campus(raw.start), b = campus(raw.end);
      if (!a || !b) continue;
      const st = hhmm(raw.stime), et = hhmm(raw.etime);
      if (st) trips.push({ from: a, to: b, departAt: st });
      if (et) trips.push({ from: b, to: a, departAt: et });
    }
  }
  const seen = /* @__PURE__ */ new Set();
  return trips.filter((t) => {
    const k = `${t.from}|${t.to}|${t.departAt}`;
    return !seen.has(k) && !!seen.add(k);
  }).sort((x, y) => x.departAt.localeCompare(y.departAt) || x.from.localeCompare(y.from));
}
function filterBus(trips, opts) {
  const hit = (name, q) => !q || name.includes(campus(q));
  return trips.filter((t) => hit(t.from, opts.from) && hit(t.to, opts.to));
}
async function readBus(reader, holiday) {
  const text2 = await readZlapp(reader, BUS_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: `holiday=${holiday ? 1 : 0}`
  });
  return parseBus(text2);
}

// src/services/calendar.ts
var SEMESTERS = [
  {
    name: "2026-2027\u5B66\u5E741\u5B66\u671F",
    week0Sunday: "2026-08-30",
    end: "2027-01-09",
    phases: [
      { weeks: [0], note: "\u62A5\u5230\u3001\u5165\u5B66\u6559\u80B2\u3001\u8865\u8003\u4E0E\u6CE8\u518C" },
      { weeks: [1, 2], note: "\u5F00\u5B66\u521D\uFF08\u6309\u60EF\u4F8B\u4E3A\u9009\u8BFE\u8C03\u6574\u671F\uFF09" },
      { weeks: [8, 9], note: "\u671F\u4E2D\uFF08\u6309\u60EF\u4F8B\uFF09" },
      { weeks: [16], note: "\u901A\u8BC6\u6559\u80B2\u8BFE\u7A0B\u8003\u8BD5" },
      { weeks: [17, 18], note: "\u505C\u8BFE\u8003\u8BD5\u5468" }
    ],
    holidays: [
      { from: "2026-09-25", to: "2026-09-25", note: "\u4E2D\u79CB\u8282\uFF08\u4EE5\u5B66\u6821\u901A\u77E5\u4E3A\u51C6\uFF09", tentative: true },
      { from: "2026-10-01", to: "2026-10-07", note: "\u56FD\u5E86\u8282\uFF08\u4EE5\u5B66\u6821\u901A\u77E5\u4E3A\u51C6\uFF09", tentative: true },
      { from: "2027-01-01", to: "2027-01-01", note: "\u5143\u65E6\uFF08\u4EE5\u5B66\u6821\u901A\u77E5\u4E3A\u51C6\uFF09", tentative: true }
    ]
  },
  {
    name: "2026-2027\u5B66\u5E742\u5B66\u671F",
    week0Sunday: "2027-02-14",
    end: "2027-06-26",
    phases: [
      { weeks: [0], note: "\u8865\u8003\u4E0E\u6CE8\u518C" },
      { weeks: [1, 2], note: "\u5F00\u5B66\u521D\uFF08\u6309\u60EF\u4F8B\u4E3A\u9009\u8BFE\u8C03\u6574\u671F\uFF09" },
      { weeks: [8, 9], note: "\u671F\u4E2D\uFF08\u6309\u60EF\u4F8B\uFF09" },
      { weeks: [16], note: "\u901A\u8BC6\u6559\u80B2\u8BFE\u7A0B\u8003\u8BD5" },
      { weeks: [17, 18], note: "\u505C\u8BFE\u8003\u8BD5\u5468" }
    ],
    holidays: [
      { from: "2027-04-05", to: "2027-04-05", note: "\u6E05\u660E\u8282\uFF08\u4EE5\u5B66\u6821\u901A\u77E5\u4E3A\u51C6\uFF09", tentative: true },
      { from: "2027-05-01", to: "2027-05-05", note: "\u52B3\u52A8\u8282\uFF08\u4EE5\u5B66\u6821\u901A\u77E5\u4E3A\u51C6\uFF09", tentative: true },
      { from: "2027-05-14", to: "2027-05-14", note: "\u6821\u7530\u5F84\u8FD0\u52A8\u4F1A\uFF0C\u505C\u8BFE\u4E00\u5929" },
      { from: "2027-06-09", to: "2027-06-09", note: "\u7AEF\u5348\u8282\uFF08\u4EE5\u5B66\u6821\u901A\u77E5\u4E3A\u51C6\uFF09", tentative: true }
    ]
  }
];
var DAY2 = 864e5;
var WEEKDAY = ["", "\u5468\u4E00", "\u5468\u4E8C", "\u5468\u4E09", "\u5468\u56DB", "\u5468\u4E94", "\u5468\u516D", "\u5468\u65E5"];
function shanghaiDay(t = Date.now()) {
  return new Date(+t + 8 * 36e5).toISOString().slice(0, 10);
}
function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY2).toISOString().slice(0, 10);
}
function weekdayOf(day) {
  const d = (/* @__PURE__ */ new Date(`${day}T00:00:00Z`)).getUTCDay();
  return d === 0 ? 7 : d;
}
function sundayOf(day) {
  return addDays(day, -(/* @__PURE__ */ new Date(`${day}T00:00:00Z`)).getUTCDay());
}
function shanghaiTime(day, hhmm2) {
  return new Date(Date.parse(`${day}T${hhmm2}:00+08:00`)).toISOString();
}
function week0SundayFor(semester) {
  const known = SEMESTERS.find((s) => semester.name && s.name === semester.name.replace(/\s+/g, ""));
  if (known) return known.week0Sunday;
  if (semester.startDate && /^\d{4}-\d{2}-\d{2}$/.test(semester.startDate)) return addDays(sundayOf(semester.startDate), -7);
  return void 0;
}
function weekInfo(day, jw) {
  const weekday = weekdayOf(day);
  const base = { date: day, weekday, weekdayName: WEEKDAY[weekday] };
  const known = SEMESTERS.find((s) => day >= s.week0Sunday && day <= s.end);
  if (known) {
    const week = Math.floor((Date.parse(day) - Date.parse(known.week0Sunday)) / DAY2 / 7);
    const holiday = known.holidays.find((h) => day >= h.from && day <= h.to)?.note;
    const note = known.phases.find((p) => p.weeks.includes(week))?.note;
    return { ...base, semester: known.name, week, weekSunday: sundayOf(day), holiday, note, source: "calendar" };
  }
  const w0 = jw && week0SundayFor(jw);
  if (w0 && day >= w0) {
    const week = Math.floor((Date.parse(day) - Date.parse(w0)) / DAY2 / 7);
    if (week <= 20) return { ...base, semester: jw?.name, week, weekSunday: sundayOf(day), source: "jw" };
  }
  return { ...base, source: "none" };
}
function dateOfWeek(week0Sunday, week, weekday) {
  return addDays(week0Sunday, week * 7 + weekday % 7);
}
function holidayOn(day) {
  for (const s of SEMESTERS) {
    const h = s.holidays.find((x) => day >= x.from && day <= x.to);
    if (h) return h.note;
  }
  return void 0;
}

// src/services/campus-life.ts
import { load as load2 } from "cheerio";
var LIBRARY_URL = "https://mlibrary.fudan.edu.cn/api/common/h5/getspaceseat";
var CARD_URL = "https://ecard.fudan.edu.cn/epay/myepay/index";
function parseLibrary(body3) {
  let data;
  try {
    data = JSON.parse(body3);
  } catch {
    throw new Error("\u56FE\u4E66\u9986\u63A5\u53E3\u8FD4\u56DE\u7684\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\u3002");
  }
  if (String(data?.code) !== "1" || !Array.isArray(data.data)) throw new Error("\u56FE\u4E66\u9986\u4EBA\u6570\u6682\u65F6\u67E5\u4E0D\u5230\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002");
  const num4 = (v) => typeof v === "number" || typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : null;
  return data.data.flatMap((x) => {
    const r = x;
    const name = typeof r.campusName === "string" ? r.campusName.trim() : "";
    if (!name) return [];
    return [{ name, inside: num4(r.inNum), remaining: num4(r.canInNumb), openTime: typeof r.libraryOpenTime === "string" && r.libraryOpenTime.trim() ? r.libraryOpenTime.trim() : void 0 }];
  });
}
async function readLibrary(post) {
  const res = await post(LIBRARY_URL);
  if (res.status >= 400) throw new Error(`\u56FE\u4E66\u9986\u63A5\u53E3\u8FD4\u56DE ${res.status}`);
  return parseLibrary(res.text);
}
function parseCardBalance(html) {
  const $ = load2(html);
  const candidates = [
    $(".payway-box-bottom-item p").first().text(),
    $('[class*="balance"]').first().text()
  ].map((t) => t.replace(/\s/g, ""));
  for (const text2 of candidates) {
    const m = /^(?:[¥￥]|CNY|RMB|余额[:：]?)?(-?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|-?\d+(?:\.\d{1,2})?)元?$/i.exec(text2);
    if (m) return Number(m[1].replace(/,/g, ""));
  }
  throw new Error("\u6CA1\u6709\u5728\u6821\u56ED\u5361\u9875\u9762\u4E0A\u627E\u5230\u4F59\u989D\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002");
}
async function readCardBalance(reader) {
  const ready = (html2) => /payway-box-bottom-item|balance/.test(html2);
  let html = (await reader.getText(CARD_URL)).text;
  if (!ready(html) && reader.render) html = await reader.render(CARD_URL, ready);
  return parseCardBalance(html);
}

// src/services/canteen.ts
var CANTEEN_URL = "https://my.fudan.edu.cn/simple_list/stqk";
var CAMPUSES = ["\u90AF\u90F8", "\u67AB\u6797", "\u6C5F\u6E7E", "\u5F20\u6C5F"];
var text = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
function arrays(script) {
  const out = [];
  for (const m of script.matchAll(/\[[^[\]]*\]/g)) {
    try {
      const v = JSON.parse(m[0].replace(/\\n/g, " ").replace(/'/g, '"'));
      if (Array.isArray(v)) out.push(v);
    } catch {
    }
  }
  return out;
}
var num = (v) => v === "" || v === null || v === void 0 || !Number.isFinite(Number(v)) ? null : Number(v);
function parseCanteen(html) {
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  for (const script of scripts) {
    const list2 = arrays(script);
    const count = (x) => {
      const n = num(x);
      return n !== null && Number.isInteger(n) && n >= 0;
    };
    const isTriple = (i) => {
      const [names, cur, max] = list2.slice(i, i + 3);
      return i + 2 < list2.length && names.length > 0 && names.every((x) => typeof x === "string" && /[\u4e00-\u9fff]/.test(x)) && cur.length === names.length && max.length === names.length && cur.every(count) && max.every((x) => x === "" || count(x));
    };
    const first2 = list2.findIndex((_, i) => isTriple(i));
    if (first2 < 0) continue;
    const campuses = [];
    for (let i = first2, n = 0; isTriple(i); i += 3, n++) {
      const [names, cur, max] = list2.slice(i, i + 3);
      campuses.push({
        campus: CAMPUSES[n] ?? `\u533A\u57DF ${n + 1}`,
        canteens: names.map((name, k) => {
          const current = num(cur[k]), capacity = num(max[k]);
          return { name: String(name).replace(/\s+/g, " ").trim(), current, capacity, ratio: capacity ? Math.round(current / capacity * 100) / 100 : null };
        })
      });
    }
    return { open: true, campuses };
  }
  const note = text(html);
  if (/仅/.test(note)) return { open: false, note: note.slice(0, 200), campuses: [] };
  throw new Error("\u6CA1\u6709\u5728\u98DF\u5802\u60C5\u51B5\u9875\u9762\u4E0A\u627E\u5230\u4EBA\u6570\u6570\u636E\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002");
}
async function readCanteen(reader) {
  const ready = (html2, url) => {
    try {
      if (new URL(url).hostname !== new URL(CANTEEN_URL).hostname) return false;
      parseCanteen(html2);
      return true;
    } catch {
      return false;
    }
  };
  let html = "";
  try {
    const r = await reader.getText(CANTEEN_URL);
    html = r.text;
    if (!ready(html, r.url)) html = "";
  } catch (e) {
    if (!(e instanceof NeedLoginError) || !reader.render) throw e;
  }
  if (!html && reader.render) {
    let landed = "";
    html = await reader.render(CANTEEN_URL, (h, u) => {
      landed = u;
      return ready(h, u);
    });
    try {
      if (new URL(landed).hostname !== new URL(CANTEEN_URL).hostname) throw new Error();
    } catch {
      throw new Error("\u6CA1\u80FD\u6253\u5F00\u98DF\u5802\u4EBA\u6570\u9875\u9762\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5\u3002");
    }
  }
  return parseCanteen(html);
}

// src/services/ecard.ts
import { load as load3 } from "cheerio";
var ECARD = "https://ecard.fudan.edu.cn";
var CONSUME_INDEX = `${ECARD}/epay/consume/index`;
var CONSUME_QUERY = `${ECARD}/epay/consume/query`;
var INCOME = /充值|退款|补助|转入|圈存|返还|冲正|撤销/;
var DT = /(\d{4})[.\-/年](\d{1,2})[.\-/月](\d{1,2})日?\s*(?:(\d{1,2}):(\d{2})(?::(\d{2}))?)?/;
var TIME_ONLY = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
var shanghaiIso = (y, mo, d, h = "0", mi = "0", s = "0") => new Date(Date.UTC(+y, +mo - 1, +d, +h - 8, +mi, +s)).toISOString();
function parseCsrf(html) {
  return load3(html)('meta[name="_csrf"]').attr("content")?.trim() || void 0;
}
function parseConsumePage(body3) {
  const inner = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(body3)?.[1] ?? body3;
  const $ = load3(inner);
  const pageText = $.root().text().replace(/\s+/g, "");
  const pages = /\d+\/(\d+)页/.exec(pageText)?.[1];
  const records = [];
  $("tr").each((_, tr) => {
    const cells = $(tr).find("td").map((_i, td) => $(td).text().replace(/ /g, " ").replace(/\s+/g, " ").trim()).get();
    if (cells.length < 4) return;
    let rest = cells;
    const m = DT.exec(cells[0]);
    if (!m) return;
    const [, y, mo, d] = m;
    let [h, mi, sec] = [m[4] ?? "0", m[5] ?? "0", m[6] ?? "0"];
    const t = m[4] === void 0 ? TIME_ONLY.exec(cells[1]) : null;
    if (t) {
      [h, mi, sec] = [t[1], t[2], t[3] ?? "0"];
      rest = [cells[0], ...cells.slice(2)];
    }
    const type = rest[1] ?? "";
    const merchant = rest[2] ?? "";
    const rawAmount = (rest[3] ?? "").replace(/[,，¥￥元\s]/g, "");
    const num4 = /[-+]?\d+(?:\.\d+)?/.exec(rawAmount)?.[0];
    if (num4 === void 0) return;
    const value = Math.abs(Number(num4));
    const signed = num4.startsWith("-") ? -value : num4.startsWith("+") ? value : INCOME.test(type) ? value : -value;
    records.push({ time: shanghaiIso(y, mo, d, h, mi, sec), type, merchant, amount: Math.round(signed * 100) / 100 });
  });
  return { records, pages: pages ? Number(pages) : void 0 };
}
var pad = (n) => String(n).padStart(2, "0");
var ymd = (t) => {
  const d = new Date(t + 8 * 36e5);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
async function readCardRecords(reader, range2, opts = {}) {
  let index = await reader.getText(CONSUME_INDEX);
  let csrf = parseCsrf(index.text);
  if (!csrf && reader.render) {
    await reader.render(CONSUME_INDEX, (html) => !!parseCsrf(html));
    index = await reader.getText(CONSUME_INDEX);
    csrf = parseCsrf(index.text);
  }
  if (!csrf) {
    if (/uis\.fudan|id\.fudan|统一身份认证/.test(index.url + index.text.slice(0, 2e3))) throw new NeedLoginError("jwfw", void 0, { url: CONSUME_INDEX });
    throw new FduError("FORMAT_CHANGED", "\u6CA1\u6709\u5728\u6821\u56ED\u5361\u6D88\u8D39\u67E5\u8BE2\u9875\u4E0A\u627E\u5230\u67E5\u8BE2\u5165\u53E3\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002");
  }
  const maxPages = opts.maxPages ?? 30;
  const all = [];
  let pages = 1;
  let truncated = false;
  for (let page = 1; page <= pages; page++) {
    if (page > maxPages) {
      truncated = true;
      break;
    }
    const body3 = new URLSearchParams({
      aaxmlrequest: "true",
      pageNo: String(page),
      tabNo: "1",
      "pager.offset": "10",
      tradename: "",
      starttime: range2.from,
      endtime: range2.to,
      timetype: "1",
      _tradedirect: "on",
      _csrf: csrf
    }).toString();
    const res = await reader.getText(CONSUME_QUERY, {
      method: "POST",
      body: body3,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/xml", Origin: ECARD, Referer: CONSUME_INDEX }
    });
    if (res.status >= 400) throw new FduError("UPSTREAM", `\u6821\u56ED\u5361\u7CFB\u7EDF\u8FD4\u56DE ${res.status}`);
    const r = parseConsumePage(res.text);
    if (page === 1 && r.pages) pages = r.pages;
    if (!r.records.length) break;
    all.push(...r.records);
    if (!r.pages && page === pages) pages++;
  }
  const seen = /* @__PURE__ */ new Set();
  const records = all.filter((x) => {
    const k = `${x.time}|${x.merchant}|${x.amount}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => b.time.localeCompare(a.time));
  return { records, truncated };
}
function cardRange(now, opts) {
  const to = opts.to ?? ymd(now);
  const from = opts.from ?? ymd(Date.parse(`${to}T12:00:00+08:00`) - ((opts.days ?? 7) - 1) * 864e5);
  if (from > to) throw new FduError("BAD_ARGS", "\u5F00\u59CB\u65E5\u671F\u4E0D\u80FD\u665A\u4E8E\u7ED3\u675F\u65E5\u671F\u3002");
  return { from, to };
}
function mealOf(iso) {
  const h = new Date(Date.parse(iso) + 8 * 36e5).getUTCHours();
  return h >= 5 && h < 10 ? "\u65E9\u9910" : h < 15 && h >= 10 ? "\u5348\u9910" : h >= 15 && h < 21 ? "\u665A\u9910" : "\u591C\u5BB5";
}
function summarize(records) {
  const round = (n) => Math.round(n * 100) / 100;
  const spend = records.filter((r) => r.amount < 0);
  const byMerchant = /* @__PURE__ */ new Map();
  const byDay = /* @__PURE__ */ new Map();
  const byMeal = /* @__PURE__ */ new Map();
  for (const r of spend) {
    const m = byMerchant.get(r.merchant) ?? { spent: 0, count: 0 };
    m.spent -= r.amount;
    m.count++;
    byMerchant.set(r.merchant, m);
    const day = ymd(Date.parse(r.time));
    byDay.set(day, (byDay.get(day) ?? 0) - r.amount);
    const meal = mealOf(r.time);
    const e = byMeal.get(meal) ?? { spent: 0, count: 0 };
    e.spent -= r.amount;
    e.count++;
    byMeal.set(meal, e);
  }
  const spent = round(spend.reduce((s, r) => s - r.amount, 0));
  const days = byDay.size;
  return {
    count: records.length,
    spent,
    toppedUp: round(records.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0)),
    averagePerDay: days ? round(spent / days) : 0,
    byMerchant: [...byMerchant].map(([merchant, v]) => ({ merchant, spent: round(v.spent), count: v.count })).sort((a, b) => b.spent - a.spent).slice(0, 10),
    byMeal: ["\u65E9\u9910", "\u5348\u9910", "\u665A\u9910", "\u591C\u5BB5"].flatMap((meal) => {
      const v = byMeal.get(meal);
      return v ? [{ meal, spent: round(v.spent), count: v.count }] : [];
    }),
    byDay: [...byDay].map(([date, v]) => ({ date, spent: round(v) })).sort((a, b) => a.date.localeCompare(b.date))
  };
}

// src/services/library-account.ts
var OPAC = "https://opac.fudan.edu.cn/";
var LIB_API = "https://fdulspgw.fudan.edu.cn/alsp/open-api/elib5";
var str = (v) => typeof v === "string" && v.trim() ? v.trim() : void 0;
var num2 = (v) => typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : void 0;
function libDate(v) {
  const s = str(v);
  if (!s) return void 0;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : void 0;
}
function body(r, what) {
  if (r.status === 401 || r.status === 403) throw new FduError("NEED_LOGIN", "\u56FE\u4E66\u9986\u767B\u5F55\u5DF2\u8FC7\u671F\u3002", "\u8FD0\u884C `fdu library login`\uFF0C\u5728\u6253\u5F00\u7684\u56FE\u4E66\u9986\u9875\u9762\u91CC\u767B\u5F55\u4E00\u6B21\u3002", { op: "library.login" });
  let j;
  try {
    j = JSON.parse(r.text);
  } catch {
    throw new FduError("UPSTREAM", `\u56FE\u4E66\u9986\u7CFB\u7EDF\u8FD4\u56DE\u7684\u4E0D\u662F\u6570\u636E\uFF08${what}\uFF0C${r.status}\uFF09\u3002`);
  }
  const code = Number(j.code);
  if (code === 401 || code === 403 || /登录|token|过期|未授权/i.test(String(j.msg ?? j.message ?? "")) && code !== 0 && code !== 200) {
    throw new FduError("NEED_LOGIN", "\u56FE\u4E66\u9986\u767B\u5F55\u5DF2\u8FC7\u671F\u3002", "\u8FD0\u884C `fdu library login`\uFF0C\u5728\u6253\u5F00\u7684\u56FE\u4E66\u9986\u9875\u9762\u91CC\u767B\u5F55\u4E00\u6B21\u3002", { op: "library.login" });
  }
  if (code !== 0 && code !== 200) throw new FduError("UPSTREAM", `\u56FE\u4E66\u9986\u7CFB\u7EDF\uFF1A${String(j.msg ?? j.message ?? code)}`);
  return j;
}
function parseCurrentLoans(json, today) {
  const list2 = json?.data?.list ?? [];
  return list2.map((row) => {
    const info = row.itemInfo ?? {};
    const item = info.item ?? {};
    const inst = info.instance ?? {};
    const log = row.loanLog ?? {};
    const policy = row.circulationLoanPolicy ?? {};
    const dueDate = libDate(log.dueDate) ?? libDate(item.returnTime);
    const daysLeft = dueDate ? Math.round((Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5) : void 0;
    return {
      title: str(inst.title) ?? "\uFF08\u672A\u77E5\u4E66\u540D\uFF09",
      ...str(inst.author) ? { author: str(inst.author) } : {},
      ...str(inst.callNo ?? item.callNo) ? { callNo: str(inst.callNo ?? item.callNo) } : {},
      ...str(inst.ISBN) ? { isbn: str(inst.ISBN) } : {},
      ...str(item.permanentLibraryName) ? { library: str(item.permanentLibraryName) } : {},
      ...str(item.permanentLocationName ?? item.temporaryLocationName) ? { location: str(item.permanentLocationName ?? item.temporaryLocationName) } : {},
      loanDate: libDate(log.loanDate) ?? libDate(item.checkoutDate),
      dueDate,
      renewed: num2(log.renewalCount) ?? num2(item.renewCount) ?? 0,
      ...num2(policy.renewalCount) !== void 0 ? { renewMax: num2(policy.renewalCount) } : {},
      overdue: daysLeft !== void 0 && daysLeft < 0,
      ...daysLeft !== void 0 ? { daysLeft } : {}
    };
  }).sort((a, b) => (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9"));
}
function parseHistory(json) {
  const d = json?.data ?? {};
  const list2 = d.list ?? [];
  return {
    total: num2(d.total) ?? list2.length,
    loans: list2.map((row) => {
      const inst = row.catalogueInstance ?? {};
      return {
        title: str(inst.title) ?? "\uFF08\u672A\u77E5\u4E66\u540D\uFF09",
        ...str(inst.author) ? { author: str(inst.author) } : {},
        ...str(inst.callNo) ? { callNo: str(inst.callNo) } : {},
        loanDate: libDate(row.loanDate),
        ...libDate(row.returnDate) ? { returnDate: libDate(row.returnDate) } : {}
      };
    })
  };
}
function parseReader(json) {
  const d = json?.data ?? {};
  return {
    canBorrow: num2(d.canLoanTotal),
    overdue: num2(d.overdueTotal),
    fees: num2(d.fees),
    holds: num2(d.currentRequestCount),
    ...libDate(d.expirationDate) ? { cardExpires: libDate(d.expirationDate) } : {}
  };
}
async function readLoans(getJson, today) {
  const [reader, loans] = await Promise.all([
    getJson(`${LIB_API}/getReaderInfo`).then((r) => parseReader(body(r, "\u8BFB\u8005\u4FE1\u606F"))),
    getJson(`${LIB_API}/getReaderCurrentLoan?pageSize=100&pageNo=1`).then((r) => parseCurrentLoans(body(r, "\u5F53\u524D\u501F\u9605"), today))
  ]);
  return { ...reader, count: loans.length, dueSoon: loans.filter((l) => !l.overdue && (l.daysLeft ?? 99) <= 7).length, loans };
}
async function readHistory(getJson, page, size) {
  const qs = new URLSearchParams({ time: "", actionType: "", pageSize: String(size), pageNo: String(page) });
  return { page, ...parseHistory(body(await getJson(`${LIB_API}/v2/getReaderHistoryLoan?${qs}`), "\u5386\u53F2\u501F\u9605")) };
}

// src/services/library-search.ts
var PRIMO_ORIGIN = "https://fudan-primo.hosted.exlibrisgroup.com.cn";
var REST = "/primo_library/libweb/webservices/rest";
var SCOPES = { articles: ["digital_tab", "article_scope"], all: ["default_tab", "default_scope"], books: ["book_journal", "book_journal"] };
var FIELDS = { all: "any", title: "title", author: "creator", subject: "sub", fulltext: "ftext" };
var LibraryError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "LibraryError";
  }
};
function clean(s) {
  return s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}
var list = (v) => (Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string").map(clean).filter(Boolean);
var first = (v) => list(v)[0];
function normalizeRecord(raw) {
  const r = raw;
  const pnx = r?.pnx;
  if (!pnx || typeof pnx !== "object") return void 0;
  const display = pnx.display ?? {};
  const addata = pnx.addata ?? {};
  const search = pnx.search ?? {};
  const control = pnx.control ?? {};
  const facets = pnx.facets ?? {};
  const recordId = first(control.recordid);
  const title = first(display.title) ?? first(addata.atitle);
  if (!recordId || !title) return void 0;
  const context = r.context === "PC" || r.context === "L" ? r.context : recordId.startsWith("TN_") ? "PC" : "L";
  const date = first(addata.date) ?? first(pnx.sort?.creationdate);
  const year = date?.match(/\d{4}/)?.[0];
  const doi = first(addata.doi) ?? list(display.identifier).find((x) => x.startsWith("DOI:"))?.slice(4).trim();
  const levels = list(facets.toplevel);
  const availability = [...list(r.delivery?.availability), ...list(pnx.delivery?.fulltext)];
  const abstract = list(addata.abstract).join("\n\n") || list(display.description).join("\n\n") || void 0;
  const params = new URLSearchParams({ docid: recordId, context, vid: "fdu", lang: "zh_CN", adaptor: context === "PC" ? "primo_central_multiple_fe" : "Local Search Engine" });
  return {
    recordId,
    context,
    title,
    authors: (list(addata.au).length ? list(addata.au) : list(search.creator).length ? list(search.creator) : list(display.creator)).slice(0, 8),
    year: year ? Number(year) : void 0,
    journal: first(addata.jtitle),
    type: first(display.type),
    doi,
    abstract: abstract?.slice(0, 3e3),
    peerReviewed: levels.includes("peer_reviewed") || void 0,
    fullTextAvailable: availability.includes("fulltext") || levels.includes("online_resources") ? true : availability.some((a) => a.startsWith("no_fulltext")) ? false : void 0,
    url: `${PRIMO_ORIGIN}/primo-explore/fulldisplay?${params}`
  };
}
var LibrarySearch = class {
  constructor(getJson, now = () => Date.now()) {
    this.getJson = getJson;
    this.now = now;
  }
  getJson;
  now;
  token;
  last = 0;
  /** 两次请求之间至少间隔 1 秒，不给图书馆系统添负担 */
  async request(path, params, token) {
    const wait = 1e3 - (this.now() - this.last);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = this.now();
    const url = `${PRIMO_ORIGIN}${path}?${new URLSearchParams(params)}`;
    return this.getJson(url, { Accept: "application/json", ...token ? { Authorization: `Bearer ${token}` } : {} });
  }
  async guestToken(force = false) {
    if (!force && this.token && this.now() < this.token.until) return this.token.value;
    const res = await this.request(`${REST}/v1/guestJwt/FDU`, { vid: "fdu", lang: "zh_CN" });
    if (res.status >= 400) throw new LibraryError(`\u56FE\u4E66\u9986\u68C0\u7D22\u7CFB\u7EDF\u6682\u65F6\u4E0D\u53EF\u7528\uFF08${res.status}\uFF09\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002`);
    const value = res.text.trim().replace(/^"|"$/g, "");
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) throw new LibraryError("\u56FE\u4E66\u9986\u68C0\u7D22\u7CFB\u7EDF\u6CA1\u6709\u8FD4\u56DE\u53EF\u7528\u7684\u8BBF\u5BA2\u4EE4\u724C\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002");
    this.token = { value, until: this.now() + 10 * 6e4 };
    return value;
  }
  async getData(path, params) {
    let res = await this.request(path, params, await this.guestToken());
    if (res.status === 401 || res.status === 403) res = await this.request(path, params, await this.guestToken(true));
    if (res.status === 404) throw new LibraryError("\u6CA1\u6709\u627E\u5230\u8FD9\u6761\u6587\u732E\uFF0C\u8BF7\u7528\u6700\u65B0\u68C0\u7D22\u7ED3\u679C\u91CC\u7684 record_id\u3002");
    if (res.status === 429 || res.status >= 500) throw new LibraryError("\u56FE\u4E66\u9986\u68C0\u7D22\u7CFB\u7EDF\u6682\u65F6\u7E41\u5FD9\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002");
    if (res.status >= 400) throw new LibraryError(`\u56FE\u4E66\u9986\u68C0\u7D22\u7CFB\u7EDF\u8FD4\u56DE ${res.status}\u3002`);
    try {
      return JSON.parse(res.text);
    } catch {
      throw new LibraryError("\u56FE\u4E66\u9986\u68C0\u7D22\u7CFB\u7EDF\u8FD4\u56DE\u7684\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\u3002");
    }
  }
  async search(q) {
    const query = q.query.replace(/[;,]/g, " ").replace(/\s+/g, " ").trim();
    if (!query) throw new LibraryError("\u8BF7\u63D0\u4F9B\u68C0\u7D22\u8BCD\u3002");
    const [tab, scope] = SCOPES[q.scope ?? "articles"];
    const clauses = [`${FIELDS[q.field ?? "all"]},contains,${query}`];
    if (q.yearFrom || q.yearTo) clauses.push(`dr_s,exact,${q.yearFrom ?? 1e3}0101`, `dr_e,exact,${q.yearTo ?? 2100}1231`);
    const includes = [q.peerReviewedOnly && "facet_tlevel,exact,peer_reviewed", q.fullTextOnly && "facet_tlevel,exact,online_resources"].filter(Boolean);
    const data = await this.getData(`${REST}/primo-explore/v1/pnxs`, {
      vid: "fdu",
      inst: "FDU",
      tab,
      scope,
      lang: "zh_CN",
      q: clauses.join(";"),
      qInclude: includes.join("|,|"),
      offset: String(q.offset ?? 0),
      limit: String(Math.min(20, Math.max(1, q.limit ?? 8))),
      sort: q.sort === "newest" ? "date" : "rank",
      pcAvailability: String(!q.fullTextOnly)
    });
    const records = (data.docs ?? []).map(normalizeRecord).filter((x) => !!x);
    this.remember(records);
    const searchUrl = `${PRIMO_ORIGIN}/primo-explore/search?${new URLSearchParams({ query: clauses[0], vid: "fdu", tab, search_scope: scope, lang: "zh_CN" })}`;
    return { total: Number(data.info?.total ?? records.length), records, searchUrl };
  }
  /** 最近检索到的文献（按 record_id 取完整摘要，不再请求图书馆） */
  recent = /* @__PURE__ */ new Map();
  remember(records) {
    for (const r of records) this.recent.set(r.recordId, r);
    while (this.recent.size > 200) this.recent.delete(this.recent.keys().next().value);
  }
  document(recordId) {
    return this.recent.get(recordId);
  }
};

// src/services/rooms.ts
import { load as load4 } from "cheerio";

// src/services/webvpn.ts
import { createCipheriv } from "node:crypto";
var WEBVPN_HOST = "webvpn.fudan.edu.cn";
var WEBVPN_LOGIN_URL = `https://${WEBVPN_HOST}/login?cas_login=true`;
var KEY = Buffer.from("wrdvpnisthebest!", "utf8");
var cache = /* @__PURE__ */ new Map();
function encryptHost(host) {
  const hit = cache.get(host);
  if (hit) return hit;
  const padded = host + "0".repeat((16 - host.length % 16) % 16);
  const cipher = createCipheriv("aes-128-cfb", KEY, KEY);
  const enc = Buffer.concat([cipher.update(padded, "utf8"), cipher.final()]);
  const out = KEY.toString("hex") + enc.toString("hex").slice(0, host.length * 2);
  cache.set(host, out);
  return out;
}
function toWebvpnUrl(url) {
  const u = new URL(url);
  const scheme = u.protocol.replace(":", "");
  const segment = u.port ? `${scheme}-${u.port}` : scheme;
  return `https://${WEBVPN_HOST}/${segment}/${encryptHost(u.hostname)}${u.pathname}${u.search}`;
}
function isWebvpnLogin(url) {
  try {
    const u = new URL(url);
    return u.hostname === WEBVPN_HOST && u.pathname.startsWith("/login");
  } catch {
    return false;
  }
}

// src/services/rooms.ts
var ROOMS_ORIGIN = "http://10.64.130.6";
var BUILDINGS = ["H2", "H3", "H4", "H5", "H6", "HGX", "HQ", "JA", "JB", "F1", "F2", "Z2"];
function roomsDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return `${y}-${m}-${d}`;
}
function dayPageUrl(building, day, opts = { webvpn: true }) {
  const url = `${ROOMS_ORIGIN}/day.asp?${new URLSearchParams({ b: building, c: "", p: "", day: roomsDay(day) })}`;
  return opts.webvpn === false ? url : toWebvpnUrl(url);
}
function occupant($, td) {
  const tags = td.find("span.tag").map((_, el) => $(el).text().trim()).get().filter(Boolean);
  const copy = td.clone();
  copy.find("span.tag").remove();
  const text2 = copy.text().replace(/\s+/g, " ").trim();
  if (!text2 && !tags.length) return null;
  const m = /^([A-Z]{2,}[A-Z0-9.]*\d[\w.]*)?\s*\[(.+?)\]\s*(?:\(([^)]*)\))?\s*(?:\{(\d+)人\})?/.exec(text2);
  const borrow = tags.includes("\u4E34\u501F") || /临借/.test(text2);
  if (m && (m[1] || m[2]) && !borrow) {
    return {
      kind: "course",
      tags,
      text: text2,
      ...m[1] ? { code: m[1] } : {},
      name: m[2],
      ...m[3] ? { teacher: m[3] } : {},
      ...m[4] ? { people: Number(m[4]) } : {}
    };
  }
  return { kind: borrow ? "borrow" : "other", tags, text: text2, ...borrow ? { name: text2.replace(/^临借\s*/, "") } : {} };
}
function parseDayPage(html) {
  const $ = load4(html);
  const periods = [];
  $('td[id^="td0"]').each((_, el) => {
    const id = $(el).attr("id") ?? "";
    const no = Number(id.replace(/^td0*/, ""));
    const cells = $(el).find("table td").map((_i, x) => $(x).text().trim()).get();
    const times = cells.filter((t) => /^\d{1,2}:\d{2}$/.test(t));
    if (no >= 1 && no <= 20 && times.length >= 2 && !periods.some((p) => p.no === no)) periods.push({ no, start: times[0].padStart(5, "0"), end: times[1].padStart(5, "0") });
  });
  periods.sort((a, b) => a.no - b.no);
  if (!periods.length) {
    if (/统一身份认证|authCenter|idp\/authn/i.test(html)) throw new FduError("NEED_LOGIN", "\u7A7A\u6559\u5BA4\u7CFB\u7EDF\u9700\u8981\u767B\u5F55\u3002", "\u8FD0\u884C `fdu rooms login`\uFF0C\u5728\u6253\u5F00\u7684\u7A97\u53E3\u91CC\u767B\u5F55\u4E00\u6B21\u3002", { op: "rooms.login" });
    throw new FduError("FORMAT_CHANGED", "\u7A7A\u6559\u5BA4\u9875\u9762\u7684\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002");
  }
  const rooms = [];
  $("tr").each((_, tr) => {
    const tds = $(tr).children("td");
    const first2 = tds.first();
    const link = first2.find('a[id^="rt"]').first();
    if (!/^r\d+$/.test(first2.attr("id") ?? "") || !link.length) return;
    const room = link.text().trim();
    const cap = Number(tds.eq(1).find('[id^="cap"]').first().text().trim() || tds.eq(1).text().trim().match(/\d+/)?.[0]);
    const cells = tds.slice(2, 2 + periods.length).toArray().map((td) => occupant($, $(td)));
    rooms.push({ room, ...Number.isFinite(cap) && cap > 0 ? { capacity: cap } : {}, periods: cells });
  });
  const dateText = $("#datetime").attr("value");
  const date = dateText && /^\d{4}\/\d{1,2}\/\d{1,2}$/.test(dateText) ? dateText.split("/").map((x, i) => i ? x.padStart(2, "0") : x).join("-") : void 0;
  const weekTitle = $('span[title^="\u7B2C"][title$="\u6559\u5B66\u5468"]').attr("title");
  const week = weekTitle ? Number(/第(\d+)教学周/.exec(weekTitle)?.[1]) : void 0;
  return { ...date ? { date } : {}, ...week ? { week } : {}, periods, rooms };
}
function periodSpan(periods, from, to) {
  const a = periods.find((p) => p.no === from);
  const b = periods.find((p) => p.no === to);
  return a && b ? `${a.start}-${b.end}` : "";
}
function periodAt(periods, hhmm2) {
  return periods.find((p) => hhmm2 <= p.end)?.no;
}
function blocks(room) {
  const out = [];
  room.periods.forEach((o, i) => {
    if (!o) return;
    const last = out[out.length - 1];
    if (last && last.to === i && last.occupant.text === o.text) last.to = i + 1;
    else out.push({ from: i + 1, to: i + 1, occupant: o });
  });
  return out;
}
function freeRooms(page, from, to, opts = {}) {
  return page.rooms.filter((r) => r.periods.slice(from - 1, to).every((o) => !o) && (opts.minCapacity === void 0 || (r.capacity ?? 0) >= opts.minCapacity)).map((r) => {
    const nextIdx = r.periods.findIndex((o, i) => i >= to && !!o);
    const next = nextIdx >= 0 ? page.periods[nextIdx] : void 0;
    return { room: r.room, capacity: r.capacity, freeUntil: next ? `\u7B2C ${next.no} \u8282\uFF08${next.start}\uFF09\u524D` : "\u4ECA\u5929\u4E4B\u540E\u90FD\u7A7A\u7740" };
  }).sort((a, b) => (b.capacity ?? 0) - (a.capacity ?? 0));
}
function floorOf(building, room) {
  const rest = room.toUpperCase().startsWith(building.toUpperCase()) ? room.slice(building.length) : room.replace(/^[A-Z]+/i, "");
  const d = /\d/.exec(rest)?.[0];
  return d ? Number(d) : void 0;
}
var range = (periods, from, to) => `\u7B2C${from === to ? from : `${from}\u2013${to}`}\u8282 ${periodSpan(periods, from, to)}`;
function nowStatus(page, room, hhmm2) {
  const p = periodAt(page.periods, hhmm2);
  if (p === void 0) return { status: "closed" };
  const inClass = hhmm2 >= page.periods[p - 1].start;
  const cur = room.periods[p - 1];
  if (cur && inClass) {
    const b = blocks(room).find((x) => x.from <= p && p <= x.to);
    return { status: "busy", what: [cur.code, cur.name ?? cur.text].filter(Boolean).join(" "), until: page.periods[b.to - 1].end };
  }
  const next = room.periods.findIndex((o, i) => i >= p - 1 && !!o);
  return { status: "free", until: next >= 0 ? page.periods[next].start : "\u4ECA\u5929\u7ED3\u675F" };
}
function roomsReport(building, page, opts = {}) {
  const rooms = page.rooms.filter((r) => !opts.room || r.room.toUpperCase() === opts.room.toUpperCase()).map((r) => {
    const schedule = blocks(r).map(({ from, to, occupant: o }) => ({
      periods: `${from}-${to}`,
      time: periodSpan(page.periods, from, to),
      kind: o.kind,
      ...o.code ? { code: o.code } : {},
      ...o.name ? { name: o.name } : {},
      ...o.teacher ? { teacher: o.teacher } : {},
      ...o.people !== void 0 ? { people: o.people } : {},
      ...o.tags.length ? { tags: o.tags } : {},
      ...o.kind === "other" ? { note: o.text } : {}
    }));
    const free = [];
    let start = 0;
    r.periods.forEach((o, i) => {
      if (!o && !start) start = i + 1;
      if (start && (o || i === r.periods.length - 1)) {
        free.push(range(page.periods, start, o ? i : i + 1));
        start = 0;
      }
    });
    return {
      room: r.room,
      floor: floorOf(building, r.room),
      seats: r.capacity,
      ...opts.nowHm ? { now: nowStatus(page, r, opts.nowHm) } : {},
      schedule,
      free
    };
  });
  const floors = /* @__PURE__ */ new Map();
  for (const r of rooms) {
    const f = floors.get(r.floor ?? 0) ?? { floor: r.floor ?? 0, rooms: 0, seats: 0, freeNow: 0, busyNow: 0 };
    f.rooms++;
    f.seats += r.seats ?? 0;
    if (r.now?.status === "free") f.freeNow++;
    if (r.now?.status === "busy") f.busyNow++;
    floors.set(f.floor, f);
  }
  const fl = [...floors.values()].sort((a, b) => a.floor - b.floor);
  return {
    building,
    date: page.date,
    week: page.week,
    summary: {
      rooms: rooms.length,
      seats: fl.reduce((s, f) => s + f.seats, 0),
      ...opts.nowHm ? { freeNow: fl.reduce((s, f) => s + f.freeNow, 0), busyNow: fl.reduce((s, f) => s + f.busyNow, 0) } : {},
      floors: opts.nowHm ? fl : fl.map(({ floor, rooms: n, seats }) => ({ floor, rooms: n, seats }))
    },
    rooms
  };
}

// src/services/venues.ts
var BOOKING = "https://booking.fudan.edu.cn";
var SPORTS_TOPIC = 48;
var SPORTS_PAGE = `${BOOKING}/reservation/fe/site/special/special?id=${SPORTS_TOPIC}`;
var BOOKING_CAS = `https://id.fudan.edu.cn/authserver/login?service=${encodeURIComponent(`${BOOKING}/reservation/api/login/cas`)}`;
function body2(r, what) {
  if (r.status === 412) throw new FduError("UPSTREAM", "\u9884\u7EA6\u7CFB\u7EDF\u62E6\u622A\u4E86\u8FD9\u6B21\u8BBF\u95EE\uFF08\u9632\u722C\u866B\u9A8C\u8BC1\u6CA1\u6709\u901A\u8FC7\uFF09\u3002", "\u7A0D\u540E\u518D\u8BD5\uFF1B\u4E00\u76F4\u4E0D\u884C\u7684\u8BDD\u8BF7\u76F4\u63A5\u5728\u6D4F\u89C8\u5668\u91CC\u6253\u5F00 booking.fudan.edu.cn \u67E5\u770B\u3002");
  let j;
  try {
    j = JSON.parse(r.text);
  } catch {
    throw new FduError("UPSTREAM", `\u9884\u7EA6\u7CFB\u7EDF\u8FD4\u56DE\u7684\u4E0D\u662F\u6570\u636E\uFF08${what}\uFF0C${r.status}\uFF09\u3002`);
  }
  return j;
}
async function bookingReady(getJson) {
  try {
    const j = body2(await getJson(`${BOOKING}/reservation/api/topic/resource-list?id=${SPORTS_TOPIC}&pageSize=200`), "\u573A\u9986\u5217\u8868");
    return j.e === "OK";
  } catch {
    return false;
  }
}
async function listVenues(getJson) {
  const j = body2(await getJson(`${BOOKING}/reservation/api/topic/resource-list?id=${SPORTS_TOPIC}&pageSize=200`), "\u573A\u9986\u5217\u8868");
  if (j.e !== "OK") throw new FduError("UPSTREAM", `\u8BFB\u53D6\u573A\u9986\u5217\u8868\u5931\u8D25\uFF1A${j.m ?? "\u672A\u77E5\u539F\u56E0"}`);
  const rows = j.d?.data ?? [];
  return rows.flatMap((r) => r.base?.id !== void 0 && r.base?.name ? [{ id: String(r.base.id), name: String(r.base.name) }] : []);
}
function matchVenues(venues, query) {
  const q = query.trim();
  const byId = venues.filter((v) => v.id === q);
  if (byId.length) return byId;
  const words = q.split(/\s+/).filter(Boolean);
  return venues.filter((v) => words.every((w) => v.name.includes(w)));
}
async function venueCalendar(getJson, venueId, from, to) {
  if (!/^\d+$/.test(venueId)) throw new FduError("BAD_ARGS", "\u573A\u9986 id \u5E94\u8BE5\u662F\u6570\u5B57\uFF08\u6765\u81EA fdu venue list\uFF09\u3002");
  const qs = new URLSearchParams({ id: venueId, collective: "0", date: JSON.stringify({ start_date: from, end_date: to }) });
  const j = body2(await getJson(`${BOOKING}/reservation/site/resource/calendar?${qs}`), "\u573A\u9986\u65E5\u5386");
  if (j.e !== "OK") throw new FduError("UPSTREAM", `\u8BFB\u53D6\u573A\u9986\u7A7A\u95F2\u65F6\u6BB5\u5931\u8D25\uFF1A${j.m ?? "\u672A\u77E5\u539F\u56E0"}`);
  const d = j.d ?? {};
  const times = d.time ?? [];
  const courts = new Map((d.resource ?? []).map((r) => [String(r.id), String(r.name ?? r.id)]));
  const days = [];
  for (const [date, byCourt] of Object.entries(d.data ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const slots = times.map((t) => {
      const free = [];
      let total = 0;
      for (const [courtId, byTime] of Object.entries(byCourt ?? {})) {
        const cell = byTime?.[String(t.id)];
        if (!cell) continue;
        total++;
        const isFree = cell.num !== void 0 ? Number(cell.num) > 0 : Number(cell.status) === 0;
        if (isFree) free.push(courts.get(courtId) ?? courtId);
      }
      return { time: String(t.str_time ?? ""), ...t.start_time ? { start: String(t.start_time).slice(0, 5) } : {}, ...t.end_time ? { end: String(t.end_time).slice(0, 5) } : {}, free, total };
    }).filter((s) => s.total > 0);
    days.push({ date, slots, freeSlots: slots.filter((s) => s.free.length).length });
  }
  return days;
}

// src/ops/campus.ts
async function withBooking(ctx, work) {
  if (!ctx.session.hasState()) throw new NeedLoginError("jwfw");
  let result;
  let failure;
  let triedLogin = false;
  await ctx.session.withPage(SPORTS_PAGE, async (page) => {
    if (new URL(page.url()).hostname !== "booking.fudan.edu.cn") return false;
    const getJson = (url) => page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: "include", headers: { Accept: "application/json" } });
      return { status: r.status, text: await r.text() };
    }, url);
    try {
      if (!await bookingReady(getJson)) {
        if (triedLogin) throw new NeedLoginError("jwfw");
        triedLogin = true;
        await page.goto(BOOKING_CAS, { timeout: 3e4 }).catch(() => void 0);
        return false;
      }
      result = { value: await work(getJson) };
    } catch (e) {
      if (e instanceof Error && /Execution context was destroyed|navigat/i.test(e.message)) return false;
      failure = e;
    }
    return true;
  }, { headless: true, timeoutMs: 6e4, platform: "jwfw" });
  if (failure) throw failure;
  if (!result) throw new FduError("UPSTREAM", "\u573A\u9986\u9884\u7EA6\u7CFB\u7EDF\u6CA1\u6709\u6253\u5F00\u3002", "\u7A0D\u540E\u518D\u8BD5\uFF1B\u4E5F\u53EF\u4EE5\u76F4\u63A5\u5728\u6D4F\u89C8\u5668\u91CC\u6253\u5F00 booking.fudan.edu.cn \u67E5\u770B\u3002");
  return result.value;
}
function findLibraryToken(entries) {
  const plausible = (v) => typeof v === "string" && /^[\w.-]{20,}$/.test(v);
  const dig = (o, depth = 0) => {
    if (!o || typeof o !== "object" || depth > 4) return void 0;
    for (const [k, v] of Object.entries(o)) {
      if (/^(access_?token|accessToken|token)$/i.test(k) && plausible(v)) return v;
      const inner = dig(v, depth + 1);
      if (inner) return inner;
    }
    return void 0;
  };
  const ranked = [...entries].sort(([a], [b]) => Number(/access/i.test(b)) - Number(/access/i.test(a)));
  for (const [k, v] of ranked) {
    if (!/token/i.test(k) && !/token/i.test(v.slice(0, 200))) continue;
    if (/token/i.test(k) && plausible(v.replace(/^"|"$/g, ""))) return v.replace(/^"|"$/g, "");
    try {
      const t = dig(JSON.parse(v));
      if (t) return t;
    } catch {
    }
  }
  return void 0;
}
async function storageEntries(page) {
  return page.evaluate(`(() => {
    const out = [];
    for (const st of [window.localStorage, window.sessionStorage]) {
      try { for (let i = 0; i < st.length; i++) { const k = st.key(i); out.push([k, st.getItem(k) || '']); } } catch {}
    }
    return out;
  })()`).then((v) => Array.isArray(v) ? v : []).catch(() => []);
}
var LIB_LOGIN_HINT = "\u8FD0\u884C `fdu library login`\uFF0C\u5728\u6253\u5F00\u7684\u56FE\u4E66\u9986\u9875\u9762\u91CC\u767B\u5F55\u4E00\u6B21\uFF08\u4E4B\u540E\u4F1A\u8BB0\u4F4F\uFF09\u3002";
async function withLibrary(ctx, work) {
  if (!ctx.session.hasState()) throw new NeedLoginError("jwfw");
  let hadExpiredToken = false;
  const saved = ctx.store.readJson(LIB_TOKEN);
  if (saved?.token) {
    if (saved.expiresAt && Date.parse(saved.expiresAt) < ctx.now()) {
      ctx.store.remove(LIB_TOKEN);
      hadExpiredToken = true;
    } else {
      const headers = { access_token: saved.token, Accept: "application/json", Origin: "https://opac.fudan.edu.cn", Referer: OPAC };
      const getJson = async (url) => {
        const r = await ctx.session.raw(url, { headers });
        if (!/json/.test(r.contentType) && r.status !== 401) return ctx.session.browserFetch(url, { headers });
        return r;
      };
      try {
        return await work(getJson);
      } catch (e) {
        if (e instanceof FduError && e.code === "NEED_LOGIN") {
          ctx.store.remove(LIB_TOKEN);
          hadExpiredToken = true;
        } else throw e;
      }
    }
  }
  if (typeof ctx.session.withPage !== "function") {
    throw new FduError("NEED_LOGIN", hadExpiredToken ? "\u56FE\u4E66\u9986\u767B\u5F55\u5DF2\u8FC7\u671F\u3002" : "\u8FD8\u6CA1\u6709\u767B\u5F55\u56FE\u4E66\u9986\u3002", LIB_LOGIN_HINT, { op: "library.login" });
  }
  const started = Date.now();
  let result;
  let failure;
  let listening = false;
  let triggeredSso = false;
  let capturedToken;
  let capturedExpiresIn;
  await ctx.session.withPage(OPAC, async (page) => {
    if (!listening) {
      listening = true;
      page.on("response", (res) => {
        if (!res.url().includes("fdulspgw.fudan.edu.cn/alsp/open-api/") || res.status() !== 200) return;
        if (res.url().includes("/oauth2/getToken")) {
          void res.json().then((j) => {
            if (typeof j?.data?.access_token === "string") capturedToken = j.data.access_token;
            if (typeof j?.data?.expires_in === "number") capturedExpiresIn = j.data.expires_in;
          }).catch(() => void 0);
        }
        const t = res.request().headers().access_token;
        if (t && res.url().includes("/elib5/")) capturedToken = t;
      });
    }
    if (new URL(page.url()).hostname !== "opac.fudan.edu.cn") return false;
    const token = capturedToken ?? findLibraryToken(await storageEntries(page));
    if (!token) {
      if (!triggeredSso && Date.now() - started >= 1500) {
        triggeredSso = true;
        await page.evaluate(`(() => {
          const el = [...document.querySelectorAll('a, button, span, div')].find((n) => /^(\u767B\u5F55|\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\u767B\u5F55|\u8BFB\u8005\u767B\u5F55)$/.test((n.textContent || '').trim()));
          if (el) el.click();
        })()`).catch(() => void 0);
        return false;
      }
      if (Date.now() - started < 18e3) return false;
      failure = new FduError("NEED_LOGIN", "\u56FE\u4E66\u9986\u5355\u70B9\u767B\u5F55\u6CA1\u6709\u81EA\u52A8\u5B8C\u6210\u3002", LIB_LOGIN_HINT, { op: "library.login" });
      return true;
    }
    ctx.store.writeJson(LIB_TOKEN, {
      token,
      savedAt: new Date(ctx.now()).toISOString(),
      ...capturedExpiresIn ? { expiresAt: new Date(ctx.now() + capturedExpiresIn * 1e3).toISOString() } : {}
    });
    const getJson = (url) => page.evaluate(async ([u, t]) => {
      const r = await fetch(u, { headers: { access_token: t, Accept: "application/json" } });
      return { status: r.status, text: await r.text() };
    }, [url, token]);
    try {
      result = { value: await work(getJson) };
    } catch (e) {
      if (e instanceof Error && /Execution context was destroyed|navigat/i.test(e.message)) return false;
      failure = e;
    }
    return true;
  }, { headless: true, timeoutMs: 4e4, platform: "jwfw" });
  if (failure) throw failure;
  if (!result) throw new FduError("UPSTREAM", "\u56FE\u4E66\u9986\u9875\u9762\u6CA1\u6709\u6253\u5F00\u3002", "\u7A0D\u540E\u518D\u8BD5\uFF1B\u4E5F\u53EF\u4EE5\u76F4\u63A5\u6253\u5F00 opac.fudan.edu.cn \u67E5\u770B\u3002");
  return result.value;
}
var ROOMS_LOGIN_HINT = "\u8FD0\u884C `fdu rooms login`\uFF0C\u5728\u6253\u5F00\u7684\u7A97\u53E3\u91CC\u767B\u5F55\u4E00\u6B21\u7A7A\u6559\u5BA4\u7CFB\u7EDF\u3002";
var ROOMS_AUTH_URL = /\/urp\/|authCenter|\/idp\//;
async function roomsDayPage(ctx, building, day) {
  if (!ctx.session.hasState()) throw new NeedLoginError("jwfw");
  await ensureWebvpn(ctx.session);
  const target = dayPageUrl(building, day);
  let r = await ctx.session.browserFetch(target, { timeoutMs: 3e4 });
  if (ROOMS_AUTH_URL.test(r.url)) {
    let silentOk = false;
    await ctx.session.withPage(toWebvpnUrl(`${ROOMS_ORIGIN}/day.asp?b=H2`), (_page, html) => silentOk = /statusTable_1/.test(html) && /td001/.test(html), { headless: true, timeoutMs: 2e4, platform: "jwfw" }).catch(() => void 0);
    if (silentOk) {
      await ctx.session.save().catch(() => void 0);
      r = await ctx.session.browserFetch(target, { timeoutMs: 3e4 });
    }
    if (ROOMS_AUTH_URL.test(r.url)) throw new FduError("NEED_LOGIN", "\u7A7A\u6559\u5BA4\u7CFB\u7EDF\u9700\u8981\u767B\u5F55\u3002", ROOMS_LOGIN_HINT, { op: "rooms.login" });
  }
  if (/webvpn\.fudan\.edu\.cn\/login/.test(r.url)) {
    ctx.session.webvpnAliveAt = void 0;
    throw new FduError("NEED_LOGIN", "WebVPN \u767B\u5F55\u5DF2\u8FC7\u671F\u3002", "\u8FD0\u884C `fdu login --webvpn`\u3002", { op: "auth.login", args: { webvpn: true } });
  }
  return parseDayPage(r.text);
}
function buildingList(value, max = 6) {
  const list2 = value.split(/[,，\s]+/).map((b) => b.trim().toUpperCase()).filter(Boolean);
  const bad = list2.filter((b) => !BUILDINGS.includes(b));
  if (bad.length) throw new FduError("BAD_ARGS", `\u4E0D\u8BA4\u8BC6\u7684\u6559\u5B66\u697C\uFF1A${bad.join("\u3001")}\u3002`, `\u53EF\u9009\uFF1A${BUILDINGS.join("\u3001")}\uFF08H2 = \u4E8C\u6559\uFF0CHGX = \u5149\u534E\u697C\uFF09\u3002`);
  if (list2.length > max) throw new FduError("BAD_ARGS", `\u4E00\u6B21\u6700\u591A\u67E5 ${max} \u680B\u697C\u3002`);
  return list2;
}
var CAMPUS_OPS = [
  op({
    name: "card.balance",
    summary: "\u6821\u56ED\u5361\u4F59\u989D\u3002",
    login: "uis",
    effect: "read",
    cacheTtl: REALTIME_TTL,
    params: {},
    async run(ctx) {
      return { balance: await readCardBalance(ctx.session.reader("jwfw")), at: new Date(ctx.now()).toISOString() };
    }
  }),
  op({
    name: "card.transactions",
    summary: "\u6821\u56ED\u5361\u6D88\u8D39\u8BB0\u5F55\uFF08\u65F6\u95F4\u3001\u7C7B\u578B\u3001\u5546\u6237\u3001\u91D1\u989D\uFF1B\u652F\u51FA\u4E3A\u8D1F\uFF09\u548C\u7EDF\u8BA1\uFF1A\u603B\u652F\u51FA\u3001\u5145\u503C\u3001\u65E5\u5747\u3001\u6309\u5546\u6237\u548C\u9910\u6B21\u3002\u9ED8\u8BA4\u6700\u8FD1 7 \u5929\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: {
      days: int("\u6700\u8FD1\u51E0\u5929\uFF08\u542B\u4ECA\u5929\uFF09\uFF0C\u9ED8\u8BA4 7", 1, 366),
      from: z3.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u5F00\u59CB\u65E5\u671F YYYY-MM-DD\uFF08\u548C --days \u4E8C\u9009\u4E00\uFF09"),
      to: z3.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u7ED3\u675F\u65E5\u671F\uFF0C\u9ED8\u8BA4\u4ECA\u5929"),
      limit: int("\u6700\u591A\u8FD4\u56DE\u51E0\u6761\u660E\u7EC6\uFF0C\u9ED8\u8BA4 100\uFF08\u7EDF\u8BA1\u6309\u5168\u90E8\u8BB0\u5F55\u7B97\uFF09", 0, 2e3),
      merchant: z3.string().optional().describe("\u53EA\u770B\u5546\u6237\u540D\u5305\u542B\u8FD9\u4E2A\u8BCD\u7684\uFF0C\u5982\u300C\u98DF\u5802\u300D\u300C\u5317\u533A\u300D")
    },
    examples: ["fdu card transactions", "fdu card transactions --days 30 --limit 0", "fdu card transactions --from 2026-10-01 --to 2026-10-31"],
    async run(ctx, a) {
      const range2 = cardRange(ctx.now(), { days: a.days, from: a.from, to: a.to });
      const { records, truncated } = await readCardRecords(ctx.session.reader("jwfw"), range2);
      const picked = a.merchant ? records.filter((r) => r.merchant.includes(a.merchant)) : records;
      const limit = a.limit ?? 100;
      return {
        ...range2,
        summary: summarize(picked),
        records: picked.slice(0, limit).map((r) => ({ ...r, timeShanghai: shanghaiDate(r.time) })),
        ...picked.length > limit ? { note: `\u53EA\u5217\u51FA\u6700\u65B0 ${limit} \u6761\u660E\u7EC6\uFF0C\u7EDF\u8BA1\u6309\u5168\u90E8 ${picked.length} \u6761\u8BA1\u7B97\uFF1B\u8981\u5168\u90E8\u660E\u7EC6\u7528 --limit ${Math.min(2e3, picked.length)}\u3002` } : {},
        ...truncated ? { truncated: true, note: "\u8BB0\u5F55\u592A\u591A\uFF0C\u53EA\u8BFB\u4E86\u6700\u8FD1\u7684\u4E00\u90E8\u5206\uFF1B\u7F29\u77ED\u65E5\u671F\u8303\u56F4\u53EF\u4EE5\u8BFB\u5168\u3002" } : {}
      };
    }
  }),
  op({
    name: "venue.list",
    summary: "\u53EF\u4EE5\u9884\u7EA6\u7684\u4F53\u80B2\u573A\u9986\uFF08id\u3001\u540D\u79F0\uFF09\uFF0C\u5982\u300C\u5317\u533A\u4F53\u80B2\u9986-\u7FBD\u6BDB\u7403\u300D\u3002",
    login: "uis",
    effect: "read",
    params: {},
    async run(ctx) {
      return withBooking(ctx, listVenues);
    }
  }),
  op({
    name: "venue.free",
    summary: "\u4F53\u80B2\u573A\u9986\u7684\u7A7A\u95F2\u65F6\u6BB5\uFF1A\u6BCF\u4E2A\u65F6\u6BB5\u8FD8\u6709\u54EA\u4E9B\u573A\u5730\u7A7A\u7740\uFF08\u53EA\u770B\uFF0C\u4E0D\u9884\u7EA6\uFF09\u3002\u573A\u9986\u53EF\u4EE5\u5199 id \u6216\u540D\u79F0\u5173\u952E\u8BCD\uFF08\u5982\u300C\u5317\u533A \u7FBD\u6BDB\u7403\u300D\uFF09\u3002",
    login: "uis",
    effect: "read",
    cacheTtl: REALTIME_TTL,
    params: {
      venue: z3.string().min(1).describe("\u573A\u9986 id \u6216\u540D\u79F0\u5173\u952E\u8BCD\uFF0C\u591A\u4E2A\u8BCD\u7528\u7A7A\u683C\u5206\u5F00"),
      date: z3.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u65E5\u671F YYYY-MM-DD\uFF0C\u9ED8\u8BA4\u4ECA\u5929"),
      days: int("\u8FDE\u770B\u51E0\u5929\uFF0C\u9ED8\u8BA4 1", 1, 7),
      all: flag("\u4E5F\u5217\u51FA\u5DF2\u7ECF\u7EA6\u6EE1\u7684\u65F6\u6BB5")
    },
    examples: ['fdu venue free --venue "\u5317\u533A \u7FBD\u6BDB\u7403"', "fdu venue free --venue \u6B63\u5927 --date 2026-11-10 --days 3"],
    async run(ctx, a) {
      const from = a.date ?? shanghaiDay(ctx.now());
      const to = addDays(from, (a.days ?? 1) - 1);
      return withBooking(ctx, async (getJson) => {
        const matched = matchVenues(await listVenues(getJson), a.venue);
        if (!matched.length) throw new FduError("NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u573A\u9986\u300C${a.venue}\u300D\u3002`, "\u7528 `fdu venue list` \u67E5\u770B\u573A\u9986\u540D\u79F0\u3002");
        if (matched.length > 5) throw new FduError("BAD_ARGS", `\u300C${a.venue}\u300D\u5BF9\u5E94\u4E86 ${matched.length} \u4E2A\u573A\u9986\uFF0C\u8BF7\u5199\u5F97\u66F4\u5177\u4F53\u4E00\u4E9B\uFF1A${matched.slice(0, 8).map((v) => v.name).join("\u3001")}\u2026\u2026`);
        const out = [];
        for (const v of matched) {
          const days = await venueCalendar(getJson, v.id, from, to);
          out.push({ venue: v.name, id: v.id, days: a.all ? days : days.map((d) => ({ ...d, slots: d.slots.filter((s) => s.free.length) })) });
        }
        return { from, to, venues: out, note: "\u53EA\u662F\u67E5\u770B\u7A7A\u95F2\u60C5\u51B5\uFF1B\u9884\u7EA6\u8BF7\u5230 booking.fudan.edu.cn\u3002" };
      });
    }
  }),
  op({
    name: "canteen.crowd",
    summary: "\u5404\u98DF\u5802\u73B0\u5728\u7684\u5C31\u9910\u4EBA\u6570\u548C\u5BB9\u91CF\uFF08ratio = \u4EBA\u6570 / \u5BB9\u91CF\uFF09\u3002\u4E0D\u5728\u7528\u9910\u65F6\u6BB5\u65F6 open \u4E3A false\uFF0C\u5E76\u9644\u4E0A\u5B66\u6821\u9875\u9762\u7684\u8BF4\u660E\u3002",
    login: "uis",
    effect: "read",
    cacheTtl: REALTIME_TTL,
    params: { campus: z3.string().optional().describe("\u53EA\u770B\u67D0\u4E2A\u6821\u533A\uFF1A\u90AF\u90F8\u3001\u67AB\u6797\u3001\u6C5F\u6E7E\u3001\u5F20\u6C5F") },
    examples: ["fdu canteen crowd", "fdu canteen crowd --campus \u90AF\u90F8"],
    async run(ctx, a) {
      const r = await readCanteen(ctx.session.reader("jwfw"));
      const campuses = a.campus ? r.campuses.filter((c) => c.campus.includes(a.campus.replace(/校区$/, ""))) : r.campuses;
      return { ...r, campuses, at: new Date(ctx.now()).toISOString() };
    }
  }),
  op({
    name: "bus.schedule",
    summary: "\u6821\u533A\u95F4\u6821\u8F66\u65F6\u523B\u8868\uFF1A\u6BCF\u73ED\u8F66\u7684\u51FA\u53D1\u6821\u533A\u3001\u5230\u8FBE\u6821\u533A\u548C\u53D1\u8F66\u65F6\u95F4\uFF0C\u6309\u53D1\u8F66\u65F6\u95F4\u6392\u5E8F\u3002",
    login: "uis",
    effect: "read",
    params: {
      holiday: flag("\u8282\u5047\u65E5\u65F6\u523B\u8868\uFF08\u9ED8\u8BA4\u5DE5\u4F5C\u65E5\uFF09"),
      from: z3.string().optional().describe("\u51FA\u53D1\u6821\u533A\uFF1A\u90AF\u90F8\u3001\u6C5F\u6E7E\u3001\u67AB\u6797\u3001\u5F20\u6C5F"),
      to: z3.string().optional().describe("\u5230\u8FBE\u6821\u533A")
    },
    examples: ["fdu bus schedule --from \u90AF\u90F8 --to \u6C5F\u6E7E", "fdu bus schedule --holiday"],
    async run(ctx, a) {
      const trips = filterBus(await readBus(ctx.session.reader("jwfw"), Boolean(a.holiday)), { from: a.from, to: a.to });
      return { holiday: Boolean(a.holiday), trips };
    }
  }),
  op({
    name: "dorm.electricity",
    summary: "\u5BBF\u820D\u5269\u4F59\u7535\u91CF\uFF08\u5EA6\uFF09\u3002",
    login: "uis",
    effect: "read",
    cacheTtl: REALTIME_TTL,
    params: {},
    async run(ctx) {
      return readElectricity(ctx.session.reader("jwfw"));
    }
  }),
  op({
    name: "library.seats",
    summary: "\u5404\u56FE\u4E66\u9986\u5728\u9986\u4EBA\u6570\u548C\u8FD8\u80FD\u8FDB\u591A\u5C11\u4EBA\uFF08\u516C\u5F00\u63A5\u53E3\uFF0C\u4E0D\u7528\u767B\u5F55\uFF09\u3002",
    login: "none",
    effect: "read",
    cacheTtl: REALTIME_TTL,
    params: {},
    async run(ctx) {
      return readLibrary(async (url) => {
        const r = await ctx.session.raw(url, { method: "POST" });
        return { status: r.status, text: r.text };
      });
    }
  }),
  // ======================= 空教室 =======================
  op({
    name: "rooms.login",
    summary: "\u767B\u5F55\u7A7A\u6559\u5BA4\u7CFB\u7EDF\uFF08\u5B66\u6821\u591A\u5A92\u4F53\u6559\u5BA4\u7684\u300C\u5728\u7EBF\u8BFE\u8868\u300D\uFF0C\u6821\u5916\u7ECF WebVPN\uFF09\uFF1A\u6253\u5F00\u7A97\u53E3\uFF0C\u6309\u63D0\u793A\u767B\u5F55\uFF0C\u770B\u5230\u8BFE\u8868\u540E\u7A97\u53E3\u81EA\u52A8\u5173\u95ED\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: {},
    async run(ctx) {
      if (!ctx.session.hasState()) throw new NeedLoginError("jwfw");
      await ensureWebvpn(ctx.session, { headless: false });
      ctx.log("\u5DF2\u6253\u5F00\u7A7A\u6559\u5BA4\u7CFB\u7EDF\uFF1A\u5982\u679C\u8981\u6C42\u767B\u5F55\uFF0C\u8BF7\u5728\u7A97\u53E3\u91CC\u767B\u5F55\uFF1B\u770B\u5230\u8BFE\u8868\u540E\u7A97\u53E3\u4F1A\u81EA\u52A8\u5173\u95ED\u3002");
      let ok = false;
      await ctx.session.withPage(toWebvpnUrl(`${ROOMS_ORIGIN}/day.asp?b=H2`), (_page, html) => ok = /statusTable_1/.test(html) && /td001/.test(html), { headless: false, timeoutMs: 3e5 });
      if (!ok) throw new FduError("NEED_LOGIN", "\u6CA1\u6709\u5B8C\u6210\u7A7A\u6559\u5BA4\u7CFB\u7EDF\u7684\u767B\u5F55\u3002", ROOMS_LOGIN_HINT);
      await ctx.session.save();
      return { loggedIn: true };
    }
  }),
  op({
    name: "rooms.free",
    summary: "\u7A7A\u6559\u5BA4\uFF1A\u67D0\u680B\u697C\u67D0\u5929\u67D0\u51E0\u8282\u90FD\u7A7A\u7740\u7684\u6559\u5BA4\uFF08\u6309\u5EA7\u4F4D\u4ECE\u591A\u5230\u5C11\uFF09\uFF0C\u4EE5\u53CA\u7A7A\u5230\u4EC0\u4E48\u65F6\u5019\u3002\u9ED8\u8BA4\u4ECA\u5929\u3001\u4ECE\u73B0\u5728\u8FD9\u8282\u8D77\u4E24\u8282\u3002\u6570\u636E\u6765\u81EA\u5B66\u6821\u591A\u5A92\u4F53\u6559\u5BA4\u7CFB\u7EDF\u7684\u5728\u7EBF\u8BFE\u8868\u3002",
    login: "uis",
    effect: "read",
    cacheTtl: REALTIME_TTL,
    params: {
      building: z3.string().min(1).describe(`\u6559\u5B66\u697C\u4EE3\u7801\uFF0C\u591A\u4E2A\u7528\u9017\u53F7\u5206\u5F00\uFF1A${BUILDINGS.join("\u3001")}\uFF08H2 = \u4E8C\u6559\uFF0CHGX = \u5149\u534E\u697C\uFF09`),
      date: z3.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u65E5\u671F YYYY-MM-DD\uFF0C\u9ED8\u8BA4\u4ECA\u5929"),
      from: int("\u4ECE\u7B2C\u51E0\u8282\uFF081\u201314\uFF09\uFF0C\u9ED8\u8BA4\u73B0\u5728\u8FD9\u4E00\u8282", 1, 14),
      to: int("\u5230\u7B2C\u51E0\u8282\uFF08\u542B\uFF09\uFF0C\u9ED8\u8BA4 from \u7684\u4E0B\u4E00\u8282", 1, 14),
      minSeats: int("\u81F3\u5C11\u591A\u5C11\u5EA7\u4F4D", 1, 1e3)
    },
    examples: ["fdu rooms free --building H2", "fdu rooms free --building H3,H4 --date 2026-11-10 --from 6 --to 8"],
    async run(ctx, a) {
      const today = shanghaiDay(ctx.now());
      const day = a.date ?? today;
      if (a.from !== void 0 && a.to !== void 0 && a.to < a.from) throw new FduError("BAD_ARGS", "--to \u4E0D\u80FD\u5C0F\u4E8E --from\u3002");
      if (ctx.session.hasState()) await ensureWebvpn(ctx.session);
      const out = await pool(buildingList(a.building), 3, async (b) => {
        const page = await roomsDayPage(ctx, b, day);
        const nowHm = new Date(ctx.now() + 8 * 36e5).toISOString().slice(11, 16);
        const from = a.from ?? (day === today ? periodAt(page.periods, nowHm) : 1);
        if (from === void 0) return { building: b, note: "\u4ECA\u5929\u7684\u8BFE\u90FD\u4E0A\u5B8C\u4E86\uFF08\u7B2C\u5341\u56DB\u8282\u5DF2\u8FC7\uFF09\u3002" };
        const to = Math.min(a.to ?? (a.from === void 0 && day !== today ? 14 : from + 1), page.periods.length);
        if (to < from) throw new FduError("BAD_ARGS", "--to \u4E0D\u80FD\u5C0F\u4E8E --from\uFF08\u4E0D\u586B --from \u65F6\u4ECE\u73B0\u5728\u8FD9\u8282\u7B97\u8D77\uFF09\u3002");
        const free = freeRooms(page, from, to, { minCapacity: a.minSeats });
        return { building: b, date: page.date ?? day, week: page.week, periods: `\u7B2C ${from === to ? from : `${from}\u2013${to}`} \u8282\uFF08${periodSpan(page.periods, from, to)}\uFF09`, freeCount: free.length, free };
      });
      return { results: out, note: "\u300C\u4E0D\u5F00\u653E\u81EA\u4FEE\u300D\u7B49\u6807\u6CE8\u4E5F\u7B97\u5360\u7528\uFF1B\u4E34\u65F6\u501F\u7528\u4EE5\u5B66\u6821\u7CFB\u7EDF\u4E3A\u51C6\u3002" };
    }
  }),
  op({
    name: "rooms.day",
    summary: "\u6559\u5BA4\u7684\u5B8C\u6574\u4FE1\u606F\uFF08\u7ED9 AI \u5224\u65AD\u7528\uFF09\uFF1A\u6BCF\u680B\u697C\u7684\u6C47\u603B\uFF08\u6309\u697C\u5C42\u7684\u6559\u5BA4\u6570\u3001\u5EA7\u4F4D\uFF0C\u67E5\u4ECA\u5929\u65F6\u8FD8\u6709\u73B0\u5728\u7A7A\u7740 / \u5728\u7528\u51E0\u95F4\uFF09\uFF0C\u6BCF\u95F4\u6559\u5BA4\u7684\u697C\u5C42\u3001\u5EA7\u4F4D\u3001\u5168\u5929\u6BCF\u6BB5\u5B89\u6392\uFF08\u8282\u6B21\u3001\u65F6\u95F4\u3001\u8BFE\u7A0B\u4EE3\u7801\u3001\u8BFE\u540D\u3001\u8001\u5E08\u3001\u4EBA\u6570\u3001\u4E34\u501F\u6D3B\u52A8\u7B49\uFF09\u3001\u7A7A\u95F2\u65F6\u6BB5\uFF1B\u67E5\u4ECA\u5929\u65F6\u9644\u4E0A\u73B0\u5728\u7684\u72B6\u6001\uFF08\u7A7A\u5230\u51E0\u70B9\uFF0C\u6216\u5728\u4E0A\u4EC0\u4E48\u3001\u5230\u51E0\u70B9\uFF09\u3002\u4E0D\u6307\u5B9A\u697C\u65F6\u67E5\u5168\u90E8\u6559\u5B66\u697C\uFF08\u6570\u636E\u8F83\u591A\uFF09\u3002",
    login: "uis",
    effect: "read",
    cacheTtl: REALTIME_TTL,
    params: {
      building: z3.string().optional().describe(`\u6559\u5B66\u697C\u4EE3\u7801\uFF0C\u591A\u4E2A\u7528\u9017\u53F7\u5206\u5F00\uFF1A${BUILDINGS.join("\u3001")}\uFF08H2 = \u4E8C\u6559\uFF0CHGX = \u5149\u534E\u697C\uFF09\uFF1B\u4E0D\u586B\u67E5\u5168\u90E8`),
      date: z3.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u65E5\u671F YYYY-MM-DD\uFF0C\u9ED8\u8BA4\u4ECA\u5929"),
      room: z3.string().optional().describe("\u53EA\u770B\u67D0\u95F4\u6559\u5BA4\uFF0C\u5982 H2101"),
      brief: flag("\u7B80\u8981\uFF1A\u4E0D\u5217\u6BCF\u8282\u7684\u8BFE\u7A0B\uFF0C\u53EA\u7ED9\u6C47\u603B\u3001\u5EA7\u4F4D\u3001\u73B0\u5728\u7684\u72B6\u6001\u548C\u7A7A\u95F2\u65F6\u6BB5\uFF08\u67E5\u5F88\u591A\u697C\u65F6\u7528\uFF09")
    },
    examples: ["fdu rooms day --building H2", "fdu rooms day --building H3,HGX --date 2026-11-10", "fdu rooms day --brief"],
    async run(ctx, a) {
      const today = shanghaiDay(ctx.now());
      const day = a.date ?? today;
      const list2 = a.building ? buildingList(a.building, 12) : BUILDINGS;
      const nowHm = day === today ? new Date(ctx.now() + 8 * 36e5).toISOString().slice(11, 16) : void 0;
      const errors = {};
      let periods;
      if (ctx.session.hasState()) await ensureWebvpn(ctx.session);
      const pages = await pool(list2, 3, async (b) => {
        try {
          const page = await roomsDayPage(ctx, b, day);
          periods ??= page.periods;
          const report = roomsReport(b, page, { nowHm, room: a.room });
          return a.brief ? { ...report, rooms: report.rooms.map(({ schedule: _s, ...rest }) => rest) } : report;
        } catch (e) {
          if (e instanceof FduError && e.code.startsWith("NEED_")) throw e;
          errors[b] = e.message;
          return void 0;
        }
      });
      const results = pages.filter((r) => !!r);
      const buildings = a.room ? results.filter((r) => r.rooms.length) : results;
      if (a.room && !buildings.length) throw new FduError("NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u6559\u5BA4 ${a.room}\u3002`, "\u68C0\u67E5\u6559\u5BA4\u53F7\uFF0C\u6216\u8005\u7528 --building \u6307\u5B9A\u697C\u3002");
      return {
        date: day,
        ...nowHm ? { now: nowHm } : {},
        periods: periods?.map((p) => `\u7B2C${p.no}\u8282 ${p.start}-${p.end}`),
        buildings,
        ...Object.keys(errors).length ? { errors } : {},
        note: "\u300C\u4E0D\u5F00\u653E\u81EA\u4FEE\u300D\u7B49\u6807\u6CE8\u7B97\u5360\u7528\uFF1B\u4E34\u65F6\u501F\u7528\u4EE5\u5B66\u6821\u7CFB\u7EDF\u4E3A\u51C6\u3002"
      };
    }
  }),
  op({
    name: "library.login",
    summary: "\u767B\u5F55\u56FE\u4E66\u9986\u300C\u6211\u7684\u501F\u9605\u300D\uFF1A\u6253\u5F00\u56FE\u4E66\u9986\u9875\u9762\uFF0C\u70B9\u300C\u767B\u5F55\u300D\uFF08\u8D70\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\uFF0C\u5DF2\u767B\u5F55\u590D\u65E6\u8D26\u53F7\u65F6\u4E00\u822C\u4E0D\u7528\u518D\u8F93\u5BC6\u7801\uFF09\uFF0C\u770B\u5230\u501F\u9605\u4FE1\u606F\u540E\u7A97\u53E3\u4F1A\u81EA\u52A8\u5173\u95ED\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: {},
    async run(ctx) {
      let ok = false;
      let token;
      let expiresIn;
      let listening = false;
      ctx.log("\u5DF2\u6253\u5F00\u56FE\u4E66\u9986\u9875\u9762\uFF1A\u8BF7\u70B9\u53F3\u4E0A\u89D2\u300C\u767B\u5F55\u300D\uFF0C\u767B\u5F55\u540E\u8FDB\u5165\u300C\u6211\u7684\u501F\u9605\u300D\uFF0C\u770B\u5230\u501F\u9605\u4FE1\u606F\u540E\u7A97\u53E3\u4F1A\u81EA\u52A8\u5173\u95ED\u3002");
      await ctx.session.withPage(OPAC, async (page) => {
        if (!listening) {
          listening = true;
          page.on("response", (res) => {
            if (!res.url().includes("fdulspgw.fudan.edu.cn/alsp/open-api/") || res.status() !== 200) return;
            if (res.url().includes("/oauth2/getToken")) {
              void res.json().then((j) => {
                if (typeof j?.data?.expires_in === "number") expiresIn = j.data.expires_in;
              }).catch(() => void 0);
            }
            const t = res.request().headers().access_token;
            if (t && res.url().includes("/elib5/")) {
              token = t;
              ok = true;
            }
          });
        }
        return ok;
      }, { headless: false, timeoutMs: 3e5 });
      if (!ok || !token) throw new FduError("NEED_LOGIN", "\u6CA1\u6709\u5B8C\u6210\u56FE\u4E66\u9986\u767B\u5F55\u3002", "\u91CD\u65B0\u8FD0\u884C `fdu library login`\uFF0C\u767B\u5F55\u540E\u70B9\u5F00\u300C\u6211\u7684\u501F\u9605\u300D\u3002");
      ctx.store.writeJson(LIB_TOKEN, { token, savedAt: new Date(ctx.now()).toISOString(), ...expiresIn ? { expiresAt: new Date(ctx.now() + expiresIn * 1e3).toISOString() } : {} });
      await ctx.session.save();
      return { loggedIn: true };
    }
  }),
  op({
    name: "library.loans",
    summary: "\u56FE\u4E66\u9986\u5728\u501F\u7684\u4E66\uFF1A\u4E66\u540D\u3001\u4F5C\u8005\u3001\u7D22\u4E66\u53F7\u3001\u9986\u85CF\u5730\u3001\u501F\u9605\u65E5\u671F\u3001\u5E94\u8FD8\u65E5\u671F\u3001\u8FD8\u5269\u51E0\u5929\u3001\u7EED\u501F\u6B21\u6570\uFF1B\u4EE5\u53CA\u8FD8\u80FD\u501F\u51E0\u672C\u3001\u903E\u671F\u51E0\u672C\u3001\u6B20\u8D39\u3002\u53EA\u770B\uFF0C\u4E0D\u7EED\u501F\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: {},
    examples: ["fdu library loans"],
    async run(ctx) {
      return withLibrary(ctx, (getJson) => readLoans(getJson, shanghaiDay(ctx.now())));
    }
  }),
  op({
    name: "library.history",
    summary: "\u56FE\u4E66\u9986\u501F\u9605\u5386\u53F2\uFF08\u4E66\u540D\u3001\u4F5C\u8005\u3001\u501F\u9605\u548C\u5F52\u8FD8\u65E5\u671F\uFF09\uFF0C\u6309\u9875\u8BFB\u53D6\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: { page: int("\u7B2C\u51E0\u9875\uFF0C\u9ED8\u8BA4 1", 1, 1e3), size: int("\u6BCF\u9875\u51E0\u6761\uFF0C\u9ED8\u8BA4 20", 1, 100) },
    async run(ctx, a) {
      return withLibrary(ctx, (getJson) => readHistory(getJson, a.page ?? 1, a.size ?? 20));
    }
  }),
  op({
    name: "library.search",
    summary: "\u590D\u65E6\u56FE\u4E66\u9986\u6587\u732E\u68C0\u7D22\uFF08\u8BBA\u6587\u3001\u56FE\u4E66\uFF1B\u8FD4\u56DE\u6807\u9898\u3001\u4F5C\u8005\u3001\u5E74\u4EFD\u3001\u6458\u8981\u3001DOI\u3001\u8BE6\u60C5\u9875\u94FE\u63A5\uFF09\u3002",
    login: "none",
    effect: "read",
    params: {
      query: z3.string().min(1).describe("\u68C0\u7D22\u8BCD"),
      scope: z3.enum(["articles", "all", "books"]).optional().describe("articles \u6587\u7AE0\uFF08\u9ED8\u8BA4\uFF09\u3001books \u56FE\u4E66\u671F\u520A\u3001all \u5168\u90E8"),
      field: z3.enum(["all", "title", "author", "subject", "fulltext"]).optional(),
      limit: int("\u8FD4\u56DE\u51E0\u6761\uFF0C\u9ED8\u8BA4 10", 1, 50),
      yearFrom: z3.coerce.number().int().optional(),
      yearTo: z3.coerce.number().int().optional(),
      sort: z3.enum(["relevance", "newest"]).optional(),
      peerReviewedOnly: flag("\u53EA\u770B\u540C\u884C\u8BC4\u5BA1"),
      fullTextOnly: flag("\u53EA\u770B\u6709\u5168\u6587\u7684")
    },
    examples: ['fdu library search --query "graph neural network molecule" --year-from 2022'],
    async run(ctx, a) {
      const lib = new LibrarySearch(async (url, headers) => {
        const r = await ctx.session.raw(url, { headers });
        return { status: r.status, text: r.text };
      });
      return lib.search({ ...a, limit: a.limit ?? 10 });
    }
  })
];

// src/ops/community.ts
import { z as z4 } from "zod";

// src/services/mail.ts
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
var DEFAULT_FUDAN_STUDENT_IMAP = { host: "imap.exmail.qq.com", port: 993 };
var SNIPPET_SOURCE_BYTES = 65536;
async function parseSource(uid, source) {
  const parsed = await simpleParser(source);
  const from = parsed.from?.value?.[0];
  const toList = Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : [];
  return {
    uid: String(uid),
    messageId: parsed.messageId,
    threadKey: parsed.references && [parsed.references].flat()[0] || parsed.messageId,
    from: { name: from?.name, address: from?.address ?? "" },
    to: toList.flatMap((t) => t.value.map((v) => v.address ?? "")),
    subject: parsed.subject ?? "(\u65E0\u4E3B\u9898)",
    date: (parsed.date ?? /* @__PURE__ */ new Date()).toISOString(),
    text: (parsed.text ?? "").slice(0, 8e3)
  };
}
function toMailError(error) {
  if (error instanceof FduError) return error;
  const code = error.code;
  const auth = error.authenticationFailed;
  if (auth || code === "AUTHENTICATIONFAILED") {
    return new FduError("NEED_MAIL_SETUP", "\u90AE\u7BB1\u767B\u5F55\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u90AE\u7BB1\u5730\u5740\u3001\u5BA2\u6237\u7AEF\u4E13\u7528\u5BC6\u7801\uFF0C\u5E76\u786E\u8BA4\u7F51\u9875\u90AE\u7BB1\u5DF2\u5F00\u542F IMAP\u3002", "\u8FD0\u884C `fdu mail setup --user \u5B66\u53F7@m.fudan.edu.cn` \u91CD\u65B0\u914D\u7F6E\u3002");
  }
  return new FduError("UPSTREAM", "\u8FDE\u4E0D\u4E0A\u90AE\u7BB1\u670D\u52A1\u5668\uFF0C\u8BF7\u68C0\u67E5\u670D\u52A1\u5668\u5730\u5740\u3001\u7AEF\u53E3\u548C\u7F51\u7EDC\u8FDE\u63A5\u540E\u91CD\u8BD5\u3002");
}
var ImapMailClient = class {
  constructor(config, createClient) {
    this.config = config;
    this.createClient = createClient;
  }
  config;
  createClient;
  connect() {
    if (this.createClient) return this.createClient(this.config);
    return new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: true,
      auth: { user: this.config.user, pass: this.config.password },
      logger: false,
      connectionTimeout: 2e4,
      greetingTimeout: 2e4,
      socketTimeout: 6e4
    });
  }
  async withInbox(fn) {
    const client = this.connect();
    try {
      await client.connect();
      const lock = await client.getMailboxLock("INBOX", { readOnly: true });
      try {
        return await fn(client);
      } finally {
        lock.release();
      }
    } catch (error) {
      throw toMailError(error);
    } finally {
      await client.logout().catch(() => void 0);
    }
  }
  async ping() {
    const client = this.connect();
    try {
      await client.connect();
      return true;
    } catch {
      return false;
    } finally {
      await client.logout().catch(() => void 0);
    }
  }
  /**
   * 列表读取：先只拉轻量的信封（发件人、主题）做筛选和截断，再仅对命中的前 limit 封拉前 64 KB 解析摘要，
   * 避免下载无关邮件和大附件。返回按最新在前排序。
   */
  async listSince(since, opts = {}) {
    const limit = opts.limit ?? 30;
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const maxScan = opts.maxScan ?? 500;
    const q = opts.query?.trim().toLowerCase();
    return this.withInbox(async (client) => {
      const uids = await client.search({ since }, { uid: true }) || [];
      const scanned = uids.slice(-Math.max(1, Math.floor(maxScan)));
      if (!scanned.length) return [];
      let pickedUids;
      if (q) {
        const matched = [];
        for (let offset = 0; offset < scanned.length; offset += 200) {
          for await (const msg of client.fetch(scanned.slice(offset, offset + 200), { uid: true, envelope: true }, { uid: true })) {
            const from = msg.envelope?.from?.[0];
            const hay = `${from?.name ?? ""} ${from?.address ?? ""} ${msg.envelope?.subject ?? ""}`.toLowerCase();
            if (hay.includes(q)) matched.push(msg.uid);
          }
        }
        pickedUids = matched.reverse().slice(0, limit);
      } else {
        pickedUids = [...scanned].reverse().slice(0, limit);
      }
      if (!pickedUids.length) return [];
      const byUid = /* @__PURE__ */ new Map();
      for (let offset = 0; offset < pickedUids.length; offset += 100) {
        for await (const msg of client.fetch(pickedUids.slice(offset, offset + 100), { uid: true, source: { start: 0, maxLength: SNIPPET_SOURCE_BYTES } }, { uid: true })) {
          if (!msg.source) continue;
          byUid.set(String(msg.uid), await parseSource(msg.uid, msg.source));
        }
      }
      return pickedUids.map((id) => byUid.get(String(id))).filter((m) => !!m);
    });
  }
  /** 按 UID 直接读单封邮件完整正文，不扫描整箱 */
  async fetchByUid(uid) {
    return this.withInbox(async (client) => {
      const msg = await client.fetchOne(uid, { uid: true, source: true }, { uid: true });
      if (!msg || !msg.source) return null;
      return parseSource(msg.uid, msg.source);
    });
  }
  async fetchSince(since, limit) {
    if (limit !== void 0 && (!Number.isFinite(limit) || limit <= 0)) return [];
    return this.withInbox(async (client) => {
      const out = [];
      const uids = await client.search({ since }, { uid: true }) || [];
      const recent = limit === void 0 ? uids : uids.slice(-Math.max(0, Math.floor(limit)));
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
};

// src/services/notice-parse.ts
import { load as load5 } from "cheerio";
var ROW = "li, tr, dd, dl, article, .news, .item, .list-item, .news_list > div, .list > div";
var FILE = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|jpe?g|png|gif)(\?|$)/i;
function validDate(y, m, d) {
  if (y < 2e3 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return void 0;
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return (/* @__PURE__ */ new Date(`${iso}T00:00:00Z`)).toISOString().startsWith(iso) ? iso : void 0;
}
function findDate(text2) {
  const full = /* @__PURE__ */ new Set();
  for (const m of text2.matchAll(/(?<!\d)(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?!\d)/g)) {
    const d = validDate(+m[1], +m[2], +m[3]);
    if (d) full.add(d);
  }
  if (full.size === 1) return [...full][0];
  if (full.size > 1) return null;
  const ym = text2.match(/(?<!\d)(20\d{2})\s*[-/.年]\s*(\d{1,2})(?![\d-/.])/);
  const rest = ym ? text2.replace(ym[0], " ") : "";
  const day = ym ? rest.match(/(?<!\d)(\d{1,2})(?!\d)/) : null;
  if (ym && day) return validDate(+ym[1], +ym[2], +day[1]) ?? void 0;
  return void 0;
}
function cleanText(s) {
  return s.replace(/\s+/g, " ").trim();
}
function parseNoticeList(html, pageUrl, opts = {}) {
  const $ = load5(html);
  const base = new URL(pageUrl);
  const found = /* @__PURE__ */ new Map();
  $("a[href]").each((_, el) => {
    const a = $(el);
    const row = a.closest(ROW);
    if (!row.length || row.is("body, html")) return;
    const hrefs = new Set(row.find("a[href]").map((_i, x) => $(x).attr("href")).get());
    if (hrefs.size !== 1) return;
    let url;
    try {
      url = new URL(a.attr("href"), base);
    } catch {
      return;
    }
    const sameSite = url.hostname === base.hostname || url.hostname.endsWith(".fudan.edu.cn");
    if (!/^https?:$/.test(url.protocol) || !sameSite || url.username || url.password || FILE.test(url.pathname)) return;
    if (url.href.replace(/#.*$/, "") === base.href.replace(/#.*$/, "")) return;
    url.hash = "";
    const title = cleanText(a.attr("title") || a.find("[title]").attr("title") || rowTitle($, a));
    if (title.length < 4 || /^(更多|more|首页|上一页|下一页|尾页)/i.test(title)) return;
    const date = rowDate($, row, title);
    if (date === null) return;
    if (!date && !opts.allowNoDate) return;
    if (!found.has(url.href)) found.set(url.href, { url: url.href, title, date: date || void 0 });
  });
  return [...found.values()].sort((x, y) => (y.date ?? "").localeCompare(x.date ?? ""));
}
function spaced($, el) {
  const copy = el.clone();
  copy.find("*").each((_i, x) => {
    $(x).prepend(" ").append(" ");
  });
  return cleanText(copy.text());
}
var DATE_ONLY = /^[\s\d年月日\-/.:：]+$/;
function rowDate($, row, title) {
  const marked = row.find('time, [class*="date"], [class*="time"], [class*="Date"]').first();
  if (marked.length) {
    const d = findDate(`${spaced($, marked)} ${marked.attr("datetime") ?? ""}`);
    if (d) return d;
  }
  const only = row.find("span, div, p, em, i, td, font").filter((_i, x) => {
    const t = cleanText($(x).text());
    return t.length >= 4 && DATE_ONLY.test(t) && /20\d{2}/.test(t);
  }).first();
  if (only.length) {
    const parent = only.parent();
    const d = findDate(spaced($, parent.is(row) ? only : parent));
    if (d) return d;
  }
  return findDate(spaced($, row).split(title).join(" "));
}
function rowTitle($, a) {
  const candidates = a.find('.title, .tit, [class*="tt"], h3, h4, p, span').map((_i, x) => cleanText($(x).text())).get().filter((t) => t.length >= 6 && !DATE_ONLY.test(t));
  const text2 = candidates[0] ?? cleanText(a.text());
  return text2.replace(/(?<!\d)20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?/g, "");
}
var BODY = [".wp_articlecontent", ".v_news_content", "#vsb_content", ".article-content", ".article_content", ".content-con", ".TRS_Editor", ".entry-content", "article", ".article", ".content", "#content"];
function parseNoticeDetail(html, pageUrl) {
  const $ = load5(html);
  $("script, style, noscript, nav, header, footer").remove();
  const hasContent = (x) => cleanText($(x).text()).length > 30 || $(x).find("[pdfsrc], iframe[src], embed[src], img").length > 0;
  let body3;
  for (const sel of BODY) {
    const el = $(sel).filter((_i, x) => hasContent(x)).first();
    if (el.length) {
      body3 = el;
      break;
    }
  }
  if (!body3) {
    let best;
    let bestLen = 0;
    $("div, td, section").each((_i, x) => {
      const own = $(x).clone();
      own.children("div, section, table, ul").remove();
      const len = cleanText(own.text()).length;
      const linkLen = cleanText(own.find("a").text()).length;
      if (len > bestLen && linkLen < len / 2) {
        best = x;
        bestLen = len;
      }
    });
    body3 = best ? $(best) : $("body");
  }
  const base = new URL(pageUrl);
  const attachments = [];
  const addFile = (raw, name) => {
    if (!raw) return;
    try {
      const url = new URL(raw, base);
      if (FILE.test(url.pathname) && !attachments.some((f) => f.url === url.href)) {
        attachments.push({ name: name || decodeURIComponent(url.pathname.split("/").pop() ?? "\u9644\u4EF6"), url: url.href });
      }
    } catch {
    }
  };
  body3.find("a[href]").each((_i, x) => addFile($(x).attr("href"), cleanText($(x).text())));
  body3.find("[pdfsrc]").each((_i, x) => addFile($(x).attr("pdfsrc"), /['"]title['"]\s*:\s*['"]([^'"]+)['"]/.exec($(x).attr("sudyfile-attr") ?? "")?.[1] ?? ""));
  body3.find("iframe[src], embed[src]").each((_i, x) => addFile($(x).attr("src"), ""));
  if (!attachments.length) $("[pdfsrc], iframe[src], embed[src]").each((_i, x) => addFile($(x).attr("pdfsrc") ?? $(x).attr("src"), ""));
  body3.find("br").replaceWith("\n");
  body3.find("p, div, li, tr, h1, h2, h3, h4").each((_i, x) => {
    $(x).append("\n");
  });
  const text2 = body3.text().replace(/[ \t 　]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const meta = cleanText($(".arti_metas, .article-info, .info, .time, .date, .news_meta, .arti-metas, .view-info").first().text());
  const labeled = cleanText($("body").text()).match(/(?:发布(?:日期|时间)|日期|时间)\s*[:：]\s*(20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2})/)?.[1];
  const title = cleanText($(".arti_title, .article-title, .news_title, .view-title, .art-tit h3, h1").first().text()) || cleanText($("title").text()).replace(/\s*[-|_].*$/, "");
  return { title: title || void 0, date: findDate(meta) || (labeled ? findDate(labeled) : void 0) || void 0, text: text2, attachments };
}

// src/services/notice-sources.ts
var dept = (id, name, url) => ({ id, name, url, group: "\u5B66\u6821\u90E8\u95E8" });
var school = (id, name, url) => ({ id, name, url, group: "\u9662\u7CFB" });
var NOTICE_SOURCES = [
  dept("jwc", "\u6559\u52A1\u5904", "https://jwc.fudan.edu.cn/9397/list.htm"),
  dept("gs", "\u7814\u7A76\u751F\u9662", "https://gs.fudan.edu.cn/tzgg/list.htm"),
  dept("fao", "\u56FD\u9645\u5408\u4F5C\u4E0E\u4EA4\u6D41\u5904", "https://fao.fudan.edu.cn/15884/list.htm"),
  dept("xianghui", "\u76F8\u8F89\u5B66\u5802", "https://xianghui.fudan.edu.cn/cate/81"),
  dept("cec", "\u82F1\u8BED\u6559\u5B66\u90E8", "https://cec.fudan.edu.cn/23080/list.htm"),
  dept("fdty", "\u4F53\u80B2\u6559\u5B66\u90E8", "https://fdty.fudan.edu.cn/29222/list.htm"),
  dept("bwc", "\u4FDD\u536B\u5904", "https://baoweichu.fudan.edu.cn/6707/list.htm"),
  dept("zwc", "\u603B\u52A1\u5904", "https://zongwuchu.fudan.edu.cn/16531/list.htm"),
  dept("cwc", "\u8D22\u52A1\u5904", "https://cwc.fudan.edu.cn/12185/list.htm"),
  dept("ices", "\u56FD\u9645\u6587\u5316\u4EA4\u6D41\u5B66\u9662", "https://ices.fudan.edu.cn/6758/list.htm"),
  school("chinese", "\u4E2D\u56FD\u8BED\u8A00\u6587\u5B66\u7CFB", "https://chinese.fudan.edu.cn/tzgg/list.htm"),
  school("dfll", "\u5916\u56FD\u8BED\u8A00\u6587\u5B66\u5B66\u9662", "https://dfll.fudan.edu.cn/27751/list.htm"),
  school("xwxy", "\u65B0\u95FB\u5B66\u9662", "https://xwxy.fudan.edu.cn/ggl/list.htm"),
  school("history", "\u5386\u53F2\u5B66\u7CFB", "https://history.fudan.edu.cn/xwzx/tzgg.htm"),
  school("philosophy", "\u54F2\u5B66\u5B66\u9662", "https://philosophy.fudan.edu.cn/tzgg_20877/list.htm"),
  school("sirpa", "\u56FD\u9645\u5173\u7CFB\u4E0E\u516C\u5171\u4E8B\u52A1\u5B66\u9662", "https://sirpa.fudan.edu.cn/35036/list.htm"),
  school("som", "\u9A6C\u514B\u601D\u4E3B\u4E49\u5B66\u9662", "https://som.fudan.edu.cn/15048/list.htm"),
  school("law", "\u6CD5\u5B66\u9662", "https://law.fudan.edu.cn/28093/list.htm"),
  school("econ", "\u7ECF\u6D4E\u5B66\u9662", "https://econ.fudan.edu.cn/xwzx/tzgg.htm"),
  school("fisf", "\u56FD\u9645\u91D1\u878D\u5B66\u9662", "https://fisf.fudan.edu.cn/lists-notice.html"),
  school("tourism", "\u65C5\u6E38\u5B66\u7CFB", "https://tourism.fudan.edu.cn/xwzx/tzgg.htm"),
  school("chm", "\u6587\u7269\u4E0E\u535A\u7269\u9986\u5B66\u7CFB", "https://www.chm.fudan.edu.cn/tzgg/list.htm"),
  school("math", "\u6570\u5B66\u79D1\u5B66\u5B66\u9662", "https://math.fudan.edu.cn/30286/list.htm"),
  school("phys", "\u7269\u7406\u5B66\u7CFB", "https://phys.fudan.edu.cn/7453/list.htm"),
  school("chemistry", "\u5316\u5B66\u7CFB", "https://chemistry.fudan.edu.cn/45208/list.htm"),
  school("polymer", "\u9AD8\u5206\u5B50\u79D1\u5B66\u7CFB", "https://polymer.fudan.edu.cn/31394/list.htm"),
  school("imp", "\u6838\u79D1\u5B66\u4E0E\u6280\u672F\u7CFB", "https://imp.fudan.edu.cn/48897/list.htm"),
  school("life", "\u751F\u547D\u79D1\u5B66\u5B66\u9662", "https://life.fudan.edu.cn/28139/list.htm"),
  school("environment", "\u73AF\u5883\u79D1\u5B66\u4E0E\u5DE5\u7A0B\u7CFB", "https://environment.fudan.edu.cn/26493/list.htm"),
  school("atmsci", "\u5927\u6C14\u4E0E\u6D77\u6D0B\u79D1\u5B66\u7CFB", "https://atmsci.fudan.edu.cn/annoucement/list.htm"),
  school("sds", "\u5927\u6570\u636E\u5B66\u9662", "https://sds.fudan.edu.cn/zytz/list.htm"),
  school("ai", "\u8BA1\u7B97\u4E0E\u667A\u80FD\u521B\u65B0\u5B66\u9662", "https://ai.fudan.edu.cn/24257/list.htm"),
  school("fit", "\u672A\u6765\u4FE1\u606F\u521B\u65B0\u5B66\u9662", "https://fit.fudan.edu.cn/Data/List/event"),
  school("icmne", "\u96C6\u6210\u7535\u8DEF\u4E0E\u5FAE\u7EB3\u7535\u5B50\u521B\u65B0\u5B66\u9662", "https://icmne.fudan.edu.cn/tzgg/list.htm"),
  school("bme", "\u751F\u7269\u533B\u5B66\u5DE5\u7A0B\u4E0E\u6280\u672F\u521B\u65B0\u5B66\u9662", "https://bme-college.fudan.edu.cn/tzgg/list.htm"),
  school("ciram", "\u667A\u80FD\u673A\u5668\u4EBA\u4E0E\u5148\u8FDB\u5236\u9020\u521B\u65B0\u5B66\u9662", "https://ciram.fudan.edu.cn/tzgg/list.htm"),
  school("icome", "\u667A\u80FD\u6750\u6599\u4E0E\u672A\u6765\u80FD\u6E90\u521B\u65B0\u5B66\u9662", "https://icome.fudan.edu.cn/49262/list.htm"),
  school("basicmed", "\u57FA\u7840\u533B\u5B66\u9662", "https://basicmed.fudan.edu.cn/30927/list.htm"),
  school("sph", "\u516C\u5171\u536B\u751F\u5B66\u9662", "https://sph.fudan.edu.cn/ac/7"),
  school("spfdu", "\u836F\u5B66\u9662", "https://spfdu.fudan.edu.cn/28477/list.htm"),
  school("nursing", "\u62A4\u7406\u5B66\u9662", "https://nursing.fudan.edu.cn/tzgg/list.htm"),
  school("sfms", "\u6CD5\u533B\u5B66\u4E0E\u6CD5\u5EAD\u79D1\u5B66\u5B66\u9662", "https://sfms.fudan.edu.cn/51779/list.htm")
];
function aliases(name) {
  const short = name.replace(/^(复旦大学)/, "").replace(/(创新学院|学院|学系|系)$/, "");
  return [name, short].filter((s) => s.length >= 2);
}
function ownSchoolSources(school2) {
  const text2 = school2?.trim();
  if (!text2) return [];
  return NOTICE_SOURCES.filter((s) => s.group === "\u9662\u7CFB" && aliases(s.name).some((a) => text2.includes(a) || a.includes(text2)));
}
function findNoticeSource(query) {
  const q = query.trim();
  if (!q) return void 0;
  const alias = { \u56FD\u4EA4\u5904: "fao", \u56FD\u9645\u4EA4\u6D41\u5904: "fao", \u7814\u9662: "gs", \u7ECF\u9662: "econ", \u8BA1\u9662: "ai", \u8BA1\u7B97\u673A: "ai", \u5927\u6570\u636E: "sds", \u6570\u9662: "math", \u7269\u7406: "phys", \u5316\u5B66: "chemistry", \u65B0\u9662: "xwxy", \u5916\u9662: "dfll", \u4E2D\u6587\u7CFB: "chinese", \u6CD5\u9662: "law", \u5386\u53F2: "history", \u54F2\u9662: "philosophy", \u56FD\u52A1: "sirpa", \u4F53\u80B2\u90E8: "fdty", \u82F1\u8BED\u90E8: "cec", \u516C\u536B: "sph", \u836F\u5B66: "spfdu", \u62A4\u7406: "nursing", \u57FA\u533B: "basicmed", \u751F\u79D1: "life", \u73AF\u5883: "environment", \u5FAE\u7535\u5B50: "icmne", \u96C6\u6210\u7535\u8DEF: "icmne" };
  const id = alias[q] ?? q;
  return NOTICE_SOURCES.find((s) => s.id === id) ?? NOTICE_SOURCES.find((s) => s.name === q) ?? ownSchoolSources(q)[0] ?? NOTICE_SOURCES.find((s) => s.name.includes(q) || q.includes(s.name));
}

// src/services/treehole.ts
var FORUM = "https://forum.fduhole.com/api";
var AUTH = "https://auth.fduhole.com/api";
var DANKE = "https://danke.fduhole.com/api";
var TreeholeLoginError = class extends Error {
  constructor(message = "\u9700\u8981\u767B\u5F55\u6811\u6D1E\u8D26\u53F7\uFF1A\u8FD0\u884C fdu hole login\u3002") {
    super(message);
    this.name = "TreeholeLoginError";
  }
};
var TreeholeError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "TreeholeError";
  }
};
var clean2 = (s, max = 600) => (typeof s === "string" ? s : "").replace(/!\[[^\]]*\]\([^)]*\)/g, "[\u56FE\u7247]").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
var TreeholeClient = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  route;
  now() {
    return this.deps.now?.() ?? Date.now();
  }
  /** 校园网内直连，否则走 WebVPN（结果缓存 10 分钟） */
  async via() {
    this.route ??= this.deps.route?.get() ?? void 0;
    if (this.route && this.now() < this.route.until) return this.route.via;
    let via = "webvpn";
    try {
      const res = await this.deps.fetch(`${FORUM}/divisions`, { timeoutMs: 3e3, retries: 0 });
      if (res.status > 0 && /json/.test(res.contentType)) via = "direct";
    } catch {
    }
    this.setRoute(via);
    if (via === "webvpn") this.deps.log?.("\u6811\u6D1E\u53EA\u5BF9\u6821\u56ED\u7F51\u5F00\u653E\uFF0C\u7ECF WebVPN \u8FDE\u63A5\uFF08\u7B2C\u4E00\u6B21\u8981\u542F\u52A8\u6D4F\u89C8\u5668\uFF0C\u7EA6 10\u201320 \u79D2\uFF09\u2026\u2026");
    return via;
  }
  setRoute(via) {
    this.route = { via, until: this.now() + 10 * 6e4 };
    this.deps.route?.set(this.route);
  }
  /** 发请求；WebVPN 会话失效时重新建立一次 */
  async send(url, init = {}) {
    const via = await this.via();
    if (via === "direct") {
      const direct = await this.deps.fetch(url, init).catch(() => void 0);
      if (direct && (/json/.test(direct.contentType) || !/<html/i.test(direct.text))) return direct;
      this.setRoute("webvpn");
    }
    const target = toWebvpnUrl(url);
    let res = await this.deps.fetch(target, init);
    if (vpnLoginPage(res)) {
      this.deps.log?.("WebVPN \u4F1A\u8BDD\u8FC7\u671F\u4E86\uFF0C\u6B63\u5728\u91CD\u65B0\u5EFA\u7ACB\u2026\u2026");
      await this.deps.ensureWebvpn();
      res = await this.deps.fetch(target, init);
      if (vpnLoginPage(res)) throw new TreeholeError("WebVPN \u767B\u5F55\u6CA1\u6709\u6210\u529F\uFF1A\u8BF7\u5148\u8FD0\u884C fdu login --webvpn\uFF0C\u518D\u767B\u5F55\u6811\u6D1E\u3002");
    }
    return res;
  }
  parse(res) {
    if (!/json/.test(res.contentType)) {
      console.warn("[fdu \u6811\u6D1E] \u8FD4\u56DE\u7684\u4E0D\u662F\u6570\u636E", res.status, res.url, pageTitle(res.text));
      throw new TreeholeError(`\u6811\u6D1E\u670D\u52A1\u8FD4\u56DE\u7684\u4E0D\u662F\u6570\u636E\uFF08${res.status}\uFF0C${hostOf(res.url)}${pageTitle(res.text) ? `\u300C${pageTitle(res.text)}\u300D` : ""}\uFF09\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5\u3002`);
    }
    try {
      return JSON.parse(res.text);
    } catch {
      throw new TreeholeError("\u6811\u6D1E\u670D\u52A1\u8FD4\u56DE\u7684\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\u3002");
    }
  }
  /** 用树洞账号登录，换取令牌（密码不保存） */
  async login(email, password) {
    const res = await this.send(`${AUTH}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
    const data = this.parse(res);
    if (!data.access || !data.refresh) throw new TreeholeError(data.message ? `\u6811\u6D1E\u767B\u5F55\u5931\u8D25\uFF1A${data.message}` : "\u6811\u6D1E\u767B\u5F55\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u90AE\u7BB1\u548C\u5BC6\u7801\u3002");
    this.deps.tokens.set({ access: data.access, refresh: data.refresh });
  }
  logout() {
    this.deps.tokens.set(null);
  }
  loggedIn() {
    return !!this.deps.tokens.get();
  }
  async refresh() {
    const t = this.deps.tokens.get();
    if (!t) return false;
    const res = await this.send(`${AUTH}/refresh`, { method: "POST", headers: { Authorization: `Bearer ${t.refresh}` } });
    if (res.status >= 400) return false;
    const data = this.parse(res);
    if (!data.access) return false;
    this.deps.tokens.set({ access: data.access, refresh: data.refresh ?? t.refresh });
    return true;
  }
  /** 带令牌的 GET；令牌过期时刷新一次 */
  async get(url, params = {}) {
    const q = Object.entries(params).filter(([, v]) => v !== void 0 && v !== "").map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
    const full = q ? `${url}?${q}` : url;
    for (let attempt = 0; attempt < 2; attempt++) {
      const t = this.deps.tokens.get();
      if (!t) throw new TreeholeLoginError();
      const res = await this.send(full, { headers: { Authorization: `Bearer ${t.access}`, Accept: "application/json" } });
      if (res.status === 401) {
        if (attempt === 0 && await this.refresh()) continue;
        this.deps.tokens.set(null);
        throw new TreeholeLoginError("\u6811\u6D1E\u767B\u5F55\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u8FD0\u884C fdu hole login \u91CD\u65B0\u767B\u5F55\u3002");
      }
      if (res.status === 404) throw new TreeholeError("\u6CA1\u6709\u627E\u5230\uFF08\u53EF\u80FD\u5DF2\u88AB\u5220\u9664\u6216\u9690\u85CF\uFF09\u3002");
      if (res.status >= 400) {
        const msg = (() => {
          try {
            return JSON.parse(res.text).message;
          } catch {
            return void 0;
          }
        })();
        throw new TreeholeError(`\u6811\u6D1E\u670D\u52A1\u8FD4\u56DE ${res.status}${msg ? `\uFF1A${msg}` : ""}`);
      }
      return this.parse(res);
    }
    throw new TreeholeLoginError();
  }
  // ---------- 树洞 ----------
  async searchFloors(keyword, opts = {}) {
    const now = Math.floor(this.now() / 1e3);
    const floors = await this.get(`${FORUM}/floors/search`, {
      search: keyword,
      offset: 0,
      size: Math.min(30, opts.limit ?? 15),
      accurate: opts.accurate ? "true" : void 0,
      start_time: opts.withinDays ? now - opts.withinDays * 86400 : void 0,
      end_time: opts.withinDays ? now : void 0
    });
    return (Array.isArray(floors) ? floors : []).map((f) => floorView(f, 300));
  }
  async hole(holeId, opts = {}) {
    const hole = await this.get(`${FORUM}/holes/${holeId}`);
    const floors = await this.get(`${FORUM}/floors`, { hole_id: holeId, start_floor: opts.start ?? 0, length: Math.min(50, opts.length ?? 30) });
    return { ...holeView(hole), floors: (Array.isArray(floors) ? floors : []).map((f) => floorView(f, 600)) };
  }
  async latest(opts = {}) {
    const holes = await this.get(`${FORUM}/holes`, { division_id: opts.divisionId ?? 1, length: Math.min(20, opts.length ?? 10), tag: opts.tag });
    return (Array.isArray(holes) ? holes : []).map(holeView);
  }
  async divisions() {
    const d = await this.get(`${FORUM}/divisions`);
    return (Array.isArray(d) ? d : []).map((x) => ({ division_id: x.division_id, name: x.name, description: clean2(x.description, 80) }));
  }
  // ---------- 蛋壳课评 ----------
  async searchCourses(keyword, limit = 10) {
    const r = await this.get(`${DANKE}/v3/course_groups/search`, { query: keyword, page: 1, page_size: Math.min(20, limit) });
    const items = Array.isArray(r) ? r : r.items ?? [];
    return items.map((g) => ({ course_group_id: g.id, name: g.name, code: g.code, department: g.department, credits: g.credits, campus: g.campus_name, review_count: g.review_count, course_count: g.course_count }));
  }
  async courseReviews(groupId, maxReviews = 12) {
    const g = await this.get(`${DANKE}/v3/course_groups/${groupId}`);
    const reviews = (g.course_list ?? []).flatMap((c) => (c.review_list ?? []).map((rv) => ({
      teachers: c.teachers,
      term: c.year ? `${c.year} \u5B66\u5E74\u7B2C ${c.semester ?? "?"} \u5B66\u671F` : void 0,
      title: clean2(rv.title, 80),
      content: clean2(rv.content, 800),
      time: rv.time_created?.slice(0, 10),
      rating: rv.rank ? { overall: rv.rank.overall, content: rv.rank.content, workload: rv.rank.workload, assessment: rv.rank.assessment } : void 0,
      votes: rv.vote,
      remark: rv.remark
    })));
    reviews.sort((a, b) => (b.remark ?? 0) - (a.remark ?? 0) || (b.votes ?? 0) - (a.votes ?? 0));
    return {
      name: g.name,
      code: g.code,
      department: g.department,
      credits: g.credits,
      review_count: g.review_count,
      teachers: [...new Set((g.course_list ?? []).map((c) => c.teachers).filter(Boolean))],
      reviews: reviews.slice(0, Math.min(30, maxReviews))
    };
  }
};
function vpnLoginPage(r) {
  if (isWebvpnLogin(r.url)) return true;
  if (/json/.test(r.contentType)) return false;
  return /<html/i.test(r.text) && (/cas_login|webvpn/i.test(r.text) || /资源访问|统一身份认证/.test(pageTitle(r.text)));
}
function pageTitle(html) {
  return (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").trim().slice(0, 40);
}
function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "\u672A\u77E5\u5730\u5740";
  }
}
function floorView(f, max) {
  return { hole_id: f.hole_id, floor_id: f.floor_id, floor: f.ranking, who: f.anonyname, time: f.time_created?.slice(0, 16).replace("T", " "), likes: f.like, reply_to: f.reply_to || void 0, content: clean2(f.content, max) };
}
function holeView(h) {
  const first2 = h.floors?.first_floor ?? h.floors?.prefetch?.[0];
  return { hole_id: h.hole_id, division_id: h.division_id, tags: (h.tags ?? []).map((t) => t.name).filter(Boolean), replies: h.reply, views: h.view, time: h.time_created?.slice(0, 16).replace("T", " "), first_floor: clean2(first2?.content, 300) };
}

// src/ops/community.ts
function treehole(ctx) {
  return new TreeholeClient({
    fetch: (url, init) => viaWebvpnAware(ctx, url, init),
    // 走到这里说明 WebVPN 已经把请求带回登录页：本地记的「WebVPN 有效」作废，重新建立
    ensureWebvpn: () => {
      ctx.session.webvpnAliveAt = void 0;
      return ensureWebvpn(ctx.session);
    },
    tokens: {
      get: () => ctx.store.readJson(HOLE),
      set: (t) => {
        if (t) ctx.store.writeJson(HOLE, t);
        else ctx.store.remove(HOLE);
      }
    },
    route: {
      get: () => ctx.store.readJson(NET2)?.treehole ?? null,
      set: (r) => ctx.store.writeJson(NET2, { ...ctx.store.readJson(NET2), treehole: r })
    },
    log: ctx.log,
    now: ctx.now
  });
}
function mailClient(ctx) {
  const cfg = ctx.store.readJson(MAIL);
  if (!cfg?.user || !cfg.password) throw new FduError("NEED_MAIL_SETUP", "\u8FD8\u6CA1\u6709\u914D\u7F6E\u5B66\u751F\u90AE\u7BB1\u3002", "\u8FD0\u884C `fdu mail setup --user \u5B66\u53F7@m.fudan.edu.cn`\uFF0C\u8F93\u5165\u7F51\u9875\u90AE\u7BB1\u91CC\u751F\u6210\u7684\u5BA2\u6237\u7AEF\u4E13\u7528\u5BC6\u7801\u3002");
  return new ImapMailClient(cfg);
}
var COMMUNITY_OPS = [
  // ======================= 学校通知 =======================
  op({
    name: "notices.sources",
    summary: "\u5185\u7F6E\u7684\u5B66\u6821\u90E8\u95E8\u548C\u9662\u7CFB\u5B98\u7F51\u901A\u77E5\u6765\u6E90\uFF08id\u3001\u540D\u79F0\u3001\u7F51\u5740\uFF09\u3002",
    login: "none",
    effect: "read",
    cache: false,
    params: {},
    async run() {
      return NOTICE_SOURCES;
    }
  }),
  op({
    name: "notices.list",
    summary: "\u67D0\u4E2A\u90E8\u95E8 / \u9662\u7CFB\u5B98\u7F51\u6700\u65B0\u7684\u901A\u77E5\u5217\u8868\uFF08\u6807\u9898\u3001\u65E5\u671F\u3001\u94FE\u63A5\uFF09\u3002",
    login: "none",
    effect: "read",
    params: { source: z4.string().describe("\u6765\u6E90 id \u6216\u540D\u79F0\uFF0C\u5982 jwc\u3001\u6559\u52A1\u5904\u3001\u8BA1\u7B97\u673A\u5B66\u9662"), limit: int("\u8FD4\u56DE\u51E0\u6761\uFF0C\u9ED8\u8BA4 20", 1, 100) },
    examples: ["fdu notices list --source \u6559\u52A1\u5904"],
    async run(ctx, a) {
      const source = NOTICE_SOURCES.find((s) => s.id === a.source) ?? findNoticeSource(a.source);
      if (!source) throw new FduError("NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u901A\u77E5\u6765\u6E90\u300C${a.source}\u300D\u3002`, "\u7528 `fdu notices sources` \u67E5\u770B\u53EF\u7528\u6765\u6E90\u3002");
      const page = await ctx.session.raw(source.url);
      if (page.status >= 400) throw new FduError("UPSTREAM", `${source.name}\u7F51\u7AD9\u8FD4\u56DE ${page.status}\uFF08\u90E8\u5206\u9662\u7CFB\u7F51\u7AD9\u53EA\u5141\u8BB8\u6821\u56ED\u7F51\u8BBF\u95EE\uFF09\u3002`);
      return { source: source.name, url: source.url, notices: parseNoticeList(page.text, page.url).slice(0, a.limit ?? 20) };
    }
  }),
  op({
    name: "notices.read",
    summary: "\u8BFB\u4E00\u6761\u901A\u77E5\u7684\u6B63\u6587\u3001\u53D1\u5E03\u65E5\u671F\u548C\u9644\u4EF6\u94FE\u63A5\u3002",
    login: "none",
    effect: "read",
    params: { url: z4.string().url().describe("\u901A\u77E5\u94FE\u63A5\uFF08\u6765\u81EA notices list\uFF09") },
    async run(ctx, a) {
      if (!/^https?:\/\//.test(a.url)) throw new FduError("BAD_ARGS", "\u53EA\u652F\u6301 http / https \u94FE\u63A5\u3002");
      if (!isFudanHost(a.url)) throw new FduError("BAD_ARGS", "\u53EA\u80FD\u8BFB\u590D\u65E6\u7F51\u7AD9\uFF08*.fudan.edu.cn\uFF09\u4E0A\u7684\u901A\u77E5\u3002", "\u94FE\u63A5\u8BF7\u7528 fdu notices list \u8FD4\u56DE\u7684\u3002");
      const page = await ctx.session.raw(a.url);
      if (!isFudanHost(page.url)) throw new FduError("BAD_ARGS", "\u8FD9\u4E2A\u94FE\u63A5\u8DF3\u8F6C\u5230\u4E86\u590D\u65E6\u4EE5\u5916\u7684\u7F51\u7AD9\uFF0C\u6CA1\u6709\u8BFB\u53D6\u3002");
      if (page.status >= 400) throw new FduError("UPSTREAM", `\u7F51\u7AD9\u8FD4\u56DE ${page.status}`);
      const d = parseNoticeDetail(page.text, page.url);
      return { url: page.url, ...d, text: d.text.slice(0, 2e4) };
    }
  }),
  // ======================= 树洞与蛋壳课评 =======================
  op({
    name: "hole.login",
    summary: "\u767B\u5F55\u6811\u6D1E\uFF08\u65E6\u631E\uFF09\u8D26\u53F7\uFF1A\u5BC6\u7801\u53EA\u7528\u6765\u6362\u53D6\u4EE4\u724C\uFF0C\u4E0D\u4FDD\u5B58\u3002\u6821\u5916\u4F1A\u81EA\u52A8\u8D70 WebVPN\uFF08\u9700\u8981\u5148 fdu login\uFF09\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: { email: z4.string().email().describe("\u6811\u6D1E\u8D26\u53F7\u90AE\u7BB1\uFF0C\u901A\u5E38\u662F \u5B66\u53F7@m.fudan.edu.cn") },
    async run(ctx, a) {
      const password = await needPrompt(ctx)("\u6811\u6D1E\u5BC6\u7801\uFF08\u8F93\u5165\u65F6\u4E0D\u4F1A\u663E\u793A\uFF0C\u8F93\u5B8C\u6309\u56DE\u8F66\uFF1B\u5BC6\u7801\u4E0D\u4F1A\u4FDD\u5B58\uFF09\uFF1A", { hidden: true });
      await treehole(ctx).login(a.email, password);
      return { loggedIn: true };
    }
  }),
  op({
    name: "hole.logout",
    summary: "\u5220\u9664\u672C\u673A\u4FDD\u5B58\u7684\u6811\u6D1E\u4EE4\u724C\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: {},
    async run(ctx) {
      return { removed: ctx.store.remove(HOLE) };
    }
  }),
  op({
    name: "hole.search",
    summary: "\u5728\u6811\u6D1E\u91CC\u641C\u7D22\u5E16\u5B50\u697C\u5C42\uFF08\u533F\u540D\u540C\u5B66\u7684\u4E2A\u4EBA\u770B\u6CD5\uFF0C\u4E0D\u662F\u4E8B\u5B9E\uFF09\u3002",
    login: "hole",
    effect: "read",
    params: { keyword: z4.string().min(1), limit: int("\u8FD4\u56DE\u51E0\u6761\uFF0C\u9ED8\u8BA4 10", 1, 50), days: int("\u53EA\u770B\u6700\u8FD1\u51E0\u5929", 1, 3650), accurate: flag("\u7CBE\u786E\u5339\u914D") },
    async run(ctx, a) {
      return treehole(ctx).searchFloors(a.keyword, { limit: a.limit, withinDays: a.days, accurate: a.accurate });
    }
  }),
  op({
    name: "hole.read",
    summary: "\u8BFB\u4E00\u4E2A\u6811\u6D1E\u5E16\u5B50\uFF08\u6D1E\u53F7\uFF09\u53CA\u5176\u697C\u5C42\u3002",
    login: "hole",
    effect: "read",
    params: { id: z4.coerce.number().int().positive().describe("\u6D1E\u53F7"), start: int("\u4ECE\u7B2C\u51E0\u697C\u5F00\u59CB", 0, 1e5), length: int("\u8BFB\u51E0\u697C\uFF0C\u9ED8\u8BA4 30", 1, 100) },
    async run(ctx, a) {
      return treehole(ctx).hole(a.id, { start: a.start, length: a.length });
    }
  }),
  op({
    name: "hole.latest",
    summary: "\u6811\u6D1E\u6700\u65B0\u7684\u5E16\u5B50\u3002",
    login: "hole",
    effect: "read",
    params: { length: int("\u51E0\u6761\uFF0C\u9ED8\u8BA4 10", 1, 50), tag: z4.string().optional().describe("\u6807\u7B7E") },
    async run(ctx, a) {
      return treehole(ctx).latest({ length: a.length, tag: a.tag });
    }
  }),
  op({
    name: "danke.search",
    summary: "\u5728\u86CB\u58F3\u8BFE\u8BC4\uFF08danke.fduhole.com\uFF0C\u65E6\u631E\u7684\u8BFE\u7A0B\u8BC4\u4EF7\uFF09\u91CC\u641C\u7D22\u8BFE\u7A0B\u3002",
    login: "hole",
    effect: "read",
    params: { keyword: z4.string().min(1).describe("\u8BFE\u7A0B\u540D\u6216\u8BFE\u7A0B\u4EE3\u7801"), limit: int("\u51E0\u6761\uFF0C\u9ED8\u8BA4 10", 1, 50) },
    async run(ctx, a) {
      return treehole(ctx).searchCourses(a.keyword, a.limit);
    }
  }),
  op({
    name: "danke.reviews",
    summary: "\u67D0\u95E8\u8BFE\u5728\u86CB\u58F3\u8BFE\u8BC4\u4E0A\u7684\u8BC4\u4EF7\uFF08\u8BC4\u5206\u3001\u4F5C\u4E1A\u91CF\u3001\u7ED9\u5206\u3001\u5404\u8001\u5E08\u7684\u8BC4\u4EF7\uFF09\u3002",
    login: "hole",
    effect: "read",
    params: { id: z4.coerce.number().int().positive().describe("\u8BFE\u7A0B\u7EC4 id\uFF08\u6765\u81EA danke search \u7684 course_group_id\uFF09"), max: int("\u6700\u591A\u51E0\u6761\u8BC4\u4EF7\uFF0C\u9ED8\u8BA4 12", 1, 50) },
    async run(ctx, a) {
      return treehole(ctx).courseReviews(a.id, a.max);
    }
  }),
  // ======================= 学生邮箱 =======================
  op({
    name: "mail.setup",
    summary: "\u914D\u7F6E\u5B66\u751F\u90AE\u7BB1\uFF08IMAP\uFF0C\u53EA\u8BFB\uFF09\uFF1A\u9700\u8981\u7F51\u9875\u90AE\u7BB1\u91CC\u751F\u6210\u7684\u5BA2\u6237\u7AEF\u4E13\u7528\u5BC6\u7801\uFF1B\u5BC6\u7801\u4EE5\u660E\u6587\u4FDD\u5B58\u5728\u672C\u673A\u914D\u7F6E\u76EE\u5F55\uFF08\u6743\u9650 600\uFF09\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: { user: z4.string().email().describe("\u90AE\u7BB1\u5730\u5740"), host: z4.string().optional().describe(`IMAP \u670D\u52A1\u5668\uFF0C\u9ED8\u8BA4 ${DEFAULT_FUDAN_STUDENT_IMAP.host}`), port: int("\u7AEF\u53E3\uFF0C\u9ED8\u8BA4 993", 1, 65535) },
    async run(ctx, a) {
      const password = await needPrompt(ctx)("\u5BA2\u6237\u7AEF\u4E13\u7528\u5BC6\u7801\uFF08\u8F93\u5165\u65F6\u4E0D\u4F1A\u663E\u793A\uFF0C\u8F93\u5B8C\u6309\u56DE\u8F66\uFF09\uFF1A", { hidden: true });
      const cfg = { host: a.host ?? DEFAULT_FUDAN_STUDENT_IMAP.host, port: a.port ?? DEFAULT_FUDAN_STUDENT_IMAP.port, user: a.user, password };
      if (!await new ImapMailClient(cfg).ping()) throw new FduError("NEED_MAIL_SETUP", "\u8FDE\u4E0D\u4E0A\u90AE\u7BB1\u3002", "\u68C0\u67E5\u90AE\u7BB1\u5730\u5740\u3001\u5BA2\u6237\u7AEF\u4E13\u7528\u5BC6\u7801\uFF0C\u5E76\u786E\u8BA4\u7F51\u9875\u90AE\u7BB1\u5DF2\u5F00\u542F IMAP\u3002");
      ctx.store.writeJson(MAIL, cfg);
      return { configured: true, user: cfg.user, file: ctx.store.path(MAIL) };
    }
  }),
  op({
    name: "mail.forget",
    summary: "\u5220\u9664\u672C\u673A\u4FDD\u5B58\u7684\u90AE\u7BB1\u914D\u7F6E\u548C\u5BC6\u7801\u3002",
    login: "none",
    effect: "auth",
    mcp: false,
    params: {},
    async run(ctx) {
      return { removed: ctx.store.remove(MAIL) };
    }
  }),
  op({
    name: "mail.list",
    summary: "\u6536\u4EF6\u7BB1\u91CC\u6700\u8FD1\u7684\u90AE\u4EF6\uFF08\u53D1\u4EF6\u4EBA\u3001\u4E3B\u9898\u3001\u65F6\u95F4\u3001\u6458\u8981\uFF09\uFF1B\u53EA\u8BFB\uFF0C\u4E0D\u6539\u53D8\u5DF2\u8BFB\u72B6\u6001\u3002",
    login: "mail",
    effect: "read",
    sensitive: true,
    params: { days: int("\u6700\u8FD1\u51E0\u5929\uFF0C\u9ED8\u8BA4 7", 1, 365), limit: int("\u6700\u591A\u51E0\u5C01\uFF0C\u9ED8\u8BA4 30", 1, 200), query: z4.string().optional().describe("\u53EA\u770B\u53D1\u4EF6\u4EBA\u6216\u4E3B\u9898\u91CC\u5305\u542B\u8FD9\u4E2A\u8BCD\u7684") },
    async run(ctx, a) {
      const list2 = await mailClient(ctx).listSince(new Date(ctx.now() - (a.days ?? 7) * DAY), { limit: a.limit ?? 30, query: a.query });
      return list2.map((m) => ({ uid: m.uid, from: m.from, subject: m.subject, date: m.date, dateShanghai: shanghaiDate(m.date), snippet: m.text.replace(/\s+/g, " ").slice(0, 200) }));
    }
  }),
  op({
    name: "mail.read",
    summary: "\u8BFB\u4E00\u5C01\u90AE\u4EF6\u7684\u6B63\u6587\uFF08\u6309 uid\uFF0C\u6765\u81EA mail list\uFF09\u3002",
    login: "mail",
    effect: "read",
    sensitive: true,
    cache: false,
    params: { uid: z4.string().regex(/^\d+$/), days: int("\u517C\u5BB9\u4FDD\u7559\u53C2\u6570\uFF0C\u6309 uid \u76F4\u63A5\u8BFB\u53D6\u65F6\u4E0D\u518D\u9700\u8981", 1, 365) },
    async run(ctx, a) {
      const m = await mailClient(ctx).fetchByUid(a.uid);
      if (!m) throw new FduError("NOT_FOUND", `\u6536\u4EF6\u7BB1\u91CC\u6CA1\u6709\u627E\u5230 uid \u4E3A ${a.uid} \u7684\u90AE\u4EF6\u3002`, "\u7528 `fdu mail list` \u786E\u8BA4\u6700\u65B0\u7684 uid\u3002");
      return m;
    }
  })
];

// src/ops/ehall.ts
import { existsSync as existsSync5, mkdirSync as mkdirSync3 } from "node:fs";
import { z as z5 } from "zod";

// src/services/ehall.ts
var EHALL_HOME = "https://ehall.fudan.edu.cn/";
var EHALL_SSO = "https://ehall.fudan.edu.cn/fudan_rh/frontend/cas/index?redirect=https://ehall.fudan.edu.cn&channel=90001";
var EHALL_SEARCH = "https://ehall.fudan.edu.cn/appmarket/frontend/default/search";
var EHALL_DETAIL = "https://ehall.fudan.edu.cn/fudan/frontend/app-market/service-detail";
var EHALL_APPS_FALLBACK = [
  "https://ehall.fudan.edu.cn/appmarket/frontend/default/getApp?terminal_url=true",
  "https://ehall.fudan.edu.cn/plugins/frontend/default/apps"
];
var XHR_HEADERS = { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" };
var str2 = (v) => typeof v === "string" && v.trim() ? v.trim() : void 0;
var idStr = (v) => typeof v === "number" && Number.isFinite(v) ? String(v) : str2(v);
var plainText = (v) => {
  const s = str2(v);
  if (!s) return void 0;
  const clean3 = s.replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return clean3 ? clean3.length > 400 ? `${clean3.slice(0, 400)}\u2026` : clean3 : void 0;
};
function pickUrl(o) {
  const extra = o.extra_url && typeof o.extra_url === "object" ? o.extra_url : {};
  for (const raw of [o.url, extra.pc_url, extra.app_url, o.pc_url, o.app_url, o.service_url, o.link]) {
    const s = str2(raw);
    if (s && /^https?:\/\//i.test(s)) return s;
  }
  return void 0;
}
function normalizeEhallApp(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw;
  const name = str2(o.name) ?? str2(o.title) ?? str2(o.app_name) ?? str2(o.service_name);
  if (!name) return null;
  const id = idStr(o.id) ?? idStr(o.app_id) ?? idStr(o.source_id);
  const url = pickUrl(o);
  if (!id && !url) return null;
  const category = str2(o.cate_name) ?? str2(o.category_name) ?? str2(o.service_scene_name);
  const department = str2(o.service_depart_name) ?? str2(o.depart_name) ?? str2(o.department_name);
  const description = plainText(o.intro) ?? plainText(o.dsc) ?? plainText(o.description);
  const inschoolOnly = Number(o.restrict_inschool) === 1 ? true : void 0;
  const extra = o.extra_url && typeof o.extra_url === "object" ? o.extra_url : {};
  const wechatOnly = !url && (!!str2(extra.wechat_url) || !!str2(extra.xcx_appid) || !!str2(extra.wechat_xcx_appid)) ? true : void 0;
  return {
    ...id ? { id } : {},
    name,
    ...category ? { category } : {},
    ...department ? { department } : {},
    ...url ? { url } : {},
    ...description ? { description } : {},
    ...inschoolOnly ? { inschoolOnly } : {},
    ...wechatOnly ? { wechatOnly } : {}
  };
}
function parseEhallAppsResponse(body3) {
  let json;
  try {
    json = JSON.parse(body3);
  } catch {
    return [];
  }
  if (json.e !== void 0 && Number(json.e) !== 0) return [];
  const d = json.d;
  const items = [];
  const collect = (node, depth = 0) => {
    if (!node || depth > 4) return;
    if (Array.isArray(node)) {
      for (const x of node) {
        if (x && typeof x === "object" && !Array.isArray(x)) {
          const app = normalizeEhallApp(x);
          if (app) items.push(app);
          else collect(x, depth + 1);
        }
      }
      return;
    }
    if (typeof node === "object") {
      const obj = node;
      if (obj.info && typeof obj.info === "object") {
        const app = normalizeEhallApp(obj.info);
        if (app) {
          items.push(app);
          return;
        }
      }
      for (const v of Object.values(obj)) collect(v, depth + 1);
    }
  };
  collect(d);
  const byKey = /* @__PURE__ */ new Map();
  for (const app of items) {
    const key = app.id ? `id:${app.id}` : `url:${app.url}`;
    const prev = byKey.get(key);
    if (!prev || !prev.url && app.url || !prev.department && app.department) byKey.set(key, app);
  }
  return [...byKey.values()];
}
var ehallReady = (u) => {
  try {
    const x = new URL(u);
    return x.hostname === "ehall.fudan.edu.cn" && !x.pathname.includes("/cas/index") && !x.pathname.includes("/login");
  } catch {
    return false;
  }
};
function isJsonOk(res) {
  if (res.status !== 200) return false;
  try {
    const j = JSON.parse(res.text);
    return j && typeof j === "object" && (j.e === void 0 || Number(j.e) === 0);
  } catch {
    return false;
  }
}
async function ensureEhallSession(reader) {
  const r = await reader.getText(EHALL_SSO).catch(() => void 0);
  if (r && ehallReady(r.url)) return;
  if (reader.render) {
    await reader.render(EHALL_SSO, (_html, url) => ehallReady(url));
    return;
  }
  throw new NeedLoginError("jwfw", void 0, { url: EHALL_HOME });
}
async function ehallGet(reader, url) {
  let r = await reader.getText(url, { headers: XHR_HEADERS });
  if (!isJsonOk(r)) {
    await ensureEhallSession(reader);
    r = await reader.getText(url, { headers: XHR_HEADERS });
  }
  return r;
}
async function readEhallDetail(reader, appId) {
  const url = `${EHALL_DETAIL}?${new URLSearchParams({ app_id: appId, terminal_url: "true" })}`;
  const r = await ehallGet(reader, url);
  if (!isJsonOk(r)) return null;
  return parseEhallAppsResponse(r.text)[0] ?? null;
}
function filterEhallApps(apps, opts = {}) {
  const words = (opts.keyword ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const cat = opts.category?.trim().toLowerCase();
  const limit = opts.limit ?? 30;
  return apps.filter((a) => {
    if (cat && !(a.category ?? "").toLowerCase().includes(cat)) return false;
    if (!words.length) return true;
    const hay = `${a.name} ${a.category ?? ""} ${a.department ?? ""} ${a.description ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).slice(0, limit);
}
async function searchEhallApps(reader, opts = {}) {
  const kw = opts.keyword?.trim() ?? "";
  const queryWord = kw.split(/\s+/)[0] ?? "";
  const searchUrl = `${EHALL_SEARCH}?${new URLSearchParams({ keyword: queryWord, terminal_url: "true" })}`;
  const r = await ehallGet(reader, searchUrl);
  if (!isJsonOk(r)) {
    throw new FduError("UPSTREAM", `ehall \u670D\u52A1\u641C\u7D22\u63A5\u53E3\u8FD4\u56DE\u5F02\u5E38\uFF08HTTP ${r.status}\uFF09\u3002`, "\u7A0D\u540E\u518D\u8BD5\uFF1B\u5982\u679C\u767B\u5F55\u8FC7\u671F\uFF0C\u8FD0\u884C `fdu login`\u3002");
  }
  let all = parseEhallAppsResponse(r.text);
  if (!all.length && !queryWord) {
    for (const fallback of EHALL_APPS_FALLBACK) {
      const fr = await reader.getText(fallback, { headers: XHR_HEADERS }).catch(() => void 0);
      if (fr && isJsonOk(fr)) {
        all = parseEhallAppsResponse(fr.text);
        if (all.length) break;
      }
    }
  }
  const filtered = filterEhallApps(all, {
    // 服务端已按 queryWord 搜过，本地只在多词或传了 category 时再细筛
    keyword: kw.includes(" ") ? kw : void 0,
    category: opts.category,
    limit: opts.limit ?? 30
  });
  const enriched = [];
  let detailCalls = 0;
  for (const app of filtered) {
    if (!app.url && app.id && detailCalls < 5) {
      detailCalls++;
      const detail = await readEhallDetail(reader, app.id).catch(() => null);
      enriched.push(detail ? { ...app, ...detail } : app);
    } else {
      enriched.push(app);
    }
  }
  return { total: all.length, apps: enriched };
}
var EHALL_TASKS = "https://ehall.fudan.edu.cn/personal/frontend/task";
var EHALL_NOTIFY = "https://ehall.fudan.edu.cn/personal/frontend/task/notify";
function parseEhallTasksResponse(body3) {
  let json;
  try {
    json = JSON.parse(body3);
  } catch {
    return [];
  }
  if (json.e !== void 0 && Number(json.e) !== 0) return [];
  const out = [];
  const walk = (node, depth = 0) => {
    if (!node || depth > 4) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const o = item;
        const title = plainText(o.title) ?? plainText(o.name) ?? plainText(o.subject) ?? plainText(o.task_name) ?? plainText(o.content);
        if (title) {
          const id = idStr(o.id) ?? idStr(o.task_id) ?? idStr(o.wid);
          const status = str2(o.status_name) ?? str2(o.state_name) ?? str2(o.status) ?? str2(o.state);
          const app = str2(o.app_name) ?? str2(o.source_name) ?? str2(o.service_name) ?? str2(o.category);
          const time = str2(o.created_at) ?? str2(o.create_time) ?? str2(o.update_time) ?? str2(o.time) ?? str2(o.send_time);
          const url = pickUrl(o);
          out.push({
            ...id ? { id } : {},
            title,
            ...status ? { status } : {},
            ...app ? { app } : {},
            ...time ? { time } : {},
            ...url ? { url } : {}
          });
        } else {
          walk(item, depth + 1);
        }
      }
      return;
    }
    if (typeof node === "object") {
      for (const v of Object.values(node)) walk(v, depth + 1);
    }
  };
  walk(json.d);
  return out;
}
async function readEhallTasks(reader) {
  const tr = await ehallGet(reader, EHALL_TASKS);
  if (!isJsonOk(tr)) throw new FduError("UPSTREAM", `ehall \u5F85\u529E\u63A5\u53E3\u8FD4\u56DE\u5F02\u5E38\uFF08HTTP ${tr.status}\uFF09\u3002`, "\u7A0D\u540E\u518D\u8BD5\uFF1B\u5982\u679C\u767B\u5F55\u8FC7\u671F\uFF0C\u8FD0\u884C `fdu login`\u3002");
  const nr = await reader.getText(EHALL_NOTIFY, { headers: XHR_HEADERS }).catch(() => void 0);
  return {
    tasks: parseEhallTasksResponse(tr.text),
    notifications: nr && isJsonOk(nr) ? parseEhallTasksResponse(nr.text) : []
  };
}

// src/services/page-read.ts
import { load as load6 } from "cheerio";
var FUDAN_HOST = (h) => h === "fudan.edu.cn" || h.endsWith(".fudan.edu.cn");
var CAMPUS_IP = (h) => /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
var SECRET_KEY = /token|secret|password|passwd|cookie|session|sesctx|ticket|csrf|authkey|apikey/i;
var DANGEROUS_CLICK = /提交|确认|删除|退选|退课|支付|付款|缴费|注销|撤销|放弃|保存|申请提交|立即预约|预约提交|submit|delete|confirm|pay/i;
function resolveCampusUrl(raw, opts = {}) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new FduError("BAD_ARGS", `\u4E0D\u662F\u6709\u6548\u7684\u7F51\u5740\uFF1A${raw}`);
  }
  if (!/^https?:$/.test(u.protocol)) throw new FduError("BAD_ARGS", "\u53EA\u652F\u6301 http / https \u7F51\u5740\u3002");
  if (u.username || u.password) throw new FduError("BAD_ARGS", "\u7F51\u5740\u91CC\u4E0D\u80FD\u5E26\u7528\u6237\u540D\u6216\u5BC6\u7801\u3002");
  if (u.hostname === WEBVPN_HOST) return { targetUrl: u.href, viaWebvpn: true };
  if (opts.webvpn) {
    if (!FUDAN_HOST(u.hostname) && !CAMPUS_IP(u.hostname)) {
      throw new FduError("BAD_ARGS", "\u53EA\u80FD\u8BBF\u95EE\u590D\u65E6\u7F51\u7AD9\uFF08*.fudan.edu.cn\uFF09\u6216\u6821\u56ED\u5185\u7F51\uFF0810.x.x.x\uFF09\u9875\u9762\u3002");
    }
    return { targetUrl: toWebvpnUrl(u.href), viaWebvpn: true };
  }
  if (!FUDAN_HOST(u.hostname)) {
    throw new FduError("BAD_ARGS", "\u53EA\u80FD\u8BBF\u95EE\u590D\u65E6\u7F51\u7AD9\uFF08*.fudan.edu.cn\uFF09\u4E0A\u7684\u9875\u9762\u3002", "\u5982\u679C\u8FD9\u662F\u6821\u56ED\u5185\u7F51\u5730\u5740\uFF0810.x.x.x\uFF09\uFF0C\u52A0\u4E0A --webvpn\u3002");
  }
  return { targetUrl: u.href, viaWebvpn: false };
}
function isAllowedCampusUrl(raw) {
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && FUDAN_HOST(u.hostname);
  } catch {
    return false;
  }
}
function cleanLine(s) {
  return s.replace(/[\t\u00a0 ]+/g, " ").trim();
}
function trimJson(v, depth = 0) {
  if (v === null || v === void 0 || typeof v === "boolean" || typeof v === "number") return v;
  if (typeof v === "string") return v.length > 500 ? `${v.slice(0, 500)}\u2026` : v;
  if (depth >= 5) return "\u2026";
  if (Array.isArray(v)) {
    const head = v.slice(0, 30).map((x) => trimJson(x, depth + 1));
    return v.length > 30 ? [...head, `\u2026\uFF08\u5171 ${v.length} \u9879\uFF09`] : head;
  }
  if (typeof v === "object") {
    const out = {};
    let count = 0;
    for (const [k, val] of Object.entries(v)) {
      if (SECRET_KEY.test(k)) continue;
      if (++count > 40) {
        out["\u2026"] = "\u5176\u4F59\u5B57\u6BB5\u5DF2\u7701\u7565";
        break;
      }
      out[k] = trimJson(val, depth + 1);
    }
    return out;
  }
  return void 0;
}
function extractPage(snapshot, opts = {}) {
  const maxChars = opts.maxChars ?? 2e4;
  const $ = load6(snapshot.html);
  const title = cleanLine(snapshot.title || $("title").first().text() || $("h1").first().text() || "");
  $("script, style, noscript, svg, template").remove();
  const tables = [];
  $("table").each((_, tbl) => {
    if (tables.length >= 20) return;
    const trs = $(tbl).find("tr").toArray();
    if (!trs.length) return;
    const allRows = [];
    for (const tr of trs.slice(0, 101)) {
      const cells = $(tr).children("th, td").map((_i, c) => cleanLine($(c).text())).get();
      if (cells.some(Boolean)) allRows.push(cells);
    }
    if (!allRows.length) return;
    const firstIsHeader = $(trs[0]).children("th").length > 0 || allRows.length > 1;
    const headers = firstIsHeader ? allRows[0] : [];
    const rows = firstIsHeader ? allRows.slice(1, 100) : allRows.slice(0, 100);
    if (headers.length + rows.length >= 2) tables.push({ headers, rows });
  });
  const controls = [];
  const seenCtrl = /* @__PURE__ */ new Set();
  const addCtrl = (c) => {
    if (controls.length >= 40 || !c.label) return;
    const key = `${c.kind}:${c.label}`;
    if (seenCtrl.has(key)) return;
    seenCtrl.add(key);
    controls.push(c);
  };
  $('[role="tab"], .el-tabs__item, .ant-tabs-tab').each((_, el) => {
    addCtrl({ kind: "tab", label: cleanLine($(el).text()).slice(0, 40) });
  });
  $('button, [role="button"], input[type="button"], input[type="submit"]').each((_, el) => {
    const label = cleanLine($(el).text() || $(el).attr("value") || $(el).attr("aria-label") || "").slice(0, 40);
    addCtrl({ kind: "button", label });
  });
  $('input:not([type="hidden"]):not([type="button"]):not([type="submit"]), textarea, select').each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const id = $(el).attr("id");
    const forLabel = id ? cleanLine($(`label[for="${id}"]`).first().text()) : "";
    const parentLabel = cleanLine($(el).closest("label, .el-form-item, .ant-form-item").find("label, .el-form-item__label, .ant-form-item-label").first().text());
    const label = (forLabel || parentLabel || cleanLine($(el).attr("placeholder") || $(el).attr("aria-label") || $(el).attr("name") || "")).slice(0, 50);
    if (!label) return;
    if (tag === "select") {
      const options = $(el).find("option").map((_i, o) => cleanLine($(o).text())).get().filter(Boolean).slice(0, 15);
      addCtrl({ kind: "select", label, ...options.length ? { options } : {} });
    } else if (tag === "textarea") {
      addCtrl({ kind: "textarea", label });
    } else {
      const type = $(el).attr("type") || "text";
      if (type === "password") return;
      addCtrl({ kind: "input", label, type });
    }
  });
  const seenLinks = /* @__PURE__ */ new Set();
  const links = [];
  const baseHref = snapshot.url.split("#")[0];
  $("a[href]").each((_, a) => {
    if (links.length >= 50) return;
    const href = $(a).attr("href")?.trim();
    if (!href || href.startsWith("#") || /^javascript:/i.test(href)) return;
    let abs;
    try {
      abs = new URL(href, snapshot.url);
    } catch {
      return;
    }
    if (!/^https?:$/.test(abs.protocol) || !FUDAN_HOST(abs.hostname)) return;
    abs.hash = "";
    if (abs.href === baseHref || seenLinks.has(abs.href)) return;
    const label = cleanLine($(a).text() || $(a).attr("title") || "");
    if (label.length < 2) return;
    seenLinks.add(abs.href);
    links.push({ text: label.slice(0, 80), url: abs.href });
  });
  $("br").replaceWith("\n");
  $("p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, dt, dd").each((_, el) => {
    $(el).append("\n");
  });
  const rawText = $("body").text().split("\n").map(cleanLine).filter(Boolean).join("\n").replace(/\n{3,}/g, "\n\n");
  const truncated = rawText.length > maxChars;
  const text2 = truncated ? rawText.slice(0, maxChars) : rawText;
  const apiData = [];
  let apiBudget = 16e3;
  for (const item of snapshot.apiResponses ?? []) {
    if (apiBudget <= 0) break;
    const trimmed = trimJson(item.data);
    const size = JSON.stringify(trimmed)?.length ?? 0;
    if (size <= 2) continue;
    if (size > apiBudget && apiData.length > 0) continue;
    apiData.push({ url: item.url, data: trimmed });
    apiBudget -= size;
  }
  return {
    url: snapshot.url,
    title,
    text: text2,
    ...truncated ? { truncated: true } : {},
    tables,
    ...controls.length ? { controls } : {},
    links,
    ...apiData.length ? { apiData } : {}
  };
}

// src/ops/ehall.ts
async function openWithAutoWebvpn(ctx, targetUrl, viaWebvpn, inspectOpts) {
  if (viaWebvpn) {
    await ensureWebvpn(ctx.session);
    return ctx.session.inspectPage(targetUrl, inspectOpts);
  }
  try {
    return await ctx.session.inspectPage(targetUrl, inspectOpts);
  } catch (e) {
    if (!transientError(e)) throw e;
    ctx.log("\u76F4\u8FDE\u8D85\u65F6\u6216\u8FDE\u4E0D\u4E0A\uFF08\u53EF\u80FD\u662F\u4EC5\u9650\u6821\u5185\u7F51\u7684\u670D\u52A1\uFF09\uFF0C\u81EA\u52A8\u6539\u8D70 WebVPN \u91CD\u8BD5\u2026\u2026");
    await ensureWebvpn(ctx.session);
    return ctx.session.inspectPage(toWebvpnUrl(targetUrl), inspectOpts);
  }
}
var StepSchema = z5.discriminatedUnion("action", [
  z5.object({ action: z5.literal("click"), text: z5.string().min(1).max(80) }),
  z5.object({ action: z5.literal("fill"), label: z5.string().min(1).max(80), value: z5.string().max(4e3) }),
  z5.object({ action: z5.literal("select"), label: z5.string().min(1).max(80), value: z5.string().min(1).max(200) }),
  z5.object({ action: z5.literal("download"), text: z5.string().min(1).max(80), out: z5.string().max(260).optional() }),
  z5.object({ action: z5.literal("upload"), label: z5.string().min(1).max(80).optional(), file: z5.string().min(1).max(400) }),
  z5.object({ action: z5.literal("wait"), seconds: z5.number().min(0.5).max(10).optional() })
]);
function parseSteps(raw) {
  if (!raw?.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new FduError("BAD_ARGS", "--steps \u5FC5\u987B\u662F\u5408\u6CD5\u7684 JSON \u6570\u7EC4\u3002", `\u793A\u4F8B\uFF1A--steps '[{"action":"click","text":"\u6211\u7684\u7533\u8BF7"}]'`);
  }
  const checked = z5.array(StepSchema).max(20).safeParse(parsed);
  if (!checked.success) {
    throw new FduError("BAD_ARGS", `\u4EA4\u4E92\u6B65\u9AA4\u683C\u5F0F\u4E0D\u5BF9\uFF1A${checked.error.issues[0]?.message ?? "\u8BF7\u68C0\u67E5\u5B57\u6BB5"}`, "\u6BCF\u6B65\u652F\u6301 click / fill / select / download / upload / wait\u3002");
  }
  return checked.data;
}
var EHALL_OPS = [
  op({
    name: "ehall.apps",
    summary: "\u641C\u7D22\u590D\u65E6\u7F51\u4E0A\u529E\u4E8B\u670D\u52A1\u5927\u5385\uFF08ehall\uFF09\u7684\u670D\u52A1\u548C\u5E94\u7528\u5165\u53E3\uFF08\u540D\u79F0\u3001\u5206\u7C7B\u3001\u90E8\u95E8\u3001\u5165\u53E3\u94FE\u63A5\u3001\u662F\u5426\u4EC5\u9650\u6821\u5185\u7F51\uFF09\uFF1B\u590D\u7528\u590D\u65E6\u8D26\u53F7\u767B\u5F55\uFF0C\u53EA\u8BFB\u3002\u627E\u5230\u5165\u53E3\u540E\u53EF\u7528 `fdu ehall read --url <\u94FE\u63A5>` \u67E5\u770B\u5185\u5BB9\u3002",
    login: "uis",
    effect: "read",
    params: {
      keyword: z5.string().optional().describe("\u5173\u952E\u8BCD\uFF08\u591A\u4E2A\u8BCD\u7528\u7A7A\u683C\u5206\u5F00\uFF09\uFF0C\u5982\u300C\u5956\u5B66\u91D1\u300D\u300C\u9009\u8BFE\u300D\u300C\u4F4F\u5BBF\u300D"),
      category: z5.string().optional().describe("\u53EA\u770B\u67D0\u4E2A\u5206\u7C7B"),
      appId: z5.string().regex(/^\d+$/).optional().describe("\u76F4\u63A5\u6309 app_id \u67E5\u5355\u4E2A\u670D\u52A1\u7684\u8BE6\u60C5\u548C\u5165\u53E3\u5730\u5740"),
      limit: int("\u6700\u591A\u8FD4\u56DE\u51E0\u6761\uFF0C\u9ED8\u8BA4 30", 1, 200)
    },
    examples: ["fdu ehall apps --keyword \u5956\u5B66\u91D1", "fdu ehall apps --keyword \u6210\u7EE9 --limit 10", "fdu ehall apps --app-id 30187"],
    async run(ctx, a) {
      const reader = ctx.session.reader("jwfw");
      if (a.appId) {
        const detail = await readEhallDetail(reader, a.appId);
        if (!detail) throw new FduError("NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u7F16\u53F7\u4E3A ${a.appId} \u7684 ehall \u670D\u52A1\u3002`);
        return { url: EHALL_HOME, total: 1, apps: [detail] };
      }
      const { total, apps } = await searchEhallApps(reader, { keyword: a.keyword, category: a.category, limit: a.limit ?? 30 });
      return { url: EHALL_HOME, total, apps };
    }
  }),
  op({
    name: "ehall.tasks",
    summary: "\u590D\u65E6\u7F51\u4E0A\u529E\u4E8B\u670D\u52A1\u5927\u5385\uFF08ehall\uFF09\u4E2A\u4EBA\u4E2D\u5FC3\u7684\u5F85\u529E\u4E8B\u9879\u3001\u5BA1\u6279\u8FDB\u5EA6\u4E0E\u6D88\u606F\u901A\u77E5\uFF08\u53EA\u8BFB\uFF09\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: {},
    examples: ["fdu ehall tasks"],
    async run(ctx) {
      return readEhallTasks(ctx.session.reader("jwfw"));
    }
  }),
  op({
    name: "ehall.read",
    summary: "\u901A\u7528\u53EA\u8BFB\u9875\u9762\u8BFB\u53D6\uFF1A\u7528\u590D\u65E6\u8D26\u53F7\u4F1A\u8BDD\u5728\u65E0\u754C\u9762\u6D4F\u89C8\u5668\u91CC\u6253\u5F00\u4EFB\u610F\u590D\u65E6\u6821\u5185\u9875\u9762\uFF08*.fudan.edu.cn\uFF0C\u76F4\u8FDE\u4E0D\u901A\u65F6\u81EA\u52A8\u5207 WebVPN\uFF09\uFF0C\u53EF\u9009\u7528 --click \u5207\u6362 Tab / \u7FFB\u9875\uFF0C\u63D0\u53D6\u6807\u9898\u3001\u6B63\u6587\u3001\u8868\u683C\u3001\u53EF\u4EA4\u4E92\u63A7\u4EF6\uFF08controls\uFF09\u3001\u7AD9\u5185\u94FE\u63A5\u4EE5\u53CA\u8131\u654F\u540E\u7684 JSON \u6570\u636E\u3002\u53EA\u8BFB\uFF0C\u7981\u6B62\u70B9\u51FB\u63D0\u4EA4/\u5220\u9664/\u652F\u4ED8\u7C7B\u6309\u94AE\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: {
      url: z5.string().url().describe("\u8981\u8BFB\u53D6\u7684\u590D\u65E6\u6821\u5185\u9875\u9762\u5730\u5740\uFF08\u5982 ehall.apps \u8FD4\u56DE\u7684\u94FE\u63A5\uFF09"),
      click: z5.string().optional().describe("\u6253\u5F00\u540E\u4F9D\u6B21\u70B9\u51FB\u7684\u53EA\u8BFB Tab \u6216\u5BFC\u822A\u6587\u5B57\uFF08\u591A\u4E2A\u7528\u9017\u53F7\u5206\u5F00\uFF09\uFF0C\u5982\u300C\u6211\u7684\u7533\u8BF7\u300D\uFF1B\u7981\u6B62\u70B9\u63D0\u4EA4/\u786E\u8BA4/\u5220\u9664/\u652F\u4ED8\u7C7B\u6309\u94AE"),
      webvpn: flag("\u5F3A\u5236\u7ECF WebVPN \u8BBF\u95EE\uFF08\u8BBF\u95EE 10.x.x.x \u6821\u56ED\u5185\u7F51\u5730\u5740\u65F6\u4F7F\u7528\uFF09"),
      wait: int("\u7B49\u9875\u9762\u5F02\u6B65\u6570\u636E\u52A0\u8F7D\u51E0\u79D2\uFF0C\u9ED8\u8BA4 3", 1, 15),
      maxChars: int("\u6B63\u6587\u6700\u591A\u8FD4\u56DE\u591A\u5C11\u5B57\uFF0C\u9ED8\u8BA4 20000", 1e3, 1e5)
    },
    examples: ['fdu ehall read --url https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp --click "\u6211\u7684\u7533\u8BF7"', "fdu ehall read --url http://10.64.130.6/day.asp?b=H2 --webvpn"],
    async run(ctx, a) {
      const { targetUrl, viaWebvpn } = resolveCampusUrl(a.url, { webvpn: a.webvpn });
      const clicks = (a.click ?? "").split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      const dangerous = clicks.find((c) => DANGEROUS_CLICK.test(c));
      if (dangerous) {
        throw new FduError("BAD_ARGS", `ehall.read \u53EA\u5141\u8BB8\u53EA\u8BFB\u5BFC\u822A\uFF0C\u4E0D\u5141\u8BB8\u70B9\u51FB\u300C${dangerous}\u300D\u3002`, "\u9700\u8981\u6267\u884C\u586B\u5199\u6216\u63D0\u4EA4\u7B49\u5199\u5165\u64CD\u4F5C\u65F6\uFF0C\u5148\u5411\u7528\u6237\u786E\u8BA4\uFF0C\u518D\u4F7F\u7528 `fdu ehall act`\u3002");
      }
      const snap = await openWithAutoWebvpn(ctx, targetUrl, viaWebvpn, {
        waitMs: (a.wait ?? 3) * 1e3,
        timeoutMs: 3e4,
        platform: "jwfw",
        steps: clicks.map((text2) => ({ action: "click", text: text2 }))
      });
      if (!isAllowedCampusUrl(snap.url)) {
        throw new FduError("BAD_ARGS", "\u8FD9\u4E2A\u94FE\u63A5\u8DF3\u8F6C\u5230\u4E86\u590D\u65E6\u4EE5\u5916\u7684\u7F51\u7AD9\uFF0C\u5DF2\u505C\u6B62\u8BFB\u53D6\u3002");
      }
      return { ...extractPage(snap, { maxChars: a.maxChars ?? 2e4 }), ...snap.executed ? { executed: snap.executed } : {} };
    }
  }),
  op({
    name: "ehall.act",
    summary: "\u5728\u590D\u65E6\u6821\u5185\u9875\u9762\uFF08*.fudan.edu.cn\uFF09\u6267\u884C\u771F\u5B9E\u4EA4\u4E92\u6216\u5199\u5165\u64CD\u4F5C\uFF08\u70B9\u51FB\u3001\u586B\u5199\u8868\u5355\u3001\u9009\u62E9\u4E0B\u62C9\u9879\u3001\u4E0B\u8F7D\u8BC1\u660E\u6587\u4EF6\u3001\u4E0A\u4F20\u9644\u4EF6\uFF09\uFF1A\u652F\u6301\u76F4\u63A5\u6267\u884C\uFF0C\u4E5F\u652F\u6301 --handoff \u6253\u5F00\u53EF\u89C1\u6D4F\u89C8\u5668\u9884\u586B\u540E\u4EA4\u7531\u7528\u6237\u4EBA\u5DE5\u6838\u5BF9\u63D0\u4EA4\u3002AI \u8C03\u7528\u524D\u5FC5\u987B\u5148\u5411\u7528\u6237\u8BF4\u660E\u76EE\u6807\u9875\u9762\u548C\u6BCF\u4E00\u6B65\u64CD\u4F5C\uFF0C\u83B7\u5F97\u660E\u786E\u8BB8\u53EF\u540E\u518D\u8C03\u7528\u3002",
    login: "uis",
    effect: "remote-write",
    sensitive: true,
    cache: false,
    params: {
      url: z5.string().url().describe("\u590D\u65E6\u6821\u5185\u9875\u9762\u5730\u5740\uFF08\u4EC5\u5141\u8BB8 *.fudan.edu.cn\uFF0C\u6216\u52A0 --webvpn \u8BBF\u95EE 10.x.x.x\uFF09"),
      steps: z5.preprocess((v) => typeof v === "string" || v === void 0 ? v : JSON.stringify(v), z5.string().optional()).describe("JSON \u6570\u7EC4\u683C\u5F0F\u7684\u4EA4\u4E92\u6B65\u9AA4\uFF1A\u652F\u6301 click / fill / select / download / upload / wait"),
      out: z5.string().optional().describe("download \u6B65\u9AA4\u9ED8\u8BA4\u4FDD\u5B58\u5230\u54EA\u4E2A\u76EE\u5F55\uFF08\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\uFF0C\u4E0D\u8986\u76D6\u5DF2\u6709\u6587\u4EF6\uFF09"),
      handoff: flag("\u6253\u5F00\u53EF\u89C1\u6D4F\u89C8\u5668\u6267\u884C\u4E0A\u8FF0\u6B65\u9AA4\u540E\u505C\u4F4F\uFF0C\u7559\u7ED9\u4F60\u6838\u5BF9\u5E76\u624B\u52A8\u70B9\u6700\u7EC8\u63D0\u4EA4\uFF08\u5173\u6389\u7A97\u53E3\u540E\u7ED3\u675F\uFF09"),
      confirm: flag("\u547D\u4EE4\u884C\u91CC\u786E\u8BA4\u6267\u884C\u5199\u5165\u4EA4\u4E92\uFF08\u4E0D\u52A0 --handoff \u65F6\u9700\u8981\uFF1BMCP \u8C03\u7528\u524D\u7531 AI \u5148\u5F81\u5F97\u7528\u6237\u8BB8\u53EF\uFF09"),
      webvpn: flag("\u5F3A\u5236\u7ECF WebVPN \u8BBF\u95EE\uFF08\u8BBF\u95EE 10.x.x.x \u6821\u56ED\u5185\u7F51\u5730\u5740\u65F6\u4F7F\u7528\uFF09"),
      wait: int("\u6267\u884C\u5B8C\u6B65\u9AA4\u540E\u7B49\u9875\u9762\u66F4\u65B0\u51E0\u79D2\uFF0C\u9ED8\u8BA4 2", 1, 15),
      maxChars: int("\u6B63\u6587\u6700\u591A\u8FD4\u56DE\u591A\u5C11\u5B57\uFF0C\u9ED8\u8BA4 20000", 1e3, 1e5)
    },
    examples: [
      `fdu ehall act --url https://xgxt.fudan.edu.cn/xsfw/app/fudanjxjapp --steps '[{"action":"click","text":"\u6211\u7684\u7533\u8BF7"},{"action":"download","text":"\u7533\u8BF7\u8868\u6253\u5370"}]' --confirm`,
      "fdu ehall act --url https://workflow1.fudan.edu.cn/v2/site/appGroup?id=5 --handoff"
    ],
    async run(ctx, a) {
      const { targetUrl, viaWebvpn } = resolveCampusUrl(a.url, { webvpn: a.webvpn });
      const steps = parseSteps(a.steps);
      if (!a.handoff && !steps.length) {
        throw new FduError("BAD_ARGS", "\u6CA1\u6709\u63D0\u4F9B --steps\uFF0C\u4E5F\u6CA1\u6709\u52A0 --handoff\u3002", "\u4F20 --steps \u6267\u884C\u4EA4\u4E92\u6B65\u9AA4\uFF0C\u6216\u52A0 --handoff \u6253\u5F00\u53EF\u89C1\u6D4F\u89C8\u5668\u4EBA\u5DE5\u64CD\u4F5C\u3002");
      }
      for (const s of steps) {
        if (s.action === "upload") {
          const p = outPath(ctx, s.file, "");
          if (!existsSync5(p)) throw new FduError("NOT_FOUND", `\u8981\u4E0A\u4F20\u7684\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${p}`);
        }
      }
      if (!ctx.mcp && !a.handoff && !a.confirm) {
        if (!ctx.prompt) {
          throw new FduError("PERMISSION", "\u6267\u884C\u5B66\u6821\u7CFB\u7EDF\u5199\u5165\u4EA4\u4E92\u524D\u9700\u8981\u660E\u786E\u786E\u8BA4\u3002", "\u786E\u8BA4\u6B65\u9AA4\u65E0\u8BEF\u540E\u52A0\u4E0A --confirm\uFF0C\u6216\u52A0 --handoff \u5728\u53EF\u89C1\u6D4F\u89C8\u5668\u91CC\u4EBA\u5DE5\u6838\u5BF9\u540E\u63D0\u4EA4\u3002");
        }
        ctx.log(`\u5373\u5C06\u8BBF\u95EE\uFF1A${targetUrl}`);
        ctx.log(`\u8BA1\u5212\u6267\u884C\u6B65\u9AA4\uFF1A
${steps.map((s, i) => `  ${i + 1}. ${JSON.stringify(s)}`).join("\n")}`);
        const ans = (await ctx.prompt("\u786E\u8BA4\u6267\u884C\u4EE5\u4E0A\u4EA4\u4E92\u64CD\u4F5C\uFF1F\u8F93\u5165 y \u786E\u8BA4\uFF0C\u5176\u4ED6\u53D6\u6D88\uFF1A")).trim().toLowerCase();
        if (ans !== "y" && ans !== "yes") throw new FduError("PERMISSION", "\u5DF2\u53D6\u6D88\u64CD\u4F5C\u3002");
      }
      const snap = await openWithAutoWebvpn(ctx, targetUrl, viaWebvpn, {
        waitMs: (a.wait ?? 2) * 1e3,
        timeoutMs: 3e4,
        platform: "jwfw",
        steps,
        handoff: a.handoff,
        onHandoff: ctx.log,
        resolveDownload: (suggestedFilename, stepOut) => {
          const dir = outPath(ctx, stepOut ?? a.out, ".");
          mkdirSync3(dir, { recursive: true });
          return safeTarget(dir, suggestedFilename);
        },
        resolveUpload: (file) => outPath(ctx, file, "")
      });
      if (!isAllowedCampusUrl(snap.url)) {
        throw new FduError("BAD_ARGS", "\u9875\u9762\u8DF3\u8F6C\u5230\u4E86\u590D\u65E6\u4EE5\u5916\u7684\u7F51\u7AD9\uFF0C\u5DF2\u505C\u6B62\u3002");
      }
      return {
        ...extractPage(snap, { maxChars: a.maxChars ?? 2e4 }),
        executed: snap.executed ?? [],
        ...snap.downloads?.length ? { downloads: snap.downloads } : {},
        handoff: Boolean(a.handoff)
      };
    }
  })
];

// src/ops/elearning.ts
import { mkdirSync as mkdirSync4, writeFileSync as writeFileSync3 } from "node:fs";
import { z as z6 } from "zod";

// src/services/elearning.ts
function isAssignmentDone(a) {
  return a.submitted || !!a.markedDone;
}
var MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
var CanvasClient = class {
  constructor(auth) {
    this.auth = auth;
  }
  auth;
  base = PLATFORM_URLS.elearning.base;
  async request(url) {
    for (let attempt = 0; ; attempt++) {
      const res = await this.auth.fetch("elearning", url, { headers: { Accept: "application/json" } });
      if (isUisLoginUrl(res.url)) throw new NeedLoginError("elearning");
      if (res.status === 401) {
        if (await isPermissionDenied(res)) throw Object.assign(new Error("\u6CA1\u6709\u6743\u9650\u67E5\u770B\u8FD9\u90E8\u5206 eLearning \u5185\u5BB9"), { status: 403 });
        throw new NeedLoginError("elearning");
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        const retry = res.headers.get("retry-after");
        const seconds = retry ? Number(retry) : NaN;
        const wait = Number.isFinite(seconds) ? seconds * 1e3 : retry ? Date.parse(retry) - Date.now() : 500 * 2 ** attempt;
        if (wait > 5e3) throw new Error("eLearning \u8BF7\u6C42\u53D7\u9650\uFF0C\u8BF7\u7A0D\u540E\u518D\u540C\u6B65");
        await res.body?.cancel();
        await new Promise((resolve3) => setTimeout(resolve3, Math.max(0, Number.isFinite(wait) ? wait : 500)));
        continue;
      }
      if (!res.ok) throw Object.assign(new Error(`eLearning API \u8FD4\u56DE ${res.status}`), { status: res.status });
      return res;
    }
  }
  async get(path, params = {}) {
    const first2 = new URL(`/api/v1${path}`, this.base);
    for (const [k, v] of Object.entries(params)) {
      for (const one of Array.isArray(v) ? v : [v]) first2.searchParams.append(k, one);
    }
    first2.searchParams.set("per_page", "100");
    let url = first2;
    const seen = /* @__PURE__ */ new Set();
    const rows = [];
    while (url) {
      if (url.origin !== first2.origin || url.pathname !== first2.pathname || url.username || url.password || seen.has(url.href)) {
        throw new Error("eLearning \u8FD4\u56DE\u4E86\u5F02\u5E38\u5206\u9875\u94FE\u63A5\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
      seen.add(url.href);
      const res = await this.request(url.href);
      if (!res.headers.get("content-type")?.includes("json")) {
        throw new Error("eLearning \u672A\u8FD4\u56DE\u63A5\u53E3\u6570\u636E\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u540E\u540C\u6B65");
      }
      const data = await res.json();
      if (path === "/users/self") {
        if (!data || typeof data !== "object" || !("id" in data) || !data.id) throw new Error("\u65E0\u6CD5\u786E\u8BA4 eLearning \u767B\u5F55\u8EAB\u4EFD");
        return data;
      }
      if (!Array.isArray(data)) throw new Error("eLearning \u8FD4\u56DE\u7684\u6570\u636E\u683C\u5F0F\u4E0D\u6B63\u786E");
      rows.push(...data);
      const next = res.headers.get("link")?.split(/,(?=\s*<)/).find((part) => /;\s*rel="?next"?(?:\s*;|\s*$)/i.test(part))?.match(/<([^>]+)>/)?.[1];
      url = next ? new URL(next, url) : void 0;
    }
    return rows;
  }
  /** 返回单个对象的接口（例如某个文件的信息） */
  async getObject(path) {
    const res = await this.request(new URL(`/api/v1${path}`, this.base).href);
    if (!res.headers.get("content-type")?.includes("json")) throw new Error("eLearning \u672A\u8FD4\u56DE\u63A5\u53E3\u6570\u636E\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u540E\u540C\u6B65");
    const data = await res.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("eLearning \u8FD4\u56DE\u7684\u6570\u636E\u683C\u5F0F\u4E0D\u6B63\u786E");
    return data;
  }
  async ping() {
    try {
      await this.get("/users/self");
      return true;
    } catch (e) {
      if (e instanceof NeedLoginError) return false;
      throw e;
    }
  }
  async listCourses() {
    const raw = await this.get("/courses", {
      enrollment_state: "active",
      "include[]": ["term", "teachers"]
    });
    const courses = [];
    for (const c of raw) {
      const teachers = (c.teachers ?? []).map((t) => ({ name: t.display_name, email: t.email, role: "teacher" }));
      for (const role of ["teacher", "ta"]) {
        try {
          const staff = await this.get(`/courses/${c.id}/users`, { "enrollment_type[]": [role] });
          for (const person of staff) {
            const existing = teachers.find((t) => t.role === role && t.name === person.name);
            if (existing) existing.email = person.email ?? existing.email;
            else teachers.push({ name: person.name, email: person.email, role });
          }
        } catch (error) {
          if (![403, 404].includes(error.status ?? 0)) throw error;
        }
      }
      courses.push({ id: String(c.id), name: c.name, courseCode: c.course_code, term: c.term?.name, teachers });
    }
    return courses;
  }
  /** 「待办 / 计划」里被勾选为完成的作业 ID（一次同步内缓存 1 分钟，避免每门课重复请求） */
  plannerMarks;
  markedInPlanner() {
    if (!this.plannerMarks || Date.now() - this.plannerMarks.at > 6e4) {
      const ids = this.get("/planner/overrides").then((rows) => new Set(rows.filter((o) => o.plannable_type === "assignment" && o.marked_complete).map((o) => String(o.plannable_id)))).catch((error) => {
        if ([403, 404].includes(error.status ?? 0)) return /* @__PURE__ */ new Set();
        throw error;
      });
      this.plannerMarks = { at: Date.now(), ids };
    }
    return this.plannerMarks.ids;
  }
  /** 单元（模块）里要求「标记为完成」且已完成的作业 ID */
  async markedInModules(courseId) {
    try {
      const modules = await this.get(`/courses/${courseId}/modules`, { "include[]": ["items"] });
      return new Set(modules.flatMap((m) => m.items ?? []).filter((i) => i.type === "Assignment" && i.content_id != null && i.completion_requirement?.type === "must_mark_done" && i.completion_requirement.completed).map((i) => String(i.content_id)));
    } catch (error) {
      if ([403, 404].includes(error.status ?? 0)) return /* @__PURE__ */ new Set();
      throw error;
    }
  }
  async listAssignments(courseId) {
    const raw = await this.get(`/courses/${courseId}/assignments`, { "include[]": ["submission", "submission_comments"] });
    const [planner, modules] = await Promise.all([this.markedInPlanner(), this.markedInModules(courseId)]);
    return raw.map((a) => {
      const comments = (a.submission?.submission_comments ?? []).filter((c) => typeof c.comment === "string" && c.comment.trim()).map((c) => ({ author: c.author_name, comment: c.comment.trim(), createdAt: c.created_at }));
      return {
        id: String(a.id),
        courseId: String(a.course_id),
        name: a.name,
        description: a.description,
        dueAt: a.due_at ?? void 0,
        htmlUrl: a.html_url,
        submissionTypes: a.submission_types,
        submitted: !!a.submission && ["submitted", "graded", "pending_review"].includes(a.submission.workflow_state),
        submittedAt: a.submission?.submitted_at,
        updatedAt: a.updated_at,
        markedDone: planner.has(String(a.id)) || modules.has(String(a.id)) || a.submission?.excused === true,
        ...typeof a.points_possible === "number" ? { pointsPossible: a.points_possible } : {},
        ...typeof a.submission?.score === "number" ? { score: a.submission.score } : {},
        ...a.submission?.grade ? { grade: a.submission.grade } : {},
        ...comments.length ? { comments } : {}
      };
    });
  }
  /** 课程测验 / 小测（课程未开放测验栏目时返回空数组） */
  async listQuizzes(courseId) {
    try {
      const raw = await this.get(`/courses/${courseId}/quizzes`);
      return raw.map((q) => ({
        id: String(q.id),
        courseId,
        title: q.title,
        ...q.due_at ? { dueAt: q.due_at } : {},
        ...q.lock_at ? { lockAt: q.lock_at } : {},
        ...q.unlock_at ? { unlockAt: q.unlock_at } : {},
        ...typeof q.points_possible === "number" ? { pointsPossible: q.points_possible } : {},
        ...typeof q.question_count === "number" ? { questionCount: q.question_count } : {},
        ...typeof q.time_limit === "number" ? { timeLimitMinutes: q.time_limit } : {},
        htmlUrl: q.html_url
      }));
    } catch (error) {
      if ([403, 404].includes(error.status ?? 0)) return [];
      throw error;
    }
  }
  /** 课程讨论区主题（课程未开放讨论区时返回空数组） */
  async listDiscussions(courseId) {
    try {
      const raw = await this.get(`/courses/${courseId}/discussion_topics`);
      return raw.map((d) => ({
        id: String(d.id),
        courseId,
        title: d.title,
        ...d.posted_at ? { postedAt: d.posted_at } : {},
        ...d.assignment?.due_at ? { dueAt: d.assignment.due_at } : {},
        ...d.message ? { message: d.message.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600) } : {},
        ...typeof d.discussion_subentry_count === "number" ? { replyCount: d.discussion_subentry_count } : {},
        ...typeof d.unread_count === "number" ? { unreadCount: d.unread_count } : {},
        ...d.pinned ? { pinned: true } : {},
        htmlUrl: d.html_url
      }));
    } catch (error) {
      if ([403, 404].includes(error.status ?? 0)) return [];
      throw error;
    }
  }
  /**
   * 课程文件。先读「文件」栏目；老师把「文件」栏目隐藏时（没有权限），改从「单元」里找文件条目。
   */
  async listFiles(courseId, search) {
    const toFile = (f, folder) => ({
      id: String(f.id),
      name: f.display_name ?? f.filename ?? `\u6587\u4EF6 ${f.id}`,
      size: f.size,
      contentType: f["content-type"],
      updatedAt: f.updated_at,
      folder
    });
    const term = search?.trim();
    try {
      const params = { sort: "updated_at", order: "desc" };
      if (term && term.length >= 2) params.search_term = term;
      const [files, folders] = await Promise.all([
        this.get(`/courses/${courseId}/files`, params),
        this.get(`/courses/${courseId}/folders`).catch(() => [])
      ]);
      const folderName = new Map(folders.map((f) => [f.id, (f.full_name ?? f.name ?? "").replace(/^course files\/?/, "")]));
      return files.filter((f) => !f.locked_for_user && !f.hidden_for_user).map((f) => toFile(f, folderName.get(f.folder_id ?? -1) || void 0));
    } catch (error) {
      if (![403, 404].includes(error.status ?? 0)) throw error;
    }
    const modules = await this.get(`/courses/${courseId}/modules`, { "include[]": ["items"] });
    const out = [];
    for (const m of modules) {
      for (const item of m.items ?? []) {
        if (item.type !== "File" || item.content_id == null) continue;
        if (term && !(item.title ?? "").toLowerCase().includes(term.toLowerCase()) && !(m.name ?? "").toLowerCase().includes(term.toLowerCase())) continue;
        try {
          const f = await this.getObject(`/courses/${courseId}/files/${item.content_id}`);
          if (!f.locked_for_user) out.push(toFile(f, m.name));
        } catch (error) {
          if (![403, 404].includes(error.status ?? 0)) throw error;
        }
      }
    }
    return out;
  }
  /** 下载课程文件：先读文件信息拿到带校验的下载地址，再用同一登录会话下载 */
  async downloadFile(fileId) {
    if (!/^\d+$/.test(fileId)) throw new Error("\u6587\u4EF6 id \u4E0D\u5BF9\uFF0C\u8BF7\u7528\u8BFE\u4EF6\u5217\u8868\u91CC\u8FD4\u56DE\u7684 id\u3002");
    const info = await this.getObject(`/files/${fileId}`);
    if (info.locked_for_user) throw new Error("\u8FD9\u4E2A\u6587\u4EF6\u8FD8\u6CA1\u5F00\u653E\uFF0C\u6682\u65F6\u4E0D\u80FD\u4E0B\u8F7D\u3002");
    if ((info.size ?? 0) > MAX_DOWNLOAD_BYTES) throw new Error("\u6587\u4EF6\u8D85\u8FC7 200 MB\uFF0C\u8BF7\u5728 eLearning \u7F51\u9875\u4E0A\u4E0B\u8F7D\u3002");
    if (!info.url) throw new Error("eLearning \u6CA1\u6709\u8FD4\u56DE\u8FD9\u4E2A\u6587\u4EF6\u7684\u4E0B\u8F7D\u5730\u5740\uFF0C\u53EF\u80FD\u9700\u8981\u5728\u7F51\u9875\u4E0A\u4E0B\u8F7D\u3002");
    const res = await this.auth.fetch("elearning", info.url);
    if (!res.ok) throw Object.assign(new Error(`\u4E0B\u8F7D\u5931\u8D25\uFF08${res.status}\uFF09`), { status: res.status });
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.byteLength > MAX_DOWNLOAD_BYTES) throw new Error("\u6587\u4EF6\u8D85\u8FC7 200 MB\uFF0C\u8BF7\u5728 eLearning \u7F51\u9875\u4E0A\u4E0B\u8F7D\u3002");
    return { name: info.display_name ?? info.filename ?? `\u6587\u4EF6 ${fileId}`, contentType: info["content-type"] ?? res.headers.get("content-type") ?? void 0, data };
  }
  async listAnnouncements(courseIds, since) {
    if (courseIds.length === 0) return [];
    const params = { "context_codes[]": courseIds.map((id) => `course_${id}`) };
    if (since) params.start_date = since;
    const raw = await this.get("/announcements", params);
    return raw.map((a) => ({
      id: String(a.id),
      courseId: a.context_code.replace("course_", ""),
      title: a.title,
      message: a.message,
      postedAt: a.posted_at,
      htmlUrl: a.html_url
    }));
  }
};

// src/ops/elearning.ts
var elearning = (ctx) => new CanvasClient(sessionAuth(ctx.session));
async function resolveCourses(ctx, query) {
  const courses = await elearning(ctx).listCourses();
  if (!query) return courses;
  const q = query.trim().toLowerCase();
  const hit = courses.filter((c) => c.id === q || c.name.toLowerCase().includes(q) || c.courseCode.toLowerCase().includes(q));
  if (!hit.length) throw new FduError("NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u8BFE\u7A0B\u300C${query}\u300D\u3002`, "\u7528 `fdu elearning courses` \u67E5\u770B\u8BFE\u7A0B\u5217\u8868\uFF0C\u53EF\u4EE5\u4F20\u8BFE\u7A0B id \u6216\u540D\u79F0\u5173\u952E\u8BCD\u3002");
  return hit;
}
async function assignmentsOf(ctx, courses) {
  const client = elearning(ctx);
  const lists = await pool(courses, 4, async (c) => (await client.listAssignments(c.id).catch((e) => {
    if (e.status === 403) return [];
    throw e;
  })).map((a) => ({ ...a, course: c.name, done: isAssignmentDone(a), dueAtShanghai: shanghaiDate(a.dueAt) })));
  return lists.flat().sort((a, b) => (a.dueAt ?? "9").localeCompare(b.dueAt ?? "9"));
}
var ELEARNING_OPS = [
  op({
    name: "elearning.courses",
    summary: "\u672C\u5B66\u671F\u7684 eLearning \u8BFE\u7A0B\uFF08id\u3001\u540D\u79F0\u3001\u8BFE\u7A0B\u4EE3\u7801\u3001\u6559\u5E08\uFF09\u3002",
    login: "uis",
    effect: "read",
    params: {},
    async run(ctx) {
      return elearning(ctx).listCourses();
    }
  }),
  op({
    name: "elearning.assignments",
    summary: "\u4F5C\u4E1A\u5217\u8868\uFF1A\u622A\u6B62\u65F6\u95F4\uFF08\u542B\u4E0A\u6D77\u65F6\u95F4\uFF09\u3001\u662F\u5426\u5DF2\u63D0\u4EA4\u3001\u5F97\u5206/\u6EE1\u5206\u548C\u6559\u5E08\u8BC4\u8BED\u3002\u4E0D\u4F20\u8BFE\u7A0B\u65F6\u5217\u51FA\u5168\u90E8\u8BFE\u7A0B\u3002",
    login: "uis",
    effect: "read",
    params: { course: z6.string().optional().describe("\u8BFE\u7A0B id \u6216\u540D\u79F0\u5173\u952E\u8BCD"), pending: flag("\u53EA\u770B\u8FD8\u6CA1\u4EA4\u7684") },
    examples: ["fdu elearning assignments --course \u6570\u636E\u7ED3\u6784", "fdu elearning assignments --pending"],
    async run(ctx, a) {
      const list2 = await assignmentsOf(ctx, await resolveCourses(ctx, a.course));
      return a.pending ? list2.filter((x) => !x.done) : list2;
    }
  }),
  op({
    name: "elearning.quizzes",
    summary: "\u8BFE\u7A0B\u6D4B\u9A8C / \u5C0F\u6D4B\u5217\u8868\uFF08\u6807\u9898\u3001\u622A\u6B62\u65F6\u95F4\u3001\u9898\u6570\u3001\u9650\u65F6\u3001\u6EE1\u5206\uFF09\u3002\u4E0D\u4F20\u8BFE\u7A0B\u65F6\u5217\u51FA\u5168\u90E8\u8BFE\u7A0B\u3002",
    login: "uis",
    effect: "read",
    params: { course: z6.string().optional().describe("\u8BFE\u7A0B id \u6216\u540D\u79F0\u5173\u952E\u8BCD") },
    examples: ["fdu elearning quizzes", "fdu elearning quizzes --course \u6570\u636E\u7ED3\u6784"],
    async run(ctx, a) {
      const client = elearning(ctx);
      const courses = await resolveCourses(ctx, a.course);
      const lists = await pool(courses, 4, async (c) => (await client.listQuizzes(c.id)).map((q) => ({ ...q, course: c.name, dueAtShanghai: shanghaiDate(q.dueAt) })));
      return lists.flat().sort((x, y) => (x.dueAt ?? "9").localeCompare(y.dueAt ?? "9"));
    }
  }),
  op({
    name: "elearning.discussions",
    summary: "\u8BFE\u7A0B\u8BA8\u8BBA\u533A\u4E3B\u9898\uFF08\u6807\u9898\u3001\u53D1\u5E16\u65F6\u95F4\u3001\u622A\u6B62\u65F6\u95F4\u3001\u56DE\u590D\u6570\u3001\u5185\u5BB9\u6458\u8981\uFF09\u3002\u4E0D\u4F20\u8BFE\u7A0B\u65F6\u5217\u51FA\u5168\u90E8\u8BFE\u7A0B\u3002",
    login: "uis",
    effect: "read",
    params: { course: z6.string().optional().describe("\u8BFE\u7A0B id \u6216\u540D\u79F0\u5173\u952E\u8BCD"), limit: int("\u6700\u591A\u8FD4\u56DE\u51E0\u6761\uFF0C\u9ED8\u8BA4 30", 1, 200) },
    examples: ["fdu elearning discussions --course \u6570\u636E\u7ED3\u6784"],
    async run(ctx, a) {
      const client = elearning(ctx);
      const courses = await resolveCourses(ctx, a.course);
      const lists = await pool(courses, 4, async (c) => (await client.listDiscussions(c.id)).map((d) => ({ ...d, course: c.name, postedAtShanghai: shanghaiDate(d.postedAt), dueAtShanghai: shanghaiDate(d.dueAt) })));
      return lists.flat().sort((x, y) => (y.postedAt ?? "").localeCompare(x.postedAt ?? "")).slice(0, a.limit ?? 30);
    }
  }),
  op({
    name: "elearning.todo",
    summary: "\u63A5\u4E0B\u6765\u51E0\u5929\u8981\u4EA4\u3001\u8FD8\u6CA1\u4EA4\u7684\u4F5C\u4E1A\uFF08\u8DE8\u5168\u90E8\u8BFE\u7A0B\uFF0C\u6309\u622A\u6B62\u65F6\u95F4\u6392\u5E8F\uFF09\uFF0C\u4EE5\u53CA\u5DF2\u7ECF\u8FC7\u4E86\u622A\u6B62\u65F6\u95F4\u8FD8\u6CA1\u4EA4\u7684\u3002",
    login: "uis",
    effect: "read",
    params: { days: int("\u5F80\u540E\u770B\u51E0\u5929\uFF0C\u9ED8\u8BA4 14", 1, 120) },
    async run(ctx, a) {
      const now = ctx.now();
      const until = now + (a.days ?? 14) * DAY;
      const list2 = (await assignmentsOf(ctx, await resolveCourses(ctx))).filter((x) => !x.done && x.dueAt);
      return {
        upcoming: list2.filter((x) => Date.parse(x.dueAt) >= now && Date.parse(x.dueAt) <= until),
        overdue: list2.filter((x) => Date.parse(x.dueAt) < now && Date.parse(x.dueAt) > now - 14 * DAY)
      };
    }
  }),
  op({
    name: "elearning.announcements",
    summary: "\u8BFE\u7A0B\u516C\u544A\uFF08\u9ED8\u8BA4\u6700\u8FD1 14 \u5929\uFF09\u3002",
    login: "uis",
    effect: "read",
    params: { course: z6.string().optional().describe("\u8BFE\u7A0B id \u6216\u540D\u79F0\u5173\u952E\u8BCD"), days: int("\u6700\u8FD1\u51E0\u5929\uFF0C\u9ED8\u8BA4 14", 1, 365) },
    async run(ctx, a) {
      const courses = await resolveCourses(ctx, a.course);
      const since = new Date(ctx.now() - (a.days ?? 14) * DAY).toISOString();
      const names = new Map(courses.map((c) => [c.id, c.name]));
      const list2 = await elearning(ctx).listAnnouncements(courses.map((c) => c.id), since);
      return list2.map((x) => ({ ...x, course: names.get(x.courseId), postedAtShanghai: shanghaiDate(x.postedAt) }));
    }
  }),
  op({
    name: "elearning.files",
    summary: "\u67D0\u95E8\u8BFE\u7684\u8BFE\u4EF6\u548C\u6587\u4EF6\uFF08id\u3001\u6587\u4EF6\u540D\u3001\u5927\u5C0F\u3001\u6240\u5728\u6587\u4EF6\u5939\uFF09\u3002",
    login: "uis",
    effect: "read",
    params: { course: z6.string().describe("\u8BFE\u7A0B id \u6216\u540D\u79F0\u5173\u952E\u8BCD"), search: z6.string().optional().describe("\u6587\u4EF6\u540D\u5173\u952E\u8BCD") },
    examples: ["fdu elearning files --course \u7EBF\u6027\u4EE3\u6570 --search \u7B2C5\u8BB2"],
    async run(ctx, a) {
      const [course] = await resolveCourses(ctx, a.course);
      return { course: course.name, files: await elearning(ctx).listFiles(course.id, a.search) };
    }
  }),
  op({
    name: "elearning.download",
    summary: "\u4E0B\u8F7D\u4E00\u4E2A\u8BFE\u7A0B\u6587\u4EF6\u5230\u672C\u673A\uFF08\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\uFF1B\u540C\u540D\u6587\u4EF6\u4E0D\u8986\u76D6\uFF0C\u81EA\u52A8\u52A0\u5E8F\u53F7\uFF1B\u5355\u4E2A\u6700\u5927 200 MB\uFF09\u3002",
    login: "uis",
    effect: "local-write",
    params: { file: z6.string().describe("\u6587\u4EF6 id\uFF08\u6765\u81EA elearning files\uFF09"), out: z6.string().optional().describe("\u4FDD\u5B58\u5230\u54EA\u4E2A\u6587\u4EF6\u5939\uFF0C\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55") },
    async run(ctx, a) {
      const f = await elearning(ctx).downloadFile(a.file);
      const dir = outPath(ctx, a.out, ".");
      mkdirSync4(dir, { recursive: true });
      const target = safeTarget(dir, f.name);
      writeFileSync3(target, f.data, { flag: "wx" });
      return { path: target, bytes: f.data.byteLength, contentType: f.contentType };
    }
  })
];

// src/ops/icourse.ts
import { z as z7 } from "zod";

// src/services/icourse.ts
var ICOURSE = "https://icourse.fudan.edu.cn";
var CAS_LOGIN = `${ICOURSE}/casapi/index.php?r=auth/login&school_login=1`;
var TENANT = "222";
var DATE_IN_TITLE = /^(\d{4}-\d{2}-\d{2})/;
function clock(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor(sec % 3600 / 60);
  const s = Math.floor(sec % 60);
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
var IcourseClient = class _IcourseClient {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  route;
  loggedIn = false;
  url(path) {
    const u = `${ICOURSE}${path}`;
    return this.route === "webvpn" ? toWebvpnUrl(u) : u;
  }
  static json(res) {
    if (!/json/.test(res.contentType) && !/^\s*\{/.test(res.text)) return null;
    try {
      return JSON.parse(res.text);
    } catch {
      return null;
    }
  }
  /** 身份接口返回 code 0 / 200 才算登录了 iCourse */
  async whoami() {
    try {
      const res = await this.deps.fetch(this.url("/userapi/v1/infosimple"), { timeoutMs: 1e4 });
      if (this.route === "webvpn" && isWebvpnLogin(res.url)) return false;
      const j = _IcourseClient.json(res);
      return !!j && (j.code === 0 || j.code === 200 || j.code === "0");
    } catch {
      return false;
    }
  }
  /** 选路线（直连 / WebVPN）并确保登录了 iCourse */
  async ready() {
    if (this.loggedIn) return;
    if (!this.route) {
      try {
        const res = await this.deps.fetch(`${ICOURSE}/userapi/v1/infosimple`, { timeoutMs: 4e3 });
        this.route = _IcourseClient.json(res) ? "direct" : "webvpn";
      } catch {
        this.route = "webvpn";
      }
    }
    if (this.route === "webvpn") await this.deps.ensureWebvpn();
    if (await this.whoami()) {
      this.loggedIn = true;
      return;
    }
    const entry = this.route === "webvpn" ? toWebvpnUrl(CAS_LOGIN) : CAS_LOGIN;
    await this.deps.openInBrowser(entry, (u) => {
      try {
        const x = new URL(u);
        const onIcourse = this.route === "webvpn" ? x.hostname === "webvpn.fudan.edu.cn" && !x.pathname.startsWith("/login") : x.hostname === "icourse.fudan.edu.cn";
        return onIcourse && !x.pathname.includes("/casapi/");
      } catch {
        return false;
      }
    });
    if (!await this.whoami()) throw new FduError("NEED_LOGIN", "\u6CA1\u80FD\u767B\u5F55 iCourse\u3002", "\u5148\u8FD0\u884C `fdu login`\uFF08\u6821\u5916\u518D\u52A0 --webvpn\uFF09\uFF0C\u7136\u540E\u91CD\u8BD5\u3002", { op: "auth.login", args: { webvpn: true } });
    this.loggedIn = true;
  }
  async get(path, params) {
    await this.ready();
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    const res = await this.deps.fetch(this.url(`${path}?${qs}`));
    const j = _IcourseClient.json(res);
    if (!j) throw new FduError("UPSTREAM", `iCourse \u8FD4\u56DE\u7684\u4E0D\u662F\u6570\u636E\uFF08${res.status}\uFF09\u3002`, "\u7A0D\u540E\u518D\u8BD5\uFF1B\u4E00\u76F4\u8FD9\u6837\u7684\u8BDD\u8FD0\u884C fdu login \u91CD\u65B0\u767B\u5F55\u3002");
    return j;
  }
  /** 一个学期的课程列表（一页）。term 是 iCourse 自己的学期编号 */
  async courseList(term, page, perPage, title) {
    const j = await this.get("/portal/courseapi/v3/multi-search/get-course-list", { tenant: TENANT, term, page, per_page: perPage, ...title ? { title } : {} });
    if (j.code !== 0) throw new FduError("UPSTREAM", `iCourse \u8BFE\u7A0B\u5217\u8868\u8BFB\u53D6\u5931\u8D25\uFF1A${j.msg ?? j.code}`);
    const d = j.data ?? {};
    const rows = Array.isArray(d.list) ? d.list : [];
    return {
      total: Number(d.total ?? 0) || 0,
      courses: rows.flatMap((r) => {
        const id = r.id ?? r.course_id;
        if (id === void 0 || id === null) return [];
        const dept2 = r.kkxy_name ?? r.school_name ?? r.dept_name;
        return [{ courseId: String(id), title: String(r.title ?? ""), teacher: String(r.realname ?? r.teacher ?? ""), ...dept2 ? { department: String(dept2) } : {}, ...r.term_name ? { term: String(r.term_name) } : {} }];
      })
    };
  }
  /**
   * 有课程的学期（新的在前）。iCourse 的学期编号是递增的整数，从大往小找。
   * newestOnly：找到最新的一个就停（搜索课程时用，少发请求）。
   */
  async terms(opts = {}) {
    const out = [];
    for (let code = opts.from ?? 40; code >= (opts.to ?? 10); code--) {
      const r = await this.courseList(String(code), 1, 1).catch(() => void 0);
      if (!r?.total) continue;
      out.push({ term: String(code), name: r.courses[0]?.term ?? String(code), courses: r.total });
      if (opts.newestOnly) break;
    }
    return out;
  }
  /** 按课程名找课程（默认最新学期） */
  async search(keyword, opts = {}) {
    const term = opts.term ?? (await this.terms({ newestOnly: true }))[0]?.term;
    if (!term) throw new FduError("NOT_FOUND", "\u6CA1\u6709\u5728 iCourse \u4E0A\u627E\u5230\u6709\u8BFE\u7A0B\u7684\u5B66\u671F\u3002");
    const r = await this.courseList(term, 1, Math.min(opts.limit ?? 20, 100), keyword);
    const k = keyword.toLowerCase();
    return { term, courses: r.courses.filter((c) => `${c.title} ${c.teacher}`.toLowerCase().includes(k)).slice(0, opts.limit ?? 20) };
  }
  /** 一门课的全部讲次（按日期排序），以及有没有回放 */
  async lectures(courseId) {
    if (!/^\d+$/.test(courseId)) throw new FduError("BAD_ARGS", "\u8BFE\u7A0B\u53F7\u5E94\u8BE5\u662F\u6570\u5B57\uFF08\u6765\u81EA fdu icourse search\uFF09\u3002");
    const j = await this.get("/courseapi/v3/multi-search/get-course-detail", { course_id: courseId });
    if (j.code !== 0) throw new FduError("NOT_FOUND", `iCourse \u4E0A\u6CA1\u6709\u627E\u5230\u8FD9\u95E8\u8BFE\uFF1A${j.msg ?? j.code}`);
    const d = j.data ?? {};
    const lectures = [];
    const tree = d.sub_list && typeof d.sub_list === "object" ? d.sub_list : {};
    for (const [y, months] of Object.entries(tree)) {
      for (const [m, days] of Object.entries(months ?? {})) {
        for (const [day, items] of Object.entries(days ?? {})) {
          for (const raw of Array.isArray(items) ? items : []) {
            if (raw.id === void 0 || raw.id === null) continue;
            const title = String(raw.sub_title ?? "");
            const date = DATE_IN_TITLE.exec(title)?.[1] ?? `${y.padStart(4, "0")}-${m.padStart(2, "0")}-${day.padStart(2, "0")}`;
            lectures.push({ lectureId: String(raw.id), title, date, ...raw.lecturer_name ? { lecturer: String(raw.lecturer_name) } : {}, hasPlayback: String(raw.playback_status) === "1" });
          }
        }
      }
    }
    lectures.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
    return { courseId, title: String(d.title ?? ""), teacher: String(d.realname ?? ""), lectures };
  }
  /**
   * 回放是否已经开放。学校对新回放有审核期，接口返回非 0（如「视频未到开放时间」）时按未开放处理。
   */
  async playbackOpen(courseId, lectureId) {
    const j = await this.get("/courseapi/v3/portal-home-setting/get-sub-info", { course_id: courseId, sub_id: lectureId });
    if (j.code === 0) return { open: true };
    return { open: false, reason: j.msg ? String(j.msg) : `iCourse \u8FD4\u56DE ${String(j.code)}` };
  }
  /** 课堂文字稿（平台自动转写，按时间分段）。只读已经开放的回放 */
  async transcript(courseId, lectureId) {
    if (!/^\d+$/.test(lectureId)) throw new FduError("BAD_ARGS", "\u8BB2\u6B21\u53F7\u5E94\u8BE5\u662F\u6570\u5B57\uFF08\u6765\u81EA fdu icourse lectures\uFF09\u3002");
    const gate = await this.playbackOpen(courseId, lectureId);
    if (!gate.open) throw new FduError("NOT_FOUND", `\u8FD9\u4E00\u8BB2\u7684\u56DE\u653E\u8FD8\u6CA1\u5F00\u653E\uFF08${gate.reason}\uFF09\u3002`, "\u5B66\u6821\u5BF9\u65B0\u56DE\u653E\u6709\u5BA1\u6838\u671F\uFF0C\u901A\u5E38\u4E00\u4E24\u5929\u540E\u5F00\u653E\uFF0C\u5230\u65F6\u518D\u8BD5\u3002");
    const j = await this.get("/courseapi/v3/web-socket/search-trans-result", { sub_id: lectureId, format: "json" });
    if (j.code !== 0) throw new FduError("UPSTREAM", `\u6587\u5B57\u7A3F\u8BFB\u53D6\u5931\u8D25\uFF1A${j.msg ?? j.code}`);
    const first2 = Array.isArray(j.list) ? j.list[0] : void 0;
    const raw = Array.isArray(first2?.all_content) ? first2.all_content : [];
    const segments = raw.map((s) => ({ start: Number(s.BeginSec ?? 0) || 0, end: Number(s.EndSec ?? s.BeginSec ?? 0) || 0, text: String(s.Text ?? "").trim() })).filter((s) => s.text).sort((a, b) => a.start - b.start);
    return { segments };
  }
};

// src/ops/icourse.ts
function icourse(ctx) {
  if (!ctx.session.hasState()) throw new NeedLoginError("icourse");
  return new IcourseClient({
    fetch: (url, init) => viaWebvpnAware(ctx, url, { timeoutMs: init?.timeoutMs }),
    ensureWebvpn: () => {
      ctx.session.webvpnAliveAt = void 0;
      return ensureWebvpn(ctx.session);
    },
    openInBrowser: async (url, done) => {
      await ctx.session.withPage(url, (page) => done(page.url()), { headless: true, timeoutMs: 3e4, platform: "icourse" });
    }
  });
}
function transcriptText(segments, every = 60) {
  const paras = [];
  let start = -Infinity;
  let cur = [];
  for (const s of segments) {
    if (s.start - start >= every && cur.length) {
      paras.push(cur.join(""));
      cur = [];
    }
    if (!cur.length) {
      start = s.start;
      cur.push(`[${clock(s.start)}] `);
    }
    cur.push(s.text);
  }
  if (cur.length) paras.push(cur.join(""));
  return paras.join("\n");
}
var ICOURSE_OPS = [
  op({
    name: "icourse.search",
    summary: "\u5728 iCourse\uFF08\u8BFE\u7A0B\u56DE\u653E\uFF09\u91CC\u6309\u8BFE\u7A0B\u540D\u6216\u8001\u5E08\u627E\u8BFE\u7A0B\uFF0C\u8FD4\u56DE\u8BFE\u7A0B\u53F7\u3002\u9ED8\u8BA4\u627E\u6700\u65B0\u5B66\u671F\u3002",
    login: "uis",
    effect: "read",
    params: { keyword: z7.string().min(1).describe("\u8BFE\u7A0B\u540D\u6216\u8001\u5E08\u540D"), term: z7.string().regex(/^\d+$/).optional().describe("iCourse \u7684\u5B66\u671F\u7F16\u53F7\uFF08\u6765\u81EA icourse terms\uFF09\uFF0C\u9ED8\u8BA4\u6700\u65B0\u5B66\u671F"), limit: int("\u6700\u591A\u51E0\u6761\uFF0C\u9ED8\u8BA4 20", 1, 100) },
    examples: ["fdu icourse search --keyword \u6570\u636E\u7ED3\u6784"],
    async run(ctx, a) {
      return icourse(ctx).search(a.keyword, { term: a.term, limit: a.limit });
    }
  }),
  op({
    name: "icourse.terms",
    summary: "iCourse \u4E0A\u6709\u8BFE\u7A0B\u7684\u5B66\u671F\u548C\u5BF9\u5E94\u7684\u5B66\u671F\u7F16\u53F7\uFF08\u65B0\u7684\u5728\u524D\uFF09\u3002",
    login: "uis",
    effect: "read",
    params: {},
    async run(ctx) {
      return icourse(ctx).terms();
    }
  }),
  op({
    name: "icourse.lectures",
    summary: "\u4E00\u95E8\u8BFE\u5728 iCourse \u4E0A\u7684\u5168\u90E8\u8BB2\u6B21\uFF1A\u65E5\u671F\u3001\u8282\u6B21\u3001\u4E3B\u8BB2\u4EBA\u3001\u6709\u6CA1\u6709\u56DE\u653E\uFF0C\u6309\u65E5\u671F\u6392\u5E8F\u3002",
    login: "uis",
    effect: "read",
    params: { course: z7.string().regex(/^\d+$/).describe("\u8BFE\u7A0B\u53F7\uFF08\u6765\u81EA icourse search\uFF09"), playback: flag("\u53EA\u770B\u6709\u56DE\u653E\u7684") },
    examples: ["fdu icourse lectures --course 12345 --playback"],
    async run(ctx, a) {
      const r = await icourse(ctx).lectures(a.course);
      return a.playback ? { ...r, lectures: r.lectures.filter((l) => l.hasPlayback) } : r;
    }
  }),
  op({
    name: "icourse.transcript",
    summary: "\u67D0\u4E00\u8BB2\u7684\u8BFE\u5802\u6587\u5B57\u7A3F\uFF08\u5E73\u53F0\u81EA\u52A8\u8F6C\u5199\uFF0C\u5E26\u65F6\u95F4\uFF09\uFF0C\u53EF\u4EE5\u7528\u6765\u603B\u7ED3\u8FD9\u8282\u8BFE\u8BB2\u4E86\u4EC0\u4E48\u3002\u5B66\u6821\u5BA1\u6838\u671F\u5185\u8FD8\u6CA1\u5F00\u653E\u7684\u56DE\u653E\u4F1A\u5982\u5B9E\u8BF4\u660E\uFF0C\u4E0D\u7ED5\u8FC7\u3002\u6587\u5B57\u7A3F\u8F83\u957F\u65F6\u5206\u6BB5\u8FD4\u56DE\u3002",
    login: "uis",
    effect: "read",
    params: {
      course: z7.string().regex(/^\d+$/).describe("\u8BFE\u7A0B\u53F7"),
      lecture: z7.string().regex(/^\d+$/).describe("\u8BB2\u6B21\u53F7\uFF08\u6765\u81EA icourse lectures \u7684 lectureId\uFF09"),
      format: z7.enum(["text", "segments"]).optional().describe("text \u6309\u5206\u949F\u5408\u6210\u6BB5\u843D\uFF08\u9ED8\u8BA4\uFF09\uFF1Bsegments \u539F\u59CB\u5206\u6BB5\uFF08\u5F00\u59CB\u3001\u7ED3\u675F\u79D2\u6570\uFF09"),
      offset: z7.coerce.number().int().min(0).optional().describe("\u4ECE\u7B2C\u51E0\u4E2A\u5B57\u5F00\u59CB\uFF08\u5206\u6BB5\u8BFB\u53D6\u957F\u6587\u5B57\u7A3F\u7528\uFF0C\u9ED8\u8BA4 0\uFF09"),
      maxChars: z7.coerce.number().int().min(1e3).max(2e5).optional().describe("\u6700\u591A\u8FD4\u56DE\u591A\u5C11\u5B57\uFF0C\u9ED8\u8BA4 30000")
    },
    examples: ["fdu icourse transcript --course 12345 --lecture 67890", "fdu icourse transcript --course 12345 --lecture 67890 --offset 30000"],
    async run(ctx, a) {
      const { segments } = await icourse(ctx).transcript(a.course, a.lecture);
      if (!segments.length) return { course: a.course, lecture: a.lecture, empty: true, note: "\u8FD9\u4E00\u8BB2\u6CA1\u6709\u6587\u5B57\u7A3F\uFF08\u5E73\u53F0\u6CA1\u6709\u8F6C\u5199\uFF0C\u6216\u8005\u6CA1\u6709\u58F0\u97F3\uFF09\u3002" };
      const max = a.maxChars ?? 3e4;
      const offset = a.offset ?? 0;
      const duration = clock(segments[segments.length - 1].end);
      if (a.format === "segments") {
        let seen = 0;
        let used = 0;
        const out = [];
        let next;
        for (const s of segments) {
          const len = s.text.length;
          if (seen + len <= offset) {
            seen += len;
            continue;
          }
          if (used + len > max && out.length) {
            next = seen;
            break;
          }
          out.push({ start: clock(s.start), end: clock(s.end), text: s.text });
          used += len;
          seen += len;
        }
        return { course: a.course, lecture: a.lecture, duration, segments: out, ...next !== void 0 ? { nextOffset: next } : {} };
      }
      const text2 = transcriptText(segments);
      const part = text2.slice(offset, offset + max);
      const nextOffset = offset + max < text2.length ? offset + max : void 0;
      return { course: a.course, lecture: a.lecture, duration, totalChars: text2.length, offset, text: part, ...nextOffset !== void 0 ? { nextOffset, note: `\u8FD8\u6709 ${text2.length - nextOffset} \u5B57\uFF0C\u7528 --offset ${nextOffset} \u7EE7\u7EED\u8BFB\u3002` } : {} };
    }
  })
];

// src/ops/jw.ts
import { z as z8 } from "zod";

// src/services/academic.ts
import { load as load8 } from "cheerio";

// src/services/timetable.ts
import { load as load7 } from "cheerio";

// src/core/types.ts
function shanghai(y, mo, d, h = 0, mi = 0) {
  return new Date(Date.UTC(y, mo - 1, d, h - 8, mi)).toISOString();
}

// src/services/timetable.ts
var UNDERGRAD_TABLE_URL = "https://fdjwgl.fudan.edu.cn/student/for-std/course-table";
var POSTGRAD_TABLE_URL = "https://yjsxk.fudan.edu.cn/yjsxkapp/sys/xsxkappfudan/xsxkCourse/loadKbxx.do";
var EXAM_URL = "https://fdjwgl.fudan.edu.cn/student/for-std/exam-arrange";
var PERIOD_STARTS = ["08:00", "08:55", "09:55", "10:50", "11:45", "13:30", "14:25", "15:25", "16:20", "17:15", "18:30", "19:25", "20:20", "21:15", "22:10"];
function periodTime(start, end) {
  const s = PERIOD_STARTS[Math.max(1, Math.min(15, start)) - 1];
  const e = PERIOD_STARTS[Math.max(1, Math.min(15, end)) - 1];
  const [h, m] = e.split(":").map(Number);
  const endMin = h * 60 + m + 45;
  return { start: s, end: `${String(Math.floor(endMin / 60)).padStart(2, "0")}:${String(endMin % 60).padStart(2, "0")}` };
}
var TimetableFormatError = class extends Error {
  constructor(message = "\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE\u7684\u8BFE\u8868\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002") {
    super(message);
    this.name = "TimetableFormatError";
  }
};
function parseSemesterPage(html) {
  const literal = html.match(/semesters\s*=\s*JSON\.parse\(\s*(['"])((?:\\.|(?!\1).)*)\1\s*\)/s);
  if (!literal) throw new TimetableFormatError();
  const jsonText = literal[2].replace(/\\x([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\u([0-9a-f]{4})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(["'\\/])/g, "$1");
  let rows;
  try {
    rows = JSON.parse(jsonText);
  } catch {
    throw new TimetableFormatError();
  }
  if (!Array.isArray(rows) || !rows.length) throw new TimetableFormatError();
  const semesters = rows.flatMap((r) => r && /^\d+$/.test(String(r.id)) && typeof r.name === "string" ? [{ id: String(r.id), name: r.name, startDate: typeof r.startDate === "string" ? r.startDate.slice(0, 10) : void 0 }] : []);
  const $ = load7(html);
  const currentId = $("#allSemesters option[selected]").attr("value") ?? $("#allSemesters option").first().attr("value") ?? semesters[0]?.id;
  return { semesters, currentId };
}
var int2 = (v) => typeof v === "number" || typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
function parseUndergradTable(body3) {
  let data;
  try {
    data = JSON.parse(body3);
  } catch {
    throw new TimetableFormatError();
  }
  const activities = data?.studentTableVms?.[0]?.activities;
  if (!Array.isArray(activities)) throw new TimetableFormatError();
  return activities.flatMap((a) => {
    const r = a;
    const weekday = int2(r.weekday);
    const startPeriod = int2(r.startUnit);
    const endPeriod = int2(r.endUnit);
    if (typeof r.courseName !== "string" || !(weekday >= 1 && weekday <= 7) || !(startPeriod >= 1 && endPeriod >= startPeriod && endPeriod <= 15)) return [];
    const weeks = Array.isArray(r.weekIndexes) ? [...new Set(r.weekIndexes.map(int2).filter((w) => w >= 1 && w <= 30))].sort((x, y) => x - y) : [];
    return [{
      course: r.courseName.trim(),
      weekday,
      startPeriod,
      endPeriod,
      weeks,
      teachers: Array.isArray(r.teachers) ? r.teachers.filter((t) => typeof t === "string") : [],
      location: typeof r.room === "string" && r.room.trim() ? r.room.trim() : void 0
    }];
  });
}
function parsePostgradTable(body3) {
  let data;
  try {
    data = JSON.parse(body3);
  } catch {
    throw new TimetableFormatError();
  }
  if (!Array.isArray(data?.results)) throw new TimetableFormatError();
  const rows = data.results.flatMap((x) => {
    const r = x;
    const weekday = int2(r.XQ);
    const startPeriod = int2(r.KSJCDM);
    const endPeriod = r.JSJCDM == null ? startPeriod : int2(r.JSJCDM);
    if (typeof r.KCMC !== "string" || !(weekday >= 1 && weekday <= 7) || !(startPeriod >= 1 && endPeriod >= startPeriod && endPeriod <= 15)) return [];
    const bits = typeof r.ZCBH === "string" ? r.ZCBH : "";
    return [{
      course: r.KCMC.trim(),
      weekday,
      startPeriod,
      endPeriod,
      weeks: [...bits].flatMap((b, i) => b === "1" ? [i + 1] : []),
      teachers: typeof r.JSXM === "string" && r.JSXM.trim() ? [r.JSXM.trim()] : [],
      location: typeof r.JASMC === "string" && r.JASMC.trim() ? r.JASMC.trim() : void 0
    }];
  });
  const merged = [];
  for (const e of rows.sort((a, b) => a.weekday - b.weekday || a.startPeriod - b.startPeriod)) {
    const prev = merged.find((m) => m.course === e.course && m.weekday === e.weekday && m.location === e.location && m.endPeriod + 1 === e.startPeriod && m.weeks.join() === e.weeks.join());
    if (prev) prev.endPeriod = e.endPeriod;
    else merged.push({ ...e });
  }
  return merged;
}
var EXAM_DATE = /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/;
function parseExamPage(html) {
  const $ = load7(html);
  const exams = /* @__PURE__ */ new Map();
  $("tr").each((_i, tr) => {
    const cells = $(tr).find("td").map((_j, td) => $(td).text().replace(/\s+/g, " ").trim()).get().filter(Boolean);
    if (cells.length < 2) return;
    const joined = cells.join(" ");
    const date = EXAM_DATE.exec(joined);
    const times = [...joined.matchAll(/(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/g)];
    if (!date || !times.length) return;
    const [y, mo, d] = [+date[1], +date[2], +date[3]];
    const at = (m) => shanghai(y, mo, d, +m[1], +m[2]);
    const course = cells.find((c) => !/^\d+$/.test(c) && !EXAM_DATE.test(c) && !/\d{1,2}[:：]\d{2}/.test(c) && !/考场|地点|教室|座位|校区|楼|室|闭卷|开卷|笔试|已安排|未安排|期末|期中/.test(c) && c.length >= 2) ?? cells[0];
    const location = cells.find((c) => /考场|教室|校区|楼|室|HGX|H\d/.test(c) && !EXAM_DATE.test(c));
    const exam = { course, startsAt: at(times[0]), endsAt: times[1] ? at(times[1]) : void 0, location, timeText: `${date[0]} ${times.map((t) => t[0]).join("~")}` };
    exams.set(`${course}|${exam.startsAt}`, exam);
  });
  return [...exams.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

// src/services/academic.ts
var JW = "https://fdjwgl.fudan.edu.cn/student/for-std";
var PROGRAM_PAGE = `${JW}/program-completion-preview`;
var COURSE_SELECT_PAGE = `${JW}/course-select`;
function extractTables(html) {
  const $ = load8(html);
  const out = [];
  $("table").each((_i, table) => {
    const cell = (el) => $(el).text().replace(/\s+/g, " ").trim();
    const rows = $(table).find("tr").toArray().map((tr) => $(tr).find("th, td").toArray().map(cell));
    const nonEmpty = rows.filter((r) => r.some(Boolean));
    if (nonEmpty.length < 2) return;
    const headerIdx = nonEmpty.findIndex((r) => $(table).find("tr").eq(rows.indexOf(r)).find("th").length > 0);
    const header = nonEmpty[headerIdx >= 0 ? headerIdx : 0];
    const body3 = nonEmpty.filter((r) => r !== header).slice(0, 200);
    const caption = $(table).find("caption").text().trim() || $(table).prevAll("h1,h2,h3,h4,.title,legend").first().text().replace(/\s+/g, " ").trim() || void 0;
    out.push({ caption, header, rows: body3 });
  });
  return out;
}
function tablesToText(tables, max = 8e3) {
  return tables.map((t) => [t.caption ? `\u3010${t.caption}\u3011` : "", t.header.join(" | "), ...t.rows.map((r) => r.join(" | "))].filter(Boolean).join("\n")).join("\n\n").slice(0, max);
}
var NUM = (s) => s && /^-?\d+(\.\d+)?$/.test(s.trim()) ? Number(s) : void 0;
function summarizeProgramTables(tables) {
  const out = [];
  for (const t of tables) {
    const idx = (re) => t.header.findIndex((h) => re.test(h));
    const name = idx(/类别|模块|课程组|名称|分类/);
    const required = idx(/要求|应修|最低/);
    const earned = idx(/已(获|修|得|完成)|实修|获得/);
    const remaining = idx(/还需|差额|尚需|未完成|缺/);
    if (name < 0 || required < 0 && earned < 0) continue;
    for (const r of t.rows) {
      if (!r[name]) continue;
      out.push({ name: r[name], required: NUM(r[required]), earned: NUM(r[earned]), remaining: NUM(r[remaining]) ?? (NUM(r[required]) !== void 0 && NUM(r[earned]) !== void 0 ? Math.max(0, NUM(r[required]) - NUM(r[earned])) : void 0) });
    }
  }
  return out.slice(0, 60);
}
function flattenJson(value, prefix = "", out = [], depth = 0) {
  if (out.length > 800 || depth > 9) return out;
  if (Array.isArray(value)) value.slice(0, 150).forEach((v, i) => flattenJson(v, `${prefix}[${i}]`, out, depth + 1));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) flattenJson(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  else if (value !== null && value !== void 0 && value !== "") out.push(`${prefix}: ${String(value).slice(0, 80)}`);
  return out;
}
function modulesFromJson(data) {
  const out = [];
  const pick = (o, re) => {
    for (const [k, v] of Object.entries(o)) if (re.test(k)) {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : void 0;
      if (n !== void 0) return n;
    }
    return void 0;
  };
  const nameOf2 = (o) => {
    for (const k of ["nameZh", "name", "typeName", "moduleName", "courseTypeName", "groupName", "title"]) {
      const v = o[k];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (v && typeof v === "object" && typeof v.nameZh === "string") return v.nameZh;
    }
    return void 0;
  };
  const walk = (v, depth) => {
    if (out.length >= 80 || depth > 8) return;
    if (Array.isArray(v)) {
      v.forEach((x) => walk(x, depth));
      return;
    }
    if (!v || typeof v !== "object") return;
    const o = v;
    const name = nameOf2(o);
    const required = pick(o, /^(require|required|min|need)\w*credit/i);
    const earned = pick(o, /^(passed|acquired|finished|completed|obtain|earned|got)\w*credit/i);
    const taking = pick(o, /^(taking|studying|selected|inProgress|current)\w*credit/i);
    let next = depth;
    if (name && (required !== void 0 || earned !== void 0)) {
      out.push({ name: `${"\u3000".repeat(Math.min(depth, 3))}${name}`, required, earned, remaining: required !== void 0 && earned !== void 0 ? Math.max(0, Math.round((required - earned) * 10) / 10) : void 0, ...taking !== void 0 ? { taking } : {} });
      next = depth + 1;
    }
    for (const child of Object.values(o)) if (child && typeof child === "object") walk(child, next);
  };
  walk(data, 0);
  return out;
}
async function readProgramCompletion(reader, studentId) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let jsonFallback;
  for (const url of [`${PROGRAM_PAGE}/json/${studentId}`, `${PROGRAM_PAGE}/info/${studentId}`]) {
    try {
      const res = await reader.getText(url);
      if (res.status >= 400) continue;
      try {
        const data = JSON.parse(res.text);
        const modules2 = modulesFromJson(data);
        const result = { modules: modules2, text: flattenJson(data).join("\n").slice(0, 12e3), source: "json", updatedAt: now };
        if (modules2.length > 1) return result;
        jsonFallback = result;
        continue;
      } catch {
      }
      const tables2 = extractTables(res.text);
      if (tables2.length) return { modules: summarizeProgramTables(tables2), text: tablesToText(tables2), source: "page", updatedAt: now };
    } catch (e) {
      if (e.name === "NeedLoginError") throw e;
    }
  }
  if (!reader.render) {
    if (jsonFallback) return jsonFallback;
    throw new Error("\u6559\u52A1\u7CFB\u7EDF\u6CA1\u6709\u8FD4\u56DE\u57F9\u517B\u65B9\u6848\u5B8C\u6210\u60C5\u51B5\u3002");
  }
  const html = await reader.render(PROGRAM_PAGE, (h) => /<table/i.test(h) && /学分/.test(h)).catch(() => "");
  const tables = extractTables(html);
  if (!tables.length) {
    if (jsonFallback) return jsonFallback;
    throw new Error("\u6CA1\u6709\u5728\u6559\u52A1\u7CFB\u7EDF\u91CC\u8BFB\u5230\u57F9\u517B\u65B9\u6848\u5B8C\u6210\u60C5\u51B5\uFF08\u9875\u9762\u53EF\u80FD\u8FD8\u6CA1\u5F00\u653E\u6216\u6539\u7248\u4E86\uFF09\u3002");
  }
  const modules = summarizeProgramTables(tables);
  return { modules, text: [tablesToText(tables), jsonFallback ? `
\u3010\u6570\u636E\u63A5\u53E3\u6C47\u603B\u3011
${jsonFallback.text.slice(0, 3e3)}` : ""].join(""), source: "page", updatedAt: now };
}
var WD = ["", "\u4E00", "\u4E8C", "\u4E09", "\u56DB", "\u4E94", "\u516D", "\u65E5"];
async function readSelectedCourses(reader, which = "current") {
  const page = await reader.getText(UNDERGRAD_TABLE_URL);
  const { semesters, currentId } = parseSemesterPage(page.text);
  const curIdx = Math.max(0, semesters.findIndex((s) => s.id === currentId));
  const target = which === "current" ? semesters[curIdx] : which === "next" ? semesters[curIdx - 1] : semesters.find((s) => s.name.includes(which));
  if (!target) throw new Error(which === "next" ? "\u6559\u52A1\u7CFB\u7EDF\u91CC\u8FD8\u6CA1\u6709\u4E0B\u5B66\u671F\uFF08\u9009\u8BFE\u53EF\u80FD\u8FD8\u6CA1\u5F00\u59CB\uFF09\u3002" : `\u6CA1\u6709\u627E\u5230\u5B66\u671F\u300C${which}\u300D\u3002`);
  const data = await reader.getText(`${UNDERGRAD_TABLE_URL}/semester/${target.id}/print-data`);
  let activities = [];
  try {
    activities = JSON.parse(data.text).studentTableVms?.[0]?.activities ?? [];
  } catch {
    throw new TimetableFormatError();
  }
  const entries = parseUndergradTable(data.text);
  const creditsOf = /* @__PURE__ */ new Map();
  for (const a of activities) {
    const v = typeof a.credits === "number" ? a.credits : typeof a.credits === "string" && Number.isFinite(Number(a.credits)) ? Number(a.credits) : void 0;
    if (typeof a.courseName === "string" && v !== void 0) creditsOf.set(a.courseName.trim(), v);
  }
  const byCourse = /* @__PURE__ */ new Map();
  entries.forEach((e) => {
    const credits = creditsOf.get(e.course);
    const c = byCourse.get(e.course) ?? { course: e.course, teachers: [], credits, sessions: [] };
    for (const t of e.teachers) if (!c.teachers.includes(t)) c.teachers.push(t);
    const weeks = e.weeks.length ? `${e.weeks[0]}\u2013${e.weeks.at(-1)}\u5468` : "";
    c.sessions.push(`\u5468${WD[e.weekday]} \u7B2C${e.startPeriod}\u2013${e.endPeriod}\u8282${e.location ? ` ${e.location}` : ""}${weeks ? ` ${weeks}` : ""}`);
    byCourse.set(e.course, c);
  });
  const courses = [...byCourse.values()];
  const withCredits = courses.filter((c) => c.credits !== void 0);
  let rounds;
  if (reader.render) {
    try {
      const html = await reader.render(COURSE_SELECT_PAGE, (h) => /选课|轮次/.test(h) && !/加载中/.test(h));
      const text2 = load8(html)("body").text().replace(/\s+/g, " ").trim();
      const m = text2.match(/.{0,40}(?:轮次|选课时间|开放时间|第[一二三四]轮).{0,200}/);
      rounds = m?.[0];
    } catch {
    }
  }
  return { semester: target.name, courses, totalCredits: withCredits.length === courses.length && courses.length ? withCredits.reduce((n, c) => n + c.credits, 0) : void 0, rounds };
}

// src/services/grades.ts
import { load as load9 } from "cheerio";
var JW2 = "https://fdjwgl.fudan.edu.cn/student/for-std";
var num3 = (v) => typeof v === "number" ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : void 0;
function parseGradeSheet(body3, semesterNames) {
  let data;
  try {
    data = JSON.parse(body3);
  } catch {
    throw new TimetableFormatError("\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE\u7684\u6210\u7EE9\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002");
  }
  const map = data?.semesterId2studentGrades;
  if (!map || typeof map !== "object") throw new TimetableFormatError("\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE\u7684\u6210\u7EE9\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002");
  return Object.entries(map).map(([id, rows]) => {
    const name = semesterNames.get(id) ?? `\u5B66\u671F ${id}`;
    const courses = (Array.isArray(rows) ? rows : []).flatMap((x) => {
      const r = x;
      const course = typeof r.courseName === "string" && r.courseName || typeof r.courseNameEn === "string" && r.courseNameEn || "";
      const grade = typeof r.gaGrade === "string" ? r.gaGrade : r.gaGrade == null ? "" : String(r.gaGrade);
      if (!course) return [];
      return [{
        course,
        code: typeof r.lessonCode === "string" && r.lessonCode || typeof r.courseCode === "string" && r.courseCode || void 0,
        credits: num3(r.credits) ?? num3(r.credit),
        grade: grade || "\u672A\u51FA",
        gp: num3(r.gp),
        type: typeof r.courseModuleTypeName === "string" && r.courseModuleTypeName || typeof r.courseType === "string" && r.courseType || void 0,
        semester: name
      }];
    });
    return { id, name, courses };
  });
}
function weightedGpa(courses) {
  const counted = courses.filter((c) => c.gp !== void 0 && c.credits && c.credits > 0);
  const credits = counted.reduce((n, c) => n + c.credits, 0);
  if (!credits) return { credits: courses.reduce((n, c) => n + (c.credits ?? 0), 0) };
  return { gpa: Math.round(counted.reduce((n, c) => n + c.gp * c.credits, 0) / credits * 100) / 100, credits: courses.reduce((n, c) => n + (c.credits ?? 0), 0) };
}
function parseGpaRank(body3, studentNumber) {
  let data;
  try {
    data = JSON.parse(body3);
  } catch {
    return void 0;
  }
  const rows = Array.isArray(data?.data) ? data.data : [];
  const me = studentNumber ? rows.find((r) => String(r.code ?? "") === studentNumber) : void 0;
  if (!me) return { total: rows.length };
  return {
    gpa: num3(me.gpa),
    credits: num3(me.credit),
    ranking: num3(me.ranking),
    total: rows.length,
    major: typeof me.major === "string" ? me.major : void 0,
    department: typeof me.department === "string" ? me.department : void 0,
    grade: me.grade == null ? void 0 : String(me.grade)
  };
}
async function readStudentId(reader) {
  const page = await reader.getText(UNDERGRAD_TABLE_URL);
  if (page.status >= 400) throw new Error(`\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE ${page.status}`);
  const { semesters, currentId } = parseSemesterPage(page.text);
  const id = currentId ?? semesters[0]?.id;
  const data = await reader.getText(`${UNDERGRAD_TABLE_URL}/semester/${id}/print-data`);
  let studentId;
  try {
    studentId = JSON.parse(data.text).studentTableVms?.[0]?.id;
  } catch {
  }
  if (studentId === void 0 || studentId === null) throw new TimetableFormatError("\u6CA1\u6709\u4ECE\u6559\u52A1\u7CFB\u7EDF\u8BFB\u5230\u5B66\u751F\u4FE1\u606F\u3002");
  return { studentId: String(studentId), semesters, currentId };
}
async function readGrades(reader) {
  const { studentId, semesters } = await readStudentId(reader);
  const names = new Map(semesters.map((s) => [s.id, s.name]));
  let result = parseGradeSheet((await reader.getText(`${JW2}/grade/sheet/info/${studentId}?semester=`)).text, names).filter((s) => s.courses.length);
  if (!result.length) {
    result = [];
    for (const s of semesters.slice(0, 12)) {
      const one = parseGradeSheet((await reader.getText(`${JW2}/grade/sheet/info/${studentId}?semester=${s.id}`)).text, names);
      result.push(...one.filter((x) => x.courses.length));
    }
  }
  result.sort((a, b) => Number(b.id) - Number(a.id));
  const all = result.flatMap((s) => s.courses);
  return { studentId, semesters: result, ...weightedGpa(all), updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
}
async function readGpaRank(reader, studentId, studentNumber) {
  const index = await reader.getText(`${JW2}/grade/my-gpa/search-index/${studentId}`);
  const $ = load9(index.text);
  const grade = $('input[name="grade"]').attr("value");
  const dept2 = $('input[name="departmentAssoc"]').attr("value");
  if (!grade || !dept2) return void 0;
  const res = await reader.getText(`${JW2}/grade/my-gpa/search?studentAssoc=${encodeURIComponent(studentId)}&grade=${encodeURIComponent(grade)}&departmentAssoc=${encodeURIComponent(dept2)}&majorAssoc=`);
  return parseGpaRank(res.text, studentNumber);
}

// src/services/jw.ts
import { load as load10 } from "cheerio";
async function readSemesters(reader) {
  for (let attempt = 0; ; attempt++) {
    const page = await reader.getText(UNDERGRAD_TABLE_URL);
    if (page.status >= 400) throw new Error(`\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE ${page.status}`);
    try {
      return parseSemesterPage(page.text);
    } catch (error) {
      if (/id\.fudan\.edu\.cn|uis\.fudan\.edu\.cn|authserver|统一身份认证/.test(page.url + page.text.slice(0, 3e3))) throw new NeedLoginError("jwfw", void 0, { url: UNDERGRAD_TABLE_URL });
      if (attempt >= 1) throw error;
    }
  }
}
var toView = (entries) => {
  const byCourse = /* @__PURE__ */ new Map();
  for (const e of entries) {
    const c = byCourse.get(e.course) ?? { course: e.course, teachers: [], sessions: [] };
    for (const t of e.teachers) if (!c.teachers.includes(t)) c.teachers.push(t);
    const { start, end } = periodTime(e.startPeriod, e.endPeriod);
    c.sessions.push({ weekday: e.weekday, periods: `${e.startPeriod}-${e.endPeriod}`, start, end, location: e.location, weeks: e.weeks });
    byCourse.set(e.course, c);
  }
  for (const c of byCourse.values()) c.sessions.sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start));
  return [...byCourse.values()];
};
async function readTimetable(reader, opts = {}) {
  if (opts.postgraduate) {
    const res = await reader.getText(`${POSTGRAD_TABLE_URL}?_=${Date.now()}`);
    if (res.status >= 400) throw new Error(`\u7814\u7A76\u751F\u9009\u8BFE\u7CFB\u7EDF\u8FD4\u56DE ${res.status}`);
    return { kind: "postgraduate", courses: toView(parsePostgradTable(res.text)) };
  }
  const { semesters, currentId } = await readSemesters(reader);
  const want = opts.semester?.trim();
  const semester = want ? semesters.find((s) => s.id === want) ?? semesters.find((s) => s.name.includes(want)) : semesters.find((s) => s.id === currentId) ?? semesters[0];
  if (!semester) throw want ? Object.assign(new Error(`\u6CA1\u6709\u627E\u5230\u5B66\u671F\u300C${want}\u300D\uFF0C\u7528 fdu jw semesters \u67E5\u770B\u5B66\u671F\u5217\u8868\u3002`), { code: "NOT_FOUND" }) : new TimetableFormatError();
  const data = await reader.getText(`${UNDERGRAD_TABLE_URL}/semester/${semester.id}/print-data`);
  if (data.status >= 400) throw new Error(`\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE ${data.status}`);
  return { kind: "undergraduate", semester, courses: toView(parseUndergradTable(data.text)) };
}
async function readExams(reader, opts = {}) {
  const looksLoaded = (html2) => /<td[^>]*>[\s\S]*?20\d{2}\s*[-/.年]\s*\d{1,2}/.test(html2) || /暂无|没有.*考试|无考试安排/.test(html2);
  let studentId;
  try {
    studentId = (await readStudentId(reader)).studentId;
  } catch (e) {
    if (e instanceof NeedLoginError) throw e;
  }
  let html = (await reader.getText(studentId ? `${EXAM_URL}/info/${studentId}` : EXAM_URL)).text;
  if (studentId && !looksLoaded(html)) html = (await reader.getText(EXAM_URL)).text;
  if (!looksLoaded(html) && reader.render) html = await reader.render(EXAM_URL, looksLoaded);
  const now = opts.now ?? Date.now();
  return parseExamPage(html).filter((e) => opts.all || Date.parse(e.endsAt ?? e.startsAt) > now - 30 * 864e5).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
var LESSON_SEARCH = "https://fdjwgl.fudan.edu.cn/student/for-std/lesson-search";
var nameOf = (x) => x && typeof x.nameZh === "string" && x.nameZh.trim() ? x.nameZh.trim() : void 0;
var numOf = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
function parseLessons(body3) {
  let j;
  try {
    j = JSON.parse(body3);
  } catch {
    throw new TimetableFormatError("\u5168\u6821\u5F00\u8BFE\u67E5\u8BE2\u8FD4\u56DE\u7684\u683C\u5F0F\u548C\u9884\u671F\u4E0D\u540C\uFF0C\u5B66\u6821\u9875\u9762\u53EF\u80FD\u66F4\u65B0\u4E86\u3002");
  }
  const rows = Array.isArray(j.data) ? j.data : [];
  const lessons = rows.map((r) => {
    const course = r.course ?? {};
    const teachers = (r.teacherAssignmentList ?? []).map((t) => nameOf(t.person)).filter((x) => !!x);
    const schedule = r.scheduleText?.dateTimePlacePersonText?.textZh;
    return {
      ...r.id !== void 0 && r.id !== null ? { id: String(r.id) } : {},
      code: String(r.code ?? ""),
      course: nameOf(course) ?? nameOf(r) ?? "",
      ...typeof course.code === "string" ? { courseCode: course.code } : {},
      ...numOf(course.credits) !== void 0 ? { credits: numOf(course.credits) } : {},
      teachers: [...new Set(teachers)],
      ...typeof schedule === "string" && schedule.trim() ? { schedule: schedule.replace(/\s+/g, " ").trim() } : {},
      ...nameOf(r.openDepartment) ? { department: nameOf(r.openDepartment) } : {},
      ...numOf(r.limitCount) !== void 0 ? { limit: numOf(r.limitCount) } : {},
      ...numOf(r.stdCount) !== void 0 ? { selected: numOf(r.stdCount) } : {},
      ...nameOf(r.examMode) ? { examMode: nameOf(r.examMode) } : {},
      ...nameOf(r.teachLang) ? { language: nameOf(r.teachLang) } : {},
      ...nameOf(r.courseType) ? { courseType: nameOf(r.courseType) } : {}
    };
  });
  const p = j._page_ ?? {};
  return { lessons, page: Number(p.currentPage ?? 1) || 1, pages: Number(p.totalPages ?? 1) || 1, total: Number(p.totalRows ?? lessons.length) || lessons.length };
}
async function readLessons(reader, opts) {
  const { semesters, currentId } = await readSemesters(reader);
  const want = opts.semester?.trim();
  const semester = want ? semesters.find((s) => s.id === want) ?? semesters.find((s) => s.name.includes(want)) : semesters.find((s) => s.id === currentId) ?? semesters[0];
  if (!semester) throw Object.assign(new Error(`\u6CA1\u6709\u627E\u5230\u5B66\u671F\u300C${want}\u300D\uFF0C\u7528 fdu jw semesters \u67E5\u770B\u5B66\u671F\u5217\u8868\u3002`), { code: "NOT_FOUND" });
  const { studentId } = await readStudentId(reader);
  const qs = new URLSearchParams({ queryPage__: `${opts.page ?? 1},${opts.size ?? 20}`, courseNameZhLike: opts.keyword });
  const res = await reader.getText(`${LESSON_SEARCH}/semester/${semester.id}/search/${studentId}?${qs}`, { headers: { "X-Requested-With": "XMLHttpRequest", Accept: "application/json" } });
  if (res.status >= 400) throw new Error(`\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE ${res.status}`);
  return { semester: semester.name, keyword: opts.keyword, ...parseLessons(res.text) };
}
function htmlToText(html) {
  const $ = load10(html);
  $("script, style, noscript, head, nav, header, footer").remove();
  $("tr").each((_, tr) => {
    const cells = $(tr).children("td, th").map((_i, c) => $(c).text().replace(/\s+/g, " ").trim()).get();
    $(tr).replaceWith($("<div></div>").text(cells.filter(Boolean).join(" | ")));
  });
  $("br").replaceWith("\n");
  $("p, div, tr, li, h1, h2, h3, h4, h5, h6, table, section").each((_, el) => {
    $(el).append("\n");
  });
  return $.root().text().replace(/[ \t\u00a0]+/g, " ").replace(/ ?\| ?(\n|$)/g, "$1").replace(/\n\s*\n+/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
}
function pageVar(html, name) {
  const m = new RegExp(`(?:let|var|const)\\s+${name}\\s*=\\s*([\\[{'])`).exec(html);
  if (!m) return void 0;
  const at = m.index + m[0].length - 1;
  if (m[1] === "'") {
    const end = html.indexOf("'", at + 1);
    return parseJsLiteral(`[${html.slice(at, end + 1)}]`, 0)?.[0];
  }
  return parseJsLiteral(html, at);
}
var s2 = (v) => typeof v === "string" && v.trim() ? v.trim() : void 0;
function parseSyllabusPage(html) {
  const model = pageVar(html, "model");
  if (!model) return void 0;
  const course = pageVar(html, "course") ?? model.course ?? {};
  const paragraphs = model.structuredDocument?.paragraphs ?? [];
  const sections = paragraphs.map((p) => ({ title: s2(p.titleZh) ?? s2(p.titleEn) ?? "", text: htmlToText(String(p.contentZh ?? p.contentEn ?? "")) })).filter((x) => x.text);
  const exams = (pageVar(html, "examGradeList") ?? model.examGradeList ?? []).map((e) => ({ item: s2(e.criteria) ?? "", percent: typeof e.percentage === "number" ? e.percentage : void 0, standard: s2(e.standard) }));
  const books = (pageVar(html, "textbookList") ?? model.textbookList ?? []).map((b) => ({ title: s2(b.name) ?? "", author: s2(b.author), publisher: s2(b.publishingHouse), date: s2(b.date) }));
  const team = (pageVar(html, "memberList") ?? model.memberList ?? []).map((t) => ({ name: s2(t.name) ?? "", title: s2(t.title), department: s2(t.department), duty: s2(t.teachingContent), email: s2(t.email) }));
  const grading = s2(pageVar(html, "gradeCalcRule"));
  return {
    course: {
      code: s2(course.code),
      name: s2(course.nameZh),
      nameEn: s2(course.nameEn),
      credits: typeof course.credits === "number" ? course.credits : void 0,
      hours: typeof course.totalPeriods === "number" ? course.totalPeriods : void 0,
      subject: s2(course.firstSubject),
      prerequisites: s2(course.preCourses)
    },
    sections,
    assessment: { items: exams, ...grading ? { grading } : {} },
    textbooks: books,
    team
  };
}
async function readSyllabus(reader, lessonId, maxChars = 3e4) {
  if (!/^\d+$/.test(lessonId)) throw Object.assign(new Error("\u6559\u5B66\u73ED id \u5E94\u8BE5\u662F\u6570\u5B57\uFF08\u6765\u81EA fdu jw lessons \u7684 id\uFF09\u3002"), { code: "BAD_ARGS" });
  const xhr = { headers: { "X-Requested-With": "XMLHttpRequest", Accept: "application/json" } };
  let notice;
  try {
    const c = await reader.getText(`${LESSON_SEARCH}/check-can-info?id=${lessonId}`, xhr);
    const j = JSON.parse(c.text);
    if (j && typeof j.textZh === "string" && j.textZh.trim()) notice = j.textZh.trim();
  } catch {
  }
  const url = `${LESSON_SEARCH}/teachingSyllabusInfo/${lessonId}`;
  const page = await reader.getText(url);
  if (page.status >= 400) throw new Error(`\u6559\u52A1\u7CFB\u7EDF\u8FD4\u56DE ${page.status}`);
  const structured = parseSyllabusPage(page.text);
  if (structured) {
    const cap = (t) => t.length > maxChars ? `${t.slice(0, maxChars)}\u2026\uFF08\u5DF2\u622A\u65AD\uFF09` : t;
    return { lessonId, ...notice ? { notice } : {}, available: structured.sections.length > 0 || structured.assessment.items.length > 0, ...structured, sections: structured.sections.map((x) => ({ ...x, text: cap(x.text) })) };
  }
  let text2 = htmlToText(page.text);
  if (text2.length < 120 && reader.render) text2 = htmlToText(await reader.render(url, (h) => htmlToText(h).length >= 200));
  return {
    lessonId,
    ...notice ? { notice } : {},
    available: text2.length >= 40,
    ...text2.length > maxChars ? { truncated: true } : {},
    text: text2.slice(0, maxChars)
  };
}
function parseJsLiteral(src, start) {
  const braces = [src.indexOf("{", start), src.indexOf("[", start)].filter((i) => i >= 0);
  if (!braces.length) return void 0;
  const open = Math.min(...braces);
  let out = "";
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') {
      let buf = "";
      let j = i + 1;
      for (; j < src.length && src[j] !== c; j++) {
        if (src[j] === "\\") {
          const nx = src[j + 1];
          if (nx === "u") {
            buf += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 5;
            continue;
          }
          buf += { n: "\n", r: "\r", t: "	", b: "\b", f: "\f" }[nx] ?? nx;
          j++;
          continue;
        }
        buf += src[j];
      }
      out += JSON.stringify(buf);
      i = j;
      continue;
    }
    if (c === "{" || c === "[") depth++;
    if (c === "}" || c === "]") depth--;
    out += c;
    if (depth === 0) break;
  }
  try {
    return JSON.parse(out);
  } catch {
    return void 0;
  }
}

// src/ops/jw.ts
var JW_OPS = [
  op({
    name: "jw.semesters",
    summary: "\u6559\u52A1\u7CFB\u7EDF\u91CC\u7684\u5B66\u671F\u5217\u8868\uFF08id\u3001\u540D\u79F0\uFF09\u548C\u5F53\u524D\u5B66\u671F\u3002",
    login: "uis",
    effect: "read",
    params: {},
    async run(ctx) {
      return readSemesters(ctx.session.reader("jwfw"));
    }
  }),
  op({
    name: "jw.week",
    summary: "\u67D0\u5929\u662F\u7B2C\u51E0\u6559\u5B66\u5468\u3001\u661F\u671F\u51E0\u3001\u662F\u5426\u653E\u5047\uFF08\u6309\u5B66\u6821\u6821\u5386\uFF1B\u6821\u5386\u6CA1\u8986\u76D6\u5230\u7684\u5B66\u671F\u6309\u6559\u52A1\u7CFB\u7EDF\u7684\u5B66\u671F\u5F00\u59CB\u65E5\u671F\u63A8\u7B97\uFF09\u3002",
    login: "none",
    effect: "read",
    cache: false,
    params: { date: z8.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u65E5\u671F YYYY-MM-DD\uFF0C\u9ED8\u8BA4\u4ECA\u5929") },
    async run(ctx, a) {
      const day = a.date ?? shanghaiDay(ctx.now());
      let info = weekInfo(day);
      if (info.source === "none" && ctx.session.hasState()) {
        try {
          const { semesters, currentId } = await readSemesters(ctx.session.reader("jwfw"));
          info = weekInfo(day, semesters.find((x) => x.id === currentId));
        } catch {
        }
      }
      return info;
    }
  }),
  op({
    name: "jw.timetable",
    summary: "\u8BFE\u8868\uFF1A\u6BCF\u95E8\u8BFE\u7684\u4E0A\u8BFE\u65F6\u95F4\uFF08\u661F\u671F\u3001\u8282\u6B21\u3001\u8D77\u6B62\u65F6\u95F4\uFF09\u3001\u5730\u70B9\u3001\u6559\u5B66\u5468\u3001\u6559\u5E08\u3002",
    login: "uis",
    effect: "read",
    params: { semester: z8.string().optional().describe("\u5B66\u671F id \u6216\u540D\u79F0\u5173\u952E\u8BCD\uFF0C\u9ED8\u8BA4\u5F53\u524D\u5B66\u671F"), postgraduate: flag("\u7814\u7A76\u751F\u8BFE\u8868\uFF08\u8BFB\u7814\u7A76\u751F\u9009\u8BFE\u7CFB\u7EDF\uFF09") },
    examples: ["fdu jw timetable", "fdu jw timetable --semester 2026-2027\u5B66\u5E741\u5B66\u671F"],
    async run(ctx, a) {
      return readTimetable(ctx.session.reader("jwfw"), { semester: a.semester, postgraduate: a.postgraduate });
    }
  }),
  op({
    name: "jw.exams",
    summary: "\u8003\u8BD5\u5B89\u6392\uFF08\u8BFE\u7A0B\u3001\u65F6\u95F4\u3001\u8003\u573A\uFF09\uFF0C\u6309\u65F6\u95F4\u6392\u5E8F\u3002",
    login: "uis",
    effect: "read",
    params: { all: flag("\u4E5F\u5217\u51FA\u4E00\u4E2A\u6708\u4EE5\u524D\u8003\u5B8C\u7684") },
    async run(ctx, a) {
      return (await readExams(ctx.session.reader("jwfw"), { all: a.all, now: ctx.now() })).map((e) => ({ ...e, startsAtShanghai: shanghaiDate(e.startsAt) }));
    }
  }),
  op({
    name: "jw.grades",
    summary: "\u5DF2\u51FA\u7684\u6210\u7EE9\uFF08\u6309\u5B66\u671F\uFF09\u548C\u6309\u5B66\u5206\u52A0\u6743\u7684\u7EE9\u70B9\uFF08P/NP \u4E0D\u8BA1\uFF09\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: { semester: z8.string().optional().describe("\u53EA\u770B\u67D0\u4E2A\u5B66\u671F\uFF08id \u6216\u540D\u79F0\u5173\u952E\u8BCD\uFF09") },
    async run(ctx, a) {
      const { studentId: _id, ...r } = await readGrades(ctx.session.reader("jwfw"));
      if (!a.semester) return r;
      const semesters = r.semesters.filter((s) => s.id === a.semester || s.name.includes(a.semester));
      return { ...r, semesters };
    }
  }),
  op({
    name: "jw.gpa",
    summary: "\u6559\u52A1\u7CFB\u7EDF\u91CC\u7684\u7EE9\u70B9\u548C\u672C\u5E74\u7EA7\u672C\u9662\u7CFB\u6392\u540D\uFF08\u53EA\u8FD4\u56DE\u4F60\u81EA\u5DF1\u7684\u4E00\u884C\u548C\u603B\u4EBA\u6570\uFF09\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: { studentNumber: z8.string().regex(/^\d{8,14}$/).optional().describe("\u5B66\u53F7\uFF0C\u7528\u6765\u5728\u6392\u540D\u8868\u91CC\u627E\u5230\u4F60\uFF1B\u4E0D\u4F20\u65F6\u5C1D\u8BD5\u4ECE eLearning \u8BFB\u53D6") },
    async run(ctx, a) {
      const reader = ctx.session.reader("jwfw");
      const { studentId } = await readStudentId(reader);
      let number = a.studentNumber;
      if (!number) {
        const profile = await ctx.session.raw("https://elearning.fudan.edu.cn/api/v1/users/self/profile", { headers: { Accept: "application/json" } }).catch(() => void 0);
        try {
          const p = JSON.parse(profile?.text ?? "{}");
          if (/^\d{8,14}$/.test(p.login_id ?? "")) number = p.login_id;
        } catch {
        }
      }
      const rank = await readGpaRank(reader, studentId, number);
      if (!rank) throw new FduError("NOT_FOUND", "\u6559\u52A1\u7CFB\u7EDF\u91CC\u6CA1\u6709\u627E\u5230\u7EE9\u70B9\u6392\u540D\uFF08\u53EF\u80FD\u8FD8\u6CA1\u5F00\u653E\uFF09\u3002");
      return { ...rank, note: rank.ranking === void 0 ? "\u6CA1\u6709\u5728\u6392\u540D\u8868\u91CC\u627E\u5230\u4F60\uFF0C\u8BF7\u7528 --student-number \u4F20\u5B66\u53F7\u3002" : void 0 };
    }
  }),
  op({
    name: "jw.program",
    summary: "\u57F9\u517B\u65B9\u6848\u5B8C\u6210\u60C5\u51B5\uFF1A\u5404\u7C7B\u522B\u8981\u6C42\u5B66\u5206\u3001\u5DF2\u83B7\u5B66\u5206\u3001\u8FD8\u5DEE\u591A\u5C11\u3002",
    login: "uis",
    effect: "read",
    sensitive: true,
    params: {},
    async run(ctx) {
      const reader = ctx.session.reader("jwfw");
      const { studentId } = await readStudentId(reader);
      return readProgramCompletion(reader, studentId);
    }
  }),
  op({
    name: "jw.lessons",
    summary: "\u5168\u6821\u5F00\u8BFE\u67E5\u8BE2\uFF1A\u6309\u8BFE\u7A0B\u540D\u641C\u67D0\u5B66\u671F\u5F00\u7684\u8BFE\uFF08\u6559\u5B66\u73ED\u4EE3\u7801\u3001\u5B66\u5206\u3001\u4EFB\u8BFE\u8001\u5E08\u3001\u4E0A\u8BFE\u65F6\u95F4\u5730\u70B9\u3001\u9650\u9009\u548C\u5DF2\u9009\u4EBA\u6570\u3001\u8003\u8BD5\u65B9\u5F0F\uFF09\uFF0C\u9009\u8BFE\u65F6\u7528\u3002",
    login: "uis",
    effect: "read",
    params: {
      keyword: z8.string().min(1).describe("\u8BFE\u7A0B\u540D\uFF08\u5305\u542B\u5373\u53EF\uFF09\uFF0C\u5982\u300C\u6570\u636E\u7ED3\u6784\u300D"),
      semester: z8.string().optional().describe("\u5B66\u671F id \u6216\u540D\u79F0\u5173\u952E\u8BCD\uFF0C\u9ED8\u8BA4\u5F53\u524D\u5B66\u671F"),
      page: int("\u7B2C\u51E0\u9875\uFF0C\u9ED8\u8BA4 1", 1, 500),
      size: int("\u6BCF\u9875\u51E0\u6761\uFF0C\u9ED8\u8BA4 20", 1, 100),
      syllabus: flag("\u540C\u65F6\u8BFB\u6BCF\u4E2A\u6559\u5B66\u73ED\u7684\u6559\u5B66\u5927\u7EB2\uFF08\u6700\u591A\u524D 5 \u4E2A\uFF0C\u8F83\u6162\uFF09")
    },
    examples: ["fdu jw lessons --keyword \u6570\u636E\u7ED3\u6784", "fdu jw lessons --keyword \u7EBF\u6027\u4EE3\u6570 --semester 2026-2027\u5B66\u5E742\u5B66\u671F", "fdu jw lessons --keyword \u6570\u636E\u7ED3\u6784 --syllabus"],
    async run(ctx, a) {
      const reader = ctx.session.reader("jwfw");
      const r = await readLessons(reader, { keyword: a.keyword, semester: a.semester, page: a.page, size: a.size });
      if (!a.syllabus) return r;
      const lessons = await pool([...r.lessons.entries()], 3, async ([i, l]) => i >= 5 || !l.id ? l : { ...l, syllabus: await readSyllabus(reader, l.id, 8e3).catch((e) => ({ error: e.message })) });
      return { ...r, lessons };
    }
  }),
  op({
    name: "jw.syllabus",
    summary: "\u67D0\u4E2A\u6559\u5B66\u73ED\u7684\u6559\u5B66\u5927\u7EB2\uFF1A\u8BFE\u7A0B\u4FE1\u606F\u3001\u7B80\u4ECB\u3001\u6559\u5B66\u76EE\u6807\u3001\u6BCF\u5468\u5185\u5BB9\u5B89\u6392\u3001\u8003\u6838\u65B9\u5F0F\u548C\u6743\u91CD\u3001\u6559\u6750\u3001\u6559\u5B66\u56E2\u961F\u3002\u6559\u5B66\u73ED id \u6765\u81EA fdu jw lessons\u3002",
    login: "uis",
    effect: "read",
    params: { lesson: z8.string().regex(/^\d+$/).describe("\u6559\u5B66\u73ED id\uFF08fdu jw lessons \u7ED3\u679C\u91CC\u7684 id\uFF09"), maxChars: int("\u6700\u591A\u8FD4\u56DE\u591A\u5C11\u5B57\uFF0C\u9ED8\u8BA4 30000", 1e3, 2e5) },
    examples: ["fdu jw syllabus --lesson 1037803"],
    async run(ctx, a) {
      return readSyllabus(ctx.session.reader("jwfw"), a.lesson, a.maxChars);
    }
  }),
  op({
    name: "jw.selected",
    summary: "\u9009\u8BFE\u7ED3\u679C\uFF1A\u67D0\u5B66\u671F\u5DF2\u9009\u4E0A\u7684\u8BFE\u3001\u5B66\u5206\u548C\u4E0A\u8BFE\u65F6\u95F4\u3002",
    login: "uis",
    effect: "read",
    params: { which: z8.string().optional().describe("current \u5F53\u524D\u5B66\u671F\uFF08\u9ED8\u8BA4\uFF09\u3001next \u4E0B\u5B66\u671F\uFF0C\u6216\u5B66\u671F\u540D\u5173\u952E\u8BCD") },
    async run(ctx, a) {
      return readSelectedCourses(ctx.session.reader("jwfw"), a.which ?? "current");
    }
  })
];

// src/ops/overview.ts
import { mkdirSync as mkdirSync5, writeFileSync as writeFileSync4 } from "node:fs";
import { basename as basename2, dirname as dirname3 } from "node:path";
import { z as z9 } from "zod";

// src/services/ics.ts
import { createHash as createHash2 } from "node:crypto";
function icsText(s) {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
function foldLine(line) {
  const out = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    const limit = out.length ? 74 : 75;
    if (bytes + n > limit) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}
var stamp = (iso) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function buildIcs(events, opts) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//fdu-cli//Fudan campus calendar//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(opts.name)}`,
    "X-WR-TIMEZONE:Asia/Shanghai"
  ];
  const dtstamp = stamp(new Date(opts.now).toISOString());
  for (const e of events) {
    const uid = `${createHash2("sha1").update(e.key).digest("hex").slice(0, 20)}@fdu-cli`;
    lines.push("BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${dtstamp}`, `DTSTART:${stamp(e.startsAt)}`, `DTEND:${stamp(e.endsAt)}`, `SUMMARY:${icsText(e.summary)}`);
    if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.url && /^https?:\/\//.test(e.url)) lines.push(`URL:${e.url}`);
    if (e.categories?.length) lines.push(`CATEGORIES:${e.categories.map(icsText).join(",")}`);
    if (e.alarmMinutes) lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(e.summary)}`, `TRIGGER:-PT${e.alarmMinutes}M`, "END:VALARM");
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(foldLine).join("\r\n")}\r
`;
}

// src/services/overview.ts
var DAY3 = 864e5;
var showTime = (iso) => new Date(iso).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false, month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });
async function settle(f) {
  try {
    return { ok: true, value: await f() };
  } catch (e) {
    const err = toFduError(e);
    return { ok: false, error: { code: err.code, message: err.message, ...err.hint ? { hint: err.hint } : {} } };
  }
}
function classesOn(table, day) {
  const info = weekInfo(day, table.semester);
  if (info.week === void 0 || holidayOn(day)) return [];
  const out = [];
  for (const c of table.courses) {
    for (const s of c.sessions) {
      if (s.weekday !== info.weekday || !s.weeks.includes(info.week)) continue;
      out.push({ course: c.course, start: s.start, end: s.end, startsAt: shanghaiTime(day, s.start), endsAt: shanghaiTime(day, s.end), location: s.location, teachers: c.teachers, periods: s.periods });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}
async function overview(deps, opts) {
  const [table, due, exams] = await Promise.all([settle(deps.timetable), settle(deps.assignments), settle(deps.exams)]);
  const errors = {};
  if (!table.ok) errors.timetable = table.error;
  if (!due.ok) errors.assignments = due.error;
  if (!exams.ok) errors.exams = exams.error;
  const all = [table, due, exams];
  if (all.every((r) => !r.ok) && new Set(all.map((r) => !r.ok && r.error.code)).size === 1) {
    const first2 = Object.values(errors)[0];
    throw new FduError(first2.code, first2.message, first2.hint);
  }
  const days = [];
  for (let d = opts.from; d <= opts.to; d = addDays(d, 1)) {
    const info = weekInfo(d, table.ok ? table.value.semester : void 0);
    days.push({ ...info, classes: table.ok ? classesOn(table.value, d) : [] });
  }
  const start = Date.parse(`${opts.from}T00:00:00+08:00`);
  const end = Date.parse(`${opts.to}T00:00:00+08:00`) + DAY3;
  const dueEnd = Math.max(end, start + (opts.deadlineDays ?? 0) * DAY3);
  const examEnd = Math.max(end, start + (opts.examDays ?? 0) * DAY3);
  const pending = due.ok ? due.value.filter((a) => !a.done && a.dueAt) : [];
  return {
    from: opts.from,
    to: opts.to,
    days,
    deadlines: pending.filter((a) => Date.parse(a.dueAt) >= Math.min(start, opts.now) && Date.parse(a.dueAt) < dueEnd).sort((a, b) => a.dueAt.localeCompare(b.dueAt)).map((a) => ({ ...a, dueAtShanghai: showTime(a.dueAt) })),
    overdue: pending.filter((a) => Date.parse(a.dueAt) < Math.min(start, opts.now) && Date.parse(a.dueAt) > opts.now - 14 * DAY3).map((a) => ({ ...a, dueAtShanghai: showTime(a.dueAt) })),
    exams: exams.ok ? exams.value.filter((e) => Date.parse(e.startsAt) >= start && Date.parse(e.startsAt) < examEnd).map((e) => ({ ...e, startsAtShanghai: showTime(e.startsAt) })) : [],
    ...Object.keys(errors).length ? { errors } : {}
  };
}
function todayRange(now, date) {
  const day = date ?? shanghaiDay(now);
  return { from: day, to: day, deadlineDays: 3, examDays: 7 };
}
function weekRange(now, date) {
  const sunday = sundayOf(date ?? shanghaiDay(now));
  return { from: sunday, to: addDays(sunday, 6) };
}
function allSessions(table) {
  const w0 = table.semester ? week0SundayFor(table.semester) : void 0;
  if (!w0) return { sessions: [], skipped: [] };
  const sessions = [];
  const skipped = [];
  for (const c of table.courses) {
    for (const s of c.sessions) {
      for (const week of s.weeks) {
        const date = dateOfWeek(w0, week, s.weekday);
        const holiday = holidayOn(date);
        if (holiday) {
          skipped.push({ date, course: c.course, reason: holiday });
          continue;
        }
        sessions.push({ date, week, course: c.course, start: s.start, end: s.end, startsAt: shanghaiTime(date, s.start), endsAt: shanghaiTime(date, s.end), location: s.location, teachers: c.teachers, periods: s.periods });
      }
    }
  }
  return { sessions: sessions.sort((a, b) => a.startsAt.localeCompare(b.startsAt)), skipped, week0Sunday: w0 };
}

// src/ops/overview.ts
function overviewDeps(ctx) {
  const reader = ctx.session.reader("jwfw");
  return {
    timetable: () => readTimetable(reader),
    exams: () => readExams(reader, { now: ctx.now() }),
    assignments: async () => (await assignmentsOf(ctx, await resolveCourses(ctx))).map((x) => ({ name: x.name, course: x.course, dueAt: x.dueAt, done: x.done, htmlUrl: x.htmlUrl }))
  };
}
var OVERVIEW_OPS = [
  op({
    name: "overview.today",
    summary: "\u4ECA\u5929\u7684\u6982\u51B5\uFF1A\u4ECA\u5929\u7684\u8BFE\uFF08\u6309\u6559\u5B66\u5468\u548C\u653E\u5047\u5B89\u6392\u7B5B\u597D\uFF09\u30013 \u5929\u5185\u8981\u4EA4\u8FD8\u6CA1\u4EA4\u7684\u4F5C\u4E1A\u30017 \u5929\u5185\u7684\u8003\u8BD5\u3001\u8FC7\u4E86\u622A\u6B62\u8FD8\u6CA1\u4EA4\u7684\u4F5C\u4E1A\u3002\u67D0\u4E00\u7C7B\u8BFB\u4E0D\u5230\u65F6\u5176\u4ED6\u7167\u5E38\u8FD4\u56DE\uFF0C\u8BFB\u4E0D\u5230\u7684\u5199\u5728 errors \u91CC\u3002",
    login: "uis",
    effect: "read",
    params: { date: z9.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u65E5\u671F YYYY-MM-DD\uFF0C\u9ED8\u8BA4\u4ECA\u5929") },
    examples: ["fdu today", "fdu today --date 2026-11-09"],
    async run(ctx, a) {
      const r = todayRange(ctx.now(), a.date);
      return overview(overviewDeps(ctx), { ...r, now: ctx.now() });
    }
  }),
  op({
    name: "overview.week",
    summary: "\u8FD9\u4E00\u5468\uFF08\u6309\u6821\u5386\u4ECE\u5468\u65E5\u5230\u5468\u516D\uFF09\u6BCF\u5929\u7684\u8BFE\u3001\u672C\u5468\u8981\u4EA4\u7684\u4F5C\u4E1A\u3001\u672C\u5468\u7684\u8003\u8BD5\uFF0C\u4EE5\u53CA\u7B2C\u51E0\u6559\u5B66\u5468\u3002",
    login: "uis",
    effect: "read",
    params: { date: z9.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("\u8FD9\u4E00\u5468\u91CC\u7684\u4EFB\u610F\u4E00\u5929\uFF0C\u9ED8\u8BA4\u4ECA\u5929") },
    examples: ["fdu week", "fdu week --date 2026-11-16"],
    async run(ctx, a) {
      const r = weekRange(ctx.now(), a.date);
      return overview(overviewDeps(ctx), { ...r, now: ctx.now() });
    }
  }),
  op({
    name: "calendar.export",
    summary: "\u628A\u8BFE\u8868\u3001\u8003\u8BD5\u548C\u4F5C\u4E1A\u622A\u6B62\u65F6\u95F4\u5BFC\u51FA\u6210\u65E5\u5386\u6587\u4EF6\uFF08.ics\uFF09\uFF0C\u53EF\u4EE5\u5BFC\u5165\u82F9\u679C\u65E5\u5386\u3001Outlook\u3001Google \u65E5\u5386\u3002\u91CD\u590D\u5BFC\u5165\u540C\u4E00\u5B66\u671F\u4F1A\u66F4\u65B0\u5DF2\u6709\u65E5\u7A0B\uFF0C\u4E0D\u4F1A\u91CD\u590D\u6DFB\u52A0\u3002",
    login: "uis",
    effect: "local-write",
    cache: false,
    mcpOmit: ["overwrite"],
    params: {
      out: z9.string().optional().describe("\u4FDD\u5B58\u5230\u54EA\u91CC\uFF0C\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\u7684 fudan.ics"),
      include: z9.string().regex(/^(timetable|exams|assignments)(,(timetable|exams|assignments))*$/).optional().describe("\u5BFC\u51FA\u54EA\u4E9B\uFF0C\u9017\u53F7\u5206\u9694\uFF1Atimetable,exams,assignments\uFF08\u9ED8\u8BA4\u5168\u90E8\uFF09"),
      overwrite: flag("\u6587\u4EF6\u5DF2\u5B58\u5728\u65F6\u8986\u76D6\uFF08\u9ED8\u8BA4\u53E6\u5B58\u4E3A\u65B0\u6587\u4EF6\u540D\uFF09"),
      alarms: flag("\u8003\u8BD5\u548C\u4F5C\u4E1A\u622A\u6B62\u524D\u4E00\u5929\u63D0\u9192\uFF08\u9ED8\u8BA4\u5F00\uFF09")
    },
    examples: ["fdu calendar export", "fdu calendar export --include timetable,exams --out ~/Desktop/fudan.ics"],
    async run(ctx, a) {
      const include = new Set((a.include ?? "timetable,exams,assignments").split(","));
      const alarms = a.alarms ?? true;
      const deps = overviewDeps(ctx);
      const events = [];
      const errors = {};
      const counts = { classes: 0, exams: 0, deadlines: 0 };
      let skipped = [];
      let semester;
      let firstError;
      const attempt = async (name, f) => {
        try {
          await f();
        } catch (e) {
          firstError ??= e;
          errors[name] = e.message;
        }
      };
      if (include.has("timetable")) await attempt("timetable", async () => {
        const table = await deps.timetable();
        semester = table.semester?.name;
        const all = allSessions(table);
        if (!all.week0Sunday) throw new FduError("NOT_FOUND", "\u4E0D\u77E5\u9053\u8FD9\u4E2A\u5B66\u671F\u4ECE\u54EA\u5929\u5F00\u59CB\uFF0C\u6CA1\u6CD5\u6392\u51FA\u4E0A\u8BFE\u65E5\u671F\u3002");
        skipped = all.skipped;
        for (const s of all.sessions) {
          events.push({ key: `class|${s.course}|${s.date}|${s.start}`, summary: s.course, startsAt: s.startsAt, endsAt: s.endsAt, location: s.location, description: [`\u7B2C ${s.week} \u5468 \xB7 \u7B2C ${s.periods} \u8282`, s.teachers.join("\u3001")].filter(Boolean).join("\n"), categories: ["\u8BFE\u7A0B"] });
        }
        counts.classes = all.sessions.length;
      });
      if (include.has("exams")) await attempt("exams", async () => {
        for (const e of await deps.exams()) {
          events.push({ key: `exam|${e.course}|${e.startsAt}`, summary: `\u8003\u8BD5\uFF1A${e.course}`, startsAt: e.startsAt, endsAt: e.endsAt ?? new Date(Date.parse(e.startsAt) + 2 * 36e5).toISOString(), location: e.location, description: e.timeText, alarmMinutes: alarms ? 24 * 60 : void 0, categories: ["\u8003\u8BD5"] });
          counts.exams++;
        }
      });
      if (include.has("assignments")) await attempt("assignments", async () => {
        for (const x of await deps.assignments()) {
          if (x.done || !x.dueAt || Date.parse(x.dueAt) < ctx.now()) continue;
          events.push({ key: `due|${x.course}|${x.name}`, summary: `\u622A\u6B62\uFF1A${x.name}${x.course ? `\uFF08${x.course}\uFF09` : ""}`, startsAt: new Date(Date.parse(x.dueAt) - 30 * 6e4).toISOString(), endsAt: x.dueAt, url: x.htmlUrl, alarmMinutes: alarms ? 24 * 60 : void 0, categories: ["\u4F5C\u4E1A"] });
          counts.deadlines++;
        }
      });
      if (!events.length && firstError) throw firstError;
      const target = outPath(ctx, a.out, "fudan.ics");
      mkdirSync5(dirname3(target), { recursive: true });
      const path = a.overwrite && !ctx.mcp ? target : safeTarget(dirname3(target), basename2(target));
      writeFileSync4(path, buildIcs(events, { name: semester ? `\u590D\u65E6\u8BFE\u8868 ${semester}` : "\u590D\u65E6\u8BFE\u8868", now: ctx.now() }), { mode: 420 });
      return { path, events: counts, skippedHolidays: skipped, ...Object.keys(errors).length ? { errors } : {} };
    }
  })
];

// src/ops/index.ts
var OPS = [
  ...AUTH_OPS,
  ...OVERVIEW_OPS,
  ...ELEARNING_OPS,
  ...JW_OPS,
  ...ICOURSE_OPS,
  ...CAMPUS_OPS,
  ...EHALL_OPS,
  ...COMMUNITY_OPS
];
function findOp(name) {
  return OPS.find((o) => o.name === name);
}
var autoLogin = createAutoLogin(findOp);

// src/run.ts
import { z as z10 } from "zod";
var cacheable = (op2) => op2.effect === "read" && op2.cache !== false;
var cacheTtl = (op2) => op2.cacheTtl ?? (op2.sensitive ? 24 * 36e5 : 7 * 24 * 36e5);
var camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
var kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
async function runOp(op2, ctx, input, opts = {}) {
  let args;
  try {
    const parsed = z10.object(op2.params).strict().safeParse(input);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => i.code === "unrecognized_keys" ? `\u4E0D\u8BA4\u8BC6\u7684\u53C2\u6570\uFF1A${i.keys.map((k) => `--${kebab(k)}`).join("\u3001")}` : `--${kebab(String(i.path[0] ?? ""))}\uFF1A${i.message}`);
      throw new FduError("BAD_ARGS", issues.join("\uFF1B"), `\u7528 \`fdu describe ${op2.name}\` \u67E5\u770B\u53C2\u6570\u3002`);
    }
    args = parsed.data;
    const useCache = !!ctx.cache && cacheable(op2);
    if (opts.cachedOnly) {
      const hit = useCache ? ctx.cache.get(op2.name, args, cacheTtl(op2), ctx.now()) : null;
      if (!hit) throw new FduError("NOT_FOUND", useCache ? "\u672C\u5730\u6CA1\u6709\u8FD9\u4E2A\u67E5\u8BE2\u7684\u7F13\u5B58\uFF08\u6216\u8005\u5DF2\u7ECF\u8FC7\u671F\uFF09\u3002" : "\u8FD9\u4E2A\u547D\u4EE4\u7684\u7ED3\u679C\u4E0D\u7F13\u5B58\u3002", "\u53BB\u6389 --cached \u8054\u7F51\u67E5\u8BE2\u4E00\u6B21\u3002");
      return { ok: true, op: op2.name, data: hit.data, cachedAt: hit.at };
    }
    let data;
    try {
      data = await op2.run(ctx, args);
    } catch (e) {
      if (op2.effect === "auth" || !ctx.relogin) throw e;
      const relogged = await ctx.relogin(e);
      if (relogged === "pending") throw new FduError("NEED_LOGIN", "\u5DF2\u5728\u7528\u6237\u7535\u8111\u4E0A\u6253\u5F00\u767B\u5F55\u7A97\u53E3\uFF0C\u6B63\u5728\u7B49\u7528\u6237\u5B8C\u6210\u767B\u5F55\u6216\u9A8C\u8BC1\u3002", "\u8BF7\u7528\u6237\u5728\u5F39\u51FA\u7684\u7A97\u53E3\u91CC\u5B8C\u6210\uFF08\u7A97\u53E3\u4F1A\u4FDD\u6301\u6253\u5F00\uFF09\uFF0C\u5B8C\u6210\u540E\u518D\u67E5\u8BE2\u4E00\u6B21\u5373\u53EF\u3002");
      if (!relogged) throw e;
      data = await op2.run(ctx, args);
    }
    if (useCache) {
      try {
        ctx.cache.set(op2.name, args, data, ctx.now());
      } catch {
      }
    }
    return { ok: true, op: op2.name, data };
  } catch (e) {
    const err = toFduError(e);
    const message = err.code === "FORMAT_CHANGED" && !err.message.includes(op2.name) ? `${err.message}\uFF08\u547D\u4EE4 ${op2.name}\uFF09` : err.message;
    const failure = { ok: false, op: op2.name, error: { code: err.code, message, ...err.hint ? { hint: err.hint } : {} } };
    if (!opts.cachedOnly && args && ctx.cache && cacheable(op2) && (err.code.startsWith("NEED_") || err.code === "UPSTREAM")) {
      const hit = ctx.cache.get(op2.name, args, cacheTtl(op2), ctx.now());
      if (hit) failure.cached = { at: hit.at, data: hit.data };
    }
    return failure;
  }
}
function exitCode(r) {
  if (r.ok) return 0;
  if (r.error.code === "BAD_ARGS") return 2;
  if (r.error.code.startsWith("NEED_")) return 3;
  return 1;
}
function describeOp(op2) {
  const shape = z10.object(op2.params);
  const json = z10.toJSONSchema(shape, { io: "input", unrepresentable: "any" });
  const params = Object.entries(json.properties ?? {}).map(([name, p]) => ({
    flag: `--${kebab(name)}`,
    name,
    type: p.enum ? p.enum.join("|") : p.type ?? "boolean",
    required: (json.required ?? []).includes(name),
    description: p.description
  }));
  return {
    name: op2.name,
    command: `fdu ${op2.name.replace(".", " ")}`,
    summary: op2.summary,
    login: op2.login,
    effect: op2.effect,
    sensitive: !!op2.sensitive,
    cached: cacheable(op2),
    mcpTool: op2.mcp === false ? null : op2.name.replace(".", "_"),
    params,
    examples: op2.examples ?? []
  };
}

// src/mcp.ts
var VERSION = true ? "0.4.1" : "0.0.0-dev";
var LOGIN_NOTE = {
  uis: "\u9700\u8981\u590D\u65E6\u8D26\u53F7\u767B\u5F55\uFF08\u6CA1\u767B\u5F55\u65F6\u8FD4\u56DE NEED_LOGIN\uFF0C\u8BF7\u7528\u6237\u5728\u7EC8\u7AEF\u8FD0\u884C `fdu login`\uFF0C\u6216\u8C03\u7528 auth_login\uFF09\u3002",
  hole: "\u9700\u8981\u6811\u6D1E\u8D26\u53F7\uFF08\u6CA1\u767B\u5F55\u65F6\u8FD4\u56DE NEED_HOLE_LOGIN\uFF0C\u8BF7\u7528\u6237\u5728\u7EC8\u7AEF\u8FD0\u884C `fdu hole login --email ...`\uFF09\u3002",
  mail: "\u9700\u8981\u914D\u7F6E\u5B66\u751F\u90AE\u7BB1\uFF08\u6CA1\u914D\u7F6E\u65F6\u8FD4\u56DE NEED_MAIL_SETUP\uFF0C\u8BF7\u7528\u6237\u5728\u7EC8\u7AEF\u8FD0\u884C `fdu mail setup --user ...`\uFF09\u3002",
  none: ""
};
function mcpShape(op2) {
  return Object.fromEntries(Object.entries(op2.params).filter(([k]) => !op2.mcpOmit?.includes(k)).map(([k, v]) => [k, FLAGS.has(v) ? z11.boolean().optional().describe(v.description ?? "") : v]));
}
var MCP_LOGIN_WAIT_MS = (Number(process.env.FDU_MCP_LOGIN_WAIT) || 50) * 1e3;
function toolDescription(op2) {
  return [
    op2.summary,
    LOGIN_NOTE[op2.login],
    op2.sensitive ? "\u8FD4\u56DE\u7684\u662F\u9690\u79C1\u6570\u636E\uFF08\u6210\u7EE9 / \u90AE\u4EF6\u7B49\uFF09\uFF1A\u53EA\u7528\u6765\u56DE\u7B54\u7528\u6237\u672C\u4EBA\u7684\u95EE\u9898\uFF0C\u4E0D\u8981\u5199\u8FDB\u4EE3\u7801\u4ED3\u5E93\u3001\u63D0\u4EA4\u4FE1\u606F\u6216\u53D1\u7ED9\u522B\u4EBA\u3002" : "",
    op2.effect === "local-write" ? "\u4F1A\u5728\u672C\u673A\u5199\u6587\u4EF6\uFF08\u4E0D\u8986\u76D6\u5DF2\u6709\u6587\u4EF6\uFF09\u3002" : "",
    op2.effect === "remote-write" ? "\u4F1A\u5728\u5B66\u6821\u7CFB\u7EDF\u9875\u9762\u6267\u884C\u4EA4\u4E92\u6216\u5199\u5165\u64CD\u4F5C\uFF1A\u8C03\u7528\u524D\u5FC5\u987B\u5148\u5411\u7528\u6237\u6E05\u695A\u8BF4\u660E\u76EE\u6807\u9875\u9762\u548C\u6BCF\u4E00\u6B65\u8981\u6267\u884C\u7684\u64CD\u4F5C\uFF0C\u83B7\u5F97\u7528\u6237\u660E\u786E\u8BB8\u53EF\u540E\u518D\u8C03\u7528\u3002" : ""
  ].filter(Boolean).join("\n");
}
function matchOnly(op2, only) {
  if (!only?.length) return true;
  const set = new Set(only.map((s) => s.trim().toLowerCase().replace("_", ".")).filter(Boolean));
  if (!set.size) return true;
  const [group] = op2.name.split(".");
  return set.has(group) || set.has(op2.name);
}
function buildServer(session, store, opts = {}) {
  const server = new McpServer({ name: "fudan", version: VERSION });
  let queue = Promise.resolve();
  const serial = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => void 0);
    return next;
  };
  for (const op2 of OPS) {
    if (op2.mcp === false || !matchOnly(op2, opts.only)) continue;
    if (opts.readOnly && op2.effect === "remote-write") continue;
    server.registerTool(op2.name.replace(".", "_"), {
      description: toolDescription(op2),
      inputSchema: mcpShape(op2),
      annotations: { readOnlyHint: op2.effect === "read", destructiveHint: op2.effect === "remote-write", openWorldHint: true }
    }, async (args) => {
      const ctx = { store, session, log: (m) => process.stderr.write(`${m}
`), cwd: process.cwd(), now: () => Date.now(), cache: new Cache(store), relogin: (e) => autoLogin(ctx, e), waitMs: MCP_LOGIN_WAIT_MS, mcp: true };
      const result = await serial(async () => {
        const r = await runOp(op2, ctx, args ?? {});
        await session.release();
        return r;
      });
      return {
        // 失败但有上次的结果时一并返回，并写明是什么时候的
        content: [{ type: "text", text: JSON.stringify(result.ok ? result.data : { ...result.error, ...result.cached ? { cached: result.cached } : {} }, null, 1) }],
        ...result.ok ? {} : { isError: true }
      };
    });
  }
  return server;
}
async function serveMcp(opts = {}) {
  const store = new Store(opts.profile);
  const session = new Session(store, { browserPath: opts.browser });
  const server = buildServer(session, store, { only: opts.only, readOnly: opts.readOnly });
  const shutdown = async () => {
    await session.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  process.stdin.on("end", () => void shutdown());
  await server.connect(new StdioServerTransport());
}

// src/groups.ts
var GROUPS = [
  { id: "overview", name: "\u6C47\u603B", desc: "\u4ECA\u5929 / \u8FD9\u5468\u7684\u8BFE\u3001\u8981\u4EA4\u7684\u4F5C\u4E1A\u3001\u8003\u8BD5\uFF08\u7B80\u5199 fdu today\u3001fdu week\uFF09" },
  { id: "auth", name: "\u8D26\u53F7\u4E0E\u73AF\u5883", desc: "\u767B\u5F55\u590D\u65E6\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\u3001\u67E5\u770B\u767B\u5F55\u72B6\u6001\u3001\u68C0\u67E5\u73AF\u5883\uFF08\u7B80\u5199 fdu login\u3001fdu status\u3001fdu doctor\uFF09" },
  { id: "elearning", name: "eLearning", desc: "\u8BFE\u7A0B\u3001\u4F5C\u4E1A\u548C\u622A\u6B62\u65F6\u95F4\u3001\u516C\u544A\u3001\u8BFE\u4EF6\u4E0B\u8F7D\uFF08\u7B80\u5199 fdu todo\uFF09" },
  { id: "jw", name: "\u6559\u52A1\u7CFB\u7EDF", desc: "\u8BFE\u8868\u3001\u8003\u8BD5\u3001\u6210\u7EE9\u7EE9\u70B9\u3001\u57F9\u517B\u65B9\u6848\u3001\u9009\u8BFE\u7ED3\u679C\u3001\u5168\u6821\u5F00\u8BFE\u67E5\u8BE2\u3001\u6559\u5B66\u5927\u7EB2\u3001\u6559\u5B66\u5468" },
  { id: "icourse", name: "iCourse \u8BFE\u7A0B\u56DE\u653E", desc: "\u627E\u8BFE\u7A0B\u3001\u8BB2\u6B21\u5217\u8868\u3001\u8BFE\u5802\u6587\u5B57\u7A3F" },
  { id: "rooms", name: "\u6559\u5BA4", desc: "\u5404\u6559\u5B66\u697C\u6BCF\u95F4\u6559\u5BA4\u7684\u5B89\u6392\u3001\u7A7A\u95F2\u65F6\u6BB5\u3001\u73B0\u5728\u7684\u72B6\u6001\uFF08\u7ECF WebVPN\uFF09" },
  { id: "card", name: "\u6821\u56ED\u5361", desc: "\u4F59\u989D\u3001\u6D88\u8D39\u8BB0\u5F55\u548C\u7EDF\u8BA1" },
  { id: "library", name: "\u56FE\u4E66\u9986", desc: "\u5728\u9986\u4EBA\u6570\u3001\u6587\u732E\u68C0\u7D22\u3001\u5728\u501F\u7684\u4E66\u548C\u501F\u9605\u5386\u53F2" },
  { id: "notices", name: "\u5B66\u6821\u901A\u77E5", desc: "\u6559\u52A1\u5904\u3001\u7814\u7A76\u751F\u9662\u3001\u5404\u9662\u7CFB\u5B98\u7F51\u7684\u901A\u77E5" },
  { id: "venue", name: "\u4F53\u80B2\u573A\u9986", desc: "\u5404\u573A\u9986\u6BCF\u4E2A\u65F6\u6BB5\u8FD8\u6709\u54EA\u4E9B\u573A\u5730\u7A7A\u7740\uFF08\u53EA\u770B\uFF0C\u4E0D\u9884\u7EA6\uFF09" },
  { id: "canteen", name: "\u98DF\u5802", desc: "\u5404\u98DF\u5802\u73B0\u5728\u7684\u5C31\u9910\u4EBA\u6570" },
  { id: "bus", name: "\u6821\u8F66", desc: "\u6821\u533A\u95F4\u6821\u8F66\u65F6\u523B\u8868" },
  { id: "dorm", name: "\u5BBF\u820D", desc: "\u5269\u4F59\u7535\u91CF" },
  { id: "ehall", name: "\u7F51\u4E0A\u529E\u4E8B\u4E0E\u6821\u5185\u9875\u9762", desc: "\u641C\u7D22 ehall \u670D\u52A1\u5927\u5385\u5E94\u7528\uFF0C\u8BFB\u53D6\u6216\u7ECF\u8BB8\u53EF\u540E\u4EA4\u4E92\u64CD\u4F5C\u4EFB\u610F\u590D\u65E6\u6821\u5185\u9875\u9762" },
  { id: "hole", name: "\u6811\u6D1E", desc: "\u641C\u7D22\u548C\u9605\u8BFB\u6811\u6D1E\u5E16\u5B50\uFF08\u9700\u8981\u6811\u6D1E\u8D26\u53F7\uFF09" },
  { id: "danke", name: "\u86CB\u58F3\u8BFE\u8BC4", desc: "\u8BFE\u7A0B\u8BC4\u4EF7\uFF08\u9700\u8981\u6811\u6D1E\u8D26\u53F7\uFF09" },
  { id: "mail", name: "\u5B66\u751F\u90AE\u7BB1", desc: "\u6536\u4EF6\u7BB1\uFF08IMAP \u53EA\u8BFB\uFF0C\u9700\u8981\u5BA2\u6237\u7AEF\u4E13\u7528\u5BC6\u7801\uFF09" },
  { id: "calendar", name: "\u65E5\u5386", desc: "\u628A\u8BFE\u8868\u3001\u8003\u8BD5\u3001\u4F5C\u4E1A\u622A\u6B62\u5BFC\u51FA\u6210 .ics" },
  { id: "cache", name: "\u7F13\u5B58", desc: "\u672C\u673A\u7F13\u5B58\u7684\u67E5\u8BE2\u7ED3\u679C" },
  { id: "dev", name: "\u5F00\u53D1", desc: "\u5F55\u5236\u5B66\u6821\u7CFB\u7EDF\u9875\u9762\u7528\u5230\u7684\u63A5\u53E3\u7ED3\u6784\uFF08\u63A5\u5165\u65B0\u7CFB\u7EDF\u65F6\u7528\uFF09" }
];
var groupOf = (id) => GROUPS.find((g) => g.id === id);

// src/help.ts
var LOGIN = {
  uis: "\u590D\u65E6\u8D26\u53F7\uFF08fdu login\uFF09",
  hole: "\u6811\u6D1E\u8D26\u53F7\uFF08fdu hole login\uFF09",
  mail: "\u5B66\u751F\u90AE\u7BB1\uFF08fdu mail setup\uFF09",
  none: "\u4E0D\u7528\u767B\u5F55"
};
var ALIAS = { "auth.login": "fdu login", "auth.logout": "fdu logout", "auth.status": "fdu status", "auth.doctor": "fdu doctor", "elearning.todo": "fdu todo", "overview.today": "fdu today", "overview.week": "fdu week" };
var width = (s) => [...s].reduce((n, c) => n + (/[ᄀ-￿]/.test(c) ? 2 : 1), 0);
var pad2 = (s, w) => s + " ".repeat(Math.max(1, w - width(s)));
var firstSentence = (s) => {
  let t = s.split(/[。：:]/)[0];
  for (const cut of ["\uFF08", "\uFF0C", "\u3001"]) {
    if (width(t) <= 46) break;
    const i = t.indexOf(cut);
    if (i >= 4) t = t.slice(0, i);
  }
  return t;
};
var command = (op2) => ALIAS[op2.name] ?? `fdu ${op2.name.replace(".", " ")}`;
function helpOverview(version) {
  const lines = [
    `fdu ${version} \u2014 \u590D\u65E6\u6821\u56ED\u670D\u52A1\u547D\u4EE4\u884C\u548C MCP \u670D\u52A1\uFF08\u8F93\u51FA JSON\uFF0C\u7ED9 Claude Code\u3001Codex \u7B49\u4F7F\u7528\uFF09`,
    "",
    "\u5FEB\u901F\u5F00\u59CB\uFF1A",
    "  fdu doctor                 \u68C0\u67E5\u73AF\u5883\u3001\u7F51\u7EDC\u548C\u767B\u5F55\u72B6\u6001",
    "  fdu login                  \u767B\u5F55\u590D\u65E6\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\uFF08\u6253\u5F00\u6D4F\u89C8\u5668\uFF0C\u4F60\u81EA\u5DF1\u8F93\u5165\u8D26\u53F7\u5BC6\u7801\uFF09",
    "  fdu today                  \u4ECA\u5929\u7684\u8BFE\u3001\u5FEB\u5230\u671F\u7684\u4F5C\u4E1A\u3001\u8003\u8BD5",
    "  fdu mcp                    \u4EE5 MCP \u670D\u52A1\u8FD0\u884C\uFF08\u63A5\u5165 Claude Code\u3001Codex \u7B49\uFF09",
    "",
    "\u5168\u90E8\u547D\u4EE4\uFF1A"
  ];
  for (const g of GROUPS) {
    const ops = OPS.filter((o) => o.name.startsWith(`${g.id}.`));
    if (!ops.length) continue;
    lines.push("", `  ${g.name}\uFF08fdu help ${g.id}\uFF09`);
    for (const o of ops) lines.push(`    ${pad2(command(o), 30)}${firstSentence(o.summary)}`);
  }
  lines.push(
    "",
    "\u901A\u7528\u53C2\u6570\uFF1A",
    "  --compact          \u8F93\u51FA\u5355\u884C JSON",
    "  --cached           \u4E0D\u8054\u7F51\uFF0C\u8FD4\u56DE\u4E0A\u6B21\u67E5\u8BE2\u7684\u7ED3\u679C\uFF08\u53EA\u8BFB\u547D\u4EE4\uFF09",
    "  --profile \u540D\u79F0     \u4F7F\u7528\u53E6\u4E00\u5957\u767B\u5F55\u72B6\u6001",
    "  --browser \u8DEF\u5F84     \u6307\u5B9A Chromium \u5185\u6838\u6D4F\u89C8\u5668\uFF08\u9ED8\u8BA4\u627E\u672C\u673A Chrome / Edge\uFF09",
    "",
    '\u8F93\u51FA\uFF1A\u6210\u529F {"ok":true,"data":...}\uFF1B\u5931\u8D25 {"ok":false,"error":{"code","message","hint"}}\uFF0C\u7167 hint \u5904\u7406\u3002',
    "\u9000\u51FA\u7801\uFF1A0 \u6210\u529F\uFF1B2 \u53C2\u6570\u9519\u8BEF\uFF1B3 \u9700\u8981\u767B\u5F55\u6216\u914D\u7F6E\uFF1B1 \u5176\u4ED6\u9519\u8BEF\u3002",
    "",
    "\u66F4\u591A\uFF1Afdu help <\u670D\u52A1>\u3001fdu help <\u670D\u52A1> <\u547D\u4EE4>\uFF1B\u7ED9 AI \u770B\u7684 JSON \u8BF4\u660E\uFF1Afdu describe <\u670D\u52A1.\u547D\u4EE4>\u3001fdu services",
    "\u6587\u6863\uFF1Ahttps://github.com/sjy0630/fdu-cli"
  );
  return `${lines.join("\n")}
`;
}
function helpGroup(id) {
  const g = groupOf(id);
  const ops = OPS.filter((o) => o.name.startsWith(`${id}.`));
  if (!g || !ops.length) return void 0;
  const lines = [`${g.name}\uFF1A${g.desc}`, ""];
  for (const o of ops) {
    lines.push(`  ${command(o)}`, `    ${o.summary}`);
    const d = describeOp(o);
    if (d.params.length) lines.push(`    \u53C2\u6570\uFF1A${d.params.map((p) => p.required ? p.flag : `[${p.flag}]`).join(" ")}`);
    lines.push("");
  }
  lines.push(`\u8BE6\u7EC6\u8BF4\u660E\uFF1Afdu help ${id} <\u547D\u4EE4>`);
  return `${lines.join("\n")}
`;
}
function helpOp(op2) {
  const d = describeOp(op2);
  const lines = [command(op2), "", op2.summary, "", `\u767B\u5F55\uFF1A${LOGIN[op2.login]}`];
  if (op2.sensitive) lines.push("\u9690\u79C1\uFF1A\u8FD4\u56DE\u6210\u7EE9 / \u6D88\u8D39 / \u501F\u9605 / \u90AE\u4EF6\u7B49\u9690\u79C1\u6570\u636E\uFF0C\u53EA\u7528\u6765\u56DE\u7B54\u4F60\u672C\u4EBA\u7684\u95EE\u9898");
  if (op2.effect === "local-write") lines.push("\u4F1A\u5728\u672C\u673A\u5199\u6587\u4EF6\uFF08\u4E0D\u8986\u76D6\u5DF2\u6709\u6587\u4EF6\uFF09");
  if (op2.effect === "remote-write") lines.push("\u4F1A\u5411\u5B66\u6821\u7CFB\u7EDF\u6267\u884C\u4EA4\u4E92 / \u5199\u5165\u64CD\u4F5C\uFF08\u9700\u7528\u6237\u660E\u786E\u8BB8\u53EF\uFF0C\u6216\u52A0 --handoff \u5728\u7A97\u53E3\u91CC\u4EBA\u5DE5\u786E\u8BA4\uFF09");
  lines.push(op2.mcp === false ? "MCP\uFF1A\u4E0D\u63D0\u4F9B\uFF08\u9700\u8981\u5728\u7EC8\u7AEF\u91CC\u64CD\u4F5C\uFF09" : `MCP \u5DE5\u5177\uFF1A${d.mcpTool}`);
  if (d.params.length) {
    lines.push("", "\u53C2\u6570\uFF1A");
    const w = Math.max(...d.params.map((p) => width(p.flag))) + 2;
    for (const p of d.params) lines.push(`  ${pad2(p.flag, w)}${p.required ? "\uFF08\u5FC5\u586B\uFF09" : ""}${p.description ?? ""}`);
  }
  if (d.examples.length) lines.push("", "\u793A\u4F8B\uFF1A", ...d.examples.map((e) => `  ${e}`));
  return `${lines.join("\n")}
`;
}

// src/cli.ts
var VERSION2 = true ? "0.4.1" : "0.0.0-dev";
var ALIASES = {
  login: "auth.login",
  logout: "auth.logout",
  status: "auth.status",
  doctor: "auth.doctor",
  todo: "elearning.todo",
  today: "overview.today",
  week: "overview.week"
};
var GLOBAL = /* @__PURE__ */ new Set(["compact", "profile", "browser", "headed", "cached"]);
var GLOBAL_BOOL = /* @__PURE__ */ new Set(["compact", "headed", "cached", "help", "version"]);
function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (GLOBAL_BOOL.has(key)) {
        if (next === "true" || next === "false") {
          flags[key] = next;
          i++;
        } else flags[key] = true;
      } else if (next !== void 0 && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else if (a === "-h") flags.help = true;
    else if (a === "-v") flags.version = true;
    else positionals.push(a);
  }
  return { positionals, flags };
}
function resolveOpName(positionals) {
  const [a, b, ...rest] = positionals;
  if (!a) return { rest: [] };
  if (ALIASES[a]) return { name: ALIASES[a], rest: [b, ...rest].filter((x) => x !== void 0) };
  if (a.includes(".")) return { name: a, rest: [b, ...rest].filter((x) => x !== void 0) };
  return { name: b ? `${a}.${b}` : a, rest };
}
function prompt(question, opts = {}) {
  if (opts.hidden && process.stdin.isTTY) return readHidden(question);
  return new Promise((resolve3) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: !!process.stdin.isTTY });
    rl.question(question, (answer) => {
      rl.close();
      resolve3(answer);
    });
  });
}
function readHidden(question, input = process.stdin, output = process.stderr) {
  return new Promise((resolve3) => {
    output.write(question);
    let value = "";
    const wasRaw = input.isRaw;
    input.setRawMode?.(true);
    input.setEncoding("utf8");
    input.resume();
    const finish = () => {
      input.removeListener("data", onData);
      input.setRawMode?.(wasRaw);
      input.pause();
      output.write("\n");
    };
    const onData = (chunk) => {
      for (const ch of chunk.replace(/\u001b\[[0-9;]*[A-Za-z~]/g, "")) {
        if (ch === "\r" || ch === "\n") {
          finish();
          resolve3(value);
          return;
        }
        if (ch === "") {
          finish();
          process.exit(130);
        }
        if (ch === "") {
          if (!value) {
            finish();
            resolve3(value);
            return;
          }
          continue;
        }
        if (ch === "\x7F" || ch === "\b") {
          value = [...value].slice(0, -1).join("");
          continue;
        }
        if (ch < " ") continue;
        value += ch;
      }
    };
    input.on("data", onData);
  });
}
async function main(argv) {
  const { positionals, flags } = parseArgs(argv);
  const print = (v) => process.stdout.write(`${JSON.stringify(v, null, flags.compact ? 0 : 2)}
`);
  if (flags.version) {
    process.stdout.write(`${VERSION2}
`);
    return 0;
  }
  const [first2] = positionals;
  const text2 = (t) => {
    process.stdout.write(t);
    return 0;
  };
  if (!first2) return text2(helpOverview(VERSION2));
  if (flags.help && first2 !== "help" && !findOp(resolveOpName(positionals).name ?? "") && !groupOf(first2)) return text2(helpOverview(VERSION2));
  if (first2 === "help") {
    const rest2 = positionals.slice(1);
    if (!rest2.length) return text2(helpOverview(VERSION2));
    const target = rest2.length > 1 || rest2[0].includes(".") || ALIASES[rest2[0]] ? resolveOpName(rest2).name : void 0;
    const op3 = target ? findOp(target) : void 0;
    if (op3) return text2(helpOp(op3));
    const g = helpGroup(rest2[0]);
    if (g && rest2.length === 1) return text2(g);
    process.stdout.write(`\u6CA1\u6709\u8FD9\u4E2A\u547D\u4EE4\uFF1A${rest2.join(" ")}\u3002\u8FD0\u884C fdu help \u67E5\u770B\u5168\u90E8\u547D\u4EE4\u3002
`);
    return 2;
  }
  const profile = typeof flags.profile === "string" ? flags.profile : void 0;
  const browser = typeof flags.browser === "string" ? flags.browser : void 0;
  const only = typeof flags.only === "string" ? flags.only.split(/[,，\s]+/).filter(Boolean) : void 0;
  if (first2 === "mcp") {
    await serveMcp({ profile, browser, only, readOnly: flags["read-only"] === true || flags["read-only"] === "true" });
    return -1;
  }
  if (first2 === "services") {
    print({ ok: true, data: OPS.map((o) => ({ name: o.name, command: `fdu ${o.name.replace(".", " ")}`, summary: o.summary, login: o.login, effect: o.effect, sensitive: !!o.sensitive })) });
    return 0;
  }
  if (first2 === "describe") {
    const target = positionals[1] ? resolveOpName(positionals.slice(1)).name : void 0;
    const op3 = target ? findOp(target) : void 0;
    if (!op3) {
      print({ ok: false, error: { code: "NOT_FOUND", message: `\u6CA1\u6709\u8FD9\u4E2A\u64CD\u4F5C\uFF1A${positionals.slice(1).join(" ")}`, hint: "\u7528 `fdu services` \u67E5\u770B\u5168\u90E8\u64CD\u4F5C\u3002" } });
      return 2;
    }
    print({ ok: true, data: describeOp(op3) });
    return 0;
  }
  const { name, rest } = resolveOpName(positionals);
  const op2 = name ? findOp(name) : void 0;
  if (!op2 && positionals.length === 1 && groupOf(first2)) return text2(helpGroup(first2) ?? helpOverview(VERSION2));
  if (!op2) {
    print({ ok: false, error: { code: "NOT_FOUND", message: `\u6CA1\u6709\u8FD9\u4E2A\u547D\u4EE4\uFF1A${positionals.join(" ")}`, hint: "\u8FD0\u884C `fdu help` \u67E5\u770B\u5168\u90E8\u547D\u4EE4\uFF08\u7ED9 AI \u770B\u7684 JSON \u5217\u8868\uFF1A`fdu services`\uFF09\u3002" } });
    return 2;
  }
  if (rest.length) {
    print({ ok: false, op: op2.name, error: { code: "BAD_ARGS", message: `\u591A\u4F59\u7684\u53C2\u6570\uFF1A${rest.join(" ")}`, hint: `\u53C2\u6570\u8981\u5199\u6210 --\u540D\u5B57 \u503C\uFF0C\u7528 \`fdu describe ${op2.name}\` \u67E5\u770B\u3002` } });
    return 2;
  }
  if (flags.help) return text2(helpOp(op2));
  const store = new Store(profile);
  const session = new Session(store, { browserPath: browser, headed: flags.headed === true });
  const input = Object.fromEntries(Object.entries(flags).filter(([k]) => !GLOBAL.has(k)).map(([k, v]) => [camel(k), v]));
  const ctx = {
    store,
    session,
    cwd: process.cwd(),
    now: () => Date.now(),
    log: (m) => process.stderr.write(`${m}
`),
    prompt: process.stdin.isTTY ? prompt : void 0,
    cache: new Cache(store),
    relogin: (e) => autoLogin(ctx, e)
  };
  try {
    const result = await runOp(op2, ctx, input, { cachedOnly: flags.cached === true });
    print(result);
    return exitCode(result);
  } finally {
    await session.close();
  }
}
var invokedDirectly = process.argv[1] && /(?:^|[\\/])(cli\.(?:ts|js)|fdu)$/.test(process.argv[1]);
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    if (code >= 0) process.exitCode = code;
  }, (e) => {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code: "INTERNAL", message: String(e?.message ?? e) } })}
`);
    process.exitCode = 1;
  });
}
export {
  main,
  parseArgs,
  readHidden,
  resolveOpName
};
