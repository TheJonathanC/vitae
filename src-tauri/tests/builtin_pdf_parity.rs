#[path = "../src/latex.rs"]
#[allow(dead_code)]
mod latex;

#[path = "../src/pdf_engine.rs"]
#[allow(dead_code)]
mod pdf_engine;

use std::fs;
use std::path::PathBuf;

const SPEC_MODERN: &str = include_str!("../templates/modern.pdfspec.json");
const SPEC_CLASSIC: &str = include_str!("../templates/classic.pdfspec.json");
const SPEC_MINIMAL: &str = include_str!("../templates/minimal.pdfspec.json");

fn fallback_resume_data_json() -> String {
    r#"{
        "personal": {
            "name": "Alex Morgan",
            "title": "Senior Software Engineer",
            "email": "alex.morgan@example.com",
            "phone": "+1 (555) 234-5678",
            "location": "San Francisco, CA",
            "website": "https://alexmorgan.dev",
            "linkedin": "linkedin.com/in/alexmorgan",
            "github": "github.com/alexmorgan",
            "summary": "Experienced software engineer building reliable systems."
        },
        "experience": [
            {
                "id": "exp-1",
                "role": "Senior Software Engineer",
                "company": "Acme Corp",
                "location": "San Francisco, CA",
                "startDate": "2021",
                "endDate": "Present",
                "bullets": ["Designed distributed services with high reliability and offline-first tooling."]
            }
        ],
        "education": [
            {
                "id": "edu-1",
                "degree": "B.S. in Computer Science",
                "institution": "State University",
                "location": "Berkeley, CA",
                "startDate": "2015",
                "endDate": "2019",
                "details": "GPA 3.9/4.0"
            }
        ],
        "projects": [
            {
                "id": "proj-1",
                "name": "Vitae",
                "technologies": "Rust, TypeScript",
                "link": "github.com/alexmorgan/vitae",
                "bullets": ["Built a dual-PDF resume editor."]
            }
        ],
        "skills": [
            {
                "id": "skill-1",
                "category": "Languages",
                "skills": "Rust, TypeScript, Python"
            }
        ],
        "customSections": []
    }"#
    .to_string()
}

#[test]
fn compile_builtin_pdfs_for_parity() {
    let custom_dir = std::env::var_os("VITAE_PARITY_OUT_DIR").map(PathBuf::from);
    let own_temp = custom_dir.is_none();
    let out_dir = custom_dir.unwrap_or_else(|| {
        std::env::temp_dir().join(format!("vitae_parity_{}", uuid::Uuid::new_v4()))
    });
    fs::create_dir_all(&out_dir).expect("create parity output directory");

    let resume_json = std::env::var("VITAE_PARITY_RESUME_DATA_JSON")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(fallback_resume_data_json);

    for (id, spec) in [
        ("modern", SPEC_MODERN),
        ("classic", SPEC_CLASSIC),
        ("minimal", SPEC_MINIMAL),
    ] {
        let res = pdf_engine::compile(&out_dir, id, spec, &resume_json);
        assert!(res.success, "pdf_engine::compile failed for {}: {:?}", id, res.errors);
        let pdf_path = PathBuf::from(res.pdf_path.expect("pdf_path present"));
        let bytes = fs::read(&pdf_path).expect("read generated PDF");
        assert!(bytes.starts_with(b"%PDF-"), "{} missing %PDF- header", id);
    }

    if own_temp {
        let _ = fs::remove_dir_all(&out_dir);
    }
}
