import assert from "node:assert/strict";
import { test } from "node:test";
import { isShell, shellBlock } from "../shell.ts";

test("knows which fence languages are shell", () => {
	for (const lang of ["sh", "bash", "zsh", "fish", "ksh", "dash", "shell", "console", "shellsession", "powershell"]) {
		assert.equal(isShell(lang), true, lang);
	}
	for (const lang of ["ts", "typescript", "python", "text", "", undefined, "batch"]) {
		assert.equal(isShell(lang), false, String(lang));
	}
	assert.equal(isShell("BASH"), true);
	assert.equal(isShell("bash title=example"), true);
});

test("leaves a block that is not shell alone", () => {
	assert.equal(shellBlock("const x = 1;", "ts"), undefined);
	assert.equal(shellBlock("const x = 1;", undefined), undefined);
});

test("finds one command per line", () => {
	const block = shellBlock("npm install\nnpm test", "sh");
	assert.deepEqual(
		block?.commands.map((c) => [c.start, c.end, c.text]),
		[
			[0, 1, "npm install"],
			[1, 2, "npm test"],
		],
	);
	assert.equal(block?.text, "npm install\nnpm test");
});

test("skips comments and blank lines", () => {
	const block = shellBlock("# install\nnpm install\n\n# test\nnpm test", "bash");
	assert.deepEqual(
		block?.commands.map((c) => c.text),
		["npm install", "npm test"],
	);
	assert.equal(block?.text, "# install\nnpm install\n\n# test\nnpm test");
});

test("strips prompts from commands and from the whole block", () => {
	const code = "$ npm install\nadded 3 packages\n$ npm test\n";
	const block = shellBlock(code, "console");
	assert.deepEqual(
		block?.commands.map((c) => c.text),
		["npm install", "npm test"],
	);
	// The output line stays: it is part of the transcript, and only prompts are dropped.
	assert.equal(block?.text, "npm install\nadded 3 packages\nnpm test\n");
});

test("treats a line without a prompt in a prompted block as output, not a command", () => {
	const block = shellBlock("$ ls\nfile.txt\n$ pwd", "console");
	assert.deepEqual(
		block?.commands.map((c) => c.text),
		["ls", "pwd"],
	);
});

test("reads `#` as a root prompt only in a transcript", () => {
	const transcript = shellBlock("# apt update\n# apt install nginx", "console");
	assert.deepEqual(
		transcript?.commands.map((c) => c.text),
		["apt update", "apt install nginx"],
	);
	assert.equal(transcript?.text, "apt update\napt install nginx");

	// In a script, the same line is a comment: it is not a command and keeps its `#`.
	const script = shellBlock("# install\nnpm install", "bash");
	assert.deepEqual(
		script?.commands.map((c) => c.text),
		["npm install"],
	);
	assert.equal(script?.text, "# install\nnpm install");
});

test("strips the other prompts", () => {
	for (const [lang, code, text] of [
		["zsh", "% npm test", "npm test"],
		["fish", "❯ npm test", "npm test"],
		["bash", "➜ npm test", "npm test"],
		["powershell", "PS> Get-ChildItem", "Get-ChildItem"],
	] as const) {
		assert.deepEqual(
			shellBlock(code, lang)?.commands.map((c) => c.text),
			[text],
			lang,
		);
	}
});

test("does not mistake a variable or a format for a prompt", () => {
	const block = shellBlock("$HOME/bin/run --flag\nprintf '%s\\n' hi", "bash");
	assert.deepEqual(
		block?.commands.map((c) => c.text),
		["$HOME/bin/run --flag", "printf '%s\\n' hi"],
	);
});

test("groups a backslash continuation", () => {
	const block = shellBlock("docker run \\\n  --rm \\\n  alpine echo hi\nnpm test", "bash");
	assert.deepEqual(
		block?.commands.map((c) => [c.start, c.end, c.text]),
		[
			[0, 3, "docker run \\\n  --rm \\\n  alpine echo hi"],
			[3, 4, "npm test"],
		],
	);
});

