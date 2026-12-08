//! pdflatex discovery, sandboxed invocation and log parsing.
//!
//! Kept free of Tauri types so it can be unit-tested on any platform.

use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

/// Upper bound for a single pdflatex pass. Generous because MiKTeX may download
/// missing packages on first use, but finite so an infinite TeX loop cannot
/// wedge the compiler forever.
pub const COMPILE_TIMEOUT: Duration = Duration::from_secs(120);

pub const LATEX_TEMP_EXTENSIONS: &[&str] = &[
    "tex", "pdf", "aux", "log", "out", "toc", "nav", "snm",
    "fls", "synctex.gz", "bbl", "blg", "idx", "ind", "ilg", "lot", "lof",
    "bcf", "run.xml", "stderr", "tools.log",
];

/// Auxiliary files that are read back on the next run and can therefore carry
/// corruption from an interrupted compile into the next one.
const AUX_EXTENSIONS: &[&str] = &["aux", "out", "toc", "nav", "snm", "bbl", "lot", "lof"];

static COMPILE_MUTEX: Mutex<()> = Mutex::new(());
static LAST_COMPILE_HASH: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
static DETECTED_PROBE: Mutex<Option<ProbeResult>> = Mutex::new(None);

#[derive(Debug, Serialize, Deserialize)]
pub struct CompilationResult {
    pub success: bool,
    pub pdf_path: Option<String>,
    pub errors: Vec<LatexError>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct LatexError {
    pub line: Option<u32>,
    pub message: String,
    pub severity: String, // "error" or "warning"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestions: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
}

impl LatexError {
    pub fn simple(line: Option<u32>, message: impl Into<String>, severity: impl Into<String>) -> Self {
        Self {
            line,
            message: message.into(),
            severity: severity.into(),
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LatexBinary {
    pub path: PathBuf,
    pub is_miktex: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeResult {
    pub binary: Option<LatexBinary>,
    pub binary_path: Option<String>,
    pub version_text: Option<String>,
    pub xelatex_available: bool,
    pub probe_error: Option<String>,
}

fn calculate_hash<T: Hash>(t: &T) -> u64 {
    let mut s = DefaultHasher::new();
    t.hash(&mut s);
    s.finish()
}

#[allow(unused_mut)]
pub fn create_silent_command<S: AsRef<std::ffi::OsStr>>(program: S) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Expands `%ENVVAR%` references case-insensitively using `lookup`.
pub fn expand_windows_env_vars_with(input: &str, lookup: &dyn Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 1..];
        if let Some(end) = after_open.find('%') {
            let var_name = &after_open[..end];
            if !var_name.is_empty() && !var_name.contains(['\\', '/', ';']) {
                if let Some(val) = lookup(var_name) {
                    out.push_str(&val);
                    rest = &after_open[end + 1..];
                    continue;
                }
            }
            out.push('%');
            out.push_str(var_name);
            out.push('%');
            rest = &after_open[end + 1..];
        } else {
            out.push('%');
            rest = after_open;
            break;
        }
    }
    out.push_str(rest);
    out
}

/// Parses a Windows semicolon-separated `PATH` value, expanding `%ENVVAR%`
/// placeholders case-insensitively.
pub fn parse_windows_path_entries_with(
    raw_path: &str,
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Vec<PathBuf> {
    raw_path
        .split(';')
        .map(|entry| entry.trim().trim_matches('"').trim())
        .filter(|entry| !entry.is_empty())
        .map(|entry| expand_windows_env_vars_with(entry, lookup))
        .filter(|expanded| !expanded.is_empty())
        .map(PathBuf::from)
        .collect()
}

#[cfg(target_os = "windows")]
fn lookup_env_case_insensitive(name: &str) -> Option<String> {
    std::env::vars_os().find_map(|(k, v)| {
        k.to_str()
            .filter(|ks| ks.eq_ignore_ascii_case(name))
            .map(|_| v.to_string_lossy().into_owned())
    })
}

#[cfg(target_os = "windows")]
fn read_windows_registry_path_dirs() -> Vec<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;

    let mut dirs = Vec::new();
    let sources = [
        (HKEY_CURRENT_USER, "Environment"),
        (
            HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        ),
    ];
    for (hive, subkey) in sources {
        if let Ok(key) = RegKey::predef(hive).open_subkey_with_flags(subkey, KEY_READ) {
            if let Ok(raw) = key.get_value::<String, _>("Path") {
                dirs.extend(parse_windows_path_entries_with(&raw, &lookup_env_case_insensitive));
            }
        }
    }
    dirs
}

#[cfg(target_os = "windows")]
fn read_miktex_registry_roots() -> Vec<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;

    let mut roots = Vec::new();
    let collect_key_values = |key: &RegKey, out: &mut Vec<PathBuf>| {
        for val_name in ["Install", "InstallRoot", "SharedRoot", "UserInstall", "BinDir"] {
            if let Ok(val) = key.get_value::<String, _>(val_name) {
                let expanded = expand_windows_env_vars_with(val.trim(), &lookup_env_case_insensitive);
                if !expanded.is_empty() {
                    out.push(PathBuf::from(expanded));
                }
            }
        }
    };

    let bases = [
        (HKEY_CURRENT_USER, r"SOFTWARE\MiKTeX.org\MiKTeX"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\MiKTeX.org\MiKTeX"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\MiKTeX.org\MiKTeX"),
    ];
    for (hive, subkey) in bases {
        if let Ok(key) = RegKey::predef(hive).open_subkey_with_flags(subkey, KEY_READ) {
            collect_key_values(&key, &mut roots);
            if let Ok(core) = key.open_subkey_with_flags("Core", KEY_READ) {
                collect_key_values(&core, &mut roots);
            }
            for child_name in key.enum_keys().flatten() {
                if let Ok(child) = key.open_subkey_with_flags(&child_name, KEY_READ) {
                    collect_key_values(&child, &mut roots);
                    if let Ok(core) = child.open_subkey_with_flags("Core", KEY_READ) {
                        collect_key_values(&core, &mut roots);
                    }
                }
            }
        }
    }
    roots
}

#[cfg(target_os = "windows")]
fn push_miktex_root_candidates(root: &Path, out: &mut Vec<PathBuf>) {
    out.push(root.join("pdflatex.exe"));
    out.push(root.join("miktex").join("bin").join("x64").join("pdflatex.exe"));
    out.push(root.join("miktex").join("bin").join("pdflatex.exe"));
}

#[cfg(target_os = "windows")]
fn push_miktex_glob_candidates(parent: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(parent) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name_lower = name.to_string_lossy().to_lowercase();
        if name_lower.starts_with("miktex") && entry.file_type().map_or(false, |t| t.is_dir()) {
            push_miktex_root_candidates(&path, out);
        }
    }
}

fn push_unique_path(out: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !out.contains(&candidate) {
        out.push(candidate);
    }
}

fn candidate_paths() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let exe_name = if cfg!(windows) { "pdflatex.exe" } else { "pdflatex" };

    // Always resolve process PATH entries to full executable paths so LatexBinary.path
    // is never bare "pdflatex".
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            if !dir.as_os_str().is_empty() {
                push_unique_path(&mut candidates, dir.join(exe_name));
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for dir in read_windows_registry_path_dirs() {
            push_unique_path(&mut candidates, dir.join("pdflatex.exe"));
        }

        let mut miktex_candidates = Vec::new();
        for root in read_miktex_registry_roots() {
            push_miktex_root_candidates(&root, &mut miktex_candidates);
        }

        if let Some(local_app_data) = lookup_env_case_insensitive("LOCALAPPDATA") {
            let programs = PathBuf::from(&local_app_data).join("Programs");
            push_miktex_root_candidates(&programs.join("MiKTeX"), &mut miktex_candidates);
            push_miktex_root_candidates(&programs.join("MiKTeX 2.9"), &mut miktex_candidates);
            push_miktex_glob_candidates(&programs, &mut miktex_candidates);
        }
        if let Some(program_files) = lookup_env_case_insensitive("ProgramFiles") {
            let pf = PathBuf::from(&program_files);
            push_miktex_root_candidates(&pf.join("MiKTeX"), &mut miktex_candidates);
            push_miktex_root_candidates(&pf.join("MiKTeX 2.9"), &mut miktex_candidates);
            push_miktex_glob_candidates(&pf, &mut miktex_candidates);
        }
        if let Some(program_files_x86) = lookup_env_case_insensitive("ProgramFiles(x86)") {
            let pfx86 = PathBuf::from(&program_files_x86);
            push_miktex_root_candidates(&pfx86.join("MiKTeX"), &mut miktex_candidates);
            push_miktex_root_candidates(&pfx86.join("MiKTeX 2.9"), &mut miktex_candidates);
            push_miktex_glob_candidates(&pfx86, &mut miktex_candidates);
        }
        push_miktex_glob_candidates(Path::new(r"C:\"), &mut miktex_candidates);

        for c in miktex_candidates {
            push_unique_path(&mut candidates, c);
        }

        for year in (2020..=2028).rev() {
            push_unique_path(&mut candidates, PathBuf::from(format!(r"C:\texlive\{}\bin\windows\pdflatex.exe", year)));
            push_unique_path(&mut candidates, PathBuf::from(format!(r"C:\texlive\{}\bin\win32\pdflatex.exe", year)));
        }
    }

    #[cfg(target_os = "macos")]
    {
        for p in [
            "/Library/TeX/texbin/pdflatex",
            "/opt/homebrew/bin/pdflatex",
            "/usr/local/bin/pdflatex",
        ] {
            push_unique_path(&mut candidates, PathBuf::from(p));
        }
    }

    #[cfg(target_os = "linux")]
    {
        for p in ["/usr/bin/pdflatex", "/usr/local/bin/pdflatex"] {
            push_unique_path(&mut candidates, PathBuf::from(p));
        }
    }

    candidates
}

#[derive(Debug, Clone)]
enum VersionProbeOutcome {
    Ok { version_text: String },
    Failed { detail: String },
}

fn run_version_probe(candidate: &Path) -> VersionProbeOutcome {
    match create_silent_command(candidate)
        .arg("--version")
        .stdin(Stdio::null())
        .output()
    {
        Ok(output) if output.status.success() => {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let first_line = stdout.lines().next().unwrap_or(&stdout).trim().to_string();
            VersionProbeOutcome::Ok {
                version_text: if first_line.is_empty() { stdout } else { first_line },
            }
        }
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            let combined = format!("{}\n{}", stdout.trim(), stderr.trim()).trim().to_string();
            let code = output
                .status
                .code()
                .map_or_else(|| "unknown".to_string(), |c| c.to_string());
            let detail = if combined.is_empty() {
                format!("exited with code {}", code)
            } else {
                format!("exited with code {}: {}", code, combined)
            };
            VersionProbeOutcome::Failed { detail }
        }
        Err(e) => VersionProbeOutcome::Failed {
            detail: format!("couldn't launch: {}", e),
        },
    }
}

fn check_xelatex_available(bin: Option<&LatexBinary>) -> bool {
    if let Some(bin) = bin {
        if tool_path(bin, "xelatex").is_file() {
            return true;
        }
    }
    let xe_name = if cfg!(windows) { "xelatex.exe" } else { "xelatex" };
    if let Some(paths) = std::env::var_os("PATH") {
        if std::env::split_paths(&paths).any(|dir| dir.join(xe_name).is_file()) {
            return true;
        }
    }
    #[cfg(target_os = "windows")]
    {
        if read_windows_registry_path_dirs()
            .into_iter()
            .any(|dir| dir.join(xe_name).is_file())
        {
            return true;
        }
    }
    false
}

fn format_broken_binary_guidance(candidate: &Path, detail: &str) -> String {
    let lower = detail.to_lowercase();
    let is_miktex_path = candidate
        .to_string_lossy()
        .to_lowercase()
        .contains("miktex");
    if is_miktex_path || lower.contains("miktex") || lower.contains("initexmf") {
        format!(
            "Found {} on disk, but running `--version` failed ({}). Open MiKTeX Console -> Updates -> Check for updates, or run `initexmf --dump` in a terminal, then click Check again.",
            candidate.display(),
            detail
        )
    } else {
        format!(
            "Found {} on disk, but running `--version` failed ({}). Repair or update your TeX installation (for MiKTeX: MiKTeX Console -> Updates or `initexmf --dump`), then click Check again.",
            candidate.display(),
            detail
        )
    }
}

fn probe_candidates_with(
    candidates: &[PathBuf],
    run_probe: &dyn Fn(&Path) -> VersionProbeOutcome,
    check_xelatex: &dyn Fn(Option<&LatexBinary>) -> bool,
) -> ProbeResult {
    let mut first_broken: Option<(String, String)> = None;

    for candidate in candidates {
        if !candidate.is_file() {
            continue;
        }
        match run_probe(candidate) {
            VersionProbeOutcome::Ok { version_text } => {
                let bin = LatexBinary {
                    path: candidate.to_path_buf(),
                    is_miktex: version_text.contains("MiKTeX"),
                };
                let xelatex_available = check_xelatex(Some(&bin));
                return ProbeResult {
                    binary_path: Some(candidate.to_string_lossy().into_owned()),
                    version_text: if version_text.is_empty() {
                        None
                    } else {
                        Some(version_text)
                    },
                    xelatex_available,
                    probe_error: None,
                    binary: Some(bin),
                };
            }
            VersionProbeOutcome::Failed { detail } => {
                if first_broken.is_none() {
                    first_broken = Some((
                        candidate.to_string_lossy().into_owned(),
                        format_broken_binary_guidance(candidate, &detail),
                    ));
                }
            }
        }
    }

    let xelatex_available = check_xelatex(None);
    if let Some((path, err)) = first_broken {
        ProbeResult {
            binary: None,
            binary_path: Some(path),
            version_text: None,
            xelatex_available,
            probe_error: Some(err),
        }
    } else {
        ProbeResult {
            binary: None,
            binary_path: None,
            version_text: None,
            xelatex_available,
            probe_error: None,
        }
    }
}

/// Probes for `pdflatex` and returns full diagnostic details including resolved
/// path, version string, XeLaTeX availability, and actionable `probe_error` if
/// the binary exists on disk but failed `--version`.
pub fn detect_pdflatex_detailed(refresh: bool) -> ProbeResult {
    let mut cached = DETECTED_PROBE.lock().unwrap_or_else(|e| e.into_inner());
    if !refresh {
        if let Some(prev) = cached.as_ref() {
            if prev.binary.is_some() {
                return prev.clone();
            }
        }
    }
    let candidates = candidate_paths();
    let result = probe_candidates_with(&candidates, &run_version_probe, &check_xelatex_available);
    *cached = Some(result.clone());
    result
}

/// Finds a working pdflatex. A successful probe is cached so compiles don't pay
/// for process spawns; `refresh` forces a new search (e.g. after the user
/// installs a TeX distribution).
pub fn detect_pdflatex(refresh: bool) -> Option<LatexBinary> {
    detect_pdflatex_detailed(refresh).binary
}

/// Builds a pdflatex invocation that cannot run shell commands or read/write
/// files outside the compile directory, so an imported template can't embed
/// e.g. `~/.ssh/id_rsa` into the PDF the user later shares.
///
/// The `.tex` file is passed relative to `work_dir`: `openin_any=p` rejects
/// absolute paths, including the main input file.
pub fn sandboxed_command(bin: &LatexBinary, engine: Engine, work_dir: &Path, tex_name: &str) -> Command {
    let program = if engine == Engine::PdfLatex { bin.path.clone() } else { tool_path(bin, engine.program()) };
    let mut cmd = create_silent_command(program);
    cmd.current_dir(work_dir)
        .arg("-interaction=nonstopmode")
        .arg("-halt-on-error")
        .arg("-file-line-error")
        .arg(if bin.is_miktex { "-disable-write18" } else { "-no-shell-escape" })
        .args(if bin.is_miktex { &["--enable-installer"][..] } else { &[][..] })
        .arg(tex_name)
        // Honoured by kpathsea (TeX Live / MacTeX); MiKTeX ignores them.
        .env("openin_any", "p")
        .env("openout_any", "p")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}

#[derive(Debug)]
pub struct PassOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RunError {
    Spawn(String),
    TimedOut,
}

/// Runs `cmd`, killing it once `timeout` elapses. stdout is drained on a
/// separate thread so a chatty process can't block on a full pipe.
pub fn run_with_timeout(mut cmd: Command, timeout: Duration) -> Result<PassOutput, RunError> {
    let mut child = cmd.spawn().map_err(|e| RunError::Spawn(e.to_string()))?;
    let reader = child.stdout.take().map(|mut stdout| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout.read_to_end(&mut buf);
            buf
        })
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                // Don't join the reader: a grandchild could still hold the pipe open.
                return Err(RunError::TimedOut);
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(RunError::Spawn(e.to_string())),
        }
    };

    let stdout = reader
        .and_then(|handle| handle.join().ok())
        .map(|buf| String::from_utf8_lossy(&buf).into_owned())
        .unwrap_or_default();
    Ok(PassOutput {
        success: status.success(),
        code: status.code(),
        stdout,
    })
}

