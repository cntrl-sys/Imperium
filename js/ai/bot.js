// js/ai/bot.js
//
// Gegner mit unterschiedlichen Rollen, Einkommen, Rekrutierungsrhythmen
// und Kampfstärken. Die Entscheidungslogik bleibt vom Rendering getrennt.

import { match } from "../game/gameState.js";
import { getUnitAt, getUnitsByOwner, purchaseUnit, disembarkUnit } from "../game/units.js";
import { canAttack, attack, canAttackBuilding, attackBuilding } from "../game/combat.js";
import { getReachableTiles, moveUnit } from "../game/movement.js";
import { getCapitalByOwner } from "../game/gameState.js";
import { getTile, getNeighbors8 } from "../game/tiles.js";
import { unitTypes, getUnitTypeById } from "../data/units.js";
import { isGameOver } from "../game/capitals.js";
import { getBuildingsByOwner, getBuildingAt } from "../game/buildings.js";
import { blocksMovement } from "../game/buildingMovement.js";
import { getBuildingTypeById } from "../data/structureTypes.js";
import { recordEvent, getRealmName } from "../game/events.js";
import { areAtWar, evaluatePeacefulAI, declareWar } from "../game/diplomacy.js";
import { startResearch } from "../game/research.js";
import { startAcademyTraining } from "../game/academyTraining.js";
import { technologies } from "../data/technologies.js";
import { assignWorkerResource } from "../game/workerJobs.js";
import { createAITradeOffer } from "../game/trade.js";

export function runBotTurn() {
    evaluatePeacefulAI();

    for (const opponent of match.players.filter((player) => !player.isHuman)) {
        const capital = getCapitalByOwner(opponent.id);
        if (!capital || capital.destroyed) continue;
        prepareEconomicAI(opponent);
        maybeOfferTrade(opponent);
        buildAIInfrastructure(opponent, capital);
        recruitForStrategy(opponent);
        const targets = match.aiTrainingMode
            ? match.players.filter((player) => player.id !== opponent.id && !getCapitalByOwner(player.id)?.destroyed)
            : match.players.filter((player) => player.isHuman && areAtWar(opponent.id, player.id));
        const enemyCapitals = targets.map((player) => getCapitalByOwner(player.id)).filter((entry) => entry && !entry.destroyed);
        if (!enemyCapitals.length) continue;
        const targetCapital = selectTargetCapital(opponent, enemyCapitals);
        if (match.aiTrainingMode) declareWar(opponent.id, targetCapital.owner, "Trainingsgefecht");
        if (["inselarchipel", "saphirmeer"].includes(match.map.id)) {
            runArchipelagoTurn(opponent, targetCapital);
            continue;
        }
        for (const unit of getUnitsByOwner(opponent.id)) {
            if (isGameOver()) return;
            if (unit.typeId === "worker") continue;
            if (unit.hasActed) continue;

            const target = findAttackTarget(unit);
            if (target) {
                attack(unit, target);
                continue;
            }
            const structure = findAttackableBuilding(unit);
            if (structure) {
                attackBuilding(unit, structure);
                continue;
            }

            moveTowardsCapital(unit, targetCapital);
        }
    }
}

