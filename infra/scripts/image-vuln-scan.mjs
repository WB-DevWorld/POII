#!/usr/bin/env node
// Known vulnerabilities in the container images, for ADR-0015 Targets, Security ("no high or critical known
// vulnerabilities in dependencies or images at release"). Node 24, no dependencies; needs Docker.
// Used by .github/workflows/ci.yml (the images it builds) and publish.yml (the images it is about to push).
// artifact-scan.sh looks into the same images for secrets and forbidden material; this looks for nothing else.
//
//   node infra/scripts/image-vuln-scan.mjs <image-ref>...     local images, e.g. poii-api:ci poii-web:ci
//
// What is read: Trivy (TRIVY_IMAGE, pinned by version and digest) over each image's final file system: the
// operating system's packages (Alpine's package database) and every Node package (a package.json under a
// node_modules directory), the base image's included. Vulnerabilities only, from Trivy's database.
//
// How it runs: the vulnerability database is downloaded into a Docker volume first, the only step with a network.
// Each image is then piped in with `docker save` to a Trivy container that has no network and reads that database
// read-only. Nothing about an image leaves the machine (no telemetry, no version check, no lookups), and nothing of
// the machine that runs this is mounted. The container is removed afterwards, with the copy of the image.
//
// What it decides, for each finding of severity HIGH or CRITICAL:
//   FAIL     a fixed version exists (Trivy's FixedVersion) and no exception covers the finding.
//   UNFIXED  no fixed version exists yet. Listed, not a failure: the target says none at release, so the release
//            checklist reads this list (docs/runbooks/security-checks.md).
//   KNOWN    covered by an exception that has not expired; printed with its reason and expiry on every run.
// MEDIUM, LOW and UNKNOWN findings are counted, not listed.
//
// Exceptions: image-vuln-exceptions.json, next to this script (infra/scripts/** is a gated path). Each entry has an
// id (CVE or GHSA), a reason, and an expiry date at most MAX_EXCEPTION_DAYS ahead, and may name a package to narrow
// it. An entry covers its finding through its expiry date; after that it covers nothing, so the finding fails
// again, and it is printed as EXPIRED until it is removed. A file that breaks these rules stops the scan.
//
// Output: per image, the counts by severity and how many of them have a fixed version, then one line per HIGH or
// CRITICAL finding (one line per package version, with the number of places it was found). With
// GITHUB_STEP_SUMMARY set, the same in the run summary. Exit 0 with no FAIL line, 1 with one, 2 when the scan
// could not run or the exceptions file is invalid.
//
// Environment: POII_TRIVY_CACHE_VOLUME (default poii-trivy-cache), the Docker volume that holds the database.

import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TRIVY_VERSION = '0.76.2';
// The multi-platform index, the same digest on mirror.gcr.io, public.ecr.aws and Docker Hub (checked 2026-12-04 and 2026-12-23). Trivy's own
// releases were tampered with on 2026-03-19 and 2026-03-22 (GHSA-69fq-xp46-6x23; v0.69.4 to v0.69.6); the
// advisory names images referenced by digest as unaffected. Raise the version and the digest together.
export const TRIVY_IMAGE = `mirror.gcr.io/aquasec/trivy:${TRIVY_VERSION}@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb`;
export const EXCEPTIONS_FILE = fileURLToPath(new URL('./image-vuln-exceptions.json', import.meta.url));
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
/** The severities that are listed and decided on; the rest are counted. */
export const LISTED = ['CRITICAL', 'HIGH'];
export const MAX_EXCEPTION_DAYS = 90;
const EXCEPTION_FIELDS = ['id', 'package', 'reason', 'expires'];
const ID = /^(CVE-\d{4}-\d{4,}|GHSA(-[23456789cfghjmpqrvwx]{4}){3})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_REASON = 20;

/** Trivy inside the scanner container: the image arrives as a `docker save` archive on standard input. */
const INSIDE = [
  'cat > /tmp/image.tar && exec trivy image --input /tmp/image.tar',
  '--cache-dir /cache --cache-backend memory --skip-db-update --skip-java-db-update --offline-scan',
  '--disable-telemetry --skip-version-check --scanners vuln --pkg-types os,library --list-all-pkgs=false',
  '--format json --quiet --timeout 10m',
].join(' ');

export class ScanError extends Error {}

/** A day as YYYY-MM-DD, in UTC. */
export const dayOf = (date = new Date()) => date.toISOString().slice(0, 10);

function addDays(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return dayOf(date);
}

/**
 * Reads the exceptions file and splits its entries into those in force on `day` and those that have expired.
 * Throws ScanError on anything that breaks the rules above: the scan must never run with an exception it cannot read.
 * @param {string} text the file's content
 * @param {string} day YYYY-MM-DD
 */
