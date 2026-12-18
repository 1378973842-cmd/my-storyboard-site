import assert from 'node:assert/strict';
import {
  enrichLiveNodesFromRemote,
  mergeCanvasConnectionLists,
  mergeCanvasNodeLists,
  mergeCanvasThreeWay,
} from '../src/lib/infiniteCanvas/canvasConflictMerge.js';

// 删除的节点不得被远端并集复活
{
  const local = [{ id: 'a', x: 10, y: 20, url: 'u1' }];
  const remote = [
    { id: 'a', x: 0, y: 0, url: 'u1' },
    { id: 'b', x: 5, y: 5, url: 'u2' },
  ];
  const merged = mergeCanvasNodeLists(local, remote);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'a');
}

// 同 id：远端媒体更丰时吸收，但坐标+正在编辑的 prompt 保持本地
{
  const local = [{ id: 'a', x: 99, y: 88, w: 100, prompt: 'typing…' }];
  const remote = [{ id: 'a', x: 1, y: 2, w: 200, url: 'https://x', prompt: 'old', history: [{ id: 1 }] }];
  const merged = mergeCanvasNodeLists(local, remote);
  assert.equal(merged[0].x, 99);
  assert.equal(merged[0].y, 88);
  assert.equal(merged[0].url, 'https://x');
  assert.equal(merged[0].prompt, 'typing…');
  assert.equal(merged[0].history.length, 1);
}

// 连线：本地为准
{
  const local = [{ id: 'c1', from: 'a', to: 'b' }];
  const remote = [
    { id: 'c1', from: 'a', to: 'b' },
    { id: 'c2', from: 'a', to: 'gone' },
  ];
  const merged = mergeCanvasConnectionLists(local, remote);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'c1');
}

// 就地充实：保持引用；远端旧 prompt 不得覆盖本地输入
{
  const live = [{ id: 'a', x: 50, y: 60, prompt: 'live-typing' }];
  const ref = live[0];
  const changed = enrichLiveNodesFromRemote(live, [
    { id: 'a', x: 0, y: 0, url: '/output/x.png', prompt: 'stale', history: [{ id: 1 }] },
    { id: 'ghost', x: 1, y: 1, url: '/output/y.png' },
  ]);
  assert.equal(changed, true);
  assert.equal(live[0], ref);
  assert.equal(live.length, 1);
  assert.equal(ref.x, 50);
  assert.equal(ref.url, '/output/x.png');
  assert.equal(ref.prompt, 'live-typing');
}

// 「删除其他图片」后本地 history 更短：不得被远端更长历史复活
{
  const keep = { url: '/keep.png' };
  const live = [{
    id: 'gen1',
    type: 'generator',
    prompt: 'p',
    history: [keep],
    previewRoundUrls: ['/keep.png'],
    generatedOutputs: ['/keep.png'],
    primaryUrl: '/keep.png',
  }];
  const ref = live[0];
  const changed = enrichLiveNodesFromRemote(live, [{
    id: 'gen1',
    type: 'generator',
    prompt: 'old',
    url: '/extra-anchor.png',
    history: [{ url: '/a.png' }, { url: '/b.png' }, keep, { url: '/c.png' }],
    previewRoundUrls: ['/a.png', '/b.png', '/keep.png', '/c.png'],
    generatedOutputs: ['/a.png', '/b.png', '/keep.png', '/c.png'],
  }]);
  assert.equal(live[0], ref);
  assert.equal(ref.history.length, 1);
  assert.equal(ref.history[0].url, '/keep.png');
  assert.equal(ref.previewRoundUrls.length, 1);
  assert.equal(ref.generatedOutputs.length, 1);
  assert.equal(ref.prompt, 'p');
  // 即使因远端 url 字段更高分而充实，结果列表仍须保留本地裁剪
  if (changed) {
    assert.equal(ref.url, '/extra-anchor.png');
  }
}

// 本地尚无结果：仍可吸取远端 history 补图
{
  const live = [{ id: 'gen2', type: 'generator', prompt: 'typing', history: [], previewRoundUrls: [] }];
  const changed = enrichLiveNodesFromRemote(live, [{
    id: 'gen2',
    type: 'generator',
    prompt: 'stale',
    history: [{ url: '/new.png' }, { url: '/new2.png' }],
    previewRoundUrls: ['/new.png', '/new2.png'],
  }]);
  assert.equal(changed, true);
  assert.equal(live[0].history.length, 2);
  assert.equal(live[0].prompt, 'typing');
}

{
  const base = {
    id: 'board', updated_at: 1,
    nodes: [...'ABCDE'].map(id => ({id, title:id, history:['old']})),
    connections: [{id:'ac', from:'A', to:'C'}],
  };
  const local = structuredClone(base);
  const remote = structuredClone(base);
  remote.updated_at++;
  remote.nodes.push({id:'F', url:'/split.png'});
  remote.connections.push({id:'bf', from:'B', to:'F'});
  local.nodes[1].title = '新标题';
  const merged = mergeCanvasThreeWay(base, local, remote);
  assert.equal(merged.nodes.length, 6);
  assert.equal(merged.nodes[1].title, '新标题');
  assert.deepEqual(merged.nodes.at(-1), remote.nodes.at(-1));
  assert.deepEqual(merged.connections, remote.connections);

  local.nodes.splice(2, 1);
  local.connections = [];
  assert.equal(mergeCanvasThreeWay(base, local, remote), null, '缺少删除依据，禁止覆盖');
  const deleted = new Set(['C']);
  const afterDelete = mergeCanvasThreeWay(base, local, remote, deleted);
  assert.deepEqual(afterDelete.nodes.map(n => n.id), [...'ABDEF']);
  assert.deepEqual(afterDelete.connections, [remote.connections[1]]);
  local.nodes[1].history = ['local'];
  Object.assign(remote.nodes[1], {url:'/result.png', history:['old','new'], runStatus:'done'});
  const b = mergeCanvasThreeWay(base, local, remote, deleted).nodes[1];
  assert.deepEqual(b, {id:'B', title:'新标题', url:'/result.png', history:['local','new'], runStatus:'done'});
  assert.deepEqual(base.nodes[1].history, ['old']);
  remote.connections.push({id:'cf', from:'C', to:'F'});
  assert.equal(mergeCanvasThreeWay(base, local, remote, deleted), null, '新边指向本地删除节点时保留草稿');
  console.log('[Wave 2] 409 三路合并、显式删除、媒体历史、结构冲突通过');
}
console.log('check-canvas-conflict-merge: ok');