// ---------------------------------------------------------------------------
// Engines
// ---------------------------------------------------------------------------

/// The TeX engine a document needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    PdfLatex,
    /// For documents that use system fonts through fontspec.
    XeLatex,
    /// Not run: LuaLaTeX's built-in Lua can read any file on disk, which would get
    /// around the sandbox Vitae puts on templates.
    LuaLatex,
}

impl Engine {
    pub fn program(self) -> &'static str {
        match self {
            Engine::PdfLatex => "pdflatex",
            Engine::XeLatex => "xelatex",
            Engine::LuaLatex => "lualatex",
        }
    }
}

/// Everything before an unescaped `%`.
fn strip_comment(line: &str) -> &str {
    let bytes = line.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'%' && (i == 0 || bytes[i - 1] != b'\\') {
            return &line[..i];
        }
    }
    line
}

/// Whether `\usepackage{...}` or `\RequirePackage{...}` loads `package`.
fn package_loaded(code: &str, package: &str) -> bool {
    ["\\usepackage", "\\RequirePackage"].iter().any(|command| {
        code.match_indices(command).any(|(i, _)| {
            let rest = &code[i + command.len()..];
            let Some(open) = rest.find('{') else { return false };
            let Some(close) = rest[open..].find('}') else { return false };
            rest[open + 1..open + close].split(',').any(|name| name.trim() == package)
        })
    })
}

/// The engine to start with. An explicit `% !TEX program = ...` line wins; packages
/// that can only load under LuaLaTeX mean LuaLaTeX. Otherwise pdfLaTeX, and the
/// compile switches to XeLaTeX if the log says a package needs it. Guessing from
/// `fontspec` or `\directlua` in the source would misfire on templates that support
/// several engines and only use those inside an engine check.
pub fn required_engine(source: &str) -> Engine {
    let magic = source.lines().take(30).find_map(|line| {
        let lower = line.trim().to_lowercase();
        let rest = lower.strip_prefix('%')?.trim_start().strip_prefix('!')?.trim_start().strip_prefix("tex")?.trim_start();
        let rest = rest.strip_prefix("ts-").unwrap_or(rest);
        let value = rest.strip_prefix("program")?.trim_start().strip_prefix('=')?.trim();
        match value {
            "xelatex" | "xetex" => Some(Engine::XeLatex),
            "lualatex" | "luatex" => Some(Engine::LuaLatex),
            "pdflatex" | "pdftex" | "latex" => Some(Engine::PdfLatex),
            _ => None,
        }
    });
    if let Some(engine) = magic {
        return engine;
    }
    let code: String = source.lines().map(strip_comment).collect::<Vec<_>>().join("\n");
    if package_loaded(&code, "luacode") || package_loaded(&code, "luatextra") {
        return Engine::LuaLatex;
    }
    Engine::PdfLatex
}

/// pdfLaTeX stopped because something (often a template's own class file) needs
/// XeLaTeX or LuaLaTeX.
pub fn needs_unicode_engine(output: &str) -> bool {
    let text = join_continuations(&unwrap_log(output)).to_lowercase();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    [
        "requires either xetex or luatex",
        "requires xetex or luatex",
        "requires luatex or xetex",
        "xetex or luatex is required",
        "requires xelatex",
        "compiled with xelatex",
    ]
    .iter()
    .any(|phrase| text.contains(phrase))
}

pub const LUALATEX_MESSAGE: &str = "This template needs LuaLaTeX. Vitae doesn't run LuaLaTeX because its built-in Lua can read any file on your computer, which would get around the protection Vitae puts on templates. Choose a template that works with pdfLaTeX or XeLaTeX.";

pub fn engine_missing_message(engine: Engine, bin: &LatexBinary) -> String {
    let fix = if bin.is_miktex {
        "Install the `xetex` package in MiKTeX Console under Packages, then compile again.".to_string()
    } else {
        "Install it with `tlmgr install xetex`, or your system's XeTeX package (for example `texlive-xetex`), then compile again.".to_string()
    };
    format!("This template needs XeLaTeX ({} isn't installed). {}", engine.program(), fix)
}

// ---------------------------------------------------------------------------
// What's missing
// ---------------------------------------------------------------------------

/// Most missing packages a single compile may install, so a template that pulls in
/// a long chain of them still builds but a loop can't run away.
const MAX_AUTO_INSTALLS: usize = 8;
/// Upper bound on time spent installing during one compile.
const MAX_INSTALL_TIME: Duration = Duration::from_secs(10 * 60);
/// How long a failed install is remembered, so auto-compile doesn't retry it on every edit.
const FAILED_INSTALL_COOLDOWN: Duration = Duration::from_secs(10 * 60);
const TLMGR_SEARCH_TIMEOUT: Duration = Duration::from_secs(60);
pub const MIKTEX_REPOSITORY: &str = "https://mirrors.ctan.org/systems/win32/miktex/tm/packages/";
const TLMGR_INSTALL_TIMEOUT: Duration = Duration::from_secs(300);
const PACKAGE_EXTENSIONS: &[&str] = &["sty", "cls", "clo", "def", "fd", "cfg", "ldf", "tex"];
const FONT_EXTENSIONS: &[&str] = &["tfm", "pfb", "enc", "vf", "map", "otf", "ttf", "afm"];

fn extension(name: &str) -> Option<&str> {
    name.rsplit_once('.').map(|(_, ext)| ext)
}

fn is_plain_tex_file(name: &str) -> bool {
    let ext_ok = name.rsplit_once('.').map_or(false, |(stem, ext)| {
        !stem.is_empty() && (PACKAGE_EXTENSIONS.contains(&ext) || FONT_EXTENSIONS.contains(&ext))
    });
    ext_ok
        && name.len() <= 100
        && !name.starts_with(['-', '.'])
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '+' | '-'))
}

pub fn is_font_file(name: &str) -> bool {
    extension(name).is_some_and(|ext| FONT_EXTENSIONS.contains(&ext))
}

/// A file LaTeX needs that a TeX distribution may provide, named the way the
/// distribution ships it. Covers missing packages and classes (`File `x.sty' not
/// found`), babel languages (`language definition file x.ldf`), font metrics
/// (`Font ...=name at 10pt not loadable`) and font files pdfTeX can't open.
/// Only plain file names are returned because they are handed to `tlmgr` and `mpm`.
pub fn parse_missing_file(output: &str) -> Option<String> {
    let text = unwrap_log(output);
    for line in text.lines() {
        let candidate = if line.contains("not found") && line.contains("File `") {
            line.split("File `").nth(1).and_then(|r| r.split('\'').next()).map(str::to_string)
        } else if line.contains("not loadable: Metric (TFM) file not found") {
            line.split('=').nth(1).and_then(|r| r.split_whitespace().next()).map(|n| format!("{}.tfm", n))
        } else if line.contains("pdfTeX error") && line.contains("cannot open") {
            line.split("(file ").nth(1).and_then(|r| r.split(')').next()).map(|f| f.rsplit(['/', '\\']).next().unwrap_or(f).to_string())
        } else {
            None
        };
        if let Some(name) = candidate.filter(|n| is_plain_tex_file(n)) {
            return Some(name);
        }
    }
    // babel spreads this over several "(babel)" lines.
    let joined = join_continuations(&text);
    joined.split("language definition file").nth(1).and_then(|rest| {
        let name = rest.split_whitespace().next()?.trim_end_matches(['.', ',']);
        is_plain_tex_file(name).then(|| name.to_string())
    })
}

/// A file the template refers to that no TeX distribution provides: an image, an
/// `\input` of another file, and so on.
pub fn parse_missing_resource(output: &str) -> Option<String> {
    unwrap_log(output).lines().find_map(|line| {
        if !line.contains("not found") {
            return None;
        }
        let name = line.split("File `").nth(1)?.split('\'').next()?.trim();
        (!name.is_empty() && !is_plain_tex_file(name)).then(|| name.to_string())
    })
}

/// A system font fontspec couldn't find (XeLaTeX).
pub fn parse_missing_system_font(output: &str) -> Option<String> {
    let text = unwrap_log(output);
    let rest = text.split("The font \"").nth(1)?;
    let (name, after) = rest.split_once('"')?;
    (after.trim_start().starts_with("cannot be found") && !name.trim().is_empty()).then(|| name.trim().to_string())
}

pub fn is_plain_package_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with(['-', '.'])
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '+' | '-'))
}

/// The TeX Live package that ships `file`, from `tlmgr search --file --global`
/// output (`pkg:` at column 0, then tab-indented paths).
pub fn parse_tlmgr_search(output: &str, file: &str) -> Option<String> {
    let suffix = format!("/{}", file);
    let mut package: Option<&str> = None;
    for line in output.lines() {
        if line.starts_with(char::is_whitespace) {
            if line.trim_end().ends_with(&suffix) {
                if let Some(pkg) = package.filter(|p| is_plain_package_name(p)) {
                    return Some(pkg.to_string());
                }
            }
        } else if let Some(name) = line.trim_end().strip_suffix(':') {
            package = Some(name);
        }
    }
    None
}

/// Files that live in a MiKTeX package with a different name. Everything else is
/// in the package named after the file, which is MiKTeX's convention.
const MIKTEX_PACKAGE_OF: &[(&str, &[&str])] = &[
    ("tools", &["array", "calc", "dcolumn", "delarray", "enumerate", "afterpage", "bm", "ftnright", "hhline", "indentfirst", "layout", "longtable", "multicol", "rawfonts", "showkeys", "somedefs", "tabularx", "theorem", "trace", "varioref", "verbatim", "xr", "xspace"]),
    ("graphics", &["graphicx", "graphics", "color", "keyval", "trig", "lscape", "epsfig"]),
    ("amsfonts", &["amssymb", "amsfonts"]),
    ("amscls", &["amsthm"]),
    ("preprint", &["fullpage", "authblk", "balance"]),
];

/// The MiKTeX package to install for a missing file.
pub fn miktex_package_for(file: &str) -> Option<String> {
    let (stem, ext) = file.rsplit_once('.')?;
    let package = if ext == "ldf" {
        format!("babel-{}", stem)
    } else {
        MIKTEX_PACKAGE_OF
            .iter()
            .find(|(_, files)| files.contains(&stem))
            .map_or_else(|| stem.to_string(), |(package, _)| package.to_string())
    };
    is_plain_package_name(&package).then_some(package)
}

// ---------------------------------------------------------------------------
// Installing
// ---------------------------------------------------------------------------

/// Why a missing file couldn't be installed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallFailure {
    /// No distribution has it: it's a file that came with the template.
    NotPublished,
    /// The installer can't be used here at all; the reason says what to do instead.
    Blocked(String),
    /// Anything else, as something the user can act on.
    Other(String),
}

/// A helper tool (`tlmgr`, `mpm`, `initexmf`, `xelatex`) that ships next to `pdflatex`.
fn tool_path(bin: &LatexBinary, stem: &str) -> PathBuf {
    let name = match (cfg!(windows), stem) {
        (true, "tlmgr") => "tlmgr.bat".to_string(),
        (true, _) => format!("{}.exe", stem),
        (false, _) => stem.to_string(),
    };
    match bin.path.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => dir.join(name),
        _ => PathBuf::from(name),
    }
}

fn tlmgr_path(bin: &LatexBinary) -> PathBuf {
    tool_path(bin, "tlmgr")
}

/// Set once the user's MiKTeX package database has been refreshed this session.
/// MiKTeX won't install packages on the fly until that has happened once.
static MIKTEX_DB_REFRESHED: AtomicBool = AtomicBool::new(false);

/// Installs that failed recently, per pdflatex and file.
static FAILED_INSTALLS: Mutex<Option<HashMap<(PathBuf, String), (Instant, InstallFailure)>>> = Mutex::new(None);

fn recent_install_failure(bin: &LatexBinary, file: &str) -> Option<InstallFailure> {
    let guard = FAILED_INSTALLS.lock().unwrap_or_else(|e| e.into_inner());
    let (at, failure) = guard.as_ref()?.get(&(bin.path.clone(), file.to_string()))?;
    (at.elapsed() < FAILED_INSTALL_COOLDOWN).then(|| failure.clone())
}

fn remember_install_failure(bin: &LatexBinary, file: &str, failure: &InstallFailure) {
    FAILED_INSTALLS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .insert((bin.path.clone(), file.to_string()), (Instant::now(), failure.clone()));
}

/// Runs a tool, keeping what it writes to stderr (MiKTeX and tlmgr report problems there).
fn run_tool_logged(
    tool: &Path,
    args: &[String],
    timeout: Duration,
    log: &Path,
) -> Result<(PassOutput, String), String> {
    let mut cmd = create_silent_command(tool);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped());
    match fs::File::create(log) {
        Ok(file) => cmd.stderr(Stdio::from(file)),
        Err(_) => cmd.stderr(Stdio::null()),
    };
    let out = run_with_timeout(cmd, timeout).map_err(|e| match e {
        RunError::TimedOut => format!("{} timed out", tool.display()),
        RunError::Spawn(msg) => format!("couldn't run {} ({})", tool.display(), msg),
    })?;
    let stderr = fs::read_to_string(log).unwrap_or_default();
    Ok((out, stderr))
}

/// TeX breaks its output at 79 columns, which can cut a message mid-word. Joins those
/// pieces back into the original lines.
pub fn unwrap_log(output: &str) -> String {
    let mut out = String::with_capacity(output.len());
    let mut lines = output.lines().peekable();
    while let Some(line) = lines.next() {
        out.push_str(line);
        if !(line.chars().count() == 79 && lines.peek().is_some()) {
            out.push('\n');
        }
    }
    out
}

/// Packages continue long messages on lines that start with their name in brackets,
/// such as `(babel)` or `(fontspec)`. Joins those onto the line they continue.
fn join_continuations(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let trimmed = line.trim_start();
        let is_continuation = trimmed.starts_with('(')
            && trimmed.find(')').is_some_and(|close| close < 20 && trimmed[1..close].chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
        if is_continuation && !out.is_empty() {
            out.pop();
            out.push(' ');
            out.push_str(trimmed[trimmed.find(')').unwrap_or(0) + 1..].trim());
        } else {
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

/// The font pdfTeX couldn't find, from `!pdfTeX error: ... (file NAME): Font NAME at 600
/// not found`. That happens when a font's files are installed but its map entry isn't
/// known yet.
pub fn missing_font(output: &str) -> Option<String> {
    unwrap_log(output).lines().find_map(|line| {
        let error = &line[line.find("pdfTeX error")?..];
        if !error.contains("not found") {
            return None;
        }
        let name = error.split("(file ").nth(1)?.split(')').next()?.trim();
        (!name.is_empty()).then(|| name.to_string())
    })
}

// ---------------------------------------------------------------------------
// Font maps that were installed but never switched on
// ---------------------------------------------------------------------------

/// Map files pdfTeX needs for fonts whose map isn't enabled in the installation, per
/// pdflatex. Remembered for the session so later compiles work on the first pass.
static EXTRA_MAP_FILES: Mutex<Option<HashMap<PathBuf, BTreeSet<String>>>> = Mutex::new(None);

fn known_map_files(bin: &LatexBinary) -> BTreeSet<String> {
    EXTRA_MAP_FILES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|maps| maps.get(&bin.path).cloned())
        .unwrap_or_default()
}

/// Remembers `maps` for `bin`; returns whether any were new.
fn remember_map_files(bin: &LatexBinary, maps: &[String]) -> bool {
    let mut guard = EXTRA_MAP_FILES.lock().unwrap_or_else(|e| e.into_inner());
    let known = guard.get_or_insert_with(HashMap::new).entry(bin.path.clone()).or_default();
    maps.iter().fold(false, |added, map| known.insert(map.clone()) || added)
}

/// The document as pdfTeX should see it: `\pdfmapfile` lines for extra maps go in
/// front of the first line, so error line numbers still match the user's source.
pub fn with_map_files(content: &str, maps: &BTreeSet<String>) -> String {
    let prefix: String = maps.iter().map(|m| format!("\\pdfmapfile{{+{}}}", m)).collect();
    format!("{}{}", prefix, content)
}

/// Where the installation keeps `font`'s metrics, via kpsewhich.
fn find_font_metrics(bin: &LatexBinary, font: &str, log: &Path) -> Option<PathBuf> {
    let file = format!("{}.tfm", font);
    if !is_plain_tex_file(&file) {
        return None;
    }
    let (out, _) = run_tool_logged(&tool_path(bin, "kpsewhich"), &[file], TLMGR_SEARCH_TIMEOUT, log).ok()?;
    let path = PathBuf::from(out.stdout.lines().next()?.trim());
    (out.success && path.is_file()).then_some(path)
}

fn map_lists_font(map: &Path, font: &str) -> bool {
    let Ok(text) = fs::read_to_string(map) else { return false };
    text.lines().any(|line| {
        line.strip_prefix(font)
            .is_some_and(|rest| rest.starts_with(char::is_whitespace))
    })
}

fn map_files_in(dir: &Path, depth: usize) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        match entry.file_type() {
            Ok(t) if t.is_dir() && depth > 0 => found.extend(map_files_in(&path, depth - 1)),
            Ok(t) if t.is_file() && path.extension().is_some_and(|e| e == "map") => found.push(path),
            _ => {}
        }
    }
    found.sort();
    found
}

