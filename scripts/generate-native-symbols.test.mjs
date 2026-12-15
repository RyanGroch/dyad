import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  generateSymbolStore,
  parseModuleLine,
} from "./generate-native-symbols.mjs";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dyad-native-symbols-"));
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
}

// Stands in for dump_syms: one debug id per PDB name.
const IDS = {
  "conpty.pdb": "0F1E2D3C4B5A69788796A5B4C3D2E1F01",
  "conpty_console_list.pdb": "A1B2C3D4E5F60718293A4B5C6D7E8F902",
};
function fakeDumpSyms(pdb) {
  const name = path.basename(pdb);
  return `MODULE windows x86_64 ${IDS[name]} ${name}\nFUNC 1000 10 0 f\n`;
}

test("parses the MODULE line, keeping spaces in the debug file", () => {
  assert.deepEqual(
    parseModuleLine(
      "MODULE mac arm64 4c4c44d055553144a1fe2a4f63e403b30 Electron Framework\nFILE 0 x\n",
    ),
    {
      debugId: "4C4C44D055553144A1FE2A4F63E403B30",
      debugFile: "Electron Framework",
    },
  );
  assert.equal(parseModuleLine("FUNC 1000 10 0 f\n"), null);
});

test("writes each PDB's symbols in the symbol server layout", () => {
  const input = tempDir();
  const output = tempDir();
  touch(path.join(input, "node-pty/build/Release/conpty.pdb"));
  touch(path.join(input, "node-pty/build/Release/conpty_console_list.pdb"));
  // A second copy of the same module (same debug id) is written once.
  touch(path.join(input, "node-pty/prebuilds/win32-x64/conpty.pdb"));

  const written = generateSymbolStore({
    inputDir: input,
    outputDir: output,
    dumpSyms: fakeDumpSyms,
  });

  assert.deepEqual(written.map((f) => path.relative(output, f)).sort(), [
    path.join("conpty.pdb", IDS["conpty.pdb"], "conpty.sym"),
    path.join(
      "conpty_console_list.pdb",
      IDS["conpty_console_list.pdb"],
      "conpty_console_list.sym",
    ),
  ]);
  assert.match(
    fs.readFileSync(
      path.join(output, "conpty.pdb", IDS["conpty.pdb"], "conpty.sym"),
      "utf8",
    ),
    /^MODULE windows x86_64 /,
  );
});

test("fails when there is nothing to convert", () => {
  assert.throws(
    () =>
      generateSymbolStore({
        inputDir: tempDir(),
        outputDir: tempDir(),
        dumpSyms: fakeDumpSyms,
      }),
    /No \.pdb files found/,
  );
});

test("rejects output without a MODULE line or with an unsafe name", () => {
  const input = tempDir();
  touch(path.join(input, "conpty.pdb"));
  assert.throws(
    () =>
      generateSymbolStore({
        inputDir: input,
        outputDir: tempDir(),
        dumpSyms: () => "garbage\n",
      }),
    /no MODULE line/,
  );
  assert.throws(
    () =>
      generateSymbolStore({
        inputDir: input,
        outputDir: tempDir(),
        dumpSyms: () => "MODULE windows x86_64 ABC ../evil.pdb\n",
      }),
    /Unexpected debug identity/,
  );
});
