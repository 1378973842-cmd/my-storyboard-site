/** 每轮注入系统提示的会话事实：取消留痕、没答的提问卡。两条都只讲事实，不替用户做决定。 */
export function turnStatePrefix(input: {
  cancelled: boolean | 'approval';
  pendingAsks: readonly string[];
}): string {
  const blocks: string[] = [];
  if (input.cancelled) {
    const fact = input.cancelled === 'approval'
      ? '上次运行审批已由用户选择暂不生成，画布节点已保留，该批次尚未开始生成。'
      : '用户已取消上轮操作，原计划未获继续执行的授权。';
    blocks.push('[user_cancelled]\n' + fact + '本轮修改或重新送审以用户最新要求为准，实际运行仍需用户明确批准。');
  }
  const questions = input.pendingAsks.map((item) => String(item || '').trim()).filter(Boolean);
  if (questions.length) {
    blocks.push(
      `[unanswered_asks]\n上一轮的提问卡还没有答复：${questions.map((item) => `「${item}」`).join('、')}。`
      + '没答不等于同意，不要替用户按默认值继续，也不要重复问同一件事。',
    );
  }
  return blocks.length ? `\n\n${blocks.join('\n\n')}` : '';
}
