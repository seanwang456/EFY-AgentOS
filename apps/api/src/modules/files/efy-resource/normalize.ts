/**
 * v0.2.1 PR6 · LLM 常误写的 schedule frontmatter 自动 normalize 到标准 schema。
 *
 * 背景:实测 MiniMax-M2.7 即使 systemPrompt 明确写"kind 只能 cron|once|event",
 * 仍频繁写 `kind: daily` + `at: "08:30:00"`。继续往 prompt 塞内容收益递减。
 * 服务端宽容解析 + 自动转换 + writeBackFrontmatter 反写文件 → AI 写错也能工作。
 *
 * 转换规则(schedule frontmatter):
 *  - kind=daily   + at="HH:MM[:SS]"          → kind=cron, cron="MM HH * * *"
 *  - kind=weekly  + at="HH:MM[:SS]"          → kind=cron, cron="MM HH * * <dayOfWeek 默 1>"
 *  - kind=monthly + at="HH:MM[:SS]"          → kind=cron, cron="MM HH <dayOfMonth 默 1> * *"
 *  - at="<YYYY-MM-DDTHH:MM[:SS]>" 无时区     → 追加 +08:00(中国 dev 默认 · 用户显式写优先)
 *  - type=task / event(旧 frontmatter)      → type=schedule(目录合并迁移)
 *
 * 不处理(继续 reject · 让 errors.md 反馈):
 *  - kind 非已知 sugar(如 yearly / hourly)
 *  - at 完全没法解析(如 "tomorrow morning")
 */

export interface NormalizeResult {
  /** normalize 后的 raw frontmatter(可直接喂给 ScheduleFrontmatterSchema.safeParse) */
  normalized: Record<string, unknown>;
  /** 是否发生了变更(true → 应 writeBackFrontmatter 把文件改对) */
  changed: boolean;
  /** 变更说明(写到 console / 审计 · 不影响功能) */
  notes: string[];
}

const HHMM_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;
const ISO_NO_TZ_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)$/;

function parseHHMM(s: string): { hh: number; mm: number } | null {
  const m = s.match(HHMM_RE);
  if (!m) return null;
  const hh = Number.parseInt(m[1], 10);
  const mm = Number.parseInt(m[2], 10);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return { hh, mm };
}

export function normalizeScheduleFrontmatter(raw: unknown): NormalizeResult {
  if (raw == null || typeof raw !== 'object') {
    return { normalized: raw as Record<string, unknown>, changed: false, notes: [] };
  }
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const notes: string[] = [];
  let changed = false;

  // -1 · YAML `key:`(空值)解析成 null · zod .optional() 不接受 null · 转 undefined(删 key)
  //   常见于 LLM 写 frontmatter 时把 id / description / cron / at / continueConvId 留空表示
  //   "让 EFY 自动生成"。删 key 等价 undefined · 让 zod default / optional 生效。
  const nullableOptionalKeys = [
    'id', 'description', 'cron', 'at', 'continueConvId', 'location',
  ];
  for (const k of nullableOptionalKeys) {
    if (out[k] === null) {
      delete out[k];
      changed = true;
      notes.push(`${k}: null → 删字段(由 EFY 自动填默认 / 生成)`);
    }
  }

  // 0 · type 旧形式 (task / event) → schedule
  if (out.type === 'task' || out.type === 'event') {
    // event 旧 frontmatter 没 kind 字段 · 但有 at → 推断 kind=event
    if (out.type === 'event' && !out.kind) {
      out.kind = 'event';
      notes.push('type=event(旧)+ 无 kind → kind=event');
    }
    out.type = 'schedule';
    changed = true;
    notes.push('type 旧形式 → schedule');
  }

  // 1 · kind sugar(daily/weekly/monthly + at:"HH:MM" → cron)
  const kind = out.kind;
  const at = out.at;
  if (typeof kind === 'string' && typeof at === 'string') {
    const hm = parseHHMM(at);
    if (hm) {
      if (kind === 'daily') {
        out.kind = 'cron';
        out.cron = `${hm.mm} ${hm.hh} * * *`;
        delete out.at;
        changed = true;
        notes.push(`kind=daily + at="${at}" → kind=cron + cron="${out.cron}"`);
      } else if (kind === 'weekly') {
        const dow = typeof out.dayOfWeek === 'number' ? out.dayOfWeek : 1;
        out.kind = 'cron';
        out.cron = `${hm.mm} ${hm.hh} * * ${dow}`;
        delete out.at;
        delete out.dayOfWeek;
        changed = true;
        notes.push(`kind=weekly + at="${at}" + dayOfWeek=${dow} → kind=cron + cron="${out.cron}"`);
      } else if (kind === 'monthly') {
        const dom = typeof out.dayOfMonth === 'number' ? out.dayOfMonth : 1;
        out.kind = 'cron';
        out.cron = `${hm.mm} ${hm.hh} ${dom} * *`;
        delete out.at;
        delete out.dayOfMonth;
        changed = true;
        notes.push(`kind=monthly + at="${at}" + dayOfMonth=${dom} → kind=cron + cron="${out.cron}"`);
      }
    }
  }

  // 2 · at 缺时区 offset(YYYY-MM-DDTHH:MM[:SS] · 没 Z / 没 +XX:XX)→ 默认 +08:00
  if (typeof out.at === 'string') {
    const m = out.at.match(ISO_NO_TZ_RE);
    if (m) {
      const ts = m[2].length === 5 ? `${m[2]}:00` : m[2]; // 补 :SS 到完整
      out.at = `${m[1]}T${ts}+08:00`;
      changed = true;
      notes.push(`at 缺时区 → 补 +08:00(默 · 显式 timezone 字段不影响 at)`);
    }
  }

  return { normalized: out, changed, notes };
}
