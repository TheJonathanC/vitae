//! Installing a TeX distribution and managing the packages in it.
//!
//! Kept free of Tauri types so it can be unit-tested on any platform. The
//! MiKTeX installer is Windows-only; macOS and Linux get instructions instead,
//! because their installers need an administrator password that a GUI app
//! can't prompt for.

use crate::latex::{create_silent_command, LatexBinary, PassOutput};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Always-current alias for MiKTeX's command-line setup tool (a zip).
pub const MIKTEX_SETUP_URL: &str = "https://miktex.org/download/win/miktexsetup-x64.zip";
pub const MIKTEX_REPOSITORY: &str = "https://mirrors.ctan.org/systems/win32/miktex/tm/packages/";
pub const MIKTEX_FALLBACK_REPOSITORIES: &[&str] = &[
    MIKTEX_REPOSITORY,
    "https://ctan.math.illinois.edu/systems/win32/miktex/tm/packages/",
    "https://ftp.fau.de/ctan/systems/win32/miktex/tm/packages/",
    "https://mirrors.rit.edu/CTAN/systems/win32/miktex/tm/packages/",
];
const SETUP_EXE: &str = "miktexsetup_standalone.exe";
const SETUP_STEP_TIMEOUT: Duration = Duration::from_secs(40 * 60);
const SMALL_STEP_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const REMOVE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// Packages Vitae won't offer to remove: without them nothing compiles.
const CORE_PACKAGES: &[&str] = &[
    "base", "tools", "amsmath", "amsfonts", "graphics", "graphics-cfg", "graphics-def", "l3kernel",
    "l3packages", "l3backend", "babel", "hyperref", "url", "oberdiek", "latexconfig", "cm", "psnfss",
    "pdftex", "hyph-utf8", "etex", "kvoptions", "pdfescape", "ltxcmds", "infwarerr", "kvsetkeys",
    "latex", "latex-fonts", "lm", "cm-super", "ec", "tex-ini-files", "unicode-data", "luatex",
];

// ---------------------------------------------------------------------------
// Linux / macOS guidance
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct InstallCommand {
    pub manager: String,
    pub command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SetupDiagnostics {
    pub phase: String,
    pub exit_code: Option<i32>,
    pub command: String,
    pub raw_output: String,
    pub probable_cause: String,
    pub solutions: Vec<String>,
    pub can_retry_auto: bool,
}

fn os_release_value(os_release: &str, key: &str) -> String {
    os_release
        .lines()
        .find_map(|line| line.strip_prefix(&format!("{}=", key)))
        .map(|v| v.trim().trim_matches('"').to_lowercase())
        .unwrap_or_default()
}

/// The command a Linux user should run to get a working `pdflatex`, chosen from
/// `/etc/os-release` and falling back to whichever package manager exists.
pub fn linux_install_command(os_release: &str, has: &dyn Fn(&str) -> bool) -> Option<InstallCommand> {
    let family = format!("{} {}", os_release_value(os_release, "ID"), os_release_value(os_release, "ID_LIKE"));
    let any = |names: &[&str]| names.iter().any(|n| family.split_whitespace().any(|f| f == *n));
    let apt = InstallCommand {
        manager: "apt".into(),
        command: "sudo apt-get install texlive-latex-base texlive-latex-extra texlive-fonts-recommended".into(),
    };
    let dnf = InstallCommand { manager: "dnf".into(), command: "sudo dnf install texlive-scheme-medium".into() };
    let pacman = InstallCommand { manager: "pacman".into(), command: "sudo pacman -S texlive-core texlive-latexextra".into() };
    let zypper = InstallCommand { manager: "zypper".into(), command: "sudo zypper install texlive-scheme-medium".into() };

    if any(&["debian", "ubuntu", "linuxmint", "pop", "raspbian"]) {
        Some(apt)
    } else if any(&["fedora", "rhel", "centos", "rocky", "almalinux"]) {
        Some(dnf)
    } else if any(&["arch", "manjaro", "endeavouros"]) {
        Some(pacman)
    } else if any(&["suse", "opensuse", "opensuse-leap", "opensuse-tumbleweed"]) {
        Some(zypper)
    } else if has("apt-get") {
        Some(apt)
    } else if has("dnf") {
        Some(dnf)
    } else if has("pacman") {
        Some(pacman)
    } else if has("zypper") {
        Some(zypper)
    } else {
        None
    }
}

pub fn on_path(program: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(program).is_file()))
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// One-click MiKTeX (Windows)
// ---------------------------------------------------------------------------

/// `essential` downloads less and fetches the rest on demand; `basic` includes
/// the packages most templates use.
pub fn validate_package_set(set: &str) -> Result<&str, String> {
    match set {
        "essential" | "basic" => Ok(set),
        other => Err(format!("Unknown MiKTeX package set: {}", other)),
    }
}

/// Arguments for `miktexsetup_standalone.exe` (`download` or `install`).
#[allow(dead_code)]
pub fn miktexsetup_args(command: &str, package_set: &str, repo_dir: &Path, install_dir: &Path) -> Vec<String> {
    miktexsetup_args_with_repo(command, package_set, repo_dir, install_dir, Some(MIKTEX_REPOSITORY))
}

