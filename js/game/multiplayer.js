import { match } from "./gameState.js";
import { getUnitTypeById } from "../data/units.js";
import { getTile } from "./tiles.js";
import { getUnitById, purchaseUnit, embarkUnit, disembarkUnit } from "./units.js";
import { issueMoveOrder } from "./movement.js";
import { constructBuilding, getBuildingAt } from "./buildings.js";
import { startResearch } from "./research.js";
import { startAcademyTraining } from "./academyTraining.js";
import { assignWorkerResource } from "./workerJobs.js";
import { attack, canAttack, attackBuilding, canAttackBuilding } from "./combat.js";
import { declareWar } from "./diplomacy.js";
import { updateVision } from "./vision.js";
import { ensureDiplomacy } from "./diplomacy.js";
import * as online from "../services/onlineService.js";

let liveLobby = null;
let snapshotTimer = null;
let snapshotSequence = 0;
let publishingSnapshot = false;

export function prepareOnlineMatch(navState) {
    const roster = (navState.onlinePlayers || []).map((player) => ({
        profileId: player.profileId || player.profile_id,
        seat: Number(player.seat),
        nationId: player.nationId || player.nation_id,
        isHost: Boolean(player.isHost ?? player.is_host)
    })).sort((a, b) => a.seat - b.seat);
    const host = roster.find((player) => player.isHost || player.seat === 0);
    if (!host) throw new Error("Die Lobby hat keinen Host-Spielplatz.");

    const ownerByProfileId = {};
    const profileByOwnerId = {};
    roster.forEach((player) => {
        if (!player.profileId || player.seat < 0 || player.seat > 8) return;
        const owner = player.seat === 0 ? "player" : `enemy-${player.seat}`;
        if (!match.players.some((entry) => entry.id === owner)) return;
        ownerByProfileId[player.profileId] = owner;
        profileByOwnerId[owner] = player.profileId;
        const gamePlayer = match.players.find((entry) => entry.id === owner);
        gamePlayer.seat = player.seat;
        gamePlayer.nationId = player.nationId || gamePlayer.nationId;
        gamePlayer.isHuman = true;
        gamePlayer.profileId = player.profileId;
        gamePlayer.onlineHuman = !player.isHost && player.seat !== 0;
    });
    const localPlayer = roster.find((player) => player.profileId === navState.onlineProfileId);
    if (!localPlayer || !ownerByProfileId[localPlayer.profileId]) throw new Error("Dein Spielplatz fehlt in der Lobby.");

    const localOwner = ownerByProfileId[localPlayer.profileId];
    const canonicalToLocal = localOwner === "player"
        ? {}
        : { player: "enemy-0", [localOwner]: "player" };
    const localToCanonical = Object.fromEntries(Object.entries(canonicalToLocal).map(([canonical, local]) => [local, canonical]));
    match.online = {
        lobbyId: navState.onlineLobbyId,
        channelToken: navState.onlineChannelToken,
        role: localPlayer.isHost ? "host" : "guest",
        profileId: localPlayer.profileId,
        seat: localPlayer.seat,
        localOwner,
        ownerByProfileId,
        profileByOwnerId,
        humanOwners: Object.values(ownerByProfileId).filter((owner) => owner !== "player"),
        canonicalToLocal,
        localToCanonical,
        roster,
        lastSnapshotSequence: 0,
        resultSaved: false,
        tradeResults: {},
        latestTradeResult: null
    };
    ensureDiplomacy();
    match.gameId = navState.onlineLobbyId;
    match.resultRecorded = false;
}

export function isOnlineGuest() {
    return match.online?.role === "guest";
}

export function canonicalOwner(ownerId) {
    return match.online?.localToCanonical?.[ownerId] || ownerId;
}

