const STORAGE_KEY = "imperivm.ai.population.v1";
const POLICY_KEYS = ["aggression", "economy", "expansion", "defense", "research", "targeting"];
const AGENT_NAMES = ["KI Alpha", "KI Beta", "KI Gamma", "KI Delta"];

export function getTrainingPopulation() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
        if (isValidPopulation(saved)) return saved;
    } catch { /* Create a fresh population below. */ }
    const fresh = {
        version: 1,
        generation: 1,
        agents: AGENT_NAMES.map((name, index) => ({
            id: `agent-${index + 1}`,
            name,
            policy: Object.fromEntries(POLICY_KEYS.map((key) => [key, Math.random()])),
            games: 0,
            wins: 0,
            bestScore: 0
        })),
        lastRound: null
    };
    saveTrainingPopulation(fresh);
    return fresh;
}

export function saveTrainingPopulation(population) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(population));
        return true;
    } catch {
        return false;
    }
}

export function getStrategyForPolicy(policy) {
    if (policy.aggression > 0.72) return "raider";
    if (policy.defense > 0.72) return "marksman";
    if (policy.economy > 0.7 || policy.expansion > 0.72) return "engineer";
    return "veteran";
}

export function completeTrainingRound(gameMatch) {
    const population = getTrainingPopulation();
    const winnerId = gameMatch.winnerId;
    const ranked = gameMatch.players.map((player) => {
        const capitalAlive = gameMatch.capitals.some((capital) => capital.owner === player.id && !capital.destroyed);
        const units = gameMatch.units.filter((unit) => unit.owner === player.id).length;
        const buildings = gameMatch.buildings.filter((building) => building.owner === player.id && !building.destroyed).length;
        const resources = Object.values(player.resources || {}).reduce((sum, value) => sum + Number(value || 0), 0);
        const score = (capitalAlive ? 1000 : 0) + units * 12 + buildings * 6 + Math.floor(resources / 10) + (player.id === winnerId ? 10000 : 0);
        const agent = population.agents.find((entry) => entry.id === player.trainingAgentId);
        return { player, agent, score };
    }).filter((entry) => entry.agent).sort((a, b) => b.score - a.score);
    if (ranked.length !== 4) return { ok: false, reason: "Die vier Trainingsagenten konnten nicht zugeordnet werden." };

    for (const { player, agent, score } of ranked) {
        agent.games = Number(agent.games || 0) + 1;
        if (player.id === winnerId) agent.wins = Number(agent.wins || 0) + 1;
        agent.bestScore = Math.max(Number(agent.bestScore || 0), score);
    }
    const completedGeneration = population.generation;
    const champion = ranked[0];
    const runnerUp = ranked[1];
    const previous = population.agents;
    const newPolicies = [
        clonePolicy(champion.agent.policy),
        mutate(runnerUp.agent.policy, 0.09),
        mutate(crossover(champion.agent.policy, runnerUp.agent.policy), 0.18),
        mutate(crossover(runnerUp.agent.policy, champion.agent.policy), 0.3)
    ];
    population.agents = previous.map((agent, index) => ({ ...agent, policy: newPolicies[index] }));
    population.lastRound = {
        generation: completedGeneration,
        winner: champion.agent.name,
        ranking: ranked.map(({ agent, score }) => ({ id: agent.id, name: agent.name, score }))
    };
    population.generation += 1;
    saveTrainingPopulation(population);
    return { ok: true, winner: champion.agent.name, completedGeneration, nextGeneration: population.generation, ranking: population.lastRound.ranking };
}

export function exportTrainingPopulation() {
    return JSON.stringify(getTrainingPopulation(), null, 2);
}

export function importTrainingPopulation(text) {
    try {
        const population = JSON.parse(text);
        if (!isValidPopulation(population)) return { ok: false, reason: "Die Datei enthält keine gültige Viererpopulation." };
        saveTrainingPopulation(population);
        return { ok: true, population };
    } catch {
        return { ok: false, reason: "Die Datei konnte nicht gelesen werden." };
    }
}

function isValidPopulation(value) {
    return value?.version === 1 && Array.isArray(value.agents) && value.agents.length === 4 &&
        value.agents.every((agent) => agent.id && agent.name && POLICY_KEYS.every((key) => Number.isFinite(agent.policy?.[key])));
}

function clonePolicy(policy) {
    return Object.fromEntries(POLICY_KEYS.map((key) => [key, clamp(policy[key])]));
}

function crossover(first, second) {
    return Object.fromEntries(POLICY_KEYS.map((key) => [key, Math.random() < 0.5 ? first[key] : second[key]]));
}

function mutate(policy, strength) {
    return Object.fromEntries(POLICY_KEYS.map((key) => [key, clamp(policy[key] + (Math.random() * 2 - 1) * strength)]));
}

function clamp(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }
