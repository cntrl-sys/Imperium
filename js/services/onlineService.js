import { getSupabase, isSupabaseConfigured } from "./supabase.js";

export { isSupabaseConfigured };

export async function getSession() {
    const client = await getSupabase();
    if (!client) return { client: null, session: null, user: null };
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return { client, session: data.session, user: data.session?.user || null };
}

export async function signUp(email, password, username) {
    const client = await requireClient();
    const { data, error } = await client.auth.signUp({
        email,
        password,
        options: { data: { username: username.trim() } }
    });
    if (error) throw error;
    return data;
}

export async function signIn(email, password) {
    const client = await requireClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
}

export async function startGuestSession() {
    const client = await requireClient();
    const { data: current } = await client.auth.getSession();
    if (current.session) return current;
    const guestName = `Gast-${crypto.randomUUID().slice(0, 6)}`;
    const { data, error } = await client.auth.signInAnonymously({ options: { data: { username: guestName } } });
    if (error) throw error;
    return data;
}

export async function upgradeGuestAccount(email, password, username) {
    const client = await requireClient();
    const { data, error } = await client.auth.updateUser({
        email,
        password,
        data: { username: username.trim() }
    });
    if (error) throw error;
    return data;
}

export async function signOut() {
    const client = await requireClient();
    const { error } = await client.auth.signOut();
    if (error) throw error;
}

export async function getMyProfile() {
    const { client, user } = await getSession();
    if (!client || !user) return null;
    const { data, error } = await client.from("profiles").select("id,username,display_name,avatar_url,preferred_nation,games_played,games_won,xp,level,is_guest,created_at").eq("id", user.id).single();
    if (error) throw error;
    return data;
}

export async function updateMyProfile({ username, displayName, preferredNation }) {
    const { client, user } = await getSession();
    if (!user) throw new Error("Bitte melde dich zuerst an.");
    const updates = {
        username: username.trim(),
        display_name: displayName.trim(),
        preferred_nation: preferredNation || null,
        updated_at: new Date().toISOString()
    };
    const { data, error } = await client.from("profiles").update(updates).eq("id", user.id).select("id,username,display_name,avatar_url,preferred_nation,games_played,games_won,xp,level,is_guest,created_at").single();
    if (error) throw error;
    return data;
}

export async function searchProfiles(query) {
    const client = await requireClient();
    const clean = query.trim().replace(/[,%()]/g, "");
    if (clean.length < 2) return [];
    const { data, error } = await client.from("profiles")
        .select("id,username,display_name,avatar_url,preferred_nation,games_played,games_won,xp,level,is_guest")
        .ilike("username", `%${clean}%`)
        .limit(20);
    if (error) throw error;
    return data || [];
}

export async function listFollowing() {
    const { client, user } = await getSession();
    if (!user) return [];
    const { data, error } = await client.from("follows")
        .select("following:profiles!follows_following_id_fkey(id,username,display_name,preferred_nation,games_played,games_won,xp,level)")
        .eq("follower_id", user.id);
    if (error) throw error;
    return (data || []).map((row) => row.following).filter(Boolean);
}

export async function followProfile(profileId) {
    const { client, user } = await getSession();
    if (!user) throw new Error("Bitte melde dich zuerst an.");
    if (profileId === user.id) throw new Error("Du kannst deinem eigenen Profil nicht folgen.");
    const { error } = await client.from("follows").insert({ follower_id: user.id, following_id: profileId });
    if (error && error.code !== "23505") throw error;
}

export async function unfollowProfile(profileId) {
    const { client, user } = await getSession();
    if (!user) return;
    const { error } = await client.from("follows").delete().eq("follower_id", user.id).eq("following_id", profileId);
    if (error) throw error;
}

export async function createLobby({ title, mapId, opponentCount, isPublic, nationId }) {
    const client = await requireClient();
    const inviteCode = randomInviteCode();
    const inviteHash = await hashInviteCode(inviteCode);
    const { data, error } = await client.rpc("create_lobby", {
        p_title: title.trim(),
        p_map_id: mapId,
        p_opponent_count: opponentCount,
        p_is_public: isPublic,
        p_invite_hash: inviteHash,
        p_nation_id: nationId
    });
    if (error) throw error;
    return { lobby: data, inviteCode };
}

export async function joinLobbyByInvite(inviteCode) {
    const client = await requireClient();
    const { data, error } = await client.rpc("join_lobby_by_invite", { p_invite_hash: await hashInviteCode(inviteCode) });
    if (error) throw error;
    return data;
}

export async function joinPublicLobby(lobbyId) {
    const client = await requireClient();
    const { data, error } = await client.rpc("join_public_lobby", { p_lobby_id: lobbyId });
    if (error) throw error;
    return data;
}

export async function listPublicLobbies() {
    const client = await requireClient();
    const { data, error } = await client.from("lobbies")
        .select("id,title,host_profile_id,map_id,opponent_count,is_public,status,created_at")
        .eq("is_public", true)
        .eq("status", "waiting")
        .order("created_at", { ascending: false })
        .limit(30);
    if (error) throw error;
    return data || [];
}

