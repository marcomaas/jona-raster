-- jona-raster: Begriffe-Raster mit Abstimmung für die JONA-Starterwoche (12.12.2026)
--
-- Alle Objekte tragen das Präfix jona_. RLS ist auf jeder Tabelle an und es gibt
-- KEINE Policies: anon und authenticated lesen und schreiben ausschließlich über
-- die SECURITY-DEFINER-Funktionen unten. Moderationsfunktionen verlangen die PIN,
-- die nur als bcrypt-Hash in jona_geheim liegt.
--
-- Idempotent: kann mehrfach eingespielt werden (create if not exists / or replace).

create table if not exists public.jona_kacheln (
  id            text primary key,
  titel         text not null,
  bereich       text not null check (bereich in ('sicher','pruefen','ki','ordnung','gruppe')),
  erlaeuterung  text not null default '',
  herkunft      text not null default 'seed' check (herkunft in ('seed','moderation','gruppe')),
  status        text not null default 'aktiv' check (status in ('aktiv','ausgeblendet')),
  besprochen    boolean not null default false,
  sort          integer not null default 1000,
  erstellt      timestamptz not null default now(),
  geaendert     timestamptz not null default now()
);

-- Welches Gerät hat welchen Vorschlag gemacht (für die Obergrenze von 3).
-- Getrennt von jona_kacheln, damit Geräte-IDs nie ausgeliefert werden.
create table if not exists public.jona_vorschlaege (
  kachel_id text primary key references public.jona_kacheln(id) on delete cascade,
  geraet    text not null,
  erstellt  timestamptz not null default now()
);
create index if not exists jona_vorschlaege_geraet on public.jona_vorschlaege(geraet);

create table if not exists public.jona_status (
  id                  integer primary key default 1 check (id = 1),
  phase               text not null default 'bereit' check (phase in ('bereit','abstimmung','gestoppt','ergebnis')),
  runde_id            bigint,
  stimmen_pro_person  integer not null default 1 check (stimmen_pro_person in (1,3)),
  kachel_version      bigint not null default 1,
  geaendert           timestamptz not null default now()
);
insert into public.jona_status(id) values (1) on conflict do nothing;

-- Show-Steuerung (Fernsehquiz-Ablauf, 11.12.2026). Nur ergänzt, nie entfernt.
alter table public.jona_status add column if not exists countdown_ende  timestamptz;          -- null = offen
alter table public.jona_status add column if not exists endspurt_seit   timestamptz;
alter table public.jona_status add column if not exists balken_sichtbar boolean not null default false;
alter table public.jona_status add column if not exists buehne_frei     boolean not null default false;
alter table public.jona_status add column if not exists ergebnis_seit   timestamptz;
alter table public.jona_status add column if not exists ton_an          boolean not null default true;
alter table public.jona_status add column if not exists lautstaerke     integer not null default 80;
alter table public.jona_status add column if not exists atmo_an         boolean not null default true;  -- Spannungsteppich

create table if not exists public.jona_runden (
  id                  bigserial primary key,
  nr                  integer not null,
  stimmen_pro_person  integer not null,
  gestartet           timestamptz not null default now(),
  gestoppt            timestamptz,
  ergebnis            jsonb,
  gewinner_id         text,
  gleichstand         boolean not null default false
);

create table if not exists public.jona_stimmen (
  id        bigserial primary key,
  runde_id  bigint not null references public.jona_runden(id) on delete cascade,
  kachel_id text not null references public.jona_kacheln(id) on delete cascade,
  geraet    text not null,
  zeit      timestamptz not null default now(),
  unique (runde_id, kachel_id, geraet)
);
create index if not exists jona_stimmen_runde_geraet on public.jona_stimmen(runde_id, geraet);

create table if not exists public.jona_geraete (
  geraet   text primary key,
  erstmals timestamptz not null default now(),
  zuletzt  timestamptz not null default now()
);

create table if not exists public.jona_geheim (
  id       integer primary key default 1 check (id = 1),
  pin_hash text not null
);

create table if not exists public.jona_pin_fehler (
  id   bigserial primary key,
  zeit timestamptz not null default now()
);

