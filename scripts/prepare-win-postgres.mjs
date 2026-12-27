#!/usr/bin/env node
/**
 * Prepares portable Windows x64 PostgreSQL server binaries inside
 * `src-tauri/resources/postgres/` before building ArkaPOS-Server.exe.
 *
 * Offline-first priority:
 * 1. If all essential executables already exist in `src-tauri/resources/postgres/bin/`,
 *    verifies them and exits immediately with zero internet access.
 * 2. Checks local zip archives (`ARKA_PG_ZIP_PATH`, `src-tauri/resources/postgres/`,
 *    `src-tauri/resources/`, `scripts/cache/`, and project root) for `postgresql-*.zip`.
 * 3. Only if neither local binaries nor a local zip exist (and `ARKA_OFFLINE=1` /
 *    `SKIP_PG_DOWNLOAD=1` are not set), downloads official EnterpriseDB PostgreSQL 16.
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const targetPgDir = path.join(projectRoot, 'src-tauri', 'resources', 'postgres');
const targetBinDir = path.join(targetPgDir, 'bin');

const REQUIRED_BINS = ['initdb.exe', 'pg_ctl.exe', 'postgres.exe', 'psql.exe', 'pg_dump.exe'];

const DEFAULT_PG_URL =
  process.env.ARKA_PG_ZIP_URL ||
  'https://get.enterprisedb.com/postgresql/postgresql-16.6-1-windows-x64-binaries.zip';

function getMissingBins(binDir) {
  return REQUIRED_BINS.filter((exe) => !fs.existsSync(path.join(binDir, exe)));
}

function warnIfVcRuntimeMissing(binDir) {
  const vcDlls = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'];
  const missing = vcDlls.filter((dll) => !fs.existsSync(path.join(binDir, dll)));
  if (missing.length > 0) {
    console.warn(
      `[Arka PG Bundler] Note: Missing ${missing.join(', ')} in ${binDir}. Target Windows machines without VC++ 2015-2022 Redistributable should have these DLLs or the offline redistributable installed.`
    );
  }
}

function findLocalPostgresZip() {
  const explicitPath = (process.env.ARKA_PG_ZIP_PATH || '').trim();
  if (explicitPath) {
    const resolved = path.isAbsolute(explicitPath) ? explicitPath : path.resolve(projectRoot, explicitPath);
    if (fs.existsSync(resolved)) return resolved;
    console.warn(`[Arka PG Bundler] ARKA_PG_ZIP_PATH does not exist: ${resolved}`);
  }

  const searchDirs = [
    targetPgDir,
    path.join(projectRoot, 'src-tauri', 'resources'),
    path.join(projectRoot, 'scripts', 'cache'),
    projectRoot
  ];

  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir);
      const match = entries
        .filter((name) => /^postgresql-.*windows.*\.zip$/i.test(name) || /^postgres.*\.zip$/i.test(name))
        .sort()
        .reverse()[0];
      if (match) {
        return path.join(dir, match);
      }
    } catch {}
  }

  return null;
}

async function downloadFile(url, destPath) {
  console.log(`[Arka PG Bundler] Downloading PostgreSQL 16 Windows x64 portable binaries...`);
  console.log(`[Arka PG Bundler] Source: ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  const arrayBuf = await res.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(arrayBuf));
  console.log(`[Arka PG Bundler] Downloaded ${(arrayBuf.byteLength / (1024 * 1024)).toFixed(1)} MB.`);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function extractArchive(zipPath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  console.log(`[Arka PG Bundler] Extracting archive: ${zipPath}`);
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`
      ],
      { stdio: 'inherit' }
    );
  } else {
    execFileSync('unzip', ['-q', zipPath, '-d', extractDir], { stdio: 'inherit' });
  }
}

function resolvePgsqlRoot(extractDir) {
  const standard = path.join(extractDir, 'pgsql');
  if (fs.existsSync(path.join(standard, 'bin', 'initdb.exe'))) return standard;
  if (fs.existsSync(path.join(extractDir, 'bin', 'initdb.exe'))) return extractDir;
  for (const entry of fs.readdirSync(extractDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extractDir, entry.name);
    if (fs.existsSync(path.join(candidate, 'bin', 'initdb.exe'))) return candidate;
  }
  return null;
}

async function main() {
  const missingExisting = getMissingBins(targetBinDir);
  if (missingExisting.length === 0) {
    console.log(`[Arka PG Bundler] Portable PostgreSQL binaries already verified (offline ready) at: ${targetPgDir}`);
    warnIfVcRuntimeMissing(targetBinDir);
    return;
  }

  if (fs.existsSync(targetBinDir)) {
    console.warn(`[Arka PG Bundler] Incomplete binaries in ${targetBinDir}. Missing: ${missingExisting.join(', ')}`);
  }

  const localZip = findLocalPostgresZip();
  const offlineOnly = process.env.ARKA_OFFLINE === '1' || process.env.SKIP_PG_DOWNLOAD === '1';

  if (!localZip && offlineOnly) {
    console.error('[Arka PG Bundler] Offline mode active and no local PostgreSQL 16 Windows x64 archive was found.');
    console.error('Place postgresql-16.x-windows-x64-binaries.zip in scripts/cache/ or src-tauri/resources/, or extract bin/, lib/, share/ into src-tauri/resources/postgres/.');
    process.exit(1);
  }

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'arka-pg-'));
  const zipPath = localZip || path.join(tmpBase, 'postgres-win-x64.zip');
  const extractDir = path.join(tmpBase, 'extracted');

  try {
    if (localZip) {
      console.log(`[Arka PG Bundler] Using local offline archive: ${localZip}`);
    } else {
      await downloadFile(DEFAULT_PG_URL, zipPath);
    }

    extractArchive(zipPath, extractDir);

    const pgsqlRoot = resolvePgsqlRoot(extractDir);
    if (!pgsqlRoot) {
      throw new Error('Extracted archive did not contain expected bin/initdb.exe');
    }

    // Copy ONLY essential runtime folders (bin, lib, share) - omit pgAdmin4, doc, include, symbols, StackBuilder
    fs.mkdirSync(targetPgDir, { recursive: true });
    for (const sub of ['bin', 'lib', 'share']) {
      const srcSub = path.join(pgsqlRoot, sub);
      if (fs.existsSync(srcSub)) {
        console.log(`[Arka PG Bundler] Packing essential folder: ${sub}/`);
        copyDirRecursive(srcSub, path.join(targetPgDir, sub));
      }
    }

    // Remove unnecessary GUI tools from bin if any exist
    for (const unused of ['pgAdmin4.exe', 'stackbuilder.exe']) {
      const p = path.join(targetBinDir, unused);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }

    const stillMissing = getMissingBins(targetBinDir);
    if (stillMissing.length > 0) {
      throw new Error(`Bundled PostgreSQL is missing required binaries: ${stillMissing.join(', ')}`);
    }

    warnIfVcRuntimeMissing(targetBinDir);
    console.log(`[Arka PG Bundler] SUCCESS! Portable PostgreSQL 16 is bundled and verified in ${targetPgDir}`);
  } catch (err) {
    console.error(`[Arka PG Bundler] Failed preparing PostgreSQL binaries: ${err.message}`);
    console.error('Offline tip: Copy postgresql-16.6-1-windows-x64-binaries.zip into scripts/cache/ or src-tauri/resources/, or set ARKA_PG_ZIP_PATH, or extract bin/, lib/, share/ into src-tauri/resources/postgres/.');
    process.exit(1);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

main();