export function parseExceptions(text, day) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ScanError(`image-vuln-exceptions.json is not valid JSON: ${error.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.exceptions)) {
    throw new ScanError('image-vuln-exceptions.json must be an object with an "exceptions" list');
  }
  for (const key of Object.keys(data)) {
    if (key !== 'description' && key !== 'exceptions') throw new ScanError(`image-vuln-exceptions.json: unknown field "${key}"`);
  }
  const latest = addDays(day, MAX_EXCEPTION_DAYS);
  const active = [];
  const expired = [];
  const seen = new Set();
  data.exceptions.forEach((entry, index) => {
    let where = `exception ${index + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new ScanError(`${where} is not an object`);
    for (const key of Object.keys(entry)) {
      if (!EXCEPTION_FIELDS.includes(key)) throw new ScanError(`${where}: unknown field "${key}"`);
    }
    if (typeof entry.id !== 'string' || !ID.test(entry.id)) throw new ScanError(`${where}: "id" must be a CVE or GHSA id`);
    where = `${where} (${entry.id})`;
    if (entry.package !== undefined && (typeof entry.package !== 'string' || entry.package.trim() === '' || entry.package !== entry.package.trim())) {
      throw new ScanError(`${where}: "package", when given, must be a package name`);
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < MIN_REASON) {
      throw new ScanError(`${where}: "reason" must say why the finding is accepted (at least ${MIN_REASON} characters)`);
    }
    if (typeof entry.expires !== 'string' || !DATE.test(entry.expires) || Number.isNaN(Date.parse(`${entry.expires}T00:00:00Z`)) ||
      dayOf(new Date(`${entry.expires}T00:00:00Z`)) !== entry.expires) {
      throw new ScanError(`${where}: "expires" must be a date, YYYY-MM-DD`);
    }
    if (entry.expires > latest) throw new ScanError(`${where}: "expires" is more than ${MAX_EXCEPTION_DAYS} days ahead (latest ${latest})`);
    const key = `${entry.id} ${entry.package ?? '*'}`;
    if (seen.has(key)) throw new ScanError(`${where}: listed twice`);
    seen.add(key);
    (entry.expires < day ? expired : active).push(entry);
  });
  return { active, expired };
}

/** Whether an exception covers a finding: its id is the finding's id or one of its other ids, and the package matches. */
export function covers(exception, vulnerability) {
  const ids = [vulnerability.VulnerabilityID, ...(Array.isArray(vulnerability.VendorIDs) ? vulnerability.VendorIDs : [])];
  return ids.includes(exception.id) && (exception.package === undefined || exception.package === vulnerability.PkgName);
}

/** Where a finding sits: the operating system for its packages, the package's directory for a Node package. */
function placeOf(result, vulnerability, os) {
  if (result.Class === 'os-pkgs') return os || 'operating system';
  if (typeof vulnerability.PkgPath === 'string' && vulnerability.PkgPath) return vulnerability.PkgPath.replace(/\/package\.json$/, '');
  return String(result.Target ?? result.Type ?? 'unknown');
}

/**
 * Decides on one Trivy JSON report (schema version 2).
 * @returns {{ os: string, counts: Record<string, { all: number, fixable: number }>, findings: object[], used: Set<object> }}
 *   findings: one per kind, id, package and installed version: { kind, severity, id, pkg, installed, fixed, title, places, exception }
 */
export function classify(report, exceptions) {
  if (!report || report.SchemaVersion !== 2 || (report.Results !== undefined && !Array.isArray(report.Results))) {
    throw new ScanError('Trivy returned a report in an unexpected shape');
  }
  const os = report.Metadata?.OS ? `${report.Metadata.OS.Family ?? ''} ${report.Metadata.OS.Name ?? ''}`.trim() : '';
  const counts = Object.fromEntries(SEVERITIES.map(severity => [severity, { all: 0, fixable: 0 }]));
  const findings = new Map();
  const used = new Set();
  for (const result of report.Results ?? []) {
    for (const vulnerability of result.Vulnerabilities ?? []) {
      const severity = SEVERITIES.includes(vulnerability.Severity) ? vulnerability.Severity : 'UNKNOWN';
      const fixed = typeof vulnerability.FixedVersion === 'string' ? vulnerability.FixedVersion.trim() : '';
      counts[severity].all += 1;
      if (fixed) counts[severity].fixable += 1;
      if (!LISTED.includes(severity)) continue;
      const exception = exceptions.find(candidate => covers(candidate, vulnerability));
      if (exception) used.add(exception);
      const kind = exception ? 'KNOWN' : fixed ? 'FAIL' : 'UNFIXED';
      const key = [kind, severity, vulnerability.VulnerabilityID, vulnerability.PkgName, vulnerability.InstalledVersion].join('\u0000');
      const place = placeOf(result, vulnerability, os);
      const existing = findings.get(key);
      if (existing) {
        existing.places.add(place);
        continue;
      }
      findings.set(key, {
        kind,
        severity,
        id: String(vulnerability.VulnerabilityID ?? ''),
        pkg: String(vulnerability.PkgName ?? ''),
        installed: String(vulnerability.InstalledVersion ?? ''),
        fixed,
        title: String(vulnerability.Title ?? '').replace(/\s+/g, ' ').trim(),
        places: new Set([place]),
        exception,
      });
    }
  }
  const order = { FAIL: 0, UNFIXED: 1, KNOWN: 2 };
  const sorted = [...findings.values()].sort((a, b) =>
    order[a.kind] - order[b.kind] || LISTED.indexOf(a.severity) - LISTED.indexOf(b.severity) || a.pkg.localeCompare(b.pkg) || a.id.localeCompare(b.id));
  return { os, counts, findings: sorted, used };
}