/// Arguments for `miktexsetup_standalone.exe` with an optional remote package
/// repository. Passing `repo: None` omits `--remote-package-repository` so MiKTeX
/// uses automatic mirror selection.
pub fn miktexsetup_args_with_repo(
    command: &str,
    package_set: &str,
    repo_dir: &Path,
    install_dir: &Path,
    repo: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "--quiet".to_string(),
        format!("--local-package-repository={}", repo_dir.display()),
        format!("--package-set={}", package_set),
    ];
    if command == "download" {
        if let Some(url) = repo {
            args.push(format!("--remote-package-repository={}", url));
        }
    } else {
        // User mode: no administrator rights needed. Vitae finds pdflatex at this
        // location itself, so the user's PATH is left alone.
        args.push("--shared=no".to_string());
        args.push(format!("--user-install={}", install_dir.display()));
        args.push("--modify-path=no".to_string());
    }
    args.push(command.to_string());
    args
}

/// Arguments for `mpm.exe --update-db`, optionally specifying a mirror repository.
pub fn mpm_update_db_args_with_repo(repo: Option<&str>) -> Vec<String> {
    let mut args = vec!["--update-db".to_string()];
    if let Some(url) = repo {
        args.push(format!("--repository={}", url));
    }
    args
}

/// Where a user-mode MiKTeX install goes; matches the paths `detect_pdflatex` searches.
pub fn miktex_install_dir(local_app_data: &Path) -> PathBuf {
    local_app_data.join("Programs").join("MiKTeX")
}

const PS_DOWNLOAD: &str = r#"$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $r = Invoke-WebRequest -Uri $env:VITAE_URL -OutFile $env:VITAE_OUT -UseBasicParsing -PassThru
  if ($r.BaseResponse.ResponseUri -and $r.BaseResponse.ResponseUri.Scheme -ne 'https') { throw 'The download was redirected to an insecure address' }
  Expand-Archive -LiteralPath $env:VITAE_OUT -DestinationPath $env:VITAE_DIR -Force
} catch { Write-Output ('ERROR: ' + $_.Exception.Message); exit 1 }"#;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CapturedOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl CapturedOutput {
    pub(crate) fn combined(&self) -> String {
        match (self.stdout.trim(), self.stderr.trim()) {
            ("", "") => String::new(),
            ("", err) => err.to_string(),
            (out, "") => out.to_string(),
            (out, err) => format!("{}\n--- stderr ---\n{}", out, err),
        }
    }
}

/// Runs `cmd` with a timeout, draining BOTH `stdout` and `stderr` concurrently
/// on dedicated threads so neither pipe can ever fill and deadlock.
pub(crate) fn run_capturing(
    mut cmd: Command,
    timeout: Duration,
    what: &str,
) -> Result<CapturedOutput, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Couldn't start {}: {}", what, e))?;

    let stdout_reader = child.stdout.take().map(|mut stdout| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout.read_to_end(&mut buf);
            buf
        })
    });
    let stderr_reader = child.stderr.take().map(|mut stderr| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stderr.read_to_end(&mut buf);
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
                // Don't join readers: a grandchild could still hold the pipe open.
                return Err(format!("{} took too long and was stopped", what));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(format!("Couldn't wait for {}: {}", what, e)),
        }
    };

    let stdout = stdout_reader
        .and_then(|h| h.join().ok())
        .map(|buf| String::from_utf8_lossy(&buf).into_owned())
        .unwrap_or_default();
    let stderr = stderr_reader
        .and_then(|h| h.join().ok())
        .map(|buf| String::from_utf8_lossy(&buf).into_owned())
        .unwrap_or_default();

    Ok(CapturedOutput {
        success: status.success(),
        code: status.code(),
        stdout,
        stderr,
    })
}

fn run(cmd: std::process::Command, timeout: Duration, what: &str) -> Result<PassOutput, String> {
    let captured = run_capturing(cmd, timeout, what)?;
    Ok(PassOutput {
        success: captured.success,
        code: captured.code,
        stdout: captured.stdout,
    })
}

fn format_command(program: &Path, args: &[String]) -> String {
    if args.is_empty() {
        program.display().to_string()
    } else {
        format!("{} {}", program.display(), args.join(" "))
    }
}

fn truncate_output(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count <= max_chars {
        trimmed.to_string()
    } else {
        let skipped = count - max_chars;
        let tail: String = trimmed.chars().skip(skipped).collect();
        format!("... (truncated {} earlier chars)\n{}", skipped, tail)
    }
}

pub fn ensure_repo_dir(repo_dir: &Path) -> Result<(), SetupDiagnostics> {
    fs::create_dir_all(repo_dir).map_err(|e| SetupDiagnostics {
        phase: "download".into(),
        exit_code: None,
        command: format!("create_dir_all({})", repo_dir.display()),
        raw_output: e.to_string(),
        probable_cause: format!(
            "Vitae couldn't create the temporary MiKTeX download folder at {}.",
            repo_dir.display()
        ),
        solutions: vec![
            "Check that your disk has free space and your Windows user account can write to %TEMP%.".into(),
            "Try the Manual Install option below (download directly from miktex.org/download) or use Built-in PDF.".into(),
        ],
        can_retry_auto: true,
    })
}

