use crate::latex::{self, CompilationResult, LatexError};
use krilla::color::rgb;
use krilla::geom::{PathBuilder, Point, Rect};
use krilla::action::LinkAction;
use krilla::annotation::{Annotation, LinkAnnotation, Target};
use krilla::num::NormalizedF32;
use krilla::page::PageSettings;
use krilla::paint::{Fill, FillRule, Stroke};
use krilla::text::{Font, GlyphId, KrillaGlyph};
use krilla::{Data, Document};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use ttf_parser::Face;

// ---------------------------------------------------------------------------
// Embedded GUST Latin Modern OTF Fonts
// ---------------------------------------------------------------------------

const LM_ROMAN_REGULAR_BYTES: &[u8] = include_bytes!("../fonts/lmroman10-regular.otf");
const LM_ROMAN_BOLD_BYTES: &[u8] = include_bytes!("../fonts/lmroman10-bold.otf");
const LM_ROMAN_ITALIC_BYTES: &[u8] = include_bytes!("../fonts/lmroman10-italic.otf");
const LM_ROMAN_BOLD_ITALIC_BYTES: &[u8] = include_bytes!("../fonts/lmroman10-bolditalic.otf");
const LM_ROMAN_CAPS_BYTES: &[u8] = include_bytes!("../fonts/lmromancaps10-regular.otf");
const LM_SANS_REGULAR_BYTES: &[u8] = include_bytes!("../fonts/lmsans10-regular.otf");
const LM_SANS_BOLD_BYTES: &[u8] = include_bytes!("../fonts/lmsans10-bold.otf");
const LM_SANS_OBLIQUE_BYTES: &[u8] = include_bytes!("../fonts/lmsans10-oblique.otf");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum FontSlot {
    RomanRegular,
    RomanBold,
    RomanItalic,
    RomanBoldItalic,
    RomanCaps,
    SansRegular,
    SansBold,
    SansOblique,
}

impl FontSlot {
    fn bytes(self) -> &'static [u8] {
        match self {
            FontSlot::RomanRegular => LM_ROMAN_REGULAR_BYTES,
            FontSlot::RomanBold => LM_ROMAN_BOLD_BYTES,
            FontSlot::RomanItalic => LM_ROMAN_ITALIC_BYTES,
            FontSlot::RomanBoldItalic => LM_ROMAN_BOLD_ITALIC_BYTES,
            FontSlot::RomanCaps => LM_ROMAN_CAPS_BYTES,
            FontSlot::SansRegular => LM_SANS_REGULAR_BYTES,
            FontSlot::SansBold => LM_SANS_BOLD_BYTES,
            FontSlot::SansOblique => LM_SANS_OBLIQUE_BYTES,
        }
    }
}

struct FontPack {
    roman_regular: Font,
    roman_bold: Font,
    roman_italic: Font,
    roman_bold_italic: Font,
    roman_caps: Font,
    sans_regular: Font,
    sans_bold: Font,
    sans_oblique: Font,
}

static FONT_PACK: OnceLock<FontPack> = OnceLock::new();

fn font_pack() -> &'static FontPack {
    FONT_PACK.get_or_init(|| FontPack {
        roman_regular: Font::new(Data::from(LM_ROMAN_REGULAR_BYTES), 0)
            .expect("embedded lmroman10-regular.otf"),
        roman_bold: Font::new(Data::from(LM_ROMAN_BOLD_BYTES), 0)
            .expect("embedded lmroman10-bold.otf"),
        roman_italic: Font::new(Data::from(LM_ROMAN_ITALIC_BYTES), 0)
            .expect("embedded lmroman10-italic.otf"),
        roman_bold_italic: Font::new(Data::from(LM_ROMAN_BOLD_ITALIC_BYTES), 0)
            .expect("embedded lmroman10-bolditalic.otf"),
        roman_caps: Font::new(Data::from(LM_ROMAN_CAPS_BYTES), 0)
            .expect("embedded lmromancaps10-regular.otf"),
        sans_regular: Font::new(Data::from(LM_SANS_REGULAR_BYTES), 0)
            .expect("embedded lmsans10-regular.otf"),
        sans_bold: Font::new(Data::from(LM_SANS_BOLD_BYTES), 0)
            .expect("embedded lmsans10-bold.otf"),
        sans_oblique: Font::new(Data::from(LM_SANS_OBLIQUE_BYTES), 0)
            .expect("embedded lmsans10-oblique.otf"),
    })
}

impl FontPack {
    fn get(&self, slot: FontSlot) -> &Font {
        match slot {
            FontSlot::RomanRegular => &self.roman_regular,
            FontSlot::RomanBold => &self.roman_bold,
            FontSlot::RomanItalic => &self.roman_italic,
            FontSlot::RomanBoldItalic => &self.roman_bold_italic,
            FontSlot::RomanCaps => &self.roman_caps,
            FontSlot::SansRegular => &self.sans_regular,
            FontSlot::SansBold => &self.sans_bold,
            FontSlot::SansOblique => &self.sans_oblique,
        }
    }
}

// ---------------------------------------------------------------------------
// PdfTemplateSpec & ResumeData Contracts (SPEC.md §3.3)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PdfPageSize {
    #[default]
    A4,
    Letter,
}

