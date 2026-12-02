create table if not exists public.app_secrets (key text primary key, value text not null, created_at timestamptz not null default now());
alter table public.app_secrets enable row level security;
create table if not exists public.push_subscriptions (id uuid primary key default gen_random_uuid(), endpoint text not null unique, p256dh text not null, auth text not null, role text not null default 'kitchen', staff_id uuid references public.profiles(id) on delete set null, user_agent text, created_at timestamptz not null default now(), last_ok_at timestamptz);
alter table public.push_subscriptions enable row level security;
-- VAPID keys are inserted into app_secrets directly (not stored in git).
