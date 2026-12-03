-- Monthly memberships: Stripe takes payment each month from the day the
-- member joined, and each payment adds that month's class credits, which
-- expire when the month ends.

create table if not exists public.membership_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  subtitle text,
  price_pence int not null check (price_pence > 0),
  credits_per_month int not null check (credits_per_month > 0),
  min_months int not null default 0 check (min_months >= 0),
  allow_extras boolean not null default true,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.membership_plans enable row level security;

drop policy if exists "membership_plans readable" on public.membership_plans;
create policy "membership_plans readable" on public.membership_plans
  for select using (active or public.is_admin());

drop policy if exists "membership_plans_admin_write" on public.membership_plans;
create policy "membership_plans_admin_write" on public.membership_plans
  for all using (public.is_admin()) with check (public.is_admin());

-- Price, credits and minimum term are copied in when someone joins, so
-- editing a plan later never changes what existing members signed up to.
create table if not exists public.memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id uuid references public.membership_plans(id) on delete set null,
  plan_name text not null,
  price_pence int not null,
  credits_per_month int not null,
  min_months int not null default 0,
  allow_extras boolean not null default true,
  stripe_subscription_id text not null unique,
  stripe_customer_id text,
  status text not null default 'active',
  started_at timestamptz not null default now(),
  current_period_end timestamptz,
  cancel_at timestamptz,
  -- Set when cancellation is asked for before the minimum term is up; the
  -- membership is then ended automatically once enough months are paid.
  cancel_requested_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists memberships_user_id_idx on public.memberships (user_id);

alter table public.memberships enable row level security;

drop policy if exists "memberships own or admin read" on public.memberships;
create policy "memberships own or admin read" on public.memberships
  for select using (user_id = auth.uid() or public.is_admin());

-- Each monthly payment creates one credit pack; the invoice id stops a
-- retried webhook from giving the same month's credits twice.
alter table public.class_packs
  add column if not exists membership_id uuid references public.memberships(id) on delete set null,
  add column if not exists stripe_invoice_id text;

create unique index if not exists class_packs_stripe_invoice_id_key
  on public.class_packs (stripe_invoice_id) where stripe_invoice_id is not null;
