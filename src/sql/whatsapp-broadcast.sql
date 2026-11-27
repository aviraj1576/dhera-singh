-- WhatsApp broadcasts: contacts, campaigns and per-recipient delivery status.
-- Run once in the Supabase SQL editor. Additive only; safe to re-run.
-- Templates themselves live on Meta (WhatsApp Manager) and are read through the API.

create extension if not exists pgcrypto;

-- People the shop can message on WhatsApp ------------------------------------
create table if not exists public.wa_contacts (
  id               uuid primary key default gen_random_uuid(),
  phone_e164       text not null unique,            -- "+919876543210"
  name             text,                            -- from the contact list
  wa_profile_name  text,                            -- WhatsApp display name, learned when they message us
  tags             text[] not null default '{}',
  opted_in         boolean not null default false,  -- agreed to receive WhatsApp messages from the shop
  opt_in_source    text,                            -- e.g. "csv: in-store register", "manual"
  opted_in_at      timestamptz,
  opted_out_at     timestamptz,                     -- set by STOP replies or Meta error 131050; never messaged again
  source           text not null default 'manual',  -- manual | csv | instagram_lead | whatsapp_inbound
  lead_id          uuid references public.leads(id) on delete set null,
  last_inbound_at  timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists wa_contacts_tags_idx on public.wa_contacts using gin (tags);
create index if not exists wa_contacts_opted_idx on public.wa_contacts (opted_in, opted_out_at);

-- Campaigns -------------------------------------------------------------------
create table if not exists public.wa_broadcasts (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  template_name       text not null,
  template_language   text not null,
  template_category   text,
  template_components jsonb not null default '[]',  -- snapshot of the approved template at send time
  parameter_format    text,                         -- named | positional
  param_mapping       jsonb not null default '{}',  -- param -> {source, fallback | value}
  header_media_id     text,                         -- uploaded image for IMAGE headers (valid 30 days)
  audience            jsonb not null default '{}',  -- {"tags": [...]} ; empty = all opted-in contacts
  status              text not null default 'queued', -- queued | sending | completed | cancelled | failed
  last_error          text,
  created_by          uuid,
  created_at          timestamptz not null default now(),
  started_at          timestamptz,
  completed_at        timestamptz
);
create index if not exists wa_broadcasts_created_idx on public.wa_broadcasts (created_at desc);

create table if not exists public.wa_broadcast_recipients (
  id             uuid primary key default gen_random_uuid(),
  broadcast_id   uuid not null references public.wa_broadcasts(id) on delete cascade,
  contact_id     uuid references public.wa_contacts(id) on delete set null,
  phone_e164     text not null,
  name           text,                               -- name snapshot used for personalisation
  status         text not null default 'queued',    -- queued | sending | sent | delivered | read | failed
  wa_message_id  text unique,
  error_code     integer,
  error_message  text,
  claimed_at     timestamptz,
  sent_at        timestamptz,
  delivered_at   timestamptz,
  read_at        timestamptz,
  failed_at      timestamptz,
  replied_at     timestamptz,
  created_at     timestamptz not null default now(),
  unique (broadcast_id, phone_e164)
);
create index if not exists wa_recipients_status_idx on public.wa_broadcast_recipients (broadcast_id, status);
create index if not exists wa_recipients_phone_idx on public.wa_broadcast_recipients (phone_e164, sent_at desc);

-- Per-campaign counts in one query
create or replace view public.wa_broadcast_stats with (security_invoker = true) as
select
  broadcast_id,
  count(*)                                                        as total,
  count(*) filter (where status in ('queued', 'sending'))         as pending,
  count(*) filter (where status in ('sent', 'delivered', 'read')) as sent,
  count(*) filter (where status in ('delivered', 'read'))         as delivered,
  count(*) filter (where status = 'read')                         as read,
  count(*) filter (where status = 'failed')                       as failed,
  count(*) filter (where replied_at is not null)                  as replied
from public.wa_broadcast_recipients
group by broadcast_id;

-- Server code uses the service role; no anonymous or user access.
alter table public.wa_contacts enable row level security;
alter table public.wa_broadcasts enable row level security;
alter table public.wa_broadcast_recipients enable row level security;
