-- IMPERIVM profiles, follows, persisted progression, lobbies, and invitations.
-- Uses only public browser keys; row access is enforced by RLS and narrowly scoped RPCs.

create schema if not exists private;

create table if not exists public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    username text not null,
    display_name text not null,
    avatar_url text,
    preferred_nation text,
    games_played integer not null default 0 check (games_played >= 0),
    games_won integer not null default 0 check (games_won >= 0 and games_won <= games_played),
    xp integer not null default 0 check (xp >= 0),
    level integer generated always as (1 + floor(sqrt(xp::numeric / 100))) stored,
    is_guest boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint profile_username_length check (char_length(username) between 3 and 24),
    constraint profile_display_name_length check (char_length(display_name) between 1 and 32)
);

create unique index if not exists profiles_username_lower_idx on public.profiles (lower(username));

create table if not exists public.follows (
    follower_id uuid not null references public.profiles (id) on delete cascade,
    following_id uuid not null references public.profiles (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (follower_id, following_id),
    constraint follows_no_self_follow check (follower_id <> following_id)
);

create index if not exists follows_following_idx on public.follows (following_id);

create table if not exists public.lobbies (
    id uuid primary key default gen_random_uuid(),
    host_profile_id uuid not null references public.profiles (id) on delete cascade,
    title text not null,
    map_id text not null,
    opponent_count smallint not null check (opponent_count between 1 and 8),
    is_public boolean not null default false,
    status text not null default 'waiting' check (status in ('waiting', 'running', 'finished', 'cancelled')),
    invite_hash text not null unique,
    channel_token uuid,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint lobby_title_length check (char_length(title) between 3 and 48)
);

alter table public.lobbies add column if not exists channel_token uuid;

create index if not exists lobbies_public_waiting_idx on public.lobbies (created_at desc) where is_public and status = 'waiting';

create table if not exists public.lobby_players (
    lobby_id uuid not null references public.lobbies (id) on delete cascade,
    profile_id uuid not null references public.profiles (id) on delete cascade,
    seat smallint not null check (seat between 0 and 8),
    nation_id text not null,
    is_ready boolean not null default false,
    is_host boolean not null default false,
    joined_at timestamptz not null default now(),
    primary key (lobby_id, profile_id),
    unique (lobby_id, seat)
);

create index if not exists lobby_players_profile_idx on public.lobby_players (profile_id);

create table if not exists public.lobby_invites (
    id uuid primary key default gen_random_uuid(),
    lobby_id uuid not null references public.lobbies (id) on delete cascade,
    sender_id uuid not null references public.profiles (id) on delete cascade,
    recipient_id uuid not null references public.profiles (id) on delete cascade,
    created_at timestamptz not null default now(),
    accepted_at timestamptz,
    unique (lobby_id, recipient_id),
    constraint lobby_invite_no_self check (sender_id <> recipient_id)
);

create index if not exists lobby_invites_recipient_idx on public.lobby_invites (recipient_id, created_at desc);

create table if not exists public.game_results (
    id uuid primary key default gen_random_uuid(),
    game_id uuid not null,
    lobby_id uuid references public.lobbies (id) on delete set null,
    profile_id uuid not null references public.profiles (id) on delete cascade,
    map_id text not null,
    nation_id text not null,
    won boolean not null,
    xp_awarded integer not null check (xp_awarded >= 0),
    created_at timestamptz not null default now(),
    unique (game_id, profile_id)
);

create index if not exists game_results_profile_idx on public.game_results (profile_id, created_at desc);

create or replace function public.handle_new_imperivm_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_username text;
begin
    v_username := lower(regexp_replace(coalesce(new.raw_user_meta_data ->> 'username', ''), '[^a-zA-Z0-9_]', '', 'g'));
    if char_length(v_username) < 3 then
        v_username := 'player_' || substring(replace(new.id::text, '-', '') from 1 for 10);
    end if;
    if exists (select 1 from public.profiles p where lower(p.username) = v_username) then
        v_username := left(v_username, 13) || '_' || substring(replace(new.id::text, '-', '') from 1 for 8);
    end if;
    insert into public.profiles (id, username, display_name, is_guest)
    values (
        new.id,
        v_username,
        left(coalesce(nullif(new.raw_user_meta_data ->> 'username', ''), v_username), 32),
        coalesce(new.is_anonymous, false)
    )
    on conflict (id) do nothing;
    return new;
end;
$$;

revoke all on function public.handle_new_imperivm_user() from public, anon, authenticated;

drop trigger if exists on_imperivm_auth_user_created on auth.users;
create trigger on_imperivm_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_imperivm_user();

create or replace function public.sync_imperivm_guest_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.profiles set is_guest = coalesce(new.is_anonymous, false), updated_at = now() where id = new.id;
    return new;
end;
$$;

revoke all on function public.sync_imperivm_guest_status() from public, anon, authenticated;
drop trigger if exists on_imperivm_auth_user_status_changed on auth.users;
create trigger on_imperivm_auth_user_status_changed
    after update of is_anonymous on auth.users
    for each row execute function public.sync_imperivm_guest_status();

create or replace function private.is_lobby_member(p_lobby_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.lobby_players lp
        where lp.lobby_id = p_lobby_id and lp.profile_id = (select auth.uid())
    );
$$;

create or replace function private.is_lobby_host(p_lobby_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.lobby_players lp
        where lp.lobby_id = p_lobby_id and lp.profile_id = (select auth.uid()) and lp.is_host
    );
$$;

create or replace function private.has_lobby_invite(p_lobby_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.lobby_invites li
        where li.lobby_id = p_lobby_id and li.recipient_id = (select auth.uid()) and li.accepted_at is null
    );
$$;

revoke all on function private.is_lobby_member(uuid), private.is_lobby_host(uuid), private.has_lobby_invite(uuid) from public, anon;
grant execute on function private.is_lobby_member(uuid), private.is_lobby_host(uuid), private.has_lobby_invite(uuid) to authenticated;
grant usage on schema private to authenticated;

alter table public.profiles enable row level security;
alter table public.follows enable row level security;
alter table public.lobbies enable row level security;
alter table public.lobby_players enable row level security;
alter table public.lobby_invites enable row level security;
alter table public.game_results enable row level security;

revoke all on public.profiles, public.follows, public.lobbies, public.lobby_players, public.lobby_invites, public.game_results from anon, authenticated;
grant select (id, username, display_name, avatar_url, preferred_nation, games_played, games_won, xp, level, is_guest, created_at) on public.profiles to anon, authenticated;
grant update (username, display_name, avatar_url, preferred_nation, updated_at) on public.profiles to authenticated;
grant select, insert, delete on public.follows to authenticated;
grant select (id, host_profile_id, title, map_id, opponent_count, is_public, status, created_at, updated_at, channel_token) on public.lobbies to authenticated;
grant update (title, map_id, opponent_count, is_public, updated_at) on public.lobbies to authenticated;
grant select on public.lobby_players to authenticated;
grant update (nation_id, is_ready) on public.lobby_players to authenticated;
grant select on public.lobby_invites to authenticated;
grant select on public.game_results to authenticated;

drop policy if exists "Public profiles are discoverable" on public.profiles;
create policy "Public profiles are discoverable" on public.profiles
    for select to anon, authenticated using (true);
drop policy if exists "Users update their own profile" on public.profiles;
create policy "Users update their own profile" on public.profiles
    for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

drop policy if exists "Users see follows involving them" on public.follows;
create policy "Users see follows involving them" on public.follows
    for select to authenticated using ((select auth.uid()) in (follower_id, following_id));
drop policy if exists "Users follow profiles" on public.follows;
create policy "Users follow profiles" on public.follows
    for insert to authenticated with check ((select auth.uid()) = follower_id and follower_id <> following_id);
drop policy if exists "Users unfollow profiles" on public.follows;
create policy "Users unfollow profiles" on public.follows
    for delete to authenticated using ((select auth.uid()) = follower_id);

drop policy if exists "Visible lobbies can be read" on public.lobbies;
create policy "Visible lobbies can be read" on public.lobbies
    for select to authenticated using (
        (is_public and status = 'waiting')
        or host_profile_id = (select auth.uid())
        or (select private.is_lobby_member(id))
        or (select private.has_lobby_invite(id))
    );
drop policy if exists "Hosts edit waiting lobbies" on public.lobbies;
create policy "Hosts edit waiting lobbies" on public.lobbies
    for update to authenticated using ((select private.is_lobby_host(id)) and status = 'waiting')
    with check ((select private.is_lobby_host(id)) and status = 'waiting');

drop policy if exists "Lobby members see their lobby roster" on public.lobby_players;
create policy "Lobby members see their lobby roster" on public.lobby_players
    for select to authenticated using (
        profile_id = (select auth.uid())
        or (select private.is_lobby_member(lobby_id))
        or exists (select 1 from public.lobbies l where l.id = lobby_id and l.is_public and l.status = 'waiting')
    );
drop policy if exists "Players update their own lobby settings" on public.lobby_players;
create policy "Players update their own lobby settings" on public.lobby_players
    for update to authenticated using (profile_id = (select auth.uid()))
    with check (profile_id = (select auth.uid()));

drop policy if exists "Recipients and senders see lobby invitations" on public.lobby_invites;
create policy "Recipients and senders see lobby invitations" on public.lobby_invites
    for select to authenticated using ((select auth.uid()) in (recipient_id, sender_id));

drop policy if exists "Users see their own match history" on public.game_results;
create policy "Users see their own match history" on public.game_results
    for select to authenticated using (profile_id = (select auth.uid()));

create or replace function public.create_lobby(
    p_title text,
    p_map_id text,
    p_opponent_count smallint,
    p_is_public boolean,
    p_invite_hash text,
    p_nation_id text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_guest boolean;
    v_lobby_id uuid;
begin
    if v_uid is null then raise exception 'Anmeldung erforderlich'; end if;
    select p.is_guest into v_guest from public.profiles p where p.id = v_uid;
    if coalesce(v_guest, true) then raise exception 'Nur angemeldete Profile können Lobbys erstellen'; end if;
    if p_opponent_count not between 1 and 8 then raise exception 'Ungültige Gegnerzahl'; end if;
    if p_map_id not in ('goldene-ebene','nordmark','wuestenpfad','inselarchipel','saphirmeer','bergpass','flussdelta','pixel-reich') then raise exception 'Unbekannte Karte'; end if;
    if p_invite_hash !~ '^[a-f0-9]{64}$' then raise exception 'Ungültiger Einladungscode'; end if;
    insert into public.lobbies (host_profile_id, title, map_id, opponent_count, is_public, invite_hash)
    values (v_uid, left(trim(p_title), 48), p_map_id, p_opponent_count, coalesce(p_is_public, false), p_invite_hash)
    returning id into v_lobby_id;
    insert into public.lobby_players (lobby_id, profile_id, seat, nation_id, is_ready, is_host)
    values (v_lobby_id, v_uid, 0, p_nation_id, true, true);
    return v_lobby_id;
end;
$$;

create or replace function public.join_lobby_by_invite(p_invite_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_lobby public.lobbies%rowtype;
    v_seat integer;
    v_nation text;
begin
    if v_uid is null then raise exception 'Anmeldung erforderlich'; end if;
    select * into v_lobby from public.lobbies where invite_hash = p_invite_hash and status = 'waiting' for update;
    if not found then raise exception 'Einladung ungültig oder Lobby bereits gestartet'; end if;
    if exists (select 1 from public.lobby_players where lobby_id = v_lobby.id and profile_id = v_uid) then return v_lobby.id; end if;
    select coalesce(max(seat), 0) + 1 into v_seat from public.lobby_players where lobby_id = v_lobby.id;
    if v_seat > v_lobby.opponent_count then raise exception 'Diese Lobby ist bereits voll'; end if;
    select preferred_nation into v_nation from public.profiles where id = v_uid;
    insert into public.lobby_players (lobby_id, profile_id, seat, nation_id)
    values (v_lobby.id, v_uid, v_seat, coalesce(v_nation, 'rome'));
    return v_lobby.id;
end;
$$;

create or replace function public.join_public_lobby(p_lobby_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_lobby public.lobbies%rowtype;
    v_seat integer;
    v_nation text;
begin
    if v_uid is null then raise exception 'Anmeldung erforderlich'; end if;
    select * into v_lobby from public.lobbies where id = p_lobby_id and is_public and status = 'waiting' for update;
    if not found then raise exception 'Diese öffentliche Lobby ist nicht verfügbar'; end if;
    if exists (select 1 from public.lobby_players where lobby_id = v_lobby.id and profile_id = v_uid) then return v_lobby.id; end if;
    select coalesce(max(seat), 0) + 1 into v_seat from public.lobby_players where lobby_id = v_lobby.id;
    if v_seat > v_lobby.opponent_count then raise exception 'Diese Lobby ist bereits voll'; end if;
    select preferred_nation into v_nation from public.profiles where id = v_uid;
    insert into public.lobby_players (lobby_id, profile_id, seat, nation_id)
    values (v_lobby.id, v_uid, v_seat, coalesce(v_nation, 'rome'));
    return v_lobby.id;
end;
$$;

create or replace function public.invite_profile_to_lobby(p_lobby_id uuid, p_recipient_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_invite_id uuid;
begin
    if v_uid is null or (select is_guest from public.profiles where id = v_uid) then raise exception 'Ein angemeldetes Profil ist erforderlich'; end if;
    if not (select private.is_lobby_member(p_lobby_id)) then raise exception 'Du bist nicht in dieser Lobby'; end if;
    if not exists (select 1 from public.follows where follower_id = v_uid and following_id = p_recipient_id) then raise exception 'Folge diesem Profil zuerst'; end if;
    if not exists (select 1 from public.profiles where id = p_recipient_id and not is_guest) then raise exception 'Dieses Profil kann keine Einladungen empfangen'; end if;
    insert into public.lobby_invites (lobby_id, sender_id, recipient_id)
    values (p_lobby_id, v_uid, p_recipient_id)
    on conflict (lobby_id, recipient_id) do update set sender_id = excluded.sender_id, created_at = now(), accepted_at = null
    returning id into v_invite_id;
    return v_invite_id;
end;
$$;

create or replace function public.accept_lobby_invitation(p_invite_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_lobby public.lobbies%rowtype;
    v_invite public.lobby_invites%rowtype;
    v_seat integer;
    v_nation text;
begin
    if v_uid is null then raise exception 'Anmeldung erforderlich'; end if;
    select * into v_invite from public.lobby_invites where id = p_invite_id and recipient_id = v_uid and accepted_at is null;
    if not found then raise exception 'Einladung nicht gefunden'; end if;
    select * into v_lobby from public.lobbies where id = v_invite.lobby_id and status = 'waiting' for update;
    if not found then raise exception 'Die Lobby ist nicht mehr verfügbar'; end if;
    if not exists (select 1 from public.lobby_players where lobby_id = v_lobby.id and profile_id = v_uid) then
        select coalesce(max(seat), 0) + 1 into v_seat from public.lobby_players where lobby_id = v_lobby.id;
        if v_seat > v_lobby.opponent_count then raise exception 'Diese Lobby ist bereits voll'; end if;
        select preferred_nation into v_nation from public.profiles where id = v_uid;
        insert into public.lobby_players (lobby_id, profile_id, seat, nation_id)
        values (v_lobby.id, v_uid, v_seat, coalesce(v_nation, 'rome'));
    end if;
    update public.lobby_invites set accepted_at = now() where id = v_invite.id;
    return v_lobby.id;
end;
$$;

create or replace function public.start_lobby(p_lobby_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
begin
    if v_uid is null or not (select private.is_lobby_host(p_lobby_id)) then raise exception 'Nur der Lobby-Host kann das Spiel starten'; end if;
    update public.lobbies set status = 'running', channel_token = gen_random_uuid(), updated_at = now()
    where id = p_lobby_id and host_profile_id = v_uid and status = 'waiting';
    if not found then raise exception 'Die Lobby kann nicht gestartet werden'; end if;
    return p_lobby_id;
end;
$$;

-- Older running games get a channel token too; RLS still hides it from non-members.
update public.lobbies set channel_token = gen_random_uuid()
where status = 'running' and channel_token is null;

create or replace function public.leave_lobby(p_lobby_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_lobby public.lobbies%rowtype;
begin
    if v_uid is null then raise exception 'Anmeldung erforderlich'; end if;
    select * into v_lobby from public.lobbies where id = p_lobby_id and status in ('waiting', 'running') for update;
    if not found then raise exception 'Diese Lobby ist nicht mehr verfügbar'; end if;
    if not exists (select 1 from public.lobby_players where lobby_id = p_lobby_id and profile_id = v_uid) then
        raise exception 'Du bist nicht Teil dieser Lobby';
    end if;
    if v_lobby.host_profile_id = v_uid then
        update public.lobbies set status = 'cancelled', updated_at = now() where id = p_lobby_id;
        delete from public.lobby_invites where lobby_id = p_lobby_id;
        return 'cancelled';
    end if;
    delete from public.lobby_players where lobby_id = p_lobby_id and profile_id = v_uid;
    delete from public.lobby_invites where lobby_id = p_lobby_id and recipient_id = v_uid;
    return 'left';
end;
$$;

create or replace function public.record_solo_game_result(
    p_game_id uuid,
    p_won boolean,
    p_map_id text,
    p_nation_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_xp integer := case when p_won then 100 else 25 end;
begin
    if v_uid is null then return false; end if;
    insert into public.game_results (game_id, profile_id, map_id, nation_id, won, xp_awarded)
    values (p_game_id, v_uid, p_map_id, p_nation_id, p_won, v_xp)
    on conflict (game_id, profile_id) do nothing;
    if not found then return false; end if;
    update public.profiles set
        games_played = games_played + 1,
        games_won = games_won + case when p_won then 1 else 0 end,
        xp = xp + v_xp,
        updated_at = now()
    where id = v_uid;
    return true;
end;
$$;

create or replace function public.finish_lobby_match(p_lobby_id uuid, p_winner_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_lobby public.lobbies%rowtype;
    v_player record;
    v_won boolean;
    v_xp integer;
begin
    if not (select private.is_lobby_host(p_lobby_id)) then raise exception 'Nur der Lobby-Host kann das Ergebnis speichern'; end if;
    select * into v_lobby from public.lobbies where id = p_lobby_id and status = 'running' for update;
    if not found then raise exception 'Diese Partie läuft nicht'; end if;
    if p_winner_id is not null and not exists (select 1 from public.lobby_players where lobby_id = p_lobby_id and profile_id = p_winner_id) then raise exception 'Sieger gehört nicht zu dieser Lobby'; end if;
    for v_player in select lp.profile_id, lp.nation_id from public.lobby_players lp where lp.lobby_id = p_lobby_id loop
        v_won := p_winner_id is not null and v_player.profile_id = p_winner_id;
        v_xp := case when v_won then 100 else 25 end;
        insert into public.game_results (game_id, lobby_id, profile_id, map_id, nation_id, won, xp_awarded)
        values (p_lobby_id, p_lobby_id, v_player.profile_id, v_lobby.map_id, v_player.nation_id, v_won, v_xp)
        on conflict (game_id, profile_id) do nothing;
        if found then
            update public.profiles set
                games_played = games_played + 1,
                games_won = games_won + case when v_won then 1 else 0 end,
                xp = xp + v_xp,
                updated_at = now()
            where id = v_player.profile_id;
        end if;
    end loop;
    update public.lobbies set status = 'finished', updated_at = now() where id = p_lobby_id;
    return true;
end;
$$;

revoke all on function public.create_lobby(text,text,smallint,boolean,text,text), public.join_lobby_by_invite(text), public.join_public_lobby(uuid), public.invite_profile_to_lobby(uuid,uuid), public.accept_lobby_invitation(uuid), public.start_lobby(uuid), public.leave_lobby(uuid), public.record_solo_game_result(uuid,boolean,text,text), public.finish_lobby_match(uuid,uuid) from public, anon;
grant execute on function public.create_lobby(text,text,smallint,boolean,text,text), public.join_lobby_by_invite(text), public.join_public_lobby(uuid), public.invite_profile_to_lobby(uuid,uuid), public.accept_lobby_invitation(uuid), public.start_lobby(uuid), public.leave_lobby(uuid), public.record_solo_game_result(uuid,boolean,text,text), public.finish_lobby_match(uuid,uuid) to authenticated;

drop policy if exists "Lobby members can read their private realtime channel" on realtime.messages;
create policy "Lobby members can read their private realtime channel" on realtime.messages
    for select to authenticated using (
        extension in ('broadcast', 'presence')
        and (regexp_match((select realtime.topic()), '^lobby:([0-9a-f-]{36})$'))[1] is not null
        and (select private.is_lobby_member(((regexp_match((select realtime.topic()), '^lobby:([0-9a-f-]{36})$'))[1])::uuid))
    );
drop policy if exists "Lobby members can send on their private realtime channel" on realtime.messages;
create policy "Lobby members can send on their private realtime channel" on realtime.messages
    for insert to authenticated with check (
        extension in ('broadcast', 'presence')
        and (regexp_match((select realtime.topic()), '^lobby:([0-9a-f-]{36})$'))[1] is not null
        and (select private.is_lobby_member(((regexp_match((select realtime.topic()), '^lobby:([0-9a-f-]{36})$'))[1])::uuid))
    );

do $$
begin
    if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
        if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lobbies') then
            alter publication supabase_realtime add table public.lobbies;
        end if;
        if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lobby_players') then
            alter publication supabase_realtime add table public.lobby_players;
        end if;
        if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lobby_invites') then
            alter publication supabase_realtime add table public.lobby_invites;
        end if;
    end if;
end;
$$;
