-- ================================================================
-- Migration: Upgrade PinChaat Semantic Search (Place Embeddings & HNSW)
-- Run this in Supabase SQL Editor on existing databases.
-- ================================================================

-- 1. Add embedding columns to pinchaat.places so places without reviews are searchable by vector
ALTER TABLE pinchaat.places
  ADD COLUMN IF NOT EXISTS embedding VECTOR(768),
  ADD COLUMN IF NOT EXISTS embedding_model TEXT DEFAULT 'gemini-embedding-2';

-- 2. Replace IVFFlat (lists=100) with HNSW so small & growing tables never miss nearest neighbors
DROP INDEX IF EXISTS pinchaat.reviews_embedding_idx;
CREATE INDEX IF NOT EXISTS reviews_embedding_idx ON pinchaat.reviews
USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS places_embedding_idx ON pinchaat.places
USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS place_profiles_embedding_idx ON pinchaat.place_profiles
USING hnsw (embedding vector_cosine_ops);

-- 3. Hardened place-level vector search function
CREATE OR REPLACE FUNCTION pinchaat.match_places(
  query_embedding VECTOR(768),
  match_threshold FLOAT DEFAULT 0.55,
  match_count INT DEFAULT 15
)
RETURNS TABLE (
  place_id UUID,
  name TEXT,
  similarity FLOAT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pinchaat, public, extensions, pg_temp
AS $$
DECLARE
  v_limit INT;
BEGIN
  v_limit := LEAST(COALESCE(match_count, 15), 50);

  RETURN QUERY
  SELECT
    p.id,
    p.name,
    (1 - (p.embedding <=> query_embedding))::FLOAT AS similarity
  FROM pinchaat.places p
  WHERE p.embedding IS NOT NULL
    AND (1 - (p.embedding <=> query_embedding)) > match_threshold
  ORDER BY similarity DESC
  LIMIT v_limit;
END;
$$;

REVOKE EXECUTE ON FUNCTION pinchaat.match_places(VECTOR(768), FLOAT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pinchaat.match_places(VECTOR(768), FLOAT, INT) TO service_role;

-- 4. Tighten default threshold on match_reviews
CREATE OR REPLACE FUNCTION pinchaat.match_reviews(
  query_embedding VECTOR(768),
  match_threshold FLOAT DEFAULT 0.55,
  match_count INT DEFAULT 10
)
RETURNS TABLE (
  review_id UUID,
  place_id UUID,
  content TEXT,
  must_try_dishes TEXT[],
  rating INT,
  similarity FLOAT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pinchaat, public, extensions, pg_temp
AS $$
DECLARE
  v_limit INT;
BEGIN
  v_limit := LEAST(COALESCE(match_count, 10), 50);

  RETURN QUERY
  SELECT
    r.id,
    r.place_id,
    r.content,
    r.must_try_dishes,
    r.rating,
    (1 - (r.embedding <=> query_embedding))::FLOAT AS similarity
  FROM pinchaat.reviews r
  WHERE r.status = 'approved'
    AND r.embedding IS NOT NULL
    AND (1 - (r.embedding <=> query_embedding)) > match_threshold
  ORDER BY similarity DESC
  LIMIT v_limit;
END;
$$;

REVOKE EXECUTE ON FUNCTION pinchaat.match_reviews(VECTOR(768), FLOAT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pinchaat.match_reviews(VECTOR(768), FLOAT, INT) TO service_role;
