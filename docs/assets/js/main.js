(function () {

    function escapeHTML(str) {
        return str
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
    }

    const STATEMENT_KEYWORDS = new Set([
        "import",
        "export",
        "as",
        "config",
        "channel",
        "script",
        "def",
        "env",
        "test",
        "const",
        "stdin",
        "prompt",
        "log",
        "logerr",
        "logwarn",
        "fail",
        "return",
        "send",
        "recover",
        "catch",
        "if",
        "else",
        "for",
        "in",
        "match",
        "async",
        "returns",
        "not",
        "mock",
        "allow_failure",
        "expect_contain",
        "expect_not_contain",
        "expect_equal",
        "true",
        "false"
    ]);

    /**
     * Tokenizes one Jaiph line while preserving multiline-string state.
     *
     * Args:
     *   line: Source line.
     *   state: Mutable lexer state ({ inString: boolean }).
     * Returns:
     *   Array of token objects.
     */
    function tokenizeJaiphLine(line, state) {
        const tokens = [];
        let i = 0;

        if (state.inFence) {
            const trimmed = line.trim();
            if (trimmed.startsWith("'''")) {
                state.inFence = false;
                const leading = line.match(/^(\s*)/);
                if (leading && leading[1]) {
                    tokens.push({ type: "whitespace", value: leading[1], kind: "plain" });
                }
                tokens.push({ type: "fence", value: "'''", kind: "string" });
                const after = trimmed.slice(3);
                if (after) {
                    tokens.push({ type: "string", value: after, kind: "string" });
                }
                return tokens;
            }
            tokens.push({ type: "string", value: line, kind: "string" });
            return tokens;
        }

        while (i < line.length) {
            const ch = line[i];

            if (state.inString) {
                const start = i;
                while (i < line.length) {
                    if (line[i] === '"' && line[i - 1] !== "\\") {
                        i += 1;
                        state.inString = false;
                        break;
                    }
                    i += 1;
                }
                tokens.push({ type: "string", value: line.slice(start, i), kind: "string" });
                continue;
            }

            if (ch === " " || ch === "\t") {
                const start = i;
                while (i < line.length && (line[i] === " " || line[i] === "\t")) {
                    i += 1;
                }
                tokens.push({ type: "whitespace", value: line.slice(start, i), kind: "plain" });
                continue;
            }

            if (ch === "/" && line[i + 1] === "/") {
                tokens.push({ type: "comment", value: line.slice(i), kind: "comment" });
                break;
            }

            if (ch === "/") {
                // Treat /.../ as a regex literal when it appears at the start of
                // an expression on this line (e.g. a match-arm LHS). Heuristic:
                // no significant tokens emitted yet on this line.
                const noSignificant = tokens.every(function (t) {
                    return t.type === "whitespace" || t.type === "comment";
                });
                if (noSignificant) {
                    let j = i + 1;
                    while (j < line.length && line[j] !== "/") {
                        if (line[j] === "\\" && j + 1 < line.length) {
                            j += 2;
                            continue;
                        }
                        j += 1;
                    }
                    if (j < line.length && line[j] === "/" && j > i + 1) {
                        j += 1;
                        tokens.push({ type: "regex", value: line.slice(i, j), kind: "string" });
                        i = j;
                        continue;
                    }
                }
            }

            if (ch === "#") {
                tokens.push({ type: "comment", value: line.slice(i), kind: "comment" });
                break;
            }

            if (ch === '"') {
                const start = i;
                let closed = false;
                i += 1;
                while (i < line.length) {
                    if (line[i] === '"' && line[i - 1] !== "\\") {
                        i += 1;
                        closed = true;
                        break;
                    }
                    i += 1;
                }
                if (!closed) {
                    state.inString = true;
                }
                tokens.push({ type: "string", value: line.slice(start, i), kind: "string" });
                continue;
            }

            if (/[A-Za-z_]/.test(ch)) {
                const start = i;
                i += 1;
                while (i < line.length && /[A-Za-z0-9_]/.test(line[i])) {
                    i += 1;
                }
                const value = line.slice(start, i);
                tokens.push({
                    type: "identifier",
                    value: value,
                    kind: "plainIdentifier"
                });
                continue;
            }

            if (ch === ".") {
                tokens.push({ type: "dot", value: ".", kind: "plain" });
                i += 1;
                continue;
            }

            if (ch === "<" && line[i + 1] === "-") {
                tokens.push({ type: "send_arrow", value: "<-", kind: "operator" });
                i += 2;
                continue;
            }

            if (ch === "-" && line[i + 1] === ">") {
                tokens.push({ type: "arrow", value: "->", kind: "operator" });
                i += 2;
                continue;
            }

            if (ch === "=" && line[i + 1] === ">") {
                tokens.push({ type: "fat_arrow", value: "=>", kind: "operator" });
                i += 2;
                continue;
            }

            if (ch === "'" && line[i + 1] === "'" && line[i + 2] === "'") {
                tokens.push({ type: "fence", value: "'''", kind: "string" });
                i += 3;
                state.inFence = true;
                continue;
            }

            if (ch === "'") {
                const start = i;
                i += 1;
                while (i < line.length && line[i] !== "'") {
                    i += 1;
                }
                if (i < line.length) {
                    i += 1;
                }
                tokens.push({ type: "string", value: line.slice(start, i), kind: "string" });
                continue;
            }

            tokens.push({ type: "symbol", value: ch, kind: "plain" });
            i += 1;
        }

        return tokens;
    }

    /**
     * Applies semantic meaning to Jaiph tokens (AST-like annotation pass).
     *
     * Args:
     *   tokens: Flat token list for one line.
     * Returns:
     *   New token list with refined token kinds.
     */
    function annotateJaiphTokens(tokens, knownSymbols) {
        const annotated = tokens.map(function (token) {
            return { type: token.type, value: token.value, kind: token.kind };
        });

        const significant = annotated
            .map(function (token, index) {
                return { token: token, index: index };
            })
            .filter(function (entry) {
                return entry.token.type !== "whitespace" && entry.token.type !== "comment";
            });

        if (significant.length === 0) {
            return annotated;
        }

        const first = significant[0];
        const firstValue = first.token.type === "identifier" ? first.token.value : "";

        // Mark all keyword identifiers anywhere on the line
        significant.forEach(function (entry) {
            if (entry.token.type === "identifier" && STATEMENT_KEYWORDS.has(entry.token.value)) {
                annotated[entry.index].kind = "keyword";
            }
        });

        // Definition names after def / script / channel (optional leading export)
        let declAt = 0;
        if (firstValue === "export" && significant[1] && significant[1].token.type === "identifier") {
            declAt = 1;
        }
        const declKw = significant[declAt] && significant[declAt].token.type === "identifier"
            ? significant[declAt].token.value
            : "";
        if (
            (declKw === "def" || declKw === "script" || declKw === "channel" || declKw === "prompt") &&
            significant[declAt + 1] &&
            significant[declAt + 1].token.type === "identifier"
        ) {
            annotated[significant[declAt + 1].index].kind = "definition";
        }

        function consumeRef(startAt) {
            if (!significant[startAt] || significant[startAt].token.type !== "identifier") {
                return null;
            }
            let endAt = startAt;
            if (
                significant[startAt + 1] &&
                significant[startAt + 1].token.type === "dot" &&
                significant[startAt + 2] &&
                significant[startAt + 2].token.type === "identifier"
            ) {
                endAt = startAt + 2;
            }
            return { startAt: startAt, endAt: endAt };
        }

        // Assignment: identifier = ... → variable and operator
        for (let i = 0; i < significant.length - 1; i += 1) {
            const curr = significant[i];
            const next = significant[i + 1];
            if (
                curr.token.type === "identifier" &&
                curr.token.kind !== "keyword" &&
                next.token.type === "symbol" &&
                next.token.value === "="
            ) {
                annotated[curr.index].kind = "variable";
                annotated[next.index].kind = "operator";
            }
        }

        // Known local scripts referenced in shell lines
        significant.forEach(function (entry) {
            if (
                entry.token.type === "identifier" &&
                annotated[entry.index].kind === "plainIdentifier" &&
                knownSymbols.functionNames.has(entry.token.value)
            ) {
                annotated[entry.index].kind = "identifier";
            }
        });

        if (firstValue === "import") {
            for (let i = 1; i < significant.length - 1; i += 1) {
                if (
                    significant[i].token.type === "identifier" &&
                    significant[i].token.value === "as" &&
                    significant[i + 1].token.type === "identifier"
                ) {
                    annotated[significant[i].index].kind = "keyword";
                    annotated[significant[i + 1].index].kind = "qualifier";
                    break;
                }
            }
        }

        for (let i = 0; i < annotated.length - 2; i += 1) {
            if (
                annotated[i].type === "identifier" &&
                annotated[i + 1].type === "dot" &&
                annotated[i + 2].type === "identifier" &&
                knownSymbols.importAliases.has(annotated[i].value)
            ) {
                annotated[i].kind = "qualifier";
                annotated[i + 2].kind = "identifier";
            }
        }

        // Connect-statement payload: `stdin PAYLOAD -> call(...)`. Mark the
        // payload identifiers before the arrow as references; the callee after
        // the arrow is a call, handled by the mechanical paren rule below.
        if (firstValue === "stdin") {
            let arrowAt = -1;
            for (let i = 1; i < significant.length; i += 1) {
                if (significant[i].token.type === "arrow") {
                    arrowAt = i;
                    break;
                }
            }
            if (arrowAt >= 0) {
                for (let i = 1; i < arrowAt; i += 1) {
                    if (
                        significant[i].token.type === "identifier" &&
                        annotated[significant[i].index].kind === "plainIdentifier"
                    ) {
                        annotated[significant[i].index].kind = "identifier";
                    }
                }
            }
        }

        // Mechanical call rule: any identifier immediately followed by `(` is a
        // callee → paint as a function/identifier. Applies anywhere on the line
        // (statement start `setup_env()`, `const x = valid_name(arg)`,
        // `async helpers.scan()` where the qualified callee's last segment sits
        // before `(`, and `stdin … -> shout(task)` connect targets). `run` is
        // not a keyword, so `run save()` paints only `save`. Keywords before `(`
        // (`catch (err)`, `recover (err)`) keep their keyword kind, and
        // declaration names keep their definition kind.
        for (let i = 0; i < significant.length - 1; i += 1) {
            const curr = significant[i];
            const next = significant[i + 1];
            if (
                curr.token.type === "identifier" &&
                annotated[curr.index].kind !== "keyword" &&
                annotated[curr.index].kind !== "definition" &&
                next.token.type === "symbol" &&
                next.token.value === "("
            ) {
                annotated[curr.index].kind = "identifier";
            }
        }

        // <channel_ref> -> def, def2 (route declaration)
        const routeLeftRef = consumeRef(0);
        const routeArrowAt = routeLeftRef ? routeLeftRef.endAt + 1 : -1;
        if (
            routeLeftRef &&
            significant[routeArrowAt] &&
            significant[routeArrowAt].token.type === "arrow"
        ) {
            for (let j = routeLeftRef.startAt; j <= routeLeftRef.endAt; j += 1) {
                if (significant[j].token.type === "identifier") {
                    annotated[significant[j].index].kind = "identifier";
                }
            }
            for (let j = routeArrowAt + 1; j < significant.length; j += 1) {
                if (significant[j].token.type === "identifier") {
                    annotated[significant[j].index].kind = "identifier";
                }
            }
        }

        markTypesAndConstants(annotated, significant, knownSymbols, declKw, declAt);

        if (firstValue === "send") {
            for (let i = 1; i < significant.length; i += 1) {
                if (significant[i].token.type === "arrow") {
                    if (significant[i + 1] && significant[i + 1].token.type === "identifier") {
                        annotated[significant[i + 1].index].kind = "identifier";
                    }
                    break;
                }
            }
        }

        return annotated;
    }

    const SCALAR_TYPES = new Set(["string", "number", "boolean"]);
    const ALL_CAPS = /^[A-Z][A-Z0-9_]+$/;

    /**
     * Paints type names, constants, and interpreter tags (mutates `annotated`).
     *
     * - `type Name =` declares a type; a declared name, an uppercase-first name
     *   after `:` / `[` / `returns` (or its `lib.` qualifier hop), and the
     *   `string` / `number` / `boolean` builtins in those positions are types.
     * - Top-level `const` names (and every use of them in the block) and any
     *   ALL_CAPS name (such as an `env { KEY }` key) are constants.
     * - An interpreter tag touching its quote (`python3\'\'\'`, `node\'…\'`) is
     *   painted like the quote it opens.
     */
    function markTypesAndConstants(annotated, significant, knownSymbols, declKw, declAt) {
        const repaintable = function (kind) {
            return kind === "plainIdentifier" || kind === "variable";
        };
        if (declKw === "type" && significant[declAt + 1] && significant[declAt + 1].token.type === "identifier") {
            annotated[significant[declAt].index].kind = "keyword";
            annotated[significant[declAt + 1].index].kind = "type";
        }
        for (let i = 0; i < significant.length; i += 1) {
            const entry = significant[i];
            const token = annotated[entry.index];
            if (entry.token.type !== "identifier") {
                continue;
            }
            const prev = significant[i - 1] ? significant[i - 1].token : null;
            const prevValue = prev ? prev.value : "";
            const afterDot = prevValue === "." && significant[i - 2] && annotated[significant[i - 2].index].kind === "qualifier";
            const called = significant[i + 1] && significant[i + 1].token.value === "(";
            // `lib.Source`: an uppercase-first member of an import alias, not called, is a type.
            if (afterDot && !called && /^[A-Z]/.test(entry.token.value) && !ALL_CAPS.test(entry.token.value)) {
                token.kind = "type";
                continue;
            }
            if (!repaintable(token.kind)) {
                continue;
            }
            const typePosition = prevValue === ":" || prevValue === "[" || prevValue === "returns" || afterDot;
            const value = entry.token.value;
            if (knownSymbols.typeNames.has(value) || (typePosition && (SCALAR_TYPES.has(value) || /^[A-Z]/.test(value) && !ALL_CAPS.test(value)))) {
                token.kind = "type";
            } else if (knownSymbols.constNames.has(value) || ALL_CAPS.test(value)) {
                token.kind = "constant";
            }
        }
        // Interpreter tag: an identifier immediately followed by a `\'` quote or `\'\'\'` fence.
        for (let i = 0; i < annotated.length - 1; i += 1) {
            const next = annotated[i + 1];
            if (
                annotated[i].type === "identifier" &&
                (next.type === "fence" || (next.type === "string" && next.value.charAt(0) === "'"))
            ) {
                annotated[i].kind = "string";
            }
        }
    }

    function collectJaiphSymbols(tokenLines) {
        const knownSymbols = {
            importAliases: new Set(),
            functionNames: new Set(),
            typeNames: new Set(),
            constNames: new Set()
        };

        tokenLines.forEach(function (tokens) {
            const significant = tokens
                .map(function (token, index) {
                    return { token: token, index: index };
                })
                .filter(function (entry) {
                    return entry.token.type !== "whitespace" && entry.token.type !== "comment";
                });

            if (significant.length === 0) {
                return;
            }

            const first = significant[0];
            const firstValue = first.token.type === "identifier" ? first.token.value : "";

            if (firstValue === "import") {
                for (let i = 1; i < significant.length - 1; i += 1) {
                    if (
                        significant[i].token.type === "identifier" &&
                        significant[i].token.value === "as" &&
                        significant[i + 1].token.type === "identifier"
                    ) {
                        knownSymbols.importAliases.add(significant[i + 1].token.value);
                        break;
                    }
                }
                return;
            }

            let declAt = 0;
            if (firstValue === "export" && significant[1] && significant[1].token.type === "identifier") {
                declAt = 1;
            }
            const declKw = significant[declAt] && significant[declAt].token.type === "identifier"
                ? significant[declAt].token.value
                : "";
            const declName = significant[declAt + 1] && significant[declAt + 1].token.type === "identifier"
                ? significant[declAt + 1].token.value
                : "";
            // `type Name =` anywhere, and a top-level (unindented) `const NAME`.
            if (declKw === "type" && declName) {
                knownSymbols.typeNames.add(declName);
            }
            if (declKw === "const" && declName && tokens[0] && tokens[0].type !== "whitespace") {
                knownSymbols.constNames.add(declName);
            }
            if (
                declKw === "script" &&
                significant[declAt + 1] &&
                significant[declAt + 1].token.type === "identifier"
            ) {
                knownSymbols.functionNames.add(significant[declAt + 1].token.value);
            }
        });

        return knownSymbols;
    }

    /**
     * Builds an AST-like representation for a full Jaiph code block.
     *
     * Args:
     *   raw: Full source block.
     * Returns:
     *   Array of line nodes with annotated tokens.
     */
    function parseJaiph(raw) {
        const state = { inString: false, inFence: false };
        const tokenLines = raw.split("\n").map(function (line) {
            return tokenizeJaiphLine(line, state);
        });
        const knownSymbols = collectJaiphSymbols(tokenLines);

        return tokenLines.map(function (tokens, lineIndex) {
            return {
                type: "line",
                lineNumber: lineIndex + 1,
                tokens: annotateJaiphTokens(tokens, knownSymbols)
            };
        });
    }

    /**
     * Renders one token to highlighted HTML.
     *
     * Args:
     *   token: Annotated token object.
     * Returns:
     *   HTML-safe token string.
     */
    function renderJaiphToken(token) {
        const value = escapeHTML(token.value);
        if (token.kind === "keyword") {
            return `<span class="ralph-keyword">${value}</span>`;
        }
        if (token.kind === "definition") {
            return `<span class="ralph-definition">${value}</span>`;
        }
        if (token.kind === "qualifier") {
            return `<span class="ralph-qualifier">${value}</span>`;
        }
        if (token.kind === "identifier") {
            return `<span class="ralph-identifier">${value}</span>`;
        }
        if (token.kind === "variable") {
            return `<span class="ralph-variable">${value}</span>`;
        }
        if (token.kind === "operator") {
            return `<span class="ralph-operator">${value}</span>`;
        }
        if (token.kind === "type") {
            return `<span class="ralph-type">${value}</span>`;
        }
        if (token.kind === "constant") {
            return `<span class="ralph-constant">${value}</span>`;
        }
        if (token.kind === "string") {
            return `<span class="ralph-string">${value}</span>`;
        }
        if (token.kind === "comment") {
            return `<span class="ralph-comment">${value}</span>`;
        }
        return value;
    }

    /**
     * Parses and renders Jaiph with line wrappers for numbering.
     *
     * Args:
     *   raw: Full Jaiph source block.
     * Returns:
     *   HTML string containing .code-line rows.
     */
    function highlightJaiphWithParser(raw) {
        const ast = parseJaiph(raw);
        return ast
            .map(function (lineNode) {
                const html = lineNode.tokens.map(renderJaiphToken).join("");
                return `<span class="code-line">${html || "&nbsp;"}</span>`;
            })
            .join("");
    }

    function highlightBashFragment(fragment) {
        let code = escapeHTML(fragment);
        const stringTokens = [];
        code = code.replace(/"([^"\\]|\\.)*"|'([^'\\]|\\.)*'/g, function (match) {
            const token = `___BSTR_${stringTokens.length}___`;
            stringTokens.push(match);
            return token;
        });

        code = code.replace(
            /\b(set|source|if|then|fi|local|return|export|function)\b/g,
            '<span class="ralph-keyword">$1</span>'
        );
        code = code.replace(
            /\$[A-Za-z_][A-Za-z0-9_]*/g,
            '<span class="ralph-identifier">$&</span>'
        );

        code = code.replace(/___BSTR_(\d+)___/g, function (_, idx) {
            return `<span class="ralph-string">${stringTokens[Number(idx)]}</span>`;
        });

        return code;
    }

    function highlightBashWithParser(raw) {
        return raw
            .split("\n")
            .map(function (line) {
                const trimmed = line.trim();
                if (!trimmed) {
                    return '<span class="code-line">&nbsp;</span>';
                }
                if (trimmed.startsWith("#")) {
                    return `<span class="code-line"><span class="ralph-comment">${escapeHTML(line)}</span></span>`;
                }
                const fnDeclMatch = line.match(/^(\s*)([A-Za-z_][A-Za-z0-9_]*)(\(\)\s*\{.*)$/);
                if (fnDeclMatch) {
                    const rendered =
                        escapeHTML(fnDeclMatch[1]) +
                        `<span class="ralph-definition">${fnDeclMatch[2]}</span>` +
                        highlightBashFragment(fnDeclMatch[3]);
                    return `<span class="code-line">${rendered}</span>`;
                }
                return `<span class="code-line">${highlightBashFragment(line)}</span>`;
            })
            .join("");
    }

    /**
     * Applies highlighting and line numbers to all pre/code blocks.
     *
     * Args:
     *   None.
     * Returns:
     *   None.
     */
    function highlightAll() {
        document.querySelectorAll("pre code").forEach(block => {
            if (block.matches(".static-highlight")) {
                const lines = block.querySelectorAll(".code-line");
                block.dataset.copySource =
                    lines.length > 0
                        ? Array.from(lines)
                              .map(function (el) {
                                  return el.textContent;
                              })
                              .join("\n")
                        : block.textContent;
                return;
            }
            if (block.matches(".jaiph-run")) {
                block.dataset.copySource = block.textContent;
                // Markdown/Rouge end the block with a newline; rendering it
                // would add an ugly empty final row.
                const html = block.innerHTML.replace(/\n+$/, "");
                block.innerHTML = html
                    .split("\n")
                    .map(function (line) {
                        return `<span class="code-line">${line || "&nbsp;"}</span>`;
                    })
                    .join("");
                return;
            }
            // Keep the trailing newline in copySource (nicer for pasting) but
            // drop it for rendering so listings don't end with an empty row.
            block.dataset.copySource = block.textContent;
            const raw = block.textContent.replace(/\n+$/, "");
            const isJaiphBlock = block.matches(".language-ralph, .language-jaiph, .language-jh");
            const isBashBlock = block.matches(".language-bash");
            const rendered = isJaiphBlock
                ? highlightJaiphWithParser(raw)
                : isBashBlock
                    ? highlightBashWithParser(raw)
                    : raw
                        .split("\n")
                        .map(function (line) {
                            return `<span class="code-line">${escapeHTML(line) || "&nbsp;"}</span>`;
                        })
                        .join("");
            block.innerHTML = rendered;
        });
    }

    function legacyCopyText(text) {
        const textArea = document.createElement("textarea");
        textArea.value = text;
        textArea.setAttribute("readonly", "");
        textArea.style.position = "fixed";
        textArea.style.top = "-9999px";
        textArea.style.left = "-9999px";
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        let copied = false;
        try {
            copied = document.execCommand("copy");
        } catch (_) {
            copied = false;
        }
        document.body.removeChild(textArea);
        return copied;
    }

    async function writeTextToClipboard(text) {
        if (
            window.isSecureContext &&
            navigator.clipboard &&
            typeof navigator.clipboard.writeText === "function"
        ) {
            await navigator.clipboard.writeText(text);
            return true;
        }
        return legacyCopyText(text);
    }

    async function copyCodeFromBlock(button, block) {
        const originalLabel = button.textContent;
        const copySource = block.dataset.copySource != null ? block.dataset.copySource : (block.textContent || "");
        try {
            const copied = await writeTextToClipboard(copySource);
            button.textContent = copied ? "Copied!" : "Copy failed";
        } catch (error) {
            button.textContent = legacyCopyText(copySource) ? "Copied!" : "Copy failed";
        }
        window.setTimeout(function () {
            button.textContent = originalLabel;
        }, 1400);
    }

    function attachCopyButtons() {
        document.querySelectorAll("pre").forEach(function (pre) {
            const block = pre.querySelector("code");
            if (!block || block.matches(".jaiph-run")) {
                return;
            }
            let wrapper = pre.parentElement;
            if (!wrapper || !wrapper.classList.contains("code-block-wrap")) {
                wrapper = document.createElement("div");
                wrapper.className = "code-block-wrap";
                pre.parentNode.insertBefore(wrapper, pre);
                wrapper.appendChild(pre);
            }
            if (wrapper.querySelector(".copy-code-button")) {
                return;
            }
            const button = document.createElement("button");
            button.type = "button";
            button.className = "copy-code-button";
            button.textContent = "Copy";
            button.addEventListener("click", function () {
                copyCodeFromBlock(button, block);
            });
            wrapper.appendChild(button);
        });
    }

    /**
     * True when the visitor is on Windows. Prefers the modern
     * navigator.userAgentData.platform, falling back to navigator.platform.
     */
    function isWindowsPlatform() {
        var platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
        return /win/i.test(platform);
    }

    /**
     * Toggles the visible platform variant (posix / windows) across every
     * panel in the install card, and reflects the choice on the switch buttons.
     * The landing page shows only the *other* platform as a top-right link
     * (the active button is hidden via CSS).
     */
    function setOsVariant(root, os) {
        root.setAttribute("data-os", os);
        root.querySelectorAll(".os-switch-button").forEach(function (button) {
            button.classList.toggle("is-active", button.getAttribute("data-os") === os);
        });
        root.querySelectorAll(".os-variant").forEach(function (variant) {
            variant.classList.toggle("is-active", variant.getAttribute("data-os") === os);
        });
    }

    /**
     * Wires the platform switch in the install card and auto-selects Windows
     * for Windows visitors. The control is a single "other OS" link; non-Windows
     * visitors keep the static POSIX default with no layout shift.
     */
    function attachOsSwitch() {
        var root = document.querySelector("section.try-it-out .card");
        if (!root || root.querySelectorAll(".os-variant").length === 0) {
            return;
        }
        root.querySelectorAll(".os-switch-button").forEach(function (button) {
            button.addEventListener("click", function () {
                var os = button.getAttribute("data-os");
                if (os) {
                    setOsVariant(root, os);
                }
            });
        });
        if (isWindowsPlatform()) {
            setOsVariant(root, "windows");
        }
    }

    /** The tab group an element belongs to: its nearest .code-tabs, else its card. */
    function tabScope(el) {
        const group = el.parentElement && el.parentElement.closest(".code-tabs");
        return group || el.closest(".card");
    }

    function attachCodeTabs() {
        const buttons = document.querySelectorAll(".code-tab-button");
        buttons.forEach(function (button) {
            button.addEventListener("click", function () {
                const target = button.getAttribute("data-target");
                if (!target) {
                    return;
                }

                // A .code-tabs group scopes its own tabs, so several groups can
                // share one card (docs/execution-flow.md has one per example), and
                // a group can sit inside another group's panel (the Graph and
                // Output tabs inside each landing-page sample).
                const root = tabScope(button);
                if (!root) {
                    return;
                }

                root.querySelectorAll(".code-tab-button").forEach(function (btn) {
                    if (tabScope(btn) === root) {
                        btn.classList.toggle("is-active", btn === button);
                    }
                });

                root.querySelectorAll(".code-tab-panel").forEach(function (panel) {
                    if (tabScope(panel) === root) {
                        panel.classList.toggle("is-active", panel.getAttribute("data-panel") === target);
                    }
                });
            });
        });
    }

    /**
     * True when any node is an element or non-whitespace text. Whitespace-only
     * text nodes (e.g. the newline between an h1 and the first h2) must not
     * count as content, or pages without an intro paragraph render an empty card.
     */
    function hasVisibleContent(nodes) {
        for (var i = 0; i < nodes.length; i++) {
            var node = nodes[i];
            if (node.nodeType === 1) {
                return true;
            }
            if (node.nodeType === 3 && node.textContent.trim() !== "") {
                return true;
            }
        }
        return false;
    }

    /**
     * Restructures doc-sections content so that:
     * - h1 stays unwrapped; any content below it until the first h2 is wrapped in a .card.
     * - Each h2 sits outside a .card, with its section content inside.
     * Cards with no visible content are dropped entirely.
     */
    function restructureDocSections() {
        var container = document.querySelector(".doc-sections");
        if (!container) {
            return;
        }

        var children = Array.prototype.slice.call(container.childNodes);
        var fragment = document.createDocumentFragment();

        var heroNodes = [];
        var currentCard = null;
        var inHero = true;

        for (var i = 0; i < children.length; i++) {
            var child = children[i];

            if (child.nodeType === 1 && child.tagName === "H2") {
                inHero = false;
                if (currentCard && hasVisibleContent(currentCard.childNodes)) {
                    fragment.appendChild(currentCard);
                }
                fragment.appendChild(child);
                currentCard = document.createElement("div");
                currentCard.className = "card";
            } else if (inHero) {
                heroNodes.push(child);
            } else {
                if (!currentCard) {
                    currentCard = document.createElement("div");
                    currentCard.className = "card";
                }
                currentCard.appendChild(child);
            }
        }

        if (currentCard && hasVisibleContent(currentCard.childNodes)) {
            fragment.appendChild(currentCard);
        }

        container.innerHTML = "";
        if (heroNodes.length > 0) {
            var heroH1 = null;
            for (var h = 0; h < heroNodes.length; h++) {
                if (heroNodes[h].nodeType === 1 && heroNodes[h].tagName === "H1") {
                    heroH1 = heroNodes[h];
                    break;
                }
            }
            if (heroH1) {
                container.appendChild(heroH1);
            }
            var rest = [];
            for (var r = 0; r < heroNodes.length; r++) {
                if (heroNodes[r] !== heroH1) {
                    rest.push(heroNodes[r]);
                }
            }
            if (hasVisibleContent(rest)) {
                var heroCard = document.createElement("div");
                heroCard.className = "card";
                for (var j = 0; j < rest.length; j++) {
                    heroCard.appendChild(rest[j]);
                }
                container.appendChild(heroCard);
            }
        }
        container.appendChild(fragment);
    }

    /**
     * Wraps each table in .doc-sections (and .doc-content) in a scroll container
     * so wide tables don't expand the card on mobile.
     */
    function wrapTablesInScrollContainer() {
        var containers = document.querySelectorAll(".doc-sections .card, .doc-content");
        containers.forEach(function (container) {
            if (!container) {
                return;
            }
            var tables = container.querySelectorAll(":scope > table");
            tables.forEach(function (table) {
                if (table.parentElement.classList.contains("table-scroll")) {
                    return;
                }
                var wrapper = document.createElement("div");
                wrapper.className = "table-scroll";
                table.parentNode.insertBefore(wrapper, table);
                wrapper.appendChild(table);
            });
        });
    }

    /**
     * Every second, pick one random paragraph in .comparison-col and toggle class "distinct".
     */
    function startComparisonDistinctPulse() {
        window.setInterval(function () {
            var list = document.querySelectorAll(".comparison-col p");
            if (list.length === 0) {
                return;
            }
            var idx = Math.floor(Math.random() * list.length);
            list[idx].classList.toggle("distinct");
        }, 1000);
    }

    /* ── Theme toggle ── */

    function getThemeIcon(theme) {
        // Sun for dark mode (click to go light), moon for light mode (click to go dark)
        return theme === "dark" ? "\u2600\uFE0F" : "\uD83C\uDF19";
    }

    function updateThemeIcons(theme) {
        var icons = document.querySelectorAll(".theme-toggle-icon");
        for (var i = 0; i < icons.length; i++) {
            icons[i].textContent = getThemeIcon(theme);
        }
    }

    function getCurrentTheme() {
        return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    }

    function setTheme(theme) {
        if (theme === "dark") {
            document.documentElement.setAttribute("data-theme", "dark");
        } else {
            document.documentElement.removeAttribute("data-theme");
        }
        localStorage.setItem("jaiph-theme", theme);
        updateThemeIcons(theme);

        var metaLight = document.querySelector('meta[name="theme-color"]:not([media])');
        var metaDark = document.querySelector('meta[name="theme-color"][media]');
        if (metaLight) metaLight.setAttribute("content", theme === "dark" ? "#1f2a37" : "#6b7280");
        if (metaDark) metaDark.setAttribute("content", theme === "dark" ? "#1f2a37" : "#1f2a37");
    }

    function attachDocsNavToggle() {
        var toggle = document.querySelector(".docs-nav-toggle");
        var panel = document.getElementById("docs-nav-panel");
        if (!toggle || !panel) {
            return;
        }

        function setOpen(open) {
            toggle.setAttribute("aria-expanded", open ? "true" : "false");
            if (open) {
                panel.removeAttribute("hidden");
            } else {
                panel.setAttribute("hidden", "");
            }
        }

        toggle.addEventListener("click", function (e) {
            e.stopPropagation();
            var open = toggle.getAttribute("aria-expanded") === "true";
            setOpen(!open);
        });

        document.addEventListener("click", function () {
            setOpen(false);
        });

        panel.addEventListener("click", function (e) {
            e.stopPropagation();
        });

        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") {
                setOpen(false);
                toggle.focus();
            }
        });
    }

    /**
     * Landing logo: large and centred at the top, then smaller, further left
     * and more transparent as the page scrolls, gone after a short scroll.
     * The eye + Jaiph link on the left stays put, transparent through the
     * first half of the scroll, then fading in.
     */
    function attachLandingLogo() {
        if (!document.body.classList.contains("landing")) {
            return;
        }
        var logo = document.querySelector(".top-nav-logo-landing");
        var home = document.querySelector(".landing-home");
        if (!logo || !home) {
            return;
        }
        var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        var distance = 160;
        var drift = 0;
        var ticking = false;

        function measureDrift() {
            document.body.style.setProperty("--logo-scroll", "0");
            var logoBox = logo.getBoundingClientRect();
            var homeBox = home.getBoundingClientRect();
            var logoCentre = logoBox.left + logoBox.width / 2;
            var targetCentre = homeBox.right + 8 + logoBox.width * 0.18;
            drift = Math.max(0, logoCentre - targetCentre);
            logo.style.setProperty("--logo-drift", drift + "px");
        }

        function apply() {
            ticking = false;
            var progress = Math.min(1, Math.max(0, (window.scrollY || 0) / distance));
            document.body.style.setProperty("--logo-scroll", String(progress));
            var gone = progress >= 1;
            logo.classList.toggle("is-gone", gone);
            if (gone) {
                logo.setAttribute("aria-hidden", "true");
                logo.setAttribute("tabindex", "-1");
            } else {
                logo.removeAttribute("aria-hidden");
                logo.removeAttribute("tabindex");
            }
            if (reduce) {
                logo.style.setProperty("--logo-drift", "0px");
            }
        }

        function onScroll() {
            if (!ticking) {
                ticking = true;
                window.requestAnimationFrame(apply);
            }
        }

        measureDrift();
        apply();
        // Light and dark mode each show their own image; re-measure when either loads.
        var imgs = logo.querySelectorAll("img");
        for (var i = 0; i < imgs.length; i++) {
            if (!imgs[i].complete) {
                imgs[i].addEventListener("load", function () {
                    measureDrift();
                    apply();
                });
            }
        }
        window.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("resize", function () {
            measureDrift();
            apply();
        });
    }

    function attachThemeToggle() {
        var theme = getCurrentTheme();
        updateThemeIcons(theme);

        var buttons = document.querySelectorAll(".theme-toggle, .doc-theme-toggle");
        for (var i = 0; i < buttons.length; i++) {
            buttons[i].addEventListener("click", function () {
                setTheme(getCurrentTheme() === "dark" ? "light" : "dark");
            });
        }
    }

    // Auto-run on DOM ready (browser only; skipped under Node so the highlighter
    // can be imported and unit-tested without a DOM).
    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", function () {
                restructureDocSections();
                wrapTablesInScrollContainer();
                startComparisonDistinctPulse();
                highlightAll();
                attachCopyButtons();
                attachCodeTabs();
                attachOsSwitch();
                attachDocsNavToggle();
                attachThemeToggle();
                attachLandingLogo();
            });
        } else {
            restructureDocSections();
            wrapTablesInScrollContainer();
            startComparisonDistinctPulse();
            highlightAll();
            attachCopyButtons();
            attachCodeTabs();
            attachOsSwitch();
            attachDocsNavToggle();
            attachThemeToggle();
            attachLandingLogo();
        }
    }

    // Expose the pure highlighter to Node test runners; harmless in the browser
    // (no CommonJS `module`).
    if (typeof module !== "undefined" && module.exports) {
        module.exports = { highlightJaiphWithParser: highlightJaiphWithParser };
    }

})();
