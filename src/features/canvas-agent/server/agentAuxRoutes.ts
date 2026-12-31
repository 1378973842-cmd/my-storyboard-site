import type { Express, RequestHandler } from 'express';
import path from 'node:path';
import type Database from 'better-sqlite3';

import { resolveLanePosition } from '../core/canvasLayout.js';








import { agentPlaybooks, isCombatPlaybookId, isProductionPlaybook } from '../tools/skillRegistry.js';



import { isDeepStrictEqual } from 'node:util';
import multer from 'multer';
import JSZip from 'jszip';
import { decodeUploadFilename } from '../../../lib/decodeUploadFilename.js';



import { parseEffectedNodes } from '../core/effectLedger.js';

import { ARTIFACT_MAX_CHARS, saveUploadedScript, listTaskArtifacts, readTaskState, restoreTaskStateFromBackup, setTaskNextAction, updateTaskFacts, writeTaskArtifact } from './taskLedger.js';









import type { CanvasAction } from '../types.js';
import { createCanvasAgentConversation, deleteCanvasAgentConversation, getOwnedCanvasAgentConversation, listCanvasAgentConversations, listCanvasAgentMessages, verifiedRunApproval, setConversationCancelMarker, readConversationCitedNodes, readConversationEffected, readConversationStage, readConversationStageData, writeConversationStageData, readProposalRollbackContext, recordConversationEffected, recordConversationStage, renameCanvasAgentConversation, updateCanvasAgentProposalOutcome } from './conversationStore.js';
import { queryBillingSummary } from './llmUsageStore.js';

import { listRecentTraces, listTurnTraces, type AgentTraceRow } from './agentTraceStore.js';
import { activeTurnControllers } from './agentTurnStore.js';
import { appendAgentJobObservation, cancelAgentJobTurn, createAgentJob, getAgentJob, latestWatchingJob, pruneDeletedWatchTargets, listAgentJobs, reconcileAgentJob, setAgentJobWatchingNodeIds, setAgentJobSteps, transitionAgentJob } from './agentJobStore.js';
import { summarizeAgentTurns } from './agentTurnStore.js';
import { deleteAgentMemory, listAgentMemory, upsertAgentMemory } from './agentMemoryStore.js';






import { generatorAnchorRole } from './mediaInspector.js';


import { rollbackCanvasPlan } from '../core/rollbackPlan.js';
import { assertOwnedCanvas } from '../../../services/resourceAccess.js';
import { copyCanvasDocumentTo, getCanvas, patchCanvas, pruneCanvasSnapshots, readCanvasDocumentFile, saveCanvas, type CanvasPatchOp } from '../../../services/infiniteCanvasStore.js';

import { createAgentApiKey, listAgentApiKeys, revokeAgentApiKey } from './agentApiKeyStore.js';
import { extractPdfText, ScriptDocumentError } from './scriptDocumentText.js';
import { isTerminalAgentJob } from '../core/jobState.js';
import { readConversationProgress } from './taskProgress.js';

export function unchangedProposalVideos(
  snapshot: ReturnType<typeof readCanvasDocumentFile>,
  nodes: Record<string, unknown>[],
  edges: Record<string, unknown>[],
): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(snapshot?.nodes) || !Array.isArray(snapshot.connections)) return ids;
  const byId = new Map(snapshot.nodes.map(n => [n.id, n]));
  const incoming = (list: Record<string, unknown>[], id: string) =>
    list.filter(e => String(e.targetNodeId ?? e.target ?? e.to ?? '') === id);
  for (const node of nodes) {
    const id = String(node.id || '');
    const prior = byId.get(id);
    if (!id || node.type !== 'video' || prior?.type !== 'video' || node.locked || node.running ||
      node.url || node.videoUrl || ['done', 'running', 'queued', 'pending'].includes(String(node.runStatus)) ||
      (Array.isArray(node.generatedOutputs) && node.generatedOutputs.length)) continue;
    if (['prompt', 'inputs', 'reference_nodes'].every(k => isDeepStrictEqual(prior[k], node[k])) &&
      isDeepStrictEqual(incoming(snapshot.connections, id), incoming(edges, id))) ids.add(id);
  }
  return ids;
}

export function registerCanvasAgentAuxRoutes(
  app: Express,
  protectedRoute: RequestHandler[],
  db: InstanceType<typeof Database>,
): void {
    const snapshotRoot = path.join(path.dirname(String(db.name || '.')), 'data', 'canvas-snapshots');
    const safePathPart = (value: string) => String(value || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const uploadScript = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 8, fieldSize: 65536 } });
  const conversationHasActiveWorkflow = (userId: string, conversationId: string): boolean => {
    const stageRow = readConversationStage(db, userId, conversationId);
    const stageData = readConversationStageData(db, userId, conversationId);
    let taskSkill = '';
    try { taskSkill = String(readTaskState(conversationId)?.skill || '').trim(); } catch { /* ignore */ }
    return Boolean(
      isProductionPlaybook(stageRow.playbookId)
      || isProductionPlaybook(stageData.playbookId)
      || isProductionPlaybook(taskSkill)
      || (stageRow.stage !== null && stageRow.stage !== undefined)
      || Boolean(stageData.stage && stageData.stage !== ''),
    );
  };

async function extractDocxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const entry = zip.file('word/document.xml');
  if (!entry) throw new Error('DOCX 中找不到 word/document.xml，无法提取正文。');
  const xml = await entry.async('string');
  const text = xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw new Error('DOCX 解析结果为空，请检查文档内容。');
  return text;
}

function traceNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

function summarizeAgentTraceRows(rows: AgentTraceRow[]) {
  const inputTokens = rows.reduce((sum, row) => sum + traceNumber(row.input_tokens), 0);
  const cacheCreationTokens = rows.reduce((sum, row) => sum + traceNumber(row.cache_creation_tokens), 0);
  const cacheReadTokens = rows.reduce((sum, row) => sum + traceNumber(row.cache_read_tokens), 0);
  const outputTokens = rows.reduce((sum, row) => sum + traceNumber(row.output_tokens), 0);
  const cacheDenominator = inputTokens + cacheCreationTokens + cacheReadTokens;
  return {
    totalDurationMs: rows.reduce((sum, row) => sum + traceNumber(row.duration_ms), 0),
    llmCount: rows.filter((row) => row.kind === 'llm').length,
    toolCount: rows.filter((row) => row.kind === 'tool').length,
    inputTokens,
    cacheCreationTokens,
    cacheReadTokens,
    outputTokens,
    cacheHitRate: cacheDenominator ? Math.round((cacheReadTokens / cacheDenominator) * 10000) / 10000 : 0,
  };
}