function buildAIInfrastructure(opponent, capital) {
    const buildings = getBuildingsByOwner(opponent.id);
    const plans = [];
    if (!buildings.some((building) => building.typeId === "barracks")) plans.push("barracks");
    if (!buildings.some((building) => building.typeId === "academy")) plans.push("academy");
    if (["engineer", "veteran"].includes(opponent.aiStrategy) && !buildings.some((building) => building.typeId === "warehouse")) plans.push("warehouse");
    if (["engineer", "veteran", "marksman"].includes(opponent.aiStrategy) && !buildings.some((building) => building.typeId === "watchtower")) plans.push("watchtower");
    const policy = opponent.aiPolicy;
    const townLimit = policy ? 1 + Math.floor(policy.expansion * 2) : 1;
    if (match.turn >= (policy ? 4 + Math.round((1 - policy.expansion) * 8) : 8) && buildings.filter((building) => building.typeId === "town").length < townLimit) plans.push("town");

    for (const typeId of plans) {
        const type = getBuildingTypeById(typeId);
        // Eine ältere zwischengespeicherte Gebäudeliste kann neue KI-Pläne
        // noch nicht kennen. In diesem Fall den Bau überspringen, nicht den
        // kompletten Echtzeit-Loop anhalten.
        if (!type?.cost) continue;
        if (!Object.entries(type.cost).every(([resource, amount]) => (opponent.resources[resource] || 0) >= amount)) continue;
        const tile = typeId === "town" ? findAITownSite(opponent.id, capital) : findAIConstructionSite(capital);
        if (!tile) continue;
        for (const [resource, amount] of Object.entries(type.cost)) opponent.resources[resource] -= amount;
        match.buildings.push({
            id: `building-${match.nextBuildingId++}`, typeId, owner: opponent.id,
            x: tile.x, y: tile.y, health: type.health, maxHealth: type.health, destroyed: false
        });
        recordEvent(`${getRealmName(opponent.id)} errichtet ${type.name}.`, "building");
    }
    if (match.buildings.some((building) => building.owner === opponent.id && building.typeId === "academy" && !building.destroyed) && !opponent.research?.active) {
        const priority = { raider: ["iron-forging", "imperial-ledger"], marksman: ["naval-charts", "iron-forging"], engineer: ["imperial-ledger", "stonework"], veteran: ["stonework", "iron-forging"] }[opponent.aiStrategy] || [];
        const choices = [...priority, ...technologies.map((technology) => technology.id)];
        const next = choices.find((id) => !opponent.research?.completed?.includes(id) && technologies.find((technology) => technology.id === id)?.cost && Object.entries(technologies.find((technology) => technology.id === id).cost).every(([resource, amount]) => (opponent.resources[resource] || 0) >= amount));
        if (next) startResearch(opponent.id, next);
    }
    const idleAcademy = match.buildings.find((building) => building.owner === opponent.id && building.typeId === "academy" && !building.destroyed && !building.training);
    if (idleAcademy && (opponent.resources.gold || 0) >= 150) startAcademyTraining(idleAcademy.id, "soldier");
}

function prepareEconomicAI(opponent) {
    let workers = getUnitsByOwner(opponent.id).filter((unit) => unit.typeId === "worker");
    const workerTarget = opponent.aiPolicy ? 1 + Math.round(opponent.aiPolicy.economy * 2) : 2;
    while (workers.length < workerTarget && (opponent.resources.gold || 0) >= getUnitTypeById("worker").cost) {
        const result = purchaseUnit(opponent.id, "worker");
        if (!result.ok) break;
        workers.push(result.unit);
    }
    for (const worker of workers) {
        if (worker.gatheringResource && !worker.idle) continue;
        if (worker.idle && performance.now() < (worker.resourceCheckAt || 0)) continue;
        const assigned = new Set(workers.filter((other) => other !== worker && other.gatheringResource && !other.idle).map((other) => other.gatheringResource));
        const needs = [
            { resource: "wood", target: 28 },
            { resource: "stone", target: 22 },
            { resource: "wheat", target: 16 }
        ].filter((entry) => (opponent.resources[entry.resource] || 0) < entry.target && !assigned.has(entry.resource))
            .sort((a, b) => (opponent.resources[a.resource] || 0) / a.target - (opponent.resources[b.resource] || 0) / b.target);
        const resource = needs[0]?.resource || "wood";
        assignWorkerResource(worker, resource);
    }
}