fn is_local_fatal_setup_error(raw_output: &str) -> bool {
    let lower = raw_output.to_lowercase();
    lower.contains("sharing violation")
        || lower.contains("being used by another process")
        || lower.contains("used by another process")
        || lower.contains("0x80070020")
        || lower.contains("access is denied")
        || lower.contains("access denied")
        || lower.contains("permission denied")
        || lower.contains("0x80070005")
        || lower.contains("controlled folder access")
        || lower.contains("already installed")
        || lower.contains("cannot overwrite")
}

/// Classifies a MiKTeX setup failure into plain-language `SetupDiagnostics`.
pub fn classify_setup_failure(
    phase: &str,
    exit_code: Option<i32>,
    command: &str,
    raw_output: &str,
    work_dir: Option<&Path>,
) -> SetupDiagnostics {
    let lower = raw_output.to_lowercase();
    let non_ascii_temp = work_dir
        .map(|p| !p.to_string_lossy().is_ascii())
        .unwrap_or(false);

    let (probable_cause, solutions, can_retry_auto) = if phase == "verify" {
        (
            "MiKTeX finished installing, but pdflatex.exe did not respond as expected.".to_string(),
            vec![
                "Click Check again in Setup — MiKTeX may just be finishing background configuration.".into(),
                "Open MiKTeX Console from the Start menu, run Updates -> Check for updates, then click Check again.".into(),
                "Or switch to Built-in PDF anytime to export resumes without MiKTeX.".into(),
            ],
            false,
        )
    } else if lower.contains("sharing violation")
        || lower.contains("being used by another process")
        || lower.contains("used by another process")
        || lower.contains("cannot access the file")
        || lower.contains("0x80070020")
        || lower.contains("controlled folder access")
        || lower.contains("defender")
        || lower.contains("antivirus")
        || lower.contains("quarantine")
    {
        (
            "Windows Defender or antivirus software temporarily locked a file while MiKTeX was downloading or extracting.".to_string(),
            vec![
                "Wait 10–15 seconds and click Retry automatic install — security scanners often release the file once scanning finishes.".into(),
                "If it happens again, use the Manual Install option below (downloads the official MiKTeX installer directly from miktex.org).".into(),
                "Or skip LaTeX and use Built-in PDF immediately.".into(),
            ],
            true,
        )
    } else if lower.contains("access is denied")
        || lower.contains("access denied")
        || lower.contains("permission denied")
        || lower.contains("0x80070005")
        || lower.contains("administrator")
        || lower.contains("elevation")
        || lower.contains("privilege")
    {
        (
            "Windows denied permission to write to the install or temporary folder.".to_string(),
            vec![
                "Use the Manual Install option below and choose 'Install MiKTeX only for me' (or run the MiKTeX installer as administrator).".into(),
                "Check Windows Security -> Ransomware protection (Controlled folder access) to ensure Vitae isn't blocked.".into(),
                "Or skip LaTeX and use Built-in PDF without installing anything.".into(),
            ],
            false,
        )
    } else if lower.contains("tls")
        || lower.contains("ssl")
        || lower.contains("certificate")
        || lower.contains("schannel")
        || lower.contains("proxy")
        || lower.contains("407")
        || lower.contains("handshake")
        || lower.contains("secure channel")
        || lower.contains("revocation")
    {
        (
            "A corporate proxy, firewall, or TLS certificate check blocked the HTTPS download.".to_string(),
            vec![
                "Disconnect from a VPN or corporate proxy if possible, or retry on another network.".into(),
                "Use the Manual Install option below to download MiKTeX in your regular browser (which uses your system proxy settings).".into(),
                "Or switch to Built-in PDF immediately — no internet download required.".into(),
            ],
            true,
        )
    } else if lower.contains("registry")
        || lower.contains("already installed")
        || lower.contains("existing miktex")
        || lower.contains("cannot overwrite")
        || lower.contains("hkey_")
        || lower.contains("hkcu")
        || lower.contains("hklm")
        || lower.contains("already exists")
    {
        (
            "An earlier or partial MiKTeX installation left conflicting registry keys or folders on this PC.".to_string(),
            vec![
                "If MiKTeX is already listed in Windows Settings -> Apps, open MiKTeX Console -> Updates, or uninstall the broken MiKTeX entry first.".into(),
                "Alternatively, use the Manual Install option below (which repairs or upgrades existing installs cleanly).".into(),
                "Or click Check again if MiKTeX is already installed in another folder.".into(),
            ],
            false,
        )
    } else if non_ascii_temp
        && (lower.contains("invalid")
            || lower.contains("multibyte")
            || lower.contains("encoding")
            || lower.contains("cannot open")
            || lower.contains("no such file")
            || lower.contains("directory"))
    {
        (
            "Your Windows %TEMP% folder path contains non-ASCII characters (such as accents or symbols), which MiKTeX's command-line setup tool can fail to read.".to_string(),
            vec![
                "Use the Manual Install option below — the graphical MiKTeX installer from miktex.org handles Unicode paths properly.".into(),
                "Or switch to Built-in PDF immediately.".into(),
            ],
            false,
        )
    } else if lower.contains("could not resolve")
        || lower.contains("name resolution")
        || lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("took too long")
        || lower.contains("connection")
        || lower.contains("unreachable")
        || lower.contains("network")
        || lower.contains("repository")
        || lower.contains("mirror")
        || lower.contains("404")
        || lower.contains("403")
        || lower.contains("500")
        || lower.contains("502")
        || lower.contains("503")
        || lower.contains("curl")
        || lower.contains("winhttp")
        || lower.contains("download")
    {
        (
            "Vitae couldn't reach the MiKTeX download servers or CTAN mirrors (network offline, blocked, or mirror unavailable).".to_string(),
            vec![
                "Check your internet connection or VPN and click Retry automatic install.".into(),
                "Use the Manual Install option below to download MiKTeX directly from miktex.org/download in your browser.".into(),
                "Or skip LaTeX and use Built-in PDF right away (works 100% offline).".into(),
            ],
            true,
        )
    } else if non_ascii_temp {
        (
            format!(
                "MiKTeX setup failed during the {} step (note: your temporary folder path contains non-ASCII characters, which can affect MiKTeX's CLI tool).",
                phase
            ),
            vec![
                "Use the Manual Install option below to run the graphical MiKTeX installer from miktex.org/download.".into(),
                "Or inspect the raw installer output below and switch to Built-in PDF anytime.".into(),
            ],
            false,
        )
    } else {
        (
            format!(
                "The MiKTeX {} step exited unexpectedly{}.",
                phase,
                exit_code.map_or(String::new(), |c| format!(" (exit code {})", c))
            ),
            vec![
                "Use the Manual Install option below (download from miktex.org/download, install, then click Check again).".into(),
                "Or skip LaTeX and use Built-in PDF immediately without installing MiKTeX.".into(),
                "Expand the raw output below if you want to inspect the exact MiKTeX error.".into(),
            ],
            true,
        )
    };

    SetupDiagnostics {
        phase: phase.to_string(),
        exit_code,
        command: command.to_string(),
        raw_output: truncate_output(raw_output, 8000),
        probable_cause,
        solutions,
        can_retry_auto,
    }
}

