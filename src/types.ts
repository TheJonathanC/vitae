export interface Document {
  id: string;
  title: string;
  content: string;
  template_id?: string | null;
  resume_data?: string | null;
  created_at: string;
  updated_at: string;
}

export type EnginePreference = "auto" | "latex" | "builtin";
export type EffectiveEngine = "latex" | "builtin";

export interface Template {
  id: string;
  name: string;
  description: string;
  content: string;
  pdf_spec?: string | null;
  is_builtin: boolean;
  created_at: string;
}

export type LatexErrorAction =
  | "open_source"
  | "open_setup"
  | "retry_clean"
  | "switch_builtin";

export interface LatexError {
  line: number | null;
  message: string;
  severity: "error" | "warning" | string;
  code?: string;
  title?: string;
  suggestions?: string[];
  raw_excerpt?: string;
  action?: LatexErrorAction;
}

export interface CompilationResult {
  success: boolean;
  pdf_path?: string;
  errors: LatexError[];
}

export interface UpdateCheckResponse {
  should_update: boolean;
  version: string | null;
  date: string | null;
  body: string | null;
  download_url?: string | null;
}

export interface ResumePersonalInfo {
  name: string;
  title?: string;
  email?: string;
  phone?: string;
  location?: string;
  website?: string;
  linkedin?: string;
  github?: string;
  summary?: string;
}

export interface ResumeExperienceItem {
  id: string;
  role: string;
  company: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  bullets: string[];
  /** Template-specific fields this entry fills, beyond the standard ones. */
  fields?: Record<string, string>;
}

export interface ResumeEducationItem {
  id: string;
  degree: string;
  institution: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  details?: string;
  /** Template-specific fields this entry fills, beyond the standard ones. */
  fields?: Record<string, string>;
}

export interface ResumeProjectItem {
  id: string;
  name: string;
  technologies?: string;
  link?: string;
  bullets: string[];
  /** Template-specific fields this entry fills, beyond the standard ones. */
  fields?: Record<string, string>;
}

export interface ResumeSkillItem {
  id: string;
  category: string;
  skills: string;
  /** Template-specific fields this entry fills, beyond the standard ones. */
  fields?: Record<string, string>;
}

export interface ResumeCustomSection {
  id: string;
  title: string;
  content?: string;
  bullets?: string[];
  /** Template-specific fields this entry fills, beyond the standard ones. */
  fields?: Record<string, string>;
}

/** An entry of a section the template defines itself (e.g. Publications). */
export interface ResumeListItem {
  id: string;
  fields: Record<string, string>;
  bullets: string[];
}

export interface ResumeData {
  personal: ResumePersonalInfo;
  experience: ResumeExperienceItem[];
  education: ResumeEducationItem[];
  projects: ResumeProjectItem[];
  skills: ResumeSkillItem[];
  customSections?: ResumeCustomSection[];
  customVariables?: Record<string, string>;
  /** Entries of template-defined sections, keyed by the section's placeholder name. */
  customLists?: Record<string, ResumeListItem[]>;
  sectionOrder?: string[];
  /**
   * Set when the LaTeX source was edited by hand. The form then stops
   * re-rendering the document so those edits aren't silently overwritten.
   */
  sourceEditedManually?: boolean;
}

export interface ExtractedTemplateField {
  key: string;
  label: string;
  type: "text" | "textarea";
  section?: string;
}

export type BuiltinListKey = "experience" | "education" | "projects" | "skills" | "customSections";

/** A repeating section a template renders, and what each of its entries uses. */
export interface TemplateSectionSchema {
  /** Data key: a built-in list or a key of `customLists`. */
  key: string;
  builtin: boolean;
  /** Heading the template prints for the section, when it is fixed text. */
  heading?: string;
  /** Entry-level placeholders, in the order they first appear. */
  fields: string[];
  hasBullets: boolean;
}

export interface ExtractedTemplateAnalysis {
  /** True when the template renders at least one repeating section. */
  hasStandardStructure: boolean;
  /** Built-in sections the template renders, in template order. */
  detectedSections: string[];
  /** Top-level placeholders that aren't standard contact details. */
  customVariables: ExtractedTemplateField[];
  /** Standard contact fields (name, email, ...) the template uses. */
  personalFields: string[];
  /** Every repeating section, built-in or template-defined, in template order. */
  sections: TemplateSectionSchema[];
}