function maybeOfferTrade(opponent) {
    if (match.online || match.tutorialMode) return;
    const player = match.players.find((entry) => entry.isHuman && entry.id === "player");
    if (!player || areAtWar(opponent.id, player.id)) return;
    const time = match.elapsedSeconds || 0;
    if (time < (opponent.nextTradeOfferAt ?? 25)) return;
    opponent.nextTradeOfferAt = time + 45 + Math.random() * 25;
    if ((match.aiTradeOffers || []).some((offer) => offer.status === "pending" && offer.toOwner === player.id)) return;
    if ((player.resources.gold || 0) < 14) return;

    const resource = ["wood", "stone", "wheat"].find((item) =>
        (player.resources[item] || 0) < 10 && (opponent.resources[item] || 0) >= 24 &&
        (player.resources[item] || 0) + 12 <= 50
    );
    if (!resource) return;
    const requestAmount = Math.min(12, Math.max(8, Math.floor(12 * (resource === "wood" || resource === "stone" ? 0.9 : 0.75))));
    createAITradeOffer(opponent.id, player.id, { resource, amount: 12 }, { resource: "gold", amount: requestAmount });
}

function findAIConstructionSite(capital) {
    for (let radius = 1; radius <= 3; radius++) {
        for (let y = capital.y - radius; y <= capital.y + radius; y++) {
            for (let x = capital.x - radius; x <= capital.x + radius; x++) {
                if (Math.max(Math.abs(x - capital.x), Math.abs(y - capital.y)) !== radius) continue;
                const tile = getTile(match, x, y);
                if (tile?.terrain !== "land" || getBuildingAt(x, y) || getUnitAt(x, y)) continue;
                if (match.capitals.some((entry) => entry.x === x && entry.y === y) || match.ports.some((entry) => entry.x === x && entry.y === y)) continue;
                return { x, y };
            }
        }
    }
    return null;
}

function findAITownSite(owner, capital) {
    const time = match.elapsedSeconds || 0;
    const player = match.players.find((entry) => entry.id === owner);
    if (time < (player?.nextTownSiteAttemptAt || 0)) return null;
    if (player) player.nextTownSiteAttemptAt = time + 12;
    const builders = getUnitsByOwner(owner).filter((unit) => unit.typeId === "worker");
    const candidates = match.tiles.flat().filter((tile) => {
        if (tile.terrain !== "land" || tile.resource || getBuildingAt(tile.x, tile.y) || getUnitAt(tile.x, tile.y)) return false;
        if (match.capitals.some((entry) => Math.max(Math.abs(entry.x - tile.x), Math.abs(entry.y - tile.y)) < 5)) return false;
        if (Math.max(Math.abs(capital.x - tile.x), Math.abs(capital.y - tile.y)) < 6) return false;
        if (Math.max(Math.abs(capital.x - tile.x), Math.abs(capital.y - tile.y)) > 12) return false;
        if (match.ports.some((entry) => Math.max(Math.abs(entry.x - tile.x), Math.abs(entry.y - tile.y)) < 2)) return false;
        return true;
    }).map((tile) => ({
        ...tile,
        resourcesNearby: getNeighbors8(tile.x, tile.y).filter((neighbor) => getTile(match, neighbor.x, neighbor.y)?.resource).length
    })).sort((a, b) => b.resourcesNearby - a.resourcesNearby ||
        (Math.abs(a.x - capital.x) + Math.abs(a.y - capital.y)) - (Math.abs(b.x - capital.x) + Math.abs(b.y - capital.y)));

    for (const tile of candidates.slice(0, 60)) {
        if (builders.some((worker) => findPath(worker, (candidate) => candidate.x === tile.x && candidate.y === tile.y).length)) {
            return { x: tile.x, y: tile.y };
        }
    }
    return null;
}