export async function connectOnlineGame({ onSnapshot, onStatus } = {}) {
    const onlineState = match.online;
    if (!onlineState?.lobbyId) return;
    await disconnectOnlineGame();
    snapshotSequence = 0;
    liveLobby = await online.subscribeToLobby(onlineState.lobbyId, {
        channelToken: onlineState.channelToken,
        onStatus,
        onBroadcast: (event, payload) => {
            if (payload?.lobbyId !== onlineState.lobbyId) return;
            if (event === "game-state" && onlineState.role === "guest") {
                if (payload.recipientProfileId !== onlineState.profileId) return;
                if (!applyOnlineSnapshot(payload)) return;
                onSnapshot?.();
            } else if (event === "game-command" && onlineState.role === "host") {
                void applyPlayerCommand(payload);
            }
        }
    });
    if (onlineState.role === "host") {
        await publishGameSnapshot();
        snapshotTimer = window.setInterval(() => { void publishGameSnapshot(); }, 350);
    }
}

export async function disconnectOnlineGame() {
    if (snapshotTimer) window.clearInterval(snapshotTimer);
    snapshotTimer = null;
    if (liveLobby) await liveLobby.close();
    liveLobby = null;
}

export function sendOnlineCommand(command) {
    if (!isOnlineGuest() || !liveLobby) return false;
    void liveLobby.send("game-command", {
        lobbyId: match.online.lobbyId,
        profileId: match.online.profileId,
        command
    }).then((result) => {
        if (result !== "ok") console.warn("Realtime hat einen Spielbefehl nicht bestätigt:", result);
    }).catch((error) => console.warn("Spielbefehl konnte nicht gesendet werden.", error));
    return true;
}

function makeSnapshot(viewerOwner) {
    const visibilityChanged = updateRemoteVision(viewerOwner);
    const vision = match.visibility?.[viewerOwner] || { visible: [], explored: [] };
    const localOwner = viewerOwner;
    const mapOwner = (owner) => viewerOwner === "player"
        ? owner
        : owner === localOwner ? "player" : owner === "player" ? "enemy-0" : owner;
    const visibleAt = (x, y) => Boolean(vision.visible?.[y]?.[x]);
    const exploredAt = (x, y) => Boolean(vision.explored?.[y]?.[x]);
    const ownOrVisible = (owner, x, y) => owner === viewerOwner || visibleAt(x, y);
    const players = match.players.map((player) => ({
        ...clone(player),
        id: mapOwner(player.id),
        resources: player.id === viewerOwner ? clone(player.resources) : { gold: 0, wheat: 0, wood: 0, stone: 0 }
    }));
    const capitals = match.capitals.map((capital) => ({
        ...clone(capital),
        owner: mapOwner(capital.owner),
        ...(ownOrVisible(capital.owner, capital.x, capital.y) ? {} : { x: null, y: null, siegeProgress: 0, siegeOwner: null })
    }));
    const units = match.units.filter((unit) => ownOrVisible(unit.owner, unit.x, unit.y)).map((unit) => ({
        ...clone(unit),
        owner: mapOwner(unit.owner),
        cargo: (unit.cargo || []).map((passenger) => ({ ...clone(passenger), owner: mapOwner(passenger.owner) }))
    }));
    const ports = match.ports.filter((port) => ownOrVisible(port.owner, port.x, port.y)).map((port) => ({ ...clone(port), owner: mapOwner(port.owner) }));
    const buildings = match.buildings.filter((building) => ownOrVisible(building.owner, building.x, building.y)).map((building) => ({ ...clone(building), owner: mapOwner(building.owner) }));
    const diplomacy = Object.fromEntries(Object.values(match.diplomacy || {}).map((relation) => {
        const mapped = { ...clone(relation), first: mapOwner(relation.first), second: mapOwner(relation.second) };
        return [diplomacyKey(mapped.first, mapped.second), mapped];
    }));
    const winnerOwner = match.winnerId ? mapOwner(match.winnerId) : null;
    const gameOver = match.gameOver ? (winnerOwner ? winnerOwner === "player" ? "win" : "lose" : match.gameOver) : null;
    const tradeResult = match.online.tradeResults?.[viewerOwner];

    return {
        lobbyId: match.online.lobbyId,
        recipientProfileId: match.online.profileByOwnerId[viewerOwner] || null,
        sequence: ++snapshotSequence,
        map: clone(match.map),
        players,
        units,
        capitals,
        ports,
        buildings,
        nextUnitId: match.nextUnitId,
        nextBuildingId: match.nextBuildingId,
        turn: match.turn,
        elapsedSeconds: match.elapsedSeconds,
        diplomacy,
        visibility: { player: clone(vision) },
        exploredResources: match.tiles.flat().filter((tile) => tile.resource && exploredAt(tile.x, tile.y)).map((tile) => [tile.x, tile.y, tile.resource, tile.resourceAmount]),
        events: clone((match.events || []).slice(0, 40)),
        gameOver,
        winnerId: winnerOwner,
        tradeResult: tradeResult ? { ...clone(tradeResult), targetOwner: mapOwner(tradeResult.targetOwner) } : null,
        resultSaved: match.online.resultSaved,
        visionChanged
    };
}

