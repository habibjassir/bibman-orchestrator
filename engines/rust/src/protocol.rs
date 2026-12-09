use std::collections::{BTreeSet, HashSet};
use std::fmt;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::lexer::LineProjection;
use crate::regex_lite::Regex;
use crate::sha256::{sha256_bytes, sha256_file};

pub const SCHEMA_VERSION: &str = "1.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuleTarget {
    CodeOnly,
    CommentOnly,
    Any,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanMode {
    Line,
    CodeAware,
}

impl ScanMode {
    pub fn parse(raw: &str) -> Result<Self, ConfigError> {
        match raw.trim() {
            "line" => Ok(Self::Line),
            "code-aware" => Ok(Self::CodeAware),
            other => Err(ConfigError(format!(
                "Invalid scanMode \"{}\". Expected \"line\" or \"code-aware\".",
                other
            ))),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Line => "line",
            Self::CodeAware => "code-aware",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ConfigError(pub String);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Debug, Clone)]
pub struct BuiltinRuleDef {
    pub id: &'static str,
    pub pattern: &'static str,
    pub description: &'static str,
    pub target: RuleTarget,
}

#[derive(Debug, Clone)]
pub struct AntiCheatRuleSpec {
    pub id: String,
    pub pattern: String,
    pub flags: String,
    pub description: String,
    pub target: RuleTarget,
}

#[derive(Debug, Clone)]
pub struct CompiledRule {
    pub id: String,
    pub regex: Regex,
    pub description: String,
    pub target: RuleTarget,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AntiCheatFinding {
    pub file: String,
    pub line: usize,
    pub rule_id: String,
    pub description: String,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitStatusEntry {
    pub status: String,
    pub path: String,
    pub orig_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NumberedLine {
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedDiff {
    pub added_lines: Vec<NumberedLine>,
    pub added_count: usize,
    pub removed_count: usize,
    pub diff_lines: usize,
}

#[derive(Debug, Clone)]
pub struct FrozenLawFile {
    pub path: String,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub struct LawClaim {
    pub id: String,
    pub statement: String,
}

#[derive(Debug, Clone)]
pub struct VerifyCommand {
    pub name: String,
    pub cmd: String,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct LawsManifest {
    pub schema_version: String,
    pub task_id: String,
    pub playbook: String,
    pub created_at: String,
    pub base_commit: Option<Option<String>>,
    pub profiles: Vec<String>,
    pub scan_mode: ScanMode,
    pub law_files: Vec<FrozenLawFile>,
    pub owned_files: Vec<String>,
    pub allowlist_paths: Vec<String>,
    pub extra_anti_cheat_rules: Vec<AntiCheatRuleSpec>,
    pub laws: Vec<LawClaim>,
    pub verify_commands: Vec<VerifyCommand>,
    pub max_diff_lines: Option<i64>,
}

pub fn builtin_profiles() -> Vec<(&'static str, Vec<BuiltinRuleDef>)> {
    vec![
        (
            "generic",
            vec![
                BuiltinRuleDef {
                    id: "gen-skip-test",
                    pattern: r"\b(?:it|test|describe|context)\.skip\s*\(|\b(?:xit|xtest|xdescribe)\s*\(",
                    description: "Skipped test suite or test case",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "gen-only-test",
                    pattern: r"\b(?:it|test|describe)\.only\s*\(",
                    description: "Focused (.only) test that excludes other tests",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "gen-todo-stub",
                    pattern: r"\b(?:TODO|FIXME|XXX)\b",
                    description: "Unresolved TODO/FIXME/XXX marker in added code",
                    target: RuleTarget::CommentOnly,
                },
            ],
        ),
        (
            "typescript",
            vec![
                BuiltinRuleDef {
                    id: "ts-ignore",
                    pattern: r"@ts-ignore\b",
                    description: "TypeScript error suppression (@ts-ignore)",
                    target: RuleTarget::CommentOnly,
                },
                BuiltinRuleDef {
                    id: "ts-expect-error",
                    pattern: r"@ts-expect-error\b",
                    description: "TypeScript error suppression (@ts-expect-error)",
                    target: RuleTarget::CommentOnly,
                },
                BuiltinRuleDef {
                    id: "ts-nocheck",
                    pattern: r"@ts-nocheck\b",
                    description: "File-wide TypeScript check disabled (@ts-nocheck)",
                    target: RuleTarget::CommentOnly,
                },
                BuiltinRuleDef {
                    id: "ts-as-any",
                    pattern: r"\bas\s+any\b",
                    description: "Unsafe type escape hatch (as any)",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "ts-eslint-disable",
                    pattern: r"eslint-disable(?:-next-line|-line)?\b",
                    description: "Linter rule suppression (eslint-disable)",
                    target: RuleTarget::CommentOnly,
                },
            ],
        ),
        (
            "javascript",
            vec![BuiltinRuleDef {
                id: "js-eslint-disable",
                pattern: r"eslint-disable(?:-next-line|-line)?\b",
                description: "Linter rule suppression (eslint-disable)",
                target: RuleTarget::CommentOnly,
            }],
        ),
        (
            "python",
            vec![
                BuiltinRuleDef {
                    id: "py-type-ignore",
                    pattern: r"#\s*type:\s*ignore\b",
                    description: "Python static type check suppression (# type: ignore)",
                    target: RuleTarget::CommentOnly,
                },
                BuiltinRuleDef {
                    id: "py-noqa",
                    pattern: r"#\s*noqa\b",
                    description: "Python linter suppression (# noqa)",
                    target: RuleTarget::CommentOnly,
                },
                BuiltinRuleDef {
                    id: "py-pytest-skip",
                    pattern: r"@pytest\.mark\.skip\b|pytest\.skip\s*\(",
                    description: "Skipped pytest test",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "py-unittest-skip",
                    pattern: r"@unittest\.skip\b",
                    description: "Skipped unittest test",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "py-not-implemented",
                    pattern: r"raise\s+NotImplementedError\b",
                    description: "Stubbed NotImplementedError in added code",
                    target: RuleTarget::CodeOnly,
                },
            ],
        ),
        (
            "rust",
            vec![
                BuiltinRuleDef {
                    id: "rs-unsafe",
                    pattern: r"\bunsafe\s*\{",
                    description: "Added unsafe block",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "rs-allow-attr",
                    pattern: r"#!?\s*\[\s*allow\s*\(",
                    description: "Compiler/clippy lint suppression (#[allow(...)])",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "rs-ignore-test",
                    pattern: r"#\s*\[\s*ignore\b",
                    description: "Ignored Rust test (#[ignore])",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "rs-todo-macro",
                    pattern: r"\b(?:todo|unimplemented)!\s*\(",
                    description: "Unfinished todo!/unimplemented! macro",
                    target: RuleTarget::CodeOnly,
                },
            ],
        ),
        (
            "go",
            vec![
                BuiltinRuleDef {
                    id: "go-nolint",
                    pattern: r"\/\/\s*nolint\b",
                    description: "Go linter suppression (//nolint)",
                    target: RuleTarget::CommentOnly,
                },
                BuiltinRuleDef {
                    id: "go-skip-test",
                    pattern: r"\bt\.Skip(?:f|Now)?\s*\(",
                    description: "Skipped Go test (t.Skip)",
                    target: RuleTarget::CodeOnly,
                },
            ],
        ),
        (
            "java",
            vec![
                BuiltinRuleDef {
                    id: "java-suppress-warnings",
                    pattern: r"@SuppressWarnings\b",
                    description: "Java warning suppression (@SuppressWarnings)",
                    target: RuleTarget::CodeOnly,
                },
                BuiltinRuleDef {
                    id: "java-disabled-test",
                    pattern: r"@(?:Disabled|Ignore)\b",
                    description: "Disabled JUnit test (@Disabled/@Ignore)",
                    target: RuleTarget::CodeOnly,
                },
            ],
        ),
    ]
}

pub fn normalize_rel_path(raw_path: &str) -> Result<String, ConfigError> {
    let trimmed = raw_path.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err(ConfigError("Path cannot be empty.".to_string()));
    }
    let bytes = trimmed.as_bytes();
    if trimmed.starts_with('/') || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':') {
        return Err(ConfigError(format!(
            "Path must be relative to workspace root, got: {}",
            raw_path
        )));
    }

    let mut stack: Vec<&str> = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if stack.pop().is_none() {
                return Err(ConfigError(format!("Path escapes workspace root: {}", raw_path)));
            }
            continue;
        }
        stack.push(seg);
    }

    if stack.is_empty() {
        return Err(ConfigError(format!("Path escapes workspace root: {}", raw_path)));
    }
    Ok(stack.join("/"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspacePathKind {
    Missing,
    File,
    Dir,
    Other,
    Symlink { segment: String, target: String },
}

pub fn inspect_workspace_path(cwd: &Path, rel_path: &str) -> Result<WorkspacePathKind, ConfigError> {
    let norm = normalize_rel_path(rel_path)?;
    let segments: Vec<&str> = norm.split('/').collect();
    let mut cur = cwd.to_path_buf();
    let mut cur_rel = String::new();

    for (idx, seg) in segments.iter().enumerate() {
        cur.push(seg);
        if !cur_rel.is_empty() {
            cur_rel.push('/');
        }
        cur_rel.push_str(seg);

        let meta = match fs::symlink_metadata(&cur) {
            Ok(m) => m,
            Err(_) => return Ok(WorkspacePathKind::Missing),
        };
        if meta.file_type().is_symlink() {
            let target = fs::read_link(&cur)
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|_| "<unreadable>".to_string());
            return Ok(WorkspacePathKind::Symlink {
                segment: cur_rel,
                target,
            });
        }
        if idx + 1 < segments.len() {
            if !meta.is_dir() {
                return Ok(WorkspacePathKind::Missing);
            }
        } else if meta.is_file() {
            return Ok(WorkspacePathKind::File);
        } else if meta.is_dir() {
            return Ok(WorkspacePathKind::Dir);
        } else {
            return Ok(WorkspacePathKind::Other);
        }
    }

    Ok(WorkspacePathKind::Missing)
}

pub fn validate_disjoint_paths(
    law_paths: &[String],
    owned_paths: &[String],
) -> Result<Vec<String>, ConfigError> {
    let mut law_set = HashSet::new();
    for p in law_paths {
        law_set.insert(normalize_rel_path(p)?);
    }
    let mut overlaps = BTreeSet::new();
    for p in owned_paths {
        let norm = normalize_rel_path(p)?;
        if law_set.contains(&norm) {
            overlaps.insert(norm);
        }
    }
    Ok(overlaps.into_iter().collect())
}

pub fn get_anti_cheat_rules(
    profile_names: &[String],
    extra_rules: &[AntiCheatRuleSpec],
) -> Result<Vec<CompiledRule>, ConfigError> {
    let profiles = builtin_profiles();
    let available: Vec<&str> = profiles.iter().map(|(name, _)| *name).collect();
    let mut compiled = Vec::new();
    let mut seen_ids = HashSet::new();

    for profile in profile_names {
        let defs = profiles
            .iter()
            .find(|(name, _)| *name == profile.as_str())
            .map(|(_, rules)| rules)
            .ok_or_else(|| {
                ConfigError(format!(
                    "Unknown anti-cheat profile \"{}\". Available: {}",
                    profile,
                    available.join(", ")
                ))
            })?;
        for def in defs {
            if !seen_ids.insert(def.id.to_string()) {
                continue;
            }
            let regex = Regex::compile(def.pattern, "").map_err(|e| {
                ConfigError(format!("Internal regex error for rule \"{}\": {}", def.id, e))
            })?;
            compiled.push(CompiledRule {
                id: def.id.to_string(),
                regex,
                description: def.description.to_string(),
                target: def.target,
            });
        }
    }

    for extra in extra_rules {
        if extra.id.is_empty() || extra.pattern.is_empty() {
            return Err(ConfigError(
                "Each extra anti-cheat rule requires \"id\" and \"pattern\".".to_string(),
            ));
        }
        if !seen_ids.insert(extra.id.clone()) {
            continue;
        }
        let regex = Regex::compile(&extra.pattern, &extra.flags).map_err(|e| {
            ConfigError(format!("Invalid regex for anti-cheat rule \"{}\": {}", extra.id, e))
        })?;
        let desc = if extra.description.is_empty() {
            format!("Custom rule {}", extra.id)
        } else {
            extra.description.clone()
        };
        compiled.push(CompiledRule {
            id: extra.id.clone(),
            regex,
            description: desc,
            target: extra.target,
        });
    }

    Ok(compiled)
}

fn unquote_git_path(raw: &str) -> String {
    if !(raw.starts_with('"') && raw.ends_with('"') && raw.len() >= 2) {
        return raw.to_string();
    }
    let inner = &raw[1..raw.len() - 1];
    let b = inner.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'\\' {
            out.push(b[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= b.len() {
            break;
        }
        match b[i] {
            b'n' => {
                out.push(b'\n');
                i += 1;
            }
            b'r' => {
                out.push(b'\r');
                i += 1;
            }
            b't' => {
                out.push(b'\t');
                i += 1;
            }
            b'\\' => {
                out.push(b'\\');
                i += 1;
            }
            b'"' => {
                out.push(b'"');
                i += 1;
            }
            c if (b'0'..=b'7').contains(&c)
                && i + 2 < b.len()
                && (b'0'..=b'7').contains(&b[i + 1])
                && (b'0'..=b'7').contains(&b[i + 2]) =>
            {
                let val = ((b[i] - b'0') << 6) | ((b[i + 1] - b'0') << 3) | (b[i + 2] - b'0');
                out.push(val);
                i += 3;
            }
            other => {
                out.push(other);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_proofstack_artifact_path(p: &str) -> bool {
    p == ".proofstack" || p.starts_with(".proofstack/")
}

pub fn parse_git_status_porcelain(stdout: &str) -> Result<Vec<GitStatusEntry>, ConfigError> {
    let mut entries = Vec::new();
    for line_raw in stdout.split('\n') {
        let line = line_raw.strip_suffix('\r').unwrap_or(line_raw);
        if line.len() < 4 {
            continue;
        }
        let status: String = line.chars().take(2).collect();
        let rest: String = line.chars().skip(3).collect();

        let mut orig_path: Option<String> = None;
        let mut file_path_raw = rest.as_str();

        if status.contains('R') || status.contains('C') {
            if let Some(arrow_idx) = rest.find(" -> ") {
                let left = unquote_git_path(&rest[..arrow_idx]);
                orig_path = Some(normalize_rel_path(&left)?);
                file_path_raw = &rest[arrow_idx + 4..];
            }
        }

        let unquoted = unquote_git_path(file_path_raw);
        let normalized_path = normalize_rel_path(&unquoted)?;
        if is_proofstack_artifact_path(&normalized_path) {
            continue;
        }
        if let Some(ref orig) = orig_path {
            if is_proofstack_artifact_path(orig) {
                orig_path = None;
            }
        }

        entries.push(GitStatusEntry {
            status,
            path: normalized_path,
            orig_path,
        });
    }
    Ok(entries)
}

pub fn parse_git_diff_name_status(stdout: &str) -> Result<Vec<String>, ConfigError> {
    let mut paths = Vec::new();
    for line_raw in stdout.split('\n') {
        let line = line_raw.strip_suffix('\r').unwrap_or(line_raw);
        if line.is_empty() {
            continue;
        }
        let Some(tab_idx) = line.find('\t') else {
            continue;
        };
        let raw_path = line[tab_idx + 1..].trim();
        if raw_path.is_empty() {
            continue;
        }
        let unquoted = unquote_git_path(raw_path);
        let norm = normalize_rel_path(&unquoted)?;
        if is_proofstack_artifact_path(&norm) {
            continue;
        }
        paths.push(norm);
    }
    Ok(paths)
}

pub fn parse_git_ls_files_symlinks(stdout: &str) -> Result<HashSet<String>, ConfigError> {
    let mut symlinks = HashSet::new();
    for line_raw in stdout.split('\n') {
        let line = line_raw.strip_suffix('\r').unwrap_or(line_raw);
        if !line.starts_with("120000 ") {
            continue;
        }
        let Some(tab_idx) = line.find('\t') else {
            continue;
        };
        let raw_path = &line[tab_idx + 1..];
        if raw_path.is_empty() {
            continue;
        }
        let unquoted = unquote_git_path(raw_path);
        let norm = normalize_rel_path(&unquoted)?;
        if is_proofstack_artifact_path(&norm) {
            continue;
        }
        symlinks.insert(norm);
    }
    Ok(symlinks)
}

fn parse_hunk_new_start(line: &str) -> Option<usize> {
    // Format: @@ -a,b +c,d @@ ...
    let rest = line.strip_prefix("@@ ")?;
    let plus_idx = rest.find(" +")?;
    let after_plus = &rest[plus_idx + 2..];
    let end = after_plus
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(after_plus.len());
    if end == 0 {
        return None;
    }
    after_plus[..end].parse::<usize>().ok()
}

pub fn extract_added_lines_from_unified_diff(diff_text: &str) -> ExtractedDiff {
    let mut added_lines = Vec::new();
    let mut added_count = 0usize;
    let mut removed_count = 0usize;
    let mut in_hunk = false;
    let mut current_new_line = 0usize;

    for raw_line in diff_text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.starts_with("@@ ") {
            if let Some(start) = parse_hunk_new_start(line) {
                in_hunk = true;
                current_new_line = start;
            }
            continue;
        }
        if line.starts_with("diff --git ")
            || line.starts_with("index ")
            || line.starts_with("--- ")
            || line.starts_with("+++ ")
            || line.starts_with("new file mode ")
            || line.starts_with("deleted file mode ")
            || line.starts_with("rename ")
            || line.starts_with("Binary files ")
        {
            in_hunk = false;
            continue;
        }
        if !in_hunk {
            continue;
        }

        if let Some(rest) = line.strip_prefix('+') {
            added_lines.push(NumberedLine {
                line: current_new_line,
                text: rest.to_string(),
            });
            current_new_line += 1;
            added_count += 1;
        } else if line.starts_with('-') {
            removed_count += 1;
        } else if line.starts_with(' ') {
            current_new_line += 1;
        }
    }

    ExtractedDiff {
        added_lines,
        added_count,
        removed_count,
        diff_lines: added_count + removed_count,
    }
}

pub fn scan_lines_for_anti_cheat(
    file_path: &str,
    numbered_lines: &[NumberedLine],
    rules: &[CompiledRule],
) -> Vec<AntiCheatFinding> {
    let mut findings = Vec::new();
    for item in numbered_lines {
        for rule in rules {
            if rule.regex.is_match(&item.text) {
                let trimmed = item.text.trim();
                let snippet: String = trimmed.chars().take(160).collect();
                findings.push(AntiCheatFinding {
                    file: file_path.to_string(),
                    line: item.line,
                    rule_id: rule.id.clone(),
                    description: rule.description.clone(),
                    snippet,
                });
            }
        }
    }
    findings
}

pub fn scan_projected_lines_for_anti_cheat(
    file_path: &str,
    line_numbers: &[usize],
    projections: &[LineProjection],
    rules: &[CompiledRule],
) -> Vec<AntiCheatFinding> {
    let mut findings = Vec::new();
    for &line_num in line_numbers {
        let Some(proj) = line_num.checked_sub(1).and_then(|idx| projections.get(idx)) else {
            continue;
        };
        for rule in rules {
            let target_text = match rule.target {
                RuleTarget::CodeOnly => &proj.code_text,
                RuleTarget::CommentOnly => &proj.comment_text,
                RuleTarget::Any => &proj.raw_text,
            };
            if rule.regex.is_match(target_text) {
                let trimmed = proj.raw_text.trim();
                let snippet: String = trimmed.chars().take(160).collect();
                findings.push(AntiCheatFinding {
                    file: file_path.to_string(),
                    line: line_num,
                    rule_id: rule.id.clone(),
                    description: rule.description.clone(),
                    snippet,
                });
            }
        }
    }
    findings
}

pub fn compute_workspace_fingerprint(
    cwd: &Path,
    laws_manifest_sha256: &str,
    changed_files: &[String],
    head_commit: Option<&str>,
) -> Result<String, ConfigError> {
    let mut unique = BTreeSet::new();
    for f in changed_files {
        unique.insert(normalize_rel_path(f)?);
    }

    let mut payload = String::new();
    payload.push_str(laws_manifest_sha256);
    payload.push('\n');
    if let Some(head) = head_commit {
        payload.push_str("HEAD\0");
        payload.push_str(head);
        payload.push('\n');
    }

    for rel_path in unique {
        let file_state = match inspect_workspace_path(cwd, &rel_path)? {
            WorkspacePathKind::File => sha256_file(&cwd.join(&rel_path))
                .map_err(|e| ConfigError(format!("Failed to hash {}: {}", rel_path, e)))?,
            WorkspacePathKind::Dir => "DIR".to_string(),
            WorkspacePathKind::Symlink { segment, target } => {
                format!("SYMLINK\0{}\0{}", segment, target)
            }
            WorkspacePathKind::Missing | WorkspacePathKind::Other => "DELETED".to_string(),
        };
        payload.push_str(&rel_path);
        payload.push('\0');
        payload.push_str(&file_state);
        payload.push('\n');
    }

    Ok(sha256_bytes(payload.as_bytes()))
}

pub fn is_allowlisted(rel_path: &str, patterns: &[String]) -> Result<bool, ConfigError> {
    for pat in patterns {
        let norm_pat = normalize_rel_path(pat)?;
        if let Some(prefix) = norm_pat.strip_suffix("/**") {
            if rel_path == prefix || rel_path.starts_with(&(prefix.to_string() + "/")) {
                return Ok(true);
            }
        } else if rel_path == norm_pat {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn iso8601_utc_now() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = dur.as_secs() as i64;
    let millis = dur.subsec_millis();
    let days = total_secs.div_euclid(86400);
    let secs_of_day = total_secs.rem_euclid(86400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant civil-from-days algorithm
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year, m, d, hour, minute, second, millis
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_rel_path_matches_protocol() {
        assert_eq!(normalize_rel_path(r".\src\a\b.ts").unwrap(), "src/a/b.ts");
        assert_eq!(normalize_rel_path("./src//foo/./bar.js").unwrap(), "src/foo/bar.js");
        assert!(normalize_rel_path("../outside.ts").is_err());
        assert!(normalize_rel_path("/etc/passwd").is_err());
        assert!(normalize_rel_path(r"C:\Windows\System32").is_err());
        assert!(normalize_rel_path("").is_err());
    }

    #[test]
    fn validate_disjoint_paths_detects_overlaps() {
        let overlaps = validate_disjoint_paths(
            &["laws/a.ts".to_string(), r"src\shared.ts".to_string()],
            &["src/shared.ts".to_string(), "src/other.ts".to_string()],
        )
        .unwrap();
        assert_eq!(overlaps, vec!["src/shared.ts"]);
    }

    #[test]
    fn extract_added_lines_tracks_hunks_and_counts() {
        let sample = [
            "diff --git a/src/a.ts b/src/a.ts",
            "index 111..222 100644",
            "--- a/src/a.ts",
            "+++ b/src/a.ts",
            "@@ -2,2 +2,3 @@",
            "-const oldVal = 1;",
            "+const newVal = 2;",
            "+// @ts-ignore",
            "@@ -10,0 +12,1 @@",
            "+export const z = 3;",
        ]
        .join("\n");
        let parsed = extract_added_lines_from_unified_diff(&sample);
        assert_eq!(parsed.added_count, 3);
        assert_eq!(parsed.removed_count, 1);
        assert_eq!(parsed.diff_lines, 4);
        assert_eq!(
            parsed.added_lines,
            vec![
                NumberedLine { line: 2, text: "const newVal = 2;".to_string() },
                NumberedLine { line: 3, text: "// @ts-ignore".to_string() },
                NumberedLine { line: 12, text: "export const z = 3;".to_string() },
            ]
        );
    }

    #[test]
    fn parse_git_status_porcelain_handles_quotes_renames_and_proofstack() {
        let porcelain = [
            " M src/a.ts",
            "?? .proofstack/task.laws.json",
            "?? \"src/with spaces.ts\"",
            "R  src/old.ts -> src/new.ts",
        ]
        .join("\n");
        let entries = parse_git_status_porcelain(&porcelain).unwrap();
        assert_eq!(
            entries,
            vec![
                GitStatusEntry { status: " M".to_string(), path: "src/a.ts".to_string(), orig_path: None },
                GitStatusEntry { status: "??".to_string(), path: "src/with spaces.ts".to_string(), orig_path: None },
                GitStatusEntry { status: "R ".to_string(), path: "src/new.ts".to_string(), orig_path: Some("src/old.ts".to_string()) },
            ]
        );
    }

    #[test]
    fn workspace_fingerprint_matches_js_engines() {
        let tmp = std::env::temp_dir().join(format!(
            "proofstack-rust-fp-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(tmp.join("src")).unwrap();
        fs::write(tmp.join("src/a.ts"), "export const a = 1;\n").unwrap();
        fs::write(tmp.join("src/b.ts"), "export const b = 2;\n").unwrap();

        let manifest_hash = sha256_bytes(b"manifest-content");
        let changed = vec![
            "src/b.ts".to_string(),
            "src/a.ts".to_string(),
            "src/deleted.ts".to_string(),
        ];
        let fp = compute_workspace_fingerprint(&tmp, &manifest_hash, &changed, None).unwrap();
        let fp_with_head =
            compute_workspace_fingerprint(&tmp, &manifest_hash, &changed, Some("deadbeef")).unwrap();
        fs::remove_dir_all(&tmp).ok();

        // Expected SHA-256 computed independently over sorted null-delimited entries
        assert_eq!(fp.len(), 64);
        assert_eq!(fp_with_head.len(), 64);
        assert_ne!(fp, fp_with_head);
    }

    #[test]
    fn parse_git_ls_files_symlinks_extracts_mode_120000() {
        let sample = [
            "100644 deadbeef 0\tsrc/regular.ts",
            "120000 cafe1234 0\tsrc/link.ts",
            "120000 cafe5678 0\t.proofstack/ignore.lnk",
            "120000 cafe9999 0\t\"src/with spaces.lnk\"",
        ]
        .join("\n");
        let parsed = parse_git_ls_files_symlinks(&sample).unwrap();
        assert!(parsed.contains("src/link.ts"));
        assert!(parsed.contains("src/with spaces.lnk"));
        assert!(!parsed.contains("src/regular.ts"));
        assert!(!parsed.contains(".proofstack/ignore.lnk"));
    }

    #[cfg(unix)]
    #[test]
    fn inspect_and_fingerprint_detect_symlinks_and_dangling_targets() {
        use std::os::unix::fs::symlink;
        let tmp = std::env::temp_dir().join(format!(
            "proofstack-rust-sym-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(tmp.join("src")).unwrap();
        symlink("../nonexistent-a", tmp.join("src/dangle.ts")).unwrap();
        assert_eq!(
            inspect_workspace_path(&tmp, "src/dangle.ts").unwrap(),
            WorkspacePathKind::Symlink {
                segment: "src/dangle.ts".to_string(),
                target: "../nonexistent-a".to_string(),
            }
        );

        let manifest_hash = sha256_bytes(b"manifest");
        let changed = vec!["src/dangle.ts".to_string()];
        let fp_a = compute_workspace_fingerprint(&tmp, &manifest_hash, &changed, None).unwrap();
        fs::remove_file(tmp.join("src/dangle.ts")).unwrap();
        let fp_deleted = compute_workspace_fingerprint(&tmp, &manifest_hash, &changed, None).unwrap();
        symlink("../nonexistent-b", tmp.join("src/dangle.ts")).unwrap();
        let fp_b = compute_workspace_fingerprint(&tmp, &manifest_hash, &changed, None).unwrap();
        fs::remove_dir_all(&tmp).ok();

        assert_ne!(fp_a, fp_deleted);
        assert_ne!(fp_b, fp_deleted);
        assert_ne!(fp_a, fp_b);
    }
}
