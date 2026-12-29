// Editable prompt preset templates kept separate from prompt serialization/budget logic.
export const DEFAULT_PROMPT_TEMPLATE = `请作为当前科目的备考导师帮我复盘以下客观题：
1. 先逐题核查我的作答、只读的首次提交笔记、复盘补记与错因标注，指出哪里判断对了、哪里存在概念混淆、规范数值记错或漏看否定词。
2. 对错选或少选的选项，结合当前科目适用的现行法规、标准与题干设问说明为什么选/不选（尽量精炼，直击考点）。
3. 如果某题有「题源/争议提示」，请优先核实原始依据，明确提醒我不要被有瑕疵的解析误导。
4. 最后给我 2–3 条最关键的记忆抓手，并用 1 道口头追问检验我是否真的理解。`

export interface PromptPreset {
  id: 'default' | 'case_grading' | 'compare_table' | 'cross_subject' | 'mnemonics'
  label: string
  description: string
  text: string
}

export const PROMPT_PRESETS: readonly PromptPreset[] = [
  {
    id: 'default',
    label: '错题深度拆解',
    description: '逐题核查作答理由、规范条文与追问检验',
    text: DEFAULT_PROMPT_TEMPLATE,
  },
  {
    id: 'compare_table',
    label: '规范数值对比表',
    description: '横向整理同类场所的间距、耐火与参数差异',
    text: `请作为当前科目的备考导师，将以下真题按「核心依据与考点」做横向对比分析：
1. 先用一张 Markdown 对比表列出各题涉及的分类、参数数值、依据条款及适用边界。
2. 指出题目之间最容易混淆的干扰条件，并说明判断方法。
3. 核查我已写的作答和笔记是否有误解，并总结 2–3 条考场一眼辨析的判断口诀。`,
  },
  {
    id: 'cross_subject',
    label: '考点联动复盘',
    description: '联系相关章节与案例应用',
    text: `请作为当前科目的备考导师帮我做跨章节联动复盘：
1. 指出每道题与相关章节考点之间的联系，以及基础知识在案例题中的应用方式。
2. 如果选项存在现行法规、标准更新或常见实践陷阱，请逐项点明。
3. 最后结合主观题采分点，给我 1–2 个可能出现的小问演练思路。`,
  },
  {
    id: 'mnemonics',
    label: '考前口诀速记',
    description: '提炼高频数字口诀与易混选项排除抓手',
    text: `请帮我用极简应试节奏快速消化以下真题：
1. 每题只用 2–3 句话点透「题眼」和「错项为什么错」（重点标注否定词和偷换概念）。
2. 把需要记忆的法规、标准数字提炼成顺口溜或对比锚点。
3. 给出多选题「宁可少选稳拿 0.5 分、绝不盲目错选丢 2 分」的保底排除策略。`,
  },
  {
    id: 'case_grading',
    label: '案例主观题判分（JSON）',
    description: '按评分要点 0/0.5/1 逐条判分，输出可一键回填的 JSON',
    text: `请作为当前科目的主观题阅卷老师，对照每道主观题的「评分要点（r1, r2...）」为我的作答严格判分：
1. 每条要点仅可给 0（未命中）、0.5（答对一半或表述不完整）、1（准确命中核心规范/数值/结论）。
2. 先给出简要文字点评，指出遗漏的关键规范数值与得分技巧。
3. **最后必须附带一个合法的 \`\`\`json 代码块**，严格使用下方格式（questionId 与要点 id 必须与题目完全一致，comment 为纯文本且不超过 200 字），以便我一键回填至 LearnLoop：
4. **回执防误贴绑定（必须逐字保留）**：顶层 \`runId\` 必须原样复制题目块/元信息中的本轮 runId；每个评分对象的 \`answerDigest\` 必须原样复制该题块中的 answerDigest。不得省略、改写或猜测这两个字段，否则回执会被拒绝。
\`\`\`json
{
  "runId": "本轮 runId（原样复制）",
  "grades": [
    {
      "questionId": 910025,
      "answerDigest": "该题 answerDigest（原样复制）",
      "rubricScores": { "r1": 1, "r2": 0.5, "r3": 0 },
      "comment": "简要点评命中点与失分点"
    }
  ]
}
\`\`\``,
  },
] as const