export async function getLobby(lobbyId) {
    const client = await requireClient();
    const { data, error } = await client.from("lobbies")
        .select("id,title,host_profile_id,map_id,opponent_count,is_public,status,created_at,channel_token")
        .eq("id", lobbyId)
        .single();
    if (error) throw error;
    const { data: players, error: playerError } = await client.from("lobby_players")
        .select("profile_id,seat,nation_id,is_ready,is_host,joined_at,profile:profiles!lobby_players_profile_id_fkey(username,display_name,level,preferred_nation)")
        .eq("lobby_id", lobbyId)
        .order("seat");
    if (playerError) throw playerError;
    return { ...data, players: players || [] };
}

export async function inviteProfileToLobby(lobbyId, profileId) {
    const client = await requireClient();
    const { error } = await client.rpc("invite_profile_to_lobby", { p_lobby_id: lobbyId, p_recipient_id: profileId });
    if (error) throw error;
}

export async function listLobbyInvitations() {
    const client = await requireClient();
    const { data, error } = await client.from("lobby_invites")
        .select("id,lobby_id,sender_id,created_at,lobby:lobbies(title,map_id,opponent_count),sender:profiles!lobby_invites_sender_id_fkey(username,display_name,level)")
        .is("accepted_at", null)
        .order("created_at", { ascending: false })
        .limit(20);
    if (error) throw error;
    return data || [];
}

export async function acceptLobbyInvitation(inviteId) {
    const client = await requireClient();
    const { data, error } = await client.rpc("accept_lobby_invitation", { p_invite_id: inviteId });
    if (error) throw error;
    return data;
}

export async function subscribeToLobby(lobbyId, { onChange, onBroadcast, onStatus, channelToken } = {}) {
    const { client, session, user } = await getSession();
    if (!user || !session?.access_token) throw new Error("Deine Online-Sitzung ist abgelaufen. Melde dich erneut an.");
    // Realtime keeps its own socket. Attach the current token before subscribing
    // so lobby Postgres Changes are evaluated for the restored signed-in user.
    await client.realtime.setAuth(session.access_token);
    // Pregame channels only carry RLS-protected Postgres changes. Game traffic
    // uses a separate, random capability token created when the host starts.
    const topic = channelToken ? `game:${channelToken}` : `lobby:${lobbyId}`;
    const channel = client.channel(topic, {
        config: { private: false, presence: { key: user.id } }
    });
    if (!channelToken) {
        channel
            .on("postgres_changes", { event: "*", schema: "public", table: "lobbies", filter: `id=eq.${lobbyId}` }, onChange || (() => {}))
            .on("postgres_changes", { event: "*", schema: "public", table: "lobby_players", filter: `lobby_id=eq.${lobbyId}` }, onChange || (() => {}))
            .on("postgres_changes", { event: "*", schema: "public", table: "lobby_invites", filter: `lobby_id=eq.${lobbyId}` }, onChange || (() => {}));
    }
    channel
        .on("broadcast", { event: "game-state" }, ({ payload }) => onBroadcast?.("game-state", payload))
        .on("broadcast", { event: "game-command" }, ({ payload }) => onBroadcast?.("game-command", payload))
        .on("presence", { event: "sync" }, () => onBroadcast?.("presence", channel.presenceState()));
    await subscribeChannel(channel, onStatus);
    if (channelToken) {
        const presenceStatus = await channel.track({ user_id: user.id, online_at: new Date().toISOString() });
        if (presenceStatus !== "ok") throw new Error("Der Spiel-Anwesenheitsstatus konnte nicht aktiviert werden.");
    }
    return {
        channel,
        send: (event, payload) => channel.send({ type: "broadcast", event, payload }),
        close: () => client.removeChannel(channel)
    };
}

export async function startLobby(lobbyId) {
    const client = await requireClient();
    const { data, error } = await client.rpc("start_lobby", { p_lobby_id: lobbyId });
    if (error) throw error;
    return data;
}

export async function leaveLobby(lobbyId) {
    const client = await requireClient();
    const { data, error } = await client.rpc("leave_lobby", { p_lobby_id: lobbyId });
    if (error) throw error;
    return data;
}

export async function finishLobbyMatch(lobbyId, winnerProfileId) {
    const client = await requireClient();
    const { data, error } = await client.rpc("finish_lobby_match", {
        p_lobby_id: lobbyId,
        p_winner_id: winnerProfileId || null
    });
    if (error) throw error;
    return Boolean(data);
}

export async function recordSoloGameResult({ gameId, won, mapId, nationId }) {
    const client = await getSupabase();
    if (!client) return false;
    const { user } = await getSession();
    if (!user) return false;
    const { data, error } = await client.rpc("record_solo_game_result", {
        p_game_id: gameId,
        p_won: Boolean(won),
        p_map_id: mapId,
        p_nation_id: nationId
    });
    if (error) throw error;
    return Boolean(data);
}

function randomInviteCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashInviteCode(code) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function requireClient() {
    const client = await getSupabase();
    if (!client) throw new Error("Onlinefunktionen sind noch nicht mit Supabase verbunden.");
    return client;
}

function subscribeChannel(channel, onStatus) {
    return new Promise((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error("Realtime-Verbindung zur Lobby ist abgelaufen.")), 12000);
        const checkStatus = (status, error) => {
            onStatus?.(status, error);
            if (status === "SUBSCRIBED") {
                window.clearTimeout(timeout);
                resolve();
            } else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
                window.clearTimeout(timeout);
                reject(error || new Error("Realtime-Verbindung zur Lobby fehlgeschlagen."));
            }
        };
        channel.subscribe(checkStatus);
    });
}
