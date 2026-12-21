import type { CravingCandidate } from './gemini';

/**
 * Explicit public columns on pinchaat.places so raw 768-dim embedding vectors are never returned to clients.
 */
export const PUBLIC_PLACE_COLUMNS =
  'id, name, description, summary, address, latitude, longitude, google_maps_url, price_level, average_cost_per_person, tags, cover_image_url, view_count, latest_profile_id, created_at, updated_at';

export const PLACE_WITH_REVIEWS_SELECT = `${PUBLIC_PLACE_COLUMNS}, reviews(id, author_name, rating, content, must_try_dishes, price_paid, status, created_at)`;

export interface RawReviewRow {
  id: string;
  author_name?: string | null;
  rating: number;
  content: string;
  must_try_dishes?: string[] | null;
  price_paid?: number | null;
  status: string;
  created_at?: string;
}

export interface RawPlaceRow {
  id: string;
  name: string;
  description?: string | null;
  summary?: string | null;
  address?: string | null;
  latitude: number;
  longitude: number;
  google_maps_url?: string | null;
  price_level?: string | null;
  average_cost_per_person?: number | null;
  tags?: string[] | null;
  cover_image_url?: string | null;
  view_count?: number;
  latest_profile_id?: string | null;
  created_at?: string;
  updated_at?: string;
  reviews?: RawReviewRow[] | null;
}

export interface MatchedReviewHit {
  review_id?: string;
  place_id: string;
  content: string;
  must_try_dishes?: string[] | null;
  rating?: number;
  similarity?: number;
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'at', 'best', 'craving', 'cravings', 'dish', 'dishes',
  'eat', 'eating', 'find', 'food', 'foodie', 'for', 'get', 'good', 'great', 'i',
  'in', 'is', 'looking', 'me', 'near', 'nice', 'of', 'on', 'or', 'place', 'places',
  'restaurant', 'restaurants', 'some', 'something', 'spot', 'spots', 'stall', 'stalls',
  'tasty', 'the', 'to', 'want', 'where', 'with',
]);

const TOKEN_NORMALIZATIONS: Record<string, string> = {
  wadapav: 'vada pav',
  'wada pav': 'vada pav',
  vadapav: 'vada pav',
  wada: 'vada',
  missal: 'misal',
  omlet: 'omelette',
  omlete: 'omelette',
  omelet: 'omelette',
  ros: 'ross',
  chat: 'chaat',
  panipuri: 'pani puri',
  pavbhaji: 'pav bhaji',
};

/**
 * Normalizes common street-food spelling variations and strips filler words into meaningful search tokens.
 */
export function normalizeFoodText(text: string): string {
  let normalized = text.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [variant, canonical] of Object.entries(TOKEN_NORMALIZATIONS)) {
    const regex = new RegExp(`\\b${variant}\\b`, 'g');
    normalized = normalized.replace(regex, canonical);
  }
  return normalized;
}

export function tokenizeQuery(query: string): string[] {
  const normalized = normalizeFoodText(query);
  const rawTokens = normalized.split(/\s+/).filter(Boolean);
  const meaningful = rawTokens.filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  const tokens = meaningful.length > 0 ? meaningful : rawTokens.filter((t) => t.length >= 2);
  return Array.from(new Set(tokens));
}

export function filterApprovedReviews(reviews?: RawReviewRow[] | null): RawReviewRow[] {
  return (reviews || []).filter((r) => r.status === 'approved');
}

/**
 * Scores lexical/tag/dish overlap across all place metadata and approved reviews.
 * Returns a normalized score in [0, 1] and matched field labels.
 */