test("groups a command that ends on a pipe or &&", () => {
	assert.deepEqual(
		shellBlock("curl https://example.com |\n  jq .name", "bash")?.commands.map((c) => c.text),
		["curl https://example.com |\n  jq .name"],
	);
	assert.deepEqual(
		shellBlock("npm ci &&\n  npm test", "bash")?.commands.map((c) => c.text),
		["npm ci &&\n  npm test"],
	);
});

test("ends a command on a semicolon or a background job", () => {
	assert.deepEqual(
		shellBlock("cd /tmp; ls", "bash")?.commands.map((c) => c.text),
		["cd /tmp; ls"],
	);
	assert.deepEqual(
		shellBlock("sleep 1 &\necho done", "bash")?.commands.map((c) => c.text),
		["sleep 1 &", "echo done"],
	);
});

test("groups a heredoc, quotes and all", () => {
	const code = "cat <<'EOF' > notes\nit's \"quoted\"\nEOF\nnpm test";
	const block = shellBlock(code, "bash");
	assert.deepEqual(
		block?.commands.map((c) => [c.start, c.end, c.text]),
		[
			[0, 3, "cat <<'EOF' > notes\nit's \"quoted\"\nEOF"],
			[3, 4, "npm test"],
		],
	);
});

test("groups a block that closes on fi, done, esac or a brace", () => {
	assert.deepEqual(
		shellBlock("for f in *.ts; do\n  echo \"$f\"\ndone\nnpm test", "bash")?.commands.map((c) => c.text),
		["for f in *.ts; do\n  echo \"$f\"\ndone", "npm test"],
	);
	assert.deepEqual(
		shellBlock("if [ -f x ]; then\n  echo yes\nelse\n  echo no\nfi\necho done", "bash")?.commands.map((c) => c.text),
		["if [ -f x ]; then\n  echo yes\nelse\n  echo no\nfi", "echo done"],
	);
	assert.deepEqual(
		shellBlock("case $1 in\n  a) echo a ;;\n  *) echo b ;;\nesac\nnpm test", "bash")?.commands.map((c) => c.text),
		["case $1 in\n  a) echo a ;;\n  *) echo b ;;\nesac", "npm test"],
	);
	assert.deepEqual(
		shellBlock("function greet {\n  echo hi\n}\ngreet", "bash")?.commands.map((c) => c.text),
		["function greet {\n  echo hi\n}", "greet"],
	);
});

test("keeps a one-line block closed", () => {
	assert.deepEqual(
		shellBlock("if x; then y; fi\nnpm test", "bash")?.commands.map((c) => c.text),
		["if x; then y; fi", "npm test"],
	);
	assert.deepEqual(
		shellBlock("x=$(date +%s)\necho $x", "bash")?.commands.map((c) => c.text),
		["x=$(date +%s)", "echo $x"],
	);
});

test("does not count a keyword that is an argument", () => {
	assert.deepEqual(
		shellBlock("grep if notes.txt\necho done", "bash")?.commands.map((c) => c.text),
		["grep if notes.txt", "echo done"],
	);
});

test("groups a quote left open at the end of a line", () => {
	const block = shellBlock('echo "hello\nworld"\nnpm test', "bash");
	assert.deepEqual(
		block?.commands.map((c) => c.text),
		['echo "hello\nworld"', "npm test"],
	);
});

test("strips the first line's indentation but keeps the rest of a command's shape", () => {
	const block = shellBlock("    for f in *.ts; do\n      echo \"$f\"\n    done", "bash");
	assert.deepEqual(block?.commands.map((c) => c.text), ["for f in *.ts; do\n      echo \"$f\"\n    done"]);
	// The whole block keeps the indentation it was written with.
	assert.equal(block?.text, "    for f in *.ts; do\n      echo \"$f\"\n    done");
});

test("drops the blank lines a command still open at the end of the block picked up", () => {
	assert.deepEqual(shellBlock('echo "open\n', "bash")?.commands.map((c) => c.text), ['echo "open']);
});

test("a block with no command line has no commands", () => {
	const block = shellBlock("# just\n# comments", "bash");
	assert.deepEqual(block?.commands, []);
	assert.equal(block?.text, "# just\n# comments");
});
