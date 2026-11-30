alter table public.order_items
  add column if not exists cancel_reason text,
  add column if not exists cancelled_by uuid references public.profiles(id),
  add column if not exists cancelled_at timestamptz;