export function scoreLexicalMatch(
  place: RawPlaceRow,
  query: string,
  tokens: string[]
): { score: number; matchedFields: string[] } {
  const normQuery = normalizeFoodText(query);
  if (!normQuery || tokens.length === 0) {
    return { score: 0, matchedFields: [] };
  }

  const approvedReviews = filterApprovedReviews(place.reviews);
  const nameText = normalizeFoodText(place.name || '');
  const tagsText = normalizeFoodText((place.tags || []).join(' '));
  const dishesText = normalizeFoodText(
    approvedReviews.flatMap((r) => r.must_try_dishes || []).join(' ')
  );
  const summaryText = normalizeFoodText(place.summary || '');
  const descText = normalizeFoodText(place.description || '');
  const addressText = normalizeFoodText(place.address || '');
  const reviewText = normalizeFoodText(approvedReviews.map((r) => r.content || '').join(' '));

  const fields: Array<{ label: string; text: string; weight: number }> = [
    { label: 'name', text: nameText, weight: 1.0 },
    { label: 'dishes', text: dishesText, weight: 0.95 },
    { label: 'tags', text: tagsText, weight: 0.9 },
    { label: 'summary', text: summaryText, weight: 0.72 },
    { label: 'description', text: descText, weight: 0.68 },
    { label: 'reviews', text: reviewText, weight: 0.65 },
    { label: 'address', text: addressText, weight: 0.6 },
  ];

  const matchedFields = new Set<string>();
  const matchedTokens = new Set<string>();
  let bestFieldScore = 0;

  for (const field of fields) {
    if (!field.text) continue;

    // Exact phrase match inside field
    if (normQuery.length >= 3 && field.text.includes(normQuery)) {
      matchedFields.add(field.label);
      bestFieldScore = Math.max(bestFieldScore, field.weight);
    }

    for (const token of tokens) {
      if (field.text.includes(token)) {
        matchedTokens.add(token);
        matchedFields.add(field.label);
        bestFieldScore = Math.max(bestFieldScore, field.weight * 0.78);
      }
    }
  }

  if (matchedTokens.size === 0 && matchedFields.size === 0) {
    return { score: 0, matchedFields: [] };
  }

  const tokenCoverage = matchedTokens.size / tokens.length;
  // Combine coverage across query tokens with the highest-weighted matching field
  const combined = Math.min(1, bestFieldScore * (0.45 + 0.55 * tokenCoverage));
  return {
    score: Number(combined.toFixed(4)),
    matchedFields: Array.from(matchedFields),
  };
}

export function toCravingCandidate(place: RawPlaceRow): CravingCandidate {
  const approvedReviews = filterApprovedReviews(place.reviews);
  const mustTryDishes = Array.from(
    new Set(
      approvedReviews
        .flatMap((r) => r.must_try_dishes || [])
        .map((d) => d.trim())
        .filter(Boolean)
    )
  );

  return {
    id: place.id,
    name: place.name,
    tags: place.tags || [],
    summary: place.summary,
    description: place.description,
    address: place.address,
    price_level: place.price_level,
    average_cost_per_person: place.average_cost_per_person,
    must_try_dishes: mustTryDishes,
    review_snippets: approvedReviews.map((r) => r.content).filter(Boolean),
  };
}

export interface HybridCandidateScore {
  place: RawPlaceRow;
  vectorSim: number;
  lexicalScore: number;
  hybridScore: number;
  matchedReviews: MatchedReviewHit[];
}

/**
 * Calibrated fallback filter used when Gemini Flash reranker is unavailable.
 * Avoids returning low-similarity food baseline noise (0.50-0.66) when nothing genuinely matches.
 */
export function filterHybridFallback(candidates: HybridCandidateScore[]): HybridCandidateScore[] {
  if (candidates.length === 0) return [];

  const topVector = Math.max(...candidates.map((c) => c.vectorSim), 0);

  const filtered = candidates.filter((c) => {
    const strongLexical = c.lexicalScore >= 0.65;
    const strongVector = c.vectorSim >= 0.72 && topVector - c.vectorSim <= 0.1;
    const reinforcedMatch = c.vectorSim >= 0.65 && c.lexicalScore >= 0.5;
    return strongLexical || strongVector || reinforcedMatch;
  });

  return filtered
    .sort((a, b) => b.hybridScore - a.hybridScore)
    .slice(0, 10);
}