async function publishGameSnapshot() {
    if (!liveLobby || match.online?.role !== "host" || publishingSnapshot) return;
    publishingSnapshot = true;
    try {
        for (const rosterPlayer of match.online.roster) {
            if (rosterPlayer.isHost || rosterPlayer.seat === 0) continue;
            const owner = match.online.ownerByProfileId[rosterPlayer.profileId];
            if (!owner) continue;
            try {
                await liveLobby.send("game-state", makeSnapshot(owner));
            } catch (error) {
                console.warn("Spielstand konnte nicht synchronisiert werden.", error);
            }
        }
    } finally {
        publishingSnapshot = false;
    }
}

function applyOnlineSnapshot(snapshot) {
    if (snapshot.sequence <= (match.online.lastSnapshotSequence || 0)) return false;
    match.online.lastSnapshotSequence = snapshot.sequence;
    const selection = match.selectedUnitIds || [];
    for (const property of ["map", "turn", "elapsedSeconds", "players", "units", "capitals", "ports", "buildings", "nextUnitId", "nextBuildingId", "diplomacy", "visibility", "events", "gameOver", "winnerId"]) {
        match[property] = snapshot[property];
    }
    match.online.latestTradeResult = snapshot.tradeResult || null;
    match.selectedUnitIds = selection.filter((id) => match.units.some((unit) => unit.id === id && unit.owner === "player"));
    match.selectedUnitId = match.selectedUnitIds[0] || null;
    match.tiles.forEach((row) => row.forEach((tile) => { tile.resource = null; tile.resourceAmount = 0; }));
    for (const [x, y, resource, amount] of snapshot.exploredResources || []) {
        const tile = match.tiles[y]?.[x];
        if (tile) { tile.resource = resource; tile.resourceAmount = amount; }
    }
    return true;
}

async function applyPlayerCommand(message) {
    const onlineState = match.online;
    if (match.gameOver || message?.lobbyId !== onlineState?.lobbyId || !message.profileId) return;
    const owner = onlineState.ownerByProfileId[message.profileId];
    if (!owner || owner === "player") return;
    const command = message.command || {};
    const ownUnit = (id) => getUnitById(id)?.owner === owner ? getUnitById(id) : null;
    try {
        switch (command.type) {
            case "move":
                orderUnits(owner, command.unitIds, command.x, command.y);
                break;
            case "attack-unit":
                attackTarget(owner, command.unitIds, ownUnit, "unit", command.targetId);
                break;
            case "attack-building":
                attackTarget(owner, command.unitIds, ownUnit, "building", command.targetId);
                break;
            case "build":
                constructBuilding(owner, command.buildingTypeId, command.x, command.y);
                break;
            case "recruit":
                purchaseUnit(owner, command.unitTypeId);
                break;
            case "research":
                startResearch(owner, command.technologyId);
                break;
            case "train": {
                const academy = match.buildings.find((building) => building.id === command.academyId && building.owner === owner);
                if (academy) startAcademyTraining(academy.id, command.unitTypeId);
                break;
            }
            case "gather": {
                const worker = ownUnit(command.unitId);
                const tile = Number.isInteger(command.x) && Number.isInteger(command.y) ? getTile(match, command.x, command.y) : null;
                if (worker && tile) assignWorkerResource(worker, command.resource, tile);
                break;
            }
            case "embark": {
                const passenger = ownUnit(command.unitId);
                const ship = ownUnit(command.shipId);
                if (passenger && ship) embarkUnit(passenger, ship);
                break;
            }
            case "disembark": {
                const ship = ownUnit(command.shipId);
                if (ship) disembarkUnit(ship, command.x, command.y);
                break;
            }
            case "trade": {
                const { proposeTrade } = await import("./trade.js");
                if (command.targetOwner) {
                    const result = proposeTrade(owner, command.targetOwner, command.offer, command.request);
                    onlineState.tradeResults[owner] = {
                        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                        targetOwner: command.targetOwner,
                        approved: result.approved,
                        ok: result.ok,
                        reason: result.reason
                    };
                }
                break;
            }
            default:
                return;
        }
    } catch (error) {
        console.warn("Ein Mehrspieler-Befehl wurde abgewiesen.", error);
    }
}

