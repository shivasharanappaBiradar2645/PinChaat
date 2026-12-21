import { NextRequest, NextResponse } from 'next/server';
import { getServiceRoleClient } from '@/lib/supabase/server';
import { getEmbedding, rerankCravingResults } from '@/lib/gemini';
import { checkSemanticSearchRateLimit } from '@/lib/rate-limit';
import { logSearchQuery } from '@/lib/analytics';
import {
  filterApprovedReviews,
  filterHybridFallback,
  HybridCandidateScore,
  MatchedReviewHit,
  PLACE_WITH_REVIEWS_SELECT,
  RawPlaceRow,
  scoreLexicalMatch,
  toCravingCandidate,
  tokenizeQuery,
} from '@/lib/search-utils';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get('q') || '').trim();
  const mode = searchParams.get('mode') || 'semantic'; // 'semantic' | 'keyword'

  if (!query) {
    return NextResponse.json({ results: [] });
  }

  const forwardedFor = request.headers.get('x-forwarded-for');
  const ip = forwardedFor ? forwardedFor.split(',')[0].trim() : '127.0.0.1';

  const supabase = getServiceRoleClient();

  if (mode === 'semantic') {
    const allowed = await checkSemanticSearchRateLimit(ip);
    if (!allowed) {
      return NextResponse.json(
        {
          error: 'Semantic search rate limit reached (max 8/min). Try normal keyword search or wait 60s.',
          rateLimited: true,
          fallbackAvailable: true,
        },
        { status: 429 }
      );
    }

    try {
      const tokens = tokenizeQuery(query);

      // Fetch places catalog & compute query vector embedding in parallel
      const [placesRes, embedRes] = await Promise.all([
        supabase.from('places').select(PLACE_WITH_REVIEWS_SELECT).limit(500),
        getEmbedding(query, 'RETRIEVAL_QUERY').catch((err) => {
          console.warn('[Search] Query embedding warning:', (err as Error).message);
          return null;
        }),
      ]);

      if (placesRes.error) {
        throw placesRes.error;
      }

      const allPlaces = (placesRes.data || []) as unknown as RawPlaceRow[];
      if (allPlaces.length === 0) {
        await logSearchQuery({ query, searchType: 'semantic', resultsCount: 0 });
        return NextResponse.json({ results: [], mode: 'semantic' });
      }

      // Query vector RPCs when embedding succeeded
      const reviewMatchesByPlace = new Map<string, MatchedReviewHit[]>();
      const placeSimByPlace = new Map<string, number>();

      if (embedRes?.embedding) {
        const [reviewRpc, placeRpc] = await Promise.all([
          supabase.rpc('match_reviews', {
            query_embedding: embedRes.embedding,
            match_threshold: 0.52,
            match_count: 20,
          }),
          supabase.rpc('match_places', {
            query_embedding: embedRes.embedding,
            match_threshold: 0.52,
            match_count: 20,
          }),
        ]);

        if (reviewRpc.error) {
          console.warn('[Search] match_reviews warning:', reviewRpc.error.message);
        } else {
          for (const hit of (reviewRpc.data || []) as MatchedReviewHit[]) {
            const list = reviewMatchesByPlace.get(hit.place_id) || [];
            list.push(hit);
            reviewMatchesByPlace.set(hit.place_id, list);
          }
        }

        // match_places is optional until the SQL migration is applied on Supabase
        if (!placeRpc.error && Array.isArray(placeRpc.data)) {
          for (const hit of placeRpc.data as Array<{ place_id: string; similarity: number }>) {
            placeSimByPlace.set(hit.place_id, hit.similarity || 0);
          }
        }
      }

      // Build unified hybrid candidate scores across every spot
      const placeMap = new Map<string, RawPlaceRow>();
      const candidates: HybridCandidateScore[] = allPlaces.map((place) => {
        placeMap.set(place.id, place);
        const matchedReviews = (reviewMatchesByPlace.get(place.id) || []).sort(
          (a, b) => (b.similarity || 0) - (a.similarity || 0)
        );
        const topReviewSim = matchedReviews.length > 0 ? matchedReviews[0].similarity || 0 : 0;
        const placeSim = placeSimByPlace.get(place.id) || 0;
        const vectorSim = Math.max(topReviewSim, placeSim);
        const { score: lexicalScore } = scoreLexicalMatch(place, query, tokens);
        const hybridScore = vectorSim * 0.65 + lexicalScore * 0.55;

        return {
          place,
          vectorSim,
          lexicalScore,
          hybridScore,
          matchedReviews,
        };
      });

      candidates.sort((a, b) => b.hybridScore - a.hybridScore);

      // For small/medium catalogs, pass all spots (up to 30) so spots with 0 reviews or synonym cravings are never missed
      const candidatePool =
        candidates.length <= 30
          ? candidates
          : candidates.filter((c, idx) => idx < 25 || c.lexicalScore > 0 || c.vectorSim >= 0.58).slice(0, 25);

      // Rerank & strictly filter using Gemini Flash
      try {
        const reranked = await rerankCravingResults(
          query,
          candidatePool.map((c) => toCravingCandidate(c.place))
        );

        const candidateById = new Map(candidatePool.map((c) => [c.place.id, c]));
        const finalResults = reranked
          .map((match) => {
            const entry = candidateById.get(match.id);
            if (!entry) return null;
            return {
              ...entry.place,
              reviews: filterApprovedReviews(entry.place.reviews),
              relevanceScore: match.score,
              matchReason: match.reason,
              matchedReviews: entry.matchedReviews.filter((r) => (r.similarity || 0) >= 0.62),
            };
          })
          .filter(Boolean);

        await logSearchQuery({ query, searchType: 'semantic', resultsCount: finalResults.length });

        return NextResponse.json({
          results: finalResults,
          mode: 'semantic',
        });
      } catch (rerankErr) {
        console.warn('[Search] Flash reranker failed, using calibrated hybrid fallback:', (rerankErr as Error).message);
        const fallback = filterHybridFallback(candidates).map((entry) => ({
          ...entry.place,
          reviews: filterApprovedReviews(entry.place.reviews),
          relevanceScore: Number(Math.min(1, entry.hybridScore).toFixed(4)),
          matchedReviews: entry.matchedReviews.filter((r) => (r.similarity || 0) >= 0.65),
        }));

        await logSearchQuery({ query, searchType: 'semantic', resultsCount: fallback.length });

        return NextResponse.json({
          results: fallback,
          mode: 'semantic',
        });
      }
    } catch (err: unknown) {
      console.error('[Search] Semantic search failed, falling back to keyword:', err);
      return runKeywordSearch(supabase, query, true);
    }
  } else {
    return runKeywordSearch(supabase, query, false);
  }
}

async function runKeywordSearch(
  supabase: ReturnType<typeof getServiceRoleClient>,
  query: string,
  isFallback: boolean
) {
  const tokens = tokenizeQuery(query);

  const { data: places, error } = await supabase
    .from('places')
    .select(PLACE_WITH_REVIEWS_SELECT)
    .limit(500);

  if (error) {
    console.error('[Search] Keyword error:', error.message);
    return NextResponse.json({ error: 'Search failed' }, { status: 500 });
  }

  const scored = ((places || []) as unknown as RawPlaceRow[])
    .map((place) => {
      const { score, matchedFields } = scoreLexicalMatch(place, query, tokens);
      return { place, score, matchedFields };
    })
    .filter((item) => item.score >= 0.45)
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);

  const results = scored.map(({ place, score, matchedFields }) => ({
    ...place,
    reviews: filterApprovedReviews(place.reviews),
    relevanceScore: score,
    matchReason: matchedFields.length > 0 ? `Matched in ${matchedFields.join(', ')}` : undefined,
  }));

  await logSearchQuery({ query, searchType: 'keyword', resultsCount: results.length });

  return NextResponse.json({
    results,
    mode: isFallback ? 'keyword-fallback' : 'keyword',
  });
}