/// Map files in the same installation that list `font`. A font package keeps its
/// metrics in `fonts/tfm/<supplier>/<package>/` and its maps in
/// `fonts/map/{dvips,pdftex}/<package>/`, but the map's own name can be anything
/// (sourcesans ships `SourceSansThree.map`), so the files are read to find it. Falls
/// back to every map in that tree.
pub fn map_files_for_font(tfm: &Path, font: &str) -> Vec<String> {
    let Some(fonts_dir) = tfm.ancestors().find(|dir| dir.file_name().is_some_and(|n| n == "fonts")) else {
        return Vec::new();
    };
    let package = tfm.parent().and_then(Path::file_name);
    let map_root = fonts_dir.join("map");
    let near: Vec<PathBuf> = package
        .map(|package| ["dvips", "pdftex"].iter().flat_map(|kind| map_files_in(&map_root.join(kind).join(package), 0)).collect())
        .unwrap_or_default();
    let matching = |maps: Vec<PathBuf>| -> Vec<String> {
        maps.into_iter()
            .filter(|map| map_lists_font(map, font))
            .filter_map(|map| map.file_name()?.to_str().map(str::to_string))
            .filter(|name| is_plain_tex_file(name))
            .collect()
    };
    let found = matching(near);
    if !found.is_empty() {
        return found;
    }
    matching(map_files_in(&map_root, 2))
}

/// When the TeX databases were last rebuilt for a given pdflatex, so a problem that
/// persists doesn't trigger a slow rebuild on every compile.
static DATABASES_REFRESHED: Mutex<Option<HashMap<PathBuf, Instant>>> = Mutex::new(None);
const DATABASE_REFRESH_COOLDOWN: Duration = Duration::from_secs(10 * 60);

/// Rebuilds the file name database and font maps, so freshly installed files and fonts
/// become visible. Returns whether anything ran.
fn refresh_tex_databases(bin: &LatexBinary, log_dir: &Path, id: &str) -> bool {
    {
        let mut guard = DATABASES_REFRESHED.lock().unwrap_or_else(|e| e.into_inner());
        let recent = guard.get_or_insert_with(HashMap::new);
        if recent.get(&bin.path).is_some_and(|at| at.elapsed() < DATABASE_REFRESH_COOLDOWN) {
            return false;
        }
        recent.insert(bin.path.clone(), Instant::now());
    }
    let log = log_dir.join(format!("{}.stderr", id));
    let run = |tool: &str, args: &[&str]| {
        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        run_tool_logged(&tool_path(bin, tool), &args, TLMGR_INSTALL_TIMEOUT, &log).map_or(false, |(out, _)| out.success)
    };
    if bin.is_miktex {
        let fndb = run("initexmf", &["--update-fndb"]);
        let maps = run("initexmf", &["--mkmaps"]);
        fndb || maps
    } else {
        run("updmap-user", &[])
    }
}

pub fn mpm_update_db_args() -> Vec<String> {
    vec!["--update-db".into(), format!("--repository={}", MIKTEX_REPOSITORY)]
}

pub fn mpm_install_args(package: &str) -> Vec<String> {
    vec![format!("--install={}", package), format!("--repository={}", MIKTEX_REPOSITORY)]
}

