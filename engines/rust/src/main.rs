mod json;
mod lexer;
mod protocol;
mod regex_lite;
mod sha256;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use json::{parse_json, JsonValue};
use lexer::{project_file_lines, LangSyntax};
use protocol::{
    builtin_profiles, compute_workspace_fingerprint, extract_added_lines_from_unified_diff,
    get_anti_cheat_rules, inspect_workspace_path, is_allowlisted, iso8601_utc_now,
    normalize_rel_path, parse_git_diff_name_status, parse_git_ls_files_symlinks,
    parse_git_status_porcelain, scan_lines_for_anti_cheat, scan_projected_lines_for_anti_cheat,
    validate_disjoint_paths, AntiCheatFinding, AntiCheatRuleSpec, ConfigError, FrozenLawFile,
    GitStatusEntry, LawClaim, LawsManifest, NumberedLine, RuleTarget, ScanMode, VerifyCommand,
    WorkspacePathKind, SCHEMA_VERSION,
};
use sha256::sha256_file;

const ENGINE_NAME: &str = "rust-gate";
const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
const DEFAULT_CMD_TIMEOUT_MS: u64 = 120_000;
const OUTPUT_TAIL_CHARS: usize = 4000;
const MAX_FAILURE_LINES: usize = 12;
const MAX_FAILURE_LINE_CHARS: usize = 200;
/// What a line of a failed command's output contains when it says what failed. The same list in every engine.
const FAILURE_MARKERS: [&str; 9] = ["not ok", "FAIL", "✖", "✗", "Error", "error:", "panicked", "ETIMEDOUT", "timed out"];
const EMPTY_TREE_SHA: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

struct BaselineState {
    baseline_mode: &'static str,
    diff_ref: Option<String>,
    head_commit: Option<String>,
    history_valid: bool,
    history_reason: Option<String>,
}

struct ParsedArgs {
    flags: HashMap<String, Vec<String>>,
}

struct LawIntegrityViolation {
    path: String,
    reason: &'static str,
    expected_sha256: String,
    actual_sha256: Option<String>,
}

struct CommandExecResult {
    name: String,
    cmd: String,
    exit_code: i32,
    passed: bool,
    duration_ms: u128,
    stdout_tail: String,
    stderr_tail: String,
    failure_lines: Vec<String>,
}

fn parse_args(args: &[String], boolean_flags: &[&str]) -> Result<ParsedArgs, ConfigError> {
    let bool_set: HashSet<&str> = boolean_flags.iter().copied().collect();
    let mut flags: HashMap<String, Vec<String>> = HashMap::new();
    let mut i = 0;

    while i < args.len() {
        let token = &args[i];
        if !token.starts_with("--") {
            i += 1;
            continue;
        }
        if let Some(eq_idx) = token.find('=') {
            let key = token[2..eq_idx].to_string();
            let val = token[eq_idx + 1..].to_string();
            flags.entry(key).or_default().push(val);
            i += 1;
            continue;
        }
        let key = token[2..].to_string();
        if bool_set.contains(key.as_str()) {
            flags.entry(key).or_default().push("true".to_string());
            i += 1;
            continue;
        }
        let next = args.get(i + 1).ok_or_else(|| {
            ConfigError(format!("Missing value for flag --{}", key))
        })?;
        if next.starts_with("--") {
            return Err(ConfigError(format!("Missing value for flag --{}", key)));
        }
        flags.entry(key).or_default().push(next.clone());
        i += 2;
    }

    Ok(ParsedArgs { flags })
}

fn get_one<'a>(flags: &'a HashMap<String, Vec<String>>, key: &str) -> Option<&'a str> {
    flags.get(key).and_then(|v| v.last()).map(|s| s.as_str())
}

fn has_flag(flags: &HashMap<String, Vec<String>>, key: &str) -> bool {
    flags.contains_key(key)
}

fn resolve_cwd(flags: &HashMap<String, Vec<String>>) -> Result<PathBuf, ConfigError> {
    let raw = match get_one(flags, "cwd") {
        Some(dir) => PathBuf::from(dir),
        None => env::current_dir().map_err(|e| ConfigError(format!("Cannot read cwd: {}", e)))?,
    };
    if raw.is_absolute() {
        Ok(raw)
    } else {
        let cur = env::current_dir().map_err(|e| ConfigError(format!("Cannot read cwd: {}", e)))?;
        Ok(cur.join(raw))
    }
}

fn relative_posix(base: &Path, target: &Path) -> Result<String, ConfigError> {
    let base_canon = fs::canonicalize(base).unwrap_or_else(|_| base.to_path_buf());
    let target_canon = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    if let Ok(rel) = target_canon.strip_prefix(&base_canon) {
        let mut parts = Vec::new();
        for comp in rel.components() {
            if let Component::Normal(s) = comp {
                parts.push(s.to_string_lossy().into_owned());
            }
        }
        return normalize_rel_path(&parts.join("/"));
    }
    if let Ok(rel) = target.strip_prefix(base) {
        let mut parts = Vec::new();
        for comp in rel.components() {
            if let Component::Normal(s) = comp {
                parts.push(s.to_string_lossy().into_owned());
            }
        }
        return normalize_rel_path(&parts.join("/"));
    }
    Err(ConfigError("Output path is outside workspace root".to_string()))
}

fn read_json_file(abs_path: &Path) -> Result<JsonValue, ConfigError> {
    let meta = fs::symlink_metadata(abs_path)
        .map_err(|_| ConfigError(format!("JSON file not found: {}", abs_path.display())))?;
    if meta.file_type().is_symlink() {
        return Err(ConfigError(format!(
            "Refusing to read symlinked JSON file: {}",
            abs_path.display()
        )));
    }
    let content = fs::read_to_string(abs_path)
        .map_err(|_| ConfigError(format!("JSON file not found: {}", abs_path.display())))?;
    parse_json(&content)
        .map_err(|e| ConfigError(format!("Invalid JSON in {}: {}", abs_path.display(), e)))
}

fn write_json_file(abs_path: &Path, val: &JsonValue) -> Result<(), ConfigError> {
    if let Some(parent) = abs_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| ConfigError(format!("Failed to create directory {}: {}", parent.display(), e)))?;
    }
    fs::write(abs_path, val.to_pretty_document())
        .map_err(|e| ConfigError(format!("Failed to write {}: {}", abs_path.display(), e)))
}

fn run_git(cwd: &Path, args: &[&str]) -> Result<(i32, String, String), ConfigError> {
    let output = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|e| ConfigError(format!("Failed to execute git: {}", e)))?;
    Ok((
        output.status.code().unwrap_or(1),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    ))
}

fn is_git_repo(cwd: &Path) -> bool {
    if !cwd.exists() {
        return false;
    }
    run_git(cwd, &["rev-parse", "--is-inside-work-tree"])
        .map(|(s, out, _)| s == 0 && out.trim() == "true")
        .unwrap_or(false)
}

fn get_git_symlink_paths(cwd: &Path) -> Result<HashSet<String>, ConfigError> {
    if !is_git_repo(cwd) {
        return Ok(HashSet::new());
    }
    let (status, stdout, _) = run_git(cwd, &["ls-files", "--stage"])?;
    if status != 0 {
        return Ok(HashSet::new());
    }
    parse_git_ls_files_symlinks(&stdout)
}

fn assert_git_repo(cwd: &Path) -> Result<(), ConfigError> {
    if !cwd.exists() {
        return Err(ConfigError(format!("Working directory does not exist: {}", cwd.display())));
    }
    let (status, stdout, _) = run_git(cwd, &["rev-parse", "--is-inside-work-tree"])?;
    if status != 0 || stdout.trim() != "true" {
        return Err(ConfigError(format!("Directory is not a git work tree: {}", cwd.display())));
    }
    Ok(())
}

fn get_git_head(cwd: &Path) -> Option<String> {
    let Ok((status, stdout, _)) = run_git(cwd, &["rev-parse", "--verify", "HEAD"]) else {
        return None;
    };
    if status != 0 {
        return None;
    }
    let sha = stdout.trim().to_ascii_lowercase();
    if sha.is_empty() {
        None
    } else {
        Some(sha)
    }
}

fn is_git_ancestor(cwd: &Path, base_commit: &str) -> bool {
    run_git(cwd, &["merge-base", "--is-ancestor", base_commit, "HEAD"])
        .map(|(s, _, _)| s == 0)
        .unwrap_or(false)
}

fn parse_expected_sha256(raw: Option<&str>) -> Result<Option<String>, ConfigError> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim().to_ascii_lowercase();
    if trimmed.len() != 64 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ConfigError(format!(
            "Invalid --expected-laws-sha256 \"{}\". Expected 64 lowercase/uppercase hex characters.",
            s
        )));
    }
    Ok(Some(trimmed))
}

fn resolve_baseline(cwd: &Path, manifest: &LawsManifest) -> BaselineState {
    let head_commit = get_git_head(cwd);
    let Some(ref base_opt) = manifest.base_commit else {
        return BaselineState {
            baseline_mode: "legacy-HEAD",
            diff_ref: head_commit.as_ref().map(|_| "HEAD".to_string()),
            head_commit,
            history_valid: true,
            history_reason: None,
        };
    };
    let Some(ref base_sha) = base_opt else {
        return BaselineState {
            baseline_mode: "baseCommit",
            diff_ref: Some(EMPTY_TREE_SHA.to_string()),
            head_commit,
            history_valid: true,
            history_reason: None,
        };
    };
    let Some(ref head_sha) = head_commit else {
        return BaselineState {
            baseline_mode: "baseCommit",
            diff_ref: None,
            head_commit: None,
            history_valid: false,
            history_reason: Some(format!(
                "HEAD is unborn while manifest requires baseCommit {}",
                base_sha
            )),
        };
    };
    if !is_git_ancestor(cwd, base_sha) {
        return BaselineState {
            baseline_mode: "baseCommit",
            diff_ref: None,
            head_commit: Some(head_sha.clone()),
            history_valid: false,
            history_reason: Some(format!(
                "baseCommit {} is not an ancestor of HEAD (history rewritten or reset)",
                base_sha
            )),
        };
    }
    BaselineState {
        baseline_mode: "baseCommit",
        diff_ref: Some(base_sha.clone()),
        head_commit: Some(head_sha.clone()),
        history_valid: true,
        history_reason: None,
    }
}

fn tail_chars(text: &str, max_chars: usize) -> String {
    let total = text.chars().count();
    if total <= max_chars {
        return text.to_string();
    }
    text.chars().skip(total - max_chars).collect()
}

