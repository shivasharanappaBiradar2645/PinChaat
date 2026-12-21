import { buildPlaceEmbeddingText, getEmbedding } from './gemini';
import { filterApprovedReviews, PLACE_WITH_REVIEWS_SELECT, RawPlaceRow } from './search-utils';
import { getServiceRoleClient } from './supabase/server';

/**
 * Best-effort vector embedding sync for a place (writes to pinchaat.places and latest place_profiles if available).
 * Never throws so place creation/moderation still succeeds if Gemini quota or optional columns are absent.
 */
export async function syncPlaceEmbedding(
  supabase: ReturnType<typeof getServiceRoleClient>,
  placeId: string,
  profileId?: string | null
): Promise<{ embedding: number[]; model: string } | null> {
  try {
    const { data: place, error } = await supabase
      .from('places')
      .select(PLACE_WITH_REVIEWS_SELECT)
      .eq('id', placeId)
      .single();

    if (error || !place) return null;

    const typedPlace = place as unknown as RawPlaceRow;
    const approvedReviews = filterApprovedReviews(typedPlace.reviews);
    const embedText = buildPlaceEmbeddingText({
      ...typedPlace,
      reviews: approvedReviews,
    });

    const { embedding, model } = await getEmbedding(embedText, 'RETRIEVAL_DOCUMENT');

    const { error: placeUpdateErr } = await supabase
      .from('places')
      .update({
        embedding,
        embedding_model: model,
      })
      .eq('id', placeId);

    if (placeUpdateErr) {
      // Safe no-op if migration adding places.embedding has not been applied yet
      console.warn('[PlaceEmbedding] Could not update places.embedding:', placeUpdateErr.message);
    }

    const targetProfileId = profileId || typedPlace.latest_profile_id;
    if (targetProfileId) {
      const { error: profileUpdateErr } = await supabase
        .from('place_profiles')
        .update({
          embedding,
          embedding_model: model,
        })
        .eq('id', targetProfileId);

      if (profileUpdateErr) {
        console.warn('[PlaceEmbedding] Could not update place_profiles.embedding:', profileUpdateErr.message);
      }
    }

    return { embedding, model };
  } catch (err) {
    console.warn('[PlaceEmbedding] Sync warning:', (err as Error).message);
    return null;
  }
}
