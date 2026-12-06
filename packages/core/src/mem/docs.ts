/**
 * Project document discovery for unified recall.
 *
 * Scope (plan §4B), applied without any user configuration:
 *   - `.trellis/spec|research|workspace` Markdown, read even when gitignored
 *   - root `README*.md`, `AGENTS.md`, `CLAUDE.md`
 *   - `docs/` and `doc/` Markdown and MDX, read as text
 *   - one bounded level of in-repo relative Markdown links
 *
 * Ordinary documents honor `.gitignore`; `.trellis` is always read but its
 * `.runtime` directory, scripts, and secret-looking files are not. A non-git
 * project uses the working directory plus a fixed set of excluded directories.
 * Running from a repository subdirectory resolves the same root.
 *
 * Every bound is a hard cap. Hitting one is reported as an incomplete search —
 * it is never silently presented as "no documents".
 */

import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import type { MemWarning } from "./types.js";

/** Internal caps. Large enough for the measured corpus; raised only with data. */
const MAX_FILES = 1000;
const MAX_LINK_EXPANSIONS = 200;
export const MAX_FILE_BYTES = 1_000_000;
const MAX_SCAN_DEPTH = 8;
const MAX_ENTRIES = 10_000;
const MAX_SCAN_MS = 5000;

const MARKDOWN_EXT = new Set([".md", ".mdx"]);

/** Directories never descended into, git or not. */
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  ".git",
  ".runtime",
  "__pycache__",
  ".venv",
  "venv",
]);

/** File names that look like secrets. Never read, even inside `.trellis`. */
const SECRET_NAMES = /(?:^|.*\.)(?:env|pem|key|crt|p12|pfx|keystore)$/i;

export interface DiscoveredDoc {
  /** Absolute path. */
  filePath: string;
  /** Path relative to the project root, posix separators. */
  relPath: string;
  /** Project root for this document's path policy and lineage. */
  projectRoot: string;
  /** Where the discovery came from. */
  origin: "trellis" | "root" | "docs" | "link" | "configured";
  /** True when the file lives under a `research/archive` directory. */
  archived: boolean;
  /** Byte size, capped at what was actually read. */
  bytes: number;
}

export interface DocDiscovery {
  root: string;
  /** True when `root` is inside a git work tree. */
  git: boolean;
  docs: DiscoveredDoc[];
  warnings: MemWarning[];
}

/**
 * Resolve the project root for `start`.
 *
 * Use the nearest initialized `.trellis` project, stopping at an independent
 * Git root. Uninitialized repositories use their Git root; non-Git directories
 * without an initialized ancestor stay at `start`. Neighboring worktrees and
 * nested independent repositories never inherit parent project memory.
 */
export function resolveProjectRoot(start: string): {
  root: string;
  git: boolean;
} {
  const abs = path.resolve(start);
  let realStart: string;
  try {
    realStart = fs.realpathSync(abs);
  } catch {
    return { root: abs, git: false };
  }
  const gitRoot = findGitRoot(realStart);
  let current = realStart;
  for (;;) {
    try {
      if (fs.lstatSync(path.join(current, ".trellis")).isDirectory()) {
        return { root: current, git: gitRoot !== undefined };
      }
    } catch {
      // No initialized project at this level.
    }
    if (current === gitRoot) return { root: current, git: true };
    const marker = path.join(current, ".git");
    if (fs.existsSync(marker)) {
      // An empty .git mount is a boundary, but contains no repository.
      const repo = fs.statSync(marker, { throwIfNoEntry: false });
      const root =
        repo?.isFile() || fs.existsSync(path.join(marker, "HEAD"))
          ? current
          : realStart;
      return { root, git: gitRoot !== undefined };
    }
    const parent = path.dirname(current);
    if (parent === current) return { root: realStart, git: false };
    current = parent;
  }
}

function findGitRoot(directory: string): string | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    const real = fs.realpathSync(out);
    if (containsPath(real, directory)) return real;
  } catch {
    // Non-Git projects still share the nearest initialized memory directory.
  }
  return undefined;
}

interface IgnoreChecker {
  (rel: string): boolean;
  prime(rels: string[]): void;
}

