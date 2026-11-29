/**
 * Shell blocks are the one kind of code block whose lines are usually things of their own: a
 * command, a comment, or output. `shellBlock()` splits one into the commands a per-line copy
 * button can offer, and returns the block with its prompts removed, so a `$ npm install` copies
 * as `npm install`.
 *
 * This is a heuristic scanner, not a shell parser. It follows what a transcript actually holds: a
 * trailing `\`, `|` or `&&`, a heredoc, a quote left open at the end of a line, and the
 * `if`/`for`/`while`/`until`/`case` blocks that close with `fi`/`done`/`esac` or `}`.
 */

/** A command in a shell block: one line, or several that shell would read as one. */
export interface ShellCommand {
	/** Index of the source line it starts on. */
	start: number;
	/** Index just past its last source line. */
	end: number;
	/** What a copy button copies: prompt and leading indentation removed. */
	text: string;
}

export interface ShellBlock {
	/** The whole block with prompts removed: what the box's own copy label copies. */
	text: string;
	/** Its commands, in order; empty when no line in the block is a command. */
	commands: ShellCommand[];
}

/** Fence languages treated as shell. `cmd`/`bat` are left out: they are not shell at all. */
const SHELL = new Set([
	"sh",
	"bash",
	"zsh",
	"fish",
	"ksh",
	"dash",
	"ash",
	"shell",
	"console",
	"shellsession",
	"shell-session",
	"terminal",
	"powershell",
	"pwsh",
	"ps1",
]);

/** Transcripts where `#` is a root prompt, rather than the comment it is in a shell script. */
const ROOT_PROMPT = new Set(["console", "shellsession", "shell-session", "terminal"]);

/** `$ `, `% `, `❯ `, `➜ ` and `PS> ` prompts. A bare `$HOME` is not one: the marker needs a space. */
const PROMPT = /^[ \t]*(?:\$|%|❯|➜|PS>)(?:[ \t]+|$)/;
const ROOT = /^[ \t]*#[ \t]+/;
const COMMENT = /^[ \t]*#/;

/** Words that open a block, and the ones that close it. */
const OPENERS = new Set(["if", "for", "while", "until", "case"]);
const CLOSERS = new Set(["fi", "done", "esac"]);
/** Words that are followed by a command, so an `if` in a loop body is not missed. */
const INTRODUCERS = new Set(["then", "do", "else", "elif"]);

/**
 * Whether a fence's language is a shell: those blocks lose their prompts, and each command can get
 * a copy button.
 */
export function isShell(lang: string | undefined): boolean {
	const name = languageOf(lang);
	return name !== undefined && SHELL.has(name);
}

/**
 * The commands in a shell block and the block itself without prompts, or undefined for a block
 * that is not shell. Every line's prompt is stripped for the whole-block copy; only the first
 * line of a command also loses its indentation, so a multi-line command keeps its own shape.
 */
export function shellBlock(code: string, lang: string | undefined): ShellBlock | undefined {
	const name = languageOf(lang);
	if (name === undefined || !isShell(name)) return undefined;

	const root = ROOT_PROMPT.has(name);
	const lines = code.split("\n");
	const prompted = lines.some((line) => promptAt(line, root) > 0);
	const commands: ShellCommand[] = [];
	const scan = new Scan();
	let open: { start: number; lines: string[] } | undefined;

	const close = (end: number): void => {
		if (!open) return;
		// A command still open at the end of the block would otherwise take its trailing blank lines.
		const kept = [...open.lines];
		while (kept.length > 1 && (kept.at(-1) ?? "").trim() === "") kept.pop();
		commands.push({ start: open.start, end, text: kept.join("\n") });
		open = undefined;
	};

	for (let index = 0; index < lines.length; index++) {
		const raw = lines[index] ?? "";
		if (open) {
			open.lines.push(raw);
			scan.line(raw);
			if (!scan.continues()) close(index + 1);
			continue;
		}
		if (!startsCommand(raw, root, prompted)) continue;
		open = { start: index, lines: [stripPrompt(raw, root).replace(/^[ \t]+/, "")] };
		scan.reset();
		scan.line(open.lines[0] ?? "");
		if (!scan.continues()) close(index + 1);
	}
	close(lines.length);

	return { text: lines.map((line) => stripPrompt(line, root)).join("\n"), commands };
}

/** A command starts at a prompt, or at a plain line when the block shows no prompts at all. */
function startsCommand(line: string, root: boolean, prompted: boolean): boolean {
	if (promptAt(line, root) > 0) return true;
	// Without prompts, every non-blank line is shell; a comment is not a command to copy on its own.
	return !prompted && line.trim() !== "" && !COMMENT.test(line);
}

/** How many cells the line's prompt takes, zero when it has none. */
function promptAt(line: string, root: boolean): number {
	const match = PROMPT.exec(line) ?? (root ? ROOT.exec(line) : null);
	return match ? match[0].length : 0;
}

