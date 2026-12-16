import { maps } from "../data/worldMaps.js";
import { nations } from "../data/nations.js";
import { changeScreen, gameState } from "../game.js";
import * as online from "../services/onlineService.js";
import { startTutorial } from "../game/tutorial.js";

export function renderOnlineScreen(root, state) {
    state.onlineLobbyId ||= localStorage.getItem("imperivm.online.lobby") || null;
    state.onlineInviteCode ||= localStorage.getItem("imperivm.online.invite") || null;
    const screen = document.createElement("div");
    screen.className = "screen online-screen";
    screen.innerHTML = `
        <header class="screen-header online-screen__header">
            <button class="btn btn--hud" data-action="back">Zurück</button>
            <h1>Profil &amp; Online-Spiel</h1>
        </header>
        <main class="online-screen__content">
            <p class="online-status" data-online-status aria-live="polite">Verbindung wird hergestellt …</p>
            <div data-online-content></div>
        </main>
    `;
    root.appendChild(screen);
    screen.querySelector('[data-action="back"]').addEventListener("click", async () => { await closeLobbyWatch(); changeScreen("start"); });

    const status = screen.querySelector("[data-online-status]");
    const content = screen.querySelector("[data-online-content]");
    let lobbyWatchId = null;
    let lobbyWatch = null;
    let launchingLobby = false;
    let leavingLobby = false;
    const say = (message, error = false) => {
        status.textContent = message;
        status.classList.toggle("online-status--error", error);
    };

    void loadPage();

    async function loadPage() {
        try {
            if (!online.isSupabaseConfigured()) {
                say("Onlineprofile sind vorbereitet. Das Supabase-Projekt ist wegen des kostenlosen Projektlimits noch nicht verbunden.", true);
                renderOfflineNotice();
                return;
            }
            const { user } = await online.getSession();
            if (state.pendingInvite && !user) {
                say("Einladung erkannt · Gastkonto wird vorbereitet …");
                await online.startGuestSession();
            }
            const session = await online.getSession();
            if (!session.user) {
                say(state.pendingInvite ? "Melde dich an oder spiele als Gast über diese Einladung." : "Melde dich an oder erstelle dein Profil.");
                renderAuth();
                return;
            }
            const profile = await online.getMyProfile();
            if (state.pendingInvite) {
                say("Lobby-Einladung wird geöffnet …");
                const inviteCode = state.pendingInvite;
                const joined = await online.joinLobbyByInvite(inviteCode);
                state.pendingInvite = null;
                rememberLobby(joined, inviteCode);
                say("Du bist der Lobby beigetreten.");
            }
            await renderDashboard(profile, session.user);
        } catch (error) {
            say(error.message || "Verbindung fehlgeschlagen.", true);
            if (state.pendingInvite) renderGuestInviteError(error);
            else renderAuth();
        }
    }

    function renderOfflineNotice() {
        content.innerHTML = `
            <section class="online-card online-card--wide">
                <h2>Onlinefunktionen folgen</h2>
                <p>Profile, Spielstände, Folgen und Lobbys benötigen die Verbindung zum Imperivm-Supabase-Projekt. Die lokale Kampagne bleibt spielbar.</p>
                <button class="btn btn--seal" data-action="back">Zurück zum Spiel</button>
            </section>`;
        content.querySelector('[data-action="back"]').addEventListener("click", () => changeScreen("start"));
    }

    function renderGuestInviteError(error) {
        const anonymousDisabled = error?.code === "anonymous_provider_disabled" || /anonymous sign-ins are disabled/i.test(error?.message || "");
        content.innerHTML = `
            <section class="online-card online-card--wide">
                <h2>Einladung kann noch nicht geöffnet werden</h2>
                ${anonymousDisabled
                    ? `<p>Die Gastanmeldung ist im Imperivm-Supabase-Projekt ausgeschaltet. Aktiviere im Dashboard unter <strong>Authentication → Sign In / Providers → Anonymous Sign-Ins</strong> die Option für anonyme Nutzer. Danach kannst du diesen Einladungslink erneut öffnen.</p><p><a class="online-link" href="https://supabase.com/dashboard/project/gpnrqkgmdqtggkbyaywo/auth/providers" target="_blank" rel="noreferrer">Supabase Auth-Einstellungen öffnen ↗</a></p>`
                    : `<p>${esc(error?.message || "Das Projekt ist nicht erreichbar.")} Der Einladungscode bleibt in der Adresszeile erhalten. Prüfe, ob anonyme Gastanmeldungen aktiviert sind, und versuche es erneut.</p>`}
                <button class="btn btn--hud" data-action="try-again">Erneut versuchen</button>
            </section>`;
        content.querySelector('[data-action="try-again"]').addEventListener("click", loadPage);
    }

    function renderAuth() {
        content.innerHTML = `
            <section class="online-card online-auth-card">
                <div class="online-card__eyebrow">Imperivm-Konto</div>
                <h2 data-auth-title>Anmelden</h2>
                <form data-auth-form>
                    <label class="online-field" data-auth-username-row hidden>Spielername
                        <input name="username" type="text" minlength="3" maxlength="24" autocomplete="username" placeholder="z. B. Marcus" />
                    </label>
                    <label class="online-field">E-Mail
                        <input name="email" type="email" required autocomplete="email" placeholder="name@beispiel.de" />
                    </label>
                    <label class="online-field">Passwort
                        <input name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="Mindestens 8 Zeichen" />
                    </label>
                    <button class="btn btn--seal" type="submit" data-auth-submit>Anmelden</button>
                </form>
                <div class="online-auth-card__actions">
                    <button class="online-link" type="button" data-action="toggle-signup">Neues Profil erstellen</button>
                    <button class="online-link" type="button" data-action="guest" ${state.pendingInvite ? "" : "hidden"}>Als Gast fortfahren</button>
                </div>
            </section>`;

        const form = content.querySelector("[data-auth-form]");
        const usernameRow = content.querySelector("[data-auth-username-row]");
        const usernameInput = form.elements.username;
        const signupToggle = content.querySelector('[data-action="toggle-signup"]');
        const title = content.querySelector("[data-auth-title]");
        const submit = content.querySelector("[data-auth-submit]");
        let signup = false;
        signupToggle.addEventListener("click", () => {
            signup = !signup;
            usernameRow.hidden = !signup;
            usernameInput.required = signup;
            title.textContent = signup ? "Profil erstellen" : "Anmelden";
            submit.textContent = signup ? "Konto erstellen" : "Anmelden";
            signupToggle.textContent = signup ? "Ich habe bereits ein Konto" : "Neues Profil erstellen";
        });
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            submit.disabled = true;
            try {
                const { email, password, username } = Object.fromEntries(new FormData(form));
                if (signup) {
                    const result = await online.signUp(email, password, username);
                    say(result.session ? "Profil erstellt und angemeldet." : "Profil erstellt. Bitte bestätige deine E-Mail, bevor du dich anmeldest.");
                } else {
                    await online.signIn(email, password);
                    say("Erfolgreich angemeldet.");
                }
                await loadPage();
            } catch (error) {
                say(error.message || "Anmeldung fehlgeschlagen.", true);
            } finally {
                submit.disabled = false;
            }
        });
        const guestButton = content.querySelector('[data-action="guest"]');
        if (guestButton) guestButton.addEventListener("click", async () => {
            guestButton.disabled = true;
            try { await online.startGuestSession(); await loadPage(); }
            catch (error) { say(`${error.message} Prüfe, ob anonyme Anmeldungen im Supabase-Projekt aktiviert sind.`, true); guestButton.disabled = false; }
        });
    }

    async function renderDashboard(profile, user) {
        const isGuest = Boolean(profile?.is_guest || user.is_anonymous);
        const preferredOptions = nations.map((nation) => `<option value="${attr(nation.id)}" ${nation.id === profile?.preferred_nation ? "selected" : ""}>${esc(nation.name)}</option>`).join("");
        content.innerHTML = `
            <div class="online-dashboard">
                ${Number(profile?.games_played || 0) === 0 && !state.onlineLobbyId ? `<section class="online-card online-tutorial-card"><div class="online-card__eyebrow">Dein erster Schritt</div><h2>Neu bei Imperivm?</h2><p>Spiele das kurze Tutorial mit Hilfen zu Bewegung, Rohstoffen, Bauen und Kampf.</p><button class="btn btn--seal" data-action="start-tutorial">Tutorial spielen</button></section>` : ""}
                <section class="online-card online-profile-card">
                    <div class="online-card__eyebrow">${isGuest ? "Gastprofil" : "Dein Imperivm-Profil"}</div>
                    <div class="online-profile-card__identity">
                        <div class="online-avatar">${esc((profile?.display_name || profile?.username || "I").slice(0, 1).toUpperCase())}</div>
                        <div><h2>${esc(profile?.display_name || profile?.username || "Spieler")}</h2><p>@${esc(profile?.username || "gast")}</p></div>
                        <span class="online-level">Level ${Number(profile?.level || 1)}</span>
                    </div>
                    <div class="online-stats">
                        <div><strong>${Number(profile?.games_played || 0)}</strong><span>Spiele</span></div>
                        <div><strong>${Number(profile?.games_won || 0)}</strong><span>Siege</span></div>
                        <div><strong>${Number(profile?.xp || 0)}</strong><span>Erfahrung</span></div>
                    </div>
                    <form class="online-profile-form" data-profile-form>
                        <label class="online-field">Spielername<input name="username" required minlength="3" maxlength="24" value="${attr(profile?.username || "")}" /></label>
                        <label class="online-field">Anzeigename<input name="displayName" required maxlength="32" value="${attr(profile?.display_name || "")}" /></label>
                        <label class="online-field">Lieblingsnation<select name="preferredNation"><option value="">Noch keine</option>${preferredOptions}</select></label>
                        <button class="btn btn--hud" type="submit">Profil speichern</button>
                    </form>
                    ${isGuest ? `<div class="online-upgrade"><h3>Profil dauerhaft sichern</h3><form data-upgrade-form><label class="online-field">E-Mail<input name="email" required type="email" autocomplete="email" /></label><label class="online-field">Passwort<input name="password" required type="password" minlength="8" autocomplete="new-password" /></label><button class="btn btn--seal" type="submit">Gastkonto sichern</button></form></div>` : ""}
                    <button class="online-link online-signout" data-action="signout">Abmelden</button>
                </section>
                <section class="online-card online-lobby-card">
                    <div class="online-card__eyebrow">Mehrspieler</div>
                    <h2>Lobbys</h2>
                    ${isGuest ? `<p>Als Gast kannst du einer Einladung beitreten. Zum Erstellen von Lobbys und zum Folgen anderer Profile brauchst du ein dauerhaftes Konto.</p>` : createLobbyForm(profile)}
                    <div class="online-current-lobby" data-current-lobby></div>
                    <div class="online-lobby-list__header"><h3>Offene Lobbys</h3><button class="online-link" data-action="refresh-lobbies">Aktualisieren</button></div>
                    <div class="online-lobby-list" data-public-lobbies>Wird geladen …</div>
                    <div class="online-invitations" data-lobby-invitations></div>
                </section>
                <section class="online-card online-social-card">
                    <div class="online-card__eyebrow">Gemeinschaft</div>
                    <h2>Spieler folgen</h2>
                    ${isGuest ? `<p>Erstelle ein dauerhaftes Profil, um andere Spieler zu finden und ihnen zu folgen.</p>` : `
                        <form class="online-search" data-profile-search><input name="query" minlength="2" placeholder="Spielernamen suchen" aria-label="Spielernamen suchen" /><button class="btn btn--hud">Suchen</button></form>
                        <div class="online-profile-results" data-profile-results></div>
                        <h3>Deinen Profilen folgen</h3><div class="online-following" data-following>Wird geladen …</div>`}
                </section>
            </div>`;

        content.querySelector('[data-action="signout"]').addEventListener("click", async () => {
            await online.signOut();
            state.onlineLobbyId = null;
            say("Du bist abgemeldet.");
            renderAuth();
        });
        content.querySelector('[data-action="start-tutorial"]')?.addEventListener("click", startTutorial);
        content.querySelector('[data-profile-form]').addEventListener("submit", async (event) => {
            event.preventDefault();
            const button = event.currentTarget.querySelector("button");
            button.disabled = true;
            try {
                const values = Object.fromEntries(new FormData(event.currentTarget));
                await online.updateMyProfile(values);
                say("Profil gespeichert.");
                await renderDashboard(await online.getMyProfile(), user);
            } catch (error) { say(error.message || "Profil konnte nicht gespeichert werden.", true); }
            finally { button.disabled = false; }
        });
        content.querySelector('[data-upgrade-form]')?.addEventListener("submit", async (event) => {
            event.preventDefault();
            const button = event.currentTarget.querySelector("button");
            button.disabled = true;
            try {
                const values = Object.fromEntries(new FormData(event.currentTarget));
                await online.upgradeGuestAccount(values.email, values.password, profile.username);
                say("Konto verknüpft. Falls E-Mail-Bestätigung aktiv ist, bestätige bitte die Nachricht.");
                await loadPage();
            } catch (error) { say(error.message || "Das Gastkonto konnte nicht gesichert werden.", true); }
            finally { button.disabled = false; }
        });
        content.querySelector('[data-lobby-form]')?.addEventListener("submit", handleCreateLobby);
        const lobbyForm = content.querySelector('[data-lobby-form]');
        lobbyForm?.elements.mapId.addEventListener("change", () => {
            const map = maps.find((entry) => entry.id === lobbyForm.elements.mapId.value);
            const count = lobbyForm.elements.opponentCount;
            count.innerHTML = opponentOptions(map, Math.min(Number(count.value) - 1, Number(map?.opponents || 1) - 1));
        });
        content.querySelector('[data-action="refresh-lobbies"]').addEventListener("click", loadPublicLobbies);
        content.querySelector('[data-profile-search]')?.addEventListener("submit", handleProfileSearch);
        if (state.onlineLobbyId) await showLobby(state.onlineLobbyId, profile);
        await Promise.all([loadPublicLobbies(), loadInvitations(), isGuest ? Promise.resolve() : loadFollowing()]);
    }

    function createLobbyForm(profile) {
        const mapOptions = maps.map((map) => `<option value="${attr(map.id)}">${esc(map.name)}</option>`).join("");
        const nationOptions = nations.map((nation) => `<option value="${attr(nation.id)}" ${nation.id === profile?.preferred_nation ? "selected" : ""}>${esc(nation.name)}</option>`).join("");
        return `
            <form class="online-create-lobby" data-lobby-form>
                <label class="online-field">Lobbyname<input name="title" maxlength="48" minlength="3" value="Imperivm-Kampagne" required /></label>
                <label class="online-field">Karte<select name="mapId">${mapOptions}</select></label>
                <label class="online-field">Weitere Reiche<select name="opponentCount">${opponentOptions(maps[0], 0)}</select></label>
                <label class="online-field">Deine Nation<select name="nationId">${nationOptions}</select></label>
                <label class="online-checkbox"><input type="checkbox" name="isPublic" /> In offener Lobby-Liste anzeigen</label>
                <button class="btn btn--seal" type="submit">Lobby erstellen</button>
            </form>`;
    }

    function opponentOptions(map, selectedIndex = 0) {
        const maximum = Math.max(1, Number(map?.opponents || 1));
        return Array.from({ length: maximum }, (_, i) => `<option value="${i + 1}" ${i === selectedIndex ? "selected" : ""}>${i + 1}</option>`).join("");
    }

    async function handleCreateLobby(event) {
        event.preventDefault();
        const button = event.currentTarget.querySelector("button[type=submit]");
        button.disabled = true;
        try {
            const form = Object.fromEntries(new FormData(event.currentTarget));
            const result = await online.createLobby({
                title: form.title,
                mapId: form.mapId,
                opponentCount: Number(form.opponentCount),
                nationId: form.nationId,
                isPublic: form.isPublic === "on"
            });
            state.onlineLobbyId = result.lobby;
            state.onlineInviteCode = result.inviteCode;
            rememberLobby(result.lobby, result.inviteCode);
            say("Lobby erstellt. Teile den Einladungslink mit deinen Mitspielern.");
            await showLobby(result.lobby, await online.getMyProfile());
            await loadPublicLobbies();
        } catch (error) { say(error.message || "Lobby konnte nicht erstellt werden.", true); }
        finally { button.disabled = false; }
    }

    async function loadPublicLobbies() {
        const list = content.querySelector("[data-public-lobbies]");
        if (!list) return;
        try {
            const lobbies = await online.listPublicLobbies();
            if (!lobbies.length) { list.innerHTML = `<p class="online-muted">Keine offenen Lobbys verfügbar.</p>`; return; }
            list.innerHTML = lobbies.map((lobby) => `
                <article class="online-lobby-row"><div><strong>${esc(lobby.title)}</strong><span>${esc(mapName(lobby.map_id))} · ${Number(lobby.opponent_count)} Gegner</span></div>
                <button class="btn btn--hud" data-join-public="${attr(lobby.id)}">Beitreten</button></article>`).join("");
            list.querySelectorAll("[data-join-public]").forEach((button) => button.addEventListener("click", async () => {
                button.disabled = true;
                try { state.onlineLobbyId = await online.joinPublicLobby(button.dataset.joinPublic); rememberLobby(state.onlineLobbyId); say("Lobby beigetreten."); await showLobby(state.onlineLobbyId, await online.getMyProfile()); }
                catch (error) { say(error.message || "Beitritt fehlgeschlagen.", true); button.disabled = false; }
            }));
        } catch (error) { list.innerHTML = `<p class="online-muted">${esc(error.message || "Lobbys konnten nicht geladen werden.")}</p>`; }
    }

    async function loadInvitations() {
        const area = content.querySelector("[data-lobby-invitations]");
        if (!area) return;
        try {
            const invites = await online.listLobbyInvitations();
            if (!invites.length) { area.innerHTML = ""; return; }
            area.innerHTML = `<h3>Einladungen</h3>${invites.map((invite) => `
                <article class="online-lobby-row"><div><strong>${esc(invite.lobby?.title || "Lobby-Einladung")}</strong><span>von ${esc(invite.sender?.display_name || invite.sender?.username || "Spieler")}</span></div>
                <button class="btn btn--hud" data-accept-invite="${attr(invite.id)}">Annehmen</button></article>`).join("")}`;
            area.querySelectorAll("[data-accept-invite]").forEach((button) => button.addEventListener("click", async () => {
                button.disabled = true;
                try { state.onlineLobbyId = await online.acceptLobbyInvitation(button.dataset.acceptInvite); rememberLobby(state.onlineLobbyId); await showLobby(state.onlineLobbyId, await online.getMyProfile()); }
                catch (error) { say(error.message || "Einladung konnte nicht angenommen werden.", true); button.disabled = false; }
            }));
        } catch (error) { area.innerHTML = `<p class="online-muted">${esc(error.message || "Einladungen konnten nicht geladen werden.")}</p>`; }
    }

    async function showLobby(lobbyId, profile) {
        const area = content.querySelector("[data-current-lobby]");
        if (!area || !lobbyId) return;
        try {
            const lobby = await online.getLobby(lobbyId);
            const amHost = lobby.host_profile_id === profile.id;
            if (lobby.status === "running") {
                await launchLobby(lobby, profile);
                return;
            }
            const inviteUrl = state.onlineInviteCode ? inviteLink(state.onlineInviteCode) : null;
            area.innerHTML = `
                <section class="online-active-lobby">
                    <div class="online-active-lobby__head"><div><div class="online-card__eyebrow">${lobby.status === "waiting" ? "Wartende Lobby" : esc(lobby.status)}</div><h3>${esc(lobby.title)}</h3></div>
                        <button class="online-link" data-action="leave-lobby">${amHost ? "Lobby schließen" : "Lobby verlassen"}</button></div>
                    <p>${esc(mapName(lobby.map_id))} · bis zu ${Number(lobby.opponent_count)} weitere Reiche · ${lobby.players.length}/${Number(lobby.opponent_count) + 1} Spieler</p>
                    ${inviteUrl ? `<div class="online-invite-link"><input readonly value="${attr(inviteUrl)}" aria-label="Einladungslink" /><button class="btn btn--hud" data-action="copy-invite">Link kopieren</button></div>` : ""}
                    <div class="online-roster">${lobby.players.map((player) => `<div><span class="online-roster__seat">${Number(player.seat) + 1}</span><strong>${esc(player.profile?.display_name || player.profile?.username || "Spieler")}</strong><span>${esc(nationName(player.nation_id))}${player.is_host ? " · Host" : ""}</span><b>Level ${Number(player.profile?.level || 1)}</b></div>`).join("")}</div>
                    ${lobby.status === "waiting" && amHost ? `<button class="btn btn--seal" data-action="start-online" ${lobby.players.length < 2 ? "disabled" : ""}>Partie starten</button><p class="online-muted">Der Host startet die Partie, wenn mindestens zwei Profile bereit sind.</p>` : ""}
                    <div class="online-friends-to-invite" data-friends-invite></div>
                </section>`;
            area.querySelector('[data-action="leave-lobby"]').addEventListener("click", async (event) => {
                const button = event.currentTarget;
                button.disabled = true;
                leavingLobby = true;
                try {
                    await online.leaveLobby(lobbyId);
                    await closeLobbyWatch();
                    forgetLobby();
                    area.innerHTML = "";
                    say(amHost ? "Lobby geschlossen." : "Du hast die Lobby verlassen.");
                    await loadPublicLobbies();
                } catch (error) {
                    say(error.message || "Die Lobby konnte nicht verlassen werden.", true);
                    button.disabled = false;
                } finally {
                    leavingLobby = false;
                }
            });
            area.querySelector('[data-action="copy-invite"]')?.addEventListener("click", async () => {
                try { await navigator.clipboard.writeText(inviteUrl); say("Einladungslink kopiert."); }
                catch { area.querySelector(".online-invite-link input").select(); document.execCommand("copy"); say("Einladungslink kopiert."); }
            });
            area.querySelector('[data-action="start-online"]')?.addEventListener("click", async (event) => {
                event.currentTarget.disabled = true;
                try {
                    await online.startLobby(lobbyId);
                    const started = await online.getLobby(lobbyId);
                    await launchLobby(started, profile);
                } catch (error) { say(error.message || "Die Partie konnte nicht gestartet werden.", true); event.currentTarget.disabled = false; }
            });
            await watchLobby(lobbyId, profile);
            await loadFriendsToInvite(lobbyId, area.querySelector("[data-friends-invite]"));
        } catch (error) { area.innerHTML = `<p class="online-muted">${esc(error.message || "Lobbydaten konnten nicht geladen werden.")}</p>`; }
    }

    async function watchLobby(lobbyId, profile) {
        if (lobbyWatchId === lobbyId && lobbyWatch) return;
        await closeLobbyWatch();
        lobbyWatchId = lobbyId;
        try {
            lobbyWatch = await online.subscribeToLobby(lobbyId, {
                onChange: () => {
                    void (async () => {
                        if (launchingLobby || leavingLobby || lobbyWatchId !== lobbyId) return;
                        const lobby = await online.getLobby(lobbyId);
                        if (lobby.status === "cancelled") {
                            await closeLobbyWatch();
                            forgetLobby();
                            const area = content.querySelector("[data-current-lobby]");
                            if (area) area.innerHTML = `<p class="online-muted">Der Host hat diese Lobby geschlossen.</p>`;
                            say("Lobby geschlossen.");
                            await loadPublicLobbies();
                            return;
                        }
                        if (lobby.status === "running") await launchLobby(lobby, profile);
                        else await showLobby(lobbyId, profile);
                    })().catch((error) => say(error.message || "Lobbyänderung konnte nicht geladen werden.", true));
                },
                onStatus: (connectionStatus, error) => {
                    if (["CHANNEL_ERROR", "TIMED_OUT"].includes(connectionStatus)) say(error?.message || "Lobby-Verbindung unterbrochen.", true);
                }
            });
        } catch (error) {
            lobbyWatchId = null;
            say(error.message || "Die Lobby kann gerade keine Live-Updates empfangen.", true);
        }
    }

    async function closeLobbyWatch() {
        lobbyWatchId = null;
        const current = lobbyWatch;
        lobbyWatch = null;
        if (current) await current.close();
    }

    async function launchLobby(lobby, profile) {
        if (launchingLobby || lobby.status !== "running") return;
        if (!lobby.channel_token) {
            say("Der Spielkanal fehlt. Bitte erstelle eine neue Lobby und starte sie erneut.", true);
            return;
        }
        const player = lobby.players.find((entry) => entry.profile_id === profile.id);
        if (!player) { say("Du bist nicht mehr Teil dieser Lobby.", true); forgetLobby(); return; }
        launchingLobby = true;
        await closeLobbyWatch();
        gameState.onlineLobbyId = lobby.id;
        gameState.onlineChannelToken = lobby.channel_token;
        gameState.onlineInviteCode = state.onlineInviteCode;
        gameState.onlineRole = player.is_host ? "host" : "guest";
        gameState.onlineProfileId = profile.id;
        gameState.onlineSeat = Number(player.seat);
        gameState.onlinePlayers = lobby.players.map((member) => ({
            profileId: member.profile_id,
            seat: Number(member.seat),
            nationId: member.nation_id,
            isHost: Boolean(member.is_host)
        }));
        gameState.selectedNationId = player.nation_id;
        gameState.selectedMapId = lobby.map_id;
        gameState.selectedOpponentCount = Number(lobby.opponent_count);
        gameState.resumeSavedGame = false;
        changeScreen("game");
    }

    async function loadFriendsToInvite(lobbyId, area) {
        if (!area) return;
        try {
            const friends = await online.listFollowing();
            if (!friends.length) { area.innerHTML = `<p class="online-muted">Folge Profilen, um sie direkt in diese Lobby einzuladen.</p>`; return; }
            area.innerHTML = `<h4>Profile einladen</h4>${friends.map((friend) => `<div class="online-friend-row"><span>${esc(friend.display_name || friend.username)} · Level ${Number(friend.level || 1)}</span><button class="online-link" data-invite-profile="${attr(friend.id)}">Einladen</button></div>`).join("")}`;
            area.querySelectorAll("[data-invite-profile]").forEach((button) => button.addEventListener("click", async () => {
                button.disabled = true;
                try { await online.inviteProfileToLobby(lobbyId, button.dataset.inviteProfile); button.textContent = "Eingeladen"; say("Lobby-Einladung gesendet."); }
                catch (error) { button.disabled = false; say(error.message || "Einladung konnte nicht gesendet werden.", true); }
            }));
        } catch (error) { area.innerHTML = `<p class="online-muted">${esc(error.message || "Profile konnten nicht geladen werden.")}</p>`; }
    }

    async function handleProfileSearch(event) {
        event.preventDefault();
        const area = content.querySelector("[data-profile-results]");
        area.textContent = "Suche …";
        try {
            const profiles = await online.searchProfiles(new FormData(event.currentTarget).get("query"));
            if (!profiles.length) { area.innerHTML = `<p class="online-muted">Keine Profile gefunden.</p>`; return; }
            const { user } = await online.getSession();
            area.innerHTML = profiles.filter((profile) => profile.id !== user.id).map((profile) => `
                <article class="online-profile-result"><div><strong>${esc(profile.display_name || profile.username)}</strong><span>@${esc(profile.username)} · Level ${Number(profile.level || 1)} · ${Number(profile.games_won || 0)} Siege</span></div>
                <button class="btn btn--hud" data-follow-profile="${attr(profile.id)}">Folgen</button></article>`).join("") || `<p class="online-muted">Keine weiteren Profile gefunden.</p>`;
            area.querySelectorAll("[data-follow-profile]").forEach((button) => button.addEventListener("click", async () => {
                button.disabled = true;
                try { await online.followProfile(button.dataset.followProfile); button.textContent = "Folge ich"; say("Profil hinzugefügt."); await loadFollowing(); }
                catch (error) { say(error.message || "Folgen fehlgeschlagen.", true); button.disabled = false; }
            }));
        } catch (error) { area.innerHTML = `<p class="online-muted">${esc(error.message || "Profilsuche fehlgeschlagen.")}</p>`; }
    }

    async function loadFollowing() {
        const area = content.querySelector("[data-following]");
        if (!area) return;
        try {
            const profiles = await online.listFollowing();
            if (!profiles.length) { area.innerHTML = `<p class="online-muted">Du folgst noch keinen Profilen.</p>`; return; }
            area.innerHTML = profiles.map((profile) => `
                <article class="online-profile-result"><div><strong>${esc(profile.display_name || profile.username)}</strong><span>@${esc(profile.username)} · Level ${Number(profile.level || 1)} · ${Number(profile.games_won || 0)} Siege</span></div>
                <button class="online-link" data-unfollow-profile="${attr(profile.id)}">Entfolgen</button></article>`).join("");
            area.querySelectorAll("[data-unfollow-profile]").forEach((button) => button.addEventListener("click", async () => {
                try { await online.unfollowProfile(button.dataset.unfollowProfile); await loadFollowing(); }
                catch (error) { say(error.message || "Entfolgen fehlgeschlagen.", true); }
            }));
        } catch (error) { area.innerHTML = `<p class="online-muted">${esc(error.message || "Folgeliste konnte nicht geladen werden.")}</p>`; }
    }

    function mapName(id) { return maps.find((map) => map.id === id)?.name || id; }
    function nationName(id) { return nations.find((nation) => nation.id === id)?.name || id || "Noch offen"; }
    function inviteLink(code) {
        const url = new URL(location.href);
        url.search = "";
        url.hash = `join=${encodeURIComponent(code)}`;
        return url.href;
    }

    function rememberLobby(lobbyId, inviteCode = state.onlineInviteCode) {
        state.onlineLobbyId = lobbyId;
        state.onlineInviteCode = inviteCode || null;
        localStorage.setItem("imperivm.online.lobby", lobbyId);
        if (state.onlineInviteCode) localStorage.setItem("imperivm.online.invite", state.onlineInviteCode);
        else localStorage.removeItem("imperivm.online.invite");
    }

    function forgetLobby() {
        state.onlineLobbyId = null;
        state.onlineInviteCode = null;
        localStorage.removeItem("imperivm.online.lobby");
        localStorage.removeItem("imperivm.online.invite");
    }
}

function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);
}

function attr(value) { return esc(value); }
