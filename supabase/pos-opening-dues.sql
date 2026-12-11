create table if not exists public.pos_opening_dues (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  customer_name text, customer_phone text,
  source text not null default 'petpooja', source_ref text,
  bill_date timestamptz not null, amount numeric not null check (amount > 0),
  paid_at timestamptz, paid_mode text check (paid_mode in ('cash','upi')), paid_by uuid references public.profiles(id),
  created_at timestamptz not null default now(), unique (source, source_ref)
);
alter table public.pos_opening_dues enable row level security;
-- Filled from pp_orders where payment_type = 'Due Payment' (28 bills, ₹3,816, matches PetPooja's Due Payment Report count).
