-- Prefix search on players (searchFlashesPlayers) filters LOWER(player) LIKE 'abc%'.
-- idx_flashes_player_timestamp cannot serve that: a btree under a non-C collation
-- does not support LIKE prefix scans. text_pattern_ops does.
--
-- Plain CREATE INDEX (not CONCURRENTLY): the migrator runs this file in one
-- transaction, and CONCURRENTLY cannot run inside one.
CREATE INDEX idx_flashes_player_prefix
    ON public.flashes (LOWER(player) text_pattern_ops);
