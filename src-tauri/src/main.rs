// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod db;
mod latex;
mod pdf_engine;
mod tex_setup;

use base64::Engine as _;
use db::{init_database, Document, LibraryItem, Profile, Template};
use latex::CompilationResult;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

pub struct UpdateState(pub std::sync::Mutex<Option<tauri::updater::UpdateResponse<tauri::Wry>>>);

fn validate_id(id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id).map_err(|_| "Invalid document ID format".to_string())?;
    Ok(())
}

fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path_resolver()
        .app_data_dir()
        .ok_or_else(|| "Failed to get app data dir".to_string())
}

fn db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("vitae.db"))
}

fn temp_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("temp"))
}

#[tauri::command]
fn get_all_documents(app: tauri::AppHandle) -> Result<Vec<Document>, String> {
    let db_path = db_path(&app)?;
    db::get_all_documents(&db_path).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_document(app: tauri::AppHandle, title: String) -> Result<Document, String> {
    let db_path = db_path(&app)?;
    db::create_document(&db_path, title).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_document(app: tauri::AppHandle, id: String) -> Result<Document, String> {
    validate_id(&id)?;
    let db_path = db_path(&app)?;
    db::get_document(&db_path, &id).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_document(app: tauri::AppHandle, id: String, content: String) -> Result<(), String> {
    validate_id(&id)?;
    let db_path = db_path(&app)?;
    db::update_document(&db_path, &id, &content).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_document_with_template(
    app: tauri::AppHandle,
    title: String,
    template_id: Option<String>,
    resume_data: Option<String>,
    initial_content: Option<String>,
) -> Result<Document, String> {
    let db_path = db_path(&app)?;
    db::create_document_with_template(&db_path, title, template_id, resume_data, initial_content)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn update_document_full(
    app: tauri::AppHandle,
    id: String,
    content: String,
    template_id: Option<String>,
    resume_data: Option<String>,
) -> Result<(), String> {
    validate_id(&id)?;
    let db_path = db_path(&app)?;
    db::update_document_full(
        &db_path,
        &id,
        &content,
        template_id.as_deref(),
        resume_data.as_deref(),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_all_templates(app: tauri::AppHandle) -> Result<Vec<Template>, String> {
    let db_path = db_path(&app)?;
    db::get_all_templates(&db_path).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_template(app: tauri::AppHandle, id: String) -> Result<Template, String> {
    let db_path = db_path(&app)?;
    db::get_template(&db_path, &id).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_template(
    app: tauri::AppHandle,
    name: String,
    description: String,
    content: String,
    pdf_spec: Option<String>,
) -> Result<Template, String> {
    let db_path = db_path(&app)?;
    db::create_template_with_pdf_spec(&db_path, name, description, content, pdf_spec)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn update_template_pdf_spec(
    app: tauri::AppHandle,
    id: String,
    pdf_spec: String,
) -> Result<(), String> {
    pdf_engine::validate_pdf_spec(&pdf_spec)?;
    let db_path = db_path(&app)?;
    db::update_template_pdf_spec(&db_path, &id, &pdf_spec).map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => "Template not found".to_string(),
        other => other.to_string(),
    })
}

#[tauri::command]
fn delete_template(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let db_path = db_path(&app)?;
    db::delete_template(&db_path, &id).map_err(|e| match e {
        rusqlite::Error::StatementChangedRows(_) => "Built-in templates cannot be deleted".to_string(),
        rusqlite::Error::QueryReturnedNoRows => "Template not found".to_string(),
        other => other.to_string(),
    })
}

#[tauri::command]
fn delete_document(app: tauri::AppHandle, id: String) -> Result<(), String> {
    validate_id(&id)?;
    db::delete_document(&db_path(&app)?, &id).map_err(|e| e.to_string())?;
    latex::forget_document(&id);
    latex::remove_temp_files(&temp_dir(&app)?, &id);
    Ok(())
}

/// Runs off the main thread so a long (or runaway) pdflatex never freezes the UI.
#[tauri::command]
async fn compile_latex(app: tauri::AppHandle, id: String, content: String) -> Result<CompilationResult, String> {
    validate_id(&id)?;
    let temp_dir = temp_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let bin = latex::detect_pdflatex(false).ok_or_else(|| {
            "pdflatex was not found. Install a LaTeX distribution (MiKTeX, MacTeX or TeX Live) and make sure pdflatex is in PATH.".to_string()
        })?;
        match latex::compile(&bin, &temp_dir, &id, &content, latex::COMPILE_TIMEOUT) {
            Ok(result) => Ok(result),
            Err(err_str) => Ok(CompilationResult {
                success: false,
                pdf_path: None,
                errors: vec![latex::latex_error_for_compile_failure(&err_str)],
            }),
        }
    })
    .await
    .map_err(|e| format!("Compilation task failed: {}", e))?
}

/// Renders a PDF directly with the built-in Rust PDF engine without requiring LaTeX.
#[tauri::command]
async fn compile_builtin_pdf(
    app: tauri::AppHandle,
    id: String,
    pdf_spec: String,
    resume_data: String,
) -> Result<CompilationResult, String> {
    validate_id(&id)?;
    let temp_dir = temp_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        latex::forget_document(&id);
        pdf_engine::compile(&temp_dir, &id, &pdf_spec, &resume_data)
    })
    .await
    .map_err(|e| format!("Built-in PDF compilation task failed: {}", e))
}

/// Save dialogs on some Linux desktops don't append the filter's extension.
fn with_pdf_extension(destination: &str) -> PathBuf {
    let path = PathBuf::from(destination);
    let is_pdf = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"));
    if is_pdf {
        path
    } else {
        PathBuf::from(format!("{}.pdf", destination))
    }
}

#[tauri::command]
fn export_pdf(app: tauri::AppHandle, id: String, destination: String) -> Result<(), String> {
    validate_id(&id)?;
    let source_pdf = temp_dir(&app)?.join(format!("{}.pdf", id));

    if !source_pdf.exists() {
        return Err("PDF not found. Please compile first.".to_string());
    }

    fs::copy(&source_pdf, with_pdf_extension(&destination))
        .map_err(|e| format!("Failed to export PDF: {}", e))?;

    Ok(())
}

fn read_compiled_pdf(temp_dir: &std::path::Path, id: &str) -> Result<String, String> {
    validate_id(id)?;
    let pdf = temp_dir.join(format!("{}.pdf", id));
    let bytes = fs::read(&pdf).map_err(|e| format!("Failed to read compiled PDF: {}", e))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Returns the compiled PDF for a document as base64. Takes a document id
/// rather than a path so the webview can't use it to read arbitrary files.
#[tauri::command]
fn read_pdf_bytes(app: tauri::AppHandle, id: String) -> Result<String, String> {
    read_compiled_pdf(&temp_dir(&app)?, &id)
}

#[tauri::command]
async fn check_latex_installed() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| latex::detect_pdflatex(true).is_some())
        .await
        .map_err(|e| e.to_string())
}

static TEX_INSTALL_RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Serialize)]
struct TexStatus {
    installed: bool,
    kind: Option<String>,
    platform: String,
    linux_command: Option<tex_setup::InstallCommand>,
    binary_path: Option<String>,
    version_text: Option<String>,
    xelatex_available: bool,
    probe_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct TexInstallProgress {
    phase: String,
    message: String,
}

fn tex_status_from_probe(
    probe: latex::ProbeResult,
    linux_command: Option<tex_setup::InstallCommand>,
) -> TexStatus {
    TexStatus {
        installed: probe.binary.is_some(),
        kind: probe
            .binary
            .as_ref()
            .map(|b| if b.is_miktex { "miktex" } else { "texlive" }.to_string()),
        platform: match std::env::consts::OS {
            "windows" => "windows",
            "macos" => "macos",
            _ => "linux",
        }
        .to_string(),
        linux_command,
        binary_path: probe.binary_path,
        version_text: probe.version_text,
        xelatex_available: probe.xelatex_available,
        probe_error: probe.probe_error,
    }
}

fn verify_install_diagnostics(
    probe: &latex::ProbeResult,
    install_dir: &std::path::Path,
) -> tex_setup::SetupDiagnostics {
    let mut raw_parts = Vec::new();
    if let Some(path) = &probe.binary_path {
        raw_parts.push(format!("Detected path: {}", path));
    }
    if let Some(err) = &probe.probe_error {
        raw_parts.push(format!("Probe error: {}", err));
    }
    let raw_output = if raw_parts.is_empty() {
        format!(
            "pdflatex.exe was not found under {} or on PATH.",
            install_dir.display()
        )
    } else {
        raw_parts.join("\n")
    };

    let probable_cause = if let Some(err) = &probe.probe_error {
        format!(
            "MiKTeX finished installing, but pdflatex.exe failed verification: {}",
            err
        )
    } else {
        "MiKTeX finished installing, but Vitae couldn't find a working pdflatex.exe yet."
            .to_string()
    };

    let mut solutions = Vec::new();
    if let Some(err) = &probe.probe_error {
        solutions.push(err.clone());
    }
    solutions.push(
        "Click Check again in Setup — MiKTeX may just be finishing background configuration."
            .to_string(),
    );
    solutions.push(
        "Open MiKTeX Console from the Start menu, run Updates -> Check for updates, then click Check again."
            .to_string(),
    );
    solutions.push(
        "Or switch to Built-in PDF anytime to export resumes without MiKTeX.".to_string(),
    );

    tex_setup::SetupDiagnostics {
        phase: "verify".to_string(),
        exit_code: None,
        command: probe.binary_path.clone().unwrap_or_else(|| {
            install_dir
                .join("miktex")
                .join("bin")
                .join("x64")
                .join("pdflatex.exe")
                .display()
                .to_string()
        }),
        raw_output,
        probable_cause,
        solutions,
        can_retry_auto: false,
    }
}

fn serialize_setup_diagnostics(diag: &tex_setup::SetupDiagnostics) -> String {
    serde_json::to_string(diag).unwrap_or_else(|_| diag.probable_cause.clone())
}

/// Re-detects LaTeX (so a fresh install is picked up without restarting Vitae)
/// and reports what the setup guide should offer on this OS.
#[tauri::command]
async fn get_tex_status() -> Result<TexStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let probe = latex::detect_pdflatex_detailed(true);
        let linux_command = if cfg!(target_os = "linux") {
            let os_release = fs::read_to_string("/etc/os-release").unwrap_or_default();
            tex_setup::linux_install_command(&os_release, &tex_setup::on_path)
        } else {
            None
        };
        tex_status_from_probe(probe, linux_command)
    })
    .await
    .map_err(|e| e.to_string())
}

