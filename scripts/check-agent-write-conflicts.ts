import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCanvas, getCanvas, initInfiniteCanvasStore, patchCanvas, type CanvasPatchOp } from '../src/services/infiniteCanvasStore.js';
import { AgentCanvasWrites, executeLiveTool, type LiveToolContext } from '../src/features/canvas-agent/server/liveToolExecutor.js';
import { AgentWorkspaceWrites, readTaskArtifact, writeTaskArtifact } from '../src/features/canvas-agent/server/taskLedger.js';
import { unchangedProposalVideos } from '../src/features/canvas-agent/server/agentAuxRoutes.js';

const root = mkdtempSync(path.join(tmpdir(), 'agent-write-conflicts-'));
try {
  process.env.CANVAS_AGENT_TASK_DIR = path.join(root, 'tasks');
  process.env.CANVAS_AGENT_WORKSPACE_DIR = path.join(root, 'workspace');
  initInfiniteCanvasStore(root);
  const owner = { userId: 'tester' };
  const canvasId = createCanvas({}, owner).id;
  const conversationId = 'writer-one';
  const other = 'writer-two';
  const patch = (nodeId: string, data: Record<string, unknown>): CanvasPatchOp => ({ op: 'patch_node', nodeId, patch: data });
  const manual = (...ops: CanvasPatchOp[]) => patchCanvas(canvasId, ops, owner);
  const read = () => getCanvas(canvasId, false, owner).nodes as Record<string, unknown>[];
  manual(
    { op: 'upsert_node', node: { id: 'img', type: 'generator', prompt: '原稿', title: '旧名' } },
    { op: 'upsert_node', node: { id: 'doc', type: 'prompt', text: '草稿', workspaceDocKey: 'artifact:draft' } },
    { op: 'upsert_node', node: { id: 'group', type: 'group', items: [{ id: 'img', x: 1 }] } },
  );
  const writes = new AgentCanvasWrites(read());
  const apply = (ops: CanvasPatchOp[]) => writes.apply(read(), ops, () => manual(...ops));
  const ctx = {
    canvasId, conversationId, ...owner, turnIdMap: {}, workspaceWrites: new AgentWorkspaceWrites(conversationId, canvasId),
    readCanvasDoc: () => ({ nodes: read(), connections: [] }),
    resolveCleanNodePosition: () => ({ x: 20, y: 20 }),
    patchCanvas(ops: CanvasPatchOp[]) {
      const saved = apply(ops);
      return { ...saved, nodes: saved.mutatedNodes };
    },
    notifyCanvasMutation() {}, notifyArtifactsUpdated() {}, persistFacts() {},
  } as unknown as LiveToolContext;
  const run = async (name: string, args: Record<string, unknown>) => JSON.parse((await executeLiveTool({
    id: name, function: { name, arguments: JSON.stringify(args) },
  }, ctx)).content);
  const update = (data: Record<string, unknown>) => run('update_node_config', { updates: [{ nodeId: 'img', patch: data }] });

  manual(patch('img', { prompt: '用户改稿' }), patch('group', { items: [{ id: 'img', x: 2 }] }));
  await update({ title: '改名一次' });
  await update({ title: '改名两次' });
  await assert.rejects(update({ prompt: '覆盖' }), /冲突.*prompt/);
  assert.throws(() => apply([patch('img', { title: '不能部分落盘' }), patch('group', { items: [] })]), /冲突.*items/);
  assert.deepEqual([read()[0].title, read()[0].prompt], ['改名两次', '用户改稿']);
  assert.throws(() => writes.apply(read(), [patch('img', { title: '错误' })], () => { throw Error('磁盘错误'); }), /磁盘错误/);
  await update({ title: '失败不推进基线' });
  const fresh = { id: 'fresh', type: 'video', url: 'v1' };
  apply([{ op: 'upsert_node', node: fresh }]);
  apply([patch('fresh', { url: 'v2' })]);
  manual(patch('fresh', { url: '用户版本' }));
  assert.throws(() => apply([patch('fresh', { url: '旧合成' })]), /冲突.*url/);
  manual({ op: 'remove_node', nodeId: 'fresh' });
  assert.throws(() => apply([{ op: 'upsert_node', node: fresh }]), /已新增、删除/);
  manual(patch('img', { locked: true }));
  assert.throws(() => apply([patch('img', { title: '禁止' })]), /锁定/);
  console.log('PASS field baselines, atomic batch, independent user edits, repeated writes, lock and deletion');

  const video = { id: 'shot', type: 'video', prompt: '{{img}}', inputs: ['img'] };
  const edges = [{ from: 'img', to: 'shot' }];
  const snap = { nodes: [video], connections: edges };
  assert.ok(unchangedProposalVideos(snap, [{ ...video, x: 42 }], edges).has('shot'));
  for (const change of [{ prompt: '保留' }, { inputs: [] }, { locked: true }, { runStatus: 'running' }]) {
    assert.equal(unchangedProposalVideos(snap, [{ ...video, ...change }], edges).size, 0);
  }
  assert.equal(unchangedProposalVideos(snap, [video], []).size, 0);
  assert.equal(unchangedProposalVideos(null, [video], edges).size, 0);
  console.log('PASS delayed proposal rebind checks prompt, inputs, incoming edges and snapshot');

  const write = (content: string, extra = {}) => run('write_task_artifact', { kind: 'draft', content, ...extra });
  writeTaskArtifact(other, 'draft', '另一会话', { canvasId, expectedVersion: 0 });
  for (const mode of ['append', 'overwrite']) {
    const conflict = await write('不应落盘', { mode });
    assert.deepEqual([conflict.conflict, conflict.expectedVersion, conflict.currentVersion], [true, 0, 1]);
  }
  await assert.rejects(write('猜测版本', { expectedVersion: 1 }), /重读文档/);
  await assert.rejects(write('坏版本', { expectedVersion: -1 }), /非负整数/);
  assert.equal(readTaskArtifact(other, 'draft', canvasId), '另一会话');
  assert.equal(read()[1].text, '草稿');
  assert.equal((await run('read_task_artifact', { kind: 'draft' })).version, 1);
  assert.equal((await write('修订')).version, 2);
  assert.equal(read()[1].text, '修订');
  manual(patch('doc', { text: '画布手改' }));
  const appended = await write('续写', { mode: 'append' });
  assert.deepEqual([appended.ok, appended.version, appended.projectionSkipped], [true, 3, 'conflict']);
  assert.equal(readTaskArtifact(other, 'draft', canvasId), '修订\n续写');
  assert.equal(read()[1].text, '画布手改');
  assert.equal((await write('过期', { expectedVersion: 2 })).conflict, true);
  manual({ op: 'remove_node', nodeId: 'doc' });
  assert.equal((await write('继续改文件')).projectionSkipped, 'conflict');
  assert.equal(read().some(node => node.workspaceDocKey === 'artifact:draft'), false);
  assert.equal((await run('write_task_artifact', { kind: 'refs', content: '新文档' })).version, 1);
  console.log('PASS workspace expectedVersion, conflict/re-read, document-specific advance, no projection overwrite');
} finally {
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  assert.ok(path.basename(root).startsWith('agent-write-conflicts-'));
  rmSync(root, { recursive: true, force: true });
}