function orderUnits(owner, ids, x, y) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !getTile(match, x, y)) return;
    const units = [...new Set((Array.isArray(ids) ? ids : []).slice(0, 40))]
        .map((id) => match.units.find((unit) => unit.id === id && unit.owner === owner))
        .filter(Boolean);
    const reserved = new Set();
    for (const unit of units) {
        for (const target of nearbyTargets(x, y, 5)) {
            const key = `${target.x},${target.y}`;
            if (reserved.has(key) || !canUnitStand(unit, target.x, target.y)) continue;
            if (issueMoveOrder(unit, target.x, target.y)) { reserved.add(key); break; }
        }
    }
}

function attackTarget(owner, ids, ownUnit, targetKind, targetId) {
    const target = targetKind === "unit"
        ? match.units.find((unit) => unit.id === targetId && unit.owner !== owner)
        : match.buildings.find((building) => building.id === targetId && building.owner !== owner && !building.destroyed);
    if (!target) return;
    updateVision(owner);
    const vision = match.visibility?.[owner]?.visible;
    if (!vision?.[target.y]?.[target.x]) return;
    const attackers = [...new Set((Array.isArray(ids) ? ids : []).slice(0, 40))].map(ownUnit).filter((unit) => unit && getUnitTypeById(unit.typeId)?.canAttack);
    if (!attackers.length) return;
    declareWar(owner, target.owner, "Angriffsbefehl");
    const reserved = new Set();
    for (const unit of attackers) {
        const ready = targetKind === "unit" ? canAttack(unit, target) : canAttackBuilding(unit, target);
        if (ready) {
            if (targetKind === "unit") attack(unit, target);
            else attackBuilding(unit, target);
            continue;
        }
        for (const pos of nearbyTargets(target.x, target.y, 3)) {
            const key = `${pos.x},${pos.y}`;
            if (reserved.has(key) || !canUnitStand(unit, pos.x, pos.y)) continue;
            if (issueMoveOrder(unit, pos.x, pos.y)) { reserved.add(key); break; }
        }
    }
}

function canUnitStand(unit, x, y) {
    const tile = getTile(match, x, y);
    const type = getUnitTypeById(unit.typeId);
    if (!tile || !type || match.units.some((entry) => entry.id !== unit.id && entry.x === x && entry.y === y)) return false;
    if (getBuildingAt(x, y)) return false;
    return type.category === "air" || (type.category === "ship" ? ["water", "bridge"].includes(tile.terrain) : ["land", "bridge"].includes(tile.terrain));
}

function nearbyTargets(x, y, maxRadius) {
    const targets = [];
    for (let radius = 0; radius <= maxRadius; radius++) {
        for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
            targets.push({ x: x + dx, y: y + dy });
        }
    }
    return targets;
}

function updateRemoteVision(owner) {
    return updateVision(owner);
}

function diplomacyKey(first, second) {
    return [first, second].sort().join("::");
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}