/** One line per finding, as printed in the log. */
export function findingLine(finding) {
  const places = [...finding.places];
  const where = places.length === 1 ? places[0] : `${places[0]} and ${places.length - 1} more`;
  const version = `${finding.pkg} ${finding.installed}`;
  const outcome = finding.kind === 'KNOWN'
    ? `accepted until ${finding.exception.expires}: ${finding.exception.reason}`
    : finding.fixed ? `fixed in ${finding.fixed}` : 'no fixed version yet';
  return `${finding.kind.padEnd(8)} ${finding.severity.padEnd(8)} ${finding.id.padEnd(20)} ${version} (${where}): ${outcome}`;
}

/** The counts of one image in one line. */
export function countsLine(image, scan) {
  const all = SEVERITIES.map(severity => `${severity} ${scan.counts[severity].all}`).join(', ');
  const fixable = LISTED.map(severity => `${severity} ${scan.counts[severity].fixable}`).join(', ');
  return `image-vuln-scan ${image}${scan.os ? ` (${scan.os})` : ''}: ${all}; with a fixed version: ${fixable}`;
}

// Backslashes first, so a backslash in the input cannot cancel the escape of the pipe after it.
const cell = text => String(text).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ');

/** The run summary in Markdown. */
export function markdownSummary(database, scans) {
  const lines = [
    '### Known vulnerabilities in the images',
    '',
    `Trivy ${TRIVY_VERSION}, vulnerability database updated ${database?.UpdatedAt ?? 'at an unknown time'}. ` +
      'A HIGH or CRITICAL finding with a fixed version fails the run; one without a fixed version is listed here for ' +
      'the release checklist (docs/runbooks/security-checks.md).',
    '',
    '| Image | System | Critical | High | Medium | Low | Unknown | Fails | No fixed version yet | Accepted |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const { image, scan } of scans) {
    const kinds = kind => scan.findings.filter(finding => finding.kind === kind).length;
    const severity = name => `${scan.counts[name].all} (${scan.counts[name].fixable} with a fix)`;
    lines.push(`| \`${cell(image)}\` | ${cell(scan.os || '-')} | ${severity('CRITICAL')} | ${severity('HIGH')} | ${scan.counts.MEDIUM.all} | ` +
      `${scan.counts.LOW.all} | ${scan.counts.UNKNOWN.all} | ${kinds('FAIL')} | ${kinds('UNFIXED')} | ${kinds('KNOWN')} |`);
  }
  const listed = scans.flatMap(({ image, scan }) => scan.findings.map(finding => `${image}  ${findingLine(finding)}`));
  if (listed.length > 0) lines.push('', '```', ...listed, '```');
  else lines.push('', 'No HIGH or CRITICAL finding in any image.');
  return `${lines.join('\n')}\n\n`;
}

/** Runs a command; resolves with its exit code and standard output. Standard error goes to ours. */
function run(command, args, { quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'inherit'] });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.on('error', error => reject(new ScanError(`could not run ${command}: ${error.message}`)));
    child.on('close', code => resolve({ code, stdout: Buffer.concat(chunks).toString('utf8') }));
  });
}

async function mustRun(what, command, args, options) {
  const result = await run(command, args, options);
  if (result.code !== 0) throw new ScanError(`${what} failed (exit ${result.code})`);
  return result.stdout;
}

/** Downloads or refreshes the vulnerability database in `volume` and returns its metadata. */
export async function prepareDatabase(volume) {
  await mustRun('creating the database volume', 'docker', ['volume', 'create', volume], { quiet: true });
  await mustRun('downloading the vulnerability database', 'docker', [
    'run', '--rm', '-v', `${volume}:/cache`, TRIVY_IMAGE,
    'image', '--download-db-only', '--cache-dir', '/cache', '--no-progress', '--disable-telemetry', '--skip-version-check', '--timeout', '10m',
  ]);
  const version = await mustRun('reading the database version', 'docker', [
    'run', '--rm', '--network', 'none', '-v', `${volume}:/cache:ro`, TRIVY_IMAGE, 'version', '--cache-dir', '/cache', '--format', 'json',
  ]);
  try {
    return JSON.parse(version).VulnerabilityDB ?? null;
  } catch {
    throw new ScanError('Trivy did not report its database version as JSON');
  }
}

