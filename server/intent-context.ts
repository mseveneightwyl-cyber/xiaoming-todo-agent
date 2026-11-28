const clauseBoundary = /[，。！？；,.;!?\n]|但是|可是|不过|而是|然后|接着|并把|并将|但/u;
const quotes =
  /「(?:[^「」]|「[^「」]*」)*」|『(?:[^『』]|『[^『』]*』)*』|“[^”]*”|‘[^’]*’|"[^"\n]*"|'[^'\n]*'/gu;

export function commandText(message: string) {
  // 保留字符串偏移，用原话匹配任务名，用遮蔽后的内容判断用户是否授权操作。
  return message.replace(quotes, (quoted) => " ".repeat(quoted.length));
}

export function quotedTexts(message: string) {
  return [...message.matchAll(quotes)]
    .map(([quoted]) => quoted.slice(1, -1).trim())
    .filter(Boolean);
}

export function sourceClause(message: string, reference?: string) {
  const text = message.normalize("NFKC");
  const command = commandText(text);
  if (!reference) return { text, command, quoted: command !== text };

  const fragment = reference.normalize("NFKC");
  const start = text.indexOf(fragment);
  if (start < 0 || text.indexOf(fragment, start + 1) >= 0) return undefined;

  const before = command.slice(0, start).split(clauseBoundary).at(-1) ?? "";
  const end = start + fragment.length;
  const after = command.slice(end).split(clauseBoundary, 1)[0];
  const left = start - before.length;
  const right = end + after.length;
  const terminal = command[right] === "?" ? 1 : 0;
  return {
    text: text.slice(left, right + terminal),
    command: command.slice(left, right + terminal),
    quoted: command.slice(start, end) !== fragment,
  };
}

export function correctionParts(message: string) {
  const text = message.normalize("NFKC");
  const correction = [
    ...commandText(text).matchAll(
      /(?:(?:等等|等一下)[,、\s]*)?(?:说错了|记错了|我说错了|不对[,：:\s])/gu,
    ),
  ].at(-1);
  if (!correction) return undefined;

  const priorText = text.slice(0, correction.index);
  const priorCommand = commandText(priorText)
    .trimEnd()
    .replace(/[，。！？；,.;!?]+$/u, "");
  const lastClause = priorCommand.split(clauseBoundary).at(-1) ?? "";
  if (!lastClause.trim()) return undefined;
  const prior = priorText.slice(priorCommand.length - lastClause.length);
  const later = text.slice(correction.index + correction[0].length);
  return { prior, later };
}

export function withdrawnCreateTitle(message: string, titles: string[]) {
  const correction = correctionParts(message);
  if (!correction) return undefined;
  const { prior, later } = correction;
  let withdrawn: string | undefined;
  let closest = -1;
  for (const title of titles) {
    const candidate = title.normalize("NFKC").trim();
    const index = candidate ? prior.lastIndexOf(candidate) : -1;
    if (index < 0 || later.includes(candidate)) continue;
    if (index + candidate.length > closest) {
      closest = index + candidate.length;
      withdrawn = title;
    }
  }
  return withdrawn;
}
