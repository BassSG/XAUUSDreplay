/**
 * Asks Codex via `codex app-server` (JSON-RPC stdio) using the ChatGPT OAuth sign-in saved by Codex CLI.
 * Positive per-request verification:
 *   1. `account/read` confirms `type === 'chatgpt'` and email matches the configured locked account.
 *   2. `thread/start` MUST positively return `thread.id`, `model === 'gpt-6.2-sol'`, and `reasoningEffort === 'high'`.
 *   3. `turn/start` binds to that exact `threadId` + `turnId`, rejects any `model/rerouted` away from `gpt-6.2-sol`,
 *      and extracts the final `agentMessage` from the matching `turn/completed` / `item/completed`.
 * No shell, no API key, never reads sign-in files, never fabricates model/effort from config arguments.
 */
import {execFile, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {HelperError} from './opinion.mjs';

export const CODEX_MODEL = 'gpt-6.2-sol', CODEX_EFFORT = 'high';
/** Display label used only AFTER positive verification of modelId + effort. */
export const CODEX_NAME = 'Sol 6.2 High';
export const CODEX_TIMEOUT_MS = 90_000;
const HELPER_VERSION = '0.6.1';

/** Turned off when this version of Codex knows them: the answer needs no tools, and they cost tokens. */
const unused = ['shell_tool', 'unified_exec', 'shell_snapshot', 'apps', 'plugins', 'remote_plugin', 'browser_use', 'computer_use', 'in_app_browser',
  'image_generation', 'view_image', 'multi_agent', 'hooks', 'goals', 'sleep_tool', 'skill_search', 'tool_suggest', 'workspace_dependencies'];

/** The child never sees an API key, so it can only use the ChatGPT sign-in. */
export function codexEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => ['CODEX_HOME','CODEX_SQLITE_HOME'].includes(name.toUpperCase()) ||
    !/^(OPENAI|CODEX|AZURE_OPENAI|OPENROUTER)_|API_KEY$|ACCESS_TOKEN$/i.test(name)));
}

/** codex.exe itself, or the npm package run by this Node. Never a .cmd file, which would need a shell. */
export function findCodex(env = process.env) {
  if (env.CODEX_HELPER_CLI_PATH) {
    const configured = env.CODEX_HELPER_CLI_PATH;
    if (!existsSync(configured) || !statSync(configured).isFile()) return;
    if (/\.mjs$|\.js$/i.test(configured)) return [process.execPath, configured];
    return [configured];
  }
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
  account_not_configured: ['ยังไม่ได้ตั้งบัญชี ChatGPT ที่อนุญาตบนตัวช่วย VPS', 403],
  sign_in_required: ['Codex ยังไม่ล็อกอิน เปิด Codex แล้วเลือก Sign in with ChatGPT', 401],
  api_key_login: ['Codex ล็อกอินด้วย API key อยู่ ปุ่มนี้ใช้ได้เฉพาะบัญชี ChatGPT', 403],
  usage_limit: ['โควตา Codex ของแพ็กเกจ ChatGPT หมดชั่วคราว', 429],
  codex_timeout: ['Codex ตอบช้าเกิน 90 วินาที ลองใหม่อีกครั้ง', 504],
  codex_failed: ['Codex ตอบไม่สำเร็จ ลองใหม่อีกครั้ง', 502],
  wrong_account: ['Codex ในเครื่องล็อกอินคนละบัญชีกับที่ตั้งไว้ สลับบัญชีใน Codex แล้วลองใหม่', 403],
  wrong_model: ['โมเดลหรือระดับคิดจริงของ Codex ไม่ตรงกับ gpt-6.2-sol (high) จึงปฏิเสธคำตอบ', 502],
  unverified_model: ['Codex ไม่ส่งหลักฐานรุ่นโมเดลและระดับคิด (model + reasoningEffort) ที่ยืนยันได้สำหรับคำขอนี้ จึงหยุดและไม่แสดงผล', 502],
  stopping: ['ตัวช่วยกำลังปิด', 503],
};
const fail = code => new HelperError(code, ...problems[code]);

/**
 * Positive verifier for `codex app-server` `thread/start` response (schema: v2/ThreadStartResponse.json).
 * Requires BOTH `model` and `reasoningEffort` to be explicitly present, non-empty, and exact matches.
 * Missing, half-missing, or mismatched metadata is strictly rejected.
 */
export function verifyThreadStartEvidence(result) {
  const threadId = typeof result?.thread?.id === 'string' ? result.thread.id.trim() : '';
  const model = typeof result?.model === 'string' ? result.model.trim().toLowerCase() : '';
  const effort = typeof result?.reasoningEffort === 'string' ? result.reasoningEffort.trim().toLowerCase() : '';
  if (!threadId || !model || !effort) return {ok: false, code: 'unverified_model'};
  if (model !== CODEX_MODEL || effort !== CODEX_EFFORT) return {ok: false, code: 'wrong_model'};
  return {ok: true, threadId, modelId: model, effort};
}