function summarizeAgentTraceTurns(rows: AgentTraceRow[]) {
  const groups = new Map<string, AgentTraceRow[]>();
  rows.forEach((row) => {
    const turnId = String(row.turn_id || '');
    const list = groups.get(turnId);
    if (list) list.push(row);
    else groups.set(turnId, [row]);
  });
  return [...groups.entries()].map(([turnId, turnRows]) => {
    const ordered = turnRows.slice().sort((a, b) => a.seq - b.seq);
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    return {
      turnId,
      canvasId: String(first?.canvas_id || ''),
      conversationId: String(first?.conversation_id || ''),
      startedAt: Math.min(...ordered.map((row) => traceNumber(row.created_at))),
      updatedAt: Math.max(...ordered.map((row) => traceNumber(row.created_at))),
      traceCount: ordered.length,
      name: ordered.find((row) => row.kind === 'llm')?.name || '',
      ...summarizeAgentTraceRows(ordered),
    };
  });
}

      app.post('/api/canvas-agent/upload-script', ...protectedRoute, uploadScript.single('file'), async (req, res) => {
        try {
          const file = req.file;
          if (!file) return res.status(400).json({ error: '请选择要上传的脚本文档。' });
          const canvasId = String((req.body as { canvasId?: unknown }).canvasId || '').trim();
          if (!canvasId) return res.status(400).json({ error: '缺少 canvasId。' });
          try { assertOwnedCanvas(canvasId, { db, userId: req.authUser?.id || '' }); }
          catch { return res.status(403).json({ error: '画布不存在或无权访问' }); }
          const originalName = decodeUploadFilename(file.originalname);
          const ext = (originalName.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
          if (!['txt', 'md', 'docx', 'pdf'].includes(ext)) {
            return res.status(400).json({ error: '只支持 .txt、.md、.docx、.pdf 脚本文档。' });
          }
          let text = '';
          let pages: number | undefined;
          if (ext === 'pdf') {
            const parsed = await extractPdfText(file.buffer);
            text = parsed.text;
            pages = parsed.pages;
          } else if (ext === 'docx') {
            text = await extractDocxText(file.buffer);
          } else {
            text = file.buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
          }
          if (!text) return res.status(400).json({ error: '文件解析结果为空，请检查文档内容。' });
          if (text.length > ARTIFACT_MAX_CHARS) {
            return res.status(400).json({ error: `脚本文档超过 ${ARTIFACT_MAX_CHARS} 字上限，请拆分后上传。` });
          }
          const longScript = text.length > 15_000;
          const doc = getCanvas(canvasId, true, { userId: req.authUser?.id || '' });
          const nodes = Array.isArray(doc.nodes) ? doc.nodes as Array<Record<string, unknown>> : [];
          const connections = Array.isArray(doc.connections) ? doc.connections as Array<Record<string, unknown>> : [];
          const title = originalName.trim().slice(0, 80) || '脚本文档';
          const id = `prompt_${Math.random().toString(16).slice(2, 15)}_${Date.now()}`;
          const workspaceDocPath = saveUploadedScript(canvasId, id, text);
          const node: Record<string, unknown> = {
            id,
            type: 'prompt',
            title,
            text,
            prompt: text,
            html: '',
            messages: [],
            scriptMeta: {
              workspaceDocPath,
              projectedFromWorkspace: true,
              fileName: originalName,
              chars: text.length,
              lineCount: text.split(/\r?\n/).length,
              ...(pages ? { pages } : {}),
              ...(longScript ? { longScript: true } : {}),
            },
          };
          const position = resolveLanePosition(node, nodes, connections);
          node.x = position.x;
          node.y = position.y;
          patchCanvas(canvasId, [{ op: 'upsert_node', node }], {
            userId: req.authUser?.id || '',
            isAdmin: req.authUser?.role === 'admin',
          });
          return res.json({
            nodeId: node.id,
            title,
            fileName: originalName,
            chars: text.length,
            lineCount: text.split(/\r?\n/).length,
            ...(pages ? { pages } : {}),
            longScript,
            preview: text.slice(0, 300),
            node,
          });
        } catch (error) {
          if (error instanceof ScriptDocumentError) {
            return res.status(400).json({ error: error.message, code: error.code });
          }
          return res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
        }
      });
      // 旧模型请求已中断，已提交媒体则仍可接管轮询。不能把两类作业一并判失败。
      const orphans = db.prepare("SELECT id, user_id FROM canvas_agent_jobs WHERE status IN ('running','executing')").all() as Array<{ id: string; user_id: string }>;
      for (const row of orphans) {
        const job = getAgentJob(db, row.user_id, row.id);
        if (job) reconcileAgentJob(db, job, true);
      }
      // 画布文档在服务端（线上是阿里云那台），快照就存在同一块盘上。
      // 回滚一份提案：只还原它碰过的节点/连线，别的编辑不动。
      // dryRun 先给差异，确认后才写盘。
      app.post('/api/canvas-agent/proposals/:id/rollback', ...protectedRoute, (req, res) => {
        const proposalId = String(req.params.id || '').trim();
        const context = readProposalRollbackContext(db, req.authUser?.id || '', proposalId);
        if (!context) return res.status(404).json({ error: '提案不存在' });
        try { assertOwnedCanvas(context.canvasId); }
        catch { return res.status(404).json({ error: '画布不存在' }); }
        const target = path.join(
          snapshotRoot,
          safePathPart(context.canvasId),
          `${safePathPart(proposalId)}.json`,
        );
        const snapshot = readCanvasDocumentFile(target);
        if (!snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.connections)) {
          return res.status(409).json({ error: '这次应用没有快照，不能回滚' });
        }
        let current;
        try {
          current = getCanvas(context.canvasId, true, {
            userId: req.authUser?.id || '',
            isAdmin: req.authUser?.role === 'admin',
          });
        } catch {
          return res.status(404).json({ error: '画布不存在' });
        }
        let plan: ReturnType<typeof rollbackCanvasPlan>;
        try {
          plan = rollbackCanvasPlan({
            before: {
              nodes: snapshot.nodes as Array<Record<string, unknown> & { id: string }>,
              connections: snapshot.connections as Array<{ id: string; from: string; to: string }>,
            },
            current: {
              nodes: (Array.isArray(current.nodes) ? current.nodes : []) as Array<Record<string, unknown> & { id: string }>,
              connections: (Array.isArray(current.connections) ? current.connections : []) as Array<{ id: string; from: string; to: string }>,
            },
            actions: context.actions,
            createdNodeIds: context.effectedNodeIds,
          });
        } catch (error) {
          return res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
        }
        if (req.body?.dryRun) return res.json({ dryRun: true, summary: plan.summary });
        try {
          saveCanvas(context.canvasId, {
            nodes: plan.nodes,
            connections: plan.connections,
            base_updated_at: Number(current.updated_at) || undefined,
            intentional_delete: true,
            allow_empty_nodes: true,
          }, {
            userId: req.authUser?.id || '',
            isAdmin: req.authUser?.role === 'admin',
          });
        } catch (error) {
          return res.status(409).json({
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return res.json({ ok: true, summary: plan.summary });
      });
      app.get('/api/canvas-agent/conversations', ...protectedRoute, (req, res) => {
        const canvasId = String(req.query.canvasId || req.query.canvas_id || '').trim().slice(0, 120);
        if (!canvasId) return res.status(400).json({ error: '缺少 canvas_id' });
        return res.json({
          conversations: listCanvasAgentConversations(db, req.authUser?.id || '', canvasId),
        });
      });
      app.get('/api/canvas-agent/billing/summary', ...protectedRoute, (req, res) => {
        const range = String(req.query.range || '').trim();
        const startDate = String(req.query.startDate || '').trim();
        const endDate = String(req.query.endDate || '').trim();
        const parseLocalDay = (value: string, endExclusive: boolean): number | null => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
          const date = new Date(`${value}T00:00:00`);
          if (Number.isNaN(date.getTime())) return null;
          if (endExclusive) date.setDate(date.getDate() + 1);
          return date.getTime();
        };
        const now = new Date();
        const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
        const defaultStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29).getTime();
        const startAt = range === 'all'
          ? 0
          : (startDate ? parseLocalDay(startDate, false) : defaultStart);
        const endAt = range === 'all'
          ? tomorrow
          : (endDate ? parseLocalDay(endDate, true) : tomorrow);
        if (startAt == null || endAt == null) {
          return res.status(400).json({ error: '日期格式必须是 YYYY-MM-DD' });
        }
        return res.json(queryBillingSummary(db, req.authUser?.id || '', startAt, endAt));
      });
      app.get('/api/canvas-agent/conversations/:conversationId/artifacts', ...protectedRoute, (req, res) => {
        const conversationId = String(req.params.conversationId || '').trim();
        if (!/^[a-zA-Z0-9_-]{6,80}$/.test(conversationId) || conversationId.includes('..')) {
          return res.status(400).json({ ok: false, error: '会话 id 不合法' });
        }
        const conversation = getOwnedCanvasAgentConversation(db, req.authUser?.id || '', conversationId);
        if (!conversation) return res.status(404).json({ ok: false, error: 'Agent 会话不存在' });
        try {
          return res.json({ ok: true, files: listTaskArtifacts(conversation.id, conversation.canvas_id) });
        } catch (error) {
          return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      });
      app.post('/api/canvas-agent/conversations', ...protectedRoute, (req, res) => {
        const canvasId = String(req.body?.canvasId || req.body?.canvas_id || '').trim().slice(0, 120);
        if (!canvasId) return res.status(400).json({ error: '缺少 canvas_id' });
        const conversation = createCanvasAgentConversation(
          db,
          req.authUser?.id || '',
          canvasId,
          String(req.body?.title || '探索创作方向'),
        );
        return res.json({ conversation });
      });
      app.patch('/api/canvas-agent/proposals/:id', ...protectedRoute, (req, res) => {
        const proposalId = String(req.params.id || '').trim();
        const status = String(req.body?.status || '').trim();
        if (!proposalId || !status) return res.status(400).json({ error: '缺少提案状态' });
        const rawError = req.body?.error;
        const rawSkipped = req.body?.partialSkipped;
        const rawDropped = req.body?.droppedConnects;
        const rawReason = req.body?.reason;
        const updated = updateCanvasAgentProposalOutcome(
          db,
          req.authUser?.id || '',
          proposalId,
          {
            status,
            ...(status === 'pending' && Array.isArray(req.body?.manualNodeIds)
              ? { manualNodeIds: req.body.manualNodeIds.filter((id: unknown) => typeof id === 'string') } : {}),
            ...(status === 'applied' && req.body?.idMap && typeof req.body.idMap === 'object' && !Array.isArray(req.body.idMap)
              ? { idMap: req.body.idMap as Record<string, string> } : {}),
            error: typeof rawError === 'string' && rawError ? rawError : null,
            partialSkipped: typeof rawSkipped === 'number' && Number.isFinite(rawSkipped) ? rawSkipped : null,
            droppedConnects: typeof rawDropped === 'number' && Number.isFinite(rawDropped) && rawDropped > 0
              ? Math.floor(rawDropped)
              : null,
            reason: typeof rawReason === 'string' && rawReason ? rawReason : null,
          },
        );
        const playbookId = String(req.body?.playbookId || '').trim();
        const stage = req.body?.stage;
        // 落板前先拍一张画布快照：回滚只认这一份。
        if (status === 'applying' && updated > 0) {
          try {
            const rollbackContext = readProposalRollbackContext(db, req.authUser?.id || '', proposalId);
            if (rollbackContext) {
              assertOwnedCanvas(rollbackContext.canvasId);
              const target = path.join(
                snapshotRoot,
                safePathPart(rollbackContext.canvasId),
                `${safePathPart(proposalId)}.json`,
              );
              copyCanvasDocumentTo(rollbackContext.canvasId, target);
              // 每画布只留最近 30 份，别让快照把数据盘吃满。
              pruneCanvasSnapshots(path.dirname(target), 30);
            }
          } catch {
            /* 快照失败不阻断落板 */
          }
        }
        if (
          status === 'applied'
          && updated > 0
          && agentPlaybooks.some((item) => item.id === playbookId)
          && typeof stage === 'number'
          && Number.isInteger(stage)
          && stage >= 0
          && stage <= 4
        ) {
          recordConversationStage(db, req.authUser?.id || '', proposalId, playbookId, stage);
        }
        if (updated > 0 && (status === 'applied' || status === 'partial' || status === 'exec_failed')) {
          const landedEffected = parseEffectedNodes(req.body?.effectedNodes).slice(0, 40);
          recordConversationEffected(
            db,
            req.authUser?.id || '',
            proposalId,
            landedEffected,
            String(req.body?.changelog || '').slice(0, 2000),
          );
          // 提案落板时，actions 就是计划；顺手写进账本，下一轮不用靠 thinking 回忆。
          const row = db.prepare(
            `SELECT m.conversation_id AS conversation_id, m.metadata_json AS metadata_json
             FROM canvas_agent_messages m
             WHERE m.user_id = ? AND json_extract(m.metadata_json, '$.proposal.id') = ?
             LIMIT 1`,
          ).get(req.authUser?.id || '', proposalId) as { conversation_id?: string; metadata_json?: string } | undefined;
          const cid = String(row?.conversation_id || '');
          const landedTask = cid ? (() => { try { return readTaskState(cid); } catch { return null; } })() : null;
          const landedConversation = cid
            ? getOwnedCanvasAgentConversation(db, req.authUser?.id || '', cid)
            : null;
          const landedCanvasId = landedTask?.canvasId || landedConversation?.canvas_id || '';
          if (cid && isProductionPlaybook(landedTask?.skill)) {
            const landedIsCombat = isCombatPlaybookId(landedTask?.skill);
            // 提案可能很晚才结算。只延续本会话上次写入的锚点版本，不覆盖其他会话的登记。
            let expectedAnchorVersion = landedTask?.artifacts?.anchors?.version ?? 0;
            const writeAnchors = (content: string) => {
              const result = writeTaskArtifact(cid, 'anchors', content, false, {
                canvasId: landedCanvasId, expectedVersion: expectedAnchorVersion,
              });
              if (result.ok === false) console.warn('[canvas-agent] 跳过过期提案锚点写回', result.error);
              else expectedAnchorVersion = result.version;
            };
            const landedNodes = new Map<string, Record<string, unknown>>();
            try {
              const doc = getCanvas(landedCanvasId, true, { userId: req.authUser?.id || '' });
              for (const node of doc.nodes as Record<string, unknown>[]) {
                if (node.id && ['generator', 'image'].includes(String(node.type || node.nodeType))) {
                  landedNodes.set(String(node.id), node);
                }
              }
            } catch { /* 读不到真实画布时跳过锚点登记，保留提案结算。 */ }
            const anchorFactPatch: Record<string, unknown> = {};
            const anchorLines: string[] = [];
            const assignedAnchorIds = new Set<string>();
            for (const item of landedEffected) {
              if (item.nodeType !== 'generator' && item.nodeType !== 'image') continue;
              const node = landedNodes.get(item.id);
              if (!node) continue;
              const role = generatorAnchorRole(node, String(item.label || ''), landedTask?.facts || {}, landedIsCombat);
              if (!role || assignedAnchorIds.has(item.id)) continue;
              assignedAnchorIds.add(item.id);
              if (role === 'opponent' && landedIsCombat) {
                anchorFactPatch.opponent_anchor = `three-view:${item.id}`;
                anchorFactPatch.opponent_quality = 'good';
                anchorLines.push(`- 对手锚点 节点：${item.id}`);
              } else if (role === 'scene') {
                anchorFactPatch.scene_anchor = `three-view:${item.id}`;
                anchorFactPatch.scene_quality = 'good';
                anchorLines.push(`- 场景锚点 节点：${item.id}`);
              } else {
                anchorFactPatch.character_anchor = `three-view:${item.id}`;
                anchorFactPatch.character_quality = 'good';
                anchorLines.push(`- ${landedIsCombat ? '主角锚点' : '角色锚点'} 节点：${item.id}`);
              }
            }
            if (Object.keys(anchorFactPatch).length) {
              updateTaskFacts(cid, anchorFactPatch);
              writeConversationStageData(db, req.authUser?.id || '', cid, { facts: anchorFactPatch });
              if (anchorLines.length >= (landedIsCombat ? 3 : 2)) {
                writeAnchors(['# 锚点登记（画布已落板）', ...anchorLines].join('\n'));
              }
            }
            const landedIdMap = (req.body?.idMap && typeof req.body.idMap === 'object' && !Array.isArray(req.body.idMap))
              ? req.body.idMap as Record<string, string>
              : {};
            if (Object.keys(landedIdMap).length) {
              const state = readTaskState(cid);
              if (state) {
                const patch: Record<string, unknown> = {};
                const anchorFactKeys = landedIsCombat
                  ? (['character_anchor', 'opponent_anchor', 'scene_anchor'] as const)
                  : (['character_anchor', 'scene_anchor'] as const);
                for (const key of anchorFactKeys) {
                  const oldId = String(state.facts?.[key] || '').split(':').pop() || '';
                  const realId = landedIdMap[oldId];
                  if (landedNodes.has(realId)) patch[key] = `three-view:${realId}`;
                }
                const history = Array.isArray(state.facts?.anchor_history) ? state.facts.anchor_history as Array<Record<string, unknown>> : [];
                if (history.length) {
                  patch.anchor_history = history.map((item) => {
                    const oldTo = String(item.to || '').split(':').pop() || '';
                    return landedNodes.has(landedIdMap[oldTo]) ? { ...item, to: `three-view:${landedIdMap[oldTo]}` } : item;
                  });
                }
                if (Object.keys(patch).length) {
                  updateTaskFacts(cid, patch);
                  writeConversationStageData(db, req.authUser?.id || '', cid, { facts: patch });
                  const merged = { ...(state.facts || {}), ...patch };
                  const anchorIds = (landedIsCombat
                    ? [merged.character_anchor, merged.opponent_anchor, merged.scene_anchor]
                    : [merged.character_anchor, merged.scene_anchor]
                  ).map((value) => String(value || '').split(':').pop() || '').filter(Boolean);
                  const labels = landedIsCombat ? ['主角锚点', '对手锚点', '场景锚点'] : ['角色锚点', '场景锚点'];
                  if (anchorIds.length) {
                    writeAnchors(['# 锚点登记（真实节点映射）', ...anchorIds.map((id, i) => `- ${labels[i] || '锚点'} 节点：${id}`)].join('\n'));
                  }
                }
              }
            }
            // 上游锚点 v2 落板后：尚未运行的下游 video 自动切到真实 v2 引用与连线。
            {
              const landedIdMap = (req.body?.idMap && typeof req.body.idMap === 'object' && !Array.isArray(req.body.idMap))
                ? req.body.idMap as Record<string, string>
                : {};
              const pairs = new Map<string, string>();
              for (const [oldId, newId] of Object.entries(landedIdMap)) {
                if (oldId && newId) pairs.set(oldId, newId);
              }
              const state = readTaskState(cid);
              const history = Array.isArray(state?.facts?.anchor_history) ? state.facts.anchor_history as Array<Record<string, unknown>> : [];
              for (const item of history) {
                const from = String(item.from || '').split(':').pop() || '';
                const to = String(item.to || '').split(':').pop() || '';
                if (from && to) pairs.set(from, to);
              }
              if (pairs.size) {
                const conv = db.prepare('SELECT canvas_id FROM canvas_agent_conversations WHERE id = ? AND user_id = ?')
                  .get(cid, req.authUser?.id || '') as { canvas_id?: string } | undefined;
                if (conv?.canvas_id) {
                  const doc = getCanvas(conv.canvas_id, true, { userId: req.authUser?.id || '' });
                  const nodes = (Array.isArray(doc.nodes) ? doc.nodes : []) as Array<Record<string, unknown>>;
                  const edges = (Array.isArray(doc.connections) ? doc.connections : []) as Array<Record<string, unknown>>;
                  // 换绑是延迟写回。提示词、引用列表和入边必须仍与应用前一致，整组一起更新或跳过。
                  const before = readCanvasDocumentFile(path.join(
                    snapshotRoot, safePathPart(conv.canvas_id), `${safePathPart(proposalId)}.json`,
                  ));
                  const targets = unchangedProposalVideos(before, nodes, edges);
                  let changed = false;
                  const nextNodes = nodes.map((node) => {
                    if (!targets.has(String(node.id))) return node;
                    let prompt = String(node.prompt || '');
                    const inputs = Array.isArray(node.inputs) ? [...node.inputs] : [];
                    const refs = Array.isArray(node.reference_nodes) ? [...node.reference_nodes] : [];
                    const beforeInputs = JSON.stringify(inputs);
                    const beforeRefs = JSON.stringify(refs);
                    for (const [oldId, newId] of pairs) {
                      prompt = prompt.split(`{{${oldId}}}`).join(`{{${newId}}}`);
                      for (let i = 0; i < inputs.length; i += 1) {
                        if (String(inputs[i]) === oldId) inputs[i] = newId;
                      }
                      for (let i = 0; i < refs.length; i += 1) {
                        if (String(refs[i]) === oldId) refs[i] = newId;
                      }
                    }
                    const videoId = String(node.id || '');
                    changed = changed || prompt !== String(node.prompt || '')
                      || JSON.stringify(inputs) !== beforeInputs
                      || JSON.stringify(refs) !== beforeRefs;
                    return {
                      ...node,
                      prompt,
                      ...(inputs.length ? { inputs } : {}),
                      ...(refs.length ? { reference_nodes: refs } : {}),
                      ...(videoId ? { id: videoId } : {}),
                    };
                  });
                  const nextEdges = edges.map((edge) => {
                    const target = String(edge.targetNodeId ?? edge.target ?? edge.to ?? '');
                    if (!targets.has(target)) return edge;
                    const currentSource = String(edge.sourceNodeId ?? edge.source ?? edge.from ?? '');
                    const newSource = pairs.get(currentSource);
                    if (!newSource) return edge;
                    changed = true;
                    return {
                      ...edge,
                      ...(('sourceNodeId' in edge) ? { sourceNodeId: newSource } : {}),
                      ...(('source' in edge) ? { source: newSource } : {}),
                      ...(('from' in edge) ? { from: newSource } : {}),
                    };
                  });
                  if (changed) {
                    const nodeOps: CanvasPatchOp[] = [];
                    for (const next of nextNodes) {
                      const before = nodes.find((node) => String(node.id || '') === String(next.id || ''));
                      if (!before) {
                        nodeOps.push({ op: 'upsert_node', node: next });
                        continue;
                      }
                      const patch: Record<string, unknown> = {};
                      for (const key of ['prompt', 'inputs', 'reference_nodes']) {
                        if (JSON.stringify(before[key]) !== JSON.stringify(next[key])) patch[key] = next[key];
                      }
                      if (Object.keys(patch).length) {
                        nodeOps.push({ op: 'patch_node', nodeId: String(next.id || ''), patch });
                      }
                    }
                    if (JSON.stringify(edges) !== JSON.stringify(nextEdges)) {
                      nodeOps.push({ op: 'replace_edges', edges: nextEdges });
                    }
                    if (nodeOps.length) {
                      patchCanvas(conv.canvas_id, nodeOps, {
                        userId: req.authUser?.id || '',
                        isAdmin: req.authUser?.role === 'admin',
                      });
                    }
                  }
                }
              }
            }
            let actions: CanvasAction[] = [];
            try {
              actions = (JSON.parse(String(row?.metadata_json || '{}')) as { proposal?: { actions?: CanvasAction[] } }).proposal?.actions || [];
            } catch {
              actions = [];
            }
            if (actions.length) {
              const summary = actions.slice(0, 20).map((action) => ({
                type: action.type,
                ...(action.type === 'create_node' ? { nodeType: action.nodeType, tempId: action.tempId } : {}),
                ...(action.type === 'execute_node_skill' ? { nodeId: action.nodeId } : {}),
              }));
              const nodeIds = actions.flatMap((action) => {
                if (action.type === 'create_node' && action.tempId) return [action.tempId];
                if (action.type === 'execute_node_skill' && action.nodeId) return [action.nodeId];
                return [];
              });
              setTaskNextAction(cid, { actions: summary }, nodeIds);
            }
          }
        }
        return res.json({ updated });
      });
      app.get('/api/canvas-agent/conversations/:id/pending-wakeup', ...protectedRoute, (req, res) => {
        const userId = req.authUser?.id || '';
        const conversation = getOwnedCanvasAgentConversation(db, userId, req.params.id);
        if (!conversation) return res.status(404).json({ error: 'Agent 会话不存在' });
        const hasActiveWorkflow = conversationHasActiveWorkflow(userId, conversation.id);
        const job = latestWatchingJob(db, userId, conversation.id);
        if (!job) return res.json({ needsWakeup: false, hasActiveWorkflow });
        const reviewed = db.prepare(
          `SELECT 1 AS ok FROM canvas_agent_turns t JOIN canvas_agent_jobs j ON j.id = t.job_id
           WHERE t.user_id = ? AND t.conversation_id = ? AND t.started_at >= ? AND t.status = 'ok'
             AND json_extract(j.request_json, '$.reviewOf') = ?
           LIMIT 1`,
        ).get(userId, conversation.id, job.watching_started_at || job.updated_at, job.id);
        if (reviewed) return res.json({ needsWakeup: false, hasActiveWorkflow });
        let doc: { nodes?: unknown };
        try {
          doc = getCanvas(conversation.canvas_id, true, { userId });
        } catch {
          return res.json({ needsWakeup: false, hasActiveWorkflow });
        }
        const nodes = Array.isArray(doc.nodes) ? doc.nodes as Array<Record<string, unknown>> : [];
        const completedIds: string[] = [];
        const failedIds: string[] = [];
        const pendingIds: string[] = [];
        const watchingNodeIds = pruneDeletedWatchTargets(db, job, nodes);
        if (!watchingNodeIds.length) return res.json({ needsWakeup: false, hasActiveWorkflow });
        for (const nodeId of watchingNodeIds) {
          const node = nodes.find((item) => String(item.id || '') === nodeId);
          if (!node || node.running || /^(running|queued|pending)$/i.test(String(node.runStatus || ''))) {
            pendingIds.push(nodeId);
            continue;
          }
          const url = ['url', 'imageUrl', 'videoUrl', 'audioUrl', 'resultUrl', 'mediaUrl']
            .map((key) => String(node[key] || '').trim())
            .find(Boolean)
            || (Array.isArray(node.generatedOutputs) ? String(node.generatedOutputs[0] || '').trim() : '');
          if (/failed|error/i.test(String(node.runStatus || '')) || String(node.agentLastError || '').trim()) failedIds.push(nodeId);
          else if (url) completedIds.push(nodeId);
          else pendingIds.push(nodeId);
        }
        if ((!completedIds.length && !failedIds.length) || pendingIds.length) {
          return res.json({ needsWakeup: false, hasActiveWorkflow, watchingNodeIds });
        }
        const labelOf = (nodeId: string) => String(nodes.find((item) => String(item.id || '') === nodeId)?.title || nodeId);
        const summary = [
          ...completedIds.map((nodeId) => `已生成：${labelOf(nodeId)}（${nodeId}）`),
          ...failedIds.map((nodeId) => `生成失败：${labelOf(nodeId)}（${nodeId}）`),
        ].join('；');
        return res.json({ needsWakeup: true, completedIds, failedIds, summary, hasActiveWorkflow });
      });
      app.get('/api/canvas-agent/conversations/:id/messages', ...protectedRoute, (req, res) => {
        const userId = req.authUser?.id || '';
        const conversation = getOwnedCanvasAgentConversation(db, userId, req.params.id);
        if (!conversation) return res.status(404).json({ error: 'Agent 会话不存在' });
        const messages = listCanvasAgentMessages(db, userId, conversation.id);
        return res.json({
          conversation, messages,
          verifiedApproval: verifiedRunApproval(db, userId, conversation, messages),
          taskProgress: readConversationProgress(db, userId, conversation, false),
          citedNodes: readConversationCitedNodes(db, userId, conversation.id),
          effectedNodes: readConversationEffected(db, userId, conversation.id),
          hasActiveWorkflow: conversationHasActiveWorkflow(userId, conversation.id),
          anchorHistory: (() => {
            const stage = readConversationStageData(db, userId, conversation.id);
            return Array.isArray(stage.facts.anchor_history) ? stage.facts.anchor_history : [];
          })(),
        });
      });
      app.post('/api/canvas-agent/conversations/:id/task/restore', ...protectedRoute, (req, res) => {
        const conversation = getOwnedCanvasAgentConversation(db, req.authUser?.id || '', req.params.id);
        if (!conversation) return res.status(404).json({ error: 'Agent 会话不存在' });
        try {
          return res.json({ task: restoreTaskStateFromBackup(conversation.id) });
        } catch (error) {
          return res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
        }
      });
      app.patch('/api/canvas-agent/conversations/:id', ...protectedRoute, (req, res) => {
        const conversation = renameCanvasAgentConversation(
          db,
          req.authUser?.id || '',
          req.params.id,
          String(req.body?.title || ''),
        );
        if (!conversation) return res.status(404).json({ error: 'Agent 会话不存在' });
        return res.json({ conversation });
      });
      app.delete('/api/canvas-agent/conversations/:id', ...protectedRoute, (req, res) => {
        const deleted = deleteCanvasAgentConversation(
          db,
          req.authUser?.id || '',
          req.params.id,
        );
        if (!deleted) return res.status(404).json({ error: 'Agent 会话不存在' });
        return res.json({ ok: true });
      });
      // 取消要由用户显式发起。不能拿连接断开代替：刷新、断网、切标签页都会断连接。
      app.post('/api/canvas-agent/conversations/:id/cancel', ...protectedRoute, (req, res) => {
        const userId = req.authUser?.id || '';
        const jobId = String(req.body?.jobId || '').trim();
        const turnId = String(req.body?.turnId || '').trim();
        if (!jobId || !turnId) return res.status(400).json({ error: '缺少 jobId 或 turnId' });
        const marker = db.transaction(() => {
          if (!cancelAgentJobTurn(db, userId, req.params.id, jobId, turnId)) return null;
          return setConversationCancelMarker(db, userId, req.params.id);
        })();
        if (!marker) return res.status(409).json({ error: '目标轮次已结束或已切换' });
        activeTurnControllers.get(turnId)?.abort();
        return res.json({ ok: true, marker, cancelledJobs: 1 });
      });
      // 外部入口（脚本、将来的 MCP）：先建作业再喂消息，聊天接口也可以直接建。
      app.post('/api/canvas-agent/jobs', ...protectedRoute, (req, res) => {
        const conversationId = String(req.body?.conversationId || '').trim();
        if (!conversationId) return res.status(400).json({ error: '缺少 conversationId' });
        const conversation = getOwnedCanvasAgentConversation(
          db,
          req.authUser?.id || '',
          conversationId,
        );
        if (!conversation) return res.status(404).json({ error: 'Agent 会话不存在' });
        const job = createAgentJob(db, {
          userId: req.authUser?.id || '',
          canvasId: conversation.canvas_id,
          conversationId: conversation.id,
          request: {
            message: String(req.body?.message || '').slice(0, 500),
            source: String(req.body?.source || 'api'),
          },
        });
        transitionAgentJob(db, req.authUser?.id || '', job.id, 'start');
        return res.json({ job: getAgentJob(db, req.authUser?.id || '', job.id) || job });
      });
      app.get('/api/canvas-agent/jobs', ...protectedRoute, (req, res) => {
        const conversationId = String(req.query.conversation_id || '').trim();
        const activeOnly = String(req.query.active || '') === '1';
        return res.json({
          jobs: listAgentJobs(db, req.authUser?.id || '', {
            conversationId: conversationId || undefined,
            activeOnly,
          }).map(job => reconcileAgentJob(db, job)).filter(job => !activeOnly || !isTerminalAgentJob(job.status)),
        });
      });
      app.get('/api/canvas-agent/jobs/:id', ...protectedRoute, (req, res) => {
        const job = getAgentJob(db, req.authUser?.id || '', String(req.params.id || ''));
        if (!job) return res.status(404).json({ error: 'Agent 作业不存在' });
        return res.json({ job: reconcileAgentJob(db, job) });
      });
      // 复用作业事件接口，执行失败与成功分别结算。
      app.post('/api/canvas-agent/jobs/:id/events', ...protectedRoute, (req, res) => {
        const event = String(req.body?.event || '').trim();
        if (event !== 'execute' && event !== 'finish' && event !== 'fail' && event !== 'cancel') {
          return res.status(400).json({ error: '不支持的事件' });
        }
        const rawResult = req.body?.result;
        const current = getAgentJob(db, req.authUser?.id || '', req.params.id);
        if (event === 'cancel' && current?.status === 'running') {
          return res.status(409).json({ error: '请提供对应的 jobId 和 turnId 停止当前轮次。' });
        }
        if (rawResult?.answered || rawResult?.answeredMessageId
          || (current?.status === 'waiting_approval' && current.result.asks && event !== 'cancel'
            && !(event === 'finish' && rawResult?.superseded === true)
            && !(current.result.proposalId && rawResult?.proposalId === current.result.proposalId))) {
          return res.status(409).json({ error: '请通过原卡片提交回答' });
        }
        const job = transitionAgentJob(
          db,
          req.authUser?.id || '',
          String(req.params.id || ''),
          event,
          {
            ...(typeof req.body?.step === 'number' ? { step: req.body.step } : {}),
            ...(rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)
              ? { result: rawResult as Record<string, unknown> }
              : {}),
            ...(typeof req.body?.error === 'string' ? { error: req.body.error } : {}),
          },
        );
        if (!job) return res.status(409).json({ error: '作业状态不允许这个事件' });
        if (typeof req.body?.stepTotal === 'number' && Number.isFinite(req.body.stepTotal)) {
          setAgentJobSteps(db, req.authUser?.id || '', job.id, req.body.stepTotal);
        }
        if (event === 'execute' && rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)) {
          const runNodeIds = Array.isArray((rawResult as Record<string, unknown>).runNodeIds)
            ? ((rawResult as Record<string, unknown>).runNodeIds as unknown[])
            : [];
          if (runNodeIds.length) setAgentJobWatchingNodeIds(db, req.authUser?.id || '', job.id, runNodeIds);
        }
        return res.json({ job: getAgentJob(db, req.authUser?.id || '', job.id) || job });
      });
      // 继续下一步：同一份作业回到 running，再规划一步。
      app.post('/api/canvas-agent/jobs/:id/continue', ...protectedRoute, (req, res) => {
        const job = transitionAgentJob(db, req.authUser?.id || '', String(req.params.id || ''), 'continue');
        if (!job) return res.status(409).json({ error: '作业状态不允许继续' });
        return res.json({ job });
      });
      // 一步跑完的观察。当前一步一批，C（逐节点执行 + 续跑）接在这里。
      app.post('/api/canvas-agent/jobs/:id/observations', ...protectedRoute, (req, res) => {
        const outcome = String(req.body?.outcome || '').trim();
        if (outcome !== 'applied' && outcome !== 'failed' && outcome !== 'discarded') {
          return res.status(400).json({ error: '不支持的观察结果' });
        }
        const job = appendAgentJobObservation(
          db,
          req.authUser?.id || '',
          String(req.params.id || ''),
          {
            at: Date.now(),
            proposalId: String(req.body?.proposalId || ''),
            nodeId: String(req.body?.nodeId || ''),
            outcome,
            effected: Math.max(0, Math.floor(Number(req.body?.effected) || 0)),
            ...(typeof req.body?.error === 'string' && req.body.error ? { error: req.body.error } : {}),
          },
        );
        if (!job) return res.status(404).json({ error: 'Agent 作业不存在' });
        return res.json({ job });
      });
      // 作业的事件流：关页重连、多端同步都读它。终端态自动收尾。
      app.get('/api/canvas-agent/jobs/:id/stream', ...protectedRoute, (req, res) => {
        const userId = req.authUser?.id || '';
        const jobId = String(req.params.id || '');
        if (!getAgentJob(db, userId, jobId)) return res.status(404).json({ error: 'Agent 作业不存在' });
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        let last = '';
        let closed = false;
        let timer: ReturnType<typeof setInterval> | null = null;
        const finish = () => {
          if (closed) return;
          closed = true;
          if (timer) clearInterval(timer);
          if (!res.writableEnded) res.end();
        };
        const tick = () => {
          const stored = getAgentJob(db, userId, jobId);
          if (!stored) {
            res.write(`data: ${JSON.stringify({ type: 'error', error: '作业不存在' })}\n\n`);
            finish();
            return;
          }
          // 读者在线不代表执行者仍在，观察连接不能替孤儿作业续心跳。
          const job = reconcileAgentJob(db, stored);
          const payload = JSON.stringify({ type: 'job', job });
          if (payload !== last) {
            last = payload;
            res.write(`data: ${payload}\n\n`);
          }
          if (isTerminalAgentJob(job.status)) finish();
        };
        timer = setInterval(tick, 1000);
        req.on('close', finish);
        tick();
      });
      // 项目记忆：跨会话的角色/风格/偏好。先存最近的事实，不做语义检索。
      app.get('/api/canvas-agent/memory', ...protectedRoute, (req, res) => {
        const userId = req.authUser?.id || '';
        const scope = String(req.query.scope || '').trim();
        const canvasId = String(req.query.canvas_id || req.query.canvasId || '').trim().slice(0, 120);
        const includeGlobal = req.query.include_global === '1'
          || req.query.include_global === 'true'
          || req.query.includeGlobal === '1'
          || req.query.includeGlobal === 'true';
        const limit = Number(req.query.limit) || 20;
        if (scope === 'user') {
          const userFacts = listAgentMemory(db, userId, '', limit).map((row) => ({ ...row, scope: 'user' as const }));
          return res.json({ facts: userFacts, projectFacts: [], userFacts });
        }
        if (!canvasId) return res.status(400).json({ error: '缺少 canvas_id' });
        const projectFacts = listAgentMemory(db, userId, canvasId, limit).map((row) => ({ ...row, scope: 'project' as const }));
        if (includeGlobal) {
          const userFacts = listAgentMemory(db, userId, '', limit).map((row) => ({ ...row, scope: 'user' as const }));
          return res.json({ facts: projectFacts, projectFacts, userFacts });
        }
        return res.json({ facts: projectFacts });
      });
      app.post('/api/canvas-agent/memory', ...protectedRoute, (req, res) => {
        const scope = req.body?.scope === 'user' ? 'user' : 'project';
        const canvasId = scope === 'user'
          ? ''
          : String(req.body?.canvas_id || req.body?.canvasId || '').trim().slice(0, 120);
        if (scope !== 'user' && !canvasId) return res.status(400).json({ error: '缺少 canvas_id' });
        const saved = upsertAgentMemory(db, req.authUser?.id || '', canvasId, {
          kind: req.body?.kind,
          key: req.body?.key,
          value: req.body?.value,
          source: String(req.body?.source || 'user'),
        });
        if (!saved) return res.status(400).json({ error: 'kind / key / value 不合法' });
        return res.json({ fact: { ...saved, scope } });
      });
      app.delete('/api/canvas-agent/memory/:kind/:key', ...protectedRoute, (req, res) => {
        const scope = req.query.scope === 'user' ? 'user' : 'project';
        const canvasId = scope === 'user'
          ? ''
          : String(req.query.canvas_id || req.query.canvasId || '').trim().slice(0, 120);
        if (scope !== 'user' && !canvasId) return res.status(400).json({ error: '缺少 canvas_id' });
        const removed = deleteAgentMemory(
          db,
          req.authUser?.id || '',
          canvasId,
          req.params.kind,
          req.params.key,
        );
        if (!removed) return res.status(404).json({ error: '记忆不存在' });
        return res.json({ ok: true });
      });
      // 每轮的模型/耗时/结局。先给数字，再谈优化。
      app.get('/api/canvas-agent/metrics', ...protectedRoute, (req, res) => {
        const days = Math.min(Math.max(Math.floor(Number(req.query.days) || 7), 1), 30);
        return res.json({
          days,
          ...summarizeAgentTurns(db, req.authUser?.id || '', Date.now() - days * 86_400_000),
        });
      });
      app.get('/api/canvas-agent/turns/:turnId/trace', ...protectedRoute, (req, res) => {
        const turnId = String(req.params.turnId || '').trim();
        if (!turnId) return res.status(400).json({ error: '缺少 turnId' });
        const traces = listTurnTraces(db, req.authUser?.id || '', turnId);
        return res.json({
          turnId,
          summary: summarizeAgentTraceRows(traces),
          traces,
        });
      });
      app.get('/api/canvas-agent/traces', ...protectedRoute, (req, res) => {
        const limit = Math.min(Math.max(Math.floor(Number(req.query.limit) || 30), 1), 200);
        const traces = listRecentTraces(
          db,
          req.authUser?.id || '',
          String(req.query.canvasId || '').trim(),
          limit,
          String(req.query.conversationId || '').trim(),
        );
        return res.json({
          limit,
          traces,
          turns: summarizeAgentTraceTurns(traces),
        });
      });
      // Agent Key：给脚本 / MCP 用的长期凭证。明文只出现一次。
      app.get('/api/canvas-agent/keys', ...protectedRoute, (req, res) => {
        return res.json({ keys: listAgentApiKeys(db, req.authUser?.id || '') });
      });
      app.post('/api/canvas-agent/keys', ...protectedRoute, (req, res) => {
        const created = createAgentApiKey(
          db,
          req.authUser?.id || '',
          String(req.body?.name || ''),
          req.body?.scopes,
        );
        if (!created) return res.status(400).json({ error: '创建失败' });
        return res.json({ token: created.token, key: created.key });
      });
      app.delete('/api/canvas-agent/keys/:id', ...protectedRoute, (req, res) => {
        const revoked = revokeAgentApiKey(db, req.authUser?.id || '', String(req.params.id || ''));
        if (!revoked) return res.status(404).json({ error: 'Key 不存在或已撤销' });
        return res.json({ ok: true });
      });
}