impl PdfPageSize {
    fn dimensions_pt(self) -> (f32, f32) {
        match self {
            PdfPageSize::A4 => (595.28, 841.89),
            PdfPageSize::Letter => (612.0, 792.0),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PdfFontFamily {
    #[default]
    Serif,
    Sans,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum PdfSizeToken {
    Huge,
    HugeSmall,
    Large2,
    Large1,
    Large,
    #[default]
    Normal,
    Small,
    Footnote,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PdfAlign {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PdfVarMode {
    #[default]
    Text,
    Url,
    Absurl,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfMargins {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
}

impl Default for PdfMargins {
    fn default() -> Self {
        Self {
            top: 36.0,
            right: 36.0,
            bottom: 36.0,
            left: 36.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfPageSpec {
    pub size: PdfPageSize,
    pub margins: PdfMargins,
}

impl Default for PdfPageSpec {
    fn default() -> Self {
        Self {
            size: PdfPageSize::A4,
            margins: PdfMargins::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfTypographyScale {
    pub huge: f32,
    pub huge_small: f32,
    pub large2: f32,
    pub large1: f32,
    pub large: f32,
    pub normal: f32,
    pub small: f32,
    pub footnote: f32,
}

impl Default for PdfTypographyScale {
    fn default() -> Self {
        Self {
            huge: 24.88,
            huge_small: 20.74,
            large2: 17.28,
            large1: 14.4,
            large: 12.0,
            normal: 10.95,
            small: 10.0,
            footnote: 9.0,
        }
    }
}

impl PdfTypographyScale {
    fn resolve(&self, token: PdfSizeToken) -> f32 {
        match token {
            PdfSizeToken::Huge => self.huge,
            PdfSizeToken::HugeSmall => self.huge_small,
            PdfSizeToken::Large2 => self.large2,
            PdfSizeToken::Large1 => self.large1,
            PdfSizeToken::Large => self.large,
            PdfSizeToken::Normal => self.normal,
            PdfSizeToken::Small => self.small,
            PdfSizeToken::Footnote => self.footnote,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfTypographySpec {
    pub font_family: PdfFontFamily,
    pub base_size_pt: f32,
    pub line_height: f32,
    pub paragraph_gap_pt: f32,
    pub scale: PdfTypographyScale,
}

impl Default for PdfTypographySpec {
    fn default() -> Self {
        Self {
            font_family: PdfFontFamily::Serif,
            base_size_pt: 11.0,
            line_height: 1.22,
            paragraph_gap_pt: 0.0,
            scale: PdfTypographyScale::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfColorSpec {
    pub text: String,
    pub link: String,
    pub rule: String,
}

impl Default for PdfColorSpec {
    fn default() -> Self {
        Self {
            text: "#000000".to_string(),
            link: "#0000FF".to_string(),
            rule: "#000000".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfSectionRuleSpec {
    pub enabled: bool,
    pub thickness_pt: f32,
    pub space_before_pt: f32,
    pub space_after_pt: f32,
}

impl Default for PdfSectionRuleSpec {
    fn default() -> Self {
        Self {
            enabled: true,
            thickness_pt: 0.4,
            space_before_pt: 2.0,
            space_after_pt: 4.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfSectionStyleSpec {
    pub heading_size: PdfSizeToken,
    pub bold: bool,
    pub small_caps: bool,
    pub uppercase: bool,
    pub align: PdfAlign,
    pub space_before_pt: f32,
    pub space_after_pt: f32,
    pub rule: PdfSectionRuleSpec,
}

impl Default for PdfSectionStyleSpec {
    fn default() -> Self {
        Self {
            heading_size: PdfSizeToken::Large,
            bold: false,
            small_caps: true,
            uppercase: false,
            align: PdfAlign::Left,
            space_before_pt: 8.0,
            space_after_pt: 4.0,
            rule: PdfSectionRuleSpec::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfListStyleSpec {
    pub bullet_char: String,
    pub indent_pt: f32,
    pub bullet_gap_pt: f32,
    pub item_gap_pt: f32,
    pub top_sep_pt: f32,
    pub font_size: Option<PdfSizeToken>,
}

impl Default for PdfListStyleSpec {
    fn default() -> Self {
        Self {
            bullet_char: "•".to_string(),
            indent_pt: 15.0,
            bullet_gap_pt: 5.0,
            item_gap_pt: 1.0,
            top_sep_pt: 1.0,
            font_size: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PdfInlineNode {
    #[serde(rename_all = "camelCase")]
    Text {
        #[serde(default)]
        value: String,
        #[serde(default)]
        bold: Option<bool>,
        #[serde(default)]
        italic: Option<bool>,
        #[serde(default)]
        small_caps: Option<bool>,
        #[serde(default)]
        underline: Option<bool>,
        #[serde(default)]
        uppercase: Option<bool>,
        #[serde(default)]
        font_size: Option<PdfSizeToken>,
        #[serde(default)]
        color: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Var {
        #[serde(default)]
        key: String,
        #[serde(default)]
        mode: Option<PdfVarMode>,
        #[serde(default)]
        bold: Option<bool>,
        #[serde(default)]
        italic: Option<bool>,
        #[serde(default)]
        small_caps: Option<bool>,
        #[serde(default)]
        underline: Option<bool>,
        #[serde(default)]
        uppercase: Option<bool>,
        #[serde(default)]
        font_size: Option<PdfSizeToken>,
        #[serde(default)]
        color: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Link {
        #[serde(default)]
        url: Vec<PdfInlineNode>,
        #[serde(default)]
        label: Vec<PdfInlineNode>,
        #[serde(default)]
        bold: Option<bool>,
        #[serde(default)]
        italic: Option<bool>,
        #[serde(default)]
        underline: Option<bool>,
        #[serde(default)]
        font_size: Option<PdfSizeToken>,
    },
    #[serde(rename_all = "camelCase")]
    InlineCond {
        #[serde(default)]
        key: String,
        #[serde(default)]
        inverted: Option<bool>,
        #[serde(default)]
        children: Vec<PdfInlineNode>,
    },
    LineBreak,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PdfBlockNode {
    #[serde(rename_all = "camelCase")]
    Header {
        #[serde(default)]
        align: PdfAlign,
        #[serde(default)]
        space_after_pt: Option<f32>,
        #[serde(default)]
        lines: Vec<PdfBlockNode>,
    },
    #[serde(rename_all = "camelCase")]
    Section {
        #[serde(default)]
        key: String,
        #[serde(default)]
        conditional_key: Option<String>,
        #[serde(default)]
        repeat_items: Option<bool>,
        #[serde(default)]
        item_spacing_pt: Option<f32>,
        #[serde(default)]
        body: Vec<PdfBlockNode>,
    },
    #[serde(rename_all = "camelCase")]
    Conditional {
        #[serde(default)]
        key: String,
        #[serde(default)]
        inverted: Option<bool>,
        #[serde(default)]
        children: Vec<PdfBlockNode>,
    },
    #[serde(rename_all = "camelCase")]
    Heading {
        #[serde(default)]
        content: Vec<PdfInlineNode>,
    },
    #[serde(rename_all = "camelCase")]
    Paragraph {
        #[serde(default)]
        align: Option<PdfAlign>,
        #[serde(default)]
        font_size: Option<PdfSizeToken>,
        #[serde(default)]
        space_before_pt: Option<f32>,
        #[serde(default)]
        space_after_pt: Option<f32>,
        #[serde(default)]
        runs: Vec<PdfInlineNode>,
    },
    #[serde(rename_all = "camelCase")]
    SplitRow {
        #[serde(default)]
        font_size: Option<PdfSizeToken>,
        #[serde(default)]
        space_before_pt: Option<f32>,
        #[serde(default)]
        space_after_pt: Option<f32>,
        #[serde(default)]
        left: Vec<PdfInlineNode>,
        #[serde(default)]
        right: Option<Vec<PdfInlineNode>>,
    },
    #[serde(rename_all = "camelCase")]
    Bullets {
        #[serde(default)]
        source_key: Option<String>,
        #[serde(default)]
        font_size: Option<PdfSizeToken>,
        #[serde(default)]
        static_items: Option<Vec<Vec<PdfInlineNode>>>,
    },
    #[serde(rename_all = "camelCase")]
    Spacer {
        #[serde(default)]
        height_pt: f32,
    },
    #[serde(rename_all = "camelCase")]
    Rule {
        #[serde(default)]
        thickness_pt: Option<f32>,
        #[serde(default)]
        space_before_pt: Option<f32>,
        #[serde(default)]
        space_after_pt: Option<f32>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfTemplateSpec {
    pub version: u32,
    pub page: PdfPageSpec,
    pub typography: PdfTypographySpec,
    pub colors: PdfColorSpec,
    pub section_style: PdfSectionStyleSpec,
    pub list_style: PdfListStyleSpec,
    pub blocks: Vec<PdfBlockNode>,
}

impl Default for PdfTemplateSpec {
    fn default() -> Self {
        Self {
            version: 1,
            page: PdfPageSpec::default(),
            typography: PdfTypographySpec::default(),
            colors: PdfColorSpec::default(),
            section_style: PdfSectionStyleSpec::default(),
            list_style: PdfListStyleSpec::default(),
            blocks: Vec::new(),
        }
    }
}

// ---------------------------------------------------------------------------
// ResumeData Serde Structs (src/types.ts)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumePersonalInfo {
    pub name: String,
    pub title: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub location: Option<String>,
    pub website: Option<String>,
    pub linkedin: Option<String>,
    pub github: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumeExperienceItem {
    pub id: String,
    pub role: String,
    pub company: String,
    pub location: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub bullets: Vec<String>,
    pub fields: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumeEducationItem {
    pub id: String,
    pub degree: String,
    pub institution: String,
    pub location: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub details: Option<String>,
    pub fields: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumeProjectItem {
    pub id: String,
    pub name: String,
    pub technologies: Option<String>,
    pub link: Option<String>,
    pub bullets: Vec<String>,
    pub fields: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumeSkillItem {
    pub id: String,
    pub category: String,
    pub skills: String,
    pub fields: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumeCustomSection {
    pub id: String,
    pub title: String,
    pub content: Option<String>,
    pub bullets: Option<Vec<String>>,
    pub fields: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumeListItem {
    pub id: String,
    pub fields: HashMap<String, String>,
    pub bullets: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResumeData {
    pub personal: ResumePersonalInfo,
    pub experience: Vec<ResumeExperienceItem>,
    pub education: Vec<ResumeEducationItem>,
    pub projects: Vec<ResumeProjectItem>,
    pub skills: Vec<ResumeSkillItem>,
    pub custom_sections: Option<Vec<ResumeCustomSection>>,
    pub custom_variables: Option<HashMap<String, String>>,
    pub custom_lists: Option<HashMap<String, Vec<ResumeListItem>>>,
    pub section_order: Option<Vec<String>>,
    pub source_edited_manually: Option<bool>,
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

pub fn validate_pdf_spec(pdf_spec: &str) -> Result<(), String> {
    let spec: PdfTemplateSpec =
        serde_json::from_str(pdf_spec).map_err(|e| format!("Invalid PDF template spec JSON: {}", e))?;
    validate_parsed_spec(&spec)
}

fn validate_parsed_spec(spec: &PdfTemplateSpec) -> Result<(), String> {
    if spec.version != 1 {
        return Err(format!("Unsupported PdfTemplateSpec version: {}", spec.version));
    }
    let (page_w, page_h) = spec.page.size.dimensions_pt();
    let m = &spec.page.margins;
    if m.left < 0.0 || m.right < 0.0 || m.top < 0.0 || m.bottom < 0.0 {
        return Err("Page margins must be non-negative.".to_string());
    }
    if m.left + m.right >= page_w || m.top + m.bottom >= page_h {
        return Err("Page margins leave no printable area.".to_string());
    }
    if !spec.typography.base_size_pt.is_finite() || spec.typography.base_size_pt <= 0.0 {
        return Err("typography.baseSizePt must be positive.".to_string());
    }
    if !spec.typography.line_height.is_finite() || spec.typography.line_height <= 0.0 {
        return Err("typography.lineHeight must be positive.".to_string());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Template Evaluation (templateEngine.ts Parity)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
enum ScopeVal {
    Str(String),
    Bullets(Vec<String>),
    Bool(bool),
}

impl ScopeVal {
    fn is_truthy(&self) -> bool {
        match self {
            ScopeVal::Str(s) => !s.is_empty(),
            ScopeVal::Bullets(v) => !v.is_empty(),
            ScopeVal::Bool(b) => *b,
        }
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            ScopeVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
}

struct Scope<'a> {
    vars: HashMap<String, ScopeVal>,
    parent: Option<&'a Scope<'a>>,
    isolated: bool,
}

impl<'a> Scope<'a> {
    fn lookup(&self, key: &str) -> Option<&ScopeVal> {
        let mut cur = Some(self);
        while let Some(s) = cur {
            if let Some(val) = s.vars.get(key) {
                return Some(val);
            }
            if s.isolated {
                return None;
            }
            cur = s.parent;
        }
        None
    }
}

fn is_alnum_underscore(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn normalize_absurl(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() {
        return String::new();
    }
    if has_url_scheme(clean) {
        clean.to_string()
    } else {
        format!("https://{}", clean.trim_start_matches('/'))
    }
}

fn has_url_scheme(s: &str) -> bool {
    let Some((scheme, _rest)) = s.split_once(':') else {
        return false;
    };
    let mut chars = scheme.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphabetic()
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
}

fn decompose_ligatures_and_clean(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\u{FB00}' => out.push_str("ff"),
            '\u{FB01}' => out.push_str("fi"),
            '\u{FB02}' => out.push_str("fl"),
            '\u{FB03}' => out.push_str("ffi"),
            '\u{FB04}' => out.push_str("ffl"),
            '\u{FB05}' => out.push_str("ft"),
            '\u{FB06}' => out.push_str("st"),
            '\u{00A0}' => out.push(' '),
            '\r' => {}
            _ => out.push(ch),
        }
    }
    out
}

fn format_scope_value(val: Option<&ScopeVal>, mode: PdfVarMode) -> String {
    let Some(raw) = val.and_then(|v| v.as_str()) else {
        return String::new();
    };
    match mode {
        PdfVarMode::Absurl => normalize_absurl(raw),
        PdfVarMode::Url => raw.trim().to_string(),
        PdfVarMode::Text => decompose_ligatures_and_clean(raw),
    }
}

fn entry_vars(
    fields: Option<&HashMap<String, String>>,
    bullets: Option<&[String]>,
    standard: &[(&str, &str)],
) -> HashMap<String, ScopeVal> {
    let mut map = HashMap::new();
    if let Some(f) = fields {
        for (k, v) in f {
            map.insert(k.clone(), ScopeVal::Str(v.clone()));
        }
    }
    for (k, v) in standard {
        map.insert((*k).to_string(), ScopeVal::Str((*v).to_string()));
    }
    let filtered: Vec<String> = bullets
        .unwrap_or(&[])
        .iter()
        .filter(|b| !b.trim().is_empty())
        .cloned()
        .collect();
    let has_highlights = !filtered.is_empty();
    map.insert("bullets".to_string(), ScopeVal::Bullets(filtered));
    map.insert("highlights".to_string(), ScopeVal::Bool(has_highlights));
    map
}

fn build_root_scope(data: &ResumeData) -> Scope<'static> {
    let mut vars = HashMap::new();
    if let Some(custom) = &data.custom_variables {
        for (k, v) in custom {
            vars.insert(k.clone(), ScopeVal::Str(v.clone()));
        }
    }
    let p = &data.personal;
    vars.insert("name".to_string(), ScopeVal::Str(p.name.clone()));
    vars.insert(
        "title".to_string(),
        ScopeVal::Str(p.title.clone().unwrap_or_default()),
    );
    vars.insert(
        "email".to_string(),
        ScopeVal::Str(p.email.clone().unwrap_or_default()),
    );
    vars.insert(
        "phone".to_string(),
        ScopeVal::Str(p.phone.clone().unwrap_or_default()),
    );
    vars.insert(
        "location".to_string(),
        ScopeVal::Str(p.location.clone().unwrap_or_default()),
    );
    vars.insert(
        "website".to_string(),
        ScopeVal::Str(p.website.clone().unwrap_or_default()),
    );
    vars.insert(
        "linkedin".to_string(),
        ScopeVal::Str(p.linkedin.clone().unwrap_or_default()),
    );
    vars.insert(
        "github".to_string(),
        ScopeVal::Str(p.github.clone().unwrap_or_default()),
    );
    vars.insert(
        "summary".to_string(),
        ScopeVal::Str(p.summary.clone().unwrap_or_default()),
    );

    Scope {
        vars,
        parent: None,
        isolated: false,
    }
}

fn build_lists(data: &ResumeData) -> HashMap<String, Vec<HashMap<String, ScopeVal>>> {
    let mut lists: HashMap<String, Vec<HashMap<String, ScopeVal>>> = HashMap::new();
    if let Some(custom_lists) = &data.custom_lists {
        for (key, items) in custom_lists {
            if !is_alnum_underscore(key) {
                continue;
            }
            lists.insert(
                key.clone(),
                items
                    .iter()
                    .map(|item| entry_vars(Some(&item.fields), Some(&item.bullets), &[]))
                    .collect(),
            );
        }
    }

    lists.insert(
        "experience".to_string(),
        data.experience
            .iter()
            .map(|item| {
                entry_vars(
                    item.fields.as_ref(),
                    Some(&item.bullets),
                    &[
                        ("role", &item.role),
                        ("company", &item.company),
                        ("location", item.location.as_deref().unwrap_or("")),
                        ("startDate", item.start_date.as_deref().unwrap_or("")),
                        ("endDate", item.end_date.as_deref().unwrap_or("")),
                    ],
                )
            })
            .collect(),
    );

    lists.insert(
        "education".to_string(),
        data.education
            .iter()
            .map(|item| {
                entry_vars(
                    item.fields.as_ref(),
                    None,
                    &[
                        ("institution", &item.institution),
                        ("degree", &item.degree),
                        ("location", item.location.as_deref().unwrap_or("")),
                        ("startDate", item.start_date.as_deref().unwrap_or("")),
                        ("endDate", item.end_date.as_deref().unwrap_or("")),
                        ("details", item.details.as_deref().unwrap_or("")),
                    ],
                )
            })
            .collect(),
    );

    lists.insert(
        "projects".to_string(),
        data.projects
            .iter()
            .map(|item| {
                entry_vars(
                    item.fields.as_ref(),
                    Some(&item.bullets),
                    &[
                        ("name", &item.name),
                        ("technologies", item.technologies.as_deref().unwrap_or("")),
                        ("link", item.link.as_deref().unwrap_or("")),
                    ],
                )
            })
            .collect(),
    );

    lists.insert(
        "skills".to_string(),
        data.skills
            .iter()
            .map(|item| {
                entry_vars(
                    item.fields.as_ref(),
                    None,
                    &[("category", &item.category), ("skills", &item.skills)],
                )
            })
            .collect(),
    );

    lists.insert(
        "customSections".to_string(),
        data.custom_sections
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(|item| {
                entry_vars(
                    item.fields.as_ref(),
                    item.bullets.as_deref(),
                    &[
                        ("title", &item.title),
                        ("content", item.content.as_deref().unwrap_or("")),
                    ],
                )
            })
            .collect(),
    );

    lists
}

fn canonical_section_key(key: &str) -> &str {
    if key == "customSections" {
        "custom"
    } else {
        key
    }
}

/// Reorders top-level `section` blocks matching `templateEngine.ts::reorderTemplateSections`.
fn reorder_blocks<'a>(
    blocks: &'a [PdfBlockNode],
    section_order: Option<&[String]>,
) -> Vec<&'a PdfBlockNode> {
    let Some(order) = section_order else {
        return blocks.iter().collect();
    };
    if order.is_empty() {
        return blocks.iter().collect();
    }

    let mut movable_keys: HashSet<&str> = ["experience", "education", "projects", "skills", "custom"]
        .into_iter()
        .collect();
    for k in order {
        if is_alnum_underscore(k) && k != "personal" && k != "customSections" {
            movable_keys.insert(k.as_str());
        }
    }

    let mut slot_indices = Vec::new();
    for (idx, block) in blocks.iter().enumerate() {
        if let PdfBlockNode::Section { key, .. } = block {
            if movable_keys.contains(canonical_section_key(key)) {
                slot_indices.push(idx);
            }
        }
    }

    if slot_indices.len() < 2 {
        return blocks.iter().collect();
    }

    let normalized_order: Vec<&str> = order
        .iter()
        .map(|s| canonical_section_key(s.as_str()))
        .filter(|s| *s != "personal")
        .collect();

    let mut reordered_sections: Vec<&'a PdfBlockNode> = Vec::with_capacity(slot_indices.len());
    let mut used = vec![false; slot_indices.len()];

    for wanted in &normalized_order {
        if let Some((pos, &block_idx)) = slot_indices
            .iter()
            .enumerate()
            .find(|(pos, &b_idx)| {
                !used[*pos]
                    && matches!(
                        &blocks[b_idx],
                        PdfBlockNode::Section { key, .. } if canonical_section_key(key) == *wanted
                    )
            })
        {
            used[pos] = true;
            reordered_sections.push(&blocks[block_idx]);
        }
    }

    for (pos, &block_idx) in slot_indices.iter().enumerate() {
        if !used[pos] {
            reordered_sections.push(&blocks[block_idx]);
        }
    }

    let mut out: Vec<&'a PdfBlockNode> = blocks.iter().collect();
    for (slot_pos, &block_idx) in slot_indices.iter().enumerate() {
        out[block_idx] = reordered_sections[slot_pos];
    }
    out
}

fn entry_scope<'a>(
    mut vars: HashMap<String, ScopeVal>,
    index: usize,
    count: usize,
    parent: &'a Scope<'a>,
) -> Scope<'a> {
    vars.insert("first".to_string(), ScopeVal::Bool(index == 0));
    vars.insert(
        "last".to_string(),
        ScopeVal::Bool(index + 1 == count),
    );
    Scope {
        vars,
        parent: Some(parent),
        isolated: true,
    }
}

fn heading_uses_vars(nodes: &[PdfInlineNode]) -> bool {
    nodes.iter().any(|n| match n {
        PdfInlineNode::Var { .. } => true,
        PdfInlineNode::InlineCond { children, .. } => heading_uses_vars(children),
        PdfInlineNode::Link { url, label, .. } => {
            heading_uses_vars(url) || heading_uses_vars(label)
        }
        _ => false,
    })
}

// ---------------------------------------------------------------------------
// Colors & Text Styling
// ---------------------------------------------------------------------------

fn parse_hex_color(hex: &str) -> rgb::Color {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&clean[0..2], 16),
            u8::from_str_radix(&clean[2..4], 16),
            u8::from_str_radix(&clean[4..6], 16),
        ) {
            return rgb::Color::new(r, g, b);
        }
    } else if clean.len() == 3 {
        let expand = |s: &str| u8::from_str_radix(s, 16).ok().map(|v| v * 17);
        if let (Some(r), Some(g), Some(b)) = (
            expand(&clean[0..1]),
            expand(&clean[1..2]),
            expand(&clean[2..3]),
        ) {
            return rgb::Color::new(r, g, b);
        }
    }
    rgb::Color::new(0, 0, 0)
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct TextStyle {
    font_family: PdfFontFamily,
    bold: bool,
    italic: bool,
    small_caps: bool,
    underline: bool,
    uppercase: bool,
    font_size: f32,
    color: rgb::Color,
    synthetic_bold: bool,
}

impl TextStyle {
    fn font_slot(&self) -> FontSlot {
        match self.font_family {
            PdfFontFamily::Serif => {
                if self.small_caps && !self.italic {
                    FontSlot::RomanCaps
                } else if self.bold && self.italic {
                    FontSlot::RomanBoldItalic
                } else if self.bold {
                    FontSlot::RomanBold
                } else if self.italic {
                    FontSlot::RomanItalic
                } else {
                    FontSlot::RomanRegular
                }
            }
            PdfFontFamily::Sans => {
                if self.bold {
                    FontSlot::SansBold
                } else if self.italic {
                    FontSlot::SansOblique
                } else {
                    FontSlot::SansRegular
                }
            }
        }
    }

    fn fallback_slot(&self) -> FontSlot {
        match self.font_family {
            PdfFontFamily::Serif => FontSlot::RomanRegular,
            PdfFontFamily::Sans => FontSlot::SansRegular,
        }
    }
}

#[derive(Debug, Clone)]
struct StyledSpan {
    text: String,
    style: TextStyle,
    link_url: Option<String>,
}

#[derive(Debug, Clone)]
enum InlineItem {
    Span(StyledSpan),
    LineBreak,
}

fn eval_inline_plain(nodes: &[PdfInlineNode], scope: &Scope<'_>, mode_override: Option<PdfVarMode>) -> String {
    let mut out = String::new();
    for node in nodes {
        match node {
            PdfInlineNode::Text { value, .. } => out.push_str(&decompose_ligatures_and_clean(value)),
            PdfInlineNode::Var { key, mode, .. } => {
                let effective_mode = mode_override.unwrap_or_else(|| mode.unwrap_or(PdfVarMode::Text));
                out.push_str(&format_scope_value(scope.lookup(key), effective_mode));
            }
            PdfInlineNode::InlineCond {
                key,
                inverted,
                children,
            } => {
                let truthy = scope.lookup(key).is_some_and(ScopeVal::is_truthy);
                if truthy ^ inverted.unwrap_or(false) {
                    out.push_str(&eval_inline_plain(children, scope, mode_override));
                }
            }
            PdfInlineNode::Link { label, .. } => {
                out.push_str(&eval_inline_plain(label, scope, mode_override));
            }
            PdfInlineNode::LineBreak => out.push(' '),
        }
    }
    out
}

fn eval_inline_items(
    nodes: &[PdfInlineNode],
    scope: &Scope<'_>,
    spec: &PdfTemplateSpec,
    base_style: TextStyle,
    current_link: Option<&str>,
) -> Vec<InlineItem> {
    let mut out = Vec::new();
    let link_color = parse_hex_color(&spec.colors.link);

    for node in nodes {
        match node {
            PdfInlineNode::Text {
                value,
                bold,
                italic,
                small_caps,
                underline,
                uppercase,
                font_size,
                color,
            } => {
                let mut st = base_style;
                if let Some(b) = bold {
                    st.bold = *b;
                }
                if let Some(i) = italic {
                    st.italic = *i;
                }
                if let Some(sc) = small_caps {
                    st.small_caps = *sc;
                }
                if let Some(u) = underline {
                    st.underline = *u;
                }
                if let Some(uc) = uppercase {
                    st.uppercase = *uc;
                }
                if let Some(sz) = font_size {
                    st.font_size = spec.typography.scale.resolve(*sz);
                }
                if let Some(c) = color {
                    st.color = parse_hex_color(c);
                }
                if st.small_caps && st.bold && st.font_family == PdfFontFamily::Serif && !st.italic {
                    st.synthetic_bold = true;
                }
                let mut text = decompose_ligatures_and_clean(value);
                if st.uppercase {
                    text = text.to_uppercase();
                }
                if !text.is_empty() {
                    out.push(InlineItem::Span(StyledSpan {
                        text,
                        style: st,
                        link_url: current_link.map(str::to_string),
                    }));
                }
            }
            PdfInlineNode::Var {
                key,
                mode,
                bold,
                italic,
                small_caps,
                underline,
                uppercase,
                font_size,
                color,
            } => {
                let mut st = base_style;
                if let Some(b) = bold {
                    st.bold = *b;
                }
                if let Some(i) = italic {
                    st.italic = *i;
                }
                if let Some(sc) = small_caps {
                    st.small_caps = *sc;
                }
                if let Some(u) = underline {
                    st.underline = *u;
                }
                if let Some(uc) = uppercase {
                    st.uppercase = *uc;
                }
                if let Some(sz) = font_size {
                    st.font_size = spec.typography.scale.resolve(*sz);
                }
                if let Some(c) = color {
                    st.color = parse_hex_color(c);
                }
                if st.small_caps && st.bold && st.font_family == PdfFontFamily::Serif && !st.italic {
                    st.synthetic_bold = true;
                }
                let mut text = format_scope_value(scope.lookup(key), mode.unwrap_or(PdfVarMode::Text));
                if st.uppercase {
                    text = text.to_uppercase();
                }
                if !text.is_empty() {
                    out.push(InlineItem::Span(StyledSpan {
                        text,
                        style: st,
                        link_url: current_link.map(str::to_string),
                    }));
                }
            }
            PdfInlineNode::Link {
                url,
                label,
                bold,
                italic,
                underline,
                font_size,
            } => {
                let href = eval_inline_plain(url, scope, None);
                let href_trimmed = href.trim();
                let mut st = base_style;
                if let Some(b) = bold {
                    st.bold = *b;
                }
                if let Some(i) = italic {
                    st.italic = *i;
                }
                if let Some(u) = underline {
                    st.underline = *u;
                }
                if let Some(sz) = font_size {
                    st.font_size = spec.typography.scale.resolve(*sz);
                }
                if !href_trimmed.is_empty() {
                    st.color = link_color;
                }
                let link_ref = (!href_trimmed.is_empty()).then_some(href_trimmed);
                out.extend(eval_inline_items(label, scope, spec, st, link_ref));
            }
            PdfInlineNode::InlineCond {
                key,
                inverted,
                children,
            } => {
                let truthy = scope.lookup(key).is_some_and(ScopeVal::is_truthy);
                if truthy ^ inverted.unwrap_or(false) {
                    out.extend(eval_inline_items(children, scope, spec, base_style, current_link));
                }
            }
            PdfInlineNode::LineBreak => {
                out.push(InlineItem::LineBreak);
            }
        }
    }

    out
}

// ---------------------------------------------------------------------------
// Glyph Shaping (No Ligatures) & Metrics via ttf-parser
// ---------------------------------------------------------------------------

struct ShapedSegment {
    slot: FontSlot,
    text: String,
    glyphs: Vec<KrillaGlyph>,
    width: f32,
    ascent: f32,
    descent: f32,
    font_size: f32,
    style: TextStyle,
    link_url: Option<String>,
}

fn resolve_char_glyph(face: &Face<'_>, ch: char) -> Option<ttf_parser::GlyphId> {
    if let Some(gid) = face.glyph_index(ch) {
        if gid.0 != 0 {
            return Some(gid);
        }
    }
    None
}

fn ascii_fallback_char(ch: char) -> Option<&'static str> {
    match ch {
        '\u{2022}' | '\u{25E6}' | '\u{25AA}' | '\u{25CF}' => Some("-"),
        '\u{2013}' => Some("-"),
        '\u{2014}' => Some("--"),
        '\u{2018}' | '\u{2019}' => Some("'"),
        '\u{201C}' | '\u{201D}' => Some("\""),
        '\u{2026}' => Some("..."),
        '\u{00B7}' => Some("."),
        _ => None,
    }
}

fn font_asc_desc(slot: FontSlot, font_size: f32) -> (f32, f32) {
    if let Ok(face) = Face::parse(slot.bytes(), 0) {
        let upem = face.units_per_em().max(1) as f32;
        let asc = (face.ascender() as f32 / upem) * font_size;
        let desc = (-face.descender() as f32 / upem).max(0.0) * font_size;
        (asc.max(font_size * 0.7), desc.max(font_size * 0.2))
    } else {
        (font_size * 0.85, font_size * 0.25)
    }
}

/// Shapes a styled span into `ShapedSegment`s without any ligatures (`U+FB00..U+FB06`).
/// Handles font fallback (e.g. `lmromancaps10` missing a symbol -> `lmroman10-regular`)
/// and synthetic small caps when `Sans` + `small_caps` is requested.
fn shape_styled_span(span: &StyledSpan) -> Vec<ShapedSegment> {
    let mut segments = Vec::new();
    let primary_slot = span.style.font_slot();
    let fallback_slot = span.style.fallback_slot();

    let primary_face = Face::parse(primary_slot.bytes(), 0).expect("valid embedded primary font");
    let fallback_face = Face::parse(fallback_slot.bytes(), 0).expect("valid embedded fallback font");
    let roman_face = Face::parse(FontSlot::RomanRegular.bytes(), 0).expect("valid roman regular");

    // Expand synthetic small caps for Sans if requested
    let expanded: Vec<(String, FontSlot, f32)> =
        if span.style.small_caps && span.style.font_family == PdfFontFamily::Sans {
            let mut chunks: Vec<(String, FontSlot, f32)> = Vec::new();
            let mut cur_str = String::new();
            let mut cur_lower = false;
            for ch in span.text.chars() {
                let is_lower = ch.is_ascii_lowercase();
                let mapped = if is_lower { ch.to_ascii_uppercase() } else { ch };
                if !cur_str.is_empty() && cur_lower != is_lower {
                    let sz = if cur_lower {
                        span.style.font_size * 0.78
                    } else {
                        span.style.font_size
                    };
                    chunks.push((std::mem::take(&mut cur_str), primary_slot, sz));
                }
                cur_lower = is_lower;
                cur_str.push(mapped);
            }
            if !cur_str.is_empty() {
                let sz = if cur_lower {
                    span.style.font_size * 0.78
                } else {
                    span.style.font_size
                };
                chunks.push((cur_str, primary_slot, sz));
            }
            chunks
        } else {
            vec![(span.text.clone(), primary_slot, span.style.font_size)]
        };

    for (chunk_text, base_slot, chunk_size) in expanded {
        let base_face = if base_slot == primary_slot {
            &primary_face
        } else {
            &fallback_face
        };

        let mut cur_slot: Option<FontSlot> = None;
        let mut cur_text = String::new();
        let mut cur_gids: Vec<(ttf_parser::GlyphId, usize, usize)> = Vec::new();

        let flush = |slot: FontSlot,
                     text: &str,
                     gids: &[(ttf_parser::GlyphId, usize, usize)],
                     out: &mut Vec<ShapedSegment>| {
            if gids.is_empty() {
                return;
            }
            let face = Face::parse(slot.bytes(), 0).expect("valid embedded font");
            let upem = face.units_per_em().max(1) as f32;
            let mut krilla_glyphs = Vec::with_capacity(gids.len());
            let mut width = 0.0f32;
            for &(gid, start, end) in gids {
                let adv = face.glyph_hor_advance(gid).unwrap_or(0) as f32 / upem;
                width += adv * chunk_size;
                krilla_glyphs.push(KrillaGlyph::new(
                    GlyphId::new(gid.0 as u32),
                    adv,
                    0.0,
                    0.0,
                    0.0,
                    start..end,
                    None,
                ));
            }
            let (ascent, descent) = font_asc_desc(slot, chunk_size);
            out.push(ShapedSegment {
                slot,
                text: text.to_string(),
                glyphs: krilla_glyphs,
                width,
                ascent,
                descent,
                font_size: chunk_size,
                style: span.style,
                link_url: span.link_url.clone(),
            });
        };

        for raw_ch in chunk_text.chars() {
            let ch = if raw_ch == '\n' || raw_ch == '\t' {
                ' '
            } else {
                raw_ch
            };

            let (chosen_slot, chosen_ch, chosen_gid) =
                if let Some(gid) = resolve_char_glyph(base_face, ch) {
                    (base_slot, ch.to_string(), gid)
                } else if let Some(gid) = resolve_char_glyph(&fallback_face, ch) {
                    (fallback_slot, ch.to_string(), gid)
                } else if let Some(gid) = resolve_char_glyph(&roman_face, ch) {
                    (FontSlot::RomanRegular, ch.to_string(), gid)
                } else if let Some(fb) = ascii_fallback_char(ch) {
                    let fb_first = fb.chars().next().unwrap_or('?');
                    let gid = resolve_char_glyph(base_face, fb_first)
                        .or_else(|| resolve_char_glyph(&roman_face, fb_first))
                        .unwrap_or(ttf_parser::GlyphId(0));
                    let slot = if resolve_char_glyph(base_face, fb_first).is_some() {
                        base_slot
                    } else {
                        FontSlot::RomanRegular
                    };
                    // Emit multi-char fallback cleanly
                    if fb.len() > 1 {
                        if let Some(prev_slot) = cur_slot.take() {
                            flush(prev_slot, &cur_text, &cur_gids, &mut segments);
                            cur_text.clear();
                            cur_gids.clear();
                        }
                        let mut multi_gids = Vec::new();
                        let mut multi_text = String::new();
                        let face = Face::parse(slot.bytes(), 0).unwrap();
                        for fc in fb.chars() {
                            let fgid = resolve_char_glyph(&face, fc).unwrap_or(gid);
                            let s = multi_text.len();
                            multi_text.push(fc);
                            let e = multi_text.len();
                            multi_gids.push((fgid, s, e));
                        }
                        flush(slot, &multi_text, &multi_gids, &mut segments);
                        continue;
                    }
                    (slot, fb.to_string(), gid)
                } else {
                    let q_gid = resolve_char_glyph(base_face, '?')
                        .or_else(|| resolve_char_glyph(&roman_face, '?'))
                        .unwrap_or(ttf_parser::GlyphId(0));
                    (base_slot, "?".to_string(), q_gid)
                };

            if let Some(prev) = cur_slot {
                if prev != chosen_slot {
                    flush(prev, &cur_text, &cur_gids, &mut segments);
                    cur_text.clear();
                    cur_gids.clear();
                }
            }
            cur_slot = Some(chosen_slot);
            let start = cur_text.len();
            cur_text.push_str(&chosen_ch);
            let end = cur_text.len();
            cur_gids.push((chosen_gid, start, end));
        }

        if let Some(prev) = cur_slot {
            flush(prev, &cur_text, &cur_gids, &mut segments);
        }
    }

    segments
}

fn measure_span_width(span: &StyledSpan) -> f32 {
    shape_styled_span(span).iter().map(|s| s.width).sum()
}

fn measure_inline_items_width(items: &[InlineItem]) -> f32 {
    items
        .iter()
        .map(|it| match it {
            InlineItem::Span(s) => measure_span_width(s),
            InlineItem::LineBreak => 0.0,
        })
        .sum()
}

// ---------------------------------------------------------------------------
// Word Wrapping & Line Construction
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct LaidOutLine {
    spans: Vec<StyledSpan>,
    width: f32,
    ascent: f32,
    line_height: f32,
}

fn tokenize_for_wrap(spans: &[StyledSpan]) -> Vec<(StyledSpan, bool)> {
    // Returns (token_span, is_whitespace)
    let mut tokens = Vec::new();
    for span in spans {
        let mut buf = String::new();
        let mut cur_ws: Option<bool> = None;
        for ch in span.text.chars() {
            let is_ws = ch == ' ' || ch == '\t';
            let norm_ch = if is_ws { ' ' } else { ch };
            if let Some(prev_ws) = cur_ws {
                if prev_ws != is_ws && !buf.is_empty() {
                    tokens.push((
                        StyledSpan {
                            text: std::mem::take(&mut buf),
                            style: span.style,
                            link_url: span.link_url.clone(),
                        },
                        prev_ws,
                    ));
                }
            }
            cur_ws = Some(is_ws);
            buf.push(norm_ch);
        }
        if let Some(ws) = cur_ws {
            if !buf.is_empty() {
                tokens.push((
                    StyledSpan {
                        text: buf,
                        style: span.style,
                        link_url: span.link_url.clone(),
                    },
                    ws,
                ));
            }
        }
    }
    tokens
}

fn finalize_line(spans: Vec<StyledSpan>, default_size: f32, line_height_mult: f32) -> LaidOutLine {
    let mut trimmed = spans;
    while let Some(last) = trimmed.last_mut() {
        let t = last.text.trim_end_matches(' ');
        if t.is_empty() {
            trimmed.pop();
        } else {
            if t.len() != last.text.len() {
                last.text = t.to_string();
            }
            break;
        }
    }

    let mut width = 0.0f32;
    let mut max_asc = 0.0f32;
    let mut max_desc = 0.0f32;
    let mut max_size = default_size;

    for sp in &trimmed {
        max_size = max_size.max(sp.style.font_size);
        for seg in shape_styled_span(sp) {
            width += seg.width;
            max_asc = max_asc.max(seg.ascent);
            max_desc = max_desc.max(seg.descent);
        }
    }
    if max_asc == 0.0 {
        let (a, d) = font_asc_desc(FontSlot::RomanRegular, max_size);
        max_asc = a;
        max_desc = d;
    }
    LaidOutLine {
        spans: trimmed,
        width,
        ascent: max_asc,
        line_height: (max_size * line_height_mult).max(max_asc + max_desc + 1.0),
    }
}

fn wrap_inline_items(
    items: &[InlineItem],
    max_width: f32,
    default_size: f32,
    line_height_mult: f32,
) -> Vec<LaidOutLine> {
    let mut logical_lines: Vec<Vec<StyledSpan>> = vec![Vec::new()];
    for item in items {
        match item {
            InlineItem::Span(s) => {
                if let Some(cur) = logical_lines.last_mut() {
                    cur.push(s.clone());
                }
            }
            InlineItem::LineBreak => {
                logical_lines.push(Vec::new());
            }
        }
    }

    let mut result = Vec::new();
    for log_line in logical_lines {
        if log_line.is_empty() {
            continue;
        }
        let tokens = tokenize_for_wrap(&log_line);
        if tokens.is_empty() {
            continue;
        }

        let mut cur_line: Vec<StyledSpan> = Vec::new();
        let mut cur_width = 0.0f32;
        let mut pending_ws: Vec<StyledSpan> = Vec::new();
        let mut pending_ws_w = 0.0f32;

        for (tok, is_ws) in tokens {
            let tok_w = measure_span_width(&tok);
            if is_ws {
                if !cur_line.is_empty() {
                    pending_ws.push(tok);
                    pending_ws_w += tok_w;
                }
                continue;
            }

            let needed = if cur_line.is_empty() {
                tok_w
            } else {
                pending_ws_w + tok_w
            };

            if !cur_line.is_empty() && cur_width + needed > max_width + 0.01 {
                result.push(finalize_line(
                    std::mem::take(&mut cur_line),
                    default_size,
                    line_height_mult,
                ));
                cur_width = 0.0;
                pending_ws.clear();
                pending_ws_w = 0.0;
            }

            if tok_w > max_width && cur_line.is_empty() {
                // Break overly long token (e.g. URL) by characters
                let mut part = String::new();
                let mut part_w = 0.0f32;
                for ch in tok.text.chars() {
                    let single = StyledSpan {
                        text: ch.to_string(),
                        style: tok.style,
                        link_url: tok.link_url.clone(),
                    };
                    let cw = measure_span_width(&single);
                    if !part.is_empty() && part_w + cw > max_width {
                        cur_line.push(StyledSpan {
                            text: std::mem::take(&mut part),
                            style: tok.style,
                            link_url: tok.link_url.clone(),
                        });
                        result.push(finalize_line(
                            std::mem::take(&mut cur_line),
                            default_size,
                            line_height_mult,
                        ));
                        part_w = 0.0;
                    }
                    part.push(ch);
                    part_w += cw;
                }
                if !part.is_empty() {
                    cur_line.push(StyledSpan {
                        text: part,
                        style: tok.style,
                        link_url: tok.link_url.clone(),
                    });
                    cur_width = part_w;
                }
            } else {
                if !cur_line.is_empty() {
                    cur_line.append(&mut pending_ws);
                    cur_width += pending_ws_w;
                    pending_ws_w = 0.0;
                }
                cur_line.push(tok);
                cur_width += tok_w;
            }
        }

        if !cur_line.is_empty() {
            result.push(finalize_line(cur_line, default_size, line_height_mult));
        }
    }

    result
}

// ---------------------------------------------------------------------------
// Document Layout Items & Pagination
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct PositionedSpan {
    x: f32,
    span: StyledSpan,
}

#[derive(Debug, Clone)]
enum LayoutOp {
    Space(f32),
    Rule {
        x: f32,
        width: f32,
        thickness: f32,
        color: rgb::Color,
    },
    TextLine {
        runs: Vec<PositionedSpan>,
        ascent: f32,
        line_height: f32,
    },
}

impl LayoutOp {
    fn height(&self) -> f32 {
        match self {
            LayoutOp::Space(h) => *h,
            LayoutOp::Rule { thickness, .. } => *thickness,
            LayoutOp::TextLine { line_height, .. } => *line_height,
        }
    }
}

/// An atomic layout group (e.g., a heading + its rule + first line of content,
/// or a single paragraph/bullet line) that should not be split across a page boundary
/// when it fits on a fresh page.
struct LayoutUnit {
    ops: Vec<LayoutOp>,
    keep_with_next: bool,
    is_space_only: bool,
}

impl LayoutUnit {
    fn height(&self) -> f32 {
        self.ops.iter().map(LayoutOp::height).sum()
    }
}

struct LayoutBuilder<'a> {
    spec: &'a PdfTemplateSpec,
    content_left: f32,
    content_width: f32,
    units: Vec<LayoutUnit>,
}

impl<'a> LayoutBuilder<'a> {
    fn base_style(&self, font_size: PdfSizeToken) -> TextStyle {
        TextStyle {
            font_family: self.spec.typography.font_family,
            bold: false,
            italic: false,
            small_caps: false,
            underline: false,
            uppercase: false,
            font_size: self.spec.typography.scale.resolve(font_size),
            color: parse_hex_color(&self.spec.colors.text),
            synthetic_bold: false,
        }
    }

    fn push_space(&mut self, height: f32) {
        if height > 0.01 {
            self.units.push(LayoutUnit {
                ops: vec![LayoutOp::Space(height)],
                keep_with_next: false,
                is_space_only: true,
            });
        }
    }

    fn push_aligned_lines(
        &mut self,
        lines: Vec<LaidOutLine>,
        align: PdfAlign,
        x_offset: f32,
        avail_width: f32,
        keep_first_with_next: bool,
        keep_all_together: bool,
    ) {
        if lines.is_empty() {
            return;
        }
        let mut ops = Vec::new();
        for (i, line) in lines.into_iter().enumerate() {
            let start_x = match align {
                PdfAlign::Left => self.content_left + x_offset,
                PdfAlign::Center => {
                    self.content_left + x_offset + ((avail_width - line.width) * 0.5).max(0.0)
                }
                PdfAlign::Right => {
                    self.content_left + x_offset + (avail_width - line.width).max(0.0)
                }
            };
            let mut cur_x = start_x;
            let mut positioned = Vec::with_capacity(line.spans.len());
            for sp in line.spans {
                let w = measure_span_width(&sp);
                positioned.push(PositionedSpan { x: cur_x, span: sp });
                cur_x += w;
            }
            let op = LayoutOp::TextLine {
                runs: positioned,
                ascent: line.ascent,
                line_height: line.line_height,
            };
            if keep_all_together {
                ops.push(op);
            } else {
                self.units.push(LayoutUnit {
                    ops: vec![op],
                    keep_with_next: i == 0 && keep_first_with_next,
                    is_space_only: false,
                });
            }
        }
        if keep_all_together && !ops.is_empty() {
            self.units.push(LayoutUnit {
                ops,
                keep_with_next: keep_first_with_next,
                is_space_only: false,
            });
        }
    }

    fn emit_blocks(
        &mut self,
        blocks: &[PdfBlockNode],
        scope: &Scope<'_>,
        lists: &HashMap<String, Vec<HashMap<String, ScopeVal>>>,
        header_align: Option<PdfAlign>,
    ) {
        for block in blocks {
            self.emit_block(block, scope, lists, header_align);
        }
    }

    fn emit_block(
        &mut self,
        block: &PdfBlockNode,
        scope: &Scope<'_>,
        lists: &HashMap<String, Vec<HashMap<String, ScopeVal>>>,
        header_align: Option<PdfAlign>,
    ) {
        match block {
            PdfBlockNode::Header {
                align,
                space_after_pt,
                lines,
            } => {
                for line_block in lines {
                    self.emit_block(line_block, scope, lists, Some(*align));
                }
                if let Some(sp) = space_after_pt {
                    self.push_space(*sp);
                }
            }
            PdfBlockNode::Section {
                key,
                conditional_key,
                repeat_items,
                item_spacing_pt,
                body,
            } => {
                if repeat_items.unwrap_or(false) {
                    let Some(items) = lists.get(key.as_str()) else {
                        return;
                    };
                    if items.is_empty() {
                        return;
                    }

                    // Determine if heading belongs per-item (e.g., customSections where heading is {{title}})
                    let per_item_heading = key == "customSections"
                        || body.iter().any(|b| {
                            matches!(b, PdfBlockNode::Heading { content } if heading_uses_vars(content))
                        });

                    if per_item_heading {
                        for (idx, item) in items.iter().enumerate() {
                            let item_sc = entry_scope(item.clone(), idx, items.len(), scope);
                            self.emit_blocks(body, &item_sc, lists, None);
                            if idx + 1 < items.len() {
                                if let Some(sp) = item_spacing_pt {
                                    self.push_space(*sp);
                                }
                            }
                        }
                    } else {
                        // Emit prefix heading(s) once at section scope, then repeat item nodes
                        let split_pos = body
                            .iter()
                            .position(|b| !matches!(b, PdfBlockNode::Heading { .. }))
                            .unwrap_or(body.len());
                        self.emit_blocks(&body[..split_pos], scope, lists, None);

                        let item_body = &body[split_pos..];
                        for (idx, item) in items.iter().enumerate() {
                            let item_sc = entry_scope(item.clone(), idx, items.len(), scope);
                            self.emit_blocks(item_body, &item_sc, lists, None);
                            if idx + 1 < items.len() {
                                if let Some(sp) = item_spacing_pt {
                                    self.push_space(*sp);
                                }
                            }
                        }
                    }
                } else {
                    if let Some(cond_key) = conditional_key {
                        let truthy = scope.lookup(cond_key).is_some_and(ScopeVal::is_truthy);
                        if !truthy {
                            return;
                        }
                    }
                    self.emit_blocks(body, scope, lists, None);
                }
            }
            PdfBlockNode::Conditional {
                key,
                inverted,
                children,
            } => {
                let truthy = scope.lookup(key).is_some_and(ScopeVal::is_truthy);
                if truthy ^ inverted.unwrap_or(false) {
                    self.emit_blocks(children, scope, lists, header_align);
                }
            }
            PdfBlockNode::Heading { content } => {
                let ss = &self.spec.section_style;
                self.push_space(ss.space_before_pt);

                let mut style = self.base_style(ss.heading_size);
                style.bold = ss.bold;
                style.small_caps = ss.small_caps;
                style.uppercase = ss.uppercase;
                if style.small_caps && style.bold && style.font_family == PdfFontFamily::Serif {
                    style.synthetic_bold = true;
                }

                let inline = eval_inline_items(content, scope, self.spec, style, None);
                let lines = wrap_inline_items(
                    &inline,
                    self.content_width,
                    style.font_size,
                    self.spec.typography.line_height,
                );

                // Keep heading lines + rule + following content unit together (no orphan headings!)
                let mut ops = Vec::new();
                for line in lines {
                    let start_x = match ss.align {
                        PdfAlign::Left => self.content_left,
                        PdfAlign::Center => {
                            self.content_left + ((self.content_width - line.width) * 0.5).max(0.0)
                        }
                        PdfAlign::Right => {
                            self.content_left + (self.content_width - line.width).max(0.0)
                        }
                    };
                    let mut cur_x = start_x;
                    let mut positioned = Vec::with_capacity(line.spans.len());
                    for sp in line.spans {
                        let w = measure_span_width(&sp);
                        positioned.push(PositionedSpan { x: cur_x, span: sp });
                        cur_x += w;
                    }
                    ops.push(LayoutOp::TextLine {
                        runs: positioned,
                        ascent: line.ascent,
                        line_height: line.line_height,
                    });
                }

                if ss.rule.enabled {
                    if ss.rule.space_before_pt > 0.0 {
                        ops.push(LayoutOp::Space(ss.rule.space_before_pt));
                    }
                    ops.push(LayoutOp::Rule {
                        x: self.content_left,
                        width: self.content_width,
                        thickness: ss.rule.thickness_pt.max(0.2),
                        color: parse_hex_color(&self.spec.colors.rule),
                    });
                    if ss.rule.space_after_pt > 0.0 {
                        ops.push(LayoutOp::Space(ss.rule.space_after_pt));
                    }
                } else if ss.space_after_pt > 0.0 {
                    ops.push(LayoutOp::Space(ss.space_after_pt));
                }

                if ss.rule.enabled && ss.space_after_pt > 0.0 && ss.rule.space_after_pt == 0.0 {
                    ops.push(LayoutOp::Space(ss.space_after_pt));
                }

                if !ops.is_empty() {
                    self.units.push(LayoutUnit {
                        ops,
                        keep_with_next: true,
                        is_space_only: false,
                    });
                }
            }
            PdfBlockNode::Paragraph {
                align,
                font_size,
                space_before_pt,
                space_after_pt,
                runs,
            } => {
                if let Some(sb) = space_before_pt {
                    self.push_space(*sb);
                }
                let style = self.base_style(font_size.unwrap_or(PdfSizeToken::Normal));
                let inline = eval_inline_items(runs, scope, self.spec, style, None);
                let lines = wrap_inline_items(
                    &inline,
                    self.content_width,
                    style.font_size,
                    self.spec.typography.line_height,
                );
                if !lines.is_empty() {
                    let effective_align = align.unwrap_or_else(|| header_align.unwrap_or(PdfAlign::Left));
                    self.push_aligned_lines(
                        lines,
                        effective_align,
                        0.0,
                        self.content_width,
                        false,
                        false,
                    );
                    let after = space_after_pt.unwrap_or(if header_align.is_some() {
                        0.0
                    } else {
                        self.spec.typography.paragraph_gap_pt
                    });
                    self.push_space(after);
                }
            }
            PdfBlockNode::SplitRow {
                font_size,
                space_before_pt,
                space_after_pt,
                left,
                right,
            } => {
                if let Some(sb) = space_before_pt {
                    self.push_space(*sb);
                }
                let style = self.base_style(font_size.unwrap_or(PdfSizeToken::Normal));
                let left_inline = eval_inline_items(left, scope, self.spec, style, None);
                let right_inline = right
                    .as_deref()
                    .map(|r| eval_inline_items(r, scope, self.spec, style, None))
                    .unwrap_or_default();

                let left_has_break = left_inline.iter().any(|i| matches!(i, InlineItem::LineBreak));
                let right_has_break = right_inline.iter().any(|i| matches!(i, InlineItem::LineBreak));
                let left_w = measure_inline_items_width(&left_inline);
                let right_w = measure_inline_items_width(&right_inline);
                let min_gap = 8.0f32;

                if right_w <= 0.01 {
                    let lines = wrap_inline_items(
                        &left_inline,
                        self.content_width,
                        style.font_size,
                        self.spec.typography.line_height,
                    );
                    self.push_aligned_lines(
                        lines,
                        PdfAlign::Left,
                        0.0,
                        self.content_width,
                        false,
                        false,
                    );
                } else if !left_has_break
                    && !right_has_break
                    && left_w + min_gap + right_w <= self.content_width
                {
                    let mut combined_spans: Vec<StyledSpan> = left_inline
                        .iter()
                        .filter_map(|i| match i {
                            InlineItem::Span(s) => Some(s.clone()),
                            _ => None,
                        })
                        .collect();
                    let right_spans: Vec<StyledSpan> = right_inline
                        .iter()
                        .filter_map(|i| match i {
                            InlineItem::Span(s) => Some(s.clone()),
                            _ => None,
                        })
                        .collect();

                    let left_line = finalize_line(
                        combined_spans.clone(),
                        style.font_size,
                        self.spec.typography.line_height,
                    );
                    let right_line = finalize_line(
                        right_spans.clone(),
                        style.font_size,
                        self.spec.typography.line_height,
                    );

                    let mut positioned = Vec::new();
                    let mut lx = self.content_left;
                    for sp in left_line.spans {
                        let w = measure_span_width(&sp);
                        positioned.push(PositionedSpan { x: lx, span: sp });
                        lx += w;
                    }
                    let mut rx = self.content_left + self.content_width - right_line.width;
                    for sp in right_line.spans {
                        let w = measure_span_width(&sp);
                        positioned.push(PositionedSpan { x: rx, span: sp });
                        rx += w;
                    }
                    combined_spans.clear();

                    self.units.push(LayoutUnit {
                        ops: vec![LayoutOp::TextLine {
                            runs: positioned,
                            ascent: left_line.ascent.max(right_line.ascent),
                            line_height: left_line.line_height.max(right_line.line_height),
                        }],
                        keep_with_next: false,
                        is_space_only: false,
                    });
                } else {
                    // Wrap left side cleanly; if right fits in <= 45% width, reserve column, else stack
                    let left_avail = if right_w <= self.content_width * 0.45 {
                        (self.content_width - right_w - min_gap).max(self.content_width * 0.5)
                    } else {
                        self.content_width
                    };
                    let mut left_lines = wrap_inline_items(
                        &left_inline,
                        left_avail,
                        style.font_size,
                        self.spec.typography.line_height,
                    );
                    let right_lines = wrap_inline_items(
                        &right_inline,
                        self.content_width,
                        style.font_size,
                        self.spec.typography.line_height,
                    );
                    if left_lines.len() >= 1 && right_lines.len() == 1 && left_avail < self.content_width {
                        let first_left = left_lines.remove(0);
                        let r_line = &right_lines[0];
                        let mut positioned = Vec::new();
                        let mut lx = self.content_left;
                        for sp in first_left.spans {
                            let w = measure_span_width(&sp);
                            positioned.push(PositionedSpan { x: lx, span: sp });
                            lx += w;
                        }
                        let mut rx = self.content_left + self.content_width - r_line.width;
                        for sp in &r_line.spans {
                            let w = measure_span_width(sp);
                            positioned.push(PositionedSpan {
                                x: rx,
                                span: sp.clone(),
                            });
                            rx += w;
                        }
                        self.units.push(LayoutUnit {
                            ops: vec![LayoutOp::TextLine {
                                runs: positioned,
                                ascent: first_left.ascent.max(r_line.ascent),
                                line_height: first_left.line_height.max(r_line.line_height),
                            }],
                            keep_with_next: false,
                            is_space_only: false,
                        });
                        self.push_aligned_lines(
                            left_lines,
                            PdfAlign::Left,
                            0.0,
                            left_avail,
                            false,
                            false,
                        );
                    } else {
                        self.push_aligned_lines(
                            left_lines,
                            PdfAlign::Left,
                            0.0,
                            self.content_width,
                            false,
                            false,
                        );
                        self.push_aligned_lines(
                            right_lines,
                            PdfAlign::Right,
                            0.0,
                            self.content_width,
                            false,
                            false,
                        );
                    }
                }

                if let Some(sa) = space_after_pt {
                    self.push_space(*sa);
                }
            }
            PdfBlockNode::Bullets {
                source_key,
                font_size,
                static_items,
            } => {
                let ls = &self.spec.list_style;
                let effective_size = font_size.or(ls.font_size).unwrap_or(PdfSizeToken::Normal);
                let style = self.base_style(effective_size);

                let bullet_items: Vec<Vec<InlineItem>> = if let Some(static_list) = static_items {
                    static_list
                        .iter()
                        .map(|nodes| eval_inline_items(nodes, scope, self.spec, style, None))
                        .collect()
                } else {
                    let key = source_key.as_deref().unwrap_or("bullets");
                    let Some(ScopeVal::Bullets(list)) = scope.lookup(key) else {
                        return;
                    };
                    list.iter()
                        .map(|text| {
                            let clean = decompose_ligatures_and_clean(text);
                            vec![InlineItem::Span(StyledSpan {
                                text: clean,
                                style,
                                link_url: None,
                            })]
                        })
                        .collect()
                };

                if bullet_items.is_empty() {
                    return;
                }

                if ls.top_sep_pt > 0.0 {
                    self.push_space(ls.top_sep_pt);
                }

                let indent = ls.indent_pt.max(8.0);
                let text_avail = (self.content_width - indent).max(40.0);
                let bullet_span = StyledSpan {
                    text: decompose_ligatures_and_clean(&ls.bullet_char),
                    style,
                    link_url: None,
                };
                let bullet_w = measure_span_width(&bullet_span);
                let bullet_x = (self.content_left + indent - ls.bullet_gap_pt - bullet_w)
                    .max(self.content_left);

                let count = bullet_items.len();
                for (idx, item_inline) in bullet_items.into_iter().enumerate() {
                    let lines = wrap_inline_items(
                        &item_inline,
                        text_avail,
                        style.font_size,
                        self.spec.typography.line_height,
                    );
                    if lines.is_empty() {
                        continue;
                    }
                    let mut ops = Vec::with_capacity(lines.len());
                    for (line_idx, line) in lines.into_iter().enumerate() {
                        let mut positioned = Vec::with_capacity(line.spans.len() + 1);
                        if line_idx == 0 {
                            positioned.push(PositionedSpan {
                                x: bullet_x,
                                span: bullet_span.clone(),
                            });
                        }
                        let mut cur_x = self.content_left + indent;
                        for sp in line.spans {
                            let w = measure_span_width(&sp);
                            positioned.push(PositionedSpan { x: cur_x, span: sp });
                            cur_x += w;
                        }
                        ops.push(LayoutOp::TextLine {
                            runs: positioned,
                            ascent: line.ascent,
                            line_height: line.line_height,
                        });
                    }
                    // Keep short bullet items (<= 3 lines) unbroken across pages
                    if ops.len() <= 3 {
                        self.units.push(LayoutUnit {
                            ops,
                            keep_with_next: false,
                            is_space_only: false,
                        });
                    } else {
                        for op in ops {
                            self.units.push(LayoutUnit {
                                ops: vec![op],
                                keep_with_next: false,
                                is_space_only: false,
                            });
                        }
                    }
                    if idx + 1 < count && ls.item_gap_pt > 0.0 {
                        self.push_space(ls.item_gap_pt);
                    }
                }
            }
            PdfBlockNode::Spacer { height_pt } => {
                self.push_space(*height_pt);
            }
            PdfBlockNode::Rule {
                thickness_pt,
                space_before_pt,
                space_after_pt,
            } => {
                if let Some(sb) = space_before_pt {
                    self.push_space(*sb);
                }
                self.units.push(LayoutUnit {
                    ops: vec![LayoutOp::Rule {
                        x: self.content_left,
                        width: self.content_width,
                        thickness: thickness_pt.unwrap_or(0.4).max(0.2),
                        color: parse_hex_color(&self.spec.colors.rule),
                    }],
                    keep_with_next: false,
                    is_space_only: false,
                });
                if let Some(sa) = space_after_pt {
                    self.push_space(*sa);
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// PDF Rendering via krilla
// ---------------------------------------------------------------------------

struct PendingLink {
    rect: Rect,
    url: String,
    alt: String,
}

fn paginate_units(spec: &PdfTemplateSpec, units: Vec<LayoutUnit>) -> Vec<Vec<LayoutOp>> {
    let (_, page_h) = spec.page.size.dimensions_pt();
    let margin_top = spec.page.margins.top;
    let max_y = page_h - spec.page.margins.bottom;

    let mut pages: Vec<Vec<LayoutOp>> = vec![Vec::new()];
    let mut cur_y = margin_top;

    let mut i = 0;
    while i < units.len() {
        let unit = &units[i];
        let at_page_top = (cur_y - margin_top).abs() < 0.01;

        if unit.is_space_only && at_page_top {
            i += 1;
            continue;
        }

        let mut needed_h = unit.height();
        if unit.keep_with_next {
            let mut j = i + 1;
            while j < units.len() {
                needed_h += units[j].height();
                if !units[j].is_space_only && !units[j].keep_with_next {
                    break;
                }
                j += 1;
            }
        }

        let usable_h = max_y - margin_top;
        if !at_page_top && cur_y + needed_h > max_y + 0.01 && needed_h <= usable_h {
            pages.push(Vec::new());
            cur_y = margin_top;
            if unit.is_space_only {
                i += 1;
                continue;
            }
        }

        if !at_page_top && cur_y + unit.height() > max_y + 0.01 && unit.height() <= usable_h {
            pages.push(Vec::new());
            cur_y = margin_top;
            if unit.is_space_only {
                i += 1;
                continue;
            }
        }

        for op in &unit.ops {
            let h = op.height();
            cur_y += h;
            pages.last_mut().unwrap().push(op.clone());
        }
        i += 1;
    }

    if pages.len() > 1 && pages.last().is_some_and(Vec::is_empty) {
        pages.pop();
    }
    pages
}

fn render_ops_to_pdf(spec: &PdfTemplateSpec, units: Vec<LayoutUnit>) -> Result<Vec<u8>, String> {
    let (page_w, page_h) = spec.page.size.dimensions_pt();
    let margin_top = spec.page.margins.top;
    let pack = font_pack();
    let pages = paginate_units(spec, units);

    let mut doc = Document::new();
    let settings = PageSettings::from_wh(page_w, page_h)
        .ok_or_else(|| "Invalid page dimensions".to_string())?;

    for page_ops in pages {
        let mut page = doc.start_page_with(settings.clone());
        let mut surface = page.surface();
        let mut pending_links: Vec<PendingLink> = Vec::new();
        let mut y = margin_top;

        for op in page_ops {
            match op {
                LayoutOp::Space(h) => {
                    y += h;
                }
                LayoutOp::Rule {
                    x,
                    width,
                    thickness,
                    color,
                } => {
                    if let Some(rect) = Rect::from_xywh(x, y, width.max(0.1), thickness.max(0.1)) {
                        let mut pb = PathBuilder::new();
                        pb.push_rect(rect);
                        if let Some(path) = pb.finish() {
                            surface.set_stroke(None);
                            surface.set_fill(Some(Fill {
                                paint: color.into(),
                                opacity: NormalizedF32::ONE,
                                rule: FillRule::NonZero,
                            }));
                            surface.draw_path(&path);
                        }
                    }
                    y += thickness;
                }
                LayoutOp::TextLine {
                    runs,
                    ascent,
                    line_height,
                } => {
                    // Center vertical padding inside line_height cleanly
                    let baseline_y = y + ascent + ((line_height - ascent).max(0.0) * 0.25);

                    // Ensure left-to-right emission order on identical baseline_y
                    let mut sorted_runs = runs;
                    sorted_runs.sort_by(|a, b| a.x.total_cmp(&b.x));

                    for pos_span in sorted_runs {
                        let mut run_x = pos_span.x;
                        let segments = shape_styled_span(&pos_span.span);
                        for seg in segments {
                            let font = pack.get(seg.slot).clone();
                            surface.set_fill(Some(Fill {
                                paint: seg.style.color.into(),
                                opacity: NormalizedF32::ONE,
                                rule: FillRule::NonZero,
                            }));
                            if seg.style.synthetic_bold {
                                surface.set_stroke(Some(Stroke {
                                    paint: seg.style.color.into(),
                                    width: (seg.font_size * 0.022).max(0.15),
                                    ..Default::default()
                                }));
                            } else {
                                surface.set_stroke(None);
                            }

                            surface.draw_glyphs(
                                Point::from_xy(run_x, baseline_y),
                                &seg.glyphs,
                                font,
                                &seg.text,
                                seg.font_size,
                                false,
                            );

                            if seg.style.underline && seg.width > 0.1 {
                                let ul_y = baseline_y + seg.font_size * 0.12;
                                let ul_thick = (seg.font_size * 0.05).max(0.4);
                                if let Some(ul_rect) =
                                    Rect::from_xywh(run_x, ul_y, seg.width, ul_thick)
                                {
                                    let mut pb = PathBuilder::new();
                                    pb.push_rect(ul_rect);
                                    if let Some(path) = pb.finish() {
                                        surface.set_stroke(None);
                                        surface.set_fill(Some(Fill {
                                            paint: seg.style.color.into(),
                                            opacity: NormalizedF32::ONE,
                                            rule: FillRule::NonZero,
                                        }));
                                        surface.draw_path(&path);
                                    }
                                }
                            }

                            if let Some(url) = &seg.link_url {
                                if seg.width > 0.1 {
                                    if let Some(rect) = Rect::from_xywh(
                                        run_x,
                                        (baseline_y - seg.ascent).max(0.0),
                                        seg.width,
                                        (seg.ascent + seg.descent).max(1.0),
                                    ) {
                                        // Merge adjacent link rects on the same line with the same URL
                                        let merged = pending_links.last_mut().is_some_and(|prev| {
                                            prev.url == *url
                                                && (prev.rect.top() - rect.top()).abs() < 2.0
                                                && (rect.left() - prev.rect.right()).abs() < 4.0
                                        });
                                        if merged {
                                            let prev = pending_links.last_mut().unwrap();
                                            let l = prev.rect.left().min(rect.left());
                                            let t = prev.rect.top().min(rect.top());
                                            let r = prev.rect.right().max(rect.right());
                                            let b = prev.rect.bottom().max(rect.bottom());
                                            if let Some(new_rect) = Rect::from_ltrb(l, t, r, b) {
                                                prev.rect = new_rect;
                                            }
                                            prev.alt.push_str(&seg.text);
                                        } else {
                                            pending_links.push(PendingLink {
                                                rect,
                                                url: url.clone(),
                                                alt: seg.text.clone(),
                                            });
                                        }
                                    }
                                }
                            }

                            run_x += seg.width;
                        }
                    }
                    y += line_height;
                }
            }
        }

        surface.finish();
        for link in pending_links {
            let annot = LinkAnnotation::new(
                link.rect,
                Target::Action(LinkAction::new(link.url).into()),
            );
            page.add_annotation(Annotation::new_link(annot, Some(link.alt)));
        }
        page.finish();
    }

    doc.finish()
        .map_err(|e| format!("Failed to serialize PDF document: {:?}", e))
}

// ---------------------------------------------------------------------------
// Public Entry Point
// ---------------------------------------------------------------------------

fn pdf_error(message: String) -> CompilationResult {
    CompilationResult {
        success: false,
        pdf_path: None,
        errors: vec![LatexError::simple(None, message, "error")],
    }
}

pub fn compile(
    temp_dir: &Path,
    id: &str,
    pdf_spec: &str,
    resume_data: &str,
) -> CompilationResult {
    let spec: PdfTemplateSpec = match serde_json::from_str(pdf_spec) {
        Ok(s) => s,
        Err(e) => return pdf_error(format!("Invalid PDF template spec: {}", e)),
    };
    if let Err(e) = validate_parsed_spec(&spec) {
        return pdf_error(e);
    }

    let data: ResumeData = match serde_json::from_str(resume_data) {
        Ok(d) => d,
        Err(e) => return pdf_error(format!("Invalid resume data JSON: {}", e)),
    };

    if let Err(e) = fs::create_dir_all(temp_dir) {
        return pdf_error(format!("Failed to create temp dir: {}", e));
    }

    let root = build_root_scope(&data);
    let lists = build_lists(&data);
    let ordered_blocks = reorder_blocks(&spec.blocks, data.section_order.as_deref());

    let (page_w, _) = spec.page.size.dimensions_pt();
    let content_width = page_w - spec.page.margins.left - spec.page.margins.right;
    let mut builder = LayoutBuilder {
        spec: &spec,
        content_left: spec.page.margins.left,
        content_width,
        units: Vec::new(),
    };
    for block in ordered_blocks {
        builder.emit_block(block, &root, &lists, None);
    }

    let pdf_bytes = match render_ops_to_pdf(&spec, builder.units) {
        Ok(bytes) => bytes,
        Err(e) => return pdf_error(e),
    };

    let pdf_file = temp_dir.join(format!("{}.pdf", id));
    if let Err(e) = fs::write(&pdf_file, &pdf_bytes) {
        return pdf_error(format!("Failed to write PDF file: {}", e));
    }

    // Ensure switching back to LaTeX never serves a stale built-in PDF from LAST_COMPILE_HASH.
    latex::forget_document(id);

    let pdf_path = pdf_file
        .to_str()
        .map(|s| s.replace('\\', "/"))
        .unwrap_or_else(|| pdf_file.to_string_lossy().into_owned());

    CompilationResult {
        success: true,
        pdf_path: Some(pdf_path),
        errors: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC_MODERN: &str = include_str!("../templates/modern.pdfspec.json");
    const SPEC_CLASSIC: &str = include_str!("../templates/classic.pdfspec.json");
    const SPEC_MINIMAL: &str = include_str!("../templates/minimal.pdfspec.json");

    fn sample_resume_data() -> ResumeData {
        ResumeData {
            personal: ResumePersonalInfo {
                name: "Alex Morgan".to_string(),
                title: Some("Senior Software Engineer".to_string()),
                email: Some("alex.morgan@example.com".to_string()),
                phone: Some("+1 (555) 019-2834".to_string()),
                location: Some("San Francisco, CA".to_string()),
                website: Some("https://alexmorgan.dev".to_string()),
                linkedin: Some("linkedin.com/in/alexmorgan".to_string()),
                github: Some("github.com/alexmorgan".to_string()),
                summary: Some(
                    "Passionate engineer with experience designing distributed systems, filtering traffic, and flowing workflows."
                        .to_string(),
                ),
            },
            experience: vec![
                ResumeExperienceItem {
                    id: "exp-1".to_string(),
                    role: "Senior Software Engineer".to_string(),
                    company: "Acme Cloud Systems".to_string(),
                    location: Some("San Francisco, CA".to_string()),
                    start_date: Some("Jan 2022".to_string()),
                    end_date: Some("Present".to_string()),
                    bullets: vec![
                        "Architected offline first-class financial pipeline with shuffle & waffle efficiency."
                            .to_string(),
                        "Spearheaded microservices modernization using Rust and TypeScript."
                            .to_string(),
                    ],
                    fields: None,
                },
                ResumeExperienceItem {
                    id: "exp-2".to_string(),
                    role: "Software Engineer".to_string(),
                    company: "VentureTech".to_string(),
                    location: None, // Must NOT fall back to personal.location
                    start_date: Some("Jul 2019".to_string()),
                    end_date: Some("Dec 2021".to_string()),
                    bullets: vec!["Shipped role-based access control.".to_string()],
                    fields: None,
                },
            ],
            education: vec![ResumeEducationItem {
                id: "edu-1".to_string(),
                degree: "B.S. in Computer Science".to_string(),
                institution: "University of Washington".to_string(),
                location: Some("Seattle, WA".to_string()),
                start_date: Some("2015".to_string()),
                end_date: Some("2019".to_string()),
                details: Some("Graduated Magna Cum Laude (GPA: 3.89/4.00)".to_string()),
                fields: None,
            }],
            projects: vec![ResumeProjectItem {
                id: "proj-1".to_string(),
                name: "Vitae Resume Builder".to_string(),
                technologies: Some("Rust, Tauri, React".to_string()),
                link: Some("github.com/alexmorgan/vitae".to_string()),
                bullets: vec!["Built offline desktop PDF engine.".to_string()],
                fields: None,
            }],
            skills: vec![
                ResumeSkillItem {
                    id: "skill-1".to_string(),
                    category: "Languages".to_string(),
                    skills: "Rust, TypeScript, Python, Go".to_string(),
                    fields: None,
                },
                ResumeSkillItem {
                    id: "skill-2".to_string(),
                    category: "Infrastructure".to_string(),
                    skills: "Docker, Kubernetes, AWS".to_string(),
                    fields: None,
                },
            ],
            custom_sections: Some(vec![ResumeCustomSection {
                id: "sec-1".to_string(),
                title: "Certifications".to_string(),
                content: Some("AWS Solutions Architect".to_string()),
                bullets: Some(vec!["Cloud security specialization".to_string()]),
                fields: None,
            }]),
            custom_variables: None,
            custom_lists: None,
            section_order: None,
            source_edited_manually: None,
        }
    }

    #[test]
    fn test_validate_builtin_specs() {
        assert!(validate_pdf_spec(SPEC_MODERN).is_ok());
        assert!(validate_pdf_spec(SPEC_CLASSIC).is_ok());
        assert!(validate_pdf_spec(SPEC_MINIMAL).is_ok());
        assert!(validate_pdf_spec("not json").is_err());
        assert!(validate_pdf_spec(r#"{"version":2}"#).is_err());
    }

    #[test]
    fn test_embedded_fonts_parse_and_have_latin_glyphs() {
        for slot in [
            FontSlot::RomanRegular,
            FontSlot::RomanBold,
            FontSlot::RomanItalic,
            FontSlot::RomanBoldItalic,
            FontSlot::RomanCaps,
            FontSlot::SansRegular,
            FontSlot::SansBold,
            FontSlot::SansOblique,
        ] {
            let face = Face::parse(slot.bytes(), 0).expect("embedded font parses");
            assert!(face.glyph_index('A').is_some());
            assert!(face.glyph_index('a').is_some());
            assert!(face.glyph_index('f').is_some());
            assert!(face.glyph_index('i').is_some());
            assert!(face.glyph_index('l').is_some());
        }
        // Verify lmromancaps10-regular maps 'A' and 'a' to distinct glyphs
        let caps = Face::parse(FontSlot::RomanCaps.bytes(), 0).unwrap();
        assert_ne!(caps.glyph_index('A'), caps.glyph_index('a'));

        // Verify punctuation & bullet glyphs exist in roman & sans regular
        for slot in [FontSlot::RomanRegular, FontSlot::SansRegular] {
            let face = Face::parse(slot.bytes(), 0).unwrap();
            assert!(face.glyph_index('•').is_some(), "{:?} missing bullet", slot);
            assert!(face.glyph_index('–').is_some(), "{:?} missing en-dash", slot);
            assert!(face.glyph_index('—').is_some(), "{:?} missing em-dash", slot);
            assert!(face.glyph_index('·').is_some(), "{:?} missing middot", slot);
        }
    }

    #[test]
    fn test_compile_all_three_builtin_specs() {
        let dir = std::env::temp_dir().join(format!("vitae_pdf_test_{}", uuid::Uuid::new_v4()));
        let json = serde_json::to_string(&sample_resume_data()).unwrap();

        for (name, spec) in [
            ("modern", SPEC_MODERN),
            ("classic", SPEC_CLASSIC),
            ("minimal", SPEC_MINIMAL),
        ] {
            let res = compile(&dir, name, spec, &json);
            assert!(res.success, "{} failed: {:?}", name, res.errors);
            let path = PathBuf::from(res.pdf_path.unwrap());
            let bytes = fs::read(&path).unwrap();
            assert!(bytes.starts_with(b"%PDF-"), "{} missing PDF header", name);
            assert!(bytes.len() > 2000, "{} PDF unexpectedly small", name);

            // Check URI link annotations exist for modern and minimal
            if name != "classic" {
                let raw = String::from_utf8_lossy(&bytes);
                assert!(raw.contains("/URI"), "{} missing /URI annotation", name);
                assert!(
                    raw.contains("https://linkedin.com/in/alexmorgan"),
                    "{} missing normalized linkedin URI",
                    name
                );
            }
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_multipage_overflow_and_pagination() {
        let dir = std::env::temp_dir().join(format!("vitae_pdf_multi_{}", uuid::Uuid::new_v4()));
        let mut data = sample_resume_data();
        for i in 0..18 {
            data.experience.push(ResumeExperienceItem {
                id: format!("exp-extra-{}", i),
                role: format!("Staff Engineer {}", i),
                company: format!("Company {}", i),
                location: Some("Remote".to_string()),
                start_date: Some("2020".to_string()),
                end_date: Some("2024".to_string()),
                bullets: vec![
                    "Designed scalable distributed pipelines with high availability and fault tolerance."
                        .to_string(),
                    "Delivered first-class observability and latency improvements across teams."
                        .to_string(),
                ],
                fields: None,
            });
        }
        let json = serde_json::to_string(&data).unwrap();
        let res = compile(&dir, "multipage", SPEC_MODERN, &json);
        assert!(res.success, "multipage failed: {:?}", res.errors);
        let bytes = fs::read(res.pdf_path.unwrap()).unwrap();
        let raw = String::from_utf8_lossy(&bytes);
        // Count /Type /Page objects (excluding /Type /Pages)
        let page_count = raw.matches("/Type /Page\n").count() + raw.matches("/Type /Page ").count() + raw.matches("/Type /Page/").count();
        assert!(
            page_count >= 2 || raw.contains("/Count 2") || raw.contains("/Count 3"),
            "expected multi-page PDF, raw markers: pages={}",
            page_count
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_no_ligature_codepoints_and_scope_isolation() {
        // Ensure shaping never produces U+FB00..U+FB06 and decomposes pre-existing ligatures
        let span = StyledSpan {
            text: decompose_ligatures_and_clean("offline first flow \u{FB01}le \u{FB02}ow \u{FB03}ce"),
            style: TextStyle {
                font_family: PdfFontFamily::Serif,
                bold: false,
                italic: false,
                small_caps: false,
                underline: false,
                uppercase: false,
                font_size: 11.0,
                color: rgb::Color::new(0, 0, 0),
                synthetic_bold: false,
            },
            link_url: None,
        };
        assert!(!span.text.chars().any(|c| ('\u{FB00}'..='\u{FB06}').contains(&c)));
        assert!(span.text.contains("file flow ffice"));
        let segs = shape_styled_span(&span);
        assert!(!segs.is_empty());
        let total_glyphs: usize = segs.iter().map(|s| s.glyphs.len()).sum();
        assert_eq!(total_glyphs, span.text.chars().count());

        // Verify isolated entry scope does not inherit personal.location
        let data = sample_resume_data();
        let root = build_root_scope(&data);
        let lists = build_lists(&data);
        let exp2 = &lists["experience"][1];
        let sc = entry_scope(exp2.clone(), 1, 2, &root);
        assert_eq!(format_scope_value(sc.lookup("location"), PdfVarMode::Text), "");
        assert_eq!(
            format_scope_value(root.lookup("location"), PdfVarMode::Text),
            "San Francisco, CA"
        );
    }

    #[test]
    fn test_section_order_and_url_normalization() {
        assert_eq!(normalize_absurl("github.com/user"), "https://github.com/user");
        assert_eq!(normalize_absurl("/github.com/user"), "https://github.com/user");
        assert_eq!(normalize_absurl("https://example.com"), "https://example.com");
        assert_eq!(normalize_absurl("mailto:a@b.com"), "mailto:a@b.com");

        let spec: PdfTemplateSpec = serde_json::from_str(SPEC_MODERN).unwrap();
        let order = vec!["skills".to_string(), "projects".to_string(), "education".to_string()];
        let reordered = reorder_blocks(&spec.blocks, Some(&order));
        let section_keys: Vec<&str> = reordered
            .iter()
            .filter_map(|b| match b {
                PdfBlockNode::Section { key, .. } => Some(key.as_str()),
                _ => None,
            })
            .collect();
        // summary stays in place; skills, projects, education come before remaining movable sections
        assert_eq!(
            section_keys,
            vec!["summary", "skills", "projects", "education", "experience", "customSections"]
        );
    }

    #[test]
    fn test_reading_order_and_custom_lists_and_sans() {
        let dir = std::env::temp_dir().join(format!("vitae_pdf_custom_{}", uuid::Uuid::new_v4()));
        let spec_json = r##"{
            "version": 1,
            "page": { "size": "letter", "margins": { "top": 36, "right": 36, "bottom": 36, "left": 36 } },
            "typography": { "fontFamily": "sans", "baseSizePt": 10.0, "lineHeight": 1.2, "paragraphGapPt": 2.0 },
            "colors": { "text": "#111111", "link": "#0055CC", "rule": "#333333" },
            "sectionStyle": {
                "headingSize": "large", "bold": true, "smallCaps": true, "uppercase": false, "align": "left",
                "spaceBeforePt": 6.0, "spaceAfterPt": 3.0,
                "rule": { "enabled": true, "thicknessPt": 0.5, "spaceBeforePt": 2.0, "spaceAfterPt": 3.0 }
            },
            "listStyle": { "bulletChar": "•", "indentPt": 14.0, "bulletGapPt": 5.0, "itemGapPt": 1.0, "topSepPt": 1.0 },
            "blocks": [
                { "type": "header", "align": "left", "spaceAfterPt": 4.0, "lines": [
                    { "type": "paragraph", "fontSize": "huge", "runs": [{ "type": "var", "key": "name", "bold": true }] },
                    { "type": "paragraph", "runs": [{ "type": "var", "key": "clearance", "underline": true }] }
                ]},
                { "type": "rule", "thicknessPt": 0.5, "spaceBeforePt": 2.0, "spaceAfterPt": 4.0 },
                { "type": "section", "key": "publications", "repeatItems": true, "itemSpacingPt": 3.0, "body": [
                    { "type": "heading", "content": [{ "type": "text", "value": "Publications" }] },
                    { "type": "split_row",
                      "left": [{ "type": "var", "key": "pubTitle", "bold": true }],
                      "right": [{ "type": "var", "key": "year" }] },
                    { "type": "conditional", "key": "first", "children": [
                        { "type": "paragraph", "fontSize": "small", "runs": [{ "type": "text", "value": "Featured first entry" }] }
                    ]}
                ]}
            ]
        }"##;
        let mut data = sample_resume_data();
        let mut custom_vars = HashMap::new();
        custom_vars.insert("clearance".to_string(), "Public Trust".to_string());
        data.custom_variables = Some(custom_vars);
        let mut pub_fields = HashMap::new();
        pub_fields.insert("pubTitle".to_string(), "Fast Distributed Rendering".to_string());
        pub_fields.insert("year".to_string(), "2025".to_string());
        let mut custom_lists = HashMap::new();
        custom_lists.insert(
            "publications".to_string(),
            vec![ResumeListItem {
                id: "pub-1".to_string(),
                fields: pub_fields,
                bullets: vec![],
            }],
        );
        data.custom_lists = Some(custom_lists);

        let spec: PdfTemplateSpec = serde_json::from_str(spec_json).unwrap();
        let root = build_root_scope(&data);
        let lists = build_lists(&data);
        let (page_w, _) = spec.page.size.dimensions_pt();
        let mut builder = LayoutBuilder {
            spec: &spec,
            content_left: spec.page.margins.left,
            content_width: page_w - spec.page.margins.left - spec.page.margins.right,
            units: Vec::new(),
        };
        for b in &spec.blocks {
            builder.emit_block(b, &root, &lists, None);
        }
        let pages = paginate_units(&spec, builder.units);
        assert_eq!(pages.len(), 1);

        // Verify baseline separation > 2pt and left-to-right x ordering within every TextLine
        let mut prev_baseline: Option<f32> = None;
        let mut y = spec.page.margins.top;
        for op in &pages[0] {
            match op {
                LayoutOp::Space(h) => y += h,
                LayoutOp::Rule { thickness, .. } => y += thickness,
                LayoutOp::TextLine {
                    runs,
                    ascent,
                    line_height,
                } => {
                    let baseline_y = y + ascent + ((line_height - ascent).max(0.0) * 0.25);
                    if let Some(pb) = prev_baseline {
                        assert!(
                            baseline_y - pb > 2.0,
                            "distinct lines must be separated by > 2pt: {} vs {}",
                            pb,
                            baseline_y
                        );
                    }
                    for w in runs.windows(2) {
                        assert!(w[0].x <= w[1].x, "runs on same line must be left-to-right");
                    }
                    prev_baseline = Some(baseline_y);
                    y += line_height;
                }
            }
        }

        let res = compile(&dir, "custom", spec_json, &serde_json::to_string(&data).unwrap());
        assert!(res.success, "custom sans compile failed: {:?}", res.errors);
        let bytes = fs::read(res.pdf_path.unwrap()).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_header_align_propagates_to_paragraphs_without_explicit_align() {
        let spec_json = r#"{
            "version": 1,
            "page": { "size": "a4", "margins": { "top": 36, "right": 36, "bottom": 36, "left": 36 } },
            "typography": { "fontFamily": "serif", "baseSizePt": 11.0, "lineHeight": 1.2, "paragraphGapPt": 0.0 },
            "blocks": [
                {
                    "type": "header",
                    "align": "center",
                    "lines": [
                        { "type": "paragraph", "runs": [{ "type": "var", "key": "name" }] },
                        { "type": "conditional", "key": "title", "children": [
                            { "type": "paragraph", "runs": [{ "type": "var", "key": "title" }] }
                        ]},
                        { "type": "paragraph", "align": "left", "runs": [{ "type": "text", "value": "Left Override" }] }
                    ]
                }
            ]
        }"#;
        let spec: PdfTemplateSpec = serde_json::from_str(spec_json).unwrap();
        let data = sample_resume_data();
        let root = build_root_scope(&data);
        let lists = build_lists(&data);
        let (page_w, _) = spec.page.size.dimensions_pt();
        let mut builder = LayoutBuilder {
            spec: &spec,
            content_left: spec.page.margins.left,
            content_width: page_w - spec.page.margins.left - spec.page.margins.right,
            units: Vec::new(),
        };
        for b in &spec.blocks {
            builder.emit_block(b, &root, &lists, None);
        }
        let pages = paginate_units(&spec, builder.units);
        let text_lines: Vec<f32> = pages[0]
            .iter()
            .filter_map(|op| match op {
                LayoutOp::TextLine { runs, .. } => Some(runs[0].x),
                _ => None,
            })
            .collect();
        assert_eq!(text_lines.len(), 3);
        // First two paragraphs had align: None -> centered (x > margin_left)
        assert!(text_lines[0] > spec.page.margins.left + 50.0);
        assert!(text_lines[1] > spec.page.margins.left + 50.0);
        // Third paragraph had explicit align: "left" -> flush left
        assert!((text_lines[2] - spec.page.margins.left).abs() < 0.01);
    }

    use std::path::PathBuf;
}