create table if not exists public.jona_fundus (
  id         bigserial primary key,
  begriff_id text not null,
  titel      text not null,
  url        text not null,
  warum      text not null default '',
  quelle     text not null default '',
  sort       integer not null default 0,
  importiert timestamptz not null default now(),
  unique (begriff_id, url)
);

alter table public.jona_kacheln     enable row level security;
alter table public.jona_vorschlaege enable row level security;
alter table public.jona_status      enable row level security;
alter table public.jona_runden      enable row level security;
alter table public.jona_stimmen     enable row level security;
alter table public.jona_geraete     enable row level security;
alter table public.jona_geheim      enable row level security;
alter table public.jona_pin_fehler  enable row level security;
alter table public.jona_fundus      enable row level security;

revoke all on public.jona_kacheln, public.jona_vorschlaege, public.jona_status, public.jona_runden,
  public.jona_stimmen, public.jona_geraete, public.jona_geheim, public.jona_pin_fehler, public.jona_fundus
  from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Hilfsfunktionen (nicht für anon aufrufbar)
-- ---------------------------------------------------------------------------

create or replace function public.jona__geraet_ok(p text) returns boolean
language sql immutable as $$
  select p is not null and p ~ '^[A-Za-z0-9_-]{8,64}$'
$$;

create or replace function public.jona__pin_ok(p_pin text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare ok boolean; fehler int;
begin
  select count(*) into fehler from jona_pin_fehler where zeit > now() - interval '10 minutes';
  if fehler >= 30 then return false; end if;
  select (pin_hash = extensions.crypt(coalesce(p_pin,''), pin_hash)) into ok from jona_geheim where id = 1;
  if not coalesce(ok,false) then
    insert into jona_pin_fehler default values;
    return false;
  end if;
  return true;
end $$;

create or replace function public.jona__bump() returns void
language sql security definer set search_path = public as $$
  update jona_status set kachel_version = kachel_version + 1, geaendert = now() where id = 1;
$$;

create or replace function public.jona__kacheln(p_alle boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', k.id, 'titel', k.titel, 'bereich', k.bereich, 'erlaeuterung', k.erlaeuterung,
    'herkunft', k.herkunft, 'status', k.status, 'besprochen', k.besprochen, 'sort', k.sort,
    'erstellt', k.erstellt) order by k.sort, k.erstellt), '[]'::jsonb)
  from jona_kacheln k where p_alle or k.status = 'aktiv'
$$;

create or replace function public.jona__zaehlung(p_runde bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(kachel_id, n), '{}'::jsonb)
  from (select kachel_id, count(*) n from jona_stimmen where runde_id = p_runde group by kachel_id) x
$$;

-- ---------------------------------------------------------------------------
-- Öffentliche Funktionen (anon)
-- ---------------------------------------------------------------------------

