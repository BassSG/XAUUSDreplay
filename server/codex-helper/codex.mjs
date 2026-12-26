/** Asks Codex with the ChatGPT sign-in already saved by the Codex CLI. No shell, no API key, never reads the sign-in files. */
import {execFile, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {HelperError} from './opinion.mjs';

export const CODEX_MODEL = 'gpt-6-luna';
export const CODEX_TIMEOUT_MS = 90_000;
/** Turned off when this version of Codex knows them: the answer needs no tools, and they cost tokens. */
const unused = ['shell_tool', 'unified_exec', 'shell_snapshot', 'apps', 'plugins', 'remote_plugin', 'browser_use', 'computer_use', 'in_app_browser',
  'image_generation', 'view_image', 'multi_agent', 'hooks', 'goals', 'sleep_tool', 'skill_search', 'tool_suggest', 'workspace_dependencies'];

/** The child never sees an API key, so it can only use the ChatGPT sign-in. */
export function codexEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() === 'CODEX_HOME' ||
    !/^(OPENAI|CODEX|AZURE_OPENAI|OPENROUTER)_|API_KEY$|ACCESS_TOKEN$/i.test(name)));
}

/** codex.exe itself, or the npm package run by this Node. Never a .cmd file, which would need a shell. */
export function findCodex(env = process.env) {
  const root = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  if (root && existsSync(root)) {
    const found = [root, ...readdirSync(root).map(name => join(root, name))].map(folder => join(folder, 'codex.exe'))
      .filter(file => existsSync(file)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (found.length) return [found[0]];
  }
  for (const folder of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    const file = join(folder, process.platform === 'win32' ? 'codex.exe' : 'codex');
    const script = join(folder, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(script)) return [process.execPath, script];
    if (existsSync(file) && statSync(file).isFile()) return [file];
  }
}

/** Ends the process and everything it started. */
function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true});
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
}

const problems = {
  codex_missing: ['ไม่พบโปรแกรม Codex ในเครื่องนี้', 409],
  sign_in_required: ['Codex ยังไม่ล็อกอิน เปิด Codex แล้วเลือก Sign in with ChatGPT', 401],
  api_key_login: ['Codex ล็อกอินด้วย API key อยู่ ปุ่มนี้ใช้ได้เฉพาะบัญชี ChatGPT', 403],
  usage_limit: ['โควตา Codex ของแพ็กเกจ ChatGPT หมดชั่วคราว', 429],
  codex_timeout: ['Codex ตอบช้าเกิน 90 วินาที ลองใหม่อีกครั้ง', 504],
  codex_failed: ['Codex ตอบไม่สำเร็จ ลองใหม่อีกครั้ง', 502],
  wrong_account: ['Codex ในเครื่องล็อกอินคนละบัญชีกับที่ตั้งไว้ สลับบัญชีใน Codex แล้วลองใหม่', 403],
  stopping: ['ตัวช่วยกำลังปิด', 503],
};
const fail = code => new HelperError(code, ...problems[code]);

