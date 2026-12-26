-- Previews' GitHub deployments (#244, docs/specs/previews.md §4.6): a sync claims a preview's next
-- GitHub call before making it, so two syncs at once (the sweep, a status report) never both make
-- it. The claim runs out on its own, so one left by a sync that stopped is taken over.
alter table public.previews add column github_claimed_until timestamptz;