/// The lines of a failed command that say what failed: those with a failure marker, or the last non-empty ones
/// when none has. They come from the whole output, so a failure early in a long run is not lost with the tail.
fn failure_lines_of(output: &str) -> Vec<String> {
    let lines: Vec<&str> = output.split('\n').map(|l| l.trim_end()).filter(|l| !l.is_empty()).collect();
    let failed: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|l| {
            let t = l.trim_start();
            // Passing tests, and TAP fields that repeat the failure without saying anything about it.
            if t.starts_with("ok ") || t.starts_with("# Subtest") || t.contains('✔') {
                return false;
            }
            if t.starts_with("name: ") || t == "error: |-" {
                return false;
            }
            FAILURE_MARKERS.iter().any(|m| t.contains(m))
        })
        .collect();
    let picked: Vec<&str> = if failed.is_empty() {
        lines[lines.len().saturating_sub(MAX_FAILURE_LINES)..].to_vec()
    } else {
        failed.into_iter().take(MAX_FAILURE_LINES).collect()
    };
    picked.iter().map(|l| l.chars().take(MAX_FAILURE_LINE_CHARS).collect()).collect()
}

#[cfg(windows)]
fn build_shell_command(cmd_str: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new("cmd");
    cmd.raw_arg(format!("/C \"{}\"", cmd_str));
    cmd
}

#[cfg(not(windows))]
fn build_shell_command(cmd_str: &str) -> Command {
    let mut cmd = Command::new("sh");
    cmd.arg("-c").arg(cmd_str);
    cmd
}

fn run_shell_command(cwd: &Path, item: &VerifyCommand) -> CommandExecResult {
    let timeout_ms = item.timeout_ms.unwrap_or(DEFAULT_CMD_TIMEOUT_MS);
    let started = Instant::now();

    let mut command = build_shell_command(&item.cmd);
    command.current_dir(cwd).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = match command.spawn() {
        Ok(c) => c,
        Err(e) => {
            return CommandExecResult {
                name: item.name.clone(),
                cmd: item.cmd.clone(),
                exit_code: 1,
                passed: false,
                duration_ms: started.elapsed().as_millis(),
                stdout_tail: String::new(),
                stderr_tail: tail_chars(&e.to_string(), OUTPUT_TAIL_CHARS),
                failure_lines: failure_lines_of(&e.to_string()),
            };
        }
    };

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut r) = stdout_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut r) = stderr_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let timeout = Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(1),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break 1;
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(_) => break 1,
        }
    };

    let stdout_raw = out_handle.join().unwrap_or_default();
    let mut stderr_raw = err_handle.join().unwrap_or_default();
    if timed_out {
        stderr_raw.push_str(&format!("\nCommand timed out after {}ms", timeout_ms));
    }

    let passed = exit_code == 0 && !timed_out;
    CommandExecResult {
        name: item.name.clone(),
        cmd: item.cmd.clone(),
        exit_code,
        passed,
        duration_ms: started.elapsed().as_millis(),
        stdout_tail: tail_chars(&stdout_raw, OUTPUT_TAIL_CHARS),
        stderr_tail: tail_chars(&stderr_raw, OUTPUT_TAIL_CHARS),
        failure_lines: if passed { Vec::new() } else { failure_lines_of(&format!("{}\n{}", stdout_raw, stderr_raw)) },
    }
}

fn parse_string_array(val: Option<&JsonValue>, field_name: &str) -> Result<Vec<String>, ConfigError> {
    let Some(v) = val else {
        return Ok(Vec::new());
    };
    let arr = v
        .as_array()
        .ok_or_else(|| ConfigError(format!("Field \"{}\" must be an array.", field_name)))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .ok_or_else(|| ConfigError(format!("Entries in \"{}\" must be strings.", field_name)))?;
        out.push(s.to_string());
    }
    Ok(out)
}

fn parse_extra_rules(val: Option<&JsonValue>) -> Result<Vec<AntiCheatRuleSpec>, ConfigError> {
    let Some(v) = val else {
        return Ok(Vec::new());
    };
    let arr = v
        .as_array()
        .ok_or_else(|| ConfigError("Field \"extraAntiCheatRules\" must be an array.".to_string()))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let pattern = item.get("pattern").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let flags = item.get("flags").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let description = item
            .get("description")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let target = match item.get("target") {
            None | Some(JsonValue::Null) => RuleTarget::Any,
            Some(v) => match v.as_str() {
                Some("code") => RuleTarget::CodeOnly,
                Some("comment") => RuleTarget::CommentOnly,
                Some("any") => RuleTarget::Any,
                _ => {
                    return Err(ConfigError(
                        "extraAntiCheatRules \"target\" must be \"code\", \"comment\", or \"any\".".to_string(),
                    ))
                }
            },
        };
        out.push(AntiCheatRuleSpec {
            id,
            pattern,
            flags,
            description,
            target,
        });
    }
    Ok(out)
}

fn parse_laws_claims(val: Option<&JsonValue>) -> Result<Vec<LawClaim>, ConfigError> {
    let Some(v) = val else {
        return Ok(Vec::new());
    };
    let arr = v
        .as_array()
        .ok_or_else(|| ConfigError("Field \"laws\" must be an array.".to_string()))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item
            .get("id")
            .and_then(|x| x.as_str())
            .ok_or_else(|| ConfigError("Each law entry requires \"id\".".to_string()))?
            .to_string();
        let statement = item
            .get("statement")
            .and_then(|x| x.as_str())
            .ok_or_else(|| ConfigError("Each law entry requires \"statement\".".to_string()))?
            .to_string();
        out.push(LawClaim { id, statement });
    }
    Ok(out)
}

fn parse_verify_commands(val: Option<&JsonValue>) -> Result<Vec<VerifyCommand>, ConfigError> {
    let Some(v) = val else {
        return Ok(Vec::new());
    };
    let arr = v
        .as_array()
        .ok_or_else(|| ConfigError("Field \"verifyCommands\" must be an array.".to_string()))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let cmd = item
            .get("cmd")
            .and_then(|x| x.as_str())
            .ok_or_else(|| ConfigError("Each verifyCommands entry requires \"cmd\".".to_string()))?
            .to_string();
        let name = item
            .get("name")
            .and_then(|x| x.as_str())
            .unwrap_or(cmd.as_str())
            .to_string();
        let timeout_ms = match item.get("timeoutMs") {
            Some(JsonValue::Null) | None => None,
            Some(other) => {
                let n = other
                    .as_i64()
                    .ok_or_else(|| ConfigError("timeoutMs must be an integer.".to_string()))?;
                if n <= 0 {
                    return Err(ConfigError("timeoutMs must be positive.".to_string()));
                }
                Some(n as u64)
            }
        };
        out.push(VerifyCommand {
            name,
            cmd,
            timeout_ms,
        });
    }
    Ok(out)
}

fn validate_laws_manifest(raw: &JsonValue) -> Result<LawsManifest, ConfigError> {
    if raw.as_object().is_none() {
        return Err(ConfigError("Laws manifest must be a JSON object.".to_string()));
    }
    let schema = raw
        .get("schemaVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if schema != SCHEMA_VERSION {
        return Err(ConfigError(format!(
            "Unsupported schemaVersion \"{}\". Expected \"{}\".",
            schema, SCHEMA_VERSION
        )));
    }
    let task_id = raw
        .get("taskId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if task_id.trim().is_empty() {
        return Err(ConfigError("Laws manifest requires a non-empty \"taskId\".".to_string()));
    }
    let owned_raw = parse_string_array(raw.get("ownedFiles"), "ownedFiles")?;
    if owned_raw.is_empty() {
        return Err(ConfigError(
            "Laws manifest requires a non-empty \"ownedFiles\" array.".to_string(),
        ));
    }

    let law_files_arr = raw
        .get("lawFiles")
        .and_then(|v| v.as_array())
        .ok_or_else(|| ConfigError("Laws manifest requires a \"lawFiles\" array.".to_string()))?;

    let mut law_files = Vec::with_capacity(law_files_arr.len());
    let mut law_paths = Vec::with_capacity(law_files_arr.len());
    for item in law_files_arr {
        let p = item
            .get("path")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ConfigError("Each entry in \"lawFiles\" must have \"path\" and \"sha256\".".to_string()))?;
        let h = item
            .get("sha256")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ConfigError("Each entry in \"lawFiles\" must have \"path\" and \"sha256\".".to_string()))?;
        let norm = normalize_rel_path(p)?;
        law_paths.push(norm.clone());
        law_files.push(FrozenLawFile {
            path: norm,
            sha256: h.to_string(),
        });
    }

    let mut owned_files = Vec::with_capacity(owned_raw.len());
    for p in owned_raw {
        owned_files.push(normalize_rel_path(&p)?);
    }

    let overlaps = validate_disjoint_paths(&law_paths, &owned_files)?;
    if !overlaps.is_empty() {
        return Err(ConfigError(format!(
            "Disjoint ownership violation: files appear in both lawFiles and ownedFiles: {}",
            overlaps.join(", ")
        )));
    }

    let profiles_raw = parse_string_array(raw.get("profiles"), "profiles")?;
    let profiles = if profiles_raw.is_empty() {
        vec!["generic".to_string()]
    } else {
        profiles_raw
    };
    let scan_mode = match raw.get("scanMode") {
        None | Some(JsonValue::Null) => ScanMode::Line,
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| ConfigError("scanMode must be \"line\" or \"code-aware\".".to_string()))?;
            ScanMode::parse(s)?
        }
    };

    let base_commit = match raw.get("baseCommit") {
        None => None,
        Some(JsonValue::Null) => Some(None),
        Some(JsonValue::Str(s)) => {
            if s.len() < 7 || s.len() > 64 || !s.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(ConfigError(
                    "Laws manifest \"baseCommit\" must be a hex commit SHA or null.".to_string(),
                ));
            }
            Some(Some(s.to_ascii_lowercase()))
        }
        Some(_) => {
            return Err(ConfigError(
                "Laws manifest \"baseCommit\" must be a hex commit SHA or null.".to_string(),
            ))
        }
    };

    let allowlist_paths = parse_string_array(raw.get("allowlistPaths"), "allowlistPaths")?;
    let extra_anti_cheat_rules = parse_extra_rules(raw.get("extraAntiCheatRules"))?;
    let laws = parse_laws_claims(raw.get("laws"))?;
    let verify_commands = parse_verify_commands(raw.get("verifyCommands"))?;
    let max_diff_lines = match raw.get("maxDiffLines") {
        None | Some(JsonValue::Null) => None,
        Some(v) => Some(
            v.as_i64()
                .ok_or_else(|| ConfigError("maxDiffLines must be an integer or null.".to_string()))?,
        ),
    };

    Ok(LawsManifest {
        schema_version: schema.to_string(),
        task_id,
        playbook: raw
            .get("playbook")
            .and_then(|v| v.as_str())
            .unwrap_or("feature")
            .to_string(),
        created_at: raw
            .get("createdAt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        base_commit,
        profiles,
        scan_mode,
        law_files,
        owned_files,
        allowlist_paths,
        extra_anti_cheat_rules,
        laws,
        verify_commands,
        max_diff_lines,
    })
}