/** Batch directory entries through Git; failures skip ordinary sources. */
function gitIgnoreChecker(
  root: string,
  git: boolean,
  warnings: MemWarning[],
): IgnoreChecker {
  const cache = new Map<string, boolean>();
  const prime = (rels: string[]): void => {
    if (!git) return;
    const pending = [...new Set(rels)].filter(rel => !cache.has(rel));
    if (!pending.length) return;
    try {
      const res = spawnSync("git", ["check-ignore", "--stdin", "-z"], {
        cwd: root,
        input: pending.join("\0") + "\0",
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        timeout: 2000,
      });
      if (res.error || (res.status !== 0 && res.status !== 1)) {
        throw new Error("Git ignore check failed");
      }
      const ignored = new Set(res.stdout.split("\0"));
      for (const rel of pending) cache.set(rel, ignored.has(rel));
    } catch {
      if (!warnings.some(w => w.code === "doc-ignore-unavailable")) {
        warnings.push({
          code: "doc-ignore-unavailable",
          message: "Git ignore check failed; ordinary source skipped",
        });
      }
      for (const rel of pending) cache.set(rel, true);
    }
  };
  return Object.assign((rel: string): boolean => {
    prime([rel]);
    return cache.get(rel) ?? false;
  }, { prime });
}

function isSecret(name: string): boolean {
  return SECRET_NAMES.test(name) || name.endsWith(".secret");
}

function relPosix(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

function containsPath(root: string, abs: string): boolean {
  const relative = relPosix(root, abs);
  return relative !== ".." && !relative.startsWith("../") && !path.isAbsolute(relative);
}

function allowedRelativePath(relative: string): boolean {
  const parts = relative.split("/");
  const knowledge =
    parts[0] === ".trellis" &&
    ["spec", "research", "workspace"].includes(parts[1] ?? "");
  return !parts.some(
    (part, i) =>
      EXCLUDED_DIRS.has(part) ||
      (part.startsWith(".") && !(knowledge && i === 0)),
  );
}

/** One policy for walking, linked documents and later ref expansion. */
export function allowedDocPath(root: string, abs: string): string | undefined {
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    return undefined;
  }
  if (!containsPath(root, real) || !allowedRelativePath(relPosix(root, real)))
    return undefined;
  if (
    !MARKDOWN_EXT.has(path.extname(real).toLowerCase()) ||
    isSecret(path.basename(real))
  )
    return undefined;
  return real;
}