async function mustExist(image) {
  if ((await run('docker', ['image', 'inspect', image], { quiet: true })).code !== 0) throw new ScanError(`no local image ${image}`);
}

/** Scans one local image; resolves with Trivy's JSON report. */
export async function scanImage(image, volume) {
  await mustExist(image);
  const id = (await mustRun('creating the scanner container', 'docker', [
    'create', '-i', '--network', 'none', '-v', `${volume}:/cache:ro`, '--entrypoint', 'sh', TRIVY_IMAGE, '-c', INSIDE,
  ])).trim();
  try {
    const report = await new Promise((resolve, reject) => {
      const save = spawn('docker', ['save', image], { stdio: ['ignore', 'pipe', 'inherit'] });
      const scanner = spawn('docker', ['start', '-a', '-i', id], { stdio: ['pipe', 'pipe', 'inherit'] });
      const chunks = [];
      let saved = null;
      let scanned = null;
      const settle = () => {
        if (saved === null || scanned === null) return;
        if (saved !== 0) return reject(new ScanError(`docker save ${image} failed (exit ${saved})`));
        if (scanned !== 0) return reject(new ScanError(`Trivy could not scan ${image} (exit ${scanned})`));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new ScanError(`Trivy's report on ${image} is not JSON`));
        }
      };
      // The scanner may stop before it has read everything; the exit codes say what happened.
      scanner.stdin.on('error', () => {});
      save.stdout.pipe(scanner.stdin);
      scanner.stdout.on('data', chunk => chunks.push(chunk));
      save.on('error', error => reject(new ScanError(`could not run docker save: ${error.message}`)));
      scanner.on('error', error => reject(new ScanError(`could not run the scanner: ${error.message}`)));
      save.on('close', code => { saved = code; settle(); });
      scanner.on('close', code => { scanned = code; settle(); });
    });
    return report;
  } finally {
    await run('docker', ['rm', '-f', id], { quiet: true });
  }
}

export async function main(images, { env = process.env, log = console.log, now = new Date() } = {}) {
  if (images.length === 0) throw new ScanError('usage: node infra/scripts/image-vuln-scan.mjs <image-ref>...');
  const day = dayOf(now);
  const { active, expired } = parseExceptions(readFileSync(EXCEPTIONS_FILE, 'utf8'), day);
  for (const entry of expired) {
    log(`EXPIRED  ${entry.id}${entry.package ? ` (${entry.package})` : ''}: the exception ended on ${entry.expires} and covers nothing now; remove it`);
  }
  for (const image of images) await mustExist(image);
  const volume = env.POII_TRIVY_CACHE_VOLUME || 'poii-trivy-cache';
  const database = await prepareDatabase(volume);
  log(`Trivy ${TRIVY_VERSION}, vulnerability database updated ${database?.UpdatedAt ?? 'at an unknown time'}`);
  const scans = [];
  const used = new Set();
  for (const image of images) {
    const scan = classify(await scanImage(image, volume), active);
    for (const exception of scan.used) used.add(exception);
    scans.push({ image, scan });
    log(countsLine(image, scan));
    for (const finding of scan.findings) log(findingLine(finding));
  }
  for (const entry of active.filter(exception => !used.has(exception))) {
    log(`UNUSED   ${entry.id}${entry.package ? ` (${entry.package})` : ''}: no image has this finding any more; remove the exception`);
  }
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, markdownSummary(database, scans));
  const failures = scans.reduce((sum, { scan }) => sum + scan.findings.filter(finding => finding.kind === 'FAIL').length, 0);
  const unfixed = scans.reduce((sum, { scan }) => sum + scan.findings.filter(finding => finding.kind === 'UNFIXED').length, 0);
  if (failures > 0) {
    log(`image-vuln-scan: ${failures} HIGH or CRITICAL finding(s) with a fixed version. Raise the base image or the package ` +
      '(or, if it truly cannot be fixed yet, add a gated exception with a reason and an expiry date).');
    return 1;
  }
  log(`image-vuln-scan: nothing fails; ${unfixed} HIGH or CRITICAL finding(s) without a fixed version, for the release checklist.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    code => { process.exitCode = code; },
    error => {
      console.error(`image-vuln-scan: ${error instanceof ScanError ? error.message : error?.stack ?? error}`);
      process.exitCode = 2;
    },
  );
}
