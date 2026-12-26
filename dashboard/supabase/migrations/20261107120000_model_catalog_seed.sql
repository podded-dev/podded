-- The models a client may pick (the catalog), seeded with the three the first installations run.
--
-- Where each value comes from (checked 2026-11-06):
--   license, commercial_use  The model's own official page. Qwen2.5 0.5B and 1.5B: Apache License 2.0,
--                            on ollama.com/library/qwen2.5 and on the Qwen model cards at
--                            huggingface.co (license: apache-2.0); the 3B and 72B are under the
--                            Qwen license, but they are not in this catalog. nomic-embed-text: the
--                            Ollama tag "latest" is the same file as "v1.5" (digest 0a109f422b47), and
--                            the v1.5 page shows the Apache License 2.0, as does Nomic's own model card
--                            (nomic-ai/nomic-embed-text-v1.5). Apache 2.0 allows commercial use.
--   size_gb                  The download size shown on ollama.com (986 MB, 398 MB, 274 MB).
--   min_ram_gb               Nobody publishes this: it is OUR ESTIMATE, the model's size plus room for
--                            the runtime and a working context, rounded up, so the dashboard can warn
--                            about a machine that is too small. Adjust it when a real machine says
--                            otherwise.
--
-- commercial_use is our reading of the license: no page says "commercial use: yes", Apache 2.0 allows it.
-- For nomic-embed-text the license itself is read from the v1.5 tag page (the same file as the default
-- tag), because the default tag's own page states none.
--
-- license_verified stays false: a person checks the license against the source above and flips it
-- (with the service role). Where a license cannot be read from its official page, the row must say
-- license null and commercial_use 'unknown' instead of a guess.
--
-- Correcting a license or a number later is a NEW migration (an update of that row). Never turn this
-- insert into "on conflict do update": that would reset license_verified after a person has set it.
-- Sizes are the figures Ollama shows (MB or GB, as it labels them) rounded to two decimals, so they
-- are approximate.
--
-- Rows are readable by every logged-in user and writable by nobody but the service role (see the
-- schema migration: read policy only, no write privileges for users).

insert into public.model_catalog
  (alias, ollama_name, display_name, kind, license, commercial_use, license_verified, min_ram_gb, size_gb)
values
  ('qwen2.5-1.5b',     'qwen2.5:1.5b',     'Qwen 2.5 1.5B',          'chat',      'Apache-2.0', 'yes', false, 4, 0.99),
  ('qwen2.5-0.5b',     'qwen2.5:0.5b',     'Qwen 2.5 0.5B',          'chat',      'Apache-2.0', 'yes', false, 2, 0.40),
  ('nomic-embed-text', 'nomic-embed-text', 'Nomic Embed Text v1.5',  'embedding', 'Apache-2.0', 'yes', false, 1, 0.27);

comment on column public.model_catalog.min_ram_gb is
  'Our estimate of the memory a machine needs, in GB (the model size plus room for the runtime and a working context). Not published by the model''s authors: show it as an estimate.';
comment on column public.model_catalog.license_verified is
  'True only once a person has checked license and commercial_use against the model''s official page.';
