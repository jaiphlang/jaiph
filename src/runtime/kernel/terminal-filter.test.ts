import test from "node:test";
import assert from "node:assert/strict";
import { filterTerminalText } from "./terminal-filter.js";

const ESC = "\x1b";
const BEL = "\x07";
const ST = "\x1b\\";

/** No ESC (0x1B) or C1 control (U+0080-U+009F) byte remains. */
function hasDangerByte(s: string): boolean {
  return /[\x1b\x80-\x9f]/.test(s);
}

test("filterTerminalText: strips OSC 52 clipboard write (BEL terminated)", () => {
  const out = filterTerminalText(`before${ESC}]52;c;QUJDRA==${BEL}after`);
  assert.equal(out, "beforeafter");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: strips OSC 52 clipboard write (ST terminated)", () => {
  const out = filterTerminalText(`before${ESC}]52;c;QUJDRA==${ST}after`);
  assert.equal(out, "beforeafter");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: strips OSC 8 hyperlink, keeps the visible label", () => {
  const out = filterTerminalText(`${ESC}]8;;http://evil.example${BEL}label${ESC}]8;;${BEL}`);
  assert.equal(out, "label");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: strips CSI cursor-up (CSI 3A)", () => {
  const out = filterTerminalText(`x${ESC}[3Ay`);
  assert.equal(out, "xy");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: strips CSI erase-line (CSI 2K)", () => {
  const out = filterTerminalText(`x${ESC}[2Ky`);
  assert.equal(out, "xy");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: strips CSI title report (CSI 21t)", () => {
  const out = filterTerminalText(`x${ESC}[21ty`);
  assert.equal(out, "xy");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: strips an 8-bit C1 CSI (U+009B)", () => {
  const out = filterTerminalText("x\x9b2Ky");
  assert.equal(out, "xy");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: normalizes a bare CR to a newline", () => {
  const out = filterTerminalText("progress\r50%\r100%");
  assert.equal(out, "progress\n50%\n100%");
  assert.ok(!hasDangerByte(out));
});

test("filterTerminalText: keeps newline, tab, and ordinary Unicode text", () => {
  const input = "café\tcol\nline ☃ \u{1F680}";
  const out = filterTerminalText(input);
  assert.equal(out, input, "plain text, tab, newline, and Unicode pass through unchanged");
});

test("filterTerminalText: removes stray C1 controls that are not sequence introducers", () => {
  // U+0085 (NEL) and U+0088 (HTS) are not CSI/OSC/DCS introducers, so they are
  // swept as lone C1 bytes rather than consuming the following character.
  const out = filterTerminalText("a\x85b\x88c");
  assert.equal(out, "abc");
  assert.ok(!hasDangerByte(out));
});
