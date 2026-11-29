import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type MarkdownTheme,
	sliceByColumn,
	stripTerminalSequences,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { MIN_BOX_WIDTH, marker, renderCodeBox, stripMarkers } from "../box.ts";
import { shellBlock } from "../shell.ts";

const id = (text: string) => text;
const border = (text: string) => `\x1b[38;5;8m${text}\x1b[39m`;
const theme: Pick<MarkdownTheme, "codeBlock" | "codeBlockBorder"> = { codeBlock: id, codeBlockBorder: border };

const plain = (line: string) => stripTerminalSequences(line);
const label = "⧉ copy";
const labelWidth = visibleWidth(label);

test("draws a rounded box with the language on the top border", () => {
	const box = renderCodeBox({ code: "const x = 1;", lang: "ts", width: 40, theme });
	assert.ok(box);
	assert.equal(box.lines.length, 3);
	for (const line of box.lines) assert.equal(visibleWidth(line), 40);

	const [top, body, bottom] = box.lines.map(plain);
	assert.match(top ?? "", /^╭─ ts ─+╮$/);
	assert.match(body ?? "", /^│ const x = 1; +│$/);
	assert.match(bottom ?? "", /^╰─+╯$/);
});

test("puts the copy label on the top border and reports its column", () => {
	const box = renderCodeBox({
		code: "ls",
		lang: "sh",
		width: 40,
		theme,
		label,
		labelWidth,
		marker: marker(0),
	});
	assert.ok(box?.label);
	assert.equal(box.label.line, 0);
	assert.equal(box.label.width, labelWidth);

	const { lines, hits } = stripMarkers(box.lines, labelWidth);
	assert.equal(hits.length, 1);
	assert.deepEqual(hits[0], { row: 0, start: box.label.col, end: box.label.col + labelWidth, block: 0 });
	assert.equal(plain(sliceByColumn(lines[0] ?? "", box.label.col, labelWidth)), label);
	for (const line of lines) assert.ok(!line.includes("\x1b]7798"), "marker leaked");
});

test("omits the language label when the fence has none", () => {
	const box = renderCodeBox({ code: "plain", width: 30, theme });
	assert.ok(box);
	assert.match(plain(box.lines[0] ?? ""), /^╭─+╮$/);
});

test("wraps long code lines inside the box", () => {
	const code = "const veryLongVariableName = 'a string that does not fit';";
	const box = renderCodeBox({ code, lang: "ts", width: 20, theme });
	assert.ok(box);
	assert.ok(box.lines.length > 3, "expected the code to wrap");
	for (const line of box.lines) assert.equal(visibleWidth(line), 20);

	const text = box.lines.map(plain).join("\n");
	assert.match(text, /veryLong/);
	assert.match(text, /does not/);
});

test("falls back below the minimum width", () => {
	assert.equal(renderCodeBox({ code: "x", lang: "ts", width: MIN_BOX_WIDTH - 1, theme }), undefined);
	assert.ok(renderCodeBox({ code: "x", lang: "ts", width: MIN_BOX_WIDTH, theme }));
});

test("truncates a language that does not fit next to the label", () => {
	const box = renderCodeBox({
		code: "x",
		lang: "typescriptreact",
		width: 20,
		theme,
		label,
		labelWidth,
		marker: marker(0),
	});
	assert.ok(box?.label);
	const top = plain(box.lines[0] ?? "");
	assert.match(top, /╭─ typ… ─+ ⧉ copy ─╮/);
	assert.equal(visibleWidth(top), 20);
});

test("drops the language before the copy label when space is tight", () => {
	const box = renderCodeBox({
		code: "x",
		lang: "typescript",
		width: 16,
		theme,
		label,
		labelWidth,
		marker: marker(0),
	});
	assert.ok(box?.label);
	const top = plain(box.lines[0] ?? "");
	assert.match(top, /^╭─+ ⧉ copy ─╮$/);
});

test("drops the copy label when only the language fits", () => {
	const box = renderCodeBox({
		code: "x",
		lang: "typescript",
		width: 12,
		theme,
		label,
		labelWidth,
		marker: marker(0),
	});
	assert.ok(box);
	assert.equal(box.label, undefined);
	assert.match(plain(box.lines[0] ?? ""), /^╭─ types… ─╮$/);
	assert.ok(!box.lines.join("").includes("\x1b]7798"));
});

test("keeps one body line for empty code", () => {
	const box = renderCodeBox({ code: "", lang: "ts", width: 20, theme });
	assert.ok(box);
	assert.equal(box.lines.length, 3);
});