/** Bound the actual read as well as discovery's stat; fail visibly on races. */
export function readDocText(
  root: string,
  file: string,
  warnings: MemWarning[],
): string | undefined {
  const real = allowedDocPath(root, file);
  if (!real || real !== file) {
    warnings.push({
      code: "doc-unreadable",
      message: "document moved outside its allowed source; search again",
    });
    return undefined;
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
      warnings.push({
        code: "doc-too-large",
        message: `${relPosix(root, real)} is not a bounded regular document`,
      });
      return undefined;
    }
    const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
    let used = 0;
    while (used < bytes.length) {
      const n = fs.readSync(fd, bytes, used, bytes.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used > MAX_FILE_BYTES) {
      warnings.push({
        code: "doc-too-large",
        message: `${relPosix(root, real)} grew beyond the document limit`,
      });
      return undefined;
    }
    return bytes.subarray(0, used).toString("utf8");
  } catch {
    warnings.push({
      code: "doc-unreadable",
      message: `${relPosix(root, real)} could not be read`,
    });
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

interface ScanState {
  root: string;
  ignored: IgnoreChecker;
  configured: DocumentDirectory[];
  docs: DiscoveredDoc[];
  seen: Set<string>;
  warnings: MemWarning[];
  truncated: boolean;
  depthLimited: boolean;
  entries: number;
  deadline: number;
  directories: Set<string>;
}

interface DocumentDirectory {
  path: string;
  ignored: IgnoreChecker;
  visited: Set<string>;
}

const DIRECTORY_CONFIG = ".mini-trellis-docs.json";

interface DocumentConfig {
  docs: string[];
  projects: string[];
}

function pathList(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.every(dir => typeof dir === "string" && dir.trim().length > 0);
}

function configuredPaths(root: string, warnings: MemWarning[]): DocumentConfig {
  const config = path.join(root, DIRECTORY_CONFIG);
  try {
    const stat = fs.lstatSync(config, { throwIfNoEntry: false });
    if (!stat) return { docs: [], projects: [] };
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
      throw new Error("expected a regular JSON file");
    }
    const value: unknown = JSON.parse(fs.readFileSync(config, "utf8"));
    if (pathList(value)) return { docs: value, projects: [] };
    if (value && typeof value === "object" && !Array.isArray(value) &&
      ("docs" in value || "projects" in value)) {
      const docs = "docs" in value ? value.docs : [];
      const projects = "projects" in value ? value.projects : [];
      if (pathList(docs) && pathList(projects)) return { docs, projects };
    }
    throw new Error("expected an array of directory paths or an object with docs and projects arrays");
  } catch (error) {
    warnings.push({
      code: "doc-directories-config",
      message: `${DIRECTORY_CONFIG}: ${(error as Error).message}`,
    });
    return { docs: [], projects: [] };
  }
}

function resolveSubdirectory(root: string, value: string): string | undefined {
  const abs = path.resolve(root, value);
  if (!containsPath(root, abs) || !allowedRelativePath(relPosix(root, abs)))
    return undefined;
  try {
    const real = fs.realpathSync(abs);
    if (real !== root && containsPath(root, real) &&
      allowedRelativePath(relPosix(root, real)) && fs.statSync(real).isDirectory())
      return real;
  } catch {
    // The caller reports unavailable directories.
  }
  return undefined;
}

function configuredDirectories(
  root: string,
  extraPaths: readonly string[],
  warnings: MemWarning[],
): DocumentDirectory[] {
  const directories = new Map<string, DocumentDirectory>();
  for (const value of extraPaths) {
    const real = resolveSubdirectory(root, value);
    if (!real) {
      warnings.push({
        code: "doc-directory-unavailable",
        message: `Document directory must be an accessible subdirectory of the project: ${value}`,
      });
      continue;
    }
    if (directories.has(real)) continue;
    const gitRoot = findGitRoot(real);
    const checker = gitIgnoreChecker(gitRoot ?? root, gitRoot !== undefined, warnings);
    const gitPath = (rel: string): string =>
      relPosix(gitRoot ?? root, path.join(root, rel)) || ".";
    const ignored = Object.assign(
      (rel: string) => checker(gitPath(rel)),
      { prime: (rels: string[]) => checker.prime(rels.map(gitPath)) },
    );
    directories.set(real, { path: real, ignored, visited: new Set() });
  }
  return [...directories.values()];
}

function consider(
  state: ScanState,
  abs: string,
  origin: DiscoveredDoc["origin"],
): void {
  if (Date.now() > state.deadline || state.docs.length >= MAX_FILES) {
    state.truncated = true;
    return;
  }
  const real = allowedDocPath(state.root, abs);
  if (!real) return;
  const relative = relPosix(state.root, real);
  const knowledge = /^\.trellis\/(spec|research|workspace)\//.test(relative);
  const directory = state.configured.find(scope => containsPath(scope.path, real));
  if (!knowledge && (directory?.ignored ?? state.ignored)(relative)) return;
  if (state.seen.has(real)) return;

  const name = path.basename(real);
  if (!MARKDOWN_EXT.has(path.extname(name).toLowerCase())) return;
  if (isSecret(name)) return;

  let bytes = 0;
  try {
    const stat = fs.statSync(real);
    if (!stat.isFile()) return;
    bytes = stat.size;
  } catch {
    return;
  }
  if (bytes > MAX_FILE_BYTES) {
    state.warnings.push({
      code: "doc-too-large",
      message: `${relPosix(state.root, real)} exceeds ${MAX_FILE_BYTES} bytes and was skipped`,
    });
    return;
  }

  state.seen.add(real);
  const rel = relPosix(state.root, real);
  state.docs.push({
    filePath: real,
    relPath: rel,
    projectRoot: state.root,
    origin,
    archived:
      rel.startsWith(".trellis/research/archive/") ||
      /^\.trellis\/research\/(?:[^/]+\/)+legacy\//.test(rel),
    bytes,
  });
}

function isScanEntry(entry: fs.Dirent): boolean {
  return entry.isDirectory() || entry.isSymbolicLink() ||
    (entry.isFile() && MARKDOWN_EXT.has(path.extname(entry.name).toLowerCase()));
}

function hasSkippedMarkdown(
  state: ScanState,
  dir: string,
  bypassIgnore: boolean,
  scope?: DocumentDirectory,
  probed = new Set<string>(),
): boolean {
  let entries: fs.Dirent[];
  try {
    const real = fs.realpathSync(dir);
    const relative = relPosix(state.root, real);
    if (
      relative === ".." ||
      relative.startsWith("../") ||
      path.isAbsolute(relative)
    )
      return false;
    if (stopsAtRepository(scope, real)) return false;
    if ((scope?.visited ?? state.directories).has(real) || probed.has(real)) return false;
    // Probing a deep alias does not scan the documents at its shallow path.
    probed.add(real);
    entries = fs.readdirSync(dir, { withFileTypes: true }).filter(isScanEntry);
  } catch {
    return true;
  }
  for (const entry of entries) {
    if (scope && entry.isSymbolicLink()) continue;
    if (++state.entries > MAX_ENTRIES || Date.now() > state.deadline) {
      state.truncated = true;
      return true;
    }
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        const real = fs.realpathSync(abs);
        const rel = path.relative(state.root, real);
        if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
      } catch {
        continue;
      }
    }
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(abs);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith(".") && entry.name !== ".trellis") continue;
        const rel = relPosix(state.root, abs);
        if (!bypassIgnore && (scope?.ignored ?? state.ignored)(rel)) continue;
        if (hasSkippedMarkdown(state, abs, bypassIgnore, scope, probed)) return true;
        continue;
      }
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (!MARKDOWN_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    const rel = relPosix(state.root, abs);
    if (!bypassIgnore && (scope?.ignored ?? state.ignored)(rel)) continue;
    return true;
  }
  return false;
}

