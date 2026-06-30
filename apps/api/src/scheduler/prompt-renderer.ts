/**
 * docs/15-scheduler.md §3.3 · promptTemplate 5 个变量。
 *  - {{date}}        · YYYY-MM-DD(按 timezone 解释)
 *  - {{datetime}}    · YYYY-MM-DD HH:mm:ss
 *  - {{user}}        · 任务创建者 name
 *  - {{workspace}}   · workspace name
 *  - {{lastResult}}  · 上次 succeeded execution 的 outputSummary
 */

export interface RenderContext {
  now: Date;
  timezone: string;
  userName: string;
  workspaceName: string;
  lastResult: string | null;
}

function pad2(n: number) {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatInTimezone(d: Date, tz: string): { date: string; datetime: string } {
  // 用 Intl.DateTimeFormat 拿 timezone 视角的 YYYY-MM-DD HH:mm:ss
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = fmt.formatToParts(d);
    const lookup: Record<string, string> = {};
    for (const p of parts) if (p.type !== 'literal') lookup[p.type] = p.value;
    const date = `${lookup.year}-${lookup.month}-${lookup.day}`;
    const datetime = `${date} ${lookup.hour}:${lookup.minute}:${lookup.second}`;
    return { date, datetime };
  } catch {
    // timezone 不合法 → UTC fallback
    const date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    const datetime = `${date} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
    return { date, datetime };
  }
}

export function renderPromptTemplate(template: string, ctx: RenderContext): string {
  const { date, datetime } = formatInTimezone(ctx.now, ctx.timezone);
  const replacements: Record<string, string> = {
    date,
    datetime,
    user: ctx.userName,
    workspace: ctx.workspaceName,
    lastResult: ctx.lastResult ?? '(no previous result)',
  };
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key: string) => {
    if (key in replacements) return replacements[key];
    return whole; // 未知变量保持原样,提示用户 typo
  });
}
