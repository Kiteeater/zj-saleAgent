export function actionDate(raw: string): string | null {
  const match =
    /^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?(?:\s*(?:上午|下午|晚上|中午)?\d{1,2}(?::[0-5]\d|点半?))?前?$/.exec(
      raw.trim(),
    );
  if (!match) return null;
  const [, y, m, d] = match;
  const iso = [y, m?.padStart(2, "0"), d?.padStart(2, "0")].join("-");
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : null;
}