function stopsAtRepository(scope: DocumentDirectory | undefined, directory: string): boolean {
  return !!scope && directory !== scope.path && fs.existsSync(path.join(directory, ".git"));
}

/** Walk a directory, honoring exclusions. `trellis` bypasses gitignore. */
function walk(
  state: ScanState,
  dir: string,
  origin: DiscoveredDoc["origin"],
  depth: number,
  bypassIgnore: boolean,
  scope?: DocumentDirectory,
): void {
  if (state.truncated) return;
  if (depth > MAX_SCAN_DEPTH) {
    state.depthLimited ||= hasSkippedMarkdown(state, dir, bypassIgnore, scope);
    return;
  }
  let entries: fs.Dirent[];
  try {
    const real = fs.realpathSync(dir);
    const relative = relPosix(state.root, real);
    if (
      relative === ".." ||
      relative.startsWith("../") ||
      path.isAbsolute(relative)
    )
      return;
    const visited = scope?.visited ?? state.directories;
    if (visited.has(real) || stopsAtRepository(scope, real)) return;
    visited.add(real);
    entries = fs.readdirSync(dir, { withFileTypes: true }).filter(isScanEntry);
  } catch {
    state.warnings.push({
      code: "doc-unreadable",
      message: `${relPosix(state.root, dir)} could not be scanned`,
    });
    return;
  }
  const ignored = scope?.ignored ?? state.ignored;
  if (!bypassIgnore) {
    ignored.prime(entries.slice(0, Math.max(0, MAX_ENTRIES - state.entries))
      .filter(entry => !scope || !entry.isSymbolicLink())
      .map(entry => relPosix(state.root, path.join(dir, entry.name))));
  }
  for (const entry of entries) {
    if (state.truncated) return;
    if (scope && entry.isSymbolicLink()) continue;
    if (++state.entries > MAX_ENTRIES || Date.now() > state.deadline) {
      state.truncated = true;
      return;
    }
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      // Only follow a symlink when its target stays inside the project.
      let real: string;
      try {
        real = fs.realpathSync(abs);
      } catch {
        continue;
      }
      const rel = path.relative(state.root, real);
      if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    }
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(abs);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith(".") && entry.name !== ".trellis") continue;
        const rel = relPosix(state.root, abs);
        if (!bypassIgnore && ignored(rel)) continue;
        walk(state, abs, origin, depth + 1, bypassIgnore, scope);
        continue;
      }
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (!MARKDOWN_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    const rel = relPosix(state.root, abs);
    if (!bypassIgnore && ignored(rel)) continue;
    consider(state, abs, origin);
  }
}

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;

/** One bounded level of in-repo relative Markdown links. */
function expandLinks(state: ScanState): void {
  let expansions = 0;
  const seeds = [...state.docs];
  for (const doc of seeds) {
    if (
      expansions >= MAX_LINK_EXPANSIONS ||
      Date.now() > state.deadline ||
      state.truncated
    ) {
      state.truncated = true;
      break;
    }
    const text = readDocText(state.root, doc.filePath, state.warnings);
    if (text === undefined) continue;
    for (const match of text.matchAll(LINK_RE)) {
      if (expansions >= MAX_LINK_EXPANSIONS || Date.now() > state.deadline) {
        state.truncated = true;
        break;
      }
      const raw = match[1];
      if (!raw || raw.includes("://") || raw.startsWith("#")) continue;
      const target = raw.split("#")[0];
      if (!target) continue;
      if (!MARKDOWN_EXT.has(path.extname(target).toLowerCase())) continue;
      const resolved = path.resolve(path.dirname(doc.filePath), target);
      if (state.seen.has(resolved)) continue;
      const rel = path.relative(state.root, resolved);
      if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
      if (!fs.existsSync(resolved)) continue;
      expansions += 1;
      consider(state, resolved, "link");
    }
  }
}

