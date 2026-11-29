/**
 * Draws a code block as a rounded, org-modern-style box:
 *
 *     ╭─ typescript ────────────────  ⧉ copy  ─╮
 *     │ const answer = 42;                     │
 *     ╰────────────────────────────────────────╯
 *
 * A shell block gets a button on each of its commands, in a gutter inside the right border:
 *
 *     ╭─ bash ──────────────────────────  ⧉ copy  ─╮
 *     │ npm install                              ⧉ │
 *     │ npm test                                 ⧉ │
 *     ╰────────────────────────────────────────────╯
 *
 * Pure rendering only. `patch.ts` supplies the theme, the copy label and zero-width markers at
 * the label and the buttons, so a click can be mapped back to the block after Pi has wrapped and
 * padded the lines.
 */
import {
	type MarkdownTheme,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { ShellCommand } from "./shell.ts";

/** Below this a box cannot hold a readable code line; Pi's own rendering is left alone. */
export const MIN_BOX_WIDTH = 12;

/** The label a box's top border carries, and what it says once the code is on the clipboard. */
const LABEL = "⧉ copy";
const DONE = "✓ copied";

/** A command's button, and what it shows while its command is on the clipboard. */
const BUTTON = "⧉";
const BUTTON_DONE = "✓";

/** The gutter the buttons sit in, inside the right border. */
const GUTTER = 2;

/** Dim, as the label is: an affordance, not part of the code. */
const dim = (text: string): string => `\x1b[2m${text}\x1b[22m`;

/** The label slot's width: the widest state, so the top border does not move while copying. */
export const LABEL_WIDTH = Math.max(visibleWidth(LABEL), visibleWidth(DONE));

/** The clickable label, dim and centered in a fixed-width slot. */
export function copyLabel(copied: boolean): string {
	const text = copied ? DONE : LABEL;
	const pad = Math.max(0, LABEL_WIDTH - visibleWidth(text));
	const left = Math.floor(pad / 2);
	return dim(`${" ".repeat(left)}${text}${" ".repeat(pad - left)}`);
}

/** Keep at least this many dashes between the language and the copy label. */
const MIN_DASHES = 2;
const ELLIPSIS = "…";

const TL = "╭";
const TR = "╮";
const BL = "╰";
const BR = "╯";
const H = "─";
const V = "│";

/** A zero-width OSC sequence. It survives wrapping and is stripped again before display. */
const MARKER = /\x1b\]7798;(\d+)(?:;(\d+))?\x07/g;

/** `command` is set for a per-command button, and absent for the block's own copy label. */
export const marker = (block: number, command?: number): string =>
	`\x1b]7798;${block}${command === undefined ? "" : `;${command}`}\x07`;

export interface Hit {
	row: number;
	start: number;
	end: number;
	block: number;
	/** The command whose button was hit; absent for the block's own label. */
	command?: number;
}

/** A per-command copy button, positioned relative to the box's own lines. */
export interface Button {
	line: number;
	col: number;
	width: number;
	/** Index into the block's commands. */
	command: number;
}

export interface CodeBox {
	lines: string[];
	/** Where the copy label landed, when one was drawn. */
	label?: { line: number; col: number; width: number };
	/** The per-command buttons, when the block is shell and its buttons were asked for. */
	buttons?: Button[];
}

export interface CodeBoxOptions {
	code: string;
	lang?: string;
	/** Available content width in cells, as passed to Markdown's renderToken. */
	width: number;
	theme: Pick<MarkdownTheme, "codeBlock" | "codeBlockBorder" | "highlightCode">;
	/** Already styled and padded to `labelWidth`; omit to draw no copy label. */
	label?: string;
	labelWidth?: number;
	/** Zero-width marker inserted right before the label. */
	marker?: string;
	/** A shell block's commands: each gets a copy button in the right gutter. */
	commands?: readonly ShellCommand[];
	/** Whether the buttons can be clicked (fullscreen TUI); without it no gutter is drawn. */
	lineButtons?: boolean;
	/** The command that just went to the clipboard, which shows `✓` in its gutter. */
	copiedCommand?: number;
	/** Zero-width marker inserted right before a command's button. */
	lineMarker?: (command: number) => string;
}

