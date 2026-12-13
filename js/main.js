// js/main.js
//
// Einstiegspunkt der Anwendung. Registriert alle Screens beim
// Screen-Manager und startet das Spiel.

import { initGame, registerScreen } from "./game.js";
import { renderStartScreen } from "./screens/startScreen.js";
import { renderNationScreen } from "./screens/nationScreen.js";
import { renderMapScreen } from "./screens/mapScreen.js";
import { renderGameScreen } from "./screens/gameScreen.js";
import { renderOnlineScreen } from "./screens/onlineScreen.js";
import { renderAILabScreen } from "./screens/aiLabScreen.js";
import { saveCurrentMatch } from "./game/savegame.js";
import { gameState } from "./game.js";

registerScreen("start", renderStartScreen);
registerScreen("nation", renderNationScreen);
registerScreen("map", renderMapScreen);
registerScreen("game", renderGameScreen);
registerScreen("online", renderOnlineScreen);
registerScreen("ai-lab", renderAILabScreen);

document.addEventListener("DOMContentLoaded", () => {
    window.addEventListener("pagehide", saveCurrentMatch);
    const root = document.getElementById("app");
    const inviteCode = new URLSearchParams(location.hash.slice(1)).get("join");
    if (inviteCode) {
        gameState.pendingInvite = inviteCode;
        gameState.currentScreen = "online";
        history.replaceState(null, "", `${location.pathname}${location.search}`);
    }
    initGame(root);
});
