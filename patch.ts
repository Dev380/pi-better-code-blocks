/**
 * Pi has no hook for how a Markdown code block is drawn, so this patches Pi's Markdown component:
 *
 * - `renderToken` turns each `code` token into a rounded box (see `box.ts`).
 * - `render` strips the zero-width label markers from the final lines and remembers their rows.
 * - `handleMouse` copies a block when its label is clicked, or one command when its button is.
 *
 * Another extension can wrap a Markdown instance's `renderToken` after this one (pi-tidy does);
 * `adopt()` keeps the boxes on top of such a wrapper. If a Pi update renames these internals,
 * `install()` is a no-op and Pi keeps working.
 */
import { AssistantMessageComponent, copyToClipboard, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Markdown,
	type MarkdownTheme,
	TuiAltScreen,
	type TUI,
	type Token,
	type Tokens,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { type Hit, copyLabel, LABEL_WIDTH, marker, renderCodeBox, stripMarkers } from "./box.ts";
import { type ShellCommand, shellBlock } from "./shell.ts";

/** How long a label keeps saying `✓ copied`. */
export const COPIED_MS = 1500;

type Block = { code: string; lang?: string; commands: readonly ShellCommand[] };
type Copied = { block: number; command?: number };

type MarkdownInternals = {
	theme: MarkdownTheme;
	renderToken(token: Token, width: number, nextTokenType?: string, styleContext?: unknown): string[];
	render(width: number): string[];
	invalidate(): void;
	handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
};

type State = {
	/** Boxes by the id their marker carries; ids outlive the render that made them. */
	blocks: Map<number, Block>;
	/** Token source → id, so a block keeps its id when Pi lexes the message again. */
	ids: Map<string, number>;
	nextId: number;
	full?: boolean;
	copied?: Copied;
	out?: { raw: string[]; copied: Copied | undefined; lines: string[]; hits: Hit[] };
};

const STATE = Symbol.for("pi-better-code-blocks.state");
const PATCHED = Symbol.for("pi-better-code-blocks.patched");

/** Set by pi-copy-button, which patches the same internals and owns the Markdown instances it decorates. */
const COPY_BUTTON = Symbol.for("pi-copy-button.updateContent");

export const copyButtonInstalled = (): boolean => COPY_BUTTON in AssistantMessageComponent.prototype;

let tui: TUI | undefined;
let ctx: ExtensionContext | undefined;

/** Whether a box may carry a clickable label: only the fullscreen TUI delivers clicks to components. */
export const fullscreen = (): boolean => tui === undefined || tui instanceof TuiAltScreen;

/** Asks the TUI for a frame, for a component that changed its own output. */
export function requestRender(): void {
	tui?.requestRender();
}

/** Invalidates the whole tree, so every component redraws after the renderer changed under it. */
export function refresh(): void {
	tui?.invalidate?.();
	tui?.requestRender();
}

/** Reports a failed clipboard write in Pi's notification area. */
export function notifyCopyError(error: unknown): void {
	ctx?.ui.notify(`Copy failed: ${error instanceof Error ? error.message : String(error)}`, "error");
}

export function useTui(next: TUI | undefined): void {
	tui = next;
}

export function useContext(next: ExtensionContext | undefined): void {
	ctx = next;
}

export interface InstallOptions {
	/** Overrides the TUI check; tests use this to render as if in fullscreen. */
	isFullscreen?: () => boolean;
	/** Overrides the clipboard write; tests use this. */
	copy?: (text: string) => Promise<void>;
	/** How long the `✓ copied` label stays; tests shorten it. */
	resetMs?: number;
}

export function install(options: InstallOptions = {}): void {
	const proto = Markdown.prototype as unknown as MarkdownInternals & { [PATCHED]?: true };
	if (proto[PATCHED]) return;
	if (typeof proto.renderToken !== "function" || typeof proto.render !== "function") return;
	proto[PATCHED] = true;

	const isFullscreen = options.isFullscreen ?? fullscreen;
	const copy = options.copy ?? copyToClipboard;
	const resetMs = options.resetMs ?? COPIED_MS;
	const baseRenderToken = proto.renderToken;
	const baseRender = proto.render;

	/**
	 * A code token's id, stable across re-renders. Pi 1.5 reuses a block it has already drawn,
	 * marker and all, so the id has to outlive the render that made it; and it holds the tokens it
	 * lexed weakly, so a collected cache makes it lex the message afresh and every block is a new
	 * object with the same source. The source survives both, so that is the id. Two blocks with the
	 * same source share it, which only shows when both flash `✓` at once.
	 */
	const idOf = (state: State, token: Token): number => {
		let id = state.ids.get(token.raw);
		if (id === undefined) state.ids.set(token.raw, (id = state.nextId++));
		return id;
	};

	/** The box for a `code` token, or undefined when Pi's own fences are kept. */
	const drawCode = (md: MarkdownInternals, token: Token, width: number, nextTokenType?: string): string[] | undefined => {
		if (token.type !== "code") return undefined;

		const code = token as Tokens.Code;
		const state = stateOf(md);
		const full = isFullscreen();
		const id = idOf(state, token);
		// A shell block copies without its prompts, and each of its commands gets its own button.
		const shell = shellBlock(code.text, code.lang);
		const commands = shell?.commands ?? [];
		state.blocks.set(id, { code: shell?.text ?? code.text, lang: code.lang, commands });
		const copied = state.copied?.block === id ? state.copied : undefined;
		const box = renderCodeBox({
			code: code.text,
			lang: code.lang,
			width,
			theme: md.theme,
			// The label answers for the whole block; a copied command answers in its own gutter.
			label: full ? copyLabel(copied !== undefined && copied.command === undefined) : undefined,
			labelWidth: LABEL_WIDTH,
			marker: full ? marker(id) : undefined,
			commands,
			lineButtons: full,
			copiedCommand: copied?.command,
			lineMarker: full ? (command) => marker(id, command) : undefined,
		});
		if (!box) {
			state.blocks.delete(id);
			return undefined;
		}
		if (nextTokenType && nextTokenType !== "space") box.lines.push("");
		return box.lines;
	};

	/**
	 * Extensions such as pi-tidy wrap a Markdown instance's `renderToken` after this one, so their
	 * wrapper would meet a box where it expects Pi's fences and rewrite it. Take the outer slot back:
	 * the box comes from the token itself, so a displaced wrapper is still asked about every other
	 * token, and about a block too narrow to box. pi-copy-button is the exception: it decorates the
	 * same instances, and taking its slot would leave both sets of labels dead.
	 */
	const adopted = new WeakMap<MarkdownInternals, MarkdownInternals["renderToken"]>();
	const adopt = (md: MarkdownInternals): void => {
		if (copyButtonInstalled()) return;
		const own = Object.getOwnPropertyDescriptor(md, "renderToken");
		if (!own) {
			adopted.delete(md); // our wrapper is gone again: the prototype draws on its own
			return;
		}
		if (own.value === adopted.get(md)) return;
		const below = own.value as MarkdownInternals["renderToken"];
		const outer: MarkdownInternals["renderToken"] = function (this: MarkdownInternals, token, width, nextTokenType, styleContext) {
			return drawCode(this, token, width, nextTokenType) ?? below.call(this, token, width, nextTokenType, styleContext);
		};
		adopted.set(md, outer);
		Object.defineProperty(md, "renderToken", { ...own, value: outer, writable: true, configurable: true });
	};

	proto.renderToken = function (this: MarkdownInternals, token, width, nextTokenType, styleContext) {
		// Reached through a wrapper we displaced: hand Pi its own lines instead of boxing them twice.
		if (adopted.has(this)) return baseRenderToken.call(this, token, width, nextTokenType, styleContext);
		return drawCode(this, token, width, nextTokenType) ?? baseRenderToken.call(this, token, width, nextTokenType, styleContext);
	};

	proto.render = function (this: MarkdownInternals, width) {
		const state = stateOf(this);
		const full = isFullscreen();
		if (state.full !== undefined && state.full !== full) this.invalidate();
		state.full = full;
		adopt(this);

		const raw = baseRender.call(this, width);
		const copied = state.copied;
		if (state.out?.raw !== raw || state.out.copied !== copied) {
			state.out = { raw, copied, ...stripMarkers(raw, LABEL_WIDTH) };
			// Drop the ids no marker carries any more, so a streamed block's old versions go too.
			const live = new Set(state.out.hits.map((hit) => hit.block));
			for (const id of state.blocks.keys()) if (!live.has(id)) state.blocks.delete(id);
			for (const [source, id] of state.ids) if (!live.has(id)) state.ids.delete(source);
		}
		return state.out.lines;
	};

	proto.handleMouse = function (this: MarkdownInternals, event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;
		const state = stateOf(this);
		const hit = state.out?.hits.find((h) => h.row === event.y && event.x >= h.start && event.x < h.end);
		const block = hit ? state.blocks.get(hit.block) : undefined;
		if (!hit || !block) return undefined;
		const command = hit.command === undefined ? undefined : block.commands[hit.command];
		if (hit.command !== undefined && !command) return undefined;
		const text = command?.text ?? block.code;

		const done: Copied = { block: hit.block, ...(hit.command === undefined ? {} : { command: hit.command }) };
		void copy(text).then(
			() => {
				state.copied = done;
				this.invalidate();
				requestRender();
				setTimeout(() => {
					if (state.copied !== done) return;
					state.copied = undefined;
					this.invalidate();
					requestRender();
				}, resetMs);
			},
			notifyCopyError,
		);
		return { handled: true };
	};
}

function stateOf(md: MarkdownInternals): State {
	const self = md as unknown as { [STATE]?: State };
	return (self[STATE] ??= { blocks: new Map(), ids: new Map(), nextId: 0 });
}
