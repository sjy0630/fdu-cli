import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterEach, describe, expect, it } from 'vitest';
import { tryAutoFillUis } from '../src/core/auth';
import { loadUisCredentials, parseEnv } from '../src/core/env';

describe('parseEnv 解析 .env 文件', () => {
  it('支持注释、空行、export、单双引号与行尾注释', () => {
    const parsed = parseEnv(`
      # 复旦账号配置
      FDU_UIS_USERNAME=24300000000
      export FDU_UIS_PASSWORD="pass#123\\nline"
      SIMPLE_VAL=abc # 行尾注释
      SINGLE_VAL='raw\\n#keep'
    `);
    expect(parsed).toEqual({
      FDU_UIS_USERNAME: '24300000000',
      FDU_UIS_PASSWORD: 'pass#123\nline',
      SIMPLE_VAL: 'abc',
      SINGLE_VAL: 'raw\\n#keep',
    });
  });
});

describe('loadUisCredentials 查找凭据', () => {
  const dirs: string[] = [];
  const mk = () => {
    const d = mkdtempSync(join(tmpdir(), 'fdu-env-test-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('直接环境变量优先于 .env 文件', () => {
    const dir = mk();
    writeFileSync(join(dir, '.env'), 'FDU_UIS_USERNAME=fromfile\nFDU_UIS_PASSWORD=filepass\n', { mode: 0o600 });
    const creds = loadUisCredentials({
      storeDir: dir,
      env: { FDU_UIS_USERNAME: 'fromenv', FDU_UIS_PASSWORD: 'envpass' },
    });
    expect(creds).toEqual({ username: 'fromenv', password: 'envpass', source: 'env' });
  });

  it('按 FDU_ENV_FILE -> storeDir/.env -> cwd/.env 顺序读取', () => {
    const storeDir = mk();
    const cwd = mk();
    const explicitFile = join(mk(), 'custom.env');
    writeFileSync(join(cwd, '.env'), 'FDU_USERNAME=cwduser\nFDU_PASSWORD=cwdpass\n', { mode: 0o600 });
    writeFileSync(join(storeDir, '.env'), 'FDU_UIS_USERNAME=storeuser\nFDU_UIS_PASSWORD=storepass\n', { mode: 0o600 });
    writeFileSync(explicitFile, 'FDU_UIS_USERNAME=expuser\nFDU_UIS_PASSWORD=exppass\n', { mode: 0o600 });

    expect(loadUisCredentials({ storeDir, cwd, env: { FDU_HOME: mk(), FDU_ENV_FILE: explicitFile } }))
      .toEqual({ username: 'expuser', password: 'exppass', source: explicitFile });
    expect(loadUisCredentials({ storeDir, cwd, env: { FDU_HOME: mk() } }))
      .toEqual({ username: 'storeuser', password: 'storepass', source: join(storeDir, '.env') });
    expect(loadUisCredentials({ cwd, env: { FDU_HOME: mk() } }))
      .toEqual({ username: 'cwduser', password: 'cwdpass', source: join(cwd, '.env') });
  });

  it('缺少账号或密码时返回 null', () => {
    const dir = mk();
    writeFileSync(join(dir, '.env'), 'FDU_UIS_USERNAME=onlyuser\n', { mode: 0o600 });
    expect(loadUisCredentials({ storeDir: dir, env: { FDU_HOME: dir } })).toBeNull();
  });
});

describe('tryAutoFillUis 自动填表', () => {
  function mockPage(opts: { visible: boolean; btnEnabled?: boolean }) {
    const calls: string[] = [];
    const makeLoc = (name: string) => ({
      first: () => makeLoc(name),
      isVisible: async () => opts.visible,
      isEnabled: async () => opts.btnEnabled ?? true,
      fill: async (v: string) => { calls.push(`fill:${name}:${v}`); },
      click: async () => { calls.push(`click:${name}`); },
      press: async (k: string) => { calls.push(`press:${name}:${k}`); },
    });
    const page = {
      locator: (sel: string) => {
        if (sel.includes('username')) return makeLoc('user');
        if (sel.includes('password')) return makeLoc('pass');
        return makeLoc('btn');
      },
    } as unknown as Page;
    return { page, calls };
  }

  it('表单尚未渲染时返回 false', async () => {
    const { page, calls } = mockPage({ visible: false });
    const ok = await tryAutoFillUis(page, { username: '24300000000', password: 'secret', source: 'env' });
    expect(ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it('表单可见且按钮可点击时填表并点击登录', async () => {
    const { page, calls } = mockPage({ visible: true, btnEnabled: true });
    const ok = await tryAutoFillUis(page, { username: '24300000000', password: 'secret', source: 'env' });
    expect(ok).toBe(true);
    expect(calls).toEqual([
      'fill:user:24300000000',
      'fill:pass:secret',
      'click:btn',
    ]);
  });

  it('按钮不可点击时在密码框按 Enter 提交', async () => {
    const { page, calls } = mockPage({ visible: true, btnEnabled: false });
    const ok = await tryAutoFillUis(page, { username: '24300000000', password: 'secret', source: 'env' });
    expect(ok).toBe(true);
    expect(calls).toEqual([
      'fill:user:24300000000',
      'fill:pass:secret',
      'press:pass:Enter',
    ]);
  });
});