/// Downloads and installs MiKTeX for the current user, returning structured
/// `SetupDiagnostics` on failure. Temporary files are always removed.
pub fn install_miktex_with_diagnostics(
    package_set: &str,
    work_dir: &Path,
    install_dir: &Path,
    emit: &dyn Fn(&str, &str),
) -> Result<(), SetupDiagnostics> {
    let package_set = validate_package_set(package_set).map_err(|msg| SetupDiagnostics {
        phase: "setup".into(),
        exit_code: None,
        command: "validate_package_set".into(),
        raw_output: msg.clone(),
        probable_cause: msg,
        solutions: vec!["Choose either Essential or Basic and try again.".into()],
        can_retry_auto: false,
    })?;
    let result = install_miktex_inner(package_set, work_dir, install_dir, emit);
    emit("cleanup", "Cleaning up…");
    let _ = fs::remove_dir_all(work_dir);
    result
}

/// Backward-compatible wrapper around `install_miktex_with_diagnostics`.
#[allow(dead_code)]
pub fn install_miktex(
    package_set: &str,
    work_dir: &Path,
    install_dir: &Path,
    emit: &dyn Fn(&str, &str),
) -> Result<(), String> {
    install_miktex_with_diagnostics(package_set, work_dir, install_dir, emit)
        .map_err(|diag| format!("{} ({})", diag.probable_cause, diag.phase))
}