function classifyTurnError(error) {
  const info = error?.codexErrorInfo;
  const text = `${typeof info === 'string' ? info : JSON.stringify(info ?? '')} ${error?.message ?? ''}`;
  if (/usageLimitExceeded|rateLimitExceeded|usage.?limit|rate.?limit|quota|\b429\b/i.test(text)) return 'usage_limit';
  if (/unauthorized|\b401\b|not logged in|log ?in again/i.test(text)) return 'sign_in_required';
  if (/modelNotFound/i.test(text)) return 'wrong_model';
  return 'codex_failed';
}

function matchAccount(found, wanted) {
  if (!found) return 'sign_in_required';
  if (found.type !== 'chatgpt') return 'api_key_login';
  const email = String(found.email ?? '').trim().toLowerCase();
  if (!email) return 'wrong_account';
  return (wanted.includes('@') ? email === wanted : email.startsWith(wanted + '@')) ? '' : 'wrong_account';
}

export function createCodex({command = findCodex(), env = process.env, timeoutMs = CODEX_TIMEOUT_MS, account} = {}) {
  // The only ChatGPT account allowed to answer: a full address, or the part before @. Must be set on VPS.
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
    if (!command) return done('codex_missing');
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
        end(message.error ? 'codex_failed' : matchAccount(message.result?.account, wanted));
      }
    });
    send({id: 1, method: 'initialize', params: {clientInfo: {name: 'xauusd_tv_helper', title: 'XAUUSD.TV helper', version: HELPER_VERSION}}});
  });

  /** '' when Codex is signed in with ChatGPT on the configured account. The output is checked and never kept or logged. */
  async function problem(maxAgeMs = 0) {
    if (!wanted) return 'account_not_configured';
    if (Date.now() - seen.at < maxAgeMs) return seen.code;
    const {missing, failed, out} = await text(['login', 'status']);
    let code = missing ? 'codex_missing' : /api[ _-]?key/i.test(out) ? 'api_key_login'
      : !failed && /Logged in using ChatGPT/i.test(out) ? '' : 'sign_in_required';
    if (!code) code = await accountProblem();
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

  /**
   * Executes one ephemeral read-only turn through `codex app-server` so we get positive,
   * request-bound evidence of account, modelId (`gpt-6.2-sol`), and reasoningEffort (`high`).
   */
  async function ask(instructions, message, schema) {
    const code = await problem();
    if (code) throw fail(code);
    const flags = await disableFlags();
    if (stopped) throw fail('stopping');
    const folder = mkdtempSync(join(tmpdir(), 'xau-codex-')), empty = join(folder, 'empty');
    try {
      mkdirSync(empty);
      const args = ['app-server', ...flags, '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0'];
      const prompt = `${instructions}\n\nไม่ต้องใช้เครื่องมือหรืออ่านไฟล์ใด ตอบ JSON ทันที\n\n${message}`;
      const outcome = await new Promise(done => {
        const child = spawn(command[0], [...command.slice(1), ...args], {
          env: childEnv, cwd: empty, windowsHide: true, detached: process.platform !== 'win32',
        });
        let settled = false, buffer = '', errLog = '';
        let verified = null, activeTurnId = '', agentText = '';
        const finish = value => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          killTree(child);
          children.delete(child);
          done(value);
        };
        const send = payload => {
          try { child.stdin.write(JSON.stringify(payload) + '\n'); } catch { finish({error: 'codex_failed'}); }
        };
        const timer = setTimeout(() => finish({error: 'codex_timeout'}), timeoutMs);
        children.add(child);
        child.stdin.on('error', () => {});
        child.stderr.on('data', chunk => { errLog = (errLog + chunk).slice(-12_000); });
        child.on('error', () => finish({error: 'codex_missing'}));
        child.on('close', () => {
          if (stopped) return finish({error: 'stopping'});
          finish({error: /usage.?limit|rate.?limit|quota|\b429\b/i.test(errLog) ? 'usage_limit' : 'codex_failed'});
        });
        child.stdout.on('data', chunk => {
          const lines = (buffer + chunk).split('\n');
          buffer = lines.pop();
          for (const raw of lines) {
            let msg;
            try { msg = JSON.parse(raw); } catch { continue; }
            if (msg.id === 1) {
              if (msg.error) return finish({error: 'codex_failed'});
              send({method: 'initialized'});
              send({id: 2, method: 'account/read', params: {refreshToken: false}});
              continue;
            }
            if (msg.id === 2) {
              if (msg.error) return finish({error: 'codex_failed'});
              const accErr = matchAccount(msg.result?.account, wanted);
              if (accErr) return finish({error: accErr});
              send({
                id: 3,
                method: 'thread/start',
                params: {
                  model: CODEX_MODEL,
                  ephemeral: true,
                  sandbox: 'read-only',
                  approvalPolicy: 'never',
                  cwd: empty,
                  config: {model_reasoning_effort: CODEX_EFFORT, web_search: 'disabled', project_doc_max_bytes: 0},
                },
              });
              continue;
            }
            if (msg.id === 3) {
              if (msg.error) return finish({error: classifyTurnError(msg.error)});
              const check = verifyThreadStartEvidence(msg.result);
              if (!check.ok) return finish({error: check.code});
              verified = check;
              send({
                id: 4,
                method: 'turn/start',
                params: {
                  threadId: verified.threadId,
                  model: CODEX_MODEL,
                  effort: CODEX_EFFORT,
                  outputSchema: schema,
                  sandboxPolicy: {type: 'readOnly', networkAccess: false},
                  approvalPolicy: 'never',
                  input: [{type: 'text', text: prompt}],
                },
              });
              continue;
            }
            if (msg.id === 4) {
              if (msg.error) return finish({error: classifyTurnError(msg.error)});
              const turnId = typeof msg.result?.turn?.id === 'string' ? msg.result.turn.id.trim() : '';
              if (!turnId) return finish({error: 'unverified_model'});
              activeTurnId = turnId;
              continue;
            }
            if (msg.method === 'model/rerouted' && verified) {
              const p = msg.params;
              if (p?.threadId === verified.threadId && (!activeTurnId || p?.turnId === activeTurnId)) {
                const to = String(p?.toModel ?? '').trim().toLowerCase();
                if (to !== CODEX_MODEL) return finish({error: 'wrong_model'});
              }
              continue;
            }
            if (msg.method === 'item/completed' && verified) {
              const p = msg.params;
              if (p?.threadId === verified.threadId && (!activeTurnId || p?.turnId === activeTurnId) && p?.item?.type === 'agentMessage' && typeof p.item.text === 'string') {
                agentText = p.item.text;
              }
              continue;
            }
            if (msg.method === 'turn/completed' && verified) {
              const p = msg.params;
              if (p?.threadId !== verified.threadId) continue;
              const doneTurnId = typeof p?.turn?.id === 'string' ? p.turn.id.trim() : '';
              if (!activeTurnId || doneTurnId !== activeTurnId) return finish({error: 'unverified_model'});
              if (p.turn.status !== 'completed') return finish({error: classifyTurnError(p.turn.error)});
              const fromItems = Array.isArray(p.turn.items)
                ? [...p.turn.items].reverse().find(item => item?.type === 'agentMessage' && typeof item.text === 'string')?.text
                : undefined;
              const finalText = fromItems || agentText;
              if (!finalText) return finish({error: 'codex_failed'});
              return finish({
                ok: true,
                text: finalText,
                modelId: verified.modelId,
                effort: verified.effort,
                threadId: verified.threadId,
                turnId: activeTurnId,
              });
            }
          }
        });
        send({id: 1, method: 'initialize', params: {clientInfo: {name: 'xauusd_tv_helper', title: 'XAUUSD.TV helper', version: HELPER_VERSION}}});
      });
      if (stopped) throw fail('stopping');
      if (!outcome.ok) throw fail(outcome.error ?? 'codex_failed');
      return {
        text: outcome.text,
        model: CODEX_NAME,
        modelId: outcome.modelId,
        effort: outcome.effort,
        modelVerified: true,
        verificationSource: 'codex_app_server',
        authType: 'chatgpt_oauth',
        accountLocked: true,
        accountVerified: true,
      };
    } finally {
      try { rmSync(folder, {recursive: true, force: true, maxRetries: 3}); } catch { /* A leftover temp folder is harmless. */ }
    }
  }

  return {
    ask,
    async status() {
      const code = await problem(15_000);
      // Health/status reports configured defaults only; runtime model/effort proof is verified per-request on ask().
      return {
        signedIn: !code,
        ready: !code,
        code: code || undefined,
        message: code ? problems[code][0] : undefined,
        model: CODEX_NAME,
        configuredModelId: CODEX_MODEL,
        configuredEffort: CODEX_EFFORT,
        verificationScope: 'config_default',
        accountLocked: Boolean(wanted),
        accountVerified: !code,
        authType: !code ? 'chatgpt_oauth' : undefined,
      };
    },
    stop() { stopped = true; onExit(); process.off('exit', onExit); },
  };
}
