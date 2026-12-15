#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = process.cwd();
const [mode, rawVersion] = process.argv.slice(2);

function usage() {
  console.error('用法: node scripts/version.mjs <check|set> <x.y.z|vx.y.z>');
  process.exit(2);
}

if (!['check', 'set'].includes(mode ?? '') || !rawVersion) usage();

const version = rawVersion.replace(/^v/, '');
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/.test(version)) {
  console.error(`无效版本号: ${rawVersion}`);
  process.exit(2);
}

const packageJsonPath = path.join(root, 'package.json');
const packageLockPath = path.join(root, 'package-lock.json');
const tauriConfigPath = path.join(root, 'src-tauri', 'tauri.conf.json');
const cargoTomlPath = path.join(root, 'src-tauri', 'Cargo.toml');
const cargoLockPath = path.join(root, 'src-tauri', 'Cargo.lock');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function cargoTomlVersion(text) {
  const packageSection = text.split('[build-dependencies]')[0] ?? text;
  return packageSection.match(/^version\s*=\s*"([^"]+)"$/m)?.[1] ?? null;
}

function cargoLockVersion(text) {
  return text.match(/\[\[package\]\]\nname\s*=\s*"hnstockview"\nversion\s*=\s*"([^"]+)"/)?.[1] ?? null;
}

function currentVersions() {
  const packageJson = readJson(packageJsonPath);
  const packageLock = readJson(packageLockPath);
  const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
  const cargoLock = fs.readFileSync(cargoLockPath, 'utf8');
  const tauriConfig = readJson(tauriConfigPath);
  return {
    'package.json': packageJson.version,
    'package-lock.json': packageLock.version,
    'package-lock packages[""]': packageLock.packages?.['']?.version,
    'src-tauri/tauri.conf.json': tauriConfig.version,
    'src-tauri/Cargo.toml': cargoTomlVersion(cargoToml),
    'src-tauri/Cargo.lock': cargoLockVersion(cargoLock)
  };
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function setVersion() {
  const packageJson = readJson(packageJsonPath);
  packageJson.version = version;
  writeJson(packageJsonPath, packageJson);

  const packageLock = readJson(packageLockPath);
  packageLock.version = version;
  if (packageLock.packages?.['']) packageLock.packages[''].version = version;
  writeJson(packageLockPath, packageLock);

  const tauriConfig = readJson(tauriConfigPath);
  tauriConfig.version = version;
  writeJson(tauriConfigPath, tauriConfig);

  const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
  const updatedCargoToml = cargoToml.replace(/^version\s*=\s*"[^"]+"$/m, `version = "${version}"`);
  if (updatedCargoToml === cargoToml) throw new Error('无法更新 src-tauri/Cargo.toml 版本');
  fs.writeFileSync(cargoTomlPath, updatedCargoToml);

  const cargoLock = fs.readFileSync(cargoLockPath, 'utf8');
  const updatedCargoLock = cargoLock.replace(
    /(\[\[package\]\]\nname\s*=\s*"hnstockview"\nversion\s*=\s*")([^"]+)(")/,
    `$1${version}$3`
  );
  if (updatedCargoLock === cargoLock) throw new Error('无法更新 src-tauri/Cargo.lock 版本');
  fs.writeFileSync(cargoLockPath, updatedCargoLock);
}

if (mode === 'set') {
  setVersion();
  console.log(`版本已同步为 ${version}`);
}

const versions = currentVersions();
const mismatches = Object.entries(versions).filter(([, value]) => value !== version);
if (mismatches.length > 0) {
  console.error(`版本不一致，期望 ${version}:`);
  for (const [file, value] of Object.entries(versions)) {
    console.error(`  ${file}: ${value ?? '<missing>'}`);
  }
  process.exit(1);
}

console.log(`版本一致: ${version}`);
