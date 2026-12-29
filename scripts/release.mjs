import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const rawVersion = args.find((a) => !a.startsWith("--"));

if (!rawVersion) {
  console.error("Usage: pnpm release <version> [--dry-run]");
  console.error("Example: pnpm release 0.1.0");
  process.exit(1);
}

const version = rawVersion.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Invalid semver version: ${rawVersion}`);
  process.exit(1);
}

const tag = `v${version}`;

function git(cmdArgs) {
  return execFileSync("git", cmdArgs, { cwd: rootDir, encoding: "utf8" }).trim();
}

const status = git(["status", "--porcelain"]);
if (status && !dryRun) {
  console.error("Working tree is not clean. Commit or stash changes before running release.");
  process.exit(1);
}

const existingTags = git(["tag", "-l", tag]);
if (existingTags === tag) {
  console.error(`Tag ${tag} already exists.`);
  process.exit(1);
}

const pkgPaths = [resolve(rootDir, "package.json"), resolve(rootDir, "apps/desktop/package.json")];

for (const p of pkgPaths) {
  const pkg = JSON.parse(readFileSync(p, "utf8"));
  pkg.version = version;
  if (dryRun) {
    console.log(`[dry-run] would set ${p} -> ${version}`);
  } else {
    writeFileSync(p, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }
}

if (dryRun) {
  console.log(`[dry-run] would commit "chore(release): ${tag}" and create tag ${tag}`);
  process.exit(0);
}

git(["add", "package.json", "apps/desktop/package.json"]);
git(["commit", "-m", `chore(release): ${tag}`]);
git(["tag", "-a", tag, "-m", `Release ${tag}`]);

console.log(`Created release commit and tag ${tag}.`);
console.log(`Push to GitHub to trigger cross-platform build & Release:`);
console.log(`  git push origin main --follow-tags`);