function discoverProjectDocs(
  root: string,
  git: boolean,
  docDirs: readonly string[],
  warnings: MemWarning[],
  deadline: number,
): DiscoveredDoc[] {
  const state: ScanState = {
    root,
    ignored: gitIgnoreChecker(root, git, warnings),
    configured: configuredDirectories(root, docDirs, warnings)
      .sort((a, b) => b.path.length - a.path.length),
    docs: [],
    seen: new Set(),
    warnings,
    truncated: false,
    depthLimited: false,
    entries: 0,
    deadline,
    directories: new Set(),
  };

  const trellis = path.join(root, ".trellis");
  for (const sub of ["spec", "research", "workspace"]) {
    const dir = path.join(trellis, sub);
    if (fs.existsSync(dir)) walk(state, dir, "trellis", 1, true);
  }

  for (const name of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    if (!/^README.*\.md$/i.test(name)) continue;
    if (++state.entries > MAX_ENTRIES || Date.now() > state.deadline) {
      state.truncated = true;
      break;
    }
    consider(state, path.join(root, name), "root");
  }
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const abs = path.join(root, name);
    if (fs.existsSync(abs)) consider(state, abs, "root");
  }

  for (const sub of ["docs", "doc"]) {
    const dir = path.join(root, sub);
    if (fs.existsSync(dir)) walk(state, dir, "docs", 1, false);
  }

  expandLinks(state);
  for (const directory of state.configured) {
    if (directory.ignored(relPosix(root, directory.path))) continue;
    walk(state, directory.path, "configured", 1, false, directory);
  }

  if (state.truncated || state.depthLimited) {
    state.warnings.push({
      code: "doc-search-incomplete",
      message: `document discovery reached a scan limit under ${root}; results are partial`,
    });
  }

  return state.docs;
}

/** Use each selected project's normal discovery rules, then rebase result paths. */
export function discoverDocs(
  start: string,
  docDirs: readonly string[] = [],
  projectDirs: readonly string[] = [],
): DocDiscovery {
  const { root, git } = resolveProjectRoot(start);
  const warnings: MemWarning[] = [];
  const config = configuredPaths(root, warnings);
  const deadline = Date.now() + MAX_SCAN_MS;
  const docs = new Map(
    discoverProjectDocs(root, git, [...config.docs, ...docDirs], warnings, deadline)
      .map(doc => [doc.filePath, doc]),
  );
  const visited = new Set<string>();
  for (const value of [...config.projects, ...projectDirs]) {
    if (docs.size >= MAX_FILES || Date.now() > deadline) {
      warnings.push({
        code: "doc-search-incomplete",
        message: `document discovery reached a workspace scan limit under ${root}; results are partial`,
      });
      break;
    }
    const project = resolveSubdirectory(root, value);
    if (!project) {
      warnings.push({
        code: "doc-project-unavailable",
        message: `Document project must be an accessible subdirectory of the workspace: ${value}`,
      });
      continue;
    }
    if (visited.has(project)) continue;
    visited.add(project);
    const childGit = findGitRoot(project) !== undefined;
    if (childGit) {
      // A workspace link may have discovered a child file before its Git
      // rules were available. Apply those rules to inherited candidates.
      const inherited = [...docs.values()].filter(doc =>
        containsPath(project, doc.filePath) &&
        doc.projectRoot !== project && containsPath(doc.projectRoot, project),
      );
      const ignored = gitIgnoreChecker(project, true, warnings);
      ignored.prime(inherited.map(doc => relPosix(project, doc.filePath)));
      for (const doc of inherited) {
        if (ignored(relPosix(project, doc.filePath))) docs.delete(doc.filePath);
      }
    }
    const childConfig = configuredPaths(project, warnings);
    const childDocs = discoverProjectDocs(
      project, childGit, childConfig.docs, warnings, deadline,
    );
    for (const doc of childDocs) {
      if (docs.size >= MAX_FILES && !docs.has(doc.filePath)) {
        warnings.push({
          code: "doc-search-incomplete",
          message: `document discovery reached a workspace scan limit under ${root}; results are partial`,
        });
        return { root, git, docs: [...docs.values()], warnings };
      }
      docs.set(doc.filePath, { ...doc, relPath: relPosix(root, doc.filePath) });
    }
  }
  return { root, git, docs: [...docs.values()], warnings };
}