fn install_miktex_inner(
    package_set: &str,
    work_dir: &Path,
    install_dir: &Path,
    emit: &dyn Fn(&str, &str),
) -> Result<(), SetupDiagnostics> {
    let _ = fs::remove_dir_all(work_dir);
    fs::create_dir_all(work_dir).map_err(|e| SetupDiagnostics {
        phase: "setup".into(),
        exit_code: None,
        command: format!("create_dir_all({})", work_dir.display()),
        raw_output: e.to_string(),
        probable_cause: format!("Couldn't create a working folder at {}.", work_dir.display()),
        solutions: vec![
            "Check that %TEMP% is writable and has free disk space.".into(),
            "Try the Manual Install option below or switch to Built-in PDF.".into(),
        ],
        can_retry_auto: true,
    })?;
    let zip = work_dir.join("miktexsetup.zip");
    let tool_dir = work_dir.join("tool");
    let repo_dir = work_dir.join("repository");

    emit("setup", "Downloading the MiKTeX setup tool…");
    let mut ps = create_silent_command("powershell.exe");
    let ps_args = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "<PS_DOWNLOAD>",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect::<Vec<_>>();
    ps.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS_DOWNLOAD])
        .env("VITAE_URL", MIKTEX_SETUP_URL)
        .env("VITAE_OUT", &zip)
        .env("VITAE_DIR", &tool_dir);
    let ps_cmd_str = format_command(Path::new("powershell.exe"), &ps_args);
    let fetched = run_capturing(ps, SMALL_STEP_TIMEOUT, "the setup download").map_err(|err| {
        classify_setup_failure("setup", None, &ps_cmd_str, &err, Some(work_dir))
    })?;
    let tool = tool_dir.join(SETUP_EXE);
    if !fetched.success || !tool.is_file() {
        let mut raw = fetched.combined();
        if !tool.is_file() {
            raw.push_str(&format!("\nExpected setup binary missing: {}", tool.display()));
        }
        return Err(classify_setup_failure(
            "setup",
            fetched.code,
            &ps_cmd_str,
            &raw,
            Some(work_dir),
        ));
    }

    // Create the local package repository directory before `miktexsetup_standalone.exe download`.
    ensure_repo_dir(&repo_dir)?;

    // Try automatic mirror selection first (`None`), then curated HTTPS CTAN mirrors.
    let mut candidate_repos: Vec<Option<&str>> = vec![None];
    for repo in MIKTEX_FALLBACK_REPOSITORIES {
        candidate_repos.push(Some(*repo));
    }

    let mut working_repo: Option<&str> = None;
    let mut download_succeeded = false;
    let mut last_download_diag: Option<SetupDiagnostics> = None;
    let total_attempts = candidate_repos.len();

    for (idx, repo) in candidate_repos.into_iter().enumerate() {
        if idx > 0 {
            let _ = fs::remove_dir_all(&repo_dir);
            ensure_repo_dir(&repo_dir)?;
        }
        let label = match repo {
            None => "automatic mirror".to_string(),
            Some(_) => format!("mirror {}/{}", idx, total_attempts - 1),
        };
        emit(
            "download",
            &format!("Downloading MiKTeX packages ({}). This can take several minutes…", label),
        );

        let args = miktexsetup_args_with_repo("download", package_set, &repo_dir, install_dir, repo);
        let cmd_str = format_command(&tool, &args);
        let mut download = create_silent_command(&tool);
        download.args(&args);

        match run_capturing(download, SETUP_STEP_TIMEOUT, "the MiKTeX download") {
            Ok(out) if out.success => {
                working_repo = repo;
                download_succeeded = true;
                break;
            }
            Ok(out) => {
                let raw = out.combined();
                let diag = classify_setup_failure("download", out.code, &cmd_str, &raw, Some(work_dir));
                let local_fatal = is_local_fatal_setup_error(&raw);
                last_download_diag = Some(diag);
                if local_fatal {
                    break;
                }
            }
            Err(err) => {
                let diag = classify_setup_failure("download", None, &cmd_str, &err, Some(work_dir));
                last_download_diag = Some(diag);
            }
        }
    }

    if !download_succeeded {
        return Err(last_download_diag.unwrap_or_else(|| {
            classify_setup_failure(
                "download",
                None,
                &format_command(&tool, &[]),
                "All MiKTeX download mirrors failed.",
                Some(work_dir),
            )
        }));
    }

    emit("install", "Installing MiKTeX…");
    let install_args =
        miktexsetup_args_with_repo("install", package_set, &repo_dir, install_dir, working_repo);
    let install_cmd_str = format_command(&tool, &install_args);
    let mut install = create_silent_command(&tool);
    install.args(&install_args);
    let install_out = run_capturing(install, SETUP_STEP_TIMEOUT, "the MiKTeX installation")
        .map_err(|err| {
            classify_setup_failure("install", None, &install_cmd_str, &err, Some(work_dir))
        })?;
    if !install_out.success {
        return Err(classify_setup_failure(
            "install",
            install_out.code,
            &install_cmd_str,
            &install_out.combined(),
            Some(work_dir),
        ));
    }

    // MiKTeX won't install missing packages on the fly until the package database
    // has been refreshed once and auto-install is on. Best effort: Vitae also
    // installs packages itself if these don't take.
    emit("configure", "Finishing setup…");
    let bin_dir = install_dir.join("miktex").join("bin").join("x64");
    let mut mpm = create_silent_command(bin_dir.join("mpm.exe"));
    mpm.args(mpm_update_db_args_with_repo(working_repo));
    let _ = run(mpm, SMALL_STEP_TIMEOUT, "the package database update");
    let mut initexmf = create_silent_command(bin_dir.join("initexmf.exe"));
    initexmf.arg("--set-config-value=[MPM]AutoInstall=1");
    let _ = run(initexmf, SMALL_STEP_TIMEOUT, "the MiKTeX configuration");
    Ok(())
}