export interface TexInstallCommand {
  manager: string;
  command: string;
}

export interface TexStatus {
  installed: boolean;
  kind: "miktex" | "texlive" | null;
  platform: "windows" | "macos" | "linux";
  linux_command: TexInstallCommand | null;
  binary_path?: string | null;
  version_text?: string | null;
  xelatex_available?: boolean;
  probe_error?: string | null;
}

export interface SetupDiagnostics {
  phase: string;
  exit_code: number | null;
  command: string;
  raw_output: string;
  probable_cause: string;
  solutions: string[];
  can_retry_auto: boolean;
}

export interface TexInstallProgress {
  phase: string;
  message: string;
}

export interface TexPackage {
  name: string;
  size_bytes: number;
  core: boolean;
}

export interface TexOverview {
  kind: "miktex" | "texlive";
  total_bytes: number;
  packages: TexPackage[];
}

export type LibraryKind =
  | "experience"
  | "project"
  | "education"
  | "skill"
  | "certification"
  | "custom";

/** A named variation of personal details; non-empty fields override the base person. */
export interface PersonalVariation {
  id: string;
  label: string;
  name?: string;
  title?: string;
  email?: string;
  phone?: string;
  location?: string;
  website?: string;
  linkedin?: string;
  github?: string;
  summary?: string;
  notes?: string;
}

export interface PersonStore {
  base: ResumePersonalInfo;
  variations: PersonalVariation[];
}

export interface LibraryExperienceItem extends ResumeExperienceItem {
  employmentType?: string;
  technologies?: string;
  tags?: string;
  notes?: string;
}

export interface LibraryEducationItem extends ResumeEducationItem {
  /** Base education stays included across profiles/jobs by default. */
  isBase?: boolean;
  gpa?: string;
  honors?: string;
  coursework?: string;
  tags?: string;
}

export interface LibraryProjectItem extends ResumeProjectItem {
  role?: string;
  startDate?: string;
  endDate?: string;
  tags?: string;
  notes?: string;
}

export interface LibrarySkillItem extends ResumeSkillItem {
  tags?: string;
  notes?: string;
}

export interface LibraryCertificationItem {
  id: string;
  name: string;
  issuer?: string;
  date?: string;
  expiryDate?: string;
  credentialId?: string;
  link?: string;
  skills?: string;
  notes?: string;
}

export interface LibraryCustomItem {
  id: string;
  sectionTitle: string;
  title: string;
  subtitle?: string;
  date?: string;
  description?: string;
  bullets: string[];
  tags?: string;
}

/** A row from the backend; `data` is the item's JSON without its id. */
export interface LibraryRow {
  id: string;
  kind: LibraryKind;
  data: string;
  created_at: string;
  updated_at: string;
}

/** The reusable entries a user has saved, each carrying its library id. */
export interface Library {
  experience: LibraryExperienceItem[];
  project: LibraryProjectItem[];
  education: LibraryEducationItem[];
  skill: LibrarySkillItem[];
  certification: LibraryCertificationItem[];
  custom: LibraryCustomItem[];
}

/** Which library entries a profile includes, plus its own personal variation, headline and summary. */
export interface ProfileSpec {
  personalVariationId?: string;
  headline: string;
  summary: string;
  experienceIds: string[];
  projectIds: string[];
  educationIds: string[];
  skillIds: string[];
  certificationIds?: string[];
  customIds?: string[];
  /** Selected bullet indices per experience/project id. Omitted means keep all bullets. */
  bulletPicks?: Record<string, number[]>;
  /** Ordered/selected skill names per skill group id. Omitted means keep all skills. */
  skillPicks?: Record<string, string[]>;
}

export interface ProfileRow {
  id: string;
  name: string;
  data: string;
  created_at: string;
  updated_at: string;
}

export interface Profile extends ProfileSpec {
  id: string;
  name: string;
}

export interface AiSettingsView {
  has_key: boolean;
  provider: "anthropic" | "openai" | "gemini" | null;
  provider_name: string | null;
  model: string | null;
}

export interface AiModel {
  id: string;
  created: number;
  recommended: boolean;
}

export interface AiModels {
  provider: "anthropic" | "openai" | "gemini";
  provider_name: string;
  models: AiModel[];
}

export interface RewriteItem {
  id: string;
  text: string;
}

