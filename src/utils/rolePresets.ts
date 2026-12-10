/**
 * Common roles across industries with the terms a resume for them usually needs.
 * `core` terms weigh more than `related` ones. Used on their own or alongside
 * a pasted job description.
 */
export type RoleCategory =
  | "Business & Operations"
  | "Healthcare & Education"
  | "Marketing, Sales & Support"
  | "Finance, HR & Legal"
  | "Design & Creative"
  | "Engineering & Technology";

export interface RolePreset {
  id: string;
  category: RoleCategory;
  name: string;
  headline: string;
  core: string[];
  related: string[];
}

export const ROLE_CATEGORIES: RoleCategory[] = [
  "Business & Operations",
  "Healthcare & Education",
  "Marketing, Sales & Support",
  "Finance, HR & Legal",
  "Design & Creative",
  "Engineering & Technology",
];

export const ROLE_PRESETS: RolePreset[] = [
  // Business & Operations
  {
    id: "project-manager",
    category: "Business & Operations",
    name: "Project / program manager",
    headline: "Project Manager",
    core: ["project management", "stakeholder management", "budgeting", "risk management", "scheduling", "agile", "scrum", "cross-functional"],
    related: ["pmp", "jira", "kanban", "resource planning", "reporting", "vendor management", "roadmap", "waterfall", "change management", "kpis"],
  },
  {
    id: "operations",
    category: "Business & Operations",
    name: "Operations / logistics manager",
    headline: "Operations Manager",
    core: ["operations management", "process improvement", "supply chain", "inventory management", "scheduling", "vendor management", "budgeting", "kpis"],
    related: ["logistics", "procurement", "lean", "six sigma", "quality control", "warehousing", "forecasting", "erp", "safety compliance", "staff training"],
  },
  {
    id: "admin",
    category: "Business & Operations",
    name: "Executive / administrative assistant",
    headline: "Executive Assistant",
    core: ["calendar management", "scheduling", "office management", "travel coordination", "communication", "microsoft office", "data entry", "event planning"],
    related: ["google workspace", "excel", "powerpoint", "invoicing", "bookkeeping", "vendor management", "documentation", "confidentiality", "record keeping"],
  },
  {
    id: "hospitality",
    category: "Business & Operations",
    name: "Retail / hospitality manager",
    headline: "Store Operations Manager",
    core: ["customer service", "store operations", "inventory management", "staff training", "scheduling", "cash handling", "merchandising", "sales"],
    related: ["point of sale", "guest relations", "conflict resolution", "loss prevention", "budgeting", "quality control", "safety compliance", "team leadership"],
  },
  {
    id: "product-manager",
    category: "Business & Operations",
    name: "Product manager",
    headline: "Product Manager",
    core: ["roadmap", "product strategy", "stakeholder management", "user research", "cross-functional", "prioritization", "agile", "metrics", "go-to-market"],
    related: ["a/b testing", "jira", "sql", "okrs", "kpis", "user stories", "customer interviews", "pricing", "analytics", "scrum", "launch"],
  },

  // Healthcare & Education
  {
    id: "healthcare",
    category: "Healthcare & Education",
    name: "Nurse / healthcare professional",
    headline: "Registered Nurse",
    core: ["patient care", "clinical documentation", "ehr", "hipaa", "triage", "care planning", "medication administration", "patient education"],
    related: ["epic", "bls", "acls", "cpr", "vital signs", "infection control", "interdisciplinary", "case management", "quality improvement", "compliance"],
  },
  {
    id: "education",
    category: "Healthcare & Education",
    name: "Teacher / educator",
    headline: "Educator",
    core: ["curriculum development", "lesson planning", "classroom management", "student assessment", "differentiated instruction", "student engagement", "parent communication"],
    related: ["iep", "special education", "tutoring", "mentoring", "educational technology", "grading", "literacy", "workshop facilitation", "training"],
  },

  // Marketing, Sales & Support
  {
    id: "marketing",
    category: "Marketing, Sales & Support",
    name: "Marketing",
    headline: "Marketing Manager",
    core: ["content marketing", "seo", "campaigns", "analytics", "email marketing", "social media", "brand", "lead generation"],
    related: ["google analytics", "hubspot", "crm", "a/b testing", "paid ads", "copywriting", "conversion rate", "kpis", "budgeting", "market research"],
  },
  {
    id: "sales",
    category: "Marketing, Sales & Support",
    name: "Sales / account executive",
    headline: "Account Executive",
    core: ["quota", "pipeline", "crm", "salesforce", "prospecting", "negotiation", "closing", "revenue growth"],
    related: ["cold outreach", "forecasting", "account management", "customer success", "hubspot", "demos", "upselling", "stakeholder management", "b2b", "saas"],
  },
  {
    id: "customer-success",
    category: "Marketing, Sales & Support",
    name: "Customer support / success",
    headline: "Customer Success Manager",
    core: ["customer success", "onboarding", "retention", "support tickets", "crm", "customer satisfaction", "escalation", "communication"],
    related: ["zendesk", "salesforce", "churn", "upselling", "nps", "csat", "documentation", "training", "stakeholder management"],
  },

  // Finance, HR & Legal
  {
    id: "finance",
    category: "Finance, HR & Legal",
    name: "Finance / accounting",
    headline: "Financial Analyst",
    core: ["financial modeling", "forecasting", "budgeting", "excel", "financial reporting", "variance analysis", "gaap", "audit"],
    related: ["sql", "accounts payable", "reconciliation", "kpis", "sap", "quickbooks", "tax", "cash flow", "stakeholder management", "compliance"],
  },
  {
    id: "hr",
    category: "Finance, HR & Legal",
    name: "Human resources / recruiter",
    headline: "Human Resources Specialist",
    core: ["recruiting", "talent acquisition", "onboarding", "employee relations", "hris", "performance management", "benefits administration", "compliance"],
    related: ["workday", "payroll", "interviewing", "training", "compensation", "policy", "diversity", "conflict resolution", "staffing"],
  },
  {
    id: "legal",
    category: "Finance, HR & Legal",
    name: "Legal / compliance",
    headline: "Compliance & Legal Specialist",
    core: ["compliance", "contract review", "legal research", "regulatory", "risk management", "policy", "due diligence", "documentation"],
    related: ["contracts", "litigation", "gdpr", "privacy", "audit", "negotiation", "governance", "ethics", "reporting"],
  },

  // Design & Creative
  {
    id: "designer",
    category: "Design & Creative",
    name: "UX / product designer",
    headline: "Product Designer",
    core: ["figma", "user research", "wireframing", "prototyping", "design systems", "usability testing", "interaction design", "accessibility"],
    related: ["user flows", "information architecture", "a/b testing", "sketch", "adobe xd", "visual design", "stakeholder management", "design thinking", "cross-functional"],
  },

  // Engineering & Technology
  {
    id: "engineering",
    category: "Engineering & Technology",
    name: "Mechanical / civil / electrical engineer",
    headline: "Project Engineer",
    core: ["cad", "autocad", "solidworks", "quality control", "safety compliance", "project management", "technical documentation", "testing"],
    related: ["matlab", "manufacturing", "structural", "hvac", "osha", "root cause analysis", "troubleshooting", "prototyping", "budgeting"],
  },
  {
    id: "data-analyst",
    category: "Engineering & Technology",
    name: "Data analyst",
    headline: "Data Analyst",
    core: ["sql", "excel", "tableau", "power bi", "data visualization", "dashboards", "statistics", "reporting", "data analysis"],
    related: ["python", "pandas", "looker", "etl", "a/b testing", "stakeholder management", "kpis", "data cleaning", "forecasting", "bigquery", "snowflake"],
  },
  {
    id: "backend",
    category: "Engineering & Technology",
    name: "Backend engineer",
    headline: "Backend Engineer",
    core: ["api design", "rest api", "microservices", "sql", "postgresql", "distributed systems", "docker", "ci/cd", "unit testing", "system design"],
    related: ["python", "java", "golang", "node.js", "redis", "kafka", "aws", "kubernetes", "graphql", "grpc", "caching", "scalability", "observability", "message queues", "performance"],
  },
  {
    id: "frontend",
    category: "Engineering & Technology",
    name: "Frontend engineer",
    headline: "Frontend Engineer",
    core: ["javascript", "typescript", "react", "html", "css", "responsive design", "accessibility", "unit testing", "performance"],
    related: ["redux", "next.js", "vue", "angular", "webpack", "vite", "tailwind", "graphql", "rest api", "figma", "cross-browser", "web vitals", "storybook"],
  },
  {
    id: "fullstack",
    category: "Engineering & Technology",
    name: "Full-stack engineer",
    headline: "Full-Stack Engineer",
    core: ["javascript", "typescript", "react", "node.js", "rest api", "sql", "api design", "ci/cd", "docker"],
    related: ["postgresql", "mongodb", "graphql", "aws", "html", "css", "unit testing", "agile", "redis", "next.js"],
  },
  {
    id: "mobile",
    category: "Engineering & Technology",
    name: "Mobile developer",
    headline: "Mobile Developer",
    core: ["ios", "android", "swift", "kotlin", "mobile app", "rest api", "unit testing", "app store"],
    related: ["react native", "flutter", "swiftui", "jetpack compose", "firebase", "push notifications", "ci/cd", "accessibility", "performance"],
  },
  {
    id: "devops",
    category: "Engineering & Technology",
    name: "DevOps / SRE / cloud engineer",
    headline: "DevOps Engineer",
    core: ["aws", "kubernetes", "docker", "terraform", "ci/cd", "linux", "monitoring", "infrastructure as code", "automation"],
    related: ["azure", "gcp", "ansible", "jenkins", "github actions", "prometheus", "grafana", "helm", "bash", "python", "incident response", "reliability", "security", "observability", "on-call"],
  },
  {
    id: "data-scientist",
    category: "Engineering & Technology",
    name: "Data scientist / ML engineer",
    headline: "Data Scientist",
    core: ["python", "machine learning", "statistics", "sql", "pandas", "scikit-learn", "model deployment", "feature engineering", "a/b testing"],
    related: ["tensorflow", "pytorch", "deep learning", "nlp", "llm", "spark", "airflow", "mlops", "experimentation", "data pipeline", "docker", "aws"],
  },
  {
    id: "qa",
    category: "Engineering & Technology",
    name: "QA / test engineer",
    headline: "QA Engineer",
    core: ["test automation", "unit testing", "integration testing", "test plans", "selenium", "ci/cd", "bug tracking", "regression testing"],
    related: ["cypress", "playwright", "jest", "api testing", "postman", "jira", "agile", "performance testing", "python", "sql"],
  },
];

export const findRolePreset = (id: string): RolePreset | undefined => ROLE_PRESETS.find((p) => p.id === id);