// ---------------------------------------------------------------------------
// Installed packages
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct TexPackage {
    pub name: String,
    pub size_bytes: u64,
    pub core: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct TexOverview {
    pub kind: String,
    pub total_bytes: u64,
    pub packages: Vec<TexPackage>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TexInstall {
    /// Everything the distribution occupies; its size is what the user cares about.
    pub root: PathBuf,
    /// The tree holding `tex/`, `fonts/` and `doc/`.
    pub base: PathBuf,
}

fn is_package_tree(dir: &Path) -> bool {
    dir.join("texmf-dist").is_dir() || (dir.join("tex").is_dir() && dir.join("miktex").is_dir())
}

fn resolve_on_path(program: &Path) -> Option<PathBuf> {
    if program.components().count() > 1 {
        return Some(program.to_path_buf());
    }
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths)
        .map(|dir| dir.join(program))
        .find(|candidate| candidate.is_file())
}

fn install_from_root(root: &Path) -> TexInstall {
    let texlive_dist = root.join("texmf-dist");
    TexInstall {
        base: if texlive_dist.is_dir() { texlive_dist } else { root.to_path_buf() },
        root: root.to_path_buf(),
    }
}

/// Finds the directory tree that holds the installed TeX packages, starting
/// from where `pdflatex` lives (following symlinks such as /Library/TeX/texbin).
pub fn find_install(bin: &LatexBinary) -> Option<TexInstall> {
    if let Some(real) = resolve_on_path(&bin.path).and_then(|p| fs::canonicalize(p).ok()) {
        if let Some(root) = real.ancestors().skip(1).find(|dir| is_package_tree(dir)) {
            return Some(install_from_root(root));
        }
    }
    // Distro packages (e.g. Debian) keep binaries apart from the texmf tree.
    let mut cmd = create_silent_command("kpsewhich");
    cmd.arg("-var-value=TEXMFDIST");
    let out = run(cmd, Duration::from_secs(15), "kpsewhich").ok()?;
    let dist = PathBuf::from(out.stdout.trim());
    if out.success && dist.is_dir() {
        return Some(TexInstall { root: dist.parent().unwrap_or(&dist).to_path_buf(), base: dist });
    }
    None
}

/// Total size of the files under `path`, without following symlinks.
pub fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(t) if t.is_dir() => dir_size(&entry.path()),
            Ok(t) if t.is_file() => entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

fn child_dirs(path: &Path) -> Vec<PathBuf> {
    fs::read_dir(path)
        .map(|rd| rd.flatten().filter(|e| e.file_type().map_or(false, |t| t.is_dir())).map(|e| e.path()).collect())
        .unwrap_or_default()
}

/// Estimated size per package. A package's files live in folders named after it
/// (`tex/latex/<pkg>`, `doc/latex/<pkg>`, `fonts/<kind>/<supplier>/<pkg>`), so
/// summing those folders approximates what removing it would free.
pub fn scan_packages(base: &Path) -> Vec<TexPackage> {
    let mut sizes: BTreeMap<String, u64> = BTreeMap::new();
    let mut add = |dir: PathBuf| {
        if let Some(name) = dir.file_name().and_then(OsStr::to_str) {
            if is_package_name(name) {
                *sizes.entry(name.to_string()).or_default() += dir_size(&dir);
            }
        }
    };
    for tree in ["tex/latex", "tex/generic", "tex/xelatex", "tex/lualatex", "doc/latex", "doc/generic", "source/latex"] {
        child_dirs(&base.join(tree)).into_iter().for_each(&mut add);
    }
    for kind in child_dirs(&base.join("fonts")) {
        for supplier in child_dirs(&kind) {
            child_dirs(&supplier).into_iter().for_each(&mut add);
        }
    }
    let mut packages: Vec<TexPackage> = sizes
        .into_iter()
        .map(|(name, size_bytes)| TexPackage { core: is_core(&name), name, size_bytes })
        .collect();
    packages.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name)));
    packages
}

pub fn is_core(name: &str) -> bool {
    CORE_PACKAGES.contains(&name)
}

/// Names are passed to MiKTeX's `mpm` / `tlmgr`, so keep them to plain package names.
pub fn is_package_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with(['-', '.'])
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '+' | '-'))
}

pub fn overview(bin: &LatexBinary) -> Result<TexOverview, String> {
    let install = find_install(bin).ok_or("Couldn't find where LaTeX packages are installed.")?;
    Ok(TexOverview {
        kind: if bin.is_miktex { "miktex" } else { "texlive" }.to_string(),
        total_bytes: dir_size(&install.root),
        packages: scan_packages(&install.base),
    })
}