export function renderCodeBox(options: CodeBoxOptions): CodeBox | undefined {
	const width = Math.floor(options.width);
	if (width < MIN_BOX_WIDTH) return undefined;

	const border = options.theme.codeBlockBorder;
	const lang = languageName(options.lang);
	const label = options.label;
	const labelWidth = label === undefined ? 0 : (options.labelWidth ?? visibleWidth(label));
	const at = options.marker ?? "";

	// The top border carries the language on the left and the copy label on the right. When
	// space runs out, shorten the language first, then drop it, then give up on the label.
	let top: { line: string; col: number } | undefined;
	let drewLabel = false;
	if (label) {
		const maxLang = width - labelWidth - 8 - MIN_DASHES;
		if (maxLang >= 2) top = topBorder(width, truncateToWidth(lang, maxLang, ELLIPSIS), label, labelWidth, at, border);
		top ??= topBorder(width, "", label, labelWidth, at, border);
		drewLabel = top !== undefined;
	}
	if (!top) {
		const maxLang = width - 6;
		const short = maxLang >= 2 ? truncateToWidth(lang, maxLang, ELLIPSIS) : "";
		top = topBorder(width, short, undefined, 0, "", border);
	}
	if (!top) return undefined;

	const commands = options.lineButtons === true ? (options.commands ?? []) : [];
	const gutter = commands.length > 0;
	const inner = width - 4 - (gutter ? GUTTER : 0); // "│ " + content + gutter + " │"
	const starts = new Map(commands.map((command, index) => [command.start, index]));

	const body: string[] = [];
	const buttons: Button[] = [];
	codeLines(options).forEach((line, source) => {
		const command = starts.get(source);
		wrapTextWithAnsi(line, inner).forEach((part, row) => {
			const padding = Math.max(0, inner - visibleWidth(part));
			let side = "";
			if (gutter) {
				side = " ".repeat(GUTTER);
				// One button per command, on the row it starts on, right inside the border.
				if (command !== undefined && row === 0) {
					const glyph = options.copiedCommand === command ? BUTTON_DONE : BUTTON;
					side = ` ${options.lineMarker?.(command) ?? ""}${dim(glyph)}`;
					// `line` is a row of the box, whose first row is the top border.
					buttons.push({ line: body.length + 1, col: 2 + inner + 1, width: visibleWidth(glyph), command });
				}
			}
			body.push(border(`${V} `) + part + " ".repeat(padding) + side + border(` ${V}`));
		});
	});

	return {
		lines: [top.line, ...body, border(`${BL}${H.repeat(width - 2)}${BR}`)],
		...(drewLabel ? { label: { line: 0, col: top.col, width: labelWidth } } : {}),
		...(buttons.length > 0 ? { buttons } : {}),
	};
}

function topBorder(
	width: number,
	lang: string,
	label: string | undefined,
	labelWidth: number,
	marker: string,
	border: (text: string) => string,
): { line: string; col: number } | undefined {
	const left = lang ? `${TL}${H} ${lang} ` : TL;

	if (!label) {
		const fill = width - visibleWidth(left) - 1;
		if (fill < 1) return undefined;
		return { line: border(left + H.repeat(fill) + TR), col: 0 };
	}

	const fill = width - visibleWidth(left) - labelWidth - 4; // " " + label + " ─╮"
	if (fill < MIN_DASHES) return undefined;
	const prefix = border(left + H.repeat(fill) + " ");
	return { line: prefix + marker + label + border(` ${H}${TR}`), col: visibleWidth(prefix) };
}

/** The highlighted (or plain) code lines, never empty so the box always has a body. */
function codeLines(options: CodeBoxOptions): string[] {
	const { code, lang, theme } = options;
	const lines = theme.highlightCode
		? theme.highlightCode(code, lang)
		: code.split("\n").map((line) => theme.codeBlock(line));
	return lines.length > 0 ? lines : [""];
}

/** The fence's info string, minus control characters and anything after the first word. */
export function languageName(raw: string | undefined): string {
	if (!raw) return "";
	const clean = stripTerminalSequences(raw)
		.replaceAll(/[\u0000-\u001f\u007f]/g, "")
		.trim();
	return clean.split(/\s+/)[0] ?? "";
}

/**
 * Removes the zero-width markers from rendered lines and reports where each copy label and each
 * command button ended up. Runs on the final (wrapped, padded) lines, so columns match the mouse
 * event coordinates.
 */
export function stripMarkers(
	lines: readonly string[],
	labelWidth: number,
	buttonWidth = 1,
): { lines: string[]; hits: Hit[] } {
	const out: string[] = [];
	const hits: Hit[] = [];
	for (const line of lines) {
		const marks = [...line.matchAll(MARKER)];
		if (marks.length === 0) {
			out.push(line);
			continue;
		}
		out.push(line.replace(MARKER, ""));
		for (const mark of marks) {
			const start = visibleWidth(line.slice(0, mark.index));
			const command = mark[2] === undefined ? undefined : Number(mark[2]);
			hits.push({
				row: out.length - 1,
				start,
				end: start + (command === undefined ? labelWidth : buttonWidth),
				block: Number(mark[1]),
				...(command === undefined ? {} : { command }),
			});
		}
	}
	return { lines: out, hits };
}
