// Terminal-safe filter for untrusted text printed to the operator's terminal.
//
// Model output, and serve/MCP caller arguments, reach `jaiph`'s stderr/stdout as
// raw bytes. Left intact, embedded terminal control sequences can rewrite or hide
// earlier lines (for example a FAIL line), disguise a hyperlink, report the
// window title, or overwrite the system clipboard (OSC 52). `filterTerminalText`
// removes every escape-introduced sequence and stray control byte before the text
// is colorized and printed, leaving only newline, tab, and ordinary text.
//
// It is NOT applied to the workflow return value written to a non-TTY stdout
// (a pipe or file): scripts consume those bytes and must receive them verbatim.
//
// This lives in the runtime (layer 3) because one operator-terminal sink -- the
// typed-prompt parse-error `Last line` in `schema-extract.ts` -- is inside the
// runtime; the CLI (layer 4) reuses it through the runtime public entry
// (`src/runtime/index.ts`) rather than the runtime reaching up into CLI.

// OSC / DCS / APC / PM / SOS: an introducer then a string terminated by BEL
// (U+0007) or ST (ESC backslash, or the 8-bit C1 ST U+009C). Non-greedy so
// adjacent sequences -- the open/close pair of an OSC 8 hyperlink, say -- are
// each removed on their own and the visible label text between them is kept.
const STRING_SEQUENCE =
  /(?:\x1b[\]P^_X]|[\x9d\x90\x9e\x9f\x98])[\s\S]*?(?:\x07|\x1b\x5c|\x9c)/g;

// CSI: ESC `[` (7-bit) or the 8-bit C1 CSI U+009B, then parameter / intermediate
// bytes (U+0020-U+003F) and any final byte (U+0040-U+007E).
const CSI_SEQUENCE = /(?:\x1b\[|\x9b)[\x20-\x3f]*[\x40-\x7e]/g;

// Any other ESC-introduced sequence (for example ESC M, or a charset select
// ESC `(` B): ESC, optional intermediate bytes, one final byte.
const ESC_SEQUENCE = /\x1b[\x20-\x2f]*[\x30-\x7e]/g;

/**
 * Strip terminal control sequences and stray control bytes from untrusted text.
 *
 * Removes CSI / OSC / DCS / APC / PM / SOS sequences (7-bit ESC-introduced and
 * 8-bit C1-introduced), any remaining C1 controls (U+0080-U+009F), and C0
 * controls other than newline and tab. A bare CR (or CRLF) is normalized to a
 * newline rather than dropped. Ordinary Unicode text, newlines, and tabs pass
 * through unchanged. The trailing C0 sweep removes any ESC (U+001B) left by a
 * malformed sequence, so no 0x1B byte can survive.
 */
export function filterTerminalText(text: string): string {
  let s = text.replace(STRING_SEQUENCE, "");
  s = s.replace(CSI_SEQUENCE, "");
  s = s.replace(ESC_SEQUENCE, "");
  // Lone C1 controls: an 8-bit introducer with no complete sequence, or an
  // 8-bit SGR byte.
  s = s.replace(/[\x80-\x9f]/g, "");
  // Normalize carriage returns to newlines before the C0 sweep removes them --
  // a bare CR alone moves the cursor to the line start and would overwrite the
  // progress-tree prefix.
  s = s.replace(/\x0d\x0a/g, "\x0a").replace(/\x0d/g, "\x0a");
  // C0 controls other than tab (U+0009) and newline (U+000A); this also removes
  // any ESC (U+001B) a malformed sequence left behind.
  s = s.replace(/[\x00-\x08\x0b-\x1f]/g, "");
  return s;
}