/// Removes an installed package through the distribution's own tool.
pub fn remove_package(bin: &LatexBinary, name: &str) -> Result<(), String> {
    if !is_package_name(name) {
        return Err("That isn't a valid package name.".into());
    }
    if is_core(name) {
        return Err(format!("`{}` is needed by LaTeX itself and can't be removed.", name));
    }
    let install = find_install(bin).ok_or("Couldn't find where LaTeX packages are installed.")?;
    if !scan_packages(&install.base).iter().any(|p| p.name == name) {
        return Err(format!("`{}` isn't installed.", name));
    }
    let bin_dir = bin.path.parent().filter(|d| !d.as_os_str().is_empty());
    let exe = |stem: &str| -> PathBuf {
        let file = match (cfg!(windows), stem) {
            (true, "tlmgr") => "tlmgr.bat".to_string(),
            (true, _) => format!("{}.exe", stem),
            (false, _) => stem.to_string(),
        };
        bin_dir.map_or_else(|| PathBuf::from(&file), |dir| dir.join(&file))
    };
    let mut cmd;
    if bin.is_miktex {
        cmd = create_silent_command(exe("mpm"));
        cmd.arg(format!("--uninstall={}", name));
    } else {
        cmd = create_silent_command(exe("tlmgr"));
        cmd.args(["remove", "--force", name]);
    }
    if run(cmd, REMOVE_TIMEOUT, "the package remover")?.success {
        Ok(())
    } else {
        Err(format!("`{}` couldn't be removed. It may belong to a system-wide TeX install; use your package manager instead.", name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_tree(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vitae-tex-setup-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path, bytes: usize) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![b'x'; bytes]).unwrap();
    }

    #[test]
    fn test_linux_install_command_by_distro() {
        let none = |_: &str| false;
        let ubuntu = "NAME=\"Ubuntu\"\nID=ubuntu\nID_LIKE=debian\n";
        assert_eq!(linux_install_command(ubuntu, &none).unwrap().manager, "apt");
        let mint = "ID=linuxmint\nID_LIKE=\"ubuntu debian\"\n";
        assert_eq!(linux_install_command(mint, &none).unwrap().manager, "apt");
        let fedora = "ID=fedora\n";
        assert!(linux_install_command(fedora, &none).unwrap().command.contains("dnf install texlive"));
        let manjaro = "ID=manjaro\nID_LIKE=arch\n";
        assert_eq!(linux_install_command(manjaro, &none).unwrap().manager, "pacman");
        let tumbleweed = "ID=\"opensuse-tumbleweed\"\nID_LIKE=\"opensuse suse\"\n";
        assert_eq!(linux_install_command(tumbleweed, &none).unwrap().manager, "zypper");
    }

    #[test]
    fn test_linux_install_command_falls_back_to_installed_manager() {
        let only_pacman = |p: &str| p == "pacman";
        assert_eq!(linux_install_command("ID=weirdos\n", &only_pacman).unwrap().manager, "pacman");
        assert_eq!(linux_install_command("", &|_: &str| false), None);
    }

    #[test]
    fn test_miktexsetup_args() {
        let repo = Path::new("C:/tmp/repo");
        let dest = Path::new("C:/Users/me/AppData/Local/Programs/MiKTeX");
        let download = miktexsetup_args("download", "basic", repo, dest);
        assert_eq!(download.last().unwrap(), "download");
        assert!(download.contains(&"--package-set=basic".to_string()));
        assert!(download.iter().any(|a| a.starts_with("--remote-package-repository=https://")));
        assert!(!download.iter().any(|a| a.starts_with("--user-install")));

        let install = miktexsetup_args("install", "essential", repo, dest);
        assert_eq!(install.last().unwrap(), "install");
        assert!(install.contains(&"--shared=no".to_string()), "must install for the current user only");
        assert!(install.contains(&"--modify-path=no".to_string()));
        assert!(install.iter().any(|a| a.starts_with("--user-install=") && a.contains("MiKTeX")));
        assert!(install.contains(&"--quiet".to_string()), "no prompts");
    }

    #[test]
    fn test_validate_package_set() {
        assert!(validate_package_set("basic").is_ok());
        assert!(validate_package_set("essential").is_ok());
        assert!(validate_package_set("complete").is_err());
        assert!(validate_package_set("basic --evil").is_err());
    }

    #[test]
    fn test_miktex_install_dir_matches_detection_path() {
        let dir = miktex_install_dir(Path::new("C:/Users/me/AppData/Local"));
        assert!(dir.ends_with("Programs/MiKTeX"));
    }

    #[test]
    fn test_is_package_name_and_core() {
        assert!(is_package_name("sourcesanspro"));
        assert!(is_package_name("l3kernel"));
        assert!(!is_package_name("--force"));
        assert!(!is_package_name("../x"));
        assert!(!is_package_name("a b"));
        assert!(is_core("amsmath"));
        assert!(!is_core("sourcesanspro"));
    }

    #[test]
    fn test_scan_packages_sums_package_folders_and_sorts_by_size() {
        let base = temp_tree("scan");
        write(&base.join("tex/latex/sourcesanspro/sourcesanspro.sty"), 100);
        write(&base.join("fonts/type1/adobe/sourcesanspro/a.pfb"), 5000);
        write(&base.join("doc/latex/sourcesanspro/readme.txt"), 20);
        write(&base.join("tex/latex/titlesec/titlesec.sty"), 300);
        write(&base.join("tex/latex/amsmath/amsmath.sty"), 50);
        write(&base.join("tex/latex/loose-file.sty"), 10); // not a package folder
        let packages = scan_packages(&base);
        assert_eq!(packages[0], TexPackage { name: "sourcesanspro".into(), size_bytes: 5120, core: false });
        assert_eq!(packages[1].name, "titlesec");
        assert_eq!(packages[1].size_bytes, 300);
        assert!(packages.iter().find(|p| p.name == "amsmath").unwrap().core);
        assert_eq!(packages.len(), 3);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_dir_size() {
        let dir = temp_tree("size");
        write(&dir.join("a/one"), 10);
        write(&dir.join("a/b/two"), 25);
        assert_eq!(dir_size(&dir), 35);
        assert_eq!(dir_size(&dir.join("missing")), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_find_install_for_texlive_and_miktex_layouts() {
        let texlive = temp_tree("tl");
        write(&texlive.join("texmf-dist/tex/latex/x/x.sty"), 1);
        write(&texlive.join("bin/x86_64-linux/pdflatex"), 1);
        let bin = LatexBinary { path: texlive.join("bin/x86_64-linux/pdflatex"), is_miktex: false };
        let found = find_install(&bin).unwrap();
        assert_eq!(found.base, fs::canonicalize(&texlive).unwrap().join("texmf-dist"));
        assert_eq!(found.root, fs::canonicalize(&texlive).unwrap());

        let miktex = temp_tree("mk");
        write(&miktex.join("tex/latex/x/x.sty"), 1);
        write(&miktex.join("miktex/bin/x64/pdflatex.exe"), 1);
        let bin = LatexBinary { path: miktex.join("miktex/bin/x64/pdflatex.exe"), is_miktex: true };
        let found = find_install(&bin).unwrap();
        assert_eq!(found.base, fs::canonicalize(&miktex).unwrap());
        let _ = fs::remove_dir_all(&texlive);
        let _ = fs::remove_dir_all(&miktex);
    }

    #[test]
    fn test_remove_package_refuses_core_and_bad_names() {
        let bin = LatexBinary { path: PathBuf::from("pdflatex"), is_miktex: false };
        assert!(remove_package(&bin, "amsmath").unwrap_err().contains("needed by LaTeX"));
        assert!(remove_package(&bin, "--all").unwrap_err().contains("valid package name"));
    }

    #[test]
    fn test_miktexsetup_args_with_repo_and_mpm_args() {
        let repo = Path::new("C:/tmp/repo");
        let dest = Path::new("C:/Users/me/AppData/Local/Programs/MiKTeX");

        let auto_download = miktexsetup_args_with_repo("download", "essential", repo, dest, None);
        assert_eq!(auto_download.last().unwrap(), "download");
        assert!(!auto_download.iter().any(|a| a.starts_with("--remote-package-repository=")));

        let mirror_download = miktexsetup_args_with_repo(
            "download",
            "basic",
            repo,
            dest,
            Some("https://ctan.math.illinois.edu/systems/win32/miktex/tm/packages/"),
        );
        assert!(mirror_download.contains(&"--remote-package-repository=https://ctan.math.illinois.edu/systems/win32/miktex/tm/packages/".to_string()));

        assert_eq!(mpm_update_db_args_with_repo(None), vec!["--update-db"]);
        assert_eq!(
            mpm_update_db_args_with_repo(Some(MIKTEX_REPOSITORY)),
            vec!["--update-db", &format!("--repository={}", MIKTEX_REPOSITORY)]
        );
    }

    #[test]
    fn test_ensure_repo_dir_creates_nested_directory() {
        let base = temp_tree("repo-dir");
        let repo_dir = base.join("nested").join("repository");
        assert!(!repo_dir.exists());
        ensure_repo_dir(&repo_dir).unwrap();
        assert!(repo_dir.is_dir());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_classify_setup_failure_cases() {
        let net = classify_setup_failure(
            "download",
            Some(1),
            "miktexsetup_standalone.exe download",
            "curl: (6) Could not resolve host: mirrors.ctan.org",
            None,
        );
        assert!(net.probable_cause.contains("mirrors") || net.probable_cause.contains("network"));
        assert!(net.can_retry_auto);
        assert!(!net.solutions.is_empty());

        let tls = classify_setup_failure(
            "download",
            Some(1),
            "miktexsetup_standalone.exe download",
            "schannel: next InitializeSecurityContext failed: SEC_E_UNTRUSTED_ROOT (certificate)",
            None,
        );
        assert!(tls.probable_cause.contains("TLS") || tls.probable_cause.contains("proxy"));
        assert!(tls.can_retry_auto);

        let av = classify_setup_failure(
            "install",
            Some(32),
            "miktexsetup_standalone.exe install",
            "The process cannot access the file because it is being used by another process. (sharing violation)",
            None,
        );
        assert!(av.probable_cause.contains("Defender") || av.probable_cause.contains("antivirus"));
        assert!(av.can_retry_auto);

        let perm = classify_setup_failure(
            "install",
            Some(5),
            "miktexsetup_standalone.exe install",
            "Access is denied. (0x80070005)",
            None,
        );
        assert!(perm.probable_cause.contains("permission"));
        assert!(!perm.can_retry_auto);

        let non_ascii_work = PathBuf::from("C:/Users/José/AppData/Local/Temp/vitae-miktex-setup");
        let unicode_err = classify_setup_failure(
            "download",
            Some(1),
            "miktexsetup_standalone.exe download",
            "cannot open directory: no such file or directory",
            Some(&non_ascii_work),
        );
        assert!(unicode_err.probable_cause.contains("non-ASCII"));
        assert!(!unicode_err.can_retry_auto);

        let reg = classify_setup_failure(
            "install",
            Some(1),
            "miktexsetup_standalone.exe install",
            "MiKTeX is already installed in HKCU registry key",
            None,
        );
        assert!(reg.probable_cause.contains("registry"));
        assert!(!reg.can_retry_auto);

        let verify = classify_setup_failure(
            "verify",
            None,
            "detect_pdflatex_detailed",
            "pdflatex.exe exited with code 1",
            None,
        );
        assert!(verify.probable_cause.contains("pdflatex.exe"));
        assert!(!verify.can_retry_auto);
    }

    #[test]
    fn test_run_capturing_reads_stdout_and_stderr_without_deadlock() {
        #[cfg(windows)]
        let cmd = {
            let mut c = create_silent_command("cmd");
            c.args([
                "/C",
                "for /L %i in (1,1,200) do @(echo out-line-%i & echo err-line-%i 1>&2)",
            ]);
            c
        };
        #[cfg(not(windows))]
        let cmd = {
            let mut c = create_silent_command("sh");
            c.args([
                "-c",
                "i=1; while [ $i -le 200 ]; do echo out-line-$i; echo err-line-$i 1>&2; i=$((i+1)); done",
            ]);
            c
        };

        let out = run_capturing(cmd, Duration::from_secs(10), "stdout+stderr test").unwrap();
        assert!(out.success);
        assert!(out.stdout.contains("out-line-1") && out.stdout.contains("out-line-200"));
        assert!(out.stderr.contains("err-line-1") && out.stderr.contains("err-line-200"));
        assert!(out.combined().contains("--- stderr ---"));
    }
}
