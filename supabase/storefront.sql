-- Run once in the Supabase SQL editor. Both tables are server-only.
create table if not exists public.product_reviews (
  id uuid primary key default gen_random_uuid(),
  product_code text not null,
  buyer_key text not null,
  rating smallint not null check (rating between 1 and 5),
  body text not null check (char_length(body) between 10 and 1500),
  status text not null default 'pending' check (status in ('pending','published','hidden')),
  created_at timestamptz not null default now(),
  unique(product_code,buyer_key)
);
create index if not exists product_reviews_public on public.product_reviews(product_code,status,created_at desc);
alter table public.product_reviews enable row level security;
revoke all on public.product_reviews from public, anon, authenticated;
grant select, insert, update on public.product_reviews to service_role;

create table if not exists public.cart_reminders (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  token uuid not null default gen_random_uuid() unique,
  cart jsonb not null,
  stripe_session text,
  consent_at timestamptz not null default now(),
  due_at timestamptz not null,
  state text not null default 'pending' check (state in ('pending','sending','sent','cancelled','unsubscribed','failed')),
  updated_at timestamptz not null default now()
);
create index if not exists cart_reminders_due on public.cart_reminders(state,due_at);
alter table public.cart_reminders enable row level security;
revoke all on public.cart_reminders from public, anon, authenticated;
grant select, insert, update, delete on public.cart_reminders to service_role;