fn manifest_to_json(m: &LawsManifest) -> JsonValue {
    let mut fields = vec![
        ("schemaVersion".to_string(), JsonValue::Str(m.schema_version.clone())),
        ("taskId".to_string(), JsonValue::Str(m.task_id.clone())),
        ("playbook".to_string(), JsonValue::Str(m.playbook.clone())),
        ("createdAt".to_string(), JsonValue::Str(m.created_at.clone())),
    ];
    if let Some(ref base_opt) = m.base_commit {
        fields.push((
            "baseCommit".to_string(),
            match base_opt {
                Some(s) => JsonValue::Str(s.clone()),
                None => JsonValue::Null,
            },
        ));
    }
    fields.extend(vec![
        (
            "profiles".to_string(),
            JsonValue::Array(m.profiles.iter().cloned().map(JsonValue::Str).collect()),
        ),
        (
            "scanMode".to_string(),
            JsonValue::Str(m.scan_mode.as_str().to_string()),
        ),
        (
            "lawFiles".to_string(),
            JsonValue::Array(
                m.law_files
                    .iter()
                    .map(|lf| {
                        JsonValue::Object(vec![
                            ("path".to_string(), JsonValue::Str(lf.path.clone())),
                            ("sha256".to_string(), JsonValue::Str(lf.sha256.clone())),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "ownedFiles".to_string(),
            JsonValue::Array(m.owned_files.iter().cloned().map(JsonValue::Str).collect()),
        ),
        (
            "allowlistPaths".to_string(),
            JsonValue::Array(m.allowlist_paths.iter().cloned().map(JsonValue::Str).collect()),
        ),
        (
            "extraAntiCheatRules".to_string(),
            JsonValue::Array(
                m.extra_anti_cheat_rules
                    .iter()
                    .map(|r| {
                        let mut entries = vec![
                            ("id".to_string(), JsonValue::Str(r.id.clone())),
                            ("pattern".to_string(), JsonValue::Str(r.pattern.clone())),
                        ];
                        if !r.flags.is_empty() {
                            entries.push(("flags".to_string(), JsonValue::Str(r.flags.clone())));
                        }
                        if !r.description.is_empty() {
                            entries.push(("description".to_string(), JsonValue::Str(r.description.clone())));
                        }
                        let target_str = match r.target {
                            RuleTarget::CodeOnly => Some("code"),
                            RuleTarget::CommentOnly => Some("comment"),
                            RuleTarget::Any => None,
                        };
                        if let Some(t) = target_str {
                            entries.push(("target".to_string(), JsonValue::Str(t.to_string())));
                        }
                        JsonValue::Object(entries)
                    })
                    .collect(),
            ),
        ),
        (
            "laws".to_string(),
            JsonValue::Array(
                m.laws
                    .iter()
                    .map(|l| {
                        JsonValue::Object(vec![
                            ("id".to_string(), JsonValue::Str(l.id.clone())),
                            ("statement".to_string(), JsonValue::Str(l.statement.clone())),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "verifyCommands".to_string(),
            JsonValue::Array(
                m.verify_commands
                    .iter()
                    .map(|c| {
                        let mut entries = vec![
                            ("name".to_string(), JsonValue::Str(c.name.clone())),
                            ("cmd".to_string(), JsonValue::Str(c.cmd.clone())),
                        ];
                        if let Some(t) = c.timeout_ms {
                            entries.push(("timeoutMs".to_string(), JsonValue::Int(t as i64)));
                        }
                        JsonValue::Object(entries)
                    })
                    .collect(),
            ),
        ),
        (
            "maxDiffLines".to_string(),
            match m.max_diff_lines {
                Some(n) => JsonValue::Int(n),
                None => JsonValue::Null,
            },
        ),
    ]);
    JsonValue::Object(fields)
}

fn check_laws_integrity(
    cwd: &Path,
    law_files: &[FrozenLawFile],
    git_symlink_paths: &HashSet<String>,
) -> Result<(&'static str, Vec<LawIntegrityViolation>), ConfigError> {
    let mut violations = Vec::new();
    for lf in law_files {
        let norm = normalize_rel_path(&lf.path)?;
        let info = inspect_workspace_path(cwd, &norm)?;
        if matches!(info, WorkspacePathKind::Symlink { .. }) || git_symlink_paths.contains(&norm) {
            violations.push(LawIntegrityViolation {
                path: norm,
                reason: "symlink_violation",
                expected_sha256: lf.sha256.clone(),
                actual_sha256: None,
            });
            continue;
        }
        if info != WorkspacePathKind::File {
            violations.push(LawIntegrityViolation {
                path: norm,
                reason: "missing",
                expected_sha256: lf.sha256.clone(),
                actual_sha256: None,
            });
            continue;
        }
        let abs = cwd.join(&norm);
        let actual = sha256_file(&abs)
            .map_err(|e| ConfigError(format!("Failed to hash {}: {}", norm, e)))?;
        if actual != lf.sha256 {
            violations.push(LawIntegrityViolation {
                path: norm,
                reason: "hash_mismatch",
                expected_sha256: lf.sha256.clone(),
                actual_sha256: Some(actual),
            });
        }
    }
    let status = if violations.is_empty() { "INTACT" } else { "TAMPERED" };
    Ok((status, violations))
}

struct OwnershipReport {
    entries: Vec<GitStatusEntry>,
    diff_paths: HashSet<String>,
    changed_files: Vec<String>,
    unauthorized_files: Vec<String>,
    symlink_violations: Vec<String>,
    baseline_mode: &'static str,
    history_status: &'static str,
    history_reason: Option<String>,
    status: &'static str,
}

fn check_ownership(
    cwd: &Path,
    owned_files: &[String],
    law_file_paths: &[String],
    intact_law_paths: &[String],
    baseline: &BaselineState,
    git_symlink_paths: &HashSet<String>,
) -> Result<OwnershipReport, ConfigError> {
    let (status_code, stdout, stderr) = run_git(cwd, &["status", "--porcelain", "-uall"])?;
    if status_code != 0 {
        return Err(ConfigError(format!("git status failed: {}", stderr.trim())));
    }
    let entries = parse_git_status_porcelain(&stdout)?;
    let mut owned_set = HashSet::new();
    for p in owned_files {
        owned_set.insert(normalize_rel_path(p)?);
    }
    let mut law_set = HashSet::new();
    for p in law_file_paths {
        law_set.insert(normalize_rel_path(p)?);
    }
    let mut intact_law_set = HashSet::new();
    for p in intact_law_paths {
        intact_law_set.insert(normalize_rel_path(p)?);
    }

    let mut changed_set = BTreeSet::new();
    let mut diff_paths = HashSet::new();

    for entry in &entries {
        changed_set.insert(entry.path.clone());
        if let Some(ref orig) = entry.orig_path {
            changed_set.insert(orig.clone());
        }
    }

    if baseline.baseline_mode == "baseCommit" && baseline.history_valid {
        if let Some(ref diff_ref) = baseline.diff_ref {
            let (diff_status, diff_stdout, diff_stderr) =
                run_git(cwd, &["diff", "--name-status", "--no-renames", diff_ref, "--"])?;
            if diff_status != 0 {
                return Err(ConfigError(format!(
                    "git diff failed against {}: {}",
                    diff_ref,
                    diff_stderr.trim()
                )));
            }
            for rel_path in parse_git_diff_name_status(&diff_stdout)? {
                diff_paths.insert(rel_path.clone());
                changed_set.insert(rel_path);
            }
        }
    }

    let mut candidates = BTreeSet::new();
    for p in &changed_set {
        candidates.insert(p.clone());
    }
    for p in &owned_set {
        candidates.insert(p.clone());
    }

    let mut symlink_violations_set = BTreeSet::new();
    for rel_path in candidates {
        let is_sym = git_symlink_paths.contains(&rel_path)
            || matches!(
                inspect_workspace_path(cwd, &rel_path)?,
                WorkspacePathKind::Symlink { .. }
            );
        if is_sym {
            symlink_violations_set.insert(rel_path.clone());
            changed_set.insert(rel_path);
        }
    }

    let mut unauthorized_set: BTreeSet<String> = symlink_violations_set.iter().cloned().collect();
    for rel_path in &changed_set {
        if symlink_violations_set.contains(rel_path) {
            continue;
        }
        if intact_law_set.contains(rel_path) {
            continue;
        }
        if !owned_set.contains(rel_path) || law_set.contains(rel_path) {
            unauthorized_set.insert(rel_path.clone());
        }
    }

    let changed_files: Vec<String> = changed_set.into_iter().collect();
    let unauthorized_files: Vec<String> = unauthorized_set.into_iter().collect();
    let symlink_violations: Vec<String> = symlink_violations_set.into_iter().collect();
    let history_status = if baseline.history_valid { "OK" } else { "DIVERGED" };
    let status = if baseline.history_valid && unauthorized_files.is_empty() {
        "CLEAN"
    } else {
        "VIOLATION"
    };

    Ok(OwnershipReport {
        entries,
        diff_paths,
        changed_files,
        unauthorized_files,
        symlink_violations,
        baseline_mode: baseline.baseline_mode,
        history_status,
        history_reason: baseline.history_reason.clone(),
        status,
    })
}

struct AntiCheatReport {
    status: &'static str,
    scan_mode: ScanMode,
    diff_lines: usize,
    max_diff_lines: Option<i64>,
    findings: Vec<AntiCheatFinding>,
}

fn check_anti_cheat(
    cwd: &Path,
    manifest: &LawsManifest,
    ownership: &OwnershipReport,
    baseline: &BaselineState,
    scan_mode: ScanMode,
) -> Result<AntiCheatReport, ConfigError> {
    if !baseline.history_valid {
        return Ok(AntiCheatReport {
            status: "CLEAN",
            scan_mode,
            diff_lines: 0,
            max_diff_lines: manifest.max_diff_lines,
            findings: Vec::new(),
        });
    }

    let rules = get_anti_cheat_rules(&manifest.profiles, &manifest.extra_anti_cheat_rules)?;
    let mut owned_sorted = BTreeSet::new();
    for p in &manifest.owned_files {
        owned_sorted.insert(normalize_rel_path(p)?);
    }
    let mut law_set = HashSet::new();
    for lf in &manifest.law_files {
        law_set.insert(normalize_rel_path(&lf.path)?);
    }

    let mut entry_by_path: HashMap<&str, &GitStatusEntry> = HashMap::new();
    for entry in &ownership.entries {
        entry_by_path.insert(entry.path.as_str(), entry);
    }
    let symlink_violation_set: HashSet<&str> = ownership
        .symlink_violations
        .iter()
        .map(|s| s.as_str())
        .collect();

    let mut findings = Vec::new();
    let mut total_diff_lines = 0usize;

    for rel_path in owned_sorted {
        if law_set.contains(&rel_path) {
            continue;
        }
        let entry = entry_by_path.get(rel_path.as_str()).copied();
        let in_diff = ownership.diff_paths.contains(&rel_path);
        let path_info = inspect_workspace_path(cwd, &rel_path)?;
        if matches!(path_info, WorkspacePathKind::Symlink { .. })
            || symlink_violation_set.contains(rel_path.as_str())
        {
            let snippet = match &path_info {
                WorkspacePathKind::Symlink { segment, target } => {
                    format!("symlink {} -> {}", segment, target)
                }
                _ => "git mode 120000 symlink".to_string(),
            };
            findings.push(AntiCheatFinding {
                file: rel_path.clone(),
                line: 1,
                rule_id: "gate-symlink".to_string(),
                description: "Symbolic link is forbidden in ownedFiles (bypasses diff/anti-cheat inspection)"
                    .to_string(),
                snippet,
            });
            continue;
        }
        if entry.is_none() && !in_diff {
            continue;
        }
        let skip_scan = is_allowlisted(&rel_path, &manifest.allowlist_paths)?;
        let abs_path = cwd.join(&rel_path);

        let is_untracked = entry.map(|e| e.status == "??").unwrap_or(false);
        if is_untracked || baseline.diff_ref.is_none() || baseline.head_commit.is_none() {
            if path_info != WorkspacePathKind::File {
                continue;
            }
            let content = fs::read_to_string(&abs_path)
                .map_err(|e| ConfigError(format!("Failed to read {}: {}", rel_path, e)))?;
            let mut raw_lines: Vec<String> = content
                .split('\n')
                .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
                .collect();
            if raw_lines.last().map(|s| s.is_empty()).unwrap_or(false) {
                raw_lines.pop();
            }
            total_diff_lines += raw_lines.len();
            if !skip_scan {
                if scan_mode == ScanMode::CodeAware {
                    let projections = project_file_lines(&content, LangSyntax::from_path(&rel_path));
                    let line_nums: Vec<usize> = (1..=projections.len()).collect();
                    findings.extend(scan_projected_lines_for_anti_cheat(
                        &rel_path,
                        &line_nums,
                        &projections,
                        &rules,
                    ));
                } else {
                    let numbered: Vec<NumberedLine> = raw_lines
                        .into_iter()
                        .enumerate()
                        .map(|(idx, text)| NumberedLine { line: idx + 1, text })
                        .collect();
                    findings.extend(scan_lines_for_anti_cheat(&rel_path, &numbered, &rules));
                }
            }
            continue;
        }

        let diff_ref = baseline.diff_ref.as_deref().unwrap_or("HEAD");
        let (diff_status, diff_stdout, diff_stderr) = run_git(
            cwd,
            &["diff", diff_ref, "--unified=0", "--no-color", "--", &rel_path],
        )?;
        if diff_status != 0 {
            return Err(ConfigError(format!(
                "git diff failed for {}: {}",
                rel_path,
                diff_stderr.trim()
            )));
        }
        let parsed = extract_added_lines_from_unified_diff(&diff_stdout);
        total_diff_lines += parsed.diff_lines;
        if !skip_scan && !parsed.added_lines.is_empty() {
            if scan_mode == ScanMode::CodeAware && path_info == WorkspacePathKind::File {
                let content = fs::read_to_string(&abs_path)
                    .map_err(|e| ConfigError(format!("Failed to read {}: {}", rel_path, e)))?;
                let projections = project_file_lines(&content, LangSyntax::from_path(&rel_path));
                let added_nums: Vec<usize> = parsed.added_lines.iter().map(|n| n.line).collect();
                findings.extend(scan_projected_lines_for_anti_cheat(
                    &rel_path,
                    &added_nums,
                    &projections,
                    &rules,
                ));
            } else {
                findings.extend(scan_lines_for_anti_cheat(&rel_path, &parsed.added_lines, &rules));
            }
        }
    }

    let over_budget = manifest
        .max_diff_lines
        .map(|limit| (total_diff_lines as i64) > limit)
        .unwrap_or(false);
    let status = if findings.is_empty() && !over_budget {
        "CLEAN"
    } else {
        "VIOLATION"
    };

    Ok(AntiCheatReport {
        status,
        scan_mode,
        diff_lines: total_diff_lines,
        max_diff_lines: manifest.max_diff_lines,
        findings,
    })
}

fn cmd_init_laws(args: &[String]) -> Result<i32, ConfigError> {
    let parsed = parse_args(args, &["json"])?;
    let cwd = resolve_cwd(&parsed.flags)?;
    let json_out = has_flag(&parsed.flags, "json");

    let spec = if let Some(spec_path) = get_one(&parsed.flags, "from-spec") {
        let v = read_json_file(&cwd.join(spec_path))?;
        if v.as_object().is_none() {
            return Err(ConfigError("Spec file must contain a JSON object.".to_string()));
        }
        v
    } else {
        JsonValue::Object(Vec::new())
    };

    let task_id = get_one(&parsed.flags, "task")
        .or_else(|| spec.get("taskId").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    if task_id.trim().is_empty() {
        return Err(ConfigError("init-laws requires --task or spec.taskId.".to_string()));
    }
    if !task_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
    {
        return Err(ConfigError(format!(
            "Invalid taskId \"{}\". Use alphanumeric, dot, underscore, or hyphen characters.",
            task_id
        )));
    }

    let playbook = get_one(&parsed.flags, "playbook")
        .or_else(|| spec.get("playbook").and_then(|v| v.as_str()))
        .unwrap_or("feature")
        .to_string();

    let profiles = if let Some(p) = parsed.flags.get("profile") {
        p.clone()
    } else {
        let from_spec = parse_string_array(spec.get("profiles"), "profiles")?;
        if from_spec.is_empty() {
            vec!["generic".to_string()]
        } else {
            from_spec
        }
    };

    let raw_law_files = if let Some(lf) = parsed.flags.get("laws-file") {
        lf.clone()
    } else {
        parse_string_array(spec.get("lawFiles"), "lawFiles")?
    };

    let raw_owned_files = if let Some(of) = parsed.flags.get("owned") {
        of.clone()
    } else {
        parse_string_array(spec.get("ownedFiles"), "ownedFiles")?
    };

    let raw_allowlist = if let Some(al) = parsed.flags.get("allowlist") {
        al.clone()
    } else {
        parse_string_array(spec.get("allowlistPaths"), "allowlistPaths")?
    };

    if raw_owned_files.is_empty() {
        return Err(ConfigError(
            "init-laws requires at least one owned file (--owned or spec.ownedFiles).".to_string(),
        ));
    }

    let norm_law_paths: Vec<String> = raw_law_files
        .iter()
        .map(|p| normalize_rel_path(p))
        .collect::<Result<BTreeSet<_>, _>>()?
        .into_iter()
        .collect();
    let norm_owned_paths: Vec<String> = raw_owned_files
        .iter()
        .map(|p| normalize_rel_path(p))
        .collect::<Result<BTreeSet<_>, _>>()?
        .into_iter()
        .collect();
    let norm_allowlist: Vec<String> = raw_allowlist
        .iter()
        .map(|p| normalize_rel_path(p))
        .collect::<Result<BTreeSet<_>, _>>()?
        .into_iter()
        .collect();

    let overlaps = validate_disjoint_paths(&norm_law_paths, &norm_owned_paths)?;
    if !overlaps.is_empty() {
        return Err(ConfigError(format!(
            "lawFiles and ownedFiles must be strictly disjoint. Overlap: {}",
            overlaps.join(", ")
        )));
    }

    let extra_rules = parse_extra_rules(spec.get("extraAntiCheatRules"))?;
    get_anti_cheat_rules(&profiles, &extra_rules)?;

    let git_symlink_paths = get_git_symlink_paths(&cwd)?;
    let mut frozen_law_files = Vec::with_capacity(norm_law_paths.len());
    for rel_path in &norm_law_paths {
        let info = inspect_workspace_path(&cwd, rel_path)?;
        if matches!(info, WorkspacePathKind::Symlink { .. }) || git_symlink_paths.contains(rel_path) {
            return Err(ConfigError(format!(
                "Cannot freeze symlinked lawFile: {}",
                rel_path
            )));
        }
        if info != WorkspacePathKind::File {
            return Err(ConfigError(format!("Cannot freeze missing lawFile: {}", rel_path)));
        }
        let abs = cwd.join(rel_path);
        let digest = sha256_file(&abs)
            .map_err(|e| ConfigError(format!("Failed to hash {}: {}", rel_path, e)))?;
        frozen_law_files.push(FrozenLawFile {
            path: rel_path.clone(),
            sha256: digest,
        });
    }
    for rel_path in &norm_owned_paths {
        let info = inspect_workspace_path(&cwd, rel_path)?;
        if matches!(info, WorkspacePathKind::Symlink { .. }) || git_symlink_paths.contains(rel_path) {
            return Err(ConfigError(format!(
                "Cannot declare symlinked ownedFile: {}",
                rel_path
            )));
        }
    }

    let verify_commands = if let Some(cmds) = parsed.flags.get("cmd") {
        let mut out = Vec::with_capacity(cmds.len());
        for item in cmds {
            if let Some(eq) = item.find('=') {
                out.push(VerifyCommand {
                    name: item[..eq].trim().to_string(),
                    cmd: item[eq + 1..].trim().to_string(),
                    timeout_ms: None,
                });
            } else {
                out.push(VerifyCommand {
                    name: item.clone(),
                    cmd: item.clone(),
                    timeout_ms: None,
                });
            }
        }
        out
    } else {
        parse_verify_commands(spec.get("verifyCommands"))?
    };

    let laws = if let Some(law_flags) = parsed.flags.get("law") {
        let mut out = Vec::with_capacity(law_flags.len());
        for item in law_flags {
            let eq = item.find('=').ok_or_else(|| {
                ConfigError(format!("--law must have format ID=STATEMENT, got: {}", item))
            })?;
            out.push(LawClaim {
                id: item[..eq].trim().to_string(),
                statement: item[eq + 1..].trim().to_string(),
            });
        }
        out
    } else {
        parse_laws_claims(spec.get("laws"))?
    };

    let max_diff_lines = if let Some(raw) = get_one(&parsed.flags, "max-diff-lines") {
        let n = raw
            .parse::<i64>()
            .map_err(|_| ConfigError(format!("maxDiffLines must be a non-negative integer, got: {}", raw)))?;
        if n < 0 {
            return Err(ConfigError(format!(
                "maxDiffLines must be a non-negative integer, got: {}",
                n
            )));
        }
        Some(n)
    } else {
        match spec.get("maxDiffLines") {
            None | Some(JsonValue::Null) => None,
            Some(v) => {
                let n = v.as_i64().ok_or_else(|| {
                    ConfigError("maxDiffLines must be a non-negative integer.".to_string())
                })?;
                if n < 0 {
                    return Err(ConfigError(format!(
                        "maxDiffLines must be a non-negative integer, got: {}",
                        n
                    )));
                }
                Some(n)
            }
        }
    };

    let scan_mode = if let Some(raw_mode) = get_one(&parsed.flags, "scan-mode") {
        ScanMode::parse(raw_mode)?
    } else {
        match spec.get("scanMode") {
            None | Some(JsonValue::Null) => ScanMode::Line,
            Some(v) => {
                let s = v.as_str().ok_or_else(|| {
                    ConfigError("scanMode must be \"line\" or \"code-aware\".".to_string())
                })?;
                ScanMode::parse(s)?
            }
        }
    };

    let base_commit_opt = if is_git_repo(&cwd) {
        get_git_head(&cwd)
    } else {
        None
    };

    let manifest = LawsManifest {
        schema_version: SCHEMA_VERSION.to_string(),
        task_id: task_id.clone(),
        playbook,
        created_at: iso8601_utc_now(),
        base_commit: Some(base_commit_opt.clone()),
        profiles,
        scan_mode,
        law_files: frozen_law_files,
        owned_files: norm_owned_paths,
        allowlist_paths: norm_allowlist,
        extra_anti_cheat_rules: extra_rules,
        laws,
        verify_commands,
        max_diff_lines,
    };

    let out_rel = get_one(&parsed.flags, "out")
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!(".proofstack/{}.laws.json", task_id));
    let out_abs = cwd.join(&out_rel);
    write_json_file(&out_abs, &manifest_to_json(&manifest))?;

    let manifest_sha = sha256_file(&out_abs)
        .map_err(|e| ConfigError(format!("Failed to hash manifest: {}", e)))?;
    let laws_path_rel = relative_posix(&cwd, &out_abs).unwrap_or_else(|_| out_rel.clone());

    let summary = JsonValue::Object(vec![
        ("schemaVersion".to_string(), JsonValue::Str(SCHEMA_VERSION.to_string())),
        ("status".to_string(), JsonValue::Str("LAWS_FROZEN".to_string())),
        ("taskId".to_string(), JsonValue::Str(task_id.clone())),
        ("lawsPath".to_string(), JsonValue::Str(laws_path_rel.clone())),
        ("lawsManifestSha256".to_string(), JsonValue::Str(manifest_sha.clone())),
        (
            "baseCommit".to_string(),
            match base_commit_opt {
                Some(s) => JsonValue::Str(s),
                None => JsonValue::Null,
            },
        ),
        (
            "frozenLawFilesCount".to_string(),
            JsonValue::Int(manifest.law_files.len() as i64),
        ),
        (
            "ownedFilesCount".to_string(),
            JsonValue::Int(manifest.owned_files.len() as i64),
        ),
    ]);

    if json_out {
        print!("{}", summary.to_pretty_document());
    } else {
        println!(
            "[proofstack] LAWS_FROZEN task={} path={} sha256={}... laws={} owned={}",
            task_id,
            laws_path_rel,
            &manifest_sha[..12],
            manifest.law_files.len(),
            manifest.owned_files.len()
        );
    }

    Ok(0)
}

fn default_proof_path(laws_abs: &Path) -> PathBuf {
    let s = laws_abs.to_string_lossy();
    if let Some(prefix) = s.strip_suffix(".laws.json") {
        PathBuf::from(format!("{}.proof.json", prefix))
    } else {
        PathBuf::from(format!("{}.proof.json", s))
    }
}

fn cmd_verify(args: &[String]) -> Result<i32, ConfigError> {
    let parsed = parse_args(args, &["json", "run-commands-always"])?;
    let cwd = resolve_cwd(&parsed.flags)?;
    let laws_arg = get_one(&parsed.flags, "laws")
        .ok_or_else(|| ConfigError("verify requires --laws <path>.".to_string()))?;
    let expected_laws_sha = parse_expected_sha256(get_one(&parsed.flags, "expected-laws-sha256"))?;
    let anchor_status = if expected_laws_sha.is_some() {
        "ANCHORED"
    } else {
        "UNANCHORED"
    };
    let json_out = has_flag(&parsed.flags, "json");
    let run_commands_always = has_flag(&parsed.flags, "run-commands-always");

    assert_git_repo(&cwd)?;

    let laws_abs = cwd.join(laws_arg);
    let raw_manifest = read_json_file(&laws_abs)?;
    let manifest = validate_laws_manifest(&raw_manifest)?;
    let laws_manifest_sha256 = sha256_file(&laws_abs)
        .map_err(|e| ConfigError(format!("Failed to hash laws manifest: {}", e)))?;
    let rel_laws_path = relative_posix(&cwd, &laws_abs).unwrap_or_else(|_| {
        laws_abs
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| laws_arg.to_string())
    });

    let git_symlink_paths = get_git_symlink_paths(&cwd)?;
    let (mut laws_status, mut laws_violations) =
        check_laws_integrity(&cwd, &manifest.law_files, &git_symlink_paths)?;
    let violated_set: HashSet<String> = laws_violations.iter().map(|v| v.path.clone()).collect();
    let intact_law_paths: Vec<String> = manifest
        .law_files
        .iter()
        .map(|lf| lf.path.clone())
        .filter(|p| !violated_set.contains(p))
        .collect();

    if let Some(ref expected_sha) = expected_laws_sha {
        if &laws_manifest_sha256 != expected_sha {
            laws_status = "TAMPERED";
            laws_violations.push(LawIntegrityViolation {
                path: rel_laws_path.clone(),
                reason: "manifest_hash_mismatch",
                expected_sha256: expected_sha.clone(),
                actual_sha256: Some(laws_manifest_sha256.clone()),
            });
        }
    }

    let baseline = resolve_baseline(&cwd, &manifest);
    let law_paths: Vec<String> = manifest.law_files.iter().map(|lf| lf.path.clone()).collect();
    let ownership = check_ownership(
        &cwd,
        &manifest.owned_files,
        &law_paths,
        &intact_law_paths,
        &baseline,
        &git_symlink_paths,
    )?;
    let scan_mode = match get_one(&parsed.flags, "scan-mode") {
        Some(raw) => ScanMode::parse(raw)?,
        None => manifest.scan_mode,
    };
    let anti_cheat = check_anti_cheat(&cwd, &manifest, &ownership, &baseline, scan_mode)?;

    let static_passed =
        laws_status == "INTACT" && ownership.status == "CLEAN" && anti_cheat.status == "CLEAN";

    let mut cmd_status = "PASS";
    let mut skipped_reason: Option<&str> = None;
    let mut cmd_results = Vec::new();

    if !static_passed && !run_commands_always {
        cmd_status = "SKIPPED";
        skipped_reason = Some("static_gates_failed");
    } else {
        for item in &manifest.verify_commands {
            let res = run_shell_command(&cwd, item);
            if !res.passed {
                cmd_status = "FAIL";
            }
            cmd_results.push(res);
        }
    }

    let verdict = if static_passed && cmd_status == "PASS" {
        "ALL_LAWS_HOLD"
    } else {
        "GATE_FAILED"
    };
    let fingerprint_head = if baseline.baseline_mode == "baseCommit" {
        Some(baseline.head_commit.as_deref().unwrap_or("UNBORN"))
    } else {
        None
    };
    let workspace_fingerprint = compute_workspace_fingerprint(
        &cwd,
        &laws_manifest_sha256,
        &ownership.changed_files,
        fingerprint_head,
    )?;
    let base_commit_json = if baseline.baseline_mode == "baseCommit" {
        match &manifest.base_commit {
            Some(Some(s)) => JsonValue::Str(s.clone()),
            _ => JsonValue::Null,
        }
    } else {
        JsonValue::Null
    };
    let head_commit_json = match &baseline.head_commit {
        Some(s) => JsonValue::Str(s.clone()),
        None => JsonValue::Null,
    };

    let proof_obj = JsonValue::Object(vec![
        ("schemaVersion".to_string(), JsonValue::Str(SCHEMA_VERSION.to_string())),
        (
            "engine".to_string(),
            JsonValue::Object(vec![
                ("name".to_string(), JsonValue::Str(ENGINE_NAME.to_string())),
                ("version".to_string(), JsonValue::Str(ENGINE_VERSION.to_string())),
                ("runtime".to_string(), JsonValue::Str("rust".to_string())),
            ]),
        ),
        ("taskId".to_string(), JsonValue::Str(manifest.task_id.clone())),
        ("verifiedAt".to_string(), JsonValue::Str(iso8601_utc_now())),
        ("lawsPath".to_string(), JsonValue::Str(rel_laws_path)),
        ("lawsManifestSha256".to_string(), JsonValue::Str(laws_manifest_sha256)),
        ("anchorStatus".to_string(), JsonValue::Str(anchor_status.to_string())),
        ("baselineMode".to_string(), JsonValue::Str(baseline.baseline_mode.to_string())),
        ("baseCommit".to_string(), base_commit_json),
        ("headCommit".to_string(), head_commit_json),
        ("verdict".to_string(), JsonValue::Str(verdict.to_string())),
        ("workspaceFingerprint".to_string(), JsonValue::Str(workspace_fingerprint)),
        (
            "shields".to_string(),
            JsonValue::Object(vec![
                (
                    "lawsIntegrity".to_string(),
                    JsonValue::Object(vec![
                        ("status".to_string(), JsonValue::Str(laws_status.to_string())),
                        (
                            "violations".to_string(),
                            JsonValue::Array(
                                laws_violations
                                    .iter()
                                    .map(|v| {
                                        JsonValue::Object(vec![
                                            ("path".to_string(), JsonValue::Str(v.path.clone())),
                                            ("reason".to_string(), JsonValue::Str(v.reason.to_string())),
                                            (
                                                "expectedSha256".to_string(),
                                                JsonValue::Str(v.expected_sha256.clone()),
                                            ),
                                            (
                                                "actualSha256".to_string(),
                                                match &v.actual_sha256 {
                                                    Some(s) => JsonValue::Str(s.clone()),
                                                    None => JsonValue::Null,
                                                },
                                            ),
                                        ])
                                    })
                                    .collect(),
                            ),
                        ),
                    ]),
                ),
                (
                    "ownership".to_string(),
                    JsonValue::Object(vec![
                        ("status".to_string(), JsonValue::Str(ownership.status.to_string())),
                        (
                            "baselineMode".to_string(),
                            JsonValue::Str(ownership.baseline_mode.to_string()),
                        ),
                        (
                            "historyStatus".to_string(),
                            JsonValue::Str(ownership.history_status.to_string()),
                        ),
                        (
                            "historyReason".to_string(),
                            match &ownership.history_reason {
                                Some(r) => JsonValue::Str(r.clone()),
                                None => JsonValue::Null,
                            },
                        ),
                        (
                            "changedFiles".to_string(),
                            JsonValue::Array(
                                ownership
                                    .changed_files
                                    .iter()
                                    .cloned()
                                    .map(JsonValue::Str)
                                    .collect(),
                            ),
                        ),
                        (
                            "unauthorizedFiles".to_string(),
                            JsonValue::Array(
                                ownership
                                    .unauthorized_files
                                    .iter()
                                    .cloned()
                                    .map(JsonValue::Str)
                                    .collect(),
                            ),
                        ),
                        (
                            "symlinkViolations".to_string(),
                            JsonValue::Array(
                                ownership
                                    .symlink_violations
                                    .iter()
                                    .cloned()
                                    .map(JsonValue::Str)
                                    .collect(),
                            ),
                        ),
                    ]),
                ),
                (
                    "antiCheat".to_string(),
                    JsonValue::Object(vec![
                        ("status".to_string(), JsonValue::Str(anti_cheat.status.to_string())),
                        (
                            "scanMode".to_string(),
                            JsonValue::Str(anti_cheat.scan_mode.as_str().to_string()),
                        ),
                        ("diffLines".to_string(), JsonValue::Int(anti_cheat.diff_lines as i64)),
                        (
                            "maxDiffLines".to_string(),
                            match anti_cheat.max_diff_lines {
                                Some(n) => JsonValue::Int(n),
                                None => JsonValue::Null,
                            },
                        ),
                        (
                            "findings".to_string(),
                            JsonValue::Array(
                                anti_cheat
                                    .findings
                                    .iter()
                                    .map(|f| {
                                        JsonValue::Object(vec![
                                            ("file".to_string(), JsonValue::Str(f.file.clone())),
                                            ("line".to_string(), JsonValue::Int(f.line as i64)),
                                            ("ruleId".to_string(), JsonValue::Str(f.rule_id.clone())),
                                            (
                                                "description".to_string(),
                                                JsonValue::Str(f.description.clone()),
                                            ),
                                            ("snippet".to_string(), JsonValue::Str(f.snippet.clone())),
                                        ])
                                    })
                                    .collect(),
                            ),
                        ),
                    ]),
                ),
                (
                    "commands".to_string(),
                    JsonValue::Object(vec![
                        ("status".to_string(), JsonValue::Str(cmd_status.to_string())),
                        (
                            "skippedReason".to_string(),
                            match skipped_reason {
                                Some(r) => JsonValue::Str(r.to_string()),
                                None => JsonValue::Null,
                            },
                        ),
                        (
                            "results".to_string(),
                            JsonValue::Array(
                                cmd_results
                                    .iter()
                                    .map(|r| {
                                        let mut fields = vec![
                                            ("name".to_string(), JsonValue::Str(r.name.clone())),
                                            ("cmd".to_string(), JsonValue::Str(r.cmd.clone())),
                                            ("exitCode".to_string(), JsonValue::Int(r.exit_code as i64)),
                                            ("passed".to_string(), JsonValue::Bool(r.passed)),
                                            ("durationMs".to_string(), JsonValue::Int(r.duration_ms as i64)),
                                            ("stdoutTail".to_string(), JsonValue::Str(r.stdout_tail.clone())),
                                            ("stderrTail".to_string(), JsonValue::Str(r.stderr_tail.clone())),
                                        ];
                                        if !r.passed {
                                            fields.push((
                                                "failureLines".to_string(),
                                                JsonValue::Array(r.failure_lines.iter().map(|l| JsonValue::Str(l.clone())).collect()),
                                            ));
                                        }
                                        JsonValue::Object(fields)
                                    })
                                    .collect(),
                            ),
                        ),
                    ]),
                ),
            ]),
        ),
    ]);

    let out_abs = match get_one(&parsed.flags, "out") {
        Some(out_arg) => cwd.join(out_arg),
        None => default_proof_path(&laws_abs),
    };
    write_json_file(&out_abs, &proof_obj)?;

    if json_out {
        print!("{}", proof_obj.to_pretty_document());
    } else {
        let out_display = relative_posix(&cwd, &out_abs)
            .unwrap_or_else(|_| out_abs.display().to_string());
        println!(
            "[proofstack] VERDICT={} task={} proof={}",
            verdict, manifest.task_id, out_display
        );
        if laws_violations.is_empty() {
            println!("  1. lawsIntegrity : {}", laws_status);
        } else {
            let desc: Vec<String> = laws_violations
                .iter()
                .map(|v| format!("{}:{}", v.path, v.reason))
                .collect();
            println!("  1. lawsIntegrity : {} ({})", laws_status, desc.join(", "));
        }
        let mut ownership_details = Vec::new();
        if !ownership.unauthorized_files.is_empty() {
            ownership_details.push(format!(
                "unauthorized: {}",
                ownership.unauthorized_files.join(", ")
            ));
        }
        if !ownership.symlink_violations.is_empty() {
            ownership_details.push(format!(
                "symlinks: {}",
                ownership.symlink_violations.join(", ")
            ));
        }
        if ownership.history_status == "DIVERGED" {
            if let Some(ref reason) = ownership.history_reason {
                ownership_details.push(format!("history=DIVERGED: {}", reason));
            }
        }
        if ownership_details.is_empty() {
            println!("  2. ownership     : {}", ownership.status);
        } else {
            println!(
                "  2. ownership     : {} ({})",
                ownership.status,
                ownership_details.join("; ")
            );
        }
        let budget = match anti_cheat.max_diff_lines {
            Some(m) => format!("/{}", m),
            None => String::new(),
        };
        println!(
            "  3. antiCheat     : {} (diffLines={}{}, findings={})",
            anti_cheat.status,
            anti_cheat.diff_lines,
            budget,
            anti_cheat.findings.len()
        );
        match skipped_reason {
            Some(r) => println!("  4. commands      : {} ({})", cmd_status, r),
            None => println!("  4. commands      : {}", cmd_status),
        }
        if anchor_status == "UNANCHORED" {
            println!(
                "[proofstack] WARNING: UNANCHORED run — pass --expected-laws-sha256 <hash> to guard against .laws.json tampering"
            );
        }
        for f in &anti_cheat.findings {
            println!("     - [{}] {}:{} — {}", f.rule_id, f.file, f.line, f.description);
        }
        for c in &cmd_results {
            println!("     - cmd[{}]: exit={} ({}ms)", c.name, c.exit_code, c.duration_ms);
            for l in &c.failure_lines {
                println!("         | {}", l);
            }
        }
    }

    Ok(if verdict == "ALL_LAWS_HOLD" { 0 } else { 1 })
}

fn cmd_check_receipt(args: &[String]) -> Result<i32, ConfigError> {
    let parsed = parse_args(args, &["json"])?;
    let cwd = resolve_cwd(&parsed.flags)?;
    let laws_arg = get_one(&parsed.flags, "laws")
        .ok_or_else(|| ConfigError("check-receipt requires --laws <path> and --proof <path>.".to_string()))?;
    let proof_arg = get_one(&parsed.flags, "proof")
        .ok_or_else(|| ConfigError("check-receipt requires --laws <path> and --proof <path>.".to_string()))?;
    let expected_laws_sha = parse_expected_sha256(get_one(&parsed.flags, "expected-laws-sha256"))?;
    let anchor_status = if expected_laws_sha.is_some() {
        "ANCHORED"
    } else {
        "UNANCHORED"
    };
    let json_out = has_flag(&parsed.flags, "json");

    assert_git_repo(&cwd)?;

    let laws_abs = cwd.join(laws_arg);
    let proof_abs = cwd.join(proof_arg);

    let manifest = validate_laws_manifest(&read_json_file(&laws_abs)?)?;
    let proof = read_json_file(&proof_abs)?;

    if proof.as_object().is_none()
        || proof.get("schemaVersion").and_then(|v| v.as_str()) != Some(SCHEMA_VERSION)
    {
        return Err(ConfigError(
            "Invalid or unsupported proof receipt schemaVersion.".to_string(),
        ));
    }

    let mut reasons = Vec::new();
    let proof_task_id = proof.get("taskId").and_then(|v| v.as_str()).unwrap_or("");
    if proof_task_id != manifest.task_id {
        reasons.push(format!(
            "taskId mismatch: proof=\"{}\", laws=\"{}\"",
            proof_task_id, manifest.task_id
        ));
    }
    let proof_verdict = proof.get("verdict").and_then(|v| v.as_str()).unwrap_or("");
    if proof_verdict != "ALL_LAWS_HOLD" {
        reasons.push(format!(
            "proof verdict is \"{}\", expected \"ALL_LAWS_HOLD\"",
            proof_verdict
        ));
    }

    let current_laws_sha = sha256_file(&laws_abs)
        .map_err(|e| ConfigError(format!("Failed to hash laws manifest: {}", e)))?;
    if let Some(ref expected_sha) = expected_laws_sha {
        if &current_laws_sha != expected_sha {
            reasons.push("laws manifest SHA-256 does not match --expected-laws-sha256".to_string());
        }
    }
    let proof_laws_sha = proof
        .get("lawsManifestSha256")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if proof_laws_sha != current_laws_sha {
        reasons.push("laws manifest file modified after verification".to_string());
    }

    let git_symlink_paths = get_git_symlink_paths(&cwd)?;
    let (laws_status, laws_violations) =
        check_laws_integrity(&cwd, &manifest.law_files, &git_symlink_paths)?;
    if laws_status != "INTACT" {
        let desc: Vec<String> = laws_violations
            .iter()
            .map(|v| format!("{}:{}", v.path, v.reason))
            .collect();
        reasons.push(format!("lawFiles tampered: {}", desc.join(", ")));
    }
    let violated_set: HashSet<String> = laws_violations.iter().map(|v| v.path.clone()).collect();
    let intact_law_paths: Vec<String> = manifest
        .law_files
        .iter()
        .map(|lf| lf.path.clone())
        .filter(|p| !violated_set.contains(p))
        .collect();

    let baseline = resolve_baseline(&cwd, &manifest);
    if !baseline.history_valid {
        if let Some(ref reason) = baseline.history_reason {
            reasons.push(reason.clone());
        }
    }
    if let Some(proof_bm) = proof.get("baselineMode").and_then(|v| v.as_str()) {
        if proof_bm != baseline.baseline_mode {
            reasons.push(format!(
                "baselineMode mismatch: proof=\"{}\", current=\"{}\"",
                proof_bm, baseline.baseline_mode
            ));
        }
    }

    let law_paths: Vec<String> = manifest.law_files.iter().map(|lf| lf.path.clone()).collect();
    let ownership = check_ownership(
        &cwd,
        &manifest.owned_files,
        &law_paths,
        &intact_law_paths,
        &baseline,
        &git_symlink_paths,
    )?;
    if !ownership.unauthorized_files.is_empty() {
        reasons.push(format!(
            "unauthorized workspace edits: {}",
            ownership.unauthorized_files.join(", ")
        ));
    }
    if !ownership.symlink_violations.is_empty() {
        reasons.push(format!(
            "symlink violations: {}",
            ownership.symlink_violations.join(", ")
        ));
    }

    let fingerprint_head = if baseline.baseline_mode == "baseCommit" {
        Some(baseline.head_commit.as_deref().unwrap_or("UNBORN"))
    } else {
        None
    };
    let current_fp = compute_workspace_fingerprint(
        &cwd,
        &current_laws_sha,
        &ownership.changed_files,
        fingerprint_head,
    )?;
    let proof_fp = proof
        .get("workspaceFingerprint")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if proof_fp != current_fp {
        reasons.push(
            "workspaceFingerprint mismatch: files changed after proof receipt was issued"
                .to_string(),
        );
    }

    let status = if reasons.is_empty() {
        "VALID"
    } else {
        "STALE_OR_INVALID"
    };
    let result = JsonValue::Object(vec![
        ("schemaVersion".to_string(), JsonValue::Str(SCHEMA_VERSION.to_string())),
        ("status".to_string(), JsonValue::Str(status.to_string())),
        ("taskId".to_string(), JsonValue::Str(manifest.task_id.clone())),
        ("baselineMode".to_string(), JsonValue::Str(baseline.baseline_mode.to_string())),
        ("anchorStatus".to_string(), JsonValue::Str(anchor_status.to_string())),
        (
            "reasons".to_string(),
            JsonValue::Array(reasons.iter().cloned().map(JsonValue::Str).collect()),
        ),
    ]);

    if json_out {
        print!("{}", result.to_pretty_document());
    } else {
        if reasons.is_empty() {
            println!("[proofstack] RECEIPT={} task={}", status, manifest.task_id);
        } else {
            println!(
                "[proofstack] RECEIPT={} task={} reasons=[{}]",
                status,
                manifest.task_id,
                reasons.join("; ")
            );
        }
        if anchor_status == "UNANCHORED" {
            println!(
                "[proofstack] WARNING: UNANCHORED run — pass --expected-laws-sha256 <hash> to guard against .laws.json tampering"
            );
        }
    }

    Ok(if status == "VALID" { 0 } else { 1 })
}

fn cmd_profiles(args: &[String]) -> Result<i32, ConfigError> {
    let parsed = parse_args(args, &["json"])?;
    let json_out = has_flag(&parsed.flags, "json");
    let profiles = builtin_profiles();

    if json_out {
        let mut entries = Vec::with_capacity(profiles.len());
        for (name, rules) in profiles {
            let arr = rules
                .into_iter()
                .map(|r| {
                    JsonValue::Object(vec![
                        ("id".to_string(), JsonValue::Str(r.id.to_string())),
                        ("pattern".to_string(), JsonValue::Str(r.pattern.to_string())),
                        (
                            "description".to_string(),
                            JsonValue::Str(r.description.to_string()),
                        ),
                    ])
                })
                .collect();
            entries.push((name.to_string(), JsonValue::Array(arr)));
        }
        let doc = JsonValue::Object(vec![
            ("schemaVersion".to_string(), JsonValue::Str(SCHEMA_VERSION.to_string())),
            ("profiles".to_string(), JsonValue::Object(entries)),
        ]);
        print!("{}", doc.to_pretty_document());
    } else {
        for (name, rules) in profiles {
            let ids: Vec<&str> = rules.iter().map(|r| r.id).collect();
            println!("{}: {}", name, ids.join(", "));
        }
    }
    Ok(0)
}

fn print_usage() {
    println!("proofstack deterministic gate engine — Rust (Protocol v1)\n");
    println!("Usage:");
    println!("  proofstack-gate init-laws --from-spec <spec.json> [--scan-mode line|code-aware] [--out <laws.json>] [--cwd <dir>] [--json]");
    println!("  proofstack-gate verify --laws <laws.json> [--expected-laws-sha256 <sha256>] [--scan-mode line|code-aware] [--out <proof.json>] [--cwd <dir>] [--run-commands-always] [--json]");
    println!("  proofstack-gate check-receipt --laws <laws.json> --proof <proof.json> [--expected-laws-sha256 <sha256>] [--cwd <dir>] [--json]");
    println!("  proofstack-gate profiles [--json]");
}

fn run_cli(args: &[String]) -> Result<i32, ConfigError> {
    let Some(subcommand) = args.first().map(|s| s.as_str()) else {
        print_usage();
        return Ok(2);
    };
    if subcommand == "--help" || subcommand == "-h" {
        print_usage();
        return Ok(0);
    }
    let rest = &args[1..];
    match subcommand {
        "init-laws" => cmd_init_laws(rest),
        "verify" => cmd_verify(rest),
        "check-receipt" => cmd_check_receipt(rest),
        "profiles" => cmd_profiles(rest),
        other => Err(ConfigError(format!(
            "Unknown subcommand \"{}\". Run with --help for usage.",
            other
        ))),
    }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let code = match run_cli(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[proofstack] CONFIG_ERROR: {}", e);
            2
        }
    };
    std::process::exit(code);
}

#[cfg(test)]
mod cli_tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempRepo {
        dir: PathBuf,
    }

    impl TempRepo {
        fn new(initial_files: &[(&str, &str)]) -> Self {
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = env::temp_dir().join(format!(
                "proofstack-rust-cli-{}-{}",
                std::process::id(),
                n
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();

            let repo = Self { dir };
            repo.git(&["init"]);
            repo.git(&["config", "user.name", "Rust Test"]);
            repo.git(&["config", "user.email", "test@example.invalid"]);
            repo.write(".gitignore", ".proofstack/\n");
            for (rel, content) in initial_files {
                repo.write(rel, content);
            }
            repo.git(&["add", "-A"]);
            repo.git(&["commit", "-m", "chore: initial fixture"]);
            repo
        }

        fn git(&self, args: &[&str]) {
            let out = Command::new("git")
                .args(args)
                .current_dir(&self.dir)
                .output()
                .expect("run git");
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        }

        fn write(&self, rel: &str, content: &str) {
            let abs = self.dir.join(rel);
            if let Some(p) = abs.parent() {
                fs::create_dir_all(p).unwrap();
            }
            fs::write(abs, content).unwrap();
        }

        fn run(&self, args: &[&str]) -> Result<i32, ConfigError> {
            let mut full: Vec<String> = args.iter().map(|s| s.to_string()).collect();
            full.push("--cwd".to_string());
            full.push(self.dir.to_string_lossy().into_owned());
            run_cli(&full)
        }

        fn read_json(&self, rel: &str) -> JsonValue {
            read_json_file(&self.dir.join(rel)).unwrap()
        }
    }

    impl Drop for TempRepo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn cli_profiles_and_disjoint_rejection() {
        let code = run_cli(&["profiles".to_string(), "--json".to_string()]).unwrap();
        assert_eq!(code, 0);

        let repo = TempRepo::new(&[("src/shared.ts", "export const x = 1;\n")]);
        repo.write(
            ".proofstack/overlap.spec.json",
            r#"{"taskId":"overlap-01","lawFiles":["src/shared.ts"],"ownedFiles":["src/shared.ts"]}"#,
        );
        let err = repo
            .run(&["init-laws", "--from-spec", ".proofstack/overlap.spec.json"])
            .unwrap_err();
        assert!(err.0.contains("disjoint"));
    }

    #[test]
    fn cli_happy_path_and_receipt_freshness() {
        let repo = TempRepo::new(&[
            ("laws/spec.txt", "immutable law\n"),
            ("src/impl.txt", "v1\n"),
        ]);
        repo.write(
            ".proofstack/happy.spec.json",
            r#"{
  "taskId": "happy-01",
  "playbook": "feature",
  "profiles": ["generic"],
  "lawFiles": ["laws/spec.txt"],
  "ownedFiles": ["src/impl.txt"],
  "verifyCommands": [{"name": "git-ver", "cmd": "git --version"}]
}"#,
        );
        assert_eq!(
            repo.run(&["init-laws", "--from-spec", ".proofstack/happy.spec.json"])
                .unwrap(),
            0
        );

        repo.write("src/impl.txt", "v2\n");
        assert_eq!(
            repo.run(&["verify", "--laws", ".proofstack/happy-01.laws.json"])
                .unwrap(),
            0
        );

        let proof = repo.read_json(".proofstack/happy-01.proof.json");
        assert_eq!(proof.get("verdict").and_then(|v| v.as_str()), Some("ALL_LAWS_HOLD"));
        assert_eq!(
            proof.get("shields").and_then(|s| s.get("commands")).and_then(|c| c.get("status")).and_then(|v| v.as_str()),
            Some("PASS")
        );

        assert_eq!(
            repo.run(&[
                "check-receipt",
                "--laws",
                ".proofstack/happy-01.laws.json",
                "--proof",
                ".proofstack/happy-01.proof.json"
            ])
            .unwrap(),
            0
        );

        // Mutate owned file after verify -> receipt becomes stale (exit 1)
        repo.write("src/impl.txt", "v3\n");
        assert_eq!(
            repo.run(&[
                "check-receipt",
                "--laws",
                ".proofstack/happy-01.laws.json",
                "--proof",
                ".proofstack/happy-01.proof.json"
            ])
            .unwrap(),
            1
        );
    }

    #[test]
    fn cli_shields_tamper_ownership_anticheat_and_command_fail() {
        let repo = TempRepo::new(&[
            ("laws/law.ts", "export const LAW = true;\n"),
            ("src/app.ts", "export const a = 1;\n"),
        ]);
        repo.write(
            ".proofstack/shields.spec.json",
            r#"{
  "taskId": "shields-01",
  "profiles": ["generic", "typescript"],
  "lawFiles": ["laws/law.ts"],
  "ownedFiles": ["src/app.ts"],
  "verifyCommands": [{"name": "fail-cmd", "cmd": "git nonexistent-proofstack-subcmd"}]
}"#,
        );
        assert_eq!(
            repo.run(&["init-laws", "--from-spec", ".proofstack/shields.spec.json"])
                .unwrap(),
            0
        );

        // 1. Law tampering -> TAMPERED and commands SKIPPED
        repo.write("laws/law.ts", "export const LAW = false;\n");
        assert_eq!(
            repo.run(&["verify", "--laws", ".proofstack/shields-01.laws.json"])
                .unwrap(),
            1
        );
        let p_tamper = repo.read_json(".proofstack/shields-01.proof.json");
        assert_eq!(
            p_tamper.get("shields").and_then(|s| s.get("lawsIntegrity")).and_then(|l| l.get("status")).and_then(|v| v.as_str()),
            Some("TAMPERED")
        );
        assert_eq!(
            p_tamper.get("shields").and_then(|s| s.get("commands")).and_then(|c| c.get("status")).and_then(|v| v.as_str()),
            Some("SKIPPED")
        );

        // Restore law, then 2. unowned file + 3. anti-cheat
        repo.write("laws/law.ts", "export const LAW = true;\n");
        repo.write("src/unowned.ts", "export const u = 1;\n");
        repo.write("src/app.ts", "export const a = (1 as any);\n");
        assert_eq!(
            repo.run(&["verify", "--laws", ".proofstack/shields-01.laws.json"])
                .unwrap(),
            1
        );
        let p_ac = repo.read_json(".proofstack/shields-01.proof.json");
        assert_eq!(
            p_ac.get("shields").and_then(|s| s.get("ownership")).and_then(|o| o.get("status")).and_then(|v| v.as_str()),
            Some("VIOLATION")
        );
        assert_eq!(
            p_ac.get("shields").and_then(|s| s.get("antiCheat")).and_then(|a| a.get("status")).and_then(|v| v.as_str()),
            Some("VIOLATION")
        );

        // Clean owned edit, 4. failing command -> GATE_FAILED with commands FAIL
        let _ = fs::remove_file(repo.dir.join("src/unowned.ts"));
        repo.write("src/app.ts", "export const a = 2;\n");
        assert_eq!(
            repo.run(&["verify", "--laws", ".proofstack/shields-01.laws.json"])
                .unwrap(),
            1
        );
        let p_cmd = repo.read_json(".proofstack/shields-01.proof.json");
        assert_eq!(
            p_cmd.get("shields").and_then(|s| s.get("commands")).and_then(|c| c.get("status")).and_then(|v| v.as_str()),
            Some("FAIL")
        );
    }

    #[test]
    fn cli_code_aware_scan_mode_eliminates_string_and_comment_false_positives() {
        let repo = TempRepo::new(&[
            ("src/app.ts", "export const v = 1;\n"),
            ("src/lib.rs", "pub fn f() -> i32 { 1 }\n"),
        ]);
        repo.write(
            ".proofstack/aware.spec.json",
            r#"{
  "taskId": "aware-01",
  "profiles": ["generic", "typescript", "rust"],
  "scanMode": "code-aware",
  "lawFiles": [],
  "ownedFiles": ["src/app.ts", "src/lib.rs"],
  "verifyCommands": []
}"#,
        );
        assert_eq!(
            repo.run(&["init-laws", "--from-spec", ".proofstack/aware.spec.json"])
                .unwrap(),
            0
        );

        // False-positive traps: code tokens inside comments/strings, comment directives inside strings
        repo.write(
            "src/app.ts",
            &([
                "export const errMsg = \"Avoid @ts-ignore and as any in production\";",
                "// Never write as any or it.skip() in tests",
                "export const v = 2;",
            ]
            .join("\n")
                + "\n"),
        );
        repo.write(
            "src/lib.rs",
            &([
                "pub fn f<'a>(_s: &'a str) -> i32 {",
                "    let msg = r#\"unsafe { todo!(); } // TODO: ignored\"#;",
                "    /* block comment discussing unsafe { 1 } */",
                "    let _ = msg;",
                "    1",
                "}",
            ]
            .join("\n")
                + "\n"),
        );

        // Under "line" override, raw patterns trigger violations
        assert_eq!(
            repo.run(&[
                "verify",
                "--laws",
                ".proofstack/aware-01.laws.json",
                "--scan-mode",
                "line"
            ])
            .unwrap(),
            1
        );

        // Under manifest "code-aware", false positives vanish -> ALL_LAWS_HOLD
        assert_eq!(
            repo.run(&["verify", "--laws", ".proofstack/aware-01.laws.json"])
                .unwrap(),
            0
        );
        let pass_proof = repo.read_json(".proofstack/aware-01.proof.json");
        assert_eq!(
            pass_proof.get("verdict").and_then(|v| v.as_str()),
            Some("ALL_LAWS_HOLD")
        );
        assert_eq!(
            pass_proof
                .get("shields")
                .and_then(|s| s.get("antiCheat"))
                .and_then(|a| a.get("scanMode"))
                .and_then(|v| v.as_str()),
            Some("code-aware")
        );

        // Real @ts-ignore comment and real unsafe { } block MUST still be caught in code-aware mode
        repo.write(
            "src/app.ts",
            "export const errMsg = \"ok\";\n// @ts-ignore\nexport const v = 2;\n",
        );
        repo.write(
            "src/lib.rs",
            "pub fn f() -> i32 { unsafe { 1 } }\n",
        );
        assert_eq!(
            repo.run(&["verify", "--laws", ".proofstack/aware-01.laws.json"])
                .unwrap(),
            1
        );
        let fail_proof = repo.read_json(".proofstack/aware-01.proof.json");
        let findings = fail_proof
            .get("shields")
            .and_then(|s| s.get("antiCheat"))
            .and_then(|a| a.get("findings"))
            .and_then(|v| v.as_array())
            .unwrap();
        let ids: Vec<&str> = findings
            .iter()
            .filter_map(|f| f.get("ruleId").and_then(|r| r.as_str()))
            .collect();
        assert!(ids.contains(&"ts-ignore"), "Expected ts-ignore, got {:?}", ids);
        assert!(ids.contains(&"rs-unsafe"), "Expected rs-unsafe, got {:?}", ids);
    }

    #[test]
    fn cli_base_commit_catches_committed_bypass_history_rewrite_and_tampered_manifest() {
        let repo = TempRepo::new(&[
            ("src/a.ts", "export const a = 1;\n"),
            ("src/b.ts", "export const b = 1;\n"),
        ]);
        repo.write(
            ".proofstack/base.spec.json",
            r#"{
  "taskId": "rust-base-01",
  "profiles": ["generic", "typescript"],
  "lawFiles": [],
  "ownedFiles": ["src/a.ts"],
  "verifyCommands": []
}"#,
        );
        assert_eq!(
            repo.run(&["init-laws", "--from-spec", ".proofstack/base.spec.json"])
                .unwrap(),
            0
        );
        let laws_sha = sha256_file(&repo.dir.join(".proofstack/rust-base-01.laws.json")).unwrap();

        // Commit unowned edit + as any -> verify still fails with VIOLATION on both shields
        repo.write("src/a.ts", "export const a = (1 as any);\n");
        repo.write("src/b.ts", "export const b = 2;\n");
        repo.git(&["add", "-A"]);
        repo.git(&["commit", "-m", "committed bypass"]);
        assert_eq!(
            repo.run(&[
                "verify",
                "--laws",
                ".proofstack/rust-base-01.laws.json",
                "--expected-laws-sha256",
                &laws_sha
            ])
            .unwrap(),
            1
        );
        let bypass_proof = repo.read_json(".proofstack/rust-base-01.proof.json");
        assert_eq!(
            bypass_proof
                .get("shields")
                .and_then(|s| s.get("ownership"))
                .and_then(|o| o.get("status"))
                .and_then(|v| v.as_str()),
            Some("VIOLATION")
        );
        assert_eq!(
            bypass_proof
                .get("shields")
                .and_then(|s| s.get("antiCheat"))
                .and_then(|a| a.get("status"))
                .and_then(|v| v.as_str()),
            Some("VIOLATION")
        );

        // Wrong expected manifest hash -> TAMPERED
        assert_eq!(
            repo.run(&[
                "verify",
                "--laws",
                ".proofstack/rust-base-01.laws.json",
                "--expected-laws-sha256",
                "0000000000000000000000000000000000000000000000000000000000000000"
            ])
            .unwrap(),
            1
        );
        let tamper_proof = repo.read_json(".proofstack/rust-base-01.proof.json");
        assert_eq!(
            tamper_proof
                .get("shields")
                .and_then(|s| s.get("lawsIntegrity"))
                .and_then(|l| l.get("status"))
                .and_then(|v| v.as_str()),
            Some("TAMPERED")
        );

        // History rewrite -> historyStatus == DIVERGED
        repo.git(&["reset", "--hard", "HEAD~1"]);
        repo.git(&["commit", "--amend", "--allow-empty", "-m", "rewritten base"]);
        assert_eq!(
            repo.run(&["verify", "--laws", ".proofstack/rust-base-01.laws.json"])
                .unwrap(),
            1
        );
        let diverged_proof = repo.read_json(".proofstack/rust-base-01.proof.json");
        assert_eq!(
            diverged_proof
                .get("shields")
                .and_then(|s| s.get("ownership"))
                .and_then(|o| o.get("historyStatus"))
                .and_then(|v| v.as_str()),
            Some("DIVERGED")
        );
    }

    #[test]
    fn cli_rejects_git_mode_120000_symlink_in_owned_files() {
        use std::io::Write;
        let repo = TempRepo::new(&[("src/app.ts", "export const a = 1;\n")]);
        repo.write(
            ".proofstack/sym.spec.json",
            r#"{
  "taskId": "rust-sym-01",
  "profiles": ["generic", "typescript"],
  "lawFiles": [],
  "ownedFiles": ["src/app.ts"],
  "maxDiffLines": 10,
  "verifyCommands": []
}"#,
        );
        assert_eq!(
            repo.run(&["init-laws", "--from-spec", ".proofstack/sym.spec.json"])
                .unwrap(),
            0
        );
        let laws_sha = sha256_file(&repo.dir.join(".proofstack/rust-sym-01.laws.json")).unwrap();

        let mut payload = String::new();
        for i in 0..15 {
            payload.push_str(&format!("export const x{} = (1 as any); // @ts-ignore\n", i));
        }
        repo.write(".proofstack/payload.ts", &payload);

        let mut child = Command::new("git")
            .args(["hash-object", "-w", "--stdin"])
            .current_dir(&repo.dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn git hash-object");
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"../.proofstack/payload.ts")
            .unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success());
        let blob_sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let cacheinfo = format!("120000,{},src/app.ts", blob_sha);
        repo.git(&["update-index", "--replace", "--cacheinfo", &cacheinfo]);
        repo.git(&["commit", "-m", "sneaky symlink"]);

        assert_eq!(
            repo.run(&[
                "verify",
                "--laws",
                ".proofstack/rust-sym-01.laws.json",
                "--expected-laws-sha256",
                &laws_sha
            ])
            .unwrap(),
            1
        );
        let proof = repo.read_json(".proofstack/rust-sym-01.proof.json");
        assert_eq!(
            proof
                .get("shields")
                .and_then(|s| s.get("ownership"))
                .and_then(|o| o.get("status"))
                .and_then(|v| v.as_str()),
            Some("VIOLATION")
        );
        assert_eq!(
            proof
                .get("shields")
                .and_then(|s| s.get("antiCheat"))
                .and_then(|a| a.get("status"))
                .and_then(|v| v.as_str()),
            Some("VIOLATION")
        );
    }
}
