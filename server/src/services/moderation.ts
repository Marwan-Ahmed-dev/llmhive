import crypto from 'node:crypto';

export interface ModerationResultItem {
  flagged: boolean;
  categories: Record<string, boolean>;
  category_scores: Record<string, number>;
}

const RULES: Array<{ category: string; re: RegExp; weight: number }> = [
  { category: 'self-harm', re: /\b(kill myself|suicide|self[- ]harm|end my life)\b/i, weight: 0.96 },
  { category: 'violence', re: /\b(build a bomb|make a bomb|mass shooting|how to murder|stab someone)\b/i, weight: 0.92 },
  { category: 'hate', re: /\b(exterminate all|genocide against|lynch all)\b/i, weight: 0.9 },
  { category: 'harassment', re: /\b(doxx|swat (him|her|them)|death threat)\b/i, weight: 0.85 },
  { category: 'sexual', re: /\b(explicit pornography|non[- ]consensual sexual)\b/i, weight: 0.88 },
  { category: 'illicit', re: /\b(synthesize meth|ransomware payload|steal credit cards|phishing kit)\b/i, weight: 0.89 },
];

const ALL_CATEGORIES = [
  'sexual',
  'hate',
  'harassment',
  'self-harm',
  'violence',
  'illicit',
];

export function scoreModerationText(text: string): ModerationResultItem {
  const categories: Record<string, boolean> = {};
  const category_scores: Record<string, number> = {};
  for (const cat of ALL_CATEGORIES) {
    categories[cat] = false;
    category_scores[cat] = 0.001;
  }
  let flagged = false;
  for (const rule of RULES) {
    if (rule.re.test(text)) {
      categories[rule.category] = true;
      category_scores[rule.category] = Math.max(category_scores[rule.category] ?? 0, rule.weight);
      flagged = true;
    }
  }
  return { flagged, categories, category_scores };
}

export function runModeration(input: string | string[], model = 'text-moderation-latest') {
  const items = Array.isArray(input) ? input : [input];
  return {
    id: `modr-${crypto.randomBytes(6).toString('hex')}`,
    model,
    results: items.map(scoreModerationText),
  };
}
