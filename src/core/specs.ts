export type LocaleCode = "US_CA_UK_DE" | "FR_IT_ES_JP";

export interface LocaleSpec {
  code: LocaleCode;
  label: string;
  markets: string;
  maxStaticKb: number;
  maxHtml5Kb: number;
}

export const LOCALE_SPECS: Record<LocaleCode, LocaleSpec> = {
  US_CA_UK_DE: {
    code: "US_CA_UK_DE",
    label: "US / CA / UK / DE",
    markets: "United States, Canada, United Kingdom, Germany",
    maxStaticKb: 40,
    maxHtml5Kb: 200,
  },
  FR_IT_ES_JP: {
    code: "FR_IT_ES_JP",
    label: "FR / IT / ES / JP",
    markets: "France, Italy, Spain, Japan",
    maxStaticKb: 50,
    maxHtml5Kb: 200,
  },
};

export interface AdSlotSpec {
  id: string;
  name: string;
  width: number;
  height: number;
  retina?: boolean;
  placement: string;
}

/**
 * Standard Amazon DSP display creative dimensions (including @2x mobile retina pairs).
 */
export const AMAZON_DSP_SLOTS: AdSlotSpec[] = [
  { id: "mrec", name: "Medium Rectangle", width: 300, height: 250, placement: "Desktop & Mobile Web" },
  { id: "mrec-2x", name: "Medium Rectangle (@2x)", width: 600, height: 500, retina: true, placement: "Mobile Retina" },
  { id: "leaderboard", name: "Leaderboard", width: 728, height: 90, placement: "Desktop Top / Mid" },
  { id: "leaderboard-2x", name: "Leaderboard (@2x)", width: 1456, height: 180, retina: true, placement: "Desktop Retina" },
  { id: "skyscraper", name: "Wide Skyscraper", width: 160, height: 600, placement: "Desktop Rail" },
  { id: "halfpage", name: "Half Page", width: 300, height: 600, placement: "Desktop Rail" },
  { id: "billboard", name: "Large Leaderboard", width: 970, height: 250, placement: "Desktop Billboard" },
  { id: "mobile-lb", name: "Mobile Leaderboard", width: 320, height: 50, placement: "Mobile Web / App" },
  { id: "mobile-lb-2x", name: "Mobile Leaderboard (@2x)", width: 640, height: 100, retina: true, placement: "Mobile Retina" },
  { id: "mobile-aa", name: "Mobile Banner", width: 414, height: 125, placement: "Amazon Mobile App" },
];

export const ALLOWED_STATIC_FORMATS = ["png", "jpg", "jpeg", "gif"] as const;

export type RoutingOwner = "deterministic" | "hybrid" | "llm";

export interface PolicyRoutingEntry {
  category: string;
  owner: RoutingOwner;
  deterministicCheck: string;
  llmCheck: string;
  why: string;
}

export const POLICY_ROUTING_MAP: PolicyRoutingEntry[] = [
  {
    category: "Dimensions & File Size",
    owner: "deterministic",
    deterministicCheck: "Exact pixel dimensions against Amazon DSP slot table + locale static KB ceiling (40 KB US/CA/UK/DE, 50 KB FR/IT/ES/JP).",
    llmCheck: "None needed.",
    why: "Exact integer and byte constraints should never depend on an LLM reading metadata.",
  },
  {
    category: "Background & Border",
    owner: "deterministic",
    deterministicCheck: "Inset background luminance + pixel-by-pixel scan of all 4 outer 1px edges for continuous contrasting border + alpha transparency scan.",
    llmCheck: "Only needed if creative uses complex photo bleed with intentional partial framing.",
    why: "Vision encoders downsample and pad images, causing hallucinated borders on pure white edges.",
  },
  {
    category: "Image Quality",
    owner: "hybrid",
    deterministicCheck: "Laplacian sharpness variance, alpha transparency check, and local WCAG contrast scan for unreadable micro-disclaimers.",
    llmCheck: "Semantic visual polish, cropping artifacts, and product photography fidelity.",
    why: "Code catches low-contrast 9px disclaimers and blur objectively; Claude judges visual taste.",
  },
  {
    category: "Animation / Visual Effects",
    owner: "hybrid",
    deterministicCheck: "GIF/video frame duration, loop count, and high-frequency luminance flash rate (>3 flashes/sec).",
    llmCheck: "Distracting motion intent and readability across transitions.",
    why: "Frame timing and flash frequency are exact signals in media headers and pixel diffs.",
  },
  {
    category: "Brand Visibility",
    owner: "llm",
    deterministicCheck: "Contrast check around header/logo regions.",
    llmCheck: "Whether the brand name or logo is clearly identifiable and matches the landing page.",
    why: "Recognizing a brand identity requires semantic vision reasoning.",
  },
  {
    category: "Text & Copy",
    owner: "llm",
    deterministicCheck: "Local contrast telemetry on low-contrast text clusters injected into prompt.",
    llmCheck: "Substantiation of superlatives ('#1 Best Seller'), guarantee claims, punctuation, and CTA accuracy.",
    why: "Copy compliance is semantic and policy-context dependent.",
  },
  {
    category: "Star Ratings",
    owner: "llm",
    deterministicCheck: "None.",
    llmCheck: "Distinguishing official dynamic Amazon star widgets from static or third-party star graphics.",
    why: "Requires visual and semantic interpretation of Amazon badge provenance.",
  },
  {
    category: "Prohibited Content",
    owner: "llm",
    deterministicCheck: "None.",
    llmCheck: "Health/cure claims ('Cures fatigue fast'), restricted categories, and sensitive imagery.",
    why: "Requires domain and regulatory judgment plus per-brand exception context.",
  },
  {
    category: "Overall Creative Quality",
    owner: "hybrid",
    deterministicCheck: "Aggregates deterministic failures (border, spec, transparency, contrast) as hard ground truth.",
    llmCheck: "Holistic creative assessment grounded in verified pixel telemetry.",
    why: "Injecting verified pixel facts prevents the model from contradicting deterministic ground truth.",
  },
];
