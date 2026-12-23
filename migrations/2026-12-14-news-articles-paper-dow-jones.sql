-- news_articles.paper: allow the Dow Jones papers (WSJ, Barron's, MarketWatch),
-- added with the owner's bundle subscription, 2026-12-14 (DOW_JONES_NEWS_DESIGN.md).
-- Must be in before the code ships: without it every hourly feed run and every
-- email batch with one of these papers fails (the NPR lesson, 2026-11-18).
-- Applied 2026-12-14 with the owner's approval (schema_migrations 20261214181900).
alter table public.news_articles drop constraint news_articles_paper_check;
alter table public.news_articles add constraint news_articles_paper_check
  check (paper = any (array['nyt','economist','startribune','athletic','npr','wsj','barrons','marketwatch']));
