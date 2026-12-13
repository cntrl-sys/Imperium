import { changeScreen, gameState } from "../game.js";
import { maps } from "../data/worldMaps.js";
import { exportTrainingPopulation, getTrainingPopulation, importTrainingPopulation } from "../ai/training.js";

const POLICY_LABELS = { aggression: "Angriff", economy: "Wirtschaft", expansion: "Ausbau", defense: "Verteidigung", research: "Forschung", targeting: "Zielwahl" };

export function renderAILabScreen(root) {
    const population = getTrainingPopulation();
    const screen = document.createElement("main");
    screen.className = "screen ai-lab-screen";
    screen.innerHTML = `
        <div class="ai-lab-shell">
            <header class="ai-lab-header"><button class="online-link" data-action="back">← Hauptmenü</button><span class="online-card__eyebrow">Imperivm Selbstspiel</span><h1>KI-Labor</h1><p>Vier Strategien treten auf der echten Spielkarte gegeneinander an. Beobachte das Gefecht; nach jedem Sieg oder jeder Niederlage entwickeln sich die Profile weiter.</p></header>
            <section class="ai-lab-controls">
                <label>Karte <select data-map>${maps.filter((map) => map.opponents >= 3 || map.opponentCountSelectable).map((map) => `<option value="${map.id}" ${map.id === (gameState.aiTrainingMapId || "bergpass") ? "selected" : ""}>${map.name}</option>`).join("")}</select></label>
                <button class="btn btn--seal" data-action="train">Vier KIs starten</button>
                <button class="btn btn--hud" data-action="export">Profile exportieren</button>
                <button class="btn btn--hud" data-action="import">Profile importieren</button>
                <input type="file" data-file accept=".json,application/json" hidden>
            </section>
            <p class="ai-lab-status" data-status aria-live="polite"></p>
            <section class="ai-lab-population"><header><h2>Generation ${population.generation}</h2><p>${population.agents.reduce((sum, agent) => sum + agent.games, 0)} Agenten-Partien insgesamt${population.lastRound ? ` · Letzter Sieger: ${population.lastRound.winner}` : " · Noch keine Runde gespielt"}</p></header><div class="ai-lab-agents">${population.agents.map((agent) => renderAgent(agent)).join("")}</div></section>
            <p class="ai-lab-note">Die Agenten beginnen mit zufälligen Strategiewerten und verbessern diese über Selektion, Kreuzung und Mutation. Sie lernen dabei, welche Wirtschafts-, Ausbau- und Kampfprofile erfolgreicher sind. Das ist evolutionäres Selbstspiel, kein trainiertes neuronales Netz.</p>
        </div>`;
    root.appendChild(screen);
    screen.querySelector('[data-action="back"]').addEventListener("click", () => changeScreen("start"));
    screen.querySelector('[data-action="train"]').addEventListener("click", () => {
        gameState.aiTrainingMode = true;
        gameState.aiTrainingMapId = screen.querySelector("[data-map]").value;
        gameState.resumeSavedGame = false;
        changeScreen("game");
    });
    screen.querySelector('[data-action="export"]').addEventListener("click", () => {
        const blob = new Blob([exportTrainingPopulation()], { type: "application/json" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `imperivm-ki-generation-${getTrainingPopulation().generation}.json`;
        link.click();
        URL.revokeObjectURL(link.href);
        screen.querySelector("[data-status]").textContent = "Vier KI-Profile wurden als JSON exportiert.";
    });
    const input = screen.querySelector("[data-file]");
    screen.querySelector('[data-action="import"]').addEventListener("click", () => input.click());
    input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file) return;
        const result = importTrainingPopulation(await file.text());
        screen.querySelector("[data-status]").textContent = result.ok ? `Generation ${result.population.generation} importiert.` : result.reason;
        if (result.ok) { root.innerHTML = ""; renderAILabScreen(root); }
    });
}

function renderAgent(agent) {
    const traits = Object.entries(POLICY_LABELS).map(([key, label]) => `<div class="ai-lab-trait"><span>${label}</span><meter min="0" max="1" value="${agent.policy[key]}"></meter><b>${Math.round(agent.policy[key] * 100)}</b></div>`).join("");
    return `<article class="ai-lab-agent"><header><span class="ai-lab-agent__mark">${agent.name.slice(-1)}</span><div><h3>${agent.name}</h3><p>${agent.wins} Siege · ${agent.games} Partien</p></div></header><div class="ai-lab-traits">${traits}</div></article>`;
}
