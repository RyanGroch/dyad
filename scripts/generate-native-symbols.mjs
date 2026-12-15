// Convert Windows debug files (PDBs) into a Breakpad symbol store, so crash
// tooling can name frames in Dyad's native modules. Release CI runs this on
// the node-pty PDBs that packaging keeps aside (DYAD_NATIVE_DEBUG_FILES_DIR,
// see src/lib/packaging_cleanup.ts) and uploads the result to the store that
// scripts/resolve-crash-frames.mjs and scripts/symbolicate-dump.mjs read
// (DYAD_SYMBOL_URL in breakpad-symbol-url.mjs).
//
// Usage:
//   node scripts/generate-native-symbols.mjs <debug-files-dir> <store-dir>
//
// Every .pdb under <debug-files-dir> is converted with Mozilla's dump_syms
// (cargo install dump_syms), or the binary DUMP_SYMS names. A PDB's .sym file
// is written to <store-dir>/<debug file>/<debug id>/<name>.sym, the layout a
// Breakpad symbol server uses, so the store can be copied to one as is.
// Exits nonzero when no PDB is found or any conversion fails: a release
// whose modules cannot be symbolicated should not pass silently.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { breakpadSymFileName } from "./breakpad-symbol-url.mjs";

// "MODULE <os> <arch> <debug id> <debug file>", the first line of every .sym
// file. The debug file is the rest of the line and may contain spaces.
export function parseModuleLine(symText) {
  const firstLine = symText.slice(0, symText.indexOf("\n") >>> 0).trimEnd();
  const match = /^MODULE (\S+) (\S+) ([0-9A-Fa-f]+) (.+)$/.exec(firstLine);
  if (!match) {
    return null;
  }
  return { debugId: match[3].toUpperCase(), debugFile: match[4] };
}

// Used as path segments, so only plain file names are accepted.
function isSafeSegment(segment) {
  return (
    /^[A-Za-z0-9()., _-]+$/.test(segment) && segment !== "." && segment !== ".."
  );
}

function listPdbs(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.pdb$/i.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

// dumpSyms(pdbPath) returns the .sym text or throws. Returns the store paths
// written.
export function generateSymbolStore({ inputDir, outputDir, dumpSyms }) {
  const pdbs = listPdbs(inputDir);
  if (pdbs.length === 0) {
    throw new Error(`No .pdb files found under ${inputDir}`);
  }
  const written = new Set();
  for (const pdb of pdbs) {
    const symText = dumpSyms(pdb);
    const module = parseModuleLine(symText);
    if (!module) {
      throw new Error(`dump_syms output for ${pdb} has no MODULE line`);
    }
    const { debugFile, debugId } = module;
    if (!isSafeSegment(debugFile) || !isSafeSegment(debugId)) {
      throw new Error(
        `Unexpected debug identity "${debugFile}" ${debugId} for ${pdb}`,
      );
    }
    const target = path.join(
      outputDir,
      debugFile,
      debugId,
      breakpadSymFileName(debugFile),
    );
    // The same module can sit in several places (a prebuild and a rebuild of
    // the same file); its debug id makes the copies interchangeable.
    if (written.has(target)) {
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, symText);
    written.add(target);
  }
  return [...written];
}

function runDumpSyms(pdb) {
  const binary = process.env.DUMP_SYMS ?? "dump_syms";
  const result = spawnSync(binary, [pdb], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(
      `Cannot run ${binary} (${result.error.code ?? result.error.message}). Install it with: cargo install dump_syms`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `${binary} failed for ${pdb} (exit ${result.status}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [inputDir, outputDir] = process.argv.slice(2);
  if (!inputDir || !outputDir) {
    console.error(
      "Usage: node scripts/generate-native-symbols.mjs <debug-files-dir> <store-dir>",
    );
    process.exit(1);
  }
  try {
    const written = generateSymbolStore({
      inputDir,
      outputDir,
      dumpSyms: runDumpSyms,
    });
    for (const file of written) {
      console.log(path.relative(outputDir, file));
    }
    console.log(`Wrote ${written.length} symbol files to ${outputDir}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
