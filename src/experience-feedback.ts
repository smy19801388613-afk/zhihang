const experienceActions = new Set(['extract_profile', 'accept_resume_import', 'preview_fact_split', 'resume_import']);
const internalReference = /\b(?:s_\d+|sourceIds?|experienceIds?|identityQuotes|parentQuotes|uncovered_source|wrong_quote|unknown_source|incomplete_review)\b/u;
const repairInstruction = /请补精确引用|请逐字引用|修正该事实|严格遵循.*(?:JSON|schema)|JSON结构不符合/u;

/** Keep model repair instructions out of the user's recovery path. */
export function experienceFailureMessage(message: string, operation: string): string {
  if (!experienceActions.has(operation) || !(internalReference.test(message) || repairInstruction.test(message))) return message;
  const reason = /未覆盖|uncovered_source/u.test(message)
    ? 'AI 未能完整整理这次提供的原文。'
    : 'AI 整理出的部分内容暂时无法与原文准确对应。';
  const retry = operation === 'resume_import'
    ? '请重新上传文件；也可以将简历文字粘贴到“个人经历”后点击“梳理经历”。'
    : operation === 'preview_fact_split'
      ? '可以再次点击“重新检查分段”，或先在上方经历输入中补充不同经历的标题与分段。'
      : operation === 'accept_resume_import'
        ? '可以再次点击“确认导入并梳理经历”，或先在导入预览中补充不同经历的标题与分段。'
        : '可以再次点击“梳理经历”，或先在经历输入中补充不同经历的标题与分段。';
  return `${reason}现有已保存资料没有被替换。${retry}`;
}

/** Older saved runs can contain locator IDs even after the server is updated. */
export function experienceReviewMessage(message: string): string {
  const readable = message.replace(/原文\s+s_\d+/gu, '部分原文').replace(/\bs_(\d+)/gu,'第 $1 段')
    .replace(/knownProfileFields已含[a-zA-Z与、，]+(?:未追问)?/gu,'基本档案中已有相应信息');
  return internalReference.test(readable) || repairInstruction.test(readable)
    ? '部分内容的经历归属或原文对应关系仍需核对，请展开原文后检查。'
    : readable;
}
