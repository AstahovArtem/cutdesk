#!/usr/bin/env node
/**
 * Cutdeck release script (SemVer X.Y.Z).
 *
 * Usage:
 *   pnpm release patch "Описание изменений"
 *   pnpm release minor "Новая функция 1; Новая функция 2"
 *   pnpm release major
 *   pnpm release 1.2.0 --notes "Точечные правки" --no-push
 *
 * Flags:
 *   --notes "..."   Custom changelog entries (separated by ";" or newline)
 *   --no-test       Skip pnpm test:api before tagging
 *   --no-push       Create commit & tag locally without pushing or creating GitHub Release
 *   --dry-run       Show computed version and changelog without modifying files
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const PKG_PATHS = [
  path.join(ROOT, "package.json"),
  path.join(ROOT, "shared", "package.json"),
  path.join(ROOT, "server", "package.json"),
  path.join(ROOT, "client", "package.json"),
  path.join(ROOT, "electron", "package.json"),
];

const CHANGELOG_PATH = path.join(ROOT, "CHANGELOG.md");

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

function tryRun(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}

function parseSemver(v) {
  const m = String(v).trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) throw new Error(`Некорректная SemVer-версия: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function computeNextVersion(current, bump) {
  const [maj, min, pat] = parseSemver(current);
  if (bump === "major") return `${maj + 1}.0.0`;
  if (bump === "minor") return `${maj}.${min + 1}.0`;
  if (bump === "patch") return `${maj}.${min}.${pat + 1}`;
  if (/^\d+\.\d+\.\d+$/.test(bump)) return bump;
  throw new Error(
    `Укажите тип релиза: patch | minor | major | X.Y.Z (получено: "${bump}")`,
  );
}

function parseArgs(argv) {
  let bump = "";
  let notes = "";
  let noTest = false;
  let noPush = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-test") {
      noTest = true;
    } else if (arg === "--no-push") {
      noPush = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--notes" || arg === "-m") {
      notes = argv[++i] || "";
    } else if (!bump) {
      bump = arg;
    } else if (!notes) {
      notes = arg;
    }
  }

  return { bump, notes, noTest, noPush, dryRun };
}

function collectChangelogBullets(customNotes) {
  if (customNotes.trim()) {
    return customNotes
      .split(/\n|;/)
      .map((s) => s.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean);
  }

  const lastTag = tryRun("git", ["describe", "--tags", "--abbrev=0"]);
  const range = lastTag ? `${lastTag}..HEAD` : "HEAD";
  const rawLog = tryRun("git", ["log", range, "--pretty=format:%s"]);
  const commits = rawLog
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("release: v"));

  return commits.length > 0 ? commits : ["Обновление и исправления"];
}

function updateChangelog(nextVersion, bullets) {
  const today = new Date().toISOString().slice(0, 10);
  const section = [
    `## [${nextVersion}] - ${today}`,
    "",
    ...bullets.map((b) => `- ${b}`),
    "",
  ].join("\n");

  const header = "# Changelog\n\nВсе заметные изменения Cutdeck по версиям `X.Y.Z`.\n\n";
  if (!fs.existsSync(CHANGELOG_PATH)) {
    fs.writeFileSync(CHANGELOG_PATH, `${header}${section}`, "utf8");
    return section;
  }

  const current = fs.readFileSync(CHANGELOG_PATH, "utf8");
  const firstHeadingIdx = current.indexOf("\n## [");
  if (firstHeadingIdx !== -1) {
    const updated =
      current.slice(0, firstHeadingIdx + 1) +
      section +
      "\n" +
      current.slice(firstHeadingIdx + 1).replace(/^\n+/, "");
    fs.writeFileSync(CHANGELOG_PATH, updated, "utf8");
  } else {
    fs.writeFileSync(CHANGELOG_PATH, `${current.trimEnd()}\n\n${section}`, "utf8");
  }
  return section;
}

function updatePackageVersions(nextVersion) {
  for (const pkgPath of PKG_PATHS) {
    if (!fs.existsSync(pkgPath)) continue;
    const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    raw.version = nextVersion;
    fs.writeFileSync(pkgPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
  }
}

function updateInstalledAppPlist(nextVersion) {
  const plistPath = "/Applications/Cutdeck.app/Contents/Info.plist";
  if (!fs.existsSync(plistPath)) return;
  try {
    let xml = fs.readFileSync(plistPath, "utf8");
    xml = xml.replace(
      /(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${nextVersion}$2`,
    );
    xml = xml.replace(
      /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${nextVersion}$2`,
    );
    fs.writeFileSync(plistPath, xml, "utf8");
  } catch {
    // ignore permission issues
  }
}

function main() {
  const { bump, notes, noTest, noPush, dryRun } = parseArgs(process.argv.slice(2));
  if (!bump) {
    console.error("Использование: pnpm release <patch|minor|major|X.Y.Z> [\"Описание изменений\"] [--no-push] [--dry-run]");
    process.exit(1);
  }

  const rootPkg = JSON.parse(fs.readFileSync(PKG_PATHS[0], "utf8"));
  const currentVersion = rootPkg.version;
  const nextVersion = computeNextVersion(currentVersion, bump);
  const tagName = `v${nextVersion}`;

  const existingTag = tryRun("git", ["tag", "-l", tagName]);
  if (existingTag === tagName) {
    console.error(`Ошибка: тег ${tagName} уже существует.`);
    process.exit(1);
  }

  const bullets = collectChangelogBullets(notes);

  console.log(`Релиз Cutdeck: v${currentVersion} -> ${tagName}`);
  console.log("Изменения:");
  for (const b of bullets) console.log(`  - ${b}`);

  if (dryRun) {
    console.log("\n(dry-run: файлы и git не изменены)");
    return;
  }

  updatePackageVersions(nextVersion);
  const changelogSection = updateChangelog(nextVersion, bullets);
  updateInstalledAppPlist(nextVersion);

  console.log("\n-> Собираю проект...");
  run("pnpm", ["build"]);

  if (!noTest) {
    console.log("\n-> Прогоняю API-тесты...");
    run("pnpm", ["test:api"]);
  }

  console.log("\n-> Создаю коммит и тег...");
  run("git", [
    "add",
    "package.json",
    "shared/package.json",
    "server/package.json",
    "client/package.json",
    "electron/package.json",
    "CHANGELOG.md",
  ]);
  run("git", ["commit", "-m", `release: ${tagName}`]);
  const tagMessage = `Cutdeck ${tagName}\n\n${bullets.map((b) => `- ${b}`).join("\n")}`;
  run("git", ["tag", "-a", tagName, "-m", tagMessage]);

  if (!noPush) {
    const branch = tryRun("git", ["rev-parse", "--abbrev-ref", "HEAD"]) || "main";
    console.log(`\n-> Пушу ${branch} и тег ${tagName} на origin...`);
    run("git", ["push", "origin", branch]);
    run("git", ["push", "origin", tagName]);

    let ghReady = false;
    try {
      execFileSync("gh", ["auth", "status"], { cwd: ROOT, stdio: "ignore" });
      ghReady = true;
    } catch {
      ghReady = false;
    }
    if (ghReady) {
      console.log(`-> Создаю GitHub Release ${tagName}...`);
      run("gh", [
        "release",
        "create",
        tagName,
        "--title",
        `Cutdeck ${tagName}`,
        "--notes",
        changelogSection,
      ]);
    }
  }

  console.log(`\nГотово: Cutdeck ${tagName}`);
}

main();