function recruitForStrategy(opponent) {
    const profile = {
        raider: { interval: 3, unit: "soldier", cap: 10 },
        marksman: { interval: 4, unit: "archer", cap: 8 },
        engineer: { interval: 3, unit: "soldier", cap: 12 },
        veteran: { interval: 2, unit: "hunter", cap: 14 }
    }[opponent.aiStrategy] || { interval: 4, unit: "soldier", cap: 8 };
    if (opponent.aiPolicy) {
        profile.interval = Math.max(2, 6 - Math.round(opponent.aiPolicy.aggression * 4));
        profile.cap = 6 + Math.round(opponent.aiPolicy.aggression * 12);
        if (opponent.aiPolicy.aggression > 0.72) profile.unit = "soldier";
        else if (opponent.aiPolicy.defense > 0.72) profile.unit = "archer";
    }
    if (getUnitsByOwner(opponent.id).length >= profile.cap || match.turn % profile.interval !== 0 || opponent.lastRecruitTurn === match.turn) return;
    opponent.lastRecruitTurn = match.turn;
    if (["inselarchipel", "saphirmeer"].includes(match.map.id)) {
        const navalCount = getUnitsByOwner(opponent.id).filter((unit) => getUnitTypeById(unit.typeId)?.category === "ship").length;
        if (navalCount >= 3 || (opponent.resources.gold || 0) < 200) return;
        const passenger = purchaseUnit(opponent.id, "soldier");
        const transport = passenger.ok && purchaseUnit(opponent.id, "warship");
        if (passenger?.ok && transport?.ok) {
            match.units = match.units.filter((unit) => unit.id !== passenger.unit.id);
            transport.unit.cargo ||= [];
            transport.unit.cargo.push(passenger.unit);
        } else if (passenger?.ok) {
            match.units = match.units.filter((unit) => unit.id !== passenger.unit.id);
            opponent.resources.gold += getUnitTypeById("soldier").cost;
        }
        return;
    }
    const nationalUnit = unitTypes.find((unit) => unit.nations?.includes(opponent.nationId));
    const preferred = nationalUnit && opponent.resources.gold >= nationalUnit.cost ? nationalUnit.id : profile.unit;
    purchaseUnit(opponent.id, preferred);
}

function runArchipelagoTurn(opponent, playerCapital) {
    const units = getUnitsByOwner(opponent.id);
    for (const unit of units) {
        if (isGameOver()) return;
        if (unit.hasActed) continue;
        const type = getUnitTypeById(unit.typeId);

        if (type?.category === "ship") {
            const target = findAttackTarget(unit);
            if (target) {
                attack(unit, target);
                continue;
            }
            const structure = findAttackableBuilding(unit);
            if (structure) {
                attackBuilding(unit, structure);
                continue;
            }
            if (unit.cargo?.length) {
                const landing = findLandingSpot(unit, playerCapital);
                if (landing) {
                    const result = disembarkUnit(unit, landing.x, landing.y);
                    if (result.ok) result.unit.deployedFromShip = true;
                } else {
                    moveAlongPath(unit, (tile) => isPlayerLandingWater(tile, playerCapital));
                }
            }
            continue;
        }

        const target = findAttackTarget(unit);
        if (target) {
            attack(unit, target);
            continue;
        }
        const structure = findAttackableBuilding(unit);
        if (structure) {
            attackBuilding(unit, structure);
            continue;
        }
        if (unit.deployedFromShip) moveTowardsCapital(unit, playerCapital);
    }
}

function findLandingSpot(ship, playerCapital) {
    return getNeighbors8(ship.x, ship.y).find(({ x, y }) => {
        const tile = getTile(match, x, y);
        return tile?.terrain === "land" && !getUnitAt(x, y) && !getBuildingAt(x, y) &&
            Math.max(Math.abs(x - playerCapital.x), Math.abs(y - playerCapital.y)) <= 2;
    }) || null;
}

function isPlayerLandingWater(tile, playerCapital) {
    if (!tile || tile.terrain !== "water") return false;
    return getNeighbors8(tile.x, tile.y).some(({ x, y }) => {
        const land = getTile(match, x, y);
        return land?.terrain === "land" && !getUnitAt(x, y) && !getBuildingAt(x, y) &&
            Math.max(Math.abs(x - playerCapital.x), Math.abs(y - playerCapital.y)) <= 2;
    });
}

