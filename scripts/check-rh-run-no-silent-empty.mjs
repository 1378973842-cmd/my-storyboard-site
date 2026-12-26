/**
 * RH outputs 解析：SUCCESS 时 data 可能是 URL 字符串；UNKNOWN 需有界等待，不能误判完成或失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svc = fs.readFileSync(path.join(root, 'src/services/runningHubWorkflows.ts'), 'utf8');
const eng = fs.readFileSync(path.join(root, 'src/lib/infiniteCanvas/canvasEngine.js'), 'utf8');
const preview = fs.readFileSync(path.join(root, 'src/components/RhLivePreviewPanel.tsx'), 'utf8');

const extractStart = svc.indexOf('function extractOutputRefs(');
const extractFn = svc.slice(extractStart, svc.indexOf('\nfunction ', extractStart + 1));
const runStart = eng.indexOf('async function runRhNode(');
const runFn = eng.slice(runStart, eng.indexOf('\nfunction ', runStart + 1));
const paneStart = eng.indexOf('function rhRenderOutputPane(');
const paneFn = eng.slice(paneStart, eng.indexOf('\nfunction ', paneStart + 1));

// 未知状态保持任务，达到截止时间时由真实的轮询状态机返回 deferred。
const paid = eng.match(/^async function pollPaidTaskUntilSettled\([\s\S]*?^\}/m)?.[0];
const unknown = await new Function(`
  const canvasTaskLedgerRaw = () => ({}), ownsCanvas = () => true, isCanvasTaskTracked = () => true;
  const setStatus = () => {};
  let now = 0, reads = 0, waits = 0;
  const Date = {now: () => now};
  const sleep = async ms => { if(ms > 0) waits++; now = 1800001; };
  const readTaskProgress = async (_url, deadline) => {
    if(++reads > 2) throw new Error('RH poll exceeded deadline');
    return now < deadline ? {data:{status:'UNKNOWN'}} : null;
  };
  ${paid}
  return pollPaidTaskUntilSettled('local-id', 'rh', {}).then(status => ({status, waits}));
`)();
const checks = [
  [extractFn.includes('typeof data === "string"') || extractFn.includes("typeof data === 'string'"), 'extractOutputRefs handles string data'],
  [extractFn.includes('fileList') || extractFn.includes('outputUrl'), 'extractOutputRefs has extra url keys'],
  [svc.includes('[runninghub] query taskId='), 'query logs status/code'],
  [runFn.includes('await pollRunningHubTask(taskId)') && runFn.includes('throw pendingCascadeTask()')
    && unknown.status === 'deferred' && unknown.waits === 1, 'unknown RH status backs off, defers and pauses cascade'],
  [runFn.includes('softAlert(errMsg') || runFn.includes('softAlert(errMsg ||'), 'runRhNode softAlerts on failure'],
  [paneFn.includes("runStatus === 'failed'") && paneFn.includes('is-failed'), 'output pane shows failed state'],
  [preview.includes("data.status === 'QUEUED' || data.status === 'RUNNING'"), 'admin preview only treats queued/running as wait'],
];

let failed = 0;
for (const [ok, label] of checks) {
  if (!ok) {
    console.error('FAIL:', label);
    failed++;
  } else console.log('OK:', label);
}
if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\ncheck-rh-run-no-silent-empty: all passed');