/// One-click MiKTeX install for the current Windows user. Progress is sent as
/// `tex-install-progress` events.
#[tauri::command]
async fn install_miktex(app: tauri::AppHandle, package_set: String) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("One-click installation is only available on Windows.".into());
    }
    if TEX_INSTALL_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("An installation is already running.".into());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .ok_or_else(|| {
                let diag = tex_setup::SetupDiagnostics {
                    phase: "setup".to_string(),
                    exit_code: None,
                    command: "env::var_os(\"LOCALAPPDATA\")".to_string(),
                    raw_output: "LOCALAPPDATA environment variable is not set.".to_string(),
                    probable_cause: "Couldn't find your Windows user folder (%LOCALAPPDATA%)."
                        .to_string(),
                    solutions: vec![
                        "Use the Manual Install option below (download from miktex.org/download)."
                            .to_string(),
                        "Or switch to Built-in PDF immediately.".to_string(),
                    ],
                    can_retry_auto: false,
                };
                serialize_setup_diagnostics(&diag)
            })?;
        let work_dir = std::env::temp_dir().join("vitae-miktex-setup");
        let install_dir = tex_setup::miktex_install_dir(&local);
        let emit = |phase: &str, message: &str| {
            let _ = app.emit_all(
                "tex-install-progress",
                TexInstallProgress {
                    phase: phase.to_string(),
                    message: message.to_string(),
                },
            );
        };
        tex_setup::install_miktex_with_diagnostics(&package_set, &work_dir, &install_dir, &emit)
            .map_err(|diag| serialize_setup_diagnostics(&diag))?;

        let probe = latex::detect_pdflatex_detailed(true);
        if probe.binary.is_none() {
            let diag = verify_install_diagnostics(&probe, &install_dir);
            return Err(serialize_setup_diagnostics(&diag));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    TEX_INSTALL_RUNNING.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
fn get_app_data_dir(app: tauri::AppHandle) -> Result<String, String> {
    Ok(app_data_dir(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
async fn get_tex_overview() -> Result<tex_setup::TexOverview, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let bin = latex::detect_pdflatex(false).ok_or_else(|| "LaTeX isn't installed yet.".to_string())?;
        tex_setup::overview(&bin)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn remove_tex_package(name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bin = latex::detect_pdflatex(false).ok_or_else(|| "LaTeX isn't installed yet.".to_string())?;
        tex_setup::remove_package(&bin, &name)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn db_error(e: rusqlite::Error) -> String {
    match e {
        rusqlite::Error::InvalidParameterName(message) => message,
        rusqlite::Error::QueryReturnedNoRows => "That entry no longer exists.".to_string(),
        other => other.to_string(),
    }
}

#[tauri::command]
fn get_person(app: tauri::AppHandle) -> Result<Option<String>, String> {
    db::get_person(&db_path(&app)?).map_err(db_error)
}

#[tauri::command]
fn save_person(app: tauri::AppHandle, data: String) -> Result<(), String> {
    db::save_person(&db_path(&app)?, &data).map_err(db_error)
}

#[tauri::command]
fn list_library_items(app: tauri::AppHandle) -> Result<Vec<LibraryItem>, String> {
    db::list_library_items(&db_path(&app)?).map_err(db_error)
}

#[tauri::command]
fn save_library_item(
    app: tauri::AppHandle,
    id: Option<String>,
    kind: String,
    data: String,
) -> Result<LibraryItem, String> {
    if let Some(id) = &id {
        validate_id(id)?;
    }
    db::save_library_item(&db_path(&app)?, id, &kind, &data).map_err(db_error)
}

#[tauri::command]
fn delete_library_item(app: tauri::AppHandle, id: String) -> Result<(), String> {
    validate_id(&id)?;
    db::delete_library_item(&db_path(&app)?, &id).map_err(db_error)
}

#[tauri::command]
fn list_profiles(app: tauri::AppHandle) -> Result<Vec<Profile>, String> {
    db::list_profiles(&db_path(&app)?).map_err(db_error)
}

#[tauri::command]
fn save_profile(app: tauri::AppHandle, id: Option<String>, name: String, data: String) -> Result<Profile, String> {
    if let Some(id) = &id {
        validate_id(id)?;
    }
    db::save_profile(&db_path(&app)?, id, &name, &data).map_err(db_error)
}

#[tauri::command]
fn delete_profile(app: tauri::AppHandle, id: String) -> Result<(), String> {
    validate_id(&id)?;
    db::delete_profile(&db_path(&app)?, &id).map_err(db_error)
}

fn ai_settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("ai_settings.json"))
}

#[derive(Debug, Serialize)]
struct AiModels {
    provider: String,
    provider_name: String,
    models: Vec<ai::ModelInfo>,
}

fn models_view(provider: ai::Provider, models: Vec<ai::ModelInfo>) -> AiModels {
    AiModels {
        provider: serde_json::to_value(provider).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default(),
        provider_name: provider.label().to_string(),
        models,
    }
}

#[tauri::command]
fn ai_get_settings(app: tauri::AppHandle) -> Result<ai::AiSettingsView, String> {
    Ok(ai::load_settings(&ai_settings_path(&app)?).view())
}

/// Checks a key and lists the models it can use. Nothing is saved yet.
#[tauri::command]
async fn ai_validate_key(api_key: String) -> Result<AiModels, String> {
    let key = ai::clean_key(&api_key)?;
    let provider = ai::detect_provider(&key)
        .ok_or("Vitae supports Anthropic keys (sk-ant-…), OpenAI keys (sk-…) and Google Gemini keys (AIza…).")?;
    Ok(models_view(provider, ai::fetch_models(provider, &key).await?))
}

/// Lists models for the saved key, so the model can be changed without re-entering it.
#[tauri::command]
async fn ai_list_models(app: tauri::AppHandle) -> Result<AiModels, String> {
    let settings = ai::load_settings(&ai_settings_path(&app)?);
    let (Some(provider), Some(key)) = (settings.provider, settings.api_key) else {
        return Err("No API key is saved.".into());
    };
    Ok(models_view(provider, ai::fetch_models(provider, &key).await?))
}

/// Saves the key (when given) and the chosen model.
#[tauri::command]
fn ai_save_settings(app: tauri::AppHandle, api_key: Option<String>, model: String) -> Result<ai::AiSettingsView, String> {
    let model = model.trim().to_string();
    if model.is_empty() || model.len() > 100 || !model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':')) {
        return Err("Choose a model.".into());
    }
    let path = ai_settings_path(&app)?;
    let mut settings = ai::load_settings(&path);
    if let Some(key) = api_key {
        let key = ai::clean_key(&key)?;
        settings.provider = Some(ai::detect_provider(&key).ok_or("That key isn't from a supported provider.")?);
        settings.api_key = Some(key);
    }
    if settings.api_key.is_none() {
        return Err("Enter an API key first.".into());
    }
    settings.model = Some(model);
    ai::save_settings(&path, &settings)?;
    Ok(settings.view())
}

#[tauri::command]
fn ai_clear_settings(app: tauri::AppHandle) -> Result<(), String> {
    ai::clear_settings(&ai_settings_path(&app)?)
}

/// Rewrites the given bullets for a job. Only called when the user asks for AI help.
#[tauri::command]
async fn ai_rewrite(
    app: tauri::AppHandle,
    job_text: String,
    role: Option<String>,
    items: Vec<ai::RewriteItem>,
) -> Result<Vec<ai::RewriteItem>, String> {
    let settings = ai::load_settings(&ai_settings_path(&app)?);
    let (Some(provider), Some(key), Some(model)) = (settings.provider, settings.api_key, settings.model) else {
        return Err("Set up an AI key in Settings first.".into());
    };
    ai::rewrite(provider, &key, &model, &job_text, role.as_deref(), &items).await
}

fn get_update_endpoint(channel: &str) -> &'static str {
    if channel.eq_ignore_ascii_case("beta") {
        "https://github.com/TheJonathanC/vitae/releases/download/latest-beta/latest-beta.json"
    } else {
        "https://github.com/TheJonathanC/vitae/releases/latest/download/latest.json"
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct UpdateCheckResponse {
    should_update: bool,
    version: Option<String>,
    date: Option<String>,
    body: Option<String>,
    download_url: Option<String>,
}

#[tauri::command]
async fn check_update_custom(
    app: tauri::AppHandle,
    channel: String,
    state: tauri::State<'_, UpdateState>,
) -> Result<UpdateCheckResponse, String> {
    let endpoint = get_update_endpoint(&channel);
    let urls = [endpoint.to_string()];
    let builder = tauri::updater::builder(app).endpoints(&urls);
    let update = match builder.check().await {
        Ok(u) => u,
        Err(e) => {
            let err_str = e.to_string();
            if err_str.contains("Could not fetch a valid release JSON") {
                return Err(format!(
                    "Could not fetch release manifest from {}. (Manifest may not yet be published for this channel)",
                    endpoint
                ));
            }
            return Err(err_str);
        }
    };
    
    if update.is_update_available() {
        let resp = UpdateCheckResponse {
            should_update: true,
            version: Some(update.latest_version().to_string()),
            date: update.date().map(|d| d.to_string()),
            body: update.body().map(|b| b.to_string()),
            download_url: None,
        };
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(update);
        }
        Ok(resp)
    } else {
        if let Ok(mut guard) = state.0.lock() {
            *guard = None;
        }
        Ok(UpdateCheckResponse {
            should_update: false,
            version: None,
            date: None,
            body: None,
            download_url: None,
        })
    }
}

#[tauri::command]
async fn install_update_custom(
    app: tauri::AppHandle,
    channel: String,
    state: tauri::State<'_, UpdateState>,
) -> Result<(), String> {
    let cached_update = state
        .0
        .lock()
        .map_err(|e| format!("Failed to lock update state: {}", e))?
        .take();

    let update = match cached_update {
        Some(u) => u,
        None => {
            let endpoint = get_update_endpoint(&channel);
            let urls = [endpoint.to_string()];
            let builder = tauri::updater::builder(app).endpoints(&urls);
            builder.check().await.map_err(|e| e.to_string())?
        }
    };

    if update.is_update_available() {
        update.download_and_install().await.map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err("No update available to install".to_string())
    }
}

fn main() {
    tauri::Builder::default()
        .manage(UpdateState(std::sync::Mutex::new(None)))
        .setup(|app| {
            // Initialize database
            let app_data_dir = app
                .path_resolver()
                .app_data_dir()
                .expect("Failed to get app data dir");
            
            fs::create_dir_all(&app_data_dir).expect("Failed to create app data directory");
            
            let db_path = app_data_dir.join("vitae.db");
            init_database(&db_path).expect("Failed to initialize database");
            
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_all_documents,
            create_document,
            create_document_with_template,
            get_document,
            update_document,
            update_document_full,
            delete_document,
            compile_latex,
            compile_builtin_pdf,
            export_pdf,
            read_pdf_bytes,
            check_latex_installed,
            get_tex_status,
            install_miktex,
            get_app_data_dir,
            get_tex_overview,
            remove_tex_package,
            check_update_custom,
            install_update_custom,
            get_all_templates,
            get_template,
            create_template,
            update_template_pdf_spec,
            delete_template,
            ai_get_settings,
            ai_validate_key,
            ai_list_models,
            ai_save_settings,
            ai_clear_settings,
            ai_rewrite,
            get_person,
            save_person,
            list_library_items,
            save_library_item,
            delete_library_item,
            list_profiles,
            save_profile,
            delete_profile
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_id() {
        assert!(validate_id("a1a2a3a4-b1b2-c1c2-d1d2-d3d4d5d6d7d8").is_ok());
        assert!(validate_id("../../etc/passwd").is_err());
        assert!(validate_id("not-a-uuid").is_err());
        assert!(validate_id("").is_err());
    }

    #[test]
    fn test_get_update_endpoint() {
        assert_eq!(
            get_update_endpoint("beta"),
            "https://github.com/TheJonathanC/vitae/releases/download/latest-beta/latest-beta.json"
        );
        assert_eq!(
            get_update_endpoint("BETA"),
            "https://github.com/TheJonathanC/vitae/releases/download/latest-beta/latest-beta.json"
        );
        assert_eq!(
            get_update_endpoint("stable"),
            "https://github.com/TheJonathanC/vitae/releases/latest/download/latest.json"
        );
        assert_eq!(
            get_update_endpoint("other"),
            "https://github.com/TheJonathanC/vitae/releases/latest/download/latest.json"
        );
    }

    #[test]
    fn test_with_pdf_extension() {
        assert_eq!(with_pdf_extension("/home/me/resume"), PathBuf::from("/home/me/resume.pdf"));
        assert_eq!(with_pdf_extension("/home/me/resume.PDF"), PathBuf::from("/home/me/resume.PDF"));
        assert_eq!(with_pdf_extension("C:/out/cv.pdf"), PathBuf::from("C:/out/cv.pdf"));
    }

    #[test]
    fn test_read_compiled_pdf_rejects_paths() {
        let dir = std::env::temp_dir();
        assert!(read_compiled_pdf(&dir, "../../etc/passwd").is_err());
        assert!(read_compiled_pdf(&dir, "/etc/passwd").is_err());
    }

    #[test]
    fn test_read_compiled_pdf_success() {
        let dir = std::env::temp_dir();
        let id = uuid::Uuid::new_v4().to_string();
        let file = dir.join(format!("{}.pdf", id));
        std::fs::write(&file, b"%PDF-1.4 sample content").unwrap();
        let encoded = read_compiled_pdf(&dir, &id).unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD.decode(encoded).unwrap(),
            b"%PDF-1.4 sample content"
        );
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn test_read_compiled_pdf_missing() {
        let id = uuid::Uuid::new_v4().to_string();
        assert!(read_compiled_pdf(&std::env::temp_dir(), &id).is_err());
    }

    #[test]
    fn test_tex_status_from_probe_populates_all_fields() {
        let probe = latex::ProbeResult {
            binary: Some(latex::LatexBinary {
                path: PathBuf::from(r"C:\MiKTeX\miktex\bin\x64\pdflatex.exe"),
                is_miktex: true,
            }),
            binary_path: Some(r"C:\MiKTeX\miktex\bin\x64\pdflatex.exe".to_string()),
            version_text: Some("MiKTeX-pdfTeX 4.18".to_string()),
            xelatex_available: true,
            probe_error: None,
        };
        let status = tex_status_from_probe(probe, None);
        assert!(status.installed);
        assert_eq!(status.kind.as_deref(), Some("miktex"));
        assert_eq!(
            status.binary_path.as_deref(),
            Some(r"C:\MiKTeX\miktex\bin\x64\pdflatex.exe")
        );
        assert_eq!(status.version_text.as_deref(), Some("MiKTeX-pdfTeX 4.18"));
        assert!(status.xelatex_available);
        assert!(status.probe_error.is_none());
    }

    #[test]
    fn test_verify_install_diagnostics_includes_probe_error() {
        let probe = latex::ProbeResult {
            binary: None,
            binary_path: Some(r"C:\MiKTeX\miktex\bin\x64\pdflatex.exe".to_string()),
            version_text: None,
            xelatex_available: false,
            probe_error: Some("initexmf --dump required".to_string()),
        };
        let diag = verify_install_diagnostics(&probe, std::path::Path::new(r"C:\MiKTeX"));
        assert_eq!(diag.phase, "verify");
        assert!(diag.probable_cause.contains("initexmf --dump required"));
        assert!(diag.solutions.iter().any(|s| s.contains("initexmf --dump required")));
        let json = serialize_setup_diagnostics(&diag);
        let parsed: tex_setup::SetupDiagnostics = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.phase, "verify");
    }
}