export type PdfPageSize = "a4" | "letter";

export type PdfFontFamily = "serif" | "sans";

export type PdfSizeToken =
  | "huge"
  | "hugeSmall"
  | "large2"
  | "large1"
  | "large"
  | "normal"
  | "small"
  | "footnote";

export interface PdfMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PdfTypographyScale {
  huge: number;
  hugeSmall: number;
  large2: number;
  large1: number;
  large: number;
  normal: number;
  small: number;
  footnote: number;
}

export interface PdfTypographySpec {
  fontFamily: PdfFontFamily;
  baseSizePt: number;
  lineHeight: number;
  paragraphGapPt: number;
  scale: PdfTypographyScale;
}

export interface PdfColorSpec {
  text: string;
  link: string;
  rule: string;
}

export interface PdfSectionRuleSpec {
  enabled: boolean;
  thicknessPt: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
}

export interface PdfSectionStyleSpec {
  headingSize: PdfSizeToken;
  bold: boolean;
  smallCaps: boolean;
  uppercase: boolean;
  align: "left" | "center";
  spaceBeforePt: number;
  spaceAfterPt: number;
  rule: PdfSectionRuleSpec;
}

export interface PdfListStyleSpec {
  bulletChar: string;
  indentPt: number;
  bulletGapPt: number;
  itemGapPt: number;
  topSepPt: number;
  fontSize?: PdfSizeToken;
}

export type PdfInlineNode =
  | {
      type: "text";
      value: string;
      bold?: boolean;
      italic?: boolean;
      smallCaps?: boolean;
      underline?: boolean;
      uppercase?: boolean;
      fontSize?: PdfSizeToken;
      color?: string;
    }
  | {
      type: "var";
      key: string;
      mode?: "text" | "url" | "absurl";
      bold?: boolean;
      italic?: boolean;
      smallCaps?: boolean;
      underline?: boolean;
      uppercase?: boolean;
      fontSize?: PdfSizeToken;
      color?: string;
    }
  | {
      type: "link";
      url: PdfInlineNode[];
      label: PdfInlineNode[];
      bold?: boolean;
      italic?: boolean;
      underline?: boolean;
      fontSize?: PdfSizeToken;
    }
  | {
      type: "inline_cond";
      key: string;
      inverted?: boolean;
      children: PdfInlineNode[];
    }
  | {
      type: "line_break";
    };

export type PdfBlockNode =
  | {
      type: "header";
      align: "center" | "left";
      spaceAfterPt?: number;
      lines: PdfBlockNode[];
    }
  | {
      type: "section";
      key: string;
      conditionalKey?: string;
      repeatItems?: boolean;
      itemSpacingPt?: number;
      body: PdfBlockNode[];
    }
  | {
      type: "conditional";
      key: string;
      inverted?: boolean;
      children: PdfBlockNode[];
    }
  | {
      type: "heading";
      content: PdfInlineNode[];
    }
  | {
      type: "paragraph";
      align?: "left" | "center" | "right";
      fontSize?: PdfSizeToken;
      spaceBeforePt?: number;
      spaceAfterPt?: number;
      runs: PdfInlineNode[];
    }
  | {
      type: "split_row";
      fontSize?: PdfSizeToken;
      spaceBeforePt?: number;
      spaceAfterPt?: number;
      left: PdfInlineNode[];
      right?: PdfInlineNode[];
    }
  | {
      type: "bullets";
      sourceKey?: string;
      fontSize?: PdfSizeToken;
      staticItems?: PdfInlineNode[][];
    }
  | {
      type: "spacer";
      heightPt: number;
    }
  | {
      type: "rule";
      thicknessPt?: number;
      spaceBeforePt?: number;
      spaceAfterPt?: number;
    };

export interface PdfTemplateSpec {
  version: 1;
  page: {
    size: PdfPageSize;
    margins: PdfMargins;
  };
  typography: PdfTypographySpec;
  colors: PdfColorSpec;
  sectionStyle: PdfSectionStyleSpec;
  listStyle: PdfListStyleSpec;
  blocks: PdfBlockNode[];
}

export interface ConversionWarning {
  code: string;
  message: string;
  line?: number;
}

export interface PdfSpecConversionResult {
  spec: PdfTemplateSpec;
  warnings: ConversionWarning[];
  coverage: number;
}
