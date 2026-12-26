-- The model catalog now lives in the repository (dashboard/lib/catalog.ts, ticket #130): a list that
-- is reviewed with its licence check and tested, not rows to edit by hand. Nothing reads the table
-- any more. What a client chose is not here: it is in settings_versions.settings (alias and Ollama
-- name of each model), which never pointed at this table.
drop table public.model_catalog;
