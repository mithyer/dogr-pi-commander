// Finds the commands that code in Python or JavaScript starts, when they are written out in the call that starts them. This catches mistakes
// and is no reader of these languages: it looks for the names of such calls anywhere in the text, also in strings and comments. So nothing
// that it takes for a string by mistake can hide a call; a call that only stands in a text is found as well.

/** The languages that are read. TypeScript counts as JavaScript. */
export type Language = "python" | "javascript";

/** A command that code starts. */
export interface Started {
  /** The command as a shell text, up to the first part that is not written out. */
  command: string;
  /** Set when it may run in another folder than the code. */
  moved: boolean;
}

/** A string of the code. */
interface Text {
  /** What it stands for, up to the first part that is calculated. */
  value: string;
  /** Whether all of it is written out. */
  whole: boolean;
  /** The position behind it. */
  end: number;
}

/** The names of calls that start a program, each right before its bracket. */
const CALLS: Record<Language, RegExp> = {
  python: /\b(system|popen|create_subprocess_exec|create_subprocess_shell|run|call|check_call|check_output|Popen|getoutput|getstatusoutput)\s*\(/g,
  // A pattern has an `exec` of its own, as in `/x/g.exec(text)`.
  javascript: /(?<![\w$]|\/[a-z]{0,8}\.)(execFileSync|execFile|execSync|exec|spawnSync|spawn)\s*\(/g,
};

/** Names that mean many things. They count only in a text that names the module they come from. */
const COMMON: Record<Language, { names: RegExp; module: string }> = {
  python: { names: /^(run|call|check_call|check_output|Popen|getoutput|getstatusoutput)$/, module: "subprocess" },
  javascript: { names: /^exec$/, module: "child_process" },
};

/** What may stand between two parts of a call: spaces, comments, and in Python a backslash before the end of a line. */
const GAP: Record<Language, RegExp> = { python: /(?:\s|#[^\n]*|\\\n)*/y, javascript: /(?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)*/y };

/** What may stand before a command: its name as a parameter, and the function of Python that takes a command apart. */
const BEFORE = /(?:(?:args|cmd|command)\s*=\s*)?(?:(?:shlex\s*\.\s*)?split\s*\(\s*)?/y;

/** The beginning of a string. */
const QUOTE: Record<Language, RegExp> = { python: /([a-zA-Z]{0,2})("""|'''|"|')/y, javascript: /()(["'`])/y };

/** What a letter behind a backslash stands for. A line break there only continues the line. */
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\n": "", "\\": "\\", "'": "'", '"': '"' };

/** Goes on from a position behind what a pattern takes there. Each of these patterns also takes nothing. */
function behind(pattern: RegExp, code: string, at: number): number {
  pattern.lastIndex = at;
  return at + (pattern.exec(code)?.[0].length ?? 0);
}

/**
 * Reads one string.
 *
 * @param code - the code
 * @param at - the position where it should begin
 * @param language - the language of the code
 * @returns the string, or undefined when none begins there or it does not end
 */
function readString(code: string, at: number, language: Language): Text | undefined {
  QUOTE[language].lastIndex = at;
  const [start, prefix = "", mark = ""] = QUOTE[language].exec(code) ?? [];
  if (start === undefined) return undefined;
  const raw = /r/i.test(prefix);
  const filled = /[ft]/i.test(prefix);
  let value = "";
  let whole = true;
  for (let i = at + start.length; i < code.length; i++) {
    if (code.startsWith(mark, i)) return { value, whole, end: i + mark.length };
    const char = code[i]!;
    if (char === "\n" && mark.length === 1 && mark !== "`") return undefined;
    let part = char;
    if (char === "\\") {
      const next = code[++i] ?? "";
      part = raw ? char + next : (ESCAPES[next] ?? (language === "python" ? char + next : next));
    } else if (filled && (char === "{" || char === "}") && code[i + 1] === char) i++;
    else if ((filled && char === "{") || (mark === "`" && char === "$" && code[i + 1] === "{")) whole = false;
    if (whole) value += part;
  }
  return undefined;
}

/**
 * Reads a string with the ones that are put behind it, as in `"git " + "push"` or in Python `"git " "push"`.
 *
 * @param code - the code
 * @param at - the position where it should begin
 * @param language - the language of the code
 * @returns the text, or undefined when no string begins there
 */
function readText(code: string, at: number, language: Language): Text | undefined {
  let found = readString(code, at, language);
  while (found?.whole) {
    let next = behind(GAP[language], code, found.end);
    const joined = code[next] === "+";
    if (joined) next = behind(GAP[language], code, next + 1);
    const more = joined || language === "python" ? readString(code, next, language) : undefined;
    if (!more) return joined ? { ...found, whole: false } : found;
    found = { ...more, value: found.value + more.value };
  }
  return found;
}

/**
 * Reads strings with a comma between them, up to the first part that is something else.
 *
 * @param code - the code
 * @param from - the position of the first one
 * @param language - the language of the code
 * @returns the strings, without one that is not written out to its end, and the position behind what was read
 */
function readWords(code: string, from: number, language: Language): { words: string[]; end: number } {
  const words: string[] = [];
  for (let at = behind(GAP[language], code, from); ; ) {
    const text = readText(code, at, language);
    if (!text?.whole) return { words, end: text?.end ?? at };
    words.push(text.value);
    at = behind(GAP[language], code, text.end);
    if (code[at] !== ",") return { words, end: at };
    at = behind(GAP[language], code, at + 1);
  }
}

/**
 * Reads the command of a call.
 *
 * @param code - the code
 * @param from - the position behind the opening bracket of the call
 * @param language - the language of the code
 * @returns the command as a shell text, which is empty when nothing of it is written out
 */
function readCommand(code: string, from: number, language: Language): string {
  const list = (at: number) => code[at] === "[" || code[at] === "(";
  const start = behind(GAP[language], code, behind(BEFORE, code, behind(GAP[language], code, from)));
  const first = list(start) ? undefined : readText(code, start, language);
  // What touches the part that is not written out could be half a word.
  if (first && !first.whole) return first.value.replace(/\S*$/, "");
  const words = first ? [first.value] : list(start) ? readWords(code, start + 1, language).words : [];
  if (first) {
    const comma = behind(GAP[language], code, first.end);
    const next = behind(GAP[language], code, comma + 1);
    if (code[comma] === ",") {
      if (list(next)) words.push(...readWords(code, next + 1, language).words);
      // Behind a whole command stands something else, such as the mode of `os.popen`.
      else if (!/\s/.test(first.value)) words.push(...readWords(code, next, language).words);
    }
  }
  // A program has no space in its name, so a shell gets this text: `spawn("git push", { shell: true })`.
  if (words.length === 1 || /\s/.test(words[0] ?? "")) return words.join(" ");
  return words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
}

/**
 * Finds the end of a call.
 *
 * @param code - the code
 * @param from - the position behind its opening bracket
 * @param language - the language of the code
 * @returns the position of the closing one, or the end of the code
 */
function endOf(code: string, from: number, language: Language): number {
  let open = 1;
  for (let at = from; at < code.length; at++) {
    if (code[at] === "(") open++;
    else if (code[at] === ")" && --open === 0) return at;
    else at = (readString(code, at, language)?.end ?? at + 1) - 1;
  }
  return code.length;
}

/**
 * Names the language of a program or of a code tool, when it is one that is read here.
 *
 * @param name - the program without its path, such as `python3.12`, or the language, such as `typescript`
 * @returns the language, or undefined for every other one
 */
// TEST:code.test.ts[language]
export function languageOf(name: string): Language | undefined {
  if (/^(python|pypy)[\d.]*$/.test(name)) return "python";
  return /^(javascript|typescript|node|nodejs|bun|deno|tsx|ts-node)$/.test(name) ? "javascript" : undefined;
}

/**
 * Finds the commands that code starts. Not found is what is not written out in the call itself: a command in a variable, a function that got
 * another name, and everything behind a part that is calculated.
 *
 * @param code - the code
 * @param language - its language
 * @returns the commands in their order
 */
// TEST:code.test.ts[calls, no calls, folder]
export function startedCommands(code: string, language: Language): Started[] {
  const { names, module } = COMMON[language];
  const named = code.includes(module);
  const changes = /\bchdir\s*\(/.test(code);
  return [...code.matchAll(CALLS[language])].flatMap((call) => {
    if (names.test(call[1]!) && !named) return [];
    const from = call.index + call[0].length;
    const command = readCommand(code, from, language);
    if (!command.trim()) return [];
    return [{ command, moved: changes || /\bcwd\b/.test(code.slice(from, endOf(code, from, language))) }];
  });
}