-- Gesamtlage für Teilnehmende und Bühne. p_geraet darf null sein (Bühne).
-- Kacheln kommen nur mit, wenn sich ihre Version gegenüber p_version geändert hat.
create or replace function public.jona_lage(p_geraet text default null, p_version bigint default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status; r jona_runden; erg jsonb; res jsonb; meine jsonb := '[]'; vorgeschlagen int := 0;
        letzte jona_runden;
begin
  select * into s from jona_status where id = 1;
  if jona__geraet_ok(p_geraet) then
    insert into jona_geraete(geraet) values (p_geraet)
      on conflict (geraet) do update set zuletzt = now()
      where jona_geraete.zuletzt < now() - interval '15 seconds';
    if s.runde_id is not null then
      select coalesce(jsonb_agg(kachel_id), '[]') into meine from jona_stimmen where runde_id = s.runde_id and geraet = p_geraet;
    end if;
    select count(*) into vorgeschlagen from jona_vorschlaege where geraet = p_geraet;
  end if;
  if s.runde_id is not null then select * into r from jona_runden where id = s.runde_id; end if;
  if s.phase = 'ergebnis' then erg := r.ergebnis; end if;
  select * into letzte from jona_runden where ergebnis is not null and (s.phase = 'ergebnis' or id <> coalesce(s.runde_id, -1))
    order by id desc limit 1;
  res := jsonb_build_object(
    'phase', s.phase,
    'runde', case when r.id is null then null else jsonb_build_object('id', r.id, 'nr', r.nr,
               'stimmen_pro_person', r.stimmen_pro_person, 'gewinner_id', case when s.phase='ergebnis' then r.gewinner_id end,
               'gleichstand', case when s.phase='ergebnis' then r.gleichstand end) end,
    'stimmen_pro_person', s.stimmen_pro_person,
    'kachel_version', s.kachel_version,
    'geraete', (select count(*) from jona_geraete where zuletzt > now() - interval '90 seconds'),
    'stimmen_gesamt', (select count(*) from jona_stimmen where runde_id = s.runde_id),
    'stimmende', (select count(distinct geraet) from jona_stimmen where runde_id = s.runde_id),
    'ergebnis', erg,
    'letzte_runde', case when letzte.id is null then null else jsonb_build_object('nr', letzte.nr, 'ergebnis', letzte.ergebnis, 'gewinner_id', letzte.gewinner_id) end,
    'meine_stimmen', meine,
    'meine_vorschlaege', vorgeschlagen,
    'jetzt', now(),
    'geraete_gesamt', (select count(*) from jona_geraete),
    'countdown_ende', case when s.phase = 'abstimmung' then s.countdown_ende end,
    'endspurt_seit', case when s.phase = 'abstimmung' then s.endspurt_seit end,
    'balken_sichtbar', s.balken_sichtbar,
    'zaehlung', case when s.phase = 'abstimmung' and s.balken_sichtbar then jona__zaehlung(s.runde_id) end,
    'buehne_frei', s.buehne_frei,
    'ergebnis_seit', case when s.phase = 'ergebnis' then s.ergebnis_seit end,
    'ton_an', s.ton_an,
    'lautstaerke', s.lautstaerke,
    'atmo_an', s.atmo_an
  );
  if coalesce(p_version, 0) <> s.kachel_version then
    res := res || jsonb_build_object('kacheln', jona__kacheln(false));
  end if;
  return res;
end $$;

create or replace function public.jona_abstimmen(p_geraet text, p_kachel text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status; n int; k jona_kacheln;
begin
  if not jona__geraet_ok(p_geraet) then return jsonb_build_object('ok', false, 'fehler', 'geraet'); end if;
  perform pg_advisory_xact_lock(hashtext('jona:' || p_geraet));
  select * into s from jona_status where id = 1;
  if s.phase <> 'abstimmung' or s.runde_id is null then
    return jsonb_build_object('ok', false, 'fehler', 'keine_abstimmung');
  end if;
  if s.countdown_ende is not null and now() > s.countdown_ende + interval '1 second' then
    return jsonb_build_object('ok', false, 'fehler', 'zeit_um');
  end if;
  select * into k from jona_kacheln where id = p_kachel;
  if k.id is null or k.status <> 'aktiv' or k.besprochen then
    return jsonb_build_object('ok', false, 'fehler', 'kachel');
  end if;
  if exists (select 1 from jona_stimmen where runde_id = s.runde_id and geraet = p_geraet and kachel_id = p_kachel) then
    return jsonb_build_object('ok', false, 'fehler', 'schon_gestimmt');
  end if;
  select count(*) into n from jona_stimmen where runde_id = s.runde_id and geraet = p_geraet;
  if n >= s.stimmen_pro_person then
    return jsonb_build_object('ok', false, 'fehler', 'keine_stimmen_mehr', 'max', s.stimmen_pro_person);
  end if;
  insert into jona_stimmen(runde_id, kachel_id, geraet) values (s.runde_id, p_kachel, p_geraet);
  return jsonb_build_object('ok', true, 'uebrig', s.stimmen_pro_person - n - 1);
end $$;

create or replace function public.jona_zuruecknehmen(p_geraet text, p_kachel text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status; d int;
begin
  if not jona__geraet_ok(p_geraet) then return jsonb_build_object('ok', false, 'fehler', 'geraet'); end if;
  select * into s from jona_status where id = 1;
  if s.phase <> 'abstimmung' then return jsonb_build_object('ok', false, 'fehler', 'keine_abstimmung'); end if;
  if s.countdown_ende is not null and now() > s.countdown_ende + interval '1 second' then
    return jsonb_build_object('ok', false, 'fehler', 'zeit_um');
  end if;
  delete from jona_stimmen where runde_id = s.runde_id and geraet = p_geraet and kachel_id = p_kachel;
  get diagnostics d = row_count;
  return jsonb_build_object('ok', d > 0);
end $$;

create or replace function public.jona_vorschlagen(p_geraet text, p_titel text, p_erlaeuterung text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int; t text; e text; neu text;
begin
  if not jona__geraet_ok(p_geraet) then return jsonb_build_object('ok', false, 'fehler', 'geraet'); end if;
  perform pg_advisory_xact_lock(hashtext('jona:' || p_geraet));
  t := btrim(regexp_replace(coalesce(p_titel, ''), '\s+', ' ', 'g'));
  e := btrim(coalesce(p_erlaeuterung, ''));
  if char_length(t) < 3 or char_length(t) > 100 then return jsonb_build_object('ok', false, 'fehler', 'laenge_titel'); end if;
  if char_length(e) > 300 then return jsonb_build_object('ok', false, 'fehler', 'laenge_erlaeuterung'); end if;
  select count(*) into n from jona_vorschlaege where geraet = p_geraet;
  if n >= 3 then return jsonb_build_object('ok', false, 'fehler', 'genug_vorschlaege'); end if;
  if (select count(*) from jona_vorschlaege) >= 300 then return jsonb_build_object('ok', false, 'fehler', 'voll'); end if;
  neu := 'g-' || substr(md5(random()::text || clock_timestamp()::text), 1, 10);
  insert into jona_kacheln(id, titel, bereich, erlaeuterung, herkunft, sort)
    values (neu, t, 'gruppe', e, 'gruppe', 5000 + (select count(*) from jona_vorschlaege));
  insert into jona_vorschlaege(kachel_id, geraet) values (neu, p_geraet);
  perform jona__bump();
  return jsonb_build_object('ok', true, 'id', neu, 'uebrig', 2 - n);
end $$;

-- ---------------------------------------------------------------------------
-- Moderation (PIN)
-- ---------------------------------------------------------------------------

create or replace function public.jona_mod_lage(p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  select * into s from jona_status where id = 1;
  return jsonb_build_object(
    'ok', true,
    'phase', s.phase, 'runde_id', s.runde_id, 'stimmen_pro_person', s.stimmen_pro_person,
    'kachel_version', s.kachel_version,
    'kacheln', jona__kacheln(true),
    'zaehlung', jona__zaehlung(s.runde_id),
    'stimmen_gesamt', (select count(*) from jona_stimmen where runde_id = s.runde_id),
    'stimmende', (select count(distinct geraet) from jona_stimmen where runde_id = s.runde_id),
    'geraete', (select count(*) from jona_geraete where zuletzt > now() - interval '90 seconds'),
    'geraete_gesamt', (select count(*) from jona_geraete),
    'jetzt', now(),
    'countdown_ende', s.countdown_ende, 'endspurt_seit', s.endspurt_seit,
    'balken_sichtbar', s.balken_sichtbar, 'buehne_frei', s.buehne_frei, 'ergebnis_seit', s.ergebnis_seit,
    'ton_an', s.ton_an, 'lautstaerke', s.lautstaerke, 'atmo_an', s.atmo_an,
    'runden', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nr', nr, 'stimmen_pro_person', stimmen_pro_person,
                 'gestartet', gestartet, 'gestoppt', gestoppt, 'ergebnis', ergebnis, 'gewinner_id', gewinner_id,
                 'gleichstand', gleichstand) order by id), '[]') from jona_runden),
    'fundus', (select coalesce(jsonb_object_agg(begriff_id, links), '{}') from (
                 select begriff_id, jsonb_agg(jsonb_build_object('titel', titel, 'url', url, 'warum', warum, 'quelle', quelle) order by sort, id) links
                 from jona_fundus group by begriff_id) f)
  );
end $$;

create or replace function public.jona_mod_kachel_speichern(p_pin text, p_id text, p_titel text, p_bereich text, p_erlaeuterung text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t text; neu text;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  t := btrim(coalesce(p_titel, ''));
  if char_length(t) < 1 or char_length(t) > 120 then return jsonb_build_object('ok', false, 'fehler', 'laenge_titel'); end if;
  if p_bereich not in ('sicher','pruefen','ki','ordnung','gruppe') then return jsonb_build_object('ok', false, 'fehler', 'bereich'); end if;
  if p_id is null or p_id = '' then
    neu := 'm-' || substr(md5(random()::text || clock_timestamp()::text), 1, 10);
    insert into jona_kacheln(id, titel, bereich, erlaeuterung, herkunft, sort)
      values (neu, t, p_bereich, coalesce(p_erlaeuterung, ''), 'moderation', 3000 + (select count(*) from jona_kacheln));
  else
    update jona_kacheln set titel = t, bereich = p_bereich, erlaeuterung = coalesce(p_erlaeuterung, ''), geaendert = now()
      where id = p_id;
    if not found then return jsonb_build_object('ok', false, 'fehler', 'unbekannt'); end if;
    neu := p_id;
  end if;
  perform jona__bump();
  return jsonb_build_object('ok', true, 'id', neu);
end $$;

create or replace function public.jona_mod_kachel_status(p_pin text, p_id text, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  if p_status not in ('aktiv','ausgeblendet') then return jsonb_build_object('ok', false, 'fehler', 'status'); end if;
  update jona_kacheln set status = p_status, geaendert = now() where id = p_id;
  perform jona__bump();
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.jona_mod_besprochen(p_pin text, p_id text, p_wert boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  update jona_kacheln set besprochen = p_wert, geaendert = now() where id = p_id;
  perform jona__bump();
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.jona_mod_stimmen_setzen(p_pin text, p_n int)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  if p_n not in (1,3) then return jsonb_build_object('ok', false, 'fehler', 'wert'); end if;
  if (select phase from jona_status where id = 1) = 'abstimmung' then
    return jsonb_build_object('ok', false, 'fehler', 'abstimmung_laeuft');
  end if;
  update jona_status set stimmen_pro_person = p_n, geaendert = now() where id = 1;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.jona_mod_runde_starten(p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status; neu bigint;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  select * into s from jona_status where id = 1 for update;
  if s.phase = 'abstimmung' then return jsonb_build_object('ok', false, 'fehler', 'abstimmung_laeuft'); end if;
  insert into jona_runden(nr, stimmen_pro_person)
    values ((select coalesce(max(nr), 0) + 1 from jona_runden), s.stimmen_pro_person) returning id into neu;
  update jona_status set phase = 'abstimmung', runde_id = neu, countdown_ende = null, endspurt_seit = null,
    buehne_frei = false, ergebnis_seit = null, geaendert = now() where id = 1;
  return jsonb_build_object('ok', true, 'runde_id', neu);
end $$;

create or replace function public.jona_mod_runde_stoppen(p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status; erg jsonb; spitze int; anzahl_spitze int; gew text;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  select * into s from jona_status where id = 1 for update;
  if s.phase <> 'abstimmung' then return jsonb_build_object('ok', false, 'fehler', 'keine_abstimmung'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'titel', k.titel, 'bereich', k.bereich,
           'erlaeuterung', k.erlaeuterung, 'stimmen', x.n) order by x.n desc, k.sort), '[]'),
         max(x.n)
    into erg, spitze
    from (select kachel_id, count(*) n from jona_stimmen where runde_id = s.runde_id group by kachel_id) x
    join jona_kacheln k on k.id = x.kachel_id;
  select count(*) into anzahl_spitze from (select kachel_id from jona_stimmen where runde_id = s.runde_id
    group by kachel_id having count(*) = spitze) y;
  gew := erg -> 0 ->> 'id';
  update jona_runden set gestoppt = now(), ergebnis = erg, gewinner_id = gew, gleichstand = coalesce(anzahl_spitze, 0) > 1
    where id = s.runde_id;
  update jona_status set phase = 'gestoppt', countdown_ende = null, endspurt_seit = null, geaendert = now() where id = 1;
  return jsonb_build_object('ok', true, 'ergebnis', erg, 'gewinner_id', gew, 'gleichstand', coalesce(anzahl_spitze, 0) > 1);
end $$;

create or replace function public.jona_mod_ergebnis_zeigen(p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  update jona_status set phase = 'ergebnis', buehne_frei = false,
    ergebnis_seit = case when phase = 'ergebnis' then ergebnis_seit else now() end, geaendert = now()
    where id = 1 and phase in ('gestoppt','ergebnis');
  return jsonb_build_object('ok', found);
end $$;

-- Nächste Runde: Gewinner auf Wunsch als besprochen markieren, zurück in die Sammelphase.
create or replace function public.jona_mod_naechste_runde(p_pin text, p_gewinner_besprochen boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status; gew text;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  select * into s from jona_status where id = 1 for update;
  if s.phase = 'abstimmung' then return jsonb_build_object('ok', false, 'fehler', 'abstimmung_laeuft'); end if;
  select gewinner_id into gew from jona_runden where id = s.runde_id;
  if p_gewinner_besprochen and gew is not null then
    update jona_kacheln set besprochen = true, geaendert = now() where id = gew;
    perform jona__bump();
  end if;
  update jona_status set phase = 'bereit', runde_id = null, countdown_ende = null, endspurt_seit = null,
    buehne_frei = false, ergebnis_seit = null, geaendert = now() where id = 1;
  return jsonb_build_object('ok', true);
end $$;

-- Testdaten entfernen: Runden aus p_runden (samt Stimmen), Vorschläge und Geräte,
-- deren Geräte-ID mit p_praefix beginnt. Status zurück auf 'bereit'.
-- Seed- und Moderationskacheln bleiben unangetastet.
create or replace function public.jona_mod_test_aufraeumen(p_pin text, p_runden bigint[], p_praefix text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare nk int; nr int;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  if p_praefix is null or char_length(p_praefix) < 5 then return jsonb_build_object('ok', false, 'fehler', 'praefix'); end if;
  update jona_status set phase = 'bereit', runde_id = null, countdown_ende = null, endspurt_seit = null,
    buehne_frei = false, ergebnis_seit = null, balken_sichtbar = false, geaendert = now() where id = 1;
  delete from jona_runden where id = any(coalesce(p_runden, '{}'));
  get diagnostics nr = row_count;
  delete from jona_kacheln where id in (select kachel_id from jona_vorschlaege where geraet like p_praefix || '%');
  get diagnostics nk = row_count;
  delete from jona_stimmen where geraet like p_praefix || '%';
  delete from jona_geraete where geraet like p_praefix || '%';
  perform jona__bump();
  return jsonb_build_object('ok', true, 'runden', nr, 'vorschlaege', nk);
end $$;

-- ---------------------------------------------------------------------------
-- Rechte: Hilfsfunktionen nur intern, öffentliche und Moderations-RPCs für anon.
-- ---------------------------------------------------------------------------
revoke all on function public.jona__geraet_ok(text), public.jona__pin_ok(text), public.jona__bump(),
  public.jona__kacheln(boolean), public.jona__zaehlung(bigint) from public, anon, authenticated;

revoke all on function
  public.jona_lage(text, bigint), public.jona_abstimmen(text, text), public.jona_zuruecknehmen(text, text),
  public.jona_vorschlagen(text, text, text), public.jona_mod_lage(text),
  public.jona_mod_kachel_speichern(text, text, text, text, text), public.jona_mod_kachel_status(text, text, text),
  public.jona_mod_besprochen(text, text, boolean), public.jona_mod_stimmen_setzen(text, int),
  public.jona_mod_runde_starten(text), public.jona_mod_runde_stoppen(text), public.jona_mod_ergebnis_zeigen(text),
  public.jona_mod_naechste_runde(text, boolean), public.jona_mod_test_aufraeumen(text, bigint[], text)
  from public;

grant execute on function
  public.jona_lage(text, bigint), public.jona_abstimmen(text, text), public.jona_zuruecknehmen(text, text),
  public.jona_vorschlagen(text, text, text), public.jona_mod_lage(text),
  public.jona_mod_kachel_speichern(text, text, text, text, text), public.jona_mod_kachel_status(text, text, text),
  public.jona_mod_besprochen(text, text, boolean), public.jona_mod_stimmen_setzen(text, int),
  public.jona_mod_runde_starten(text), public.jona_mod_runde_stoppen(text), public.jona_mod_ergebnis_zeigen(text),
  public.jona_mod_naechste_runde(text, boolean), public.jona_mod_test_aufraeumen(text, bigint[], text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Show-Steuerung aus der Moderation (Fernsehquiz-Ablauf, 11.12.2026)
--   countdown    p_zahl = Sekunden (0 = offen)    endspurt     Einblendung auf Beamer und Handys
--   balken       p_zahl = 1 zeigen, 0 verdecken   buehne_frei  p_zahl = 1 oder 0
--   ton          p_zahl = 1 an, 0 aus             lautstaerke  p_zahl = 0..100
--   atmo         p_zahl = 1 an, 0 aus (Spannungsteppich auf dem Beamer, unabhängig von der Phase)
-- ---------------------------------------------------------------------------
create or replace function public.jona_mod_show(p_pin text, p_aktion text, p_zahl int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jona_status;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  select * into s from jona_status where id = 1 for update;
  if p_aktion = 'countdown' then
    if s.phase <> 'abstimmung' then return jsonb_build_object('ok', false, 'fehler', 'keine_abstimmung'); end if;
    if coalesce(p_zahl, 0) not between 0 and 600 then return jsonb_build_object('ok', false, 'fehler', 'wert'); end if;
    update jona_status set countdown_ende = case when coalesce(p_zahl, 0) = 0 then null
      else now() + make_interval(secs => p_zahl) end, geaendert = now() where id = 1;
  elsif p_aktion = 'endspurt' then
    if s.phase <> 'abstimmung' then return jsonb_build_object('ok', false, 'fehler', 'keine_abstimmung'); end if;
    update jona_status set endspurt_seit = now(), geaendert = now() where id = 1;
  elsif p_aktion = 'balken' then
    update jona_status set balken_sichtbar = coalesce(p_zahl, 0) = 1, geaendert = now() where id = 1;
  elsif p_aktion = 'buehne_frei' then
    update jona_status set buehne_frei = coalesce(p_zahl, 1) = 1, geaendert = now() where id = 1;
  elsif p_aktion = 'ton' then
    update jona_status set ton_an = coalesce(p_zahl, 1) = 1, geaendert = now() where id = 1;
  elsif p_aktion = 'atmo' then
    update jona_status set atmo_an = coalesce(p_zahl, 1) = 1, geaendert = now() where id = 1;
  elsif p_aktion = 'lautstaerke' then
    if coalesce(p_zahl, -1) not between 0 and 100 then return jsonb_build_object('ok', false, 'fehler', 'wert'); end if;
    update jona_status set lautstaerke = p_zahl, geaendert = now() where id = 1;
  else
    return jsonb_build_object('ok', false, 'fehler', 'aktion');
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Gerätezähler leeren (vor dem Seminar, weil Testaufrufe sonst mitzählen).
-- Löscht nur die Geräteliste. Vorschläge, Stimmen und die Obergrenze von drei
-- Vorschlägen je Gerät (jona_vorschlaege) bleiben unberührt.
create or replace function public.jona_mod_geraete_zuruecksetzen(p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not jona__pin_ok(p_pin) then return jsonb_build_object('ok', false, 'fehler', 'pin'); end if;
  delete from jona_geraete where true;  -- pg_safeupdate verlangt ein WHERE
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'entfernt', n);
end $$;

revoke all on function public.jona_mod_show(text, text, int), public.jona_mod_geraete_zuruecksetzen(text) from public;
grant execute on function public.jona_mod_show(text, text, int), public.jona_mod_geraete_zuruecksetzen(text) to anon, authenticated;