test("handles wide characters without breaking the border", () => {
	const box = renderCodeBox({ code: "日本語のコード", lang: "日本語", width: 16, theme });
	assert.ok(box);
	for (const line of box.lines) assert.equal(visibleWidth(line), 16);
	assert.match(plain(box.lines[0] ?? ""), /^╭─ 日本語 ─+╮$/);
});

test("stripMarkers removes every marker and keeps row indices", () => {
	const raw = ["a" + marker(3) + "b", "plain", "x" + marker(7) + "y"];
	const { lines, hits } = stripMarkers(raw, 5);
	assert.deepEqual(lines, ["ab", "plain", "xy"]);
	assert.deepEqual(hits, [
		{ row: 0, start: 1, end: 6, block: 3 },
		{ row: 2, start: 1, end: 6, block: 7 },
	]);
});

test("tells a button's marker from the label's", () => {
	const raw = ["a" + marker(0, 3) + "b" + marker(0) + "c"];
	const { lines, hits } = stripMarkers(raw, 7);
	assert.deepEqual(lines, ["abc"]);
	assert.deepEqual(hits, [
		{ row: 0, start: 1, end: 2, block: 0, command: 3 },
		{ row: 0, start: 2, end: 9, block: 0 },
	]);
});

test("draws a copy button on each shell command's own row", () => {
	const code = "$ npm install\nadded 3 packages\n$ npm test";
	const commands = shellBlock(code, "console")?.commands ?? [];
	const box = renderCodeBox({
		code,
		lang: "console",
		width: 40,
		theme,
		label,
		labelWidth,
		marker: marker(0),
		commands,
		lineButtons: true,
		lineMarker: (command) => marker(0, command),
	});
	assert.ok(box?.buttons);
	for (const line of box.lines) assert.equal(visibleWidth(line), 40);

	const { lines, hits } = stripMarkers(box.lines, labelWidth);
	const buttons = hits.filter((hit) => hit.command !== undefined);
	assert.deepEqual(
		buttons.map((hit) => [hit.row, hit.command, hit.end - hit.start]),
		[
			[1, 0, 1],
			[3, 1, 1],
		],
	);
	// `buttons` reports the same rows, for a renderer that lays the box out itself.
	assert.deepEqual(
		box.buttons.map((button) => [button.line, button.command]),
		[
			[1, 0],
			[3, 1],
		],
	);
	// The output line between the two commands has no button of its own.
	assert.doesNotMatch(plain(lines[2] ?? ""), /⧉/);
	for (const hit of buttons) assert.equal(plain(sliceByColumn(lines[hit.row] ?? "", hit.start, 1)), "⧉");
});

test("shows ✓ in a command's gutter while it is copied, and not on the label", () => {
	const code = "npm install\nnpm test";
	const commands = shellBlock(code, "bash")?.commands ?? [];
	const box = renderCodeBox({
		code,
		lang: "bash",
		width: 30,
		theme,
		label,
		labelWidth,
		marker: marker(0),
		commands,
		lineButtons: true,
		copiedCommand: 1,
	});
	assert.ok(box);
	const lines = box.lines.map(plain);
	assert.match(lines[1] ?? "", /⧉ │$/);
	assert.match(lines[2] ?? "", /✓ │$/);
	assert.match(lines[0] ?? "", /⧉ copy/);
});

test("leaves the layout alone without buttons", () => {
	const code = "npm install";
	const commands = shellBlock(code, "bash")?.commands ?? [];
	const bare = renderCodeBox({ code, lang: "bash", width: 30, theme });
	const hidden = renderCodeBox({ code, lang: "bash", width: 30, theme, commands, lineButtons: false });
	const empty = renderCodeBox({ code, lang: "bash", width: 30, theme, commands: [], lineButtons: true });
	assert.ok(bare && hidden && empty);
	assert.deepEqual(hidden.lines, bare.lines);
	assert.deepEqual(empty.lines, bare.lines);
	assert.equal(bare.buttons, undefined);
	assert.equal(empty.buttons, undefined);
});

test("gives the gutter two cells of the box, wrapping where the plain box would not", () => {
	const code = "x".repeat(35);
	const commands = shellBlock(code, "bash")?.commands ?? [];
	const plainBox = renderCodeBox({ code, lang: "bash", width: 40, theme });
	const gutted = renderCodeBox({ code, lang: "bash", width: 40, theme, commands, lineButtons: true });
	assert.ok(plainBox && gutted);
	assert.equal(plainBox.lines.length, 3, "36 cells of content fit the whole line");
	assert.equal(gutted.lines.length, 4, "the gutter leaves 34, so the line wraps");
	for (const line of gutted.lines) assert.equal(visibleWidth(line), 40);
});