function stripPrompt(line: string, root: boolean): string {
	return line.slice(promptAt(line, root));
}

function languageOf(lang: string | undefined): string | undefined {
	return lang?.trim().toLowerCase().split(/\s+/)[0] || undefined;
}

/** Where the scanner is in a command: what is still open after the line it just read. */
class Scan {
	private quote: "" | "'" | '"' = "";
	private paren = 0;
	private brace = 0;
	private blocks = 0;
	private heredocs: { delimiter: string; stripTabs: boolean }[] = [];
	/** What the line ended on: an operator or a backslash carries the command over to the next. */
	private tail: "none" | "word" | "operator" | "backslash" = "none";

	reset(): void {
		this.quote = "";
		this.paren = 0;
		this.brace = 0;
		this.blocks = 0;
		this.heredocs = [];
		this.tail = "none";
	}

	/** Whether the command carries on past the line just read. */
	continues(): boolean {
		return (
			this.quote !== "" ||
			this.paren > 0 ||
			this.brace > 0 ||
			this.blocks > 0 ||
			this.heredocs.length > 0 ||
			this.tail === "operator" ||
			this.tail === "backslash"
		);
	}

	line(text: string): void {
		const heredoc = this.heredocs[0];
		if (heredoc) {
			// A heredoc's body is literal, quotes and all, until the delimiter is a line of its own.
			const candidate = heredoc.stripTabs ? text.replace(/^\t+/, "") : text;
			if (candidate.trimEnd() === heredoc.delimiter) this.heredocs.shift();
			return;
		}
		this.tail = "none";
		this.scan(text.trimEnd());
	}

	private scan(text: string): void {
		let atStart = true;
		let word = "";
		const flush = (): void => {
			if (!word) return;
			if (atStart) {
				if (OPENERS.has(word)) this.blocks++;
				else if (CLOSERS.has(word)) this.blocks = Math.max(0, this.blocks - 1);
			}
			atStart = atStart && INTRODUCERS.has(word);
			this.tail = "word";
			word = "";
		};

		for (let i = 0; i < text.length; ) {
			const char = text[i] ?? "";
			const next = text[i + 1];

			if (this.quote === "'") {
				if (char === "'") this.quote = "";
				i++;
				continue;
			}
			if (char === "\\") {
				if (i === text.length - 1) {
					this.tail = "backslash";
					i++;
					continue;
				}
				i += 2;
				continue;
			}
			if (char === '"') {
				this.quote = this.quote === '"' ? "" : '"';
				i++;
				continue;
			}
			if (this.quote === '"') {
				i++;
				continue;
			}
			if (char === "'") {
				this.quote = "'";
				i++;
				continue;
			}
			// A `#` at the start of a word begins a comment: the rest of the line is not shell.
			if (char === "#" && (i === 0 || " \t;&|(".includes(text[i - 1] ?? ""))) break;
			if (char === "<" && next === "<" && text[i + 2] !== "<") {
				const end = this.heredocAt(text, i);
				if (end !== undefined) {
					flush();
					i = end;
					continue;
				}
			}
			if (char === " " || char === "\t") {
				flush();
				i++;
				continue;
			}
			if (char === "|" || char === "&") {
				// `|`, `||` and `&&` hand the command to the next line; a lone `&` backgrounds it.
				flush();
				this.tail = char === "|" || next === "&" ? "operator" : "none";
				atStart = true;
				i += next === char ? 2 : 1;
				continue;
			}
			if (char === ";") {
				flush();
				this.tail = "none";
				atStart = true;
				i++;
				continue;
			}
			if (char === "(" || char === "{") {
				flush();
				if (char === "(") this.paren++;
				else this.brace++;
				this.tail = "none";
				atStart = true;
				i++;
				continue;
			}
			if (char === ")" || char === "}") {
				flush();
				if (char === ")") this.paren = Math.max(0, this.paren - 1);
				else this.brace = Math.max(0, this.brace - 1);
				this.tail = "none";
				atStart = true;
				i++;
				continue;
			}
			word += char;
			i++;
		}
		flush();
	}

	/** Reads the `<<[-]DELIM` at `at`, queues it, and returns where the delimiter ends. */
	private heredocAt(text: string, at: number): number | undefined {
		let i = at + 2;
		let stripTabs = false;
		if (text[i] === "-") {
			stripTabs = true;
			i++;
		}
		while (text[i] === " " || text[i] === "\t") i++;
		const quote = text[i] === "'" || text[i] === '"' ? text[i] : undefined;
		if (quote) i++;
		let delimiter = "";
		while (i < text.length) {
			const char = text[i] ?? "";
			if (!/[A-Za-z0-9_.-]/.test(char)) break;
			delimiter += char;
			i++;
		}
		if (!delimiter) return undefined;
		if (quote && text[i] === quote) i++;
		this.heredocs.push({ delimiter, stripTabs });
		return i;
	}
}
