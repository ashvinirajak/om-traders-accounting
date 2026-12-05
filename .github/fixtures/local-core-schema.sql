-- Local-test-only baseline for legacy tables that predate the checked-in migrations.
-- This fixture is copied into a disposable local migration chain by the CI workflow.
-- DO NOT apply this file to a hosted database; it is not a production migration.
-- No production records, users, or secrets are included.

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique default auth.uid(),
  business_name text not null default 'OM TRADERS',
  address text,
  phone text,
  gstin text,
  created_at timestamptz default now()
);

create table public.parties (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  name text not null,
  party_type text not null check (party_type in ('customer','supplier','both')),
  phone text,
  address text,
  gstin text,
  opening_balance numeric default 0,
  created_at timestamptz default now()
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  name text not null,
  sku text,
  hsn_code text,
  unit text default 'Pcs',
  purchase_rate numeric default 0,
  sale_rate numeric default 0,
  gst_percent numeric default 0,
  opening_stock numeric default 0,
  created_at timestamptz default now()
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  invoice_no text not null,
  invoice_type text not null check (invoice_type in ('purchase','sale')),
  party_id uuid references public.parties(id),
  invoice_date date not null default current_date,
  due_date date,
  subtotal numeric default 0,
  tax_amount numeric default 0,
  discount numeric default 0,
  total_amount numeric default 0,
  status text default 'draft' check (status in ('draft','posted','cancelled')),
  notes text,
  created_at timestamptz default now(),
  unique(owner_id, invoice_type, invoice_no)
);

create table public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  product_id uuid references public.products(id),
  description text,
  quantity numeric not null default 1,
  rate numeric not null default 0,
  gst_percent numeric default 0,
  amount numeric not null default 0
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  party_id uuid references public.parties(id),
  invoice_id uuid references public.invoices(id),
  transaction_type text not null check (transaction_type in ('receipt','payment')),
  transaction_date date not null default current_date,
  amount numeric not null check (amount > 0),
  payment_mode text default 'cash',
  reference_no text,
  notes text,
  created_at timestamptz default now()
);

create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id),
  user_id uuid not null references auth.users(id),
  role text not null default 'employee' check (role in ('admin','employee')),
  permissions jsonb not null default '{"sales":true,"purchase":true,"stock":true,"parties":true,"reports":false}'::jsonb,
  created_at timestamptz default now(),
  unique(owner_id,user_id)
);

create index business_members_owner_id_idx on public.business_members(owner_id);

alter table public.businesses enable row level security;
alter table public.parties enable row level security;
alter table public.products enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;
alter table public.transactions enable row level security;
alter table public.business_members enable row level security;

create policy business_owner_access on public.businesses
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy parties_owner_access on public.parties
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy products_owner_access on public.products
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy invoices_owner_access on public.invoices
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy invoice_items_owner_access on public.invoice_items
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy transactions_owner_access on public.transactions
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