/// The lines of MiKTeX's own output that explain why it couldn't install something.
pub fn miktex_diagnostics(output: &str) -> Option<String> {
    let mut lines: Vec<String> = Vec::new();
    for line in output.lines().map(str::trim) {
        let lower = line.to_lowercase();
        let relevant = lower.contains("issue")
            || lower.contains("update")
            || lower.contains("repository")
            || lower.contains("administrator")
            || lower.contains("not installed")
            || lower.contains("unknown package")
            || lower.contains("cannot")
            || lower.contains("can't")
            || lower.contains("failed");
        if relevant && !line.is_empty() && !lines.iter().any(|l| l == line) {
            lines.push(line.chars().take(300).collect());
        }
        if lines.len() == 3 {
            break;
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(lines.join(" "))
    }
}

/// MiKTeX's fallback when its on-the-fly installer gave up: refresh the package
/// database once, then install the package with `mpm`. Returns the package name.
fn install_with_mpm(bin: &LatexBinary, file: &str, log: &Path) -> Result<String, InstallFailure> {
    let package = miktex_package_for(file).ok_or_else(|| InstallFailure::Other("the package name isn't valid".into()))?;
    let mpm = tool_path(bin, "mpm");
    if !MIKTEX_DB_REFRESHED.load(Ordering::SeqCst) {
        if let Ok((out, _)) = run_tool_logged(&mpm, &mpm_update_db_args(), TLMGR_INSTALL_TIMEOUT, log) {
            if out.success {
                MIKTEX_DB_REFRESHED.store(true, Ordering::SeqCst);
            }
        }
    }
    let (out, stderr) = run_tool_logged(&mpm, &mpm_install_args(&package), TLMGR_INSTALL_TIMEOUT, log).map_err(InstallFailure::Other)?;
    if out.success {
        return Ok(package);
    }
    let detail = miktex_diagnostics(&format!("{}\n{}", stderr, out.stdout)).unwrap_or_else(|| format!("mpm couldn't install `{}`", package));
    Err(InstallFailure::Other(detail))
}

/// Situations where tlmgr can't install anything, with what to do about them.
pub fn tlmgr_problem(output: &str) -> Option<String> {
    let lower = output.to_lowercase();
    if lower.contains("running on debian") || lower.contains("tlmgr-on-debian") {
        return Some("your TeX Live comes from your Linux distribution, which doesn't let tlmgr add packages. Install them with your package manager instead, for example `sudo apt install texlive-latex-extra texlive-fonts-extra`".into());
    }
    if lower.contains("older than remote repository") || lower.contains("cross release updates") {
        return Some("your TeX Live is older than the online package repository, so tlmgr can't add packages to it. Update to the current TeX Live, or install the package with your system's package manager".into());
    }
    if lower.contains("tlmgr itself needs to be updated") {
        return Some("tlmgr needs updating first: run `sudo tlmgr update --self`, then compile again".into());
    }
    None
}

/// Installs the TeX Live package that provides `file` and returns its name.
/// Falls back to a per-user tree when the system one isn't writable.
fn install_missing_file(bin: &LatexBinary, file: &str, log: &Path) -> Result<String, InstallFailure> {
    let tlmgr = tlmgr_path(bin);
    let run = |args: &[&str], timeout: Duration| {
        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        run_tool_logged(&tlmgr, &args, timeout, log)
            .map(|(out, stderr)| (out.success, format!("{}\n{}", out.stdout, stderr)))
            .map_err(InstallFailure::Other)
    };
    let (searched, text) = run(&["search", "--file", "--global", &format!("/{}", file)], TLMGR_SEARCH_TIMEOUT)?;
    let Some(package) = parse_tlmgr_search(&text, file) else {
        if let Some(problem) = tlmgr_problem(&text) {
            return Err(InstallFailure::Blocked(problem));
        }
        return Err(if searched {
            InstallFailure::NotPublished
        } else {
            InstallFailure::Other("tlmgr couldn't reach the TeX Live repository; check your internet connection".into())
        });
    };
    let (installed, text) = run(&["install", &package], TLMGR_INSTALL_TIMEOUT)?;
    if installed {
        return Ok(package);
    }
    let first_problem = tlmgr_problem(&text);
    let _ = run(&["init-usertree"], TLMGR_SEARCH_TIMEOUT);
    let (installed, text) = run(&["--usermode", "install", &package], TLMGR_INSTALL_TIMEOUT)?;
    if installed {
        return Ok(package);
    }
    match first_problem.or_else(|| tlmgr_problem(&text)) {
        Some(problem) => Err(InstallFailure::Blocked(problem)),
        None => Err(InstallFailure::Other(format!("tlmgr couldn't install `{}`", package))),
    }
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/// A readable replacement for TeX's bare "File not found" when auto-install didn't help.
pub fn missing_file_message(file: &str, bin: &LatexBinary, failure: Option<&InstallFailure>) -> String {
    if failure == Some(&InstallFailure::NotPublished) {
        return format!(
            "`{}` isn't a published LaTeX package, so it most likely came with the template as a separate file. Vitae builds each resume from a single file and can't use it yet. Choose a template that doesn't need its own files.",
            file
        );
    }
    if let Some(InstallFailure::Blocked(reason)) = failure {
        return format!("The LaTeX file `{}` is missing and Vitae couldn't install it automatically: {}.", file, reason);
    }
    let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
    let reason = match failure {
        Some(InstallFailure::Other(reason)) => Some(reason.as_str()),
        _ => None,
    };
    if bin.is_miktex {
        let package = miktex_package_for(file).unwrap_or_else(|| stem.to_string());
        let why = reason.map(|e| format!(" MiKTeX said: {}", e)).unwrap_or_default();
        format!(
            "The LaTeX file `{}` is missing and Vitae couldn't install it automatically.{} To fix it once, open MiKTeX Console, choose Updates and then Check for updates; or install `{}` under Packages. Then compile again. If `{}` came with the template rather than from MiKTeX, Vitae can't use it yet.",
            file, why, package, file
        )
    } else {
        let why = reason.map(|e| format!(" ({})", e)).unwrap_or_default();
        let example = if is_font_file(file) { String::new() } else { format!(" (for example `tlmgr install {}`)", stem) };
        format!(
            "The LaTeX file `{}` is missing and Vitae couldn't install it automatically{}. Install the package that provides it{} and compile again.",
            file, why, example
        )
    }
}

pub fn missing_font_message(font: &str, bin: &LatexBinary) -> String {
    if bin.is_miktex {
        format!(
            "LaTeX can't find the font `{}`. Vitae refreshed MiKTeX's font files, but it's still missing. Open MiKTeX Console, choose Tasks, run Refresh file name database and Refresh font map files, then compile again. If it persists, install the package that provides this font under Packages.",
            font
        )
    } else {
        format!(
            "LaTeX can't find the font `{}`. Run `updmap-user` (or `sudo updmap-sys`) and compile again. If it persists, install the package that provides this font with tlmgr or your system's TeX package manager.",
            font
        )
    }
}

pub fn missing_system_font_message(font: &str) -> String {
    format!(
        "The template uses the font \"{}\", which isn't installed on this computer. Install the font, or change it in the template, and compile again.",
        font
    )
}

pub fn missing_resource_message(name: &str) -> String {
    format!(
        "The template needs `{}`, a separate file that isn't part of this resume. Vitae builds each resume from a single file, so remove the line that uses it or paste the file's contents into the template.",
        name
    )
}

/// Builds a short excerpt from compiler stdout and optional MiKTeX stderr log.
pub fn build_raw_excerpt(stdout: &str, stderr_log: Option<&Path>) -> Option<String> {
    let mut parts = Vec::new();
    let stdout_lines: Vec<&str> = stdout
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty())
        .collect();
    if !stdout_lines.is_empty() {
        let start = stdout_lines.len().saturating_sub(20);
        let tail = stdout_lines[start..].join("\n");
        let clipped: String = if tail.chars().count() > 1400 {
            let skip = tail.chars().count() - 1400;
            format!("...\n{}", tail.chars().skip(skip).collect::<String>())
        } else {
            tail
        };
        parts.push(clipped);
    }
    if let Some(log) = stderr_log {
        if let Ok(stderr) = fs::read_to_string(log) {
            let err_lines: Vec<&str> = stderr
                .lines()
                .map(str::trim_end)
                .filter(|l| !l.trim().is_empty())
                .collect();
            if !err_lines.is_empty() {
                let start = err_lines.len().saturating_sub(12);
                let tail = err_lines[start..].join("\n");
                parts.push(format!("MiKTeX stderr:\n{}", tail));
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n\n"))
    }
}

pub fn lualatex_blocked_error() -> LatexError {
    LatexError {
        line: None,
        message: LUALATEX_MESSAGE.to_string(),
        severity: "error".to_string(),
        code: Some("lualatex_blocked".to_string()),
        title: Some("LuaLaTeX is disabled for security".to_string()),
        suggestions: Some(vec![
            "Choose a template that works with pdfLaTeX or XeLaTeX instead of `luacode` / `luatextra`.".to_string(),
            "Or switch to Built-in PDF to render your resume locally without LuaLaTeX.".to_string(),
        ]),
        raw_excerpt: None,
        action: Some("switch_builtin".to_string()),
    }
}

#[allow(dead_code)]
pub fn engine_missing_error(engine: Engine, bin: &LatexBinary, raw_excerpt: Option<String>) -> LatexError {
    let suggestions = if bin.is_miktex {
        vec![
            "Open MiKTeX Console -> Packages and install `xetex`.".to_string(),
            "Or click Open LaTeX setup to check your MiKTeX installation.".to_string(),
            "Or switch to Built-in PDF to export without XeLaTeX.".to_string(),
        ]
    } else {
        vec![
            "Run `tlmgr install xetex` (or install `texlive-xetex` with your system package manager).".to_string(),
            "Or switch to Built-in PDF to export without XeLaTeX.".to_string(),
        ]
    };
    LatexError {
        line: None,
        message: engine_missing_message(engine, bin),
        severity: "error".to_string(),
        code: Some("engine_missing".to_string()),
        title: Some(format!("{} is not installed", engine.program())),
        suggestions: Some(suggestions),
        raw_excerpt,
        action: Some("open_setup".to_string()),
    }
}

#[allow(dead_code)]
pub fn timeout_error(timeout: Duration, raw_excerpt: Option<String>) -> LatexError {
    LatexError {
        line: None,
        message: format!(
            "Compilation timed out after {} seconds. Check for an infinite loop (e.g. a macro that calls itself); if LaTeX is downloading packages, try again.",
            timeout.as_secs()
        ),
        severity: "error".to_string(),
        code: Some("timeout".to_string()),
        title: Some("LaTeX compilation timed out".to_string()),
        suggestions: Some(vec![
            "Check your LaTeX source for an infinite macro loop (a command that expands to itself).".to_string(),
            "If MiKTeX was downloading packages for the first time, click Clean rebuild to continue.".to_string(),
            "Or switch to Built-in PDF for instant local PDF generation.".to_string(),
        ]),
        raw_excerpt,
        action: Some("retry_clean".to_string()),
    }
}

/// Converts a top-level `compile()` `Err(msg)` string into a structured `LatexError`
/// (`engine_missing` or `timeout` or generic failure).
#[allow(dead_code)]
pub fn latex_error_for_compile_failure(err: &str) -> LatexError {
    let lower = err.to_lowercase();
    if lower.contains("timed out") {
        LatexError {
            line: None,
            message: err.to_string(),
            severity: "error".to_string(),
            code: Some("timeout".to_string()),
            title: Some("LaTeX compilation timed out".to_string()),
            suggestions: Some(vec![
                "Check your LaTeX source for an infinite macro loop.".to_string(),
                "If MiKTeX was downloading packages for the first time, click Clean rebuild to retry.".to_string(),
                "Or switch to Built-in PDF for instant local PDF generation.".to_string(),
            ]),
            raw_excerpt: None,
            action: Some("retry_clean".to_string()),
        }
    } else if lower.contains("xelatex") || lower.contains("failed to run pdflatex") {
        LatexError {
            line: None,
            message: err.to_string(),
            severity: "error".to_string(),
            code: Some("engine_missing".to_string()),
            title: Some("Required LaTeX compiler is missing".to_string()),
            suggestions: Some(vec![
                "Open LaTeX Setup to verify or install MiKTeX / XeLaTeX.".to_string(),
                "Or switch to Built-in PDF to export without LaTeX.".to_string(),
            ]),
            raw_excerpt: None,
            action: Some("open_setup".to_string()),
        }
    } else {
        LatexError {
            line: None,
            message: err.to_string(),
            severity: "error".to_string(),
            code: Some("silent_failure".to_string()),
            title: Some("Compilation failed".to_string()),
            suggestions: Some(vec![
                "Click Clean rebuild to retry.".to_string(),
                "Or switch to Built-in PDF.".to_string(),
            ]),
            raw_excerpt: None,
            action: Some("retry_clean".to_string()),
        }
    }
}

fn syntax_title_and_suggestions(message: &str) -> (String, Vec<String>) {
    let lower = message.to_lowercase();
    if lower.contains("undefined control sequence") {
        (
            "Undefined LaTeX command".to_string(),
            vec![
                "Check the highlighted line for a misspelled `\\command` or a missing `\\usepackage{...}`.".to_string(),
                "If this came from resume text, special characters like `&`, `%`, `$`, `_`, or `#` may need a backslash (`\\&`, `\\%`).".to_string(),
                "Click Open LaTeX source to inspect that line.".to_string(),
            ],
        )
    } else if lower.contains("missing $") || lower.contains("extra }") || lower.contains("missing }") {
        (
            "Unmatched braces or unescaped symbol".to_string(),
            vec![
                "Check for an unescaped `_`, `^`, or `$` in normal text (write `\\_` or `\\$` instead).".to_string(),
                "Make sure every `{` has a matching `}` on the highlighted line.".to_string(),
            ],
        )
    } else if lower.contains("environment") && lower.contains("undefined") {
        (
            "Unknown LaTeX environment".to_string(),
            vec![
                "Check the spelling of `\\begin{...}` and `\\end{...}` on the highlighted line.".to_string(),
                "Make sure the package defining that environment is loaded with `\\usepackage{...}`.".to_string(),
            ],
        )
    } else if lower.contains("fatal error") || lower.contains("emergency stop") {
        (
            "LaTeX stopped on a fatal error".to_string(),
            vec![
                "Fix the first error listed above — fatal stop happens right after an unrecoverable error.".to_string(),
                "Or click Clean rebuild if an earlier interrupted compile left bad temp files.".to_string(),
            ],
        )
    } else {
        (
            "LaTeX syntax error".to_string(),
            vec![
                "Open the LaTeX source at the highlighted line and check for typos or unescaped characters (`&`, `%`, `$`, `_`, `#`).".to_string(),
                "If this error started after editing, undo the last change or switch to Built-in PDF.".to_string(),
            ],
        )
    }
}

fn enrich_parsed_error(mut err: LatexError, aux_corrupted: bool) -> LatexError {
    if err.severity != "error" {
        return err;
    }
    let lower = err.message.to_lowercase();
    if needs_unicode_engine(&err.message) {
        err.code = Some("needs_xelatex".to_string());
        err.title = Some("Template requires XeLaTeX".to_string());
        err.suggestions = Some(vec![
            "Install `xetex` in MiKTeX Console (or `tlmgr install xetex`) so Vitae can switch to XeLaTeX automatically.".to_string(),
            "Or switch to Built-in PDF to render without XeLaTeX.".to_string(),
        ]);
        err.action = Some("open_setup".to_string());
    } else if aux_corrupted {
        err.code = Some("aux_corruption".to_string());
        err.title = Some("Corrupted auxiliary build file".to_string());
        err.suggestions = Some(vec![
            "Click Clean rebuild to clear stale `.aux` / `.out` temporary files and recompile.".to_string(),
            "If it still fails, check the LaTeX source for broken cross-references or labels.".to_string(),
        ]);
        err.action = Some("retry_clean".to_string());
    } else if let Some(font) = parse_missing_system_font(&err.message) {
        err.code = Some("missing_system_font".to_string());
        err.title = Some(format!("System font \"{}\" not found", font));
        err.suggestions = Some(vec![
            format!("Install the \"{}\" font on your computer or choose another font in the LaTeX source.", font),
            "Or switch to Built-in PDF to render with Vitae's embedded fonts.".to_string(),
        ]);
        err.action = Some("open_source".to_string());
    } else if let Some(file) = parse_missing_file(&err.message) {
        if is_font_file(&file) {
            err.code = Some("missing_font".to_string());
            err.title = Some(format!("Missing LaTeX font `{}`", file));
            err.suggestions = Some(vec![
                "Refresh MiKTeX's font map files (`initexmf --mkmaps`) or run `updmap-user`.".to_string(),
                "Or switch to Built-in PDF to render with embedded fonts.".to_string(),
            ]);
            err.action = Some("open_setup".to_string());
        } else {
            err.code = Some("missing_package".to_string());
            err.title = Some(format!("Missing LaTeX package `{}`", file));
            err.suggestions = Some(vec![
                format!("Install the package providing `{}` in MiKTeX Console (or `tlmgr install`).", file),
                "Or switch to Built-in PDF to export immediately without installing packages.".to_string(),
            ]);
            err.action = Some("switch_builtin".to_string());
        }
    } else if let Some(font) = missing_font(&format!("!{}", err.message)) {
        err.code = Some("missing_font".to_string());
        err.title = Some(format!("Missing LaTeX font `{}`", font));
        err.suggestions = Some(vec![
            "Open MiKTeX Console -> Tasks -> Refresh font map files (or run `updmap-user`).".to_string(),
            "Or switch to Built-in PDF.".to_string(),
        ]);
        err.action = Some("open_setup".to_string());
    } else if let Some(res) = parse_missing_resource(&err.message) {
        err.code = Some("missing_resource".to_string());
        err.title = Some(format!("Missing external file `{}`", res));
        err.suggestions = Some(vec![
            format!("Remove `{}` from the LaTeX source or embed its contents directly.", res),
            "Vitae compiles each resume from a single self-contained file.".to_string(),
        ]);
        err.action = Some("open_source".to_string());
    } else if lower.contains("emergency stop") || !err.message.is_empty() {
        let (title, suggestions) = syntax_title_and_suggestions(&err.message);
        err.code = Some("syntax_error".to_string());
        err.title = Some(title);
        err.suggestions = Some(suggestions);
        err.action = Some("open_source".to_string());
    }
    err
}

/// The clearest explanation for a failed run, if Vitae recognises the cause.
#[allow(dead_code)]
fn explain_failure(output: &str, bin: &LatexBinary, failure: Option<&InstallFailure>, stderr_log: &Path) -> Option<String> {
    explain_failure_error(output, bin, failure, stderr_log).map(|e| e.message)
}

fn explain_failure_error(
    output: &str,
    bin: &LatexBinary,
    failure: Option<&InstallFailure>,
    stderr_log: &Path,
) -> Option<LatexError> {
    let excerpt = build_raw_excerpt(output, Some(stderr_log));

    if needs_unicode_engine(output) {
        return Some(LatexError {
            line: None,
            message: engine_missing_message(Engine::XeLatex, bin),
            severity: "error".to_string(),
            code: Some("needs_xelatex".to_string()),
            title: Some("Template requires XeLaTeX".to_string()),
            suggestions: Some(vec![
                if bin.is_miktex {
                    "Open MiKTeX Console -> Packages and install `xetex`, then click Clean rebuild.".to_string()
                } else {
                    "Run `tlmgr install xetex` (or install `texlive-xetex`), then click Clean rebuild.".to_string()
                },
                "Or switch to Built-in PDF to render without XeLaTeX.".to_string(),
            ]),
            raw_excerpt: excerpt,
            action: Some("open_setup".to_string()),
        });
    }

    if let Some(font) = parse_missing_system_font(output) {
        return Some(LatexError {
            line: None,
            message: missing_system_font_message(&font),
            severity: "error".to_string(),
            code: Some("missing_system_font".to_string()),
            title: Some(format!("System font \"{}\" not found", font)),
            suggestions: Some(vec![
                format!("Install the \"{}\" font on your computer, or change the font name in the LaTeX source.", font),
                "Or switch to Built-in PDF to use Vitae's embedded fonts.".to_string(),
            ]),
            raw_excerpt: excerpt,
            action: Some("open_source".to_string()),
        });
    }
    if let Some(file) = parse_missing_file(output) {
        if bin.is_miktex && is_font_file(&file) {
            return Some(LatexError {
                line: None,
                message: missing_font_message(&file, bin),
                severity: "error".to_string(),
                code: Some("missing_font".to_string()),
                title: Some(format!("Missing LaTeX font `{}`", file)),
                suggestions: Some(vec![
                    "Open MiKTeX Console -> Tasks -> Refresh file name database and Refresh font map files.".to_string(),
                    "Or run `initexmf --update-fndb` and `initexmf --mkmaps`, then click Clean rebuild.".to_string(),
                    "Or switch to Built-in PDF to export immediately.".to_string(),
                ]),
                raw_excerpt: excerpt,
                action: Some("open_setup".to_string()),
            });
        }
        // Prefer what the installer said; otherwise whatever MiKTeX printed during the run.
        let fallback = failure.cloned().or_else(|| {
            fs::read_to_string(stderr_log)
                .ok()
                .and_then(|log| miktex_diagnostics(&log))
                .map(InstallFailure::Other)
        });
        let message = missing_file_message(&file, bin, fallback.as_ref());
        let stem = file.rsplit_once('.').map_or(file.as_str(), |(s, _)| s);
        let (suggestions, action) = if fallback.as_ref() == Some(&InstallFailure::NotPublished) {
            (
                vec![
                    format!("`{}` is a custom class/style file that came with the template, not a CTAN package.", file),
                    "Use one of Vitae's built-in templates, or switch to Built-in PDF.".to_string(),
                ],
                "switch_builtin",
            )
        } else if bin.is_miktex {
            let pkg = miktex_package_for(&file).unwrap_or_else(|| stem.to_string());
            (
                vec![
                    "Open MiKTeX Console -> Updates -> Check for updates (MiKTeX requires an initial update check before auto-installing packages).".to_string(),
                    format!("Or install `{}` manually under MiKTeX Console -> Packages, then click Clean rebuild.", pkg),
                    "Or switch to Built-in PDF to export immediately without LaTeX packages.".to_string(),
                ],
                "open_setup",
            )
        } else {
            (
                vec![
                    format!("Run `tlmgr install {}` (or install via your system package manager).", stem),
                    "Or switch to Built-in PDF to export without installing LaTeX packages.".to_string(),
                ],
                "switch_builtin",
            )
        };
        return Some(LatexError {
            line: None,
            message,
            severity: "error".to_string(),
            code: Some("missing_package".to_string()),
            title: Some(format!("Missing LaTeX package `{}`", file)),
            suggestions: Some(suggestions),
            raw_excerpt: excerpt,
            action: Some(action.to_string()),
        });
    }
    if let Some(font) = missing_font(output) {
        let suggestions = if bin.is_miktex {
            vec![
                "Open MiKTeX Console -> Tasks -> Refresh file name database and Refresh font map files.".to_string(),
                "Or run `initexmf --mkmaps` in a terminal, then click Clean rebuild.".to_string(),
                "Or switch to Built-in PDF.".to_string(),
            ]
        } else {
            vec![
                "Run `updmap-user` (or `sudo updmap-sys`), then click Clean rebuild.".to_string(),
                "Or switch to Built-in PDF.".to_string(),
            ]
        };
        return Some(LatexError {
            line: None,
            message: missing_font_message(&font, bin),
            severity: "error".to_string(),
            code: Some("missing_font".to_string()),
            title: Some(format!("Missing LaTeX font `{}`", font)),
            suggestions: Some(suggestions),
            raw_excerpt: excerpt,
            action: Some("open_setup".to_string()),
        });
    }
    parse_missing_resource(output).map(|name| LatexError {
        line: None,
        message: missing_resource_message(&name),
        severity: "error".to_string(),
        code: Some("missing_resource".to_string()),
        title: Some(format!("Missing external file `{}`", name)),
        suggestions: Some(vec![
            format!("Remove the reference to `{}` from the LaTeX source, or paste its contents inline.", name),
            "Or switch to Built-in PDF to render your resume without external file dependencies.".to_string(),
        ]),
        raw_excerpt: excerpt,
        action: Some("open_source".to_string()),
    })
}

/// True when `pdf` was written during this compile (the clock slack covers coarse
/// filesystem timestamps).
fn pdf_is_fresh(pdf: &Path, started: SystemTime) -> bool {
    let cutoff = started.checked_sub(Duration::from_secs(2)).unwrap_or(started);
    fs::metadata(pdf)
        .and_then(|m| m.modified())
        .map(|modified| modified >= cutoff)
        .unwrap_or(false)
}

/// Explains a run that failed (non-zero exit) without printing a LaTeX error: the exit
/// code, anything MiKTeX said, and the last lines of output.
pub fn silent_failure_message(program: &str, code: Option<i32>, stdout: &str, notes: Option<&str>, pdf_produced: bool) -> String {
    let exit = code.map_or("an unknown code".to_string(), |c| format!("code {}", c));
    let tail: Vec<&str> = stdout.lines().map(str::trim).filter(|l| !l.is_empty()).rev().take(5).collect();
    let tail: String = tail.into_iter().rev().collect::<Vec<_>>().join(" | ");
    let mut message = if pdf_produced {
        format!("{} exited with {} but produced a PDF and reported no errors, so the PDF is shown.", program, exit)
    } else {
        format!("{} exited with {} without reporting a LaTeX error and produced no PDF.", program, exit)
    };
    if let Some(notes) = notes {
        message.push_str(&format!(" MiKTeX said: {}", notes));
    }
    if !pdf_produced && !tail.is_empty() {
        let tail: String = tail.chars().rev().take(500).collect::<Vec<_>>().into_iter().rev().collect();
        message.push_str(&format!(" Last output: {}", tail));
    }
    message
}

pub fn check_needs_rerun(output: &str) -> bool {
    let lower = output.to_lowercase();
    lower.contains("rerun to ")
        || lower.contains("rerun latex")
        || lower.contains("please rerun")
        || lower.contains("label(s) may have changed")
        || lower.contains("(re)run latex")
}

/// True when the failure points into an auxiliary file from a previous run
/// (e.g. `./<id>.aux:12: ...`), which a clean rebuild can fix.
pub fn failed_in_aux_file(output: &str, id: &str) -> bool {
    AUX_EXTENSIONS
        .iter()
        .any(|ext| output.contains(&format!("{}.{}:", id, ext)))
}

fn remove_aux_files(temp_dir: &Path, id: &str) {
    for ext in AUX_EXTENSIONS {
        let _ = fs::remove_file(temp_dir.join(format!("{}.{}", id, ext)));
    }
}

pub fn forget_document(id: &str) {
    if let Ok(mut map) = LAST_COMPILE_HASH.lock() {
        if let Some(m) = map.as_mut() {
            m.remove(id);
        }
    }
}

pub fn remove_temp_files(temp_dir: &Path, id: &str) {
    for ext in LATEX_TEMP_EXTENSIONS {
        let _ = fs::remove_file(temp_dir.join(format!("{}.{}", id, ext)));
    }
}

fn pdf_path_string(pdf_file: &Path) -> Result<String, String> {
    Ok(pdf_file
        .to_str()
        .ok_or("Invalid PDF path")?
        .replace('\\', "/"))
}

/// Compiles `content` for document `id` inside `temp_dir`. The caller must have
/// validated `id` (it is used to build file names).
///
/// Recovers on its own from what usually breaks imported templates: a template that
/// needs XeLaTeX, missing packages, fonts and babel languages (installed through
/// MiKTeX or tlmgr), stale font maps, stale auxiliary files and a slow first MiKTeX
/// run. Whatever it can't fix is explained in plain words.
pub fn compile(
    bin: &LatexBinary,
    temp_dir: &Path,
    id: &str,
    content: &str,
    timeout: Duration,
) -> Result<CompilationResult, String> {
    // Serialize compiles so passes don't collide (and lock files on Windows).
    let _lock = COMPILE_MUTEX.lock().unwrap_or_else(|e| e.into_inner());

    fs::create_dir_all(temp_dir).map_err(|e| format!("Failed to create temp dir: {}", e))?;

    let tex_name = format!("{}.tex", id);
    let tex_file = temp_dir.join(&tex_name);
    let pdf_file = temp_dir.join(format!("{}.pdf", id));
    let content_hash = calculate_hash(&content);

    let is_identical = LAST_COMPILE_HASH
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|m| m.get(id).copied())
        == Some(content_hash);
    if is_identical && pdf_file.exists() {
        return Ok(CompilationResult {
            success: true,
            pdf_path: Some(pdf_path_string(&pdf_file)?),
            errors: vec![],
        });
    }

    let mut engine = required_engine(content);
    if engine == Engine::LuaLatex {
        return Ok(CompilationResult {
            success: false,
            pdf_path: None,
            errors: vec![lualatex_blocked_error()],
        });
    }

    // pdfTeX also gets any map files found for fonts the installation never enabled.
    let write_source = |engine: Engine| -> Result<(), String> {
        let source = if engine == Engine::PdfLatex { with_map_files(content, &known_map_files(bin)) } else { content.to_string() };
        fs::write(&tex_file, source).map_err(|e| format!("Failed to write tex file: {}", e))
    };
    write_source(engine)?;
    let started = SystemTime::now();

    // MiKTeX explains installer problems on stderr, which is otherwise discarded.
    let err_log = temp_dir.join(format!("{}.stderr", id));
    let tool_log = temp_dir.join(format!("{}.tools.log", id));
    let retried_timeout = std::cell::Cell::new(false);
    let run_pass = |engine: Engine| -> Result<PassOutput, String> {
        loop {
            let mut cmd = sandboxed_command(bin, engine, temp_dir, &tex_name);
            if bin.is_miktex {
                if let Ok(file) = fs::File::create(&err_log) {
                    cmd.stderr(Stdio::from(file));
                }
            }
            match run_with_timeout(cmd, timeout) {
                Ok(pass) => return Ok(pass),
                // MiKTeX downloads missing packages during the run and keeps what it
                // fetched, so one more try usually finishes a slow first compile.
                Err(RunError::TimedOut) if bin.is_miktex && !retried_timeout.replace(true) => continue,
                Err(RunError::TimedOut) => {
                    return Err(format!(
                        "Compilation timed out after {} seconds. Check for an infinite loop (e.g. a macro that calls itself); if LaTeX is downloading packages, try again.",
                        timeout.as_secs()
                    ))
                }
                Err(RunError::Spawn(msg)) if engine == Engine::PdfLatex => {
                    return Err(format!("Failed to run pdflatex: {}. Make sure pdflatex is installed and in PATH.", msg))
                }
                Err(RunError::Spawn(_)) => return Err(engine_missing_message(engine, bin)),
            }
        }
    };

    // Pass 1 is incremental: existing .aux/.out are kept so most edits need one pass.
    let mut pass = run_pass(engine)?;

    // Fix what the log says and compile again, until it builds or nothing more can be
    // done:
    // - Packages (often inside a template's own class) that need XeLaTeX switch the
    //   engine. pdfLaTeX's auxiliary files don't carry over, so that starts clean.
    // - Missing files are installed. MiKTeX normally does this itself
    //   (--enable-installer); when it couldn't, mpm is asked directly. TeX Live can't
    //   fetch packages mid-run at all, so it always goes through tlmgr.
    let deadline = Instant::now() + MAX_INSTALL_TIME;
    let mut installed: Vec<String> = Vec::new();
    let mut install_error: Option<InstallFailure> = None;
    while !pass.success {
        if engine == Engine::PdfLatex && needs_unicode_engine(&pass.stdout) {
            engine = Engine::XeLatex;
            remove_aux_files(temp_dir, id);
            write_source(engine)?;
            pass = run_pass(engine)?;
            continue;
        }
        if installed.len() >= MAX_AUTO_INSTALLS {
            break;
        }
        let Some(file) = parse_missing_file(&pass.stdout) else { break };
        // MiKTeX fetches fonts itself; a font it still can't see is handled below.
        if bin.is_miktex && is_font_file(&file) {
            break;
        }
        if let Some(failure) = recent_install_failure(bin, &file) {
            install_error = Some(failure);
            break;
        }
        if Instant::now() >= deadline {
            install_error = Some(InstallFailure::Other("installing packages is taking a long time; compile again to carry on".into()));
            break;
        }
        let attempt = if bin.is_miktex {
            install_with_mpm(bin, &file, &tool_log)
        } else {
            install_missing_file(bin, &file, &tool_log)
        };
        match attempt {
            Ok(package) if !installed.contains(&package) => {
                installed.push(package);
                pass = run_pass(engine)?;
            }
            Ok(package) => {
                let failure = InstallFailure::Other(format!("`{}` is installed but `{}` is still not found", package, file));
                remember_install_failure(bin, &file, &failure);
                install_error = Some(failure);
                break;
            }
            Err(failure) => {
                remember_install_failure(bin, &file, &failure);
                install_error = Some(failure);
                break;
            }
        }
    }

    // A font whose map file is installed but was never switched on: find the map next
    // to the font's metrics and hand it to pdfTeX directly. Quick, so it goes first.
    if !pass.success && engine == Engine::PdfLatex {
        if let Some(font) = missing_font(&pass.stdout) {
            let maps = find_font_metrics(bin, &font, &tool_log).map(|tfm| map_files_for_font(&tfm, &font)).unwrap_or_default();
            if remember_map_files(bin, &maps) {
                write_source(engine)?;
                pass = run_pass(engine)?;
            }
        }
    }

    // Files or fonts that are installed but that TeX can't see yet: rebuild the file
    // database and font maps and try again.
    let invisible = missing_font(&pass.stdout).is_some()
        || (bin.is_miktex && parse_missing_file(&pass.stdout).is_some_and(|f| is_font_file(&f)));
    if !pass.success && invisible && refresh_tex_databases(bin, temp_dir, id) {
        pass = run_pass(engine)?;
    }

    // Stale auxiliary files from an interrupted run can break the next compile.
    // Only then is a clean rebuild worth a second run.
    if !pass.success && failed_in_aux_file(&pass.stdout, id) {
        remove_aux_files(temp_dir, id);
        pass = run_pass(engine)?;
    }

    // With preserved aux files, at most one extra pass is needed for references/outlines.
    if pass.success && check_needs_rerun(&pass.stdout) {
        pass = run_pass(engine)?;
    }

    let mut errors = parse_latex_errors(&pass.stdout);
    let excerpt = build_raw_excerpt(&pass.stdout, Some(&err_log));
    if !pass.success {
        if let Some(explained) = explain_failure_error(&pass.stdout, bin, install_error.as_ref(), &err_log) {
            errors.insert(0, explained);
        }
        if failed_in_aux_file(&pass.stdout, id) {
            for err in errors.iter_mut().filter(|e| e.severity == "error") {
                if err.code.as_deref() == Some("syntax_error") || err.code.is_none() {
                    *err = enrich_parsed_error(err.clone(), true);
                }
            }
        }
        for err in errors.iter_mut().filter(|e| e.severity == "error") {
            if err.raw_excerpt.is_none() {
                err.raw_excerpt = excerpt.clone();
            }
        }
    }

    // A non-zero exit with no LaTeX error is not necessarily a failed build (MiKTeX
    // does this, for instance). Keep a freshly written PDF and say what happened;
    // otherwise explain the failure instead of showing nothing.
    let silent_failure = !pass.success && !errors.iter().any(|e| e.severity == "error");
    let fresh_pdf = silent_failure && pdf_is_fresh(&pdf_file, started);
    if silent_failure {
        let notes = fs::read_to_string(&err_log).ok().and_then(|log| miktex_diagnostics(&log));
        errors.push(LatexError {
            line: None,
            message: silent_failure_message(engine.program(), pass.code, &pass.stdout, notes.as_deref(), fresh_pdf),
            severity: if fresh_pdf { "warning".to_string() } else { "error".to_string() },
            code: Some("silent_failure".to_string()),
            title: Some(if fresh_pdf {
                "Compiler exited with a warning".to_string()
            } else {
                "LaTeX stopped without reporting an error".to_string()
            }),
            suggestions: Some(vec![
                "Expand the compiler log excerpt below to see the final lines from LaTeX and MiKTeX.".to_string(),
                "Click Clean rebuild, or open MiKTeX Console -> Updates if MiKTeX reported a pending update.".to_string(),
                "Or switch to Built-in PDF to export without MiKTeX.".to_string(),
            ]),
            raw_excerpt: excerpt.clone(),
            action: Some("retry_clean".to_string()),
        });
    }
    let has_errors = errors.iter().any(|e| e.severity == "error");

    if !pdf_file.exists() {
        return Ok(CompilationResult {
            success: false,
            pdf_path: None,
            errors: if errors.is_empty() {
                vec![LatexError {
                    line: None,
                    message: "PDF file was not generated".to_string(),
                    severity: "error".to_string(),
                    code: Some("silent_failure".to_string()),
                    title: Some("No PDF file was produced".to_string()),
                    suggestions: Some(vec![
                        "Click Clean rebuild to retry compiling.".to_string(),
                        "Or switch to Built-in PDF to export without LaTeX.".to_string(),
                    ]),
                    raw_excerpt: excerpt,
                    action: Some("retry_clean".to_string()),
                }]
            } else {
                errors
            },
        });
    }

    let success = (pass.success || fresh_pdf) && !has_errors;
    if success {
        LAST_COMPILE_HASH
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(HashMap::new)
            .insert(id.to_string(), content_hash);
    }

    Ok(CompilationResult {
        success,
        pdf_path: Some(pdf_path_string(&pdf_file)?),
        errors,
    })
}

pub fn parse_latex_errors(output: &str) -> Vec<LatexError> {
    let mut errors = Vec::new();
    let output = unwrap_log(output);

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let lower = trimmed.to_lowercase();
        // Ignore known informational lines that contain colons and numbers but are not errors/warnings
        if lower.starts_with("timestamp:")
            || (lower.starts_with("package ") && lower.contains(" info:"))
            || lower.starts_with("latex font info:")
            || (lower.starts_with("file ") && lower.contains(" info:"))
        {
            continue;
        }

        // Parse errors with format: [drive:]/path/file.tex:123: Error message
        let mut matched_file_line_error = false;
        if trimmed.contains(':') {
            let parts: Vec<&str> = trimmed.split(':').collect();
            let (file_candidate, line_candidate, message_candidate) = if parts.len() >= 4
                && parts[0].len() == 1
                && parts[0].chars().next().is_some_and(|c| c.is_ascii_alphabetic())
                && (parts[1].starts_with('\\') || parts[1].starts_with('/'))
            {
                (
                    format!("{}:{}", parts[0], parts[1]),
                    parts[2],
                    parts[3..].join(":"),
                )
            } else if parts.len() >= 3 {
                (
                    parts[0].to_string(),
                    parts[1],
                    parts[2..].join(":"),
                )
            } else {
                (String::new(), "", String::new())
            };

            let trimmed_file = file_candidate.trim();
            let is_aux_file = AUX_EXTENSIONS
                .iter()
                .any(|ext| trimmed_file.ends_with(&format!(".{}", ext)));
            let is_source_file = (trimmed_file.contains('/')
                || trimmed_file.contains('\\')
                || trimmed_file.ends_with(".tex")
                || trimmed_file.ends_with(".sty")
                || trimmed_file.ends_with(".cls")
                || is_aux_file)
                && !trimmed_file.starts_with("Package")
                && !trimmed_file.starts_with("File")
                && !trimmed_file.starts_with("Timestamp")
                && !trimmed_file.starts_with("Document Class");

            if is_source_file {
                if let Ok(line_num) = line_candidate.trim().parse::<u32>() {
                    if line_num > 0 {
                        let message = message_candidate.trim().to_string();
                        if !message.is_empty() {
                            let severity = if message.to_lowercase().contains("warning") {
                                "warning"
                            } else {
                                "error"
                            };

                            let is_dup = errors.iter().any(|e: &LatexError| {
                                (e.line == Some(line_num) && e.message == message)
                                    || (e.line.is_none()
                                        && (e.message == message || message.ends_with(&e.message)))
                            });

                            if !is_dup {
                                if let Some(existing) = errors.iter_mut().find(|e| {
                                    e.line.is_none()
                                        && e.severity == severity
                                        && (e.message == message || message.ends_with(&e.message))
                                }) {
                                    existing.line = Some(line_num);
                                    existing.message = message;
                                    *existing = enrich_parsed_error(existing.clone(), is_aux_file);
                                } else {
                                    errors.push(enrich_parsed_error(
                                        LatexError::simple(
                                            Some(line_num),
                                            message,
                                            severity,
                                        ),
                                        is_aux_file,
                                    ));
                                }
                            }
                            matched_file_line_error = true;
                        }
                    }
                }
            }
        }

        if matched_file_line_error {
            continue;
        }

        // Errors start with "! ", pdfTeX's own with "!pdfTeX error", and a fatal stop prints
        // "==> Fatal error occurred" with no file or line in front of it.
        let error_message = trimmed
            .strip_prefix("! ")
            .map(|rest| rest.trim().to_string())
            .or_else(|| trimmed.starts_with("!pdfTeX error").then(|| trimmed.trim_start_matches('!').to_string()))
            .or_else(|| trimmed.starts_with("==> Fatal error").then(|| trimmed.to_string()));
        if let Some(message) = error_message {
            let already_exists = errors.iter().any(|e| {
                e.severity == "error"
                    && (e.message == message
                        || e.message.ends_with(&message)
                        || message.ends_with(&e.message))
            });

            if !already_exists {
                errors.push(enrich_parsed_error(
                    LatexError::simple(
                        None,
                        message,
                        "error",
                    ),
                    false,
                ));
            }
        } else if lower.contains("warning:") || lower.contains("latex warning") || lower.contains("latex font warning") {
            let mut line_num = None;
            if let Some(pos) = trimmed.rfind("on input line ") {
                let rest = &trimmed[pos + "on input line ".len()..];
                let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                if let Ok(n) = digits.parse::<u32>() {
                    line_num = Some(n);
                }
            } else if let Some(pos) = trimmed.rfind("line ") {
                let rest = &trimmed[pos + "line ".len()..];
                let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                if let Ok(n) = digits.parse::<u32>() {
                    line_num = Some(n);
                }
            }

            let message = trimmed.to_string();
            let already_exists = errors.iter().any(|e| {
                e.severity == "warning"
                    && ((e.line == line_num && e.message == message)
                        || (line_num.is_some() && e.line == line_num && (message.contains(&e.message) || e.message.contains(&message))))
            });

            if !already_exists {
                errors.push(LatexError::simple(
                    line_num,
                    message,
                    "warning",
                ));
            }
        }
    }

    errors
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_latex_errors_windows_path() {
        let sample = r#"
This is pdfTeX, Version 3.141592653-2.6-1.40.24 (MiKTeX 22.10)
entering extended mode
C:\Users\John\AppData\Roaming\vitae\temp\test.tex:14: Undefined control sequence.
l.14 \unknowncommand

C:\Users\John\AppData\Roaming\vitae\temp\test.tex:22: LaTeX Error: Environment align undefined.
"#;
        let errors = parse_latex_errors(sample);
        assert_eq!(errors.len(), 2);
        assert_eq!(errors[0].line, Some(14));
        assert_eq!(errors[0].message, "Undefined control sequence.");
        assert_eq!(errors[0].severity, "error");

        assert_eq!(errors[1].line, Some(22));
        assert_eq!(errors[1].message, "LaTeX Error: Environment align undefined.");
        assert_eq!(errors[1].severity, "error");
    }

    #[test]
    fn test_parse_latex_errors_unix_path() {
        let sample = "./temp/test.tex:42: Missing $ inserted.\n";
        let errors = parse_latex_errors(sample);
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].line, Some(42));
        assert_eq!(errors[0].message, "Missing $ inserted.");
        assert_eq!(errors[0].severity, "error");
    }

    #[test]
    fn test_parse_latex_errors_warnings_and_exclamations() {
        let sample = r#"
LaTeX Warning: Reference `sec:intro' on page 1 undefined on input line 58.
! Emergency stop.
"#;
        let errors = parse_latex_errors(sample);
        assert_eq!(errors.len(), 2);
        assert_eq!(errors[0].line, Some(58));
        assert_eq!(errors[0].severity, "warning");
        assert_eq!(errors[1].line, None);
        assert_eq!(errors[1].message, "Emergency stop.");
        assert_eq!(errors[1].severity, "error");
    }

    #[test]
    fn test_parse_latex_errors_false_positives() {
        let sample = r#"
This is pdfTeX, Version 3.141592653-2.6-1.40.24 (MiKTeX 22.10)
Timestamp: 2026:09:23:14:30
Package hyperref Info: Driver (autodetected): hpdftex.def. on input line 200.
LaTeX Font Info:    Font shape `OT1/cmr/m/n' will be used on input line 5.
File: sample.tex graphic file on input line 12
(c:/miktex/tex/latex/base/article.cls
Document Class: article 2021/10/04 v1.4n Standard LaTeX document class
"#;
        let errors = parse_latex_errors(sample);
        assert_eq!(errors.len(), 0, "Expected 0 errors from log info/timestamp lines, got: {:?}", errors);
    }

    #[test]
    fn test_parse_latex_errors_deduplication() {
        let sample = r#"
C:\Users\John\AppData\Roaming\vitae\temp\test.tex:14: Undefined control sequence.
l.14 \unknowncommand
! Undefined control sequence.
"#;
        let errors = parse_latex_errors(sample);
        assert_eq!(errors.len(), 1, "Expected deduplicated error, got: {:?}", errors);
        assert_eq!(errors[0].line, Some(14));
        assert_eq!(errors[0].message, "Undefined control sequence.");
    }

    #[test]
    fn test_parse_latex_errors_package_warnings() {
        let sample = r#"
Package hyperref Warning: Token not allowed in a PDF string on input line 24.
Package babel Warning: No hyphenation patterns were loaded for the language 'Latin' on input line 102.
"#;
        let errors = parse_latex_errors(sample);
        assert_eq!(errors.len(), 2);
        assert_eq!(errors[0].line, Some(24));
        assert_eq!(errors[0].severity, "warning");
        assert!(errors[0].message.contains("Token not allowed"));
        assert_eq!(errors[1].line, Some(102));
        assert_eq!(errors[1].severity, "warning");
    }

    #[test]
    fn test_check_needs_rerun() {
        assert!(check_needs_rerun("LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right."));
        assert!(check_needs_rerun("Package rerunfilecheck Warning: File `test.out' has changed. Rerun to get outlines right."));
        assert!(check_needs_rerun("Package natbib Warning: Citation(s) may have changed. Rerun to get citations correct."));
        assert!(check_needs_rerun("Package biblatex Warning: Please rerun LaTeX."));
        assert!(check_needs_rerun("Table widths have changed. Rerun LaTeX."));
        assert!(check_needs_rerun("Package rerunfilecheck Warning: Check checksum! Rerun to get correct checksum!"));
        assert!(!check_needs_rerun("Output written on test.pdf (1 page, 26032 bytes)."));
    }

    #[test]
    fn test_failed_in_aux_file() {
        let id = "a1a2a3a4-b1b2-c1c2-d1d2-d3d4d5d6d7d8";
        assert!(failed_in_aux_file(&format!("./{}.aux:3: Missing \\endcsname inserted.", id), id));
        assert!(failed_in_aux_file(&format!("./{}.out:1: Undefined control sequence.", id), id));
        assert!(!failed_in_aux_file(&format!("./{}.tex:14: Undefined control sequence.", id), id));
    }

    #[test]
    fn test_sandboxed_command_flags() {
        let texlive = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: false };
        let cmd = sandboxed_command(&texlive, Engine::PdfLatex, Path::new("/tmp/work"), "doc.tex");
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(args.contains(&"-no-shell-escape".to_string()));
        assert_eq!(args.last().unwrap(), "doc.tex", "main file must be passed relative to the work dir");
        assert_eq!(cmd.get_current_dir(), Some(Path::new("/tmp/work")));
        let envs: HashMap<_, _> = cmd
            .get_envs()
            .map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_string_lossy().into_owned())))
            .collect();
        assert_eq!(envs.get("openin_any"), Some(&Some("p".to_string())));
        assert_eq!(envs.get("openout_any"), Some(&Some("p".to_string())));

        let miktex = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: true };
        let cmd = sandboxed_command(&miktex, Engine::PdfLatex, Path::new("/tmp/work"), "doc.tex");
        assert!(cmd.get_args().any(|a| a == "-disable-write18"));
        assert!(cmd.get_args().any(|a| a == "--enable-installer"), "MiKTeX should install missing packages itself");
        let texlive_cmd = sandboxed_command(&texlive, Engine::PdfLatex, Path::new("/tmp/work"), "doc.tex");
        assert!(!texlive_cmd.get_args().any(|a| a == "--enable-installer"));
    }

    #[test]
    fn test_parse_missing_file() {
        let plain = "! LaTeX Error: File `sourcesanspro.sty' not found.\n\nType X to quit";
        assert_eq!(parse_missing_file(plain).as_deref(), Some("sourcesanspro.sty"));
        let prefixed = "./abc.tex:44: LaTeX Error: File `marvosym.sty' not found.";
        assert_eq!(parse_missing_file(prefixed).as_deref(), Some("marvosym.sty"));
        assert_eq!(parse_missing_file("! LaTeX Error: File `foo.cls' not found.").as_deref(), Some("foo.cls"));
        // Only plain TeX support files are ever passed on to tlmgr.
        assert_eq!(parse_missing_file("! LaTeX Error: File `../../etc/x.sty' not found."), None);
        assert_eq!(parse_missing_file("! LaTeX Error: File `-evil.sty' not found."), None);
        assert_eq!(parse_missing_file("! LaTeX Error: File `photo.png' not found."), None);
        assert_eq!(parse_missing_file("! Undefined control sequence."), None);
    }

    #[test]
    fn test_parse_tlmgr_search() {
        let out = "tlmgr: package repository https://mirror.example/tlnet (verified)\nsourcesanspro:\n\ttexmf-dist/tex/latex/sourcesanspro/sourcesanspro.sty\nsourcesanspro.doc:\n\ttexmf-dist/doc/fonts/sourcesanspro/sourcesanspro.pdf\n";
        assert_eq!(parse_tlmgr_search(out, "sourcesanspro.sty").as_deref(), Some("sourcesanspro"));
        assert_eq!(parse_tlmgr_search(out, "other.sty"), None);
        assert_eq!(parse_tlmgr_search("", "x.sty"), None);
        let hostile = "--repository=evil:\n\ttexmf-dist/tex/x.sty\n";
        assert_eq!(parse_tlmgr_search(hostile, "x.sty"), None);
    }

    #[test]
    fn test_tlmgr_path_sits_next_to_pdflatex() {
        let name = if cfg!(windows) { "tlmgr.bat" } else { "tlmgr" };
        let bare = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: false };
        assert_eq!(tlmgr_path(&bare), PathBuf::from(name));
        let full = LatexBinary { path: PathBuf::from("/usr/local/texlive/bin/pdflatex"), is_miktex: false };
        assert_eq!(tlmgr_path(&full), PathBuf::from("/usr/local/texlive/bin").join(name));
    }

    #[test]
    fn test_silent_failure_message() {
        let out = "line one\n\n(some.sty)\nlast line\n";
        let kept = silent_failure_message("pdflatex", Some(1), out, None, true);
        assert!(kept.contains("code 1") && kept.contains("the PDF is shown"));
        assert!(!kept.contains("Last output"));
        let lost = silent_failure_message("xelatex", None, out, Some("major issue: x"), false);
        assert!(lost.starts_with("xelatex exited") && lost.contains("unknown code") && lost.contains("produced no PDF"));
        assert!(lost.contains("MiKTeX said: major issue: x"));
        assert!(lost.contains("line one | (some.sty) | last line"));
    }

    /// A stand-in pdflatex: prints a warning, optionally writes the PDF, and exits with 1.
    #[cfg(unix)]
    fn fake_pdflatex(dir: &Path, writes_pdf: bool) -> LatexBinary {
        use std::os::unix::fs::PermissionsExt;
        let script = dir.join("fake-pdflatex");
        let write = if writes_pdf { "echo pdf > \"${last%.tex}.pdf\"" } else { "true" };
        fs::write(
            &script,
            format!(
                "#!/bin/sh\nfor last; do :; done\n{}\necho 'Package fancyhdr Warning: footskip is too small (0.0pt):'\nexit 1\n",
                write
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        LatexBinary { path: script, is_miktex: false }
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_keeps_a_fresh_pdf_when_exit_code_is_nonzero_without_errors() {
        let dir = std::env::temp_dir().join(format!("vitae-silent-ok-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bin = fake_pdflatex(&dir, true);
        let result = compile(&bin, &dir, "silent-ok", "x", Duration::from_secs(10)).unwrap();
        assert!(result.success, "a fresh PDF with no LaTeX errors counts as a build");
        assert!(result.pdf_path.is_some());
        assert!(result.errors.iter().all(|e| e.severity == "warning"));
        assert!(result.errors.iter().any(|e| e.message.contains("exited with code 1") && e.message.contains("PDF is shown")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_explains_a_silent_failure_with_no_pdf() {
        let dir = std::env::temp_dir().join(format!("vitae-silent-fail-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bin = fake_pdflatex(&dir, false);
        let result = compile(&bin, &dir, "silent-fail", "x", Duration::from_secs(10)).unwrap();
        assert!(!result.success);
        let message = &result.errors.iter().find(|e| e.severity == "error").expect("an error entry").message;
        assert!(message.contains("exited with code 1") && message.contains("produced no PDF"));
        assert!(message.contains("footskip"), "the log tail is included: {}", message);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_pdf_is_fresh() {
        let dir = std::env::temp_dir().join(format!("vitae-fresh-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let pdf = dir.join("a.pdf");
        assert!(!pdf_is_fresh(&pdf, SystemTime::now()), "a missing file is never fresh");
        fs::write(&pdf, b"x").unwrap();
        assert!(pdf_is_fresh(&pdf, SystemTime::now()));
        let later = SystemTime::now() + Duration::from_secs(3600);
        assert!(!pdf_is_fresh(&pdf, later), "a PDF from before the compile started is stale");
        let _ = fs::remove_dir_all(&dir);
    }

    const FONT_FAILURE: &str = "\
) | (see the transcript file for additional information)\r
!pdfTeX error: pdflatex (file SourceSans3-Regular-tlf-ts1--base): Font SourceSa\r
ns3-Regular-tlf-ts1--base at 600 not found\r
 ==> Fatal error occurred, no output PDF file produced!\r
";

    #[test]
    fn test_unwrap_log_joins_only_lines_broken_at_79_columns() {
        let wrapped = format!("{}\nrest of line\nnext", "a".repeat(79));
        assert_eq!(unwrap_log(&wrapped), format!("{}rest of line\nnext\n", "a".repeat(79)));
        assert_eq!(unwrap_log("short\nlines\n"), "short\nlines\n");
        assert_eq!(unwrap_log(&"a".repeat(79)), format!("{}\n", "a".repeat(79)), "nothing follows, so nothing to join");
    }

    #[test]
    fn test_missing_font_is_found_even_when_the_log_wraps() {
        assert_eq!(missing_font(FONT_FAILURE).as_deref(), Some("SourceSans3-Regular-tlf-ts1--base"));
        assert_eq!(missing_font("! Undefined control sequence."), None);
        assert_eq!(missing_font("!pdfTeX error: pdflatex (file x): something else"), None);
    }

    #[test]
    fn test_pdftex_errors_and_fatal_stops_are_reported_as_errors() {
        let errors = parse_latex_errors(FONT_FAILURE);
        let messages: Vec<_> = errors.iter().filter(|e| e.severity == "error").map(|e| e.message.as_str()).collect();
        assert!(messages.iter().any(|m| m.starts_with("pdfTeX error: pdflatex (file SourceSans3-Regular-tlf-ts1--base)")
            && m.ends_with("at 600 not found")), "{:?}", messages);
        assert!(messages.iter().any(|m| m.starts_with("==> Fatal error occurred")), "{:?}", messages);
        assert_eq!(errors.len(), 2);
    }

    #[test]
    fn test_missing_font_message_says_what_to_do() {
        let miktex = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: true };
        let msg = missing_font_message("SourceSans3-Regular", &miktex);
        assert!(msg.contains("SourceSans3-Regular") && msg.contains("Refresh font map files"));
        let texlive = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: false };
        assert!(missing_font_message("x", &texlive).contains("updmap-user"));
    }

    /// A MiKTeX stand-in whose pdflatex fails with a missing-font error until
    /// `initexmf` has run, as happens after a font package is installed.
    #[cfg(unix)]
    fn fake_miktex_with_stale_font_maps(dir: &Path, initexmf_fixes_it: bool) -> LatexBinary {
        use std::os::unix::fs::PermissionsExt;
        let marker = dir.join("maps-rebuilt");
        let write = |name: &str, body: String| {
            let path = dir.join(name);
            fs::write(&path, body).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let pdflatex = write(
            "pdflatex",
            format!(
                "#!/bin/sh\nfor last; do :; done\nif [ -e '{m}' ]; then echo pdf > \"${{last%.tex}}.pdf\"; exit 0; fi\necho '!pdfTeX error: pdflatex (file Demo-Font): Font Demo-Font at 600 not found'\necho ' ==> Fatal error occurred, no output PDF file produced!'\nexit 1\n",
                m = marker.display()
            ),
        );
        let touch = if initexmf_fixes_it { format!("touch '{}'", marker.display()) } else { "true".to_string() };
        write("initexmf", format!("#!/bin/sh\n{}\nexit 0\n", touch));
        LatexBinary { path: pdflatex, is_miktex: true }
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_rebuilds_font_maps_and_retries_when_a_font_is_missing() {
        let dir = std::env::temp_dir().join(format!("vitae-fonts-ok-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bin = fake_miktex_with_stale_font_maps(&dir, true);
        let result = compile(&bin, &dir, "fonts-ok", "x", Duration::from_secs(10)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        assert!(result.pdf_path.is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_explains_a_font_that_stays_missing() {
        let dir = std::env::temp_dir().join(format!("vitae-fonts-bad-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bin = fake_miktex_with_stale_font_maps(&dir, false);
        let result = compile(&bin, &dir, "fonts-bad", "x", Duration::from_secs(10)).unwrap();
        assert!(!result.success);
        let first = &result.errors[0];
        assert_eq!(first.severity, "error");
        assert!(first.message.contains("Demo-Font") && first.message.contains("Refresh font map files"), "{}", first.message);
        let _ = fs::remove_dir_all(&dir);
    }

    // --- Engines -----------------------------------------------------------

    #[test]
    fn test_required_engine() {
        let doc = |preamble: &str| format!("\\documentclass{{article}}\n{}\n\\begin{{document}}x\\end{{document}}", preamble);
        assert_eq!(required_engine(&doc("")), Engine::PdfLatex);
        // fontspec starts on pdfLaTeX: multi-engine templates load it only inside an
        // engine check, and the compile switches when the log says it's needed.
        assert_eq!(required_engine(&doc("\\usepackage{fontspec}")), Engine::PdfLatex);
        assert_eq!(required_engine(&doc("\\ifdefined\\directlua\\else\\fi")), Engine::PdfLatex, "an engine check isn't a requirement");
        assert_eq!(required_engine(&doc("\\usepackage{luacode}")), Engine::LuaLatex);
        assert_eq!(required_engine(&doc("\\usepackage{xcolor, luacode}")), Engine::LuaLatex);
        assert_eq!(required_engine(&doc("% \\usepackage{luacode}")), Engine::PdfLatex, "commented out");
        assert_eq!(required_engine(&doc("\\usepackage{luacodex}")), Engine::PdfLatex, "whole names only");
        assert_eq!(required_engine(&format!("% !TEX program = xelatex\n{}", doc(""))), Engine::XeLatex);
        assert_eq!(required_engine(&format!("%!TEX TS-program = LuaLaTeX\n{}", doc(""))), Engine::LuaLatex);
        assert_eq!(required_engine(&format!("% !TEX program = pdflatex\n{}", doc("\\usepackage{fontspec}"))), Engine::PdfLatex, "an explicit choice wins");
        for template in ["modern.tex", "classic.tex", "minimal.tex"] {
            let source = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("templates").join(template)).unwrap();
            assert_eq!(required_engine(&source), Engine::PdfLatex, "{}", template);
        }
    }

    #[test]
    fn test_needs_unicode_engine_reads_fontspecs_wrapped_message() {
        let log = "! Fatal Package fontspec Error: The fontspec package requires either XeTeX or\n(fontspec)                      LuaTeX.\n(fontspec)                      \n(fontspec)                      You must change your typesetting engine to,\n";
        assert!(needs_unicode_engine(log));
        assert!(needs_unicode_engine("! Package unicode-math Error: Cannot be run with pdfLaTeX!\n(unicode-math) Use XeLaTeX or LuaLaTeX instead.\nThis package requires XeTeX or LuaTeX"));
        assert!(!needs_unicode_engine("! Undefined control sequence."));
    }

    // --- What's missing ------------------------------------------------------

    #[test]
    fn test_parse_missing_file_recognises_fonts_babel_and_inputs() {
        let tfm = "! Font \\T1/SourceSansPro-TLF/m/n/10=SourceSansPro-Regular-tlf-t1 at 10.0pt not loadable: Metric (TFM) file not found.";
        assert_eq!(parse_missing_file(tfm).as_deref(), Some("SourceSansPro-Regular-tlf-t1.tfm"));
        let pfb = "!pdfTeX error: pdflatex (file ./SourceSans3-Regular.pfb): cannot open Type 1 font file for reading";
        assert_eq!(parse_missing_file(pfb).as_deref(), Some("SourceSans3-Regular.pfb"));
        let windows_pfb = "!pdfTeX error: pdflatex.exe (file C:\\Users\\Me\\fonts\\x.pfb): cannot open Type 1 font file for reading";
        assert_eq!(parse_missing_file(windows_pfb).as_deref(), Some("x.pfb"));
        let enc = "!pdfTeX error: pdflatex (file ./ts1.enc): cannot open encoding file for reading";
        assert_eq!(parse_missing_file(enc).as_deref(), Some("ts1.enc"));
        let babel = "! Package babel Error: Unknown option `english'. Either you misspelled it\n(babel)                or the language definition file english.ldf\n(babel)                was not found.";
        assert_eq!(parse_missing_file(babel).as_deref(), Some("english.ldf"));
        assert_eq!(parse_missing_file("! LaTeX Error: File `glyphtounicode.tex' not found.").as_deref(), Some("glyphtounicode.tex"));
        assert_eq!(parse_missing_file("! LaTeX Error: File `photo.png' not found."), None);
        assert_eq!(parse_missing_file("! LaTeX Error: File `sections/work.tex' not found."), None);
    }

    #[test]
    fn test_parse_missing_resource_and_system_font() {
        assert_eq!(parse_missing_resource("! LaTeX Error: File `photo.png' not found.").as_deref(), Some("photo.png"));
        assert_eq!(parse_missing_resource("! LaTeX Error: File `sections/work.tex' not found.").as_deref(), Some("sections/work.tex"));
        assert_eq!(parse_missing_resource("! LaTeX Error: File `titlesec.sty' not found."), None, "installable, not a resource");
        let font = "! Package fontspec Error: The font \"Roboto\" cannot be found.\n(fontspec)                For immediate help type H <return>.";
        assert_eq!(parse_missing_system_font(font).as_deref(), Some("Roboto"));
        assert_eq!(parse_missing_system_font("! Undefined control sequence."), None);
        assert!(missing_system_font_message("Roboto").contains("\"Roboto\""));
        assert!(missing_resource_message("photo.png").contains("single file"));
    }

    #[test]
    fn test_miktex_package_for() {
        assert_eq!(miktex_package_for("tabularx.sty").as_deref(), Some("tools"));
        assert_eq!(miktex_package_for("graphicx.sty").as_deref(), Some("graphics"));
        assert_eq!(miktex_package_for("amssymb.sty").as_deref(), Some("amsfonts"));
        assert_eq!(miktex_package_for("fullpage.sty").as_deref(), Some("preprint"));
        assert_eq!(miktex_package_for("english.ldf").as_deref(), Some("babel-english"));
        assert_eq!(miktex_package_for("sourcesanspro.sty").as_deref(), Some("sourcesanspro"));
        assert_eq!(miktex_package_for("noextension"), None);
    }

    #[test]
    fn test_tlmgr_problem_explains_common_dead_ends() {
        let debian = "(running on Debian, switching to user mode!)\n(see /usr/share/doc/texlive-base/README.tlmgr-on-Debian.md)\ntlmgr: user mode not initialized, please read the documentation!";
        assert!(tlmgr_problem(debian).unwrap().contains("package manager"));
        let old = "tlmgr: Local TeX Live (2023) is older than remote repository (2025).\nCross release updates are only supported with\n  update-tlmgr-latest(.sh/.exe) --update";
        assert!(tlmgr_problem(old).unwrap().contains("older than the online package repository"));
        let selfupdate = "tlmgr itself needs to be updated.\nPlease do this via either\n  tlmgr update --self";
        assert!(tlmgr_problem(selfupdate).unwrap().contains("tlmgr update --self"));
        assert_eq!(tlmgr_problem("tlmgr: package repository https://mirror (verified)"), None);
    }

    // --- End to end with stand-in tools ---------------------------------------

    #[cfg(unix)]
    fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        fs::write(&path, format!("#!/bin/sh\n{}\n", body)).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[cfg(unix)]
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vitae-e2e-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Writes the PDF named after the last argument (the .tex file) and succeeds.
    #[cfg(unix)]
    const WRITE_PDF: &str = "for last; do :; done\necho pdf > \"${last%.tex}.pdf\"\nexit 0";

    #[cfg(unix)]
    #[test]
    fn test_compile_switches_to_xelatex_when_a_class_needs_it() {
        let dir = scratch("xelatex-switch");
        let pdflatex = script(&dir, "pdflatex", &format!(
            "touch '{}'\necho '! Fatal Package fontspec Error: The fontspec package requires either XeTeX or'\necho '(fontspec)                      LuaTeX.'\nexit 1",
            dir.join("pdflatex-ran").display()
        ));
        script(&dir, "xelatex", WRITE_PDF);
        let bin = LatexBinary { path: pdflatex, is_miktex: false };
        let result = compile(&bin, &dir, "switch", "\\documentclass{awesome-cv}", Duration::from_secs(10)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        assert!(dir.join("pdflatex-ran").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_uses_xelatex_directly_when_the_document_says_so() {
        let dir = scratch("xelatex-direct");
        let pdflatex = script(&dir, "pdflatex", &format!("touch '{}'\nexit 1", dir.join("pdflatex-ran").display()));
        script(&dir, "xelatex", WRITE_PDF);
        let bin = LatexBinary { path: pdflatex, is_miktex: false };
        let result = compile(&bin, &dir, "direct", "% !TEX program = xelatex\n\\usepackage{fontspec}", Duration::from_secs(10)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        assert!(!dir.join("pdflatex-ran").exists(), "pdflatex is never tried");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_explains_when_xelatex_is_not_installed() {
        let dir = scratch("xelatex-missing");
        let pdflatex = script(&dir, "pdflatex", "echo '! Fatal Package fontspec Error: The fontspec package requires either XeTeX or'\necho '(fontspec)                      LuaTeX.'\nexit 1");
        let bin = LatexBinary { path: pdflatex, is_miktex: false };
        let err = compile(&bin, &dir, "nox", "\\usepackage{fontspec}", Duration::from_secs(10)).unwrap_err();
        assert!(err.contains("needs XeLaTeX") && err.contains("tlmgr install xetex"), "{}", err);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_refuses_lualatex_without_running_anything() {
        let dir = scratch("lualatex");
        let bin = LatexBinary { path: dir.join("does-not-exist"), is_miktex: false };
        let result = compile(&bin, &dir, "lua", "\\usepackage{luacode}\\begin{luacode}io.open('/etc/passwd')\\end{luacode}", Duration::from_secs(10)).unwrap();
        assert!(!result.success);
        assert_eq!(result.errors[0].message, LUALATEX_MESSAGE);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_installs_a_missing_font_through_tlmgr() {
        let dir = scratch("tfm");
        let installed = dir.join("installed");
        let pdflatex = script(&dir, "pdflatex", &format!(
            "if [ -e '{i}' ]; then {ok}; fi\necho '! Font \\T1/x/m/n/10=demofont-t1 at 10.0pt not loadable: Metric (TFM) file not found.'\nexit 1",
            i = installed.display(), ok = WRITE_PDF.replace('\n', "; ")
        ));
        script(&dir, "tlmgr", &format!(
            "case \"$1\" in\n  search) printf 'demofont:\\n\\ttexmf-dist/fonts/tfm/public/demofont/demofont-t1.tfm\\n' ;;\n  install) touch '{}' ;;\nesac\nexit 0",
            installed.display()
        ));
        let bin = LatexBinary { path: pdflatex, is_miktex: false };
        let result = compile(&bin, &dir, "tfm", "x", Duration::from_secs(10)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_explains_a_custom_class_and_does_not_retry_it_on_every_compile() {
        let dir = scratch("custom-class");
        let calls = dir.join("tlmgr-calls");
        let pdflatex = script(&dir, "pdflatex", "echo \"! LaTeX Error: File \\`awesome-cv.cls' not found.\"\nexit 1");
        script(&dir, "tlmgr", &format!("echo call >> '{}'\necho 'tlmgr: package repository https://mirror (verified)'\nexit 0", calls.display()));
        let bin = LatexBinary { path: pdflatex, is_miktex: false };

        let first = compile(&bin, &dir, "custom", "\\documentclass{awesome-cv}", Duration::from_secs(10)).unwrap();
        assert!(!first.success);
        assert!(first.errors[0].message.contains("isn't a published LaTeX package"), "{}", first.errors[0].message);
        let calls_after_first = fs::read_to_string(&calls).unwrap().lines().count();
        assert_eq!(calls_after_first, 1, "one search");

        let second = compile(&bin, &dir, "custom", "\\documentclass{awesome-cv} ", Duration::from_secs(10)).unwrap();
        assert!(second.errors[0].message.contains("isn't a published LaTeX package"));
        assert_eq!(fs::read_to_string(&calls).unwrap().lines().count(), calls_after_first, "the failure is remembered");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A class that first needs a package installed and only then turns out to need
    /// XeLaTeX: both fixes happen in one compile, whatever order they show up in.
    #[cfg(unix)]
    #[test]
    fn test_compile_installs_then_switches_engine() {
        let dir = scratch("install-then-switch");
        let installed = dir.join("installed");
        let pdflatex = script(&dir, "pdflatex", &format!(
            "if [ -e '{i}' ]; then echo '! Fatal Package fontspec Error: The fontspec package requires either XeTeX or'; echo '(fontspec)  LuaTeX.'; exit 1; fi\necho \"! LaTeX Error: File \\`moresize.sty' not found.\"\nexit 1",
            i = installed.display()
        ));
        script(&dir, "xelatex", WRITE_PDF);
        script(&dir, "tlmgr", &format!(
            "case \"$1\" in\n  search) printf 'moresize:\\n\\ttexmf-dist/tex/latex/moresize/moresize.sty\\n' ;;\n  install) touch '{}' ;;\nesac\nexit 0",
            installed.display()
        ));
        let bin = LatexBinary { path: pdflatex, is_miktex: false };
        let result = compile(&bin, &dir, "both", "\\documentclass{fancycv}", Duration::from_secs(10)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_font_file_messages_dont_invent_package_names() {
        let texlive = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: false };
        let msg = missing_file_message("demofont-t1.tfm", &texlive, None);
        assert!(!msg.contains("tlmgr install demofont"), "{}", msg);
        let miktex = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: true };
        let explained = explain_failure("! Font \\T1/x/m/n/10=demofont-t1 at 10.0pt not loadable: Metric (TFM) file not found.", &miktex, None, Path::new("/nonexistent"));
        assert!(explained.unwrap().contains("can't find the font `demofont-t1.tfm`"));
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_explains_a_missing_image() {
        let dir = scratch("image");
        let pdflatex = script(&dir, "pdflatex", "echo \"! LaTeX Error: File \\`photo.png' not found.\"\nexit 1");
        let bin = LatexBinary { path: pdflatex, is_miktex: false };
        let result = compile(&bin, &dir, "image", "\\includegraphics{photo.png}", Duration::from_secs(10)).unwrap();
        assert!(result.errors[0].message.contains("`photo.png`") && result.errors[0].message.contains("single file"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_gives_a_slow_first_miktex_run_one_more_try() {
        let dir = scratch("miktex-slow");
        let marker = dir.join("downloaded");
        let pdflatex = script(&dir, "pdflatex", &format!(
            "if [ -e '{m}' ]; then {ok}; fi\ntouch '{m}'\nsleep 5\nexit 0",
            m = marker.display(), ok = WRITE_PDF.replace('\n', "; ")
        ));
        let bin = LatexBinary { path: pdflatex, is_miktex: true };
        let result = compile(&bin, &dir, "slow", "x", Duration::from_secs(1)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_compile_still_times_out_when_a_run_keeps_hanging() {
        let dir = scratch("miktex-hang");
        let pdflatex = script(&dir, "pdflatex", "sleep 5\nexit 0");
        let bin = LatexBinary { path: pdflatex, is_miktex: true };
        let err = compile(&bin, &dir, "hang", "x", Duration::from_secs(1)).unwrap_err();
        assert!(err.contains("timed out"), "{}", err);
        let _ = fs::remove_dir_all(&dir);
    }

    // --- Unregistered font maps ------------------------------------------------

    /// A TDS tree like the one MiKTeX or TeX Live installs, with the font's map under a
    /// name that doesn't match the package or the font (as sourcesans does).
    fn font_tree(dir: &Path) -> PathBuf {
        let tfm = dir.join("tree/fonts/tfm/adobe/demosans/Demo-Regular-tlf-ts1--base.tfm");
        fs::create_dir_all(tfm.parent().unwrap()).unwrap();
        fs::write(&tfm, "tfm").unwrap();
        let maps = dir.join("tree/fonts/map/dvips/demosans");
        fs::create_dir_all(&maps).unwrap();
        fs::write(maps.join("DemoSansThree.map"), "% comment Demo-Regular-tlf-ts1--base\nDemo-Regular-tlf-ts1--base Demo-Regular \"Enc ReEncodeFont\" <demo.enc <Demo-Regular.pfb\n").unwrap();
        fs::write(maps.join("Other.map"), "Demo-Regular-tlf-ts1--basement X <x.pfb\n").unwrap();
        tfm
    }

    #[test]
    fn test_map_files_for_font_finds_the_map_by_content_not_name() {
        let dir = std::env::temp_dir().join(format!("vitae-maps-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let tfm = font_tree(&dir);
        assert_eq!(map_files_for_font(&tfm, "Demo-Regular-tlf-ts1--base"), vec!["DemoSansThree.map"]);
        assert!(map_files_for_font(&tfm, "Unknown-Font").is_empty());
        assert!(map_files_for_font(Path::new("/no/tree/here.tfm"), "x").is_empty());

        // The map lives under a differently named folder: the whole map tree is searched.
        let moved = dir.join("tree/fonts/map/dvips/elsewhere");
        fs::create_dir_all(&moved).unwrap();
        fs::rename(dir.join("tree/fonts/map/dvips/demosans/DemoSansThree.map"), moved.join("DemoSansThree.map")).unwrap();
        assert_eq!(map_files_for_font(&tfm, "Demo-Regular-tlf-ts1--base"), vec!["DemoSansThree.map"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_with_map_files_keeps_line_numbers() {
        let content = "\\documentclass{article}\n\\begin{document}\nx\n\\end{document}\n";
        let maps: BTreeSet<String> = ["B.map".to_string(), "A.map".to_string()].into_iter().collect();
        let out = with_map_files(content, &maps);
        assert!(out.starts_with("\\pdfmapfile{+A.map}\\pdfmapfile{+B.map}\\documentclass"));
        assert_eq!(out.lines().count(), content.lines().count());
        assert_eq!(with_map_files(content, &BTreeSet::new()), content);
    }

    /// The real case: MiKTeX installed sourcesans but never enabled SourceSansThree.map.
    #[cfg(unix)]
    #[test]
    fn test_compile_loads_a_map_file_the_installation_never_enabled() {
        let dir = scratch("unregistered-map");
        let tfm = font_tree(&dir);
        let calls = dir.join("pdflatex-calls");
        let pdflatex = script(&dir, "pdflatex", &format!(
            "echo call >> '{c}'\nfor last; do :; done\nif grep -q 'pdfmapfile{{+DemoSansThree.map}}' \"$last\"; then echo pdf > \"${{last%.tex}}.pdf\"; exit 0; fi\necho '!pdfTeX error: pdflatex (file Demo-Regular-tlf-ts1--base): Font Demo-Regular-tlf-ts1--base at 600 not found'\necho ' ==> Fatal error occurred, no output PDF file produced!'\nexit 1",
            c = calls.display()
        ));
        script(&dir, "kpsewhich", &format!("[ \"$1\" = 'Demo-Regular-tlf-ts1--base.tfm' ] && echo '{}' && exit 0\nexit 1", tfm.display()));
        let bin = LatexBinary { path: pdflatex, is_miktex: true };

        let result = compile(&bin, &dir, "maps", "\\documentclass{article}\n\\usepackage{demosans}", Duration::from_secs(10)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        assert_eq!(fs::read_to_string(&calls).unwrap().lines().count(), 2, "failed once, then built with the map");

        // The next compile uses the map from the start.
        let again = compile(&bin, &dir, "maps", "\\documentclass{article}\n\\usepackage{demosans}\n% edited", Duration::from_secs(10)).unwrap();
        assert!(again.success);
        assert_eq!(fs::read_to_string(&calls).unwrap().lines().count(), 3);
        // The user's own source isn't changed: only the file handed to pdfTeX is.
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_map_files_are_not_given_to_xelatex() {
        let dir = scratch("maps-xelatex");
        let bin = LatexBinary { path: dir.join("pdflatex"), is_miktex: false };
        remember_map_files(&bin, &["Some.map".to_string()]);
        script(&dir, "pdflatex", "exit 1");
        script(&dir, "xelatex", &format!("for last; do :; done\ngrep -q pdfmapfile \"$last\" && exit 1\n{}", WRITE_PDF));
        let result = compile(&bin, &dir, "xe", "% !TEX program = xelatex\n\\documentclass{article}", Duration::from_secs(10)).unwrap();
        assert!(result.success, "{:?}", result.errors);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_mpm_args() {
        let install = mpm_install_args("sourcesanspro");
        assert_eq!(install[0], "--install=sourcesanspro");
        assert!(install[1].starts_with("--repository=https://"));
        assert_eq!(mpm_update_db_args()[0], "--update-db");
    }

    #[test]
    fn test_miktex_diagnostics_picks_out_the_reason() {
        let stderr = "\nmiktex-pdftex: major issue: So far, you have not checked for updates as a MiKTeX user.\nmiktex-pdftex: major issue: So far, you have not checked for updates as a MiKTeX user.\nsome unrelated line\nmiktex-pdftex: the installer failed: repository not reachable\n";
        let found = miktex_diagnostics(stderr).unwrap();
        assert!(found.contains("have not checked for updates"));
        assert!(found.contains("repository not reachable"));
        assert_eq!(found.matches("have not checked for updates").count(), 1, "duplicates are dropped");
        assert!(!found.contains("unrelated"));
        assert_eq!(miktex_diagnostics("nothing useful here\n"), None);
        assert_eq!(miktex_diagnostics(""), None);
    }

    #[test]
    fn test_miktex_message_includes_what_miktex_said_and_the_one_time_fix() {
        let miktex = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: true };
        let said = InstallFailure::Other("major issue: not checked for updates".into());
        let msg = missing_file_message("sourcesanspro.sty", &miktex, Some(&said));
        assert!(msg.contains("MiKTeX said: major issue: not checked for updates"));
        assert!(msg.contains("Check for updates"));
        assert!(msg.contains("came with the template"), "MiKTeX can't tell a custom file from a missing package");
        assert!(!missing_file_message("x.sty", &miktex, None).contains("MiKTeX said"));
        assert!(missing_file_message("tabularx.sty", &miktex, None).contains("install `tools`"));
    }

    #[test]
    fn test_tool_path_sits_next_to_pdflatex() {
        let bin = LatexBinary { path: PathBuf::from("/opt/miktex/bin/pdflatex"), is_miktex: true };
        let mpm = tool_path(&bin, "mpm");
        assert_eq!(mpm.parent(), Some(Path::new("/opt/miktex/bin")));
        assert!(mpm.file_name().unwrap().to_string_lossy().starts_with("mpm"));
    }

    #[test]
    fn test_missing_package_message_gives_a_next_step() {
        let texlive = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: false };
        let failed = InstallFailure::Other("tlmgr couldn't install `sourcesanspro`".into());
        let msg = missing_file_message("sourcesanspro.sty", &texlive, Some(&failed));
        assert!(msg.contains("tlmgr install sourcesanspro"));
        assert!(msg.contains("(tlmgr couldn't install `sourcesanspro`)"));
        let miktex = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: true };
        assert!(missing_file_message("sourcesanspro.sty", &miktex, None).contains("MiKTeX Console"));
        // A class that isn't in any repository came with the template.
        let custom = missing_file_message("awesome-cv.cls", &texlive, Some(&InstallFailure::NotPublished));
        assert!(custom.contains("isn't a published LaTeX package") && !custom.contains("tlmgr install"));
        // When tlmgr can't be used at all, the message doesn't suggest it.
        let blocked = InstallFailure::Blocked("your TeX Live comes from your Linux distribution".into());
        let msg = missing_file_message("sourcesanspro.sty", &texlive, Some(&blocked));
        assert!(msg.ends_with("automatically: your TeX Live comes from your Linux distribution."), "{}", msg);
        assert!(!msg.contains("tlmgr install"));
    }

    #[cfg(unix)]
    #[test]
    fn test_run_with_timeout_kills_runaway_process() {
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg("sleep 30").stdout(Stdio::piped());
        let start = Instant::now();
        let result = run_with_timeout(cmd, Duration::from_millis(300));
        assert_eq!(result.unwrap_err(), RunError::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn test_run_with_timeout_captures_large_output() {
        // More than a pipe buffer's worth of output must not deadlock.
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg("yes x | head -c 200000").stdout(Stdio::piped());
        let out = run_with_timeout(cmd, Duration::from_secs(10)).unwrap();
        assert!(out.success);
        assert_eq!(out.stdout.len(), 200000);
    }

    /// End-to-end checks against a real pdflatex; skipped when none is installed.
    fn real_pdflatex() -> Option<LatexBinary> {
        detect_pdflatex(false)
    }

    fn temp_work_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vitae_latex_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_compile_cannot_read_files_outside_work_dir() {
        let Some(bin) = real_pdflatex() else { return };
        if bin.is_miktex {
            return; // MiKTeX doesn't honour openin_any
        }
        let dir = temp_work_dir();
        let secret = std::env::temp_dir().join(format!("vitae_secret_{}.txt", uuid::Uuid::new_v4()));
        fs::write(&secret, "TOP-SECRET-VALUE").unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let doc = format!(
            "\\documentclass{{article}}\\begin{{document}}\\newread\\f\\openin\\f={}\\read\\f to\\x Leaked: \\x\\end{{document}}",
            secret.display()
        );
        let _ = compile(&bin, &dir, &id, &doc, COMPILE_TIMEOUT).unwrap();
        let pdf = fs::read(dir.join(format!("{}.pdf", id))).unwrap_or_default();
        assert!(!String::from_utf8_lossy(&pdf).contains("TOP-SECRET-VALUE"));
        let _ = fs::remove_file(secret);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_compile_times_out_on_infinite_loop() {
        let Some(bin) = real_pdflatex() else { return };
        let dir = temp_work_dir();
        let id = uuid::Uuid::new_v4().to_string();
        let doc = "\\documentclass{article}\\begin{document}\\def\\x{\\x}\\x\\end{document}";
        let err = compile(&bin, &dir, &id, doc, Duration::from_secs(3)).unwrap_err();
        assert!(err.contains("timed out"), "{}", err);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_compile_success_and_error_reporting() {
        let Some(bin) = real_pdflatex() else { return };
        let dir = temp_work_dir();
        let id = uuid::Uuid::new_v4().to_string();
        let ok = compile(&bin, &dir, &id, "\\documentclass{article}\\begin{document}Hello\\end{document}", COMPILE_TIMEOUT).unwrap();
        assert!(ok.success, "{:?}", ok.errors);
        assert!(ok.pdf_path.is_some());

        let bad = compile(&bin, &dir, &id, "\\documentclass{article}\\begin{document}\\nosuchmacro\\end{document}", COMPILE_TIMEOUT).unwrap();
        assert!(!bad.success);
        assert!(bad.errors.iter().any(|e| e.severity == "error" && e.line == Some(1)), "{:?}", bad.errors);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_windows_registry_path_parsing_and_env_var_expansion() {
        let lookup = |name: &str| -> Option<String> {
            match name.to_ascii_uppercase().as_str() {
                "LOCALAPPDATA" => Some(r"C:\Users\Alex\AppData\Local".to_string()),
                "PROGRAMFILES" => Some(r"C:\Program Files".to_string()),
                _ => None,
            }
        };

        let raw = r#" "%localappdata%\Programs\MiKTeX\miktex\bin\x64" ; ; %ProgramFiles%\MiKTeX 2.9\miktex\bin\x64 ; %UNKNOWN_VAR%\bin "#;
        let parsed = parse_windows_path_entries_with(raw, &lookup);
        assert_eq!(
            parsed,
            vec![
                PathBuf::from(r"C:\Users\Alex\AppData\Local\Programs\MiKTeX\miktex\bin\x64"),
                PathBuf::from(r"C:\Program Files\MiKTeX 2.9\miktex\bin\x64"),
                PathBuf::from(r"%UNKNOWN_VAR%\bin"),
            ]
        );
    }

    #[test]
    fn test_probe_result_reports_broken_binary_with_guidance() {
        let dir = temp_work_dir();
        let fake_exe = dir.join("MiKTeX").join("miktex").join("bin").join("x64").join("pdflatex.exe");
        fs::create_dir_all(fake_exe.parent().unwrap()).unwrap();
        fs::write(&fake_exe, b"not-a-real-exe").unwrap();

        let missing_exe = dir.join("missing").join("pdflatex.exe");
        let result = probe_candidates_with(
            &[missing_exe, fake_exe.clone()],
            &|_| VersionProbeOutcome::Failed {
                detail: "exited with code 1: initexmf needed".to_string(),
            },
            &|_| false,
        );

        assert!(result.binary.is_none());
        assert_eq!(result.binary_path.as_deref(), Some(fake_exe.to_string_lossy().as_ref()));
        let err = result.probe_error.expect("probe_error should be populated");
        assert!(err.contains("MiKTeX Console -> Updates") && err.contains("initexmf --dump"), "{}", err);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_probe_result_stores_full_path_and_detects_xelatex() {
        let dir = temp_work_dir();
        let bin_dir = dir.join("MiKTeX").join("miktex").join("bin").join("x64");
        fs::create_dir_all(&bin_dir).unwrap();
        let pdflatex_exe = bin_dir.join(if cfg!(windows) { "pdflatex.exe" } else { "pdflatex" });
        let xelatex_exe = bin_dir.join(if cfg!(windows) { "xelatex.exe" } else { "xelatex" });
        fs::write(&pdflatex_exe, b"bin").unwrap();
        fs::write(&xelatex_exe, b"bin").unwrap();

        let result = probe_candidates_with(
            &[pdflatex_exe.clone()],
            &|_| VersionProbeOutcome::Ok {
                version_text: "MiKTeX-pdfTeX 4.18 (MiKTeX 24.1)".to_string(),
            },
            &|bin| bin.is_some_and(|b| tool_path(b, "xelatex").is_file()),
        );

        let bin = result.binary.expect("binary detected");
        assert_eq!(bin.path, pdflatex_exe);
        assert!(bin.path.is_absolute(), "LatexBinary.path must be a full resolved PathBuf");
        assert!(bin.is_miktex);
        assert!(result.xelatex_available);
        assert_eq!(result.version_text.as_deref(), Some("MiKTeX-pdfTeX 4.18 (MiKTeX 24.1)"));
        assert!(result.probe_error.is_none());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_enriched_latex_error_payloads_cover_all_classes() {
        let miktex = LatexBinary { path: PathBuf::from("C:/MiKTeX/miktex/bin/x64/pdflatex.exe"), is_miktex: true };
        let texlive = LatexBinary { path: PathBuf::from("/usr/bin/pdflatex"), is_miktex: false };
        let no_log = Path::new("/nonexistent/stderr.log");

        // 1. missing_package
        let pkg_err = explain_failure_error("! LaTeX Error: File `moderncv.cls' not found.", &miktex, None, no_log).unwrap();
        assert_eq!(pkg_err.code.as_deref(), Some("missing_package"));
        assert!(pkg_err.title.as_ref().unwrap().contains("moderncv.cls"));
        assert!(!pkg_err.suggestions.as_ref().unwrap().is_empty());
        assert_eq!(pkg_err.action.as_deref(), Some("open_setup"));

        // 2. missing_font
        let font_err = explain_failure_error(FONT_FAILURE, &miktex, None, no_log).unwrap();
        assert_eq!(font_err.code.as_deref(), Some("missing_font"));
        assert!(font_err.title.as_ref().unwrap().contains("SourceSans3-Regular"));
        assert_eq!(font_err.action.as_deref(), Some("open_setup"));

        // 3. missing_system_font
        let sys_font_err = explain_failure_error("! Package fontspec Error: The font \"Inter\" cannot be found.", &miktex, None, no_log).unwrap();
        assert_eq!(sys_font_err.code.as_deref(), Some("missing_system_font"));
        assert!(sys_font_err.title.as_ref().unwrap().contains("Inter"));
        assert_eq!(sys_font_err.action.as_deref(), Some("open_source"));

        // 4. missing_resource
        let res_err = explain_failure_error("! LaTeX Error: File `headshot.png' not found.", &miktex, None, no_log).unwrap();
        assert_eq!(res_err.code.as_deref(), Some("missing_resource"));
        assert!(res_err.title.as_ref().unwrap().contains("headshot.png"));
        assert_eq!(res_err.action.as_deref(), Some("open_source"));

        // 5. needs_xelatex
        let xe_err = explain_failure_error("! Fatal Package fontspec Error: The fontspec package requires either XeTeX or LuaTeX.", &miktex, None, no_log).unwrap();
        assert_eq!(xe_err.code.as_deref(), Some("needs_xelatex"));
        assert_eq!(xe_err.action.as_deref(), Some("open_setup"));

        // 6. lualatex_blocked
        let lua_err = lualatex_blocked_error();
        assert_eq!(lua_err.code.as_deref(), Some("lualatex_blocked"));
        assert_eq!(lua_err.action.as_deref(), Some("switch_builtin"));

        // 7. engine_missing
        let eng_err = engine_missing_error(Engine::XeLatex, &texlive, Some("log".into()));
        assert_eq!(eng_err.code.as_deref(), Some("engine_missing"));
        assert_eq!(eng_err.action.as_deref(), Some("open_setup"));
        assert_eq!(eng_err.raw_excerpt.as_deref(), Some("log"));

        // 8. timeout
        let to_err = timeout_error(Duration::from_secs(120), Some("looping".into()));
        assert_eq!(to_err.code.as_deref(), Some("timeout"));
        assert_eq!(to_err.action.as_deref(), Some("retry_clean"));

        // 9. aux_corruption
        let aux_errs = parse_latex_errors("./doc.aux:4: Missing \\endcsname inserted.\n");
        assert_eq!(aux_errs[0].code.as_deref(), Some("aux_corruption"));
        assert_eq!(aux_errs[0].action.as_deref(), Some("retry_clean"));

        // 10. syntax_error
        let syn_errs = parse_latex_errors("./doc.tex:12: Undefined control sequence.\n");
        assert_eq!(syn_errs[0].code.as_deref(), Some("syntax_error"));
        assert_eq!(syn_errs[0].action.as_deref(), Some("open_source"));
        assert!(!syn_errs[0].suggestions.as_ref().unwrap().is_empty());

        // 11. silent_failure
        let silent_err = latex_error_for_compile_failure("unexpected exit");
        assert_eq!(silent_err.code.as_deref(), Some("silent_failure"));
        assert_eq!(silent_err.action.as_deref(), Some("retry_clean"));
    }
}