function moveAlongPath(unit, goalTest) {
    const path = findPath(unit, goalTest);
    if (!path.length) return false;
    const reachable = new Set(getReachableTiles(unit).map((pos) => `${pos.x},${pos.y}`));
    let destination = null;
    for (const step of path) {
        if (!reachable.has(`${step.x},${step.y}`)) break;
        destination = step;
    }
    return destination ? moveUnit(unit, destination.x, destination.y) : false;
}

function findPath(unit, goalTest) {
    const type = getUnitTypeById(unit.typeId);
    const startKey = `${unit.x},${unit.y}`;
    const queue = [{ x: unit.x, y: unit.y }];
    const previous = new Map([[startKey, null]]);
    let goalKey = goalTest(getTile(match, unit.x, unit.y)) ? startKey : null;

    while (queue.length && !goalKey) {
        const current = queue.shift();
        for (const next of getNeighbors8(current.x, current.y)) {
            const tile = getTile(match, next.x, next.y);
            if (!tile) continue;
            const passable = type.category === "ship" ? ["water", "bridge"].includes(tile.terrain) : ["land", "bridge"].includes(tile.terrain);
            if (blocksMovement(unit, getBuildingAt(next.x, next.y))) continue;
            const key = `${next.x},${next.y}`;
            if (!passable || previous.has(key) || (getUnitAt(next.x, next.y) && key !== startKey)) continue;
            previous.set(key, `${current.x},${current.y}`);
            if (goalTest(tile)) {
                goalKey = key;
                break;
            }
            queue.push(next);
        }
    }

    if (!goalKey || goalKey === startKey) return [];
    const path = [];
    for (let key = goalKey; key !== startKey; key = previous.get(key)) {
        const [x, y] = key.split(",").map(Number);
        path.push({ x, y });
    }
    return path.reverse();
}

function findAttackTarget(unit) {
    return match.units.find((enemy) => enemy.owner !== unit.owner && areAtWar(unit.owner, enemy.owner) && canAttack(unit, enemy)) || null;
}

function findAttackableBuilding(unit) {
    return match.buildings.find((building) => building.owner !== unit.owner && !building.destroyed && areAtWar(unit.owner, building.owner) && canAttackBuilding(unit, building)) || null;
}

function distanceToNearestUnit(owner, capital) {
    const units = getUnitsByOwner(owner);
    if (!units.length) return Infinity;
    return Math.min(...units.map((unit) => Math.max(Math.abs(unit.x - capital.x), Math.abs(unit.y - capital.y))));
}

function selectTargetCapital(opponent, capitals) {
    const policy = opponent.aiPolicy;
    if (!policy) return capitals.sort((a, b) => distanceToNearestUnit(opponent.id, a) - distanceToNearestUnit(opponent.id, b))[0];
    const ranked = capitals.map((capital) => ({
        capital,
        distance: distanceToNearestUnit(opponent.id, capital),
        defenses: getUnitsByOwner(capital.owner).filter((unit) => getUnitTypeById(unit.typeId)?.canAttack).length
    }));
    const pressure = policy.targeting;
    ranked.sort((a, b) => {
        const scoreA = (1 - pressure) * a.distance + pressure * a.defenses * 1.8;
        const scoreB = (1 - pressure) * b.distance + pressure * b.defenses * 1.8;
        return scoreA - scoreB;
    });
    return ranked[0].capital;
}

function moveTowardsCapital(unit, capital) {
    if (!capital || capital.destroyed) return;

    const reachable = getReachableTiles(unit);
    if (reachable.length === 0) return; // keine Bewegung möglich -> nichts tun

    let best = null;
    let bestDistance = Infinity;
    for (const pos of reachable) {
        const dist = Math.max(Math.abs(pos.x - capital.x), Math.abs(pos.y - capital.y));
        if (dist < bestDistance) {
            bestDistance = dist;
            best = pos;
        }
    }

    if (best) {
        moveUnit(unit, best.x, best.y);
    }
}