export function createCodex({command = findCodex(), env = process.env, timeoutMs = CODEX_TIMEOUT_MS, account} = {}) {
  // The only ChatGPT account allowed to answer: a full address, or the part before @. Empty allows any.
  const wanted = String(account ?? '').trim().toLowerCase();
  const children = new Set(), childEnv = codexEnv(env);
  let stopped = false, disabled, seen = {at: 0, code: 'sign_in_required'};
  const onExit = () => children.forEach(killTree);
  process.on('exit', onExit);
  const options = {env: childEnv, windowsHide: true, timeout: 15_000};
  const text = args => new Promise(done => {
    if (!command) return done({missing: true, out: ''});
    const child = execFile(command[0], [...command.slice(1), ...args], options, (error, stdout, stderr) => {
      children.delete(child);
      done({missing: error?.code === 'ENOENT', failed: Boolean(error), out: stdout + '\n' + stderr});
    });
    children.add(child);
    child.stdin?.end();
  });

  /** Asks Codex itself who is signed in, so the sign-in files are never opened. The address is compared and dropped. */
  const accountProblem = () => new Promise(done => {
    const child = spawn(command[0], [...command.slice(1), 'app-server'], {env: childEnv, windowsHide: true, detached: process.platform !== 'win32'});
    let buffer = '';
    const end = code => { clearTimeout(timer); killTree(child); children.delete(child); done(code); };
    const send = message => child.stdin.write(JSON.stringify(message) + '\n');
    const timer = setTimeout(() => end('codex_failed'), 15_000);
    children.add(child);
    child.stdin.on('error', () => {});
    child.on('error', () => end('codex_missing'));
    child.on('close', () => end('codex_failed'));
    child.stdout.on('data', chunk => {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) { send({method: 'initialized'}); send({id: 2, method: 'account/read', params: {refreshToken: false}}); }
        if (message.id !== 2) continue;
        const found = message.result?.account, email = String(found?.email ?? '').toLowerCase();
        end(message.error ? 'codex_failed' : !found ? 'sign_in_required' : found.type !== 'chatgpt' ? 'api_key_login'
          : (wanted.includes('@') ? email === wanted : email.startsWith(wanted + '@')) ? '' : 'wrong_account');
      }
    });
    send({id: 1, method: 'initialize', params: {clientInfo: {name: 'xauusd_tv_helper', title: 'XAUUSD.TV helper', version: '0.2.0'}}});
  });

  /** '' when Codex is signed in with ChatGPT. The output is checked and never kept or logged. */
  async function problem(maxAgeMs = 0) {
    if (Date.now() - seen.at < maxAgeMs) return seen.code;
    const {missing, failed, out} = await text(['login', 'status']);
    let code = missing ? 'codex_missing' : /api[ _-]?key/i.test(out) ? 'api_key_login'
      : !failed && /Logged in using ChatGPT/i.test(out) ? '' : 'sign_in_required';
    if (!code && wanted) code = await accountProblem();
    seen = {at: Date.now(), code};
    return code;
  }

  async function disableFlags() {
    if (!disabled) {
      const {out} = await text(['features', 'list']);
      const known = new Set(out.split('\n').map(line => line.trim().split(/\s+/)[0]));
      disabled = unused.filter(name => known.has(name)).flatMap(name => ['--disable', name]);
    }
    return disabled;
  }

  async function ask(instructions, message, schema) {
    const code = await problem();
    if (code) throw fail(code);
    const flags = await disableFlags();
    if (stopped) throw fail('stopping');
    const folder = mkdtempSync(join(tmpdir(), 'xau-codex-')), empty = join(folder, 'empty'), out = join(folder, 'answer.json');
    try {
      mkdirSync(empty);
      writeFileSync(join(folder, 'schema.json'), JSON.stringify(schema));
      const args = ['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '-s', 'read-only', '-C', empty,
        '-m', CODEX_MODEL, '-c', 'model_reasoning_effort="low"', '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0', ...flags,
        '--output-schema', join(folder, 'schema.json'), '-o', out, '--color', 'never', '--json', '-'];
      const result = await new Promise(done => {
        const child = spawn(command[0], [...command.slice(1), ...args], {env: childEnv, cwd: empty, windowsHide: true, detached: process.platform !== 'win32'});
        let log = '', late = false;
        const keep = chunk => { log = (log + chunk).slice(-20_000); };
        children.add(child);
        const timer = setTimeout(() => { late = true; killTree(child); }, timeoutMs);
        const end = status => { clearTimeout(timer); children.delete(child); done({status, late, log}); };
        child.stdout.on('data', keep);
        child.stderr.on('data', keep);
        child.stdin.on('error', () => {});
        child.on('error', () => end(-1));
        child.on('close', end);
        child.stdin.end(`${instructions}\n\nไม่ต้องใช้เครื่องมือหรืออ่านไฟล์ใด ตอบ JSON ทันที\n\n${message}`);
      });
      if (stopped) throw fail('stopping');
      if (result.late) throw fail('codex_timeout');
      if (result.status !== 0 || !existsSync(out)) {
        throw fail(/usage.?limit|rate.?limit|quota|\b429\b/i.test(result.log) ? 'usage_limit'
          : /\b401\b|unauthorized|not logged in|log ?in again/i.test(result.log) ? 'sign_in_required' : 'codex_failed');
      }
      return {text: readFileSync(out, 'utf8'), model: CODEX_MODEL};
    } finally {
      try { rmSync(folder, {recursive: true, force: true, maxRetries: 3}); } catch { /* A leftover temp folder is harmless. */ }
    }
  }

  return {ask,
    async status() {
      const code = await problem(15_000);
      return {signedIn: !code, ready: !code, code: code || undefined, message: code ? problems[code][0] : undefined, model: CODEX_MODEL};
    },
    stop() { stopped = true; onExit(); process.off('exit', onExit); },
  };
}
