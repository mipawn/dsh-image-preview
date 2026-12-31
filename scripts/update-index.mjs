/**
 * Update root index.json (DSH plugin market format 1) from a committed Git ref.
 * Usage: node scripts/update-index.mjs [ref]   (default: HEAD)
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexPath = path.join(root, "index.json");
const ref = process.argv[2] ?? "HEAD";

function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function normalizeRepoWebUrl(repoField) {
  const raw = typeof repoField === "string" ? repoField : repoField?.url;
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error("package.json repository.url is required");
  }
  const withoutPrefix = raw.trim().replace(/^git\+/i, "").replace(/\.git$/i, "");
  const parsed = new URL(withoutPrefix);
  if (parsed.protocol !== "https:") {
    throw new Error(`repository.url must use https:, got ${parsed.protocol}`);
  }
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.href.replace(/\/+$/, "");
}

function parseSemver(version) {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!m) throw new Error(`Invalid SemVer version: ${version}`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function rcompareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a.major !== b.major) return b.major - a.major;
  if (a.minor !== b.minor) return b.minor - a.minor;
  if (a.patch !== b.patch) return b.patch - a.patch;
  const ap = a.prerelease;
  const bp = b.prerelease;
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return -1;
  if (bp.length === 0) return 1;
  const len = Math.max(ap.length, bp.length);
  for (let i = 0; i < len; i++) {
    if (i >= ap.length) return 1;
    if (i >= bp.length) return -1;
    const cmp = compareIdentifiers(bp[i], ap[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

if (ref === "HEAD") {
  const dirtyPkg = git("status", "--porcelain", "--", "package.json");
  if (dirtyPkg !== "") {
    console.error("Error: package.json has uncommitted changes. Commit package.json first, then run index:update.");
    process.exit(1);
  }
}

const commit = git("rev-parse", "--verify", `${ref}^{commit}`).toLowerCase();
if (!/^[0-9a-f]{40}$/.test(commit)) {
  throw new Error(`Resolved commit SHA is invalid: ${commit}`);
}

const timestampRaw = git("show", "-s", "--format=%ct", commit);
const publishTimestamp = Number(timestampRaw);
if (!Number.isInteger(publishTimestamp) || publishTimestamp < 0 || publishTimestamp >= 1e11) {
  throw new Error(`Resolved commit timestamp is invalid: ${timestampRaw}`);
}

const pkg = JSON.parse(git("show", `${commit}:package.json`));
const repoUrl = normalizeRepoWebUrl(pkg.repository);
const dshEngine = pkg.engines?.dsh;

const index = JSON.parse(readFileSync(indexPath, "utf8"));
const plugin = index.plugins?.find((item) => item.name === pkg.name);
if (!plugin) {
  throw new Error(`Plugin "${pkg.name}" not found in index.json`);
}

const entry = {
  version: pkg.version,
  publishTimestamp,
  source: {
    type: "git",
    url: repoUrl,
    commit,
  },
  engines: dshEngine ? { dsh: dshEngine } : {},
};

const existingIdx = plugin.versions.findIndex((item) => item.version === pkg.version);
if (existingIdx >= 0) {
  plugin.versions[existingIdx] = entry;
} else {
  plugin.versions.push(entry);
}
plugin.versions.sort((a, b) => rcompareSemver(a.version, b.version));

writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
console.log(
  `Updated index.json for ${pkg.name}@${pkg.version}\n`
  + `  commit: ${commit}\n`
  + `  publishTimestamp: ${publishTimestamp}\n`
  + `  engines.dsh: ${dshEngine ?? "(none)"}\n`
  + `  url: ${repoUrl}`,
);
